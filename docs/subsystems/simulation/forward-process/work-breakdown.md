# Four-Agent Work Breakdown

**Source:** `work_history.md` (extracted from `plan.md` Appendix H) ·
**Index:** [README.md](README.md)

The forward-process implementation (phases F1–F8 + gaps G1–G4) was split across
**four agents**, one owner per file so they could work in parallel branches
without merge conflicts. This doc records who built what — useful for tracing a
module back to its design intent and tests. The phases themselves are described in
the per-subsystem docs linked below.

---

## Dependency order

```
Agent 1 (foundation: cut→K, structural core)
   ├──→ Agent 2 (kinematics, reads A1's model — no write contention)
   └──→ Agent 3 (solver integration + actuated mode; consumes A1 + A2)
              └──→ Agent 4 (viz / UI / feedback + actuation classifier)
```

Agent 3 owns the barrel `sim/index.ts` (the integration seam); Agents 2 & 4 hand
it their export names rather than editing it.

---

## Agent 1 — Structural Core & Stiffness Foundation *(G1, F1, F2)*

- **Goal:** make hinge stiffness respond to the cut pattern, and surface the
  strain/stress/energy the force loop already computes — the foundation every other
  agent reads.
- **Owns:** `sim/foldnet.ts`, `sim/model.ts`, `sim/structural.ts` *(new)*,
  `tests/structural.test.ts` *(new)*.
- **Delivers:** `FoldNetEdge.restMm`/`cutLength`; `creases.KPassive`/`restAngle`,
  `SolverParams.basePassive` with `KPassive` from real `cutLength/restMm` (closes
  G1, was `cutRatio ≡ 0`); `structural.ts` per-beam/per-crease/global mechanics +
  `facewiseMeanStrain` + reaction → `F_act`.
- **Docs:** [structural.md](structural.md), [model-and-topology.md](model-and-topology.md).
- **Done when:** `structural.test.ts` green; existing `sim.test.ts` green;
  `StructuralFrame` is a pure function of `model.position` (backend-agnostic).

## Agent 2 — Kinematics (Eq. 5) *(F3)*

- **Goal:** γ from nodal coordinates via Eq. (5), cross-checked against the solver's
  θ; folded apex-defect residual (closes roadmap item S8).
- **Owns:** `sim/kinematics.ts` *(new)*, `model/geometry.ts` *(additive:
  `computeMoleculeDeltaEpsilon`)*, `tests/kinematics.test.ts` *(new)*.
- **Delivers:** `gammaEq5`, `computeDeltaEpsilon`, `computeKinematicFrame`,
  `apexDefectResidual`; analytic δ,ε derivation.
- **Consumes:** Agent 1's `BarHingeModel` crease struct + `rest`/`position`
  (read-only).
- **Docs:** [kinematics.md](kinematics.md).
- **Done when:** kinematics tests green; runs against any `FoldScene`; geometry.ts
  change purely additive.

## Agent 3 — Solver Integration & Actuated Mode *(F4, integrator)*

- **Goal:** the paper-faithful **actuated** fold (drive creases, measure the cost),
  and stitch kinematics + structural into a per-fold `MechanicsFrame` history.
  Integrates Agents 1 & 2.
- **Owns:** `sim/forces.ts`, `sim/build.ts`, `sim/solver.ts`, `sim/index.ts` *(the
  barrel — sole owner)*, `tests/sim.test.ts` *(mode parity)*.
- **Delivers:** `accumulateForces(..., reaction?)`; `buildFoldScene(state, {mode})`
  wiring `cutRatio` from `edge.cutLength` + `setupActuatedFold`; `FoldSolver.reaction`,
  `.history`, `.sample(de)`; barrel exports for all new sim symbols.
- **Consumes:** Agent 1 (`computeStructuralFrame`, `cutLength`), Agent 2
  (`computeKinematicFrame`, `computeDeltaEpsilon`).
- **Docs:** [solver-and-modes.md](solver-and-modes.md).
- **Done when:** actuated fold stable; `MechanicsFrame` history populated; guided
  mode unchanged (regression); barrel compiles for Agents 2 & 4.

## Agent 4 — Visualization, UI, Feedback & Actuation *(F5, F6, F7, F8, G4)*

- **Goal:** the front end — field colormaps (Fig. 8), mechanics readout + scrubbed
  history, actuation verdict, and the feedback loop back into the planner (Fig. 6).
- **Owns:** `sim/actuation.ts` *(new)*, `view/sim-canvas.ts`, `view/sim-modal.ts`,
  `controller/kirigami-controller.ts`, `view/inputs-panel.ts` *(additive)*,
  `sim/gpu/shaders.ts` + `gpu/pack.ts` *(F8, optional)*.
- **Delivers:** `classifyActuation`; per-vertex strain/energy/stress colormap +
  legend + `onFrame`/`setField`; modal mode toggle / field selector / readout /
  verdict; `controller.getForwardMetrics()`/`setForwardMetrics()` + planner warning
  row tying high strain back to C5/C6 and the cut-length lever (G4).
- **Consumes:** Agent 3 (`MechanicsFrame`, `FoldMode`, `solver.sample/history`),
  Agent 1 (`StructuralFrame` fields).
- **Docs:** [actuation.md](actuation.md); UI surfaces in `tests/forward-metrics.test.ts`.
- **Done when:** modal shows live E/F/εmax/verdict; colormap tracks the scrubber;
  planner surfaces the suggestion; B/W fallback overlay present.

---

## Follow-on task — the apex strain asymmetry fix

After the four agents landed, an **apex strain asymmetry** surfaced (root cause in
`foldnet.ts`, Agent 1's file, with an Agent 3 hand-off in `build.ts`/`solver.ts`).
The first static-drive attempt was reverted in favour of per-step orbit projection.
The full story — symptom, evidence, the reverted attempt, the shipped fix, and the
test blind-spot — is in **[apex-symmetry.md](apex-symmetry.md)**.
