# Solver & Fold Modes

**Modules:** `kirigami/sim/solver.ts`, `kirigami/sim/build.ts`,
`kirigami/sim/forces.ts` · **Paper:** DETC2019-97557 §3.2 / G3 ·
**Index:** [README.md](README.md)

This is the integration seam where the [kinematic](kinematics.md) and
[structural](structural.md) read-outs are sampled per fold step, and where the two
fold modes (guided vs actuated) are set up.

---

## `solver.ts` — `FoldSolver` + `MechanicsFrame` history

`FoldSolver` is the CPU reference twin of the GPU path. It runs Gershenfeld's
explicit bar-and-hinge integration: per `step()` it computes face normals, crease
fold angles, accumulates axial/crease/face/damping forces, then does one
forward-Euler update.

Forward-process additions:

- **`reaction: Float32Array`** (3N) — per-node anchor reaction captured by
  `accumulateForces` *before* it zeroes forces on fixed nodes (the actuated-mode
  `F_act` source).
- **`history: MechanicsFrame[]`** — frames sampled through the fold.
- **`meanKineticEnergy()`** — equilibrium gauge: `Σ ½·m·|v|² / N` over free nodes.
  Sample `F_act` only once this falls below tolerance, so the captured reaction
  reflects a settled (quasi-static) load rather than transient dynamics (plan
  Appendix G / Risk §10).
- **`sample(de) → MechanicsFrame`** — pairs `computeKinematicFrame` with
  `computeStructuralFrame`, passing `reaction` **only** when no node is `driven`
  (i.e. actuated mode), so `actuationForce` is finite there and `NaN` in guided
  mode. Appends the frame to `history`.
- **`symmetryOrbits?: number[][]`, `symmetryInterval = 5`, `projectSymmetry()`,
  `projectOrbit(m, ids, N)`** — the apex-symmetry fix (guided mode only). `step()`
  projects the free apex-hub orbits onto their N-fold symmetric subspace every
  `symmetryInterval` steps; `solve()` does a final projection so the settled apex
  is symmetric. `undefined` orbits ⇒ no projection. See
  [apex-symmetry.md](apex-symmetry.md) for the full mechanism and rationale.

`solve(iters, targetFold)` eases `foldPercent` toward the target
**quasi-statically** (exponential approach at rate 0.004 per step, not a linear
slam) so the explicit integrator stays near equilibrium and settles to low strain;
a fast ramp injects energy the integrator can't dissipate. It calls
`projectSymmetry()` once after the ease.

```ts
interface MechanicsFrame {
  kinematic: KinematicFrame;     // see kinematics.md
  structural: StructuralFrame;   // see structural.md
}
```

---

## `build.ts` — two fold modes

`buildFoldScene(state, opts?) → FoldScene` builds FoldNet → bar-and-hinge model →
solver. **Both** modes wire the kirigami stiffness coupling from the **real**
per-edge cut length via `cutRatioFromCutLength` (`min(0.95, cutLength/restMm)`),
closing **G1** (the actuator crease stiffness, which previously defaulted to a
hardwired `() => 0`). See [model-and-topology.md](model-and-topology.md) for the
passive-`KPassive` half of the same coupling.

### `mode: "guided"` (default)

Boundary nodes are driven rest→goal by `setupGuidedFold`:

- apex tips → `(0, 0, H)`
- each molecule's outer-corner pair → the merged base-ring vertex at radius R
- valley-convergence nodes → an inside tuck (radius `0.7·R`, height `0.1·H`) so the
  molecule tucks into the pyramid volume rather than buckling outward

Fast, crisp, deterministic — the kinematic reference. `actuationForce = NaN`
(driven nodes carry the kinematic drive, not a reaction).

**Apex-symmetry fix (guided only) — implementation-discovered, not in the plan.**
The free apex hub (`net.apexHub`) would otherwise settle into an arbitrary
asymmetric basin (~36–38% wedge-to-wedge strain spread). `setupGuidedFold` leaves
the hub **free**; `buildFoldScene` instead hands its three N-fold orbits to the
solver (`solver.symmetryOrbits`), which **projects** them onto the symmetric
subspace every few steps — symmetric *and* near-isometric, unlike a static drive
which over-strains. Reversible via the `DRIVE_APEX_HUB` switch or
`opts.driveApexHub`; **never applied in actuated mode**. The full story (symptom,
evidence, why the earlier static drive was reverted, the test fix) is in its own
doc: **[apex-symmetry.md](apex-symmetry.md)**.

### `mode: "actuated"` (paper-faithful, G3)

`setupActuatedFold` pins **one base edge `(a, b)`** plus a **third non-collinear
base node `c`** as the anchor and drives **nothing** kinematically:

- The base edge removes translation + two rotations; the third base node removes
  the last rotational DOF.
- All three are `fixed && !driven` — exactly what `structural.ts` sums as the
  anchor reaction.
- Leaving `model.driven` all-zero is what makes the fold **force-driven**: the
  crease actuator springs (`targetTheta · foldPercent`) fold the truss, so the
  anchor reaction = required actuation force and the strain/energy are the genuine
  cost of folding (the reading of Figure 8).
- Non-pyramid meshes (test fixtures, `basePairs.length === 0`) anchor nothing.

`singleHingeModel(target, kFold?)` is a two-triangle fixture for unit-testing the
crease math.

---

## `forces.ts` — reaction capture (G3)

`accumulateForces(m, lastTheta, foldPercent, reaction?)` gained the optional
`reaction` parameter. When present, it copies the accumulated force on each fixed
node into `reaction[3i..]` **before** zeroing that node's force (the zeroing is
what keeps fixed nodes from moving). That captured value *is* the constraint
(reaction) force — the physics is otherwise unchanged, and the structural reads
happen later in [structural.md](structural.md), keeping the hot loop lean.

---

## Validation

- Actuated fold reaches apex height H within 5% for N = 4, 6; `F_act` finite, > 0,
  and increases with `basePassive`.
- Mode parity: guided vs actuated reach the same final shape (apex height, base
  radius within 5%) but only actuated reports finite `F_act`.
- Guided-mode regression unchanged (the shared tripwire).

Tests: `tests/sim.test.ts`, `tests/structural.test.ts`, `tests/kinematics.test.ts`.

See also: [model-and-topology.md](model-and-topology.md) (cut→K, the model the
solver steps), [README.md](README.md) (data flow, units).
