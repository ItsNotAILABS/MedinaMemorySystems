# TMN-001: exact indexed nearest-neighbor retrieval

This pass extends **the existing** TypeScript navigator at the verified
[TMN1 codec review base](https://github.com/ItsNotAILABS/MedinaMemorySystems/tree/b6da99dd2c9d05d48839d9763f6467ac56ea6a44).
No original coordinate projection, toroidal distance formula, ring adjacency,
Python geometry, or codec wire format is replaced. It fixes the geometric
*search* problem, not semantic relevance or human-like recall.

## Reproduced failure

The original angular grid examines adjacent cells (±1 around the anchor) once
the candidate set contains at least 2k rows. This test is made **before** ring
filtering and ignores depth and temporal distance.

Two minimal native fixtures establish the problems:

1. Six nearby ring-2 entries, three more distant ring-1 entries, k=3 and
   ringFilter=1. The original mode returns **0** even though three eligible
   records exist. Exact mode returns all three.
2. Four nearby angular entries have depth ≥1000 and beat 50000, while two
   entries at theta 90°/95° have the anchor's rho, ring and beat. k=2.
   Original fixed-neighborhood selection misses both true nearest ids.
   Exact mode returns both under the original weighted metric.

No data from users or external services is needed for either reproduction.

## New explicit mode

```ts
const nav = new ToroidalMemoryNavigator({knnMode: 'exact'});
const memory = nav.store('memory evidence');
const nearest = nav.knn(memory.coordinates, 8, memory.coordinates.ring);
const {memories, stats} = nav.knnExactWithStats(memory.coordinates, 8);
const originalApproximate = nav.knnApproximate(memory.coordinates, 8);

const frame = encodeNavigatorMemory(memory);
const restored = new ToroidalMemoryNavigator({knnMode: 'exact'});
restored.restorePortableMemory(frame);
```

An instance created with no options remains **legacy-approximate**. This is
necessary because the old API exposes mutable live record objects; callers
might have been assigning new coordinates directly. An exact index must not
silently cache mutable coordinates. In the explicit exact mode, id and
coordinate object are protected from replacement/mutation; coordinates are
updated only through the native update/delete/store methods. Content,
metadata and local access-count behavior remain native, with an explicit
overflow denial rather than silent integer precision loss. Callers may ask
for the original approximate operation even in exact mode. The existing
full-scan `query` method and its filtering/resonance semantics remain in
place; it is not benchmarked as an indexed query replacement.

Restoring a record invokes the **complete** TMN1 body decoder and the native
navigator adapter before any index mutation. Wrong profiles, malformed
payloads, duplicate ids and unsafe beat values are denied. A header-only
projection is not sufficient. The local auto-beat advances past the latest
explicit or restored beat; a maximum safe beat can be retained but allocation
of another unsafe beat is refused. Imported access counts remain attached
to their records; the local navigator's aggregate counter measures local
accesses. This is an in-memory native record restore, not a durable database,
authenticated transfer, or entire process restore.

## Why pruning is exact

Cells are 30° x 30° in the existing **degree** profile (72 maximum cells).
Each occupied cell tracks actual extrema of theta, phi, rho and beat, plus a
12-bit membership mask for rings. Ring-specific buckets have independently
maintained bounds and exact membership. Mutation marks affected bounds dirty;
they are rebuilt from the current bucket entries before the next search.

For a circular interval [lo, hi] within a cell:

- If the anchor is inside, the admissible component lower bound is zero.
- Otherwise it is the smaller value of the native wrapped angular distance
  to the two interval endpoints. Under the native circular distance an
  interior point cannot have a smaller distance than both endpoints.
- For rho and beat use the ordinary distance to their closed interval.
- For ring use the smallest native circular ring distance among the
  membership mask. A filtered ring selects its own bucket.

For a native nonnegative weight vector w and these five lower bounds
b_theta, b_phi, b_rho, b_ring, b_beat, the cell score is

```
B = sqrt(w_theta*b_theta*b_theta + w_phi*b_phi*b_phi
       + w_rho*b_rho*b_rho + w_ring*b_ring*b_ring
       + w_beat*b_beat*b_beat)
```

It uses the same order of nonnegative arithmetic and square root as the
existing native metric. Each component bound is no larger than that of any
entry in the cell; the nonnegative floating operations are monotone, so B
is a lower bound for this metric. A nonfinite bound conservatively becomes
zero (scan rather than assert a prune). We snapshot the anchor once. The
phi endpoint 180 belongs to the final cell; wrap-aware distance to the
zero seam remains zero. Invalid degree-profile coordinates are refused
rather than modulo-normalized or guessed from the separate radian profile.

Search visits cells in ascending B and retains a bounded max-heap of the
best k (distance, ID) entries. A cell is pruned only if B is **strictly**
greater than the current worst retained distance. Equality is visited
because another equal-distance entry can sort earlier by ID. Ordering is
distance followed by code-unit lexical ID, not locale or insertion order;
Infinity ties are compared without subtracting Infinity from Infinity.

Worst case still scans all eligible records. A broad cell envelope may be
loose. The index duplicates some maps and geometry and has extra mutation/
build work; there is no universal logarithmic-time or memory-saving claim.
This algorithm is exact for the specified metric, not arbitrary metrics,
not a learned embedding, and not a claim that the native hash projection
is semantically meaningful.

## Validation and measured results

[Local receipt](exact-toroidal-knn-receipt.json) is from Node 24.24.0 and
TypeScript 5.9.3 with exact native sources. Strict typecheck of the new index,
codec and navigator against the actual source type dependencies passed.
The untouched 68 original Jest-style declarations pass under Node's actual
test lifecycle with a minimal mapping of the original assertion subset;
this **is not** a full repository Jest run. Five new test groups passed
(including 640 seeded query/mutation comparisons against the independent
full-score and full-sort oracle, plus seam, extrema, tied ordering,
profile/body/overflow rejection and mutation edge fixtures). All 262
cross-runtime TMN1 golden frames and 75 malformed frames per runtime passed
again through the prior codec verifier.

| Native records | 1,000 | 10,000 |
|---|---:|---:|
| Exact/expected top-k parity | 320/320 | 320/320 |
| Original approximate mean recall | 66.15% | 68.63% |
| Original underfilled queries (of 240) | 21 | 0 |
| Warm exact, median 240-query batch | 15.515 ms | 199.624 ms |
| Warm full scan + sort, same oracle | 69.707 ms | 823.443 ms |
| Measured exact vs full scan + sort | 4.49x | 4.12x |
| Warm original approximate | 23.079 ms | 331.477 ms |
| Exact scored / eligible candidates | 104,627/185,039 | 1,038,216/1,849,802 |
| Exact native construction | 24.594 ms | 209.803 ms |
| Original native construction | 7.532 ms | 103.038 ms |
| Exact full-body validated restore | 18.836 ms | 351.973 ms |
| First exact query | 2.336 ms | 4.863 ms |
| First full-scan query | 1.401 ms | 6.102 ms |

The workload includes uniform coordinates, depth/beat-dominant ranges,
and seam-clustered records, ring filters and query sizes 1–24. The 240
fixed seeded holdouts per population are followed by 80 further queries
after 25 updates, 25 deletions and 10 restores. Legacy and exact results
use the same native records/ids. Warm timings include a 20-query warmup
and the median of three 240-query batches. The comparison baseline is full
scan **and sort**, as used by the existing full query; an optimized
full-scan heap baseline is not claimed. Restore timings exclude frame
creation. Exact mode updates access counts; the brute oracle is read-only.
First-query/build performance is not uniformly faster (notably the 1k
cold build/query). Timing varies across hosts, data, filter and runtime.
No production or semantic retrieval improvement is implied.

Re-run in the repository root with existing dependencies:

```sh
node --test tests/memory-knn/verify.cjs
python3 tests/memory-codec/verify.py
```

Both verifier scripts support `TMN_TYPESCRIPT` pointing to a standard locally
installed TypeScript module. No user data, network services, API credentials
or financial operations are involved.
