# TMN1 portable memory records (reference codec)

**Scope:** a lossless, language-independent encoding for the actual TMN-001
toroidal coordinate and supported payload types. The native navigation math and
legacy export API are deliberately unchanged. This is a codec, not a model,
new memory-retrieval algorithm, compression claim, encryption system or proof
of consciousness.

## Source profiles

Reference base: [MedinaMemorySystems ff1f08a6](https://github.com/ItsNotAILABS/MedinaMemorySystems/tree/ff1f08a6e28198033d4e24cc2cb0eecdcad5da1d).

| ID | Profile | theta | phi | rho | ring | native beat |
|---|---|---|---|---|---|---|
| 1 | NAV_DEGREES, TypeScript navigator | degrees [0,360) | degrees [0,180] | finite ≥1 | 1…12 | safe nonnegative Number |
| 2 | ENGINE_RADIANS, Python engine | radians [0,2π] | radians [0,2π] | [0,1] | 0…11 | nonnegative integer |

The TypeScript navigator's projection normally produces phi <180, but its
actual traverse operation clamps to 180 inclusive. Python's modulo may
round a tiny negative input to exactly 2π, and the codec retains that
representable endpoint rather than wrapping it. No normalization, unit
conversion, category translation, timestamp interpretation or rho scaling
is performed. Profile IDs declare source semantics as fixed by the reference
commit; they do not prove source authorship. Any different native semantics
need a separately versioned adapter or profile. The two engines do not
implement the same geometric or temporal representation.

## Wire specification

All fixed-width fields are big-endian, no padding.

| Offset | Bytes | Field |
|---:|---:|---|
| 0 | 4 | ASCII `TMN1` |
| 4 | 1 | profile ID |
| 5 | 8 | theta IEEE754 binary64 |
| 13 | 8 | phi IEEE754 binary64 |
| 21 | 8 | rho IEEE754 binary64 |
| 29 | 1 | ring unsigned integer |
| 30 | 8 | beat unsigned integer, uint64 |
| 38 | 4 | payload size uint32 |
| 42 | n | exactly one tagged payload value |

Finite floats retain every bit, including negative zero and subnormals.
NaNs and infinities are outside the domain. The JS native adapter rejects
unsafe Number coordinates' integral fields rather than rounding. The wire
beat supports uint64; decoding values above the JS safe integer limit into
the native TypeScript navigator is refused. Python live coordinates are
floats; rounded legacy coordinate dictionaries cannot reconstruct lost bits.

Payload tags:

| Tag | Value |
|---|---|
| 00 | null |
| 01 / 02 | false / true |
| 03 | finite binary64 (8 bytes) |
| 04 | signed int64, ZigZag followed by unsigned LEB128 |
| 05 | UTF-8 scalar string, length-prefix |
| 06 | raw bytes (Python bytes / JS Uint8Array sequence), length-prefix |
| 07 | array/list, item-count then recursively encoded values |
| 08 | map, item-count then length-prefixed UTF-8 key and tagged value; keys strictly increasing by unsigned UTF-8 byte order |

All lengths/counts use shortest unsigned LEB128; overlong/overflow encodings
are rejected. Payload integer types are explicit: Python `int` maps to JS
`bigint`; Python `float` and JS `number` map to binary64. Therefore Python
`2` and `2.0` are different encoded values. JS Number never guesses integer
type. Strings preserve exact Unicode scalar sequence with no normalization.
Unpaired UTF-16 surrogates and malformed UTF-8 are rejected. Map insertion
order, host-object prototypes, storage identity and Uint8Array auxiliary
properties are not payload data; maps are unordered associations. Unsupported
objects, sparse arrays, custom properties on maps/arrays, accessors, cycles,
integers outside int64 and nonfinite numbers fail closed. Do not encode
untrusted live JS objects or proxies; decode byte inputs instead.

Maximum frame 4 MiB, at most 65,536 payload nodes, maximum recursion depth 32.
Decoder checks frame length, profile and bounds, exact payload consumption,
strict canonical length encoding, sorted unique keys and UTF-8 validity.
This format does **not** authenticate bytes; a valid modified frame can decode.
Use the existing authenticated-encryption/receipt/identity boundary for any
security-critical storage or transport.

## Runtime adapters

- `src/lib/portableMemoryCodec.ts`: `encodeMemory` / `decodeMemory` implement
  wire values; `encodeNavigatorMemory` / `decodeNavigatorMemory` snapshot the
  actual public `ToroidalMemory` object including id, content, summary,
  coordinates, tags, metadata, createdAt, accessCount and resonanceScore.
- `src/xcrew-app/python/intelligence/memory_codec.py`: same wire format;
  `encode_engine_entry` reads the existing live `MemoryEntry.coord` directly,
  never the six-decimal `to_dict()`; `decode_engine_entry` reconstructs the
  native entry after profile validation, without rerunning modulo/clamp.
- `inspectMemoryHeader` / `inspect_memory_header` read only the fixed header
  for index projection. They explicitly return `payloadValidated:false` /
  `payload_validated:False`. Their output is provisional unless the exact
  frame was previously fully verified; do not use a header scan as validation.

A codec reconstructs a record, not an entire running engine, neuron state,
model KV cache, full navigator database or authorization. No existing API or
math behavior is replaced. The adapter is ready for a separately reviewed
engine persistence integration.

## Reproduce

At repository root with the existing TypeScript dev dependency installed,
Node 20+, Python 3 and the existing engine's NumPy dependency:

```sh
npx --no-install tsc --strict --target ES2020 --lib ES2020,DOM --module commonjs --noEmit src/lib/portableMemoryCodec.ts
python3 tests/memory-codec/verify.py
```

The verifier transpiles the exact original TS navigator + dependencies to a
disposable directory and runs Node; it imports the original Python engine.
Optional `TMN_TYPESCRIPT` can point to a standard preinstalled TypeScript
module. It exercises 262 same-byte vectors (256 deterministic seeded cases
plus hand-defined edge cases/manual null and int64 golden frames), 75
malformed input frames per runtime, native engine record recovery, profile
mismatch, exact IEEE754 values, map order, signed integer boundaries,
overflow/truncation, invalid Unicode and rejection limits. The frozen ordered
frame corpus SHA-256 is
`5e56e448fe9d20476da575f4bf9775b9a05e4dd47a3bde8f35ab9868b001ea1d`.

Benchmark receipt: [portable-memory-codec-receipt.json](portable-memory-codec-receipt.json).
The benchmark uses 2,000 generated **native records** per runtime, a warmup and
median of five timed batches; no outside data or user records. Exact compact
JSON includes the source profile, with all benchmark values exactly
round-trippable in that runtime; this is demonstrated by re-encoding and
comparing complete frames. The TS plain native JSON baseline omits explicit
profile. Python's rounded native legacy baseline is explicitly **lossy**;
it is not equivalent to v1's full-precision workload. JSON has no general
lossless cross-language representation of arbitrary int64, byte arrays or all
IEEE754 values without additional tags.

Expected result is a measurable storage reduction and a fast fixed-header
coordinate projection; full encode/decode is slower than native JSON because
the reference codec validates more types and canonical constraints. Never
claim end-to-end acceleration from header-only measurements. This receipt is
local performance evidence, not a production guarantee. A further pass can
evaluate streaming page storage, zero-copy fixed-field indexes, native
vectorized distance, and actual measured exact nearest-neighbor algorithms.
