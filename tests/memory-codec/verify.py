"""Reproducible independent implementations and exact native engine integration."""
import hashlib
import json
import math
from pathlib import Path
import random
import statistics
import struct
import subprocess
import sys
import time
from datetime import datetime, timezone

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "src/xcrew-app/python"))
from intelligence.memory_codec import (NAV_DEGREES, ENGINE_RADIANS, HEADER, MAX_FRAME,
    MAX_ITEMS, U64_MAX, I64_MIN, I64_MAX, encode_memory, decode_memory,
    encode_engine_entry, decode_engine_entry, inspect_memory_header)
from intelligence.memory_engine import ToroidalMemoryEngine

MANUAL_NULL = "544d4e3101000000000000000000000000000000003ff00000000000000100000000000000000000000100"
# Frozen corpus digest is updated only with an independently reviewed format change.
GOLDEN_DIGEST = "5e56e448fe9d20476da575f4bf9775b9a05e4dd47a3bde8f35ab9868b001ea1d"


def fhex(value):
    return struct.pack(">d", value).hex()


def tag(value):
    t = type(value)
    if value is None: return ["n"]
    if t is bool: return ["b", value]
    if t is float: return ["f", fhex(value)]
    if t is int: return ["i", str(value)]
    if t is str: return ["s", value]
    if t is bytes: return ["y", value.hex()]
    if t is list: return ["a", [tag(v) for v in value]]
    if t is dict: return ["m", [[k, tag(value[k])] for k in sorted(value, key=lambda s:s.encode("utf-8"))]]
    raise AssertionError(t)


def ctag(c):
    return [fhex(c["theta"]),fhex(c["phi"]),fhex(c["rho"]),c["ring"],str(c["beat"])]


def vector(label,p,c,v):
    frame=encode_memory(p,c,v)
    decoded=decode_memory(frame)
    assert decoded["profile"]==p and ctag(decoded["coordinate"])==ctag(c)
    assert tag(decoded["payload"])==tag(v)
    assert encode_memory(decoded["profile"],decoded["coordinate"],decoded["payload"])==frame
    return {"label":label,"profile":p,"coordinate":ctag(c),"payload":tag(v),"frame":frame.hex()}


def coordinate(theta=0.,phi=0.,rho=1.,ring=1,beat=0):
    return dict(theta=theta,phi=phi,rho=rho,ring=ring,beat=beat)


def vectors():
    result=[vector("manual-null",NAV_DEGREES,coordinate(),None)]
    assert result[0]["frame"]==MANUAL_NULL
    m=vector("manual-int-min",ENGINE_RADIANS,coordinate(0.,0.,0.,0,0),I64_MIN)
    expected="544d4e3102"+("00"*24)+"00"+("00"*8)+"0000000b04"+("ff"*9)+"01"
    assert m["frame"]==expected
    result.append(m)
    result += [
        vector("signed-zero-radian",ENGINE_RADIANS,coordinate(-0.,-0.,-0.,0,U64_MAX),
            [None,True,False,-0.,0.,I64_MIN,I64_MAX,b"\x00\xff","\uFEFF𓂀","e\u0301"]),
        vector("degree-max",NAV_DEGREES,coordinate(math.nextafter(360.,0.),180.,float.fromhex("0x1.fffffffffffffp1023"),12,U64_MAX),
            {"__proto__":"data","é":math.nextafter(0.,1.),"𓂀":-math.nextafter(0.,1.),"":b""}),
        vector("modulo-endpoint-radian",ENGINE_RADIANS,coordinate(math.tau,math.tau,1.,11,9),
            {"\uFEFF":{}, "array":[], "nested":[{"a":2,"b":2.0}]}),
        vector("header-only-min",NAV_DEGREES,coordinate(-0.,0.,1.,1,9007199254740992),b""),
    ]
    rng=random.Random(153154)
    names=["alpha","z","é","e\u0301","𓂀","\uFEFF","__proto__","constructor","空白",""]
    for i in range(256):
        p=NAV_DEGREES if i%2==0 else ENGINE_RADIANS
        c=(coordinate(rng.random()*360,rng.random()*180,1.+rng.random()*40,rng.randint(1,12),rng.getrandbits(64))
           if p==NAV_DEGREES else coordinate(rng.random()*math.tau,rng.random()*math.tau,rng.random(),
                                               rng.randint(0,11),rng.getrandbits(64)))
        key1,key2=rng.sample(names,2)
        x=rng.uniform(-1.e120,1.e120)
        data={"id":"record-"+str(i),key1:[x,rng.randrange(I64_MIN,I64_MAX+1),rng.randbytes(i%47)],
              key2:{"text":"é\u0301𓂀"* (i%5),"bool":bool(i%2),"none":None}}
        result.append(vector("seed-"+str(i),p,c,data))
    return result


def bad_frames():
    good=encode_memory(NAV_DEGREES,coordinate(),{"a":[1,"abc",True]})
    head=good[:HEADER.size]
    def body(raw):
        return head[:38]+len(raw).to_bytes(4,"big")+raw
    out=[(f"truncation-{i}",good[:i]) for i in range(len(good))]
    out += [
        ("trailing-frame",good+b"\x00"),("wrong-magic",b"BAD!"+good[4:]),
        ("wrong-profile",good[:4]+b"\x63"+good[5:]),("trailing-payload",body(b"\x00\x00")),
        ("unknown-tag",body(b"\xff")),("varint-nonminimal",body(b"\x04\x80\x00")),
        ("varint-overflow",body(b"\x04"+b"\xff"*9+b"\x02")),
        ("varint-truncated",body(b"\x05\x80")),("nonfinite-float",body(b"\x03"+struct.pack(">d",math.inf))),
        ("nan-coordinate",good[:5]+struct.pack(">d",math.nan)+good[13:]),
        ("theta-domain",good[:5]+struct.pack(">d",360.)+good[13:]),
        ("ring-domain",good[:29]+b"\x00"+good[30:]),
        ("invalid-utf8",body(b"\x05\x02\xc0\x80")),
        ("utf8-surrogate",body(b"\x05\x03\xed\xa0\x80")),
        ("unsorted-map",body(b"\x08\x02\x01b\x00\x01a\x00")),
        ("duplicate-map",body(b"\x08\x02\x01a\x00\x01a\x00")),
        ("huge-array-count",body(b"\x07\x81\x80\x04")),
        ("too-deep",body(b"\x07\x01"*33+b"\x00")),
        ("length-bomb",body(b"\x06\xff\xff\xff\xff\x0f")),
    ]
    for label,frame in out:
        try: decode_memory(frame)
        except ValueError: pass
        else: raise AssertionError(label)
    # The header helper is deliberately not a payload verifier.
    tentative=inspect_memory_header(body(b"\xff"))
    assert tentative["payload_validated"] is False and tentative["payload_bytes"]==1
    return [{"label":label,"frame":frame.hex()} for label,frame in out]


def native_py():
    eng=ToroidalMemoryEngine()
    legacy=eng.store("entry",{"text":"𓂀", "ratio":math.pi, "i":I64_MAX, "b":b"\x00\xff"},
                     theta=1.123456789123,phi=2.987654321987,rho=0.654321987123,ring=11)
    entry=eng.memories["entry"];eng.retrieve("entry")
    entry.weight=math.pi;entry.coord.beat=U64_MAX
    frame=encode_engine_entry(entry);restored=decode_engine_entry(frame)
    assert tag(restored.data)==tag(entry.data) and restored.id==entry.id
    assert ctag(vars(restored.coord))==ctag(vars(entry.coord))
    assert fhex(restored.weight)==fhex(entry.weight) and restored.access_count==entry.access_count
    assert any(fhex(legacy[k])!=fhex(getattr(restored.coord,k)) for k in ("theta","phi","rho"))
    # Rehydrate a native MemoryEntry then query with unmodified engine math.
    other=ToroidalMemoryEngine();other.memories[restored.id]=restored
    assert other.find_nearest(entry.coord.theta,entry.coord.phi,entry.coord.rho,entry.coord.ring)==eng.find_nearest(
        entry.coord.theta,entry.coord.phi,entry.coord.rho,entry.coord.ring)
    try: decode_engine_entry(encode_memory(NAV_DEGREES,coordinate(),{}))
    except ValueError: pass
    else: raise AssertionError("wrong profile")
    for value in [math.inf,math.nan,I64_MAX+1,I64_MIN-1,"\ud800",set(),(1,),bytearray(1)]:
        try: encode_memory(NAV_DEGREES,coordinate(),value)
        except ValueError: pass
        else: raise AssertionError("unsupported "+repr(value))
    for value in [b"\x00"*MAX_FRAME, [0]*(MAX_ITEMS+1)]:
        try: encode_memory(NAV_DEGREES,coordinate(),value)
        except ValueError: pass
        else: raise AssertionError("oversized")
    try: decode_memory(b"\x00"*(MAX_FRAME+1))
    except ValueError: pass
    else: raise AssertionError("oversized frame")


def benchmark_py(count):
    rng=random.Random(153153)
    eng=ToroidalMemoryEngine()
    for i in range(count):
        eng.store("record-"+str(i),{"text":"memory "+str(i)+" "+"data "*(i%16),"index":i,"ratio":math.pi/(i+1)},
            theta=rng.random()*math.tau,phi=rng.random()*math.tau,rho=rng.random(),ring=rng.randrange(12))
    entries=list(eng.memories.values())
    def native_record(e, rounded=False):
        return {"id":e.id,"data":e.data,"weight":e.weight,"access_count":e.access_count,
                "coordinate":e.coord.to_dict() if rounded else vars(e.coord)}
    compact=lambda x:json.dumps(x,allow_nan=False,ensure_ascii=False,separators=(",",":")).encode("utf-8")
    def exact(e):return compact({"profile":ENGINE_RADIANS,"memory":native_record(e)})
    def legacy(e):return compact(native_record(e,True))
    frames=[encode_engine_entry(e) for e in entries]
    exact_json=[exact(e) for e in entries];old_json=[legacy(e) for e in entries]
    lossy=0
    for i,e in enumerate(entries):
        x=json.loads(exact_json[i]);m=x["memory"];c=m.pop("coordinate")
        assert encode_memory(x["profile"],c,m)==frames[i]
        old=json.loads(old_json[i]);lossy+=ctag(old["coordinate"])!=ctag(vars(e.coord))
    def median(fn):
        fn();samples=[]
        for _ in range(5):
            start=time.perf_counter_ns();fn();samples.append((time.perf_counter_ns()-start)/1e6)
        return round(statistics.median(samples),3)
    return {"count":count,"codec_bytes":sum(map(len,frames)),"exact_json_bytes":sum(map(len,exact_json)),
            "legacy_rounded_json_bytes":sum(map(len,old_json)),"legacy_coordinate_losses":lossy,
            "codec_encode_ms":median(lambda:[encode_engine_entry(e) for e in entries]),
            "codec_decode_ms":median(lambda:[decode_engine_entry(x) for x in frames]),
            "exact_json_encode_ms":median(lambda:[exact(e) for e in entries]),
            "exact_json_decode_ms":median(lambda:[json.loads(x) for x in exact_json]),
            "legacy_json_encode_ms":median(lambda:[legacy(e) for e in entries]),
            "legacy_json_decode_ms":median(lambda:[json.loads(x) for x in old_json]),
            "codec_fixed_header_scan_ms":median(lambda:[inspect_memory_header(x) for x in frames]),
            "exact_json_coordinate_scan_ms":median(lambda:[json.loads(x)["memory"]["coordinate"] for x in exact_json])}


def main():
    corpus=vectors();invalid=bad_frames();native_py()
    h=hashlib.sha256(b"".join(bytes.fromhex(row["frame"]) for row in corpus)).hexdigest()
    assert h==GOLDEN_DIGEST
    count=2000
    p=subprocess.run(["node",str(Path(__file__).with_name("verify.cjs"))],
        input=json.dumps({"vectors":corpus,"invalid":invalid,"vector_digest":h,"bench_count":count},
                         ensure_ascii=True).encode(),stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=120,check=False)
    if p.returncode:
        print(p.stderr.decode(),file=sys.stderr);raise SystemExit(p.returncode)
    result={"schema":"tmn1-verification/1","recorded_at":datetime.now(timezone.utc).isoformat(),
            "vectors":len(corpus),"invalid":len(invalid),"digest":h,"python":sys.version.split()[0],
            "original_python_engine":True,"python_benchmark":benchmark_py(count),
            "typescript_verification":json.loads(p.stdout)}
    print(json.dumps(result,indent=2))


if __name__=="__main__":
    main()
