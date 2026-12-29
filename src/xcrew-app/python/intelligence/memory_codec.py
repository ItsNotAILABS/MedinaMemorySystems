"""TMN portable lossless memory frames, version 1 (no compression or auth claim)."""
import math
import struct

MAGIC = b"TMN1"
NAV_DEGREES = 1
ENGINE_RADIANS = 2
MAX_FRAME = 4 * 1024 * 1024
MAX_ITEMS = 65536
MAX_DEPTH = 32
U64_MAX = (1 << 64) - 1
I64_MIN, I64_MAX = -(1 << 63), (1 << 63) - 1
HEADER = struct.Struct(">4sBdddBQI")


def _fail(reason):
    raise ValueError(reason)


def _uint(value, high):
    if type(value) is not int or not 0 <= value <= high:
        _fail("unsigned integer out of range")
    return value


def _float(value):
    # Do not infer a float from a Python integer; these are different wire types.
    if type(value) is not float or not math.isfinite(value):
        _fail("expected finite binary64")
    return value


def _coordinates(profile, coordinate, check_shape=True):
    if type(profile) is not int or profile not in (NAV_DEGREES, ENGINE_RADIANS):
        _fail("unknown source profile")
    if check_shape and (type(coordinate) is not dict or set(coordinate) != {"theta", "phi", "rho", "ring", "beat"}):
        _fail("coordinate shape")
    theta, phi, rho = (_float(coordinate[x]) for x in ("theta", "phi", "rho"))
    ring = _uint(coordinate["ring"], 12)
    beat = _uint(coordinate["beat"], U64_MAX)
    # Preserve actually reachable native endpoints; never wrap, clamp or translate.
    valid = (0 <= theta < 360 and 0 <= phi <= 180 and rho >= 1 and 1 <= ring <= 12
             if profile == NAV_DEGREES else
             0 <= theta <= math.tau and 0 <= phi <= math.tau and 0 <= rho <= 1 and ring <= 11)
    if not valid:
        _fail("coordinate outside source profile")
    return theta, phi, rho, ring, beat


def _utf8(text):
    if type(text) is not str or len(text) > MAX_FRAME:
        _fail("invalid text")
    try:
        raw = text.encode("utf-8", "strict")
    except UnicodeError as exc:
        raise ValueError("invalid Unicode scalar") from exc
    if len(raw) > MAX_FRAME:
        _fail("text too large")
    return raw


class _Writer:
    def __init__(self):
        self.out = bytearray()
        self.nodes = 0

    def put(self, raw):
        if len(self.out) + len(raw) > MAX_FRAME - HEADER.size:
            _fail("frame too large")
        self.out.extend(raw)

    def varuint(self, value):
        _uint(value, U64_MAX)
        while value >= 128:
            self.put(bytes(((value & 127) | 128,)))
            value >>= 7
        self.put(bytes((value,)))

    def sized(self, raw):
        self.varuint(len(raw))
        self.put(raw)

    def value(self, value, depth=0):
        self.nodes += 1
        if self.nodes > MAX_ITEMS or depth > MAX_DEPTH:
            _fail("payload complexity")
        kind = type(value)
        if value is None:
            self.put(b"\x00")
        elif kind is bool:
            self.put(b"\x02" if value else b"\x01")
        elif kind is float:
            self.put(b"\x03" + struct.pack(">d", _float(value)))
        elif kind is int:
            if not I64_MIN <= value <= I64_MAX:
                _fail("signed integer out of range")
            self.put(b"\x04")
            self.varuint((value << 1) ^ (value >> 63))
        elif kind is str:
            self.put(b"\x05")
            self.sized(_utf8(value))
        elif kind is bytes:
            self.put(b"\x06")
            self.sized(value)
        elif kind is list:
            if len(value) > MAX_ITEMS:
                _fail("payload complexity")
            self.put(b"\x07")
            self.varuint(len(value))
            for item in value:
                self.value(item, depth + 1)
        elif kind is dict:
            if len(value) > MAX_ITEMS:
                _fail("payload complexity")
            keys, total = [], 0
            for key in value:
                raw = _utf8(key)
                total += len(raw)
                if total > MAX_FRAME:
                    _fail("map keys too large")
                keys.append((raw, key))
            keys.sort()
            self.put(b"\x08")
            self.varuint(len(keys))
            for raw, key in keys:
                self.sized(raw)
                self.value(value[key], depth + 1)
        else:
            _fail("unsupported portable payload type")


class _Reader:
    def __init__(self, raw):
        self.raw = memoryview(raw)
        self.pos = 0
        self.nodes = 0

    def take(self, count):
        if count < 0 or count > len(self.raw) - self.pos:
            _fail("truncated payload")
        start = self.pos
        self.pos += count
        return self.raw[start:self.pos]

    def varuint(self):
        result = 0
        for n in range(10):
            b = self.take(1)[0]
            if n == 9 and b > 1:
                _fail("varuint overflow")
            result |= (b & 127) << (7*n)
            if b < 128:
                if n and b == 0:
                    _fail("noncanonical varuint")
                return result
        _fail("varuint overflow")

    def length(self, maximum=MAX_FRAME):
        n = self.varuint()
        if n > maximum:
            _fail("length out of range")
        return n

    def sized(self):
        return self.take(self.length()).tobytes()

    def text(self, raw):
        try:
            return raw.decode("utf-8", "strict")
        except UnicodeError as exc:
            raise ValueError("invalid UTF-8") from exc

    def value(self, depth=0):
        self.nodes += 1
        if self.nodes > MAX_ITEMS or depth > MAX_DEPTH:
            _fail("payload complexity")
        tag = self.take(1)[0]
        if tag == 0:
            return None
        if tag in (1, 2):
            return tag == 2
        if tag == 3:
            return _float(struct.unpack(">d", self.take(8))[0])
        if tag == 4:
            v = self.varuint()
            return (v >> 1) ^ -(v & 1)
        if tag == 5:
            return self.text(self.sized())
        if tag == 6:
            return self.sized()
        if tag == 7:
            count = self.length(MAX_ITEMS)
            if count > len(self.raw) - self.pos:
                _fail("truncated array")
            return [self.value(depth + 1) for _ in range(count)]
        if tag == 8:
            count = self.length(MAX_ITEMS)
            if count * 2 > len(self.raw) - self.pos:
                _fail("truncated map")
            previous, result = None, {}
            for _ in range(count):
                raw = self.sized()
                if previous is not None and raw <= previous:
                    _fail("duplicate or unsorted map key")
                previous = raw
                result[self.text(raw)] = self.value(depth + 1)
            return result
        _fail("unknown payload tag")


def encode_memory(profile, coordinate, payload):
    theta, phi, rho, ring, beat = _coordinates(profile, coordinate)
    writer = _Writer()
    writer.value(payload)
    return HEADER.pack(MAGIC, profile, theta, phi, rho, ring, beat, len(writer.out)) + writer.out


def inspect_memory_header(frame):
    """Tentative header/index projection only: payload is explicitly unvalidated."""
    if type(frame) is not bytes or not HEADER.size < len(frame) <= MAX_FRAME:
        _fail("frame size")
    magic, profile, theta, phi, rho, ring, beat, length = HEADER.unpack_from(frame)
    if magic != MAGIC or length != len(frame) - HEADER.size:
        _fail("frame magic or length")
    coordinate = dict(theta=theta, phi=phi, rho=rho, ring=ring, beat=beat)
    _coordinates(profile, coordinate, check_shape=False)
    return {"profile":profile,"coordinate":coordinate,"payload_bytes":length,"payload_validated":False}


def decode_memory(frame):
    header=inspect_memory_header(frame)
    reader = _Reader(memoryview(frame)[HEADER.size:])
    payload = reader.value()
    if reader.pos != len(reader.raw):
        _fail("trailing payload")
    return {"profile": header["profile"], "coordinate": header["coordinate"], "payload": payload}


def encode_engine_entry(entry):
    """Capture the actual engine state; deliberately do not use rounded to_dict()."""
    from .memory_engine import MemoryEntry
    if type(entry) is not MemoryEntry:
        _fail("expected native MemoryEntry")
    coord = entry.coord
    payload = dict(id=entry.id, data=entry.data, weight=entry.weight, access_count=entry.access_count)
    _entry_payload(payload)
    return encode_memory(ENGINE_RADIANS, dict(theta=coord.theta, phi=coord.phi,
        rho=coord.rho, ring=coord.ring, beat=coord.beat), payload)


def _entry_payload(payload):
    if type(payload) is not dict or set(payload) != {"id", "data", "weight", "access_count"}:
        _fail("engine record shape")
    if type(payload["id"]) is not str:
        _fail("entry id")
    weight = payload["weight"]
    if type(weight) is float:
        _float(weight)
    elif type(weight) is not int or not I64_MIN <= weight <= I64_MAX:
        _fail("entry weight")
    _uint(payload["access_count"], I64_MAX)


def decode_engine_entry(frame):
    from .memory_engine import MemoryEntry, MemoryCoordinate
    record = decode_memory(frame)
    if record["profile"] != ENGINE_RADIANS:
        _fail("wrong source profile")
    payload = record["payload"]
    _entry_payload(payload)
    # Already validated against the exact native domain. Calling the constructor's
    # modulo/clamp again would alter representable signed zero or endpoint values.
    coord = MemoryCoordinate.__new__(MemoryCoordinate)
    for key, value in record["coordinate"].items():
        setattr(coord, key, value)
    entry = MemoryEntry(payload["id"], payload["data"], coord, payload["weight"])
    entry.access_count = payload["access_count"]
    return entry
