# Forward Process — Implementation Documentation

This folder documents the implemented **forward process** of AKDE — the coupled
**kinematic + structural** analysis of the fold that reads out dihedral angle,
stress, strain, mechanical energy, and required actuation force, after the design
in [`plan.md`](../../../../plan.md) (Liu, Chuang, Sang & Sabin, *Programmable Kirigami*,
DETC2019-97557, §3.2, Eqs. 5–6, Figs. 6–8).

**Status:** implemented and merged. The four-agent work breakdown in `plan.md`
Appendix H landed on `fwd/integration` (commits `ed2a393` A1, `644ac82` A2,
`5370897` A3, `18324be` A4, merged at `4e75f45`). All five new/edited sim modules
and their tests are in the tree.

These docs are the **implementation-synchronized** companion to `plan.md`: the
plan is the design intent; these record what the code actually does and where it
diverged from or refined the plan. Where code and a doc disagree, trust the code
and update the doc in the same change (the repo's standing rule, see
[`../../README.md`](../../README.md)).

---

## Subsystem files

| Doc | Module(s) | Paper | Covers |
|-----|-----------|-------|--------|
| [kinematics.md](kinematics.md) | `kirigami/sim/kinematics.ts` | Eq. (5), Fig. 7 | dihedral γ, δ/ε, apex-defect residual, nodal trajectory |
| [structural.md](structural.md) | `kirigami/sim/structural.ts` | Eq. (6), Fig. 8 | per-beam strain/stress/energy, per-crease moment/energy, global energy, actuation force |
| [actuation.md](actuation.md) | `kirigami/sim/actuation.ts` | §4 | actuator-class verdict from moment/energy |
| [solver-and-modes.md](solver-and-modes.md) | `sim/solver.ts`, `sim/build.ts`, `sim/forces.ts` | §3.2 / G3 | `MechanicsFrame` history, guided vs actuated modes, reaction capture |
| [model-and-topology.md](model-and-topology.md) | `sim/foldnet.ts`, `sim/model.ts` | Eq. (6) / G1 | cut→K coupling, `KPassive`, `restAngle`, `cutLength`/`restMm` |
| [apex-symmetry.md](apex-symmetry.md) | `sim/solver.ts`, `sim/build.ts`, `sim/foldnet.ts` | — (post-merge fix) | apex strain asymmetry: `net.apexHub`, orbit projection, test blind-spot |
| [work-breakdown.md](work-breakdown.md) | (history) | Appendix H | four-agent file ownership, deliverables, dependency order |

Cross-cutting material (data flow, units, validation, divergences, scope) lives in
this README so the subsystem files stay focused on their own module.

---

## Orientation

The forward process turns the flat kirigami net into the folded 3D pyramid and,
in doing so, **measures the mechanical cost of folding** so a designer can (a)
pick an actuator and (b) revise the cut pattern. It is *not* "play the fold to the
answer" — that is only the `guided` reference mode.

Two analyses run as **pure CPU post-passes over `model.position`**, so they work
identically after the CPU or GPU solver step (the GPU path syncs positions back
into `model.position` before they run). They are tied together per fold step by
`FoldSolver.sample()` into a `MechanicsFrame`, accumulated in `solver.history` so
the UI scrubber can show the mechanics evolving through the fold.

---

## Data flow

```
buildFoldScene(state, {mode})
        │
   foldnet.ts (cutLength/restMm, topology)          → model-and-topology.md
        │
   model.ts (KPassive per crease from cut length;
             restAngle; actuator k/targetTheta)      → model-and-topology.md
        │
   FoldSolver.step()  ×N                             → solver-and-modes.md
     (guided: drive boundary;  actuated: relax against anchor)
        │  every held foldPercent, after relaxation
   FoldSolver.sample(de)
        ├── computeKinematicFrame  → γ (Eq. 5), apex-defect, snapshot  → kinematics.md
        └── computeStructuralFrame → strain/stress/energy, F_act       → structural.md
        │
   MechanicsFrame → solver.history
        │
   view (sim-canvas colormap, sim-modal readout)
   + controller.getForwardMetrics() → planner (G4)
```

The mechanics **numbers** need no shader change — `kinematics.ts`/`structural.ts`
run on `model.position` regardless of backend. The reserved `position.w` GPU
strain channel (plan F8) is an optional per-pixel-coloring speedup, not a
correctness requirement.

---

## Units & what is physically meaningful (plan §4.6)

`foldnet.ts` scales coordinates by `scale = 1/maxR` for solver stability, so:

| Quantity | Scaling | How it's reported |
|----------|---------|-------------------|
| strain ε = (l−l0)/l0 | **scale-invariant** (a ratio) | as-is — the robust, physical output |
| axial force N = k·Δl | scale-invariant (EA const) | as-is, relative to EA |
| hinge moment M = K·Δθ | ∝ scale | divide by `meta.scale` to compare sizes |
| energy U = ½k·Δl² | ∝ scale | divide by `meta.scale` to compare sizes |

`EA` and the hinge gains are **solver constants, not a calibrated modulus**, so
absolute force/energy are **relative** (label them "relative" in any UI until the
user supplies a real modulus). The **dimensionless strain field is the
physically meaningful output** — directly comparable to a material's failure
strain (e.g. the auxetic bonding limit in DETC §4.2).

---

## Validation & tests

| Paper artifact | Check | Test file |
|----------------|-------|-----------|
| Eq. (5) dihedral (Fig. 7) | `sinGammaEq5 ≈ sin(π − θ)` < 1e-3 across foldPercent {.25,.5,1} × N {3,4,6}; δ,ε measured ≈ analytic | `tests/kinematics.test.ts` |
| Eq. (6) `K d = F x`, K from cut | single hinge: `U = ½·K·Δθ²`, `M = K·Δθ`; flat net strain/energy ≈ 0; longer cut ⇒ lower K ⇒ lower energy | `tests/structural.test.ts` |
| C1/C2 on folded geometry (S8) | apex-defect residual < 1e-2 at foldPercent 1 | `tests/kinematics.test.ts` |
| §4 actuation method | band thresholds; verdict changes when cut length (→K) crosses a band | `tests/actuation.test.ts` |
| Fig. 6 feedback loop (G4) | forward metrics return to planner with hot-crease + cut-length suggestions | `tests/forward-metrics.test.ts` |

Run: `npm run test` (vitest). Guided-mode regression is the shared tripwire — the
forward-process work must not change v1 geometry, the C1–C6 constraints,
validation, or SVG/FKLD export.

---

## Divergences from `plan.md`

The implementation followed the plan closely; the substantive refinements (each
detailed in its subsystem file):

1. **`sinGammaEq5` + `gammaConsistencyError`** added for branch-safe validation
   over the full fold range — see [kinematics.md](kinematics.md).
2. **`apexDefectResidual` fully implemented** (plan shipped a `return 0` stub) —
   see [kinematics.md](kinematics.md).
3. **Apex strain-asymmetry fix** (`DRIVE_APEX_HUB`, `net.apexHub`, solver orbit
   projection) — an implementation-discovered fix not in the plan; a first
   static-drive attempt was reverted in favour of per-step symmetry projection —
   see [apex-symmetry.md](apex-symmetry.md).
4. **G1 cut→K wired in two places** (actuator stiffness + passive `KPassive`) —
   see [model-and-topology.md](model-and-topology.md).

---

## Scope boundaries (unchanged from plan §11)

- Reduced-order bar-and-hinge truss, **not** continuum FE; no `.inp` export.
- Eq. (6) `Kd = Fx` is read as `F = K·d` per hinge (x treated as notational unity).
- Passive `KPassive`/`basePassive` and the actuator `kFold` are distinct,
  documented constants.
- Stress/energy are **relative** until a modulus is supplied.
- Material-library reinforcement (K boost) defers to FKLD
  `fkld:faces_structuralRole`.

---

## References

- **[LS]** Liu, Chuang, Sang & Sabin (2019), *Programmable Kirigami*,
  DETC2019-97557 — §3.2, Eqs. (5)–(6), Figs. 6–8 (primary authority).
- **[SG]** Schenk & Guest (2011), *Origami Folding: A Structural Engineering
  Approach* — pin-joint truss framework.
- **[GDG]** Ghassaei, Demaine & Gershenfeld, *Fast, Interactive Origami Simulation
  using GPU Computation* — the bar-and-hinge solver.
- Project docs: [`plan.md`](../../../../plan.md) (forward-process design),
  [`theory/plan.md`](../../../../theory/plan.md) (inverse process),
  [`theory/sim-ecs.md`](../../../../theory/sim-ecs.md) (sim architecture),
  [`docs/subsystems/simulation/`](../) (the broader simulation subsystem docs).
