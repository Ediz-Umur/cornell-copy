# Apex Strain Asymmetry — Fix & History

**Modules:** `kirigami/sim/foldnet.ts` (`net.apexHub`), `kirigami/sim/build.ts`
(`apexHubOrbits`, `DRIVE_APEX_HUB`), `kirigami/sim/solver.ts` (`projectOrbit`,
`projectSymmetry`, `symmetryOrbits`) · **Tests:** `tests/structural.test.ts`,
`tests/sim.test.ts` (`apexStrainSpread`) · **Index:** [README.md](README.md)

This is an **implementation-discovered** issue (not in `plan.md`) and its fix. It
spans topology, the scene builder, the solver, and the tests, so it gets its own
doc. The current code ships the **orbit-projection** fix; an earlier static-drive
attempt was tried and reverted (history below).

---

## Symptom

In the sim's **strain-field view**, the per-face strain colormap is visibly **not
symmetric across the wedges**: an off-centre coloured patch sits at the apex hub
while the outer petals look uniform. Reproduce with the strain field on (e.g. N=8
fan, default L=100, H=100, T=1, folded to 100%).

## Root cause (measured, not guessed)

The apex hub is **under-constrained on purpose**. In `setupGuidedFold` the tips,
base-corner pairs, and valley nodes are all driven symmetrically, but the **inner
hub nodes** — the per-molecule `innerMid` points plus the polygon inner corners
near `rApex` — are deliberately left **free** (and the inner apex bar was removed
to stop integrator jitter). With no symmetric restraint, the explicit solver
settles those free DOFs into one arbitrary, lower-energy **asymmetric** basin —
a *real, computed* asymmetry in `strainPerFace`, not a rendering artifact.

**Evidence** (CPU `computeStructuralFrame`, N=8, foldPercent=1):

| Region (flat-net radius) | strain spread across the 8 wedges | verdict |
|---|---|---|
| Outer rim (r≈0.66) | ~0.002% | symmetric |
| Mid panels (r≈0.38) | ~5% | mild (handed-triangulation) |
| **Apex faces (r≈0.07)** | **~36–40%** | **real asymmetry** |

A convergence sweep (apex spread vs solver iters: 4k→36.3%, 10k→39.5%, 30k→40.1%,
80k→36.4%) **plateaus** — an asymmetric *equilibrium*, not under-relaxation or
float round-off. Projecting the free hub nodes onto the N-fold symmetric subspace
during the solve drops the spread to ~5.7% (rim level), proving the hub is the
cause.

---

## The `net.apexHub` contract (`foldnet.ts`)

`apexHub: number[]` is an **additive** field exposing the free apex-region node
ids, **orbit-major**: `apexHub[o·N + k]` is orbit `o`, wedge `k`, with three
N-fold rotational orbits —

- orbit 0 = per-molecule `innerMid`
- orbits 1–2 = the polygon inner corners (`polyInnerR`, `polyInnerL`)

Within each orbit the nodes share one flat radius and are spaced by `τ = 2π/N`, so
wedge `k` is wedge 0 rotated by `k·τ`. Collecting the field does not change vertex
ordering, so the free-hub baseline fold is **bit-for-bit unchanged** when the fix
is off.

---

## The shipped fix — per-step orbit projection (hub stays free)

`build.ts::apexHubOrbits(net)` slices `apexHub` into its three orbits
(`[innerMid, polyInnerR, polyInnerL]`), or returns `undefined` when the net has no
full hub (test meshes, `apexHub.length < 3N`). `buildFoldScene` assigns them to
`solver.symmetryOrbits` **only in guided mode and only when `DRIVE_APEX_HUB`** (or
the per-call `opts.driveApexHub`) is on.

`solver.ts::projectOrbit(m, ids, N)` projects one orbit onto its symmetric
subspace: align each node by `−k·τ`, average, rotate the mean back by `+k·τ`, and
zero the projected nodes' velocity so the correction injects no energy. This
removes **only the asymmetric component**, leaving each ring's *natural*
radius/height — so the hub stays on its true folded locus (symmetric **and**
near-isometric).

Wiring:

- `FoldSolver.step()` calls `projectSymmetry()` every `symmetryInterval` (= 5)
  steps once `symmetryOrbits` is set.
- `FoldSolver.solve()` does one **final** `projectSymmetry()` after the ease, so
  the displayed/measured state is symmetric.
- `DRIVE_APEX_HUB = false` (or `driveApexHub: false`) ⇒ `symmetryOrbits` stays
  `undefined` ⇒ no projection ⇒ **exact pre-fix free-hub output** (one-line revert).
- **Actuated mode is never projected** — its apex asymmetry may be genuine
  buckling and must not be masked.

**Measured with projection** (every 5 steps + final projection):

| N | apex spread | mean strain (vs free-hub baseline) | max strain (vs baseline) |
|---|---|---|---|
| 6 | **0.0%** | 0.088 (0.082) | 0.336 (0.336) |
| 8 | **0.0%** | 0.218 (0.221) | 1.218 (1.218) |

Symmetric **and** isometric; tip height H and base radius R preserved.

---

## History — the reverted static-drive attempt

The first fix (Option B in the work log) instead **drove** the hub to a static
symmetric goal (flat-net angle at radius `0.5·r_flat`, height `H`). It was
**reverted** because a static drive of a *partial* hub cannot symmetrise the apex:
pinning only the `innerMid` ring while the `polyInner` corners stay free just
pushes the buckling onto the polyInner-adjacent faces — **N=6 went from ~38% to
~80%** spread, and N=8 stayed at ~11.5% (> 6% target), with mean strain rising too.
The projection fix replaced it entirely; the `APEX_HUB_RADIUS`/`APEX_HUB_HEIGHT`
goal plumbing was removed (`FoldSceneOptions` now exposes only `driveApexHub`).

If you read an older draft of [solver-and-modes.md](solver-and-modes.md) describing
a static `APEX_HUB_RADIUS`/`APEX_HUB_HEIGHT` drive, that is the reverted approach.

---

## Test coverage — and the blind spot that hid the bug

The green suite once hid the broken static fix because the old `apexClusterSpread`
helper built its cluster signature with **coarse rounding**
(`round(r*50)_round(ang*100)`) and kept **only the single smallest-radius
cluster**. The apex has **two distinct face-types at the same radius** (one
touching `innerMid`, one touching `polyInner`); the rounding aliased them and the
test reported only the symmetric one, never the co-radial ~80% cluster.

The fix (now in both `tests/structural.test.ts` and `tests/sim.test.ts`) is
`apexStrainSpread(net, strainPerFace, innerRings = 3)`:

- signature on the **full** `(r, angle mod τ)` (no collapsing rounding);
- evaluate the **worst** spread among the few innermost-radius clusters, not just
  the single innermost — so the assertion actually has teeth.

**Acceptance criteria** (all met by the projection fix):

- Apex-face strain spread ≤ ~6% (projection gives 0%).
- Mean/peak strain not materially worse than the free-hub baseline (projection
  matches it); tip height ≈ H and base radius ≈ R within ~1%.
- Guided regression and actuated mode unchanged; `DRIVE_APEX_HUB = false`
  reproduces the pre-fix output exactly.

For N ∈ {6, 8}: build a guided scene, solve to fold 1.0, compute `strainPerFace`,
and assert the worst within-cluster spread ≤ 0.06 against the
`driveApexHub: false` baseline.

---

See also: [solver-and-modes.md](solver-and-modes.md) (the solver/build seam this
plugs into), [structural.md](structural.md) (`strainPerFace`, the measured field),
[work-breakdown.md](work-breakdown.md) (who owned which slice of this fix).
