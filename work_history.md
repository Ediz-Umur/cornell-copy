# Four-Agent Work Breakdown — Agent Jobs

Extracted from `plan.md` Appendix H. The implementation (phases F1–F8 + G1–G4)
is split across **four agents**, one owner per file so they can work in parallel
branches without merge conflicts.

## Agent 1 — Structural Core & Stiffness Foundation  *(G1, F1, F2)*

- **Goal:** make hinge stiffness respond to the cut pattern, and surface the
  strain/stress/energy the force loop already computes. This is the foundation
  every other agent reads.
- **Owns (writes):** `kirigami/sim/foldnet.ts`, `kirigami/sim/model.ts`,
  `kirigami/sim/structural.ts` *(new)*, `tests/structural.test.ts` *(new)*.
- **Delivers:**
  - `FoldNetEdge.restMm` + `cutLength` populated in `buildFoldNet` (Appendix B.1).
  - `creases.KPassive`/`restAngle`, `SolverParams.basePassive`; `KPassive` derived
    from real `cutLength/restMm` (Appendix B.2) — **closes G1** (today `cutRatio≡0`).
  - `structural.ts` per Appendix A.2: per-beam strain/stress/energy, per-crease
    moment/energy, global `E`, `maxStrain`, `facewiseMeanStrain`, reaction→`F_act`.
- **Consumes:** nothing upstream (foundation).
- **Tests:** Appendix D.1 — single-hinge `U=½KΔθ²`/`M=KΔθ`; flat baseline ≈ 0;
  cut-length monotonicity (longer cut ⇒ lower K ⇒ lower E).
- **Done when:** `structural.test.ts` green; existing `sim.test.ts` still green;
  `StructuralFrame` is a pure function of `model.position` (backend-agnostic).

## Agent 2 — Kinematics (Eq. 5)  *(F3)*

- **Goal:** the paper's kinematic analysis — γ from nodal coordinates via Eq. (5),
  cross-checked against the solver's θ; folded apex-defect residual (closes S8).
- **Owns (writes):** `kirigami/sim/kinematics.ts` *(new)*,
  `kirigami/model/geometry.ts` *(additive only: `computeMoleculeDeltaEpsilon`)*,
  `tests/kinematics.test.ts` *(new)*.
- **Delivers:** `gammaEq5`, `computeDeltaEpsilon`, `computeKinematicFrame`,
  `apexDefectResidual` per Appendix A.1; analytic δ,ε derivation (Appendix F).
- **Consumes:** Agent 1's `BarHingeModel` crease struct + `rest`/`position`
  (read-only — no write contention).
- **Tests:** Appendix D.2 — `gammaEq5 ≈ π − θ` < 1e-3 over N∈{3,4,6} ×
  foldPercent∈{.25,.5,1}; measured δ,ε ≈ analytic < 1e-6; folded apex-defect < 1e-2.
- **Done when:** kinematics tests green; runs against any `FoldScene`; no edits to
  files owned by Agents 1/3/4 (geometry.ts change is purely additive).

## Agent 3 — Solver Integration & Actuated Mode  *(F4, integrator)*

- **Goal:** add the paper-faithful **actuated** fold (drive creases, measure the
  cost) and stitch kinematics + structural into a per-fold `MechanicsFrame`
  history. This agent integrates Agents 1 & 2.
- **Owns (writes):** `kirigami/sim/forces.ts`, `kirigami/sim/build.ts`,
  `kirigami/sim/solver.ts`, `kirigami/sim/index.ts` *(the barrel — sole owner;
  adds every new export)*, `tests/sim.test.ts` *(update: mode parity)*.
- **Delivers:**
  - `accumulateForces(..., reaction?)` capturing fixed-node reactions (Appendix B.3).
  - `buildFoldScene(state, {mode})` that **wires `cutRatio` from `edge.cutLength`**
    (uses Agent 1's data) + `setupActuatedFold` (Appendix B.4).
  - `FoldSolver.reaction`, `.history`, `.sample(de)` (Appendix B.5) calling Agent 1's
    `computeStructuralFrame` and Agent 2's `computeKinematicFrame`.
  - Barrel exports for all new sim symbols incl. Agent 4's `actuation.ts` (Appendix B.6).
- **Consumes:** Agent 1 (`computeStructuralFrame`, `cutLength`), Agent 2
  (`computeKinematicFrame`, `computeDeltaEpsilon`).
- **Tests:** mode parity (guided vs actuated reach same shape ±5%; only actuated
  reports finite `F_act`); actuated reaches H ±5% for N=4,6; reaction sampling per
  Appendix G (KE-equilibrium gate).
- **Done when:** actuated fold stable; `MechanicsFrame` history populated; guided
  mode unchanged (regression); barrel exports compile for Agents 2 & 4.

## Agent 4 — Visualization, UI, Feedback & Actuation  *(F5, F6, F7, F8, G4)*

- **Goal:** the front end of the forward process — field colormaps (Fig. 8),
  mechanics readout + scrubbed history, actuation verdict, and the feedback loop
  back into the planner (Fig. 6).
- **Owns (writes):** `kirigami/sim/actuation.ts` *(new)*,
  `kirigami/view/sim-canvas.ts`, `kirigami/view/sim-modal.ts`,
  `kirigami/controller/kirigami-controller.ts`,
  `kirigami/view/inputs-panel.ts` *(additive: warning/suggestion row)*,
  `kirigami/sim/gpu/shaders.ts` + `gpu/pack.ts` *(F8, optional)*.
- **Delivers:**
  - `actuation.ts` `classifyActuation` (Appendix A.3).
  - `SimCanvas`: per-vertex strain/energy/stress colormap + legend + `onFrame`/
    `setField` (Appendix C optional GPU `.w` strain channel; §5.4/§5.5).
  - `SimModal`: mode toggle, field selector, mechanics readout, verdict (Appendix E.1).
  - `controller.getForwardMetrics()`/`setForwardMetrics()` + planner warning row
    tying high strain back to C5/C6 and the cut-length lever (Appendix E.2) — **G4**.
- **Consumes:** Agent 3 (`MechanicsFrame`, `FoldMode`, `solver.sample/history`,
  `buildFoldScene({mode})`), Agent 1 (`StructuralFrame` fields for coloring).
- **Tests:** `actuation` threshold table (band crossings); controller test
  (high-strain state → suggestion naming hot creases); manual QA of colormaps;
  GPU-vs-CPU strain parity < 1e-3 if F8 shipped.
- **Done when:** modal shows live E/F/εmax/verdict; colormap tracks the scrubber;
  planner surfaces the suggestion; B/W fallback overlay present.

---

# New Task — Fix the Apex Strain Asymmetry  *(assigned: Agent 1, with a small Agent 3 hand-off)*

> **Owner:** Agent 1 (root cause is in `foldnet.ts`, A1's file). Requires one small,
> coordinated edit in `build.ts` (A3's file) — see "Agent 3 hand-off" below.
> **Mode scope:** **guided mode only.** Do **not** apply in actuated mode.
> **Reversibility (required):** gate the whole behaviour behind a single named
> boolean constant so it can be flipped off in one line if it regresses anything.

## Symptom

In the sim's **strain field view**, the per-face strain colormap is visibly
**not symmetric across the wedges** — there is an off-centre coloured patch right
at the apex hub, while the outer petals look uniform. Reproduce with the strain
field on (e.g. N=8 fan, default L=100, H=100, T=1, fold to 100%).

## Root cause (measured, not guessed)

The apex hub is **under-constrained on purpose**. In `setupGuidedFold` (`build.ts`):
- all N tips are driven to the *same* point `(0,0,H)` — symmetric;
- base-corner pairs and valley nodes are driven symmetrically;
- but the **inner hub nodes** — the per-molecule `innerMid` points (`foldnet.ts:187`)
  plus the polygon inner corners near radius `rApex` — are deliberately left **free**
  ("the apex-region nodes stay free and relax around it", `build.ts:96`), and the
  inner bar across the apex was removed to stop integrator jitter (`foldnet.ts:138`).

With no symmetric restraint, the explicit solver settles those free hub DOFs into
one arbitrary, lower-energy **asymmetric** basin. That is a *real, computed*
asymmetry in `strainPerFace`, not a rendering artifact and not round-off.

**Evidence (CPU `computeStructuralFrame`, N=8, foldPercent=1):**

| Region (flat-net radius) | strain spread across the 8 wedges | verdict |
|---|---|---|
| Outer rim (r≈0.66) | ~0.002% | symmetric (rendering only) |
| Mid panels (r≈0.38) | ~5% | mild (handed-triangulation) |
| **Apex faces (r≈0.07)** | **~36–40%** | **real asymmetry** |

Convergence sweep (apex spread vs solver iters): 4k→36.3%, 10k→39.5%, 30k→40.1%,
80k→36.4%. It **plateaus, does not shrink** → an asymmetric *equilibrium*, i.e. not
under-relaxation and not float round-off.

**Proof the hub is the cause:** projecting the free hub nodes onto the N-fold
symmetric subspace every ~20 steps during the solve drops the apex spread from
**~36–40% → 5.7%** (down to the rim/mid level; the residual ~5% is the separate
handed-diagonal-triangulation effect, out of scope here).

## The fix — Option B: drive the hub symmetrically (guided only)

Promote the free apex-hub ring to **driven** nodes in guided mode, with a goal that
is N-fold symmetric by construction. Key enabling fact: in the **flat net the
`innerMid` ring is already perfectly N-fold symmetric** (equal radius, equal angular
spacing), so a goal built from each node's own flat-net `(x,y)` is automatically
symmetric — no per-step projection needed.

### Agent 1 — `foldnet.ts`

1. Add an additive field to the `FoldNet` interface exposing the hub node ids:
   `apexHub: number[]` — the per-molecule `innerMid` vertex ids (and, if needed to
   fully kill the spread, the polygon inner-corner ids at `rApex`). Populate it in
   `buildFoldNet` where `innerMid`/`polyInner*` are created (around `foldnet.ts:187`).
   Purely additive; no change to existing topology, edges, faces, or weld logic.
2. Do **not** re-introduce the inner apex bar (keep the jitter fix intact).

### Agent 3 hand-off — `build.ts` (`setupGuidedFold`)

3. Behind a module-level constant `const DRIVE_APEX_HUB = true;` (the reversibility
   switch — set to `false` to fully restore today's free-hub behaviour), drive each
   `net.apexHub` node like the existing boundary:
   - `goal.x = net.vertices[i].x`, `goal.y = net.vertices[i].y` (flat-net xy, already symmetric),
   - `goal.z = net.meta.H * APEX_HUB_HEIGHT` where `APEX_HUB_HEIGHT` is a documented
     constant (start ≈ the value that the free hub settles to on average; tune so the
     cone shape metrics below stay within tolerance).
   - mark `model.driven[i]=1; model.fixed[i]=1;` exactly as `drive()` does.
4. Guard with `mode === "guided"`; in actuated mode leave the hub free (the apex
   asymmetry there may be genuine buckling and must not be masked).

> NOTE: I could not finish auto-tuning `APEX_HUB_HEIGHT` because my probe mis-detected
> the hub set (a units bug in the *probe*, not the model: it thresholded on
> `meta.rApex * scale` while node radii are already scaled). Agent 1 should pick the
> hub ids directly from the construction (the `innerMid`/`polyInner*` vids) rather
> than by a radius threshold, then sweep `APEX_HUB_HEIGHT ∈ {0.85,0.9,0.95,1.0}`.

## Acceptance criteria

- Strain field renders **symmetric across all wedges** at the apex in guided mode
  (visual QA with the strain field on).
- Apex-face strain spread across wedges drops from ~36–40% to **≤ ~6%** (rim level),
  measured by clustering faces by flat-net `(radius, angle mod 2π/N)` and comparing
  `strainPerFace` within each rotational cluster (same method used to diagnose this).
- **Shape preserved:** mean tip height ≈ `H` and mean base radius ≈ `R` within ~1%
  of the free-hub run; `maxStrain` and `totalEnergy` not materially worse.
- **Guided unchanged elsewhere / actuated untouched:** existing `sim.test.ts` and
  guided-mode regression still green; actuated mode behaviour identical to today.
- **Reversible:** flipping `DRIVE_APEX_HUB=false` exactly reproduces current output.

## Suggested test (new, in A1's `tests/structural.test.ts` or `sim.test.ts`)

For N∈{6,8}: build guided scene, solve to fold 1.0, compute `strainPerFace`, cluster
by rotational signature, assert worst within-cluster relative spread ≤ 0.06; assert
tip height and base radius within 1% of the `DRIVE_APEX_HUB=false` baseline.

---

# Agent 3 — Apex Hub Drive in `setupGuidedFold`  *(part of "Fix the Apex Strain Asymmetry")*

> **This is your piece of the apex-asymmetry fix above.** Background, root cause,
> evidence, and acceptance criteria are in that task section — read it first.
> **Blocked on Agent 1:** needs `FoldNet.apexHub: number[]` (the per-molecule
> `innerMid` hub vids, + inner corners if required) exposed in `foldnet.ts`. Start
> once that field lands; until then code against the name `net.apexHub`.

## Your file: `kirigami/sim/build.ts` (you own it)

In `setupGuidedFold`, promote the apex-hub ring to **driven** nodes so it folds
symmetrically (today it is left free and settles asymmetrically — a real ~36–40%
apex strain spread across wedges). Do this **guided mode only**.

1. Add a module-level reversibility switch at the top of `build.ts`:
   ```ts
   /** Drive the apex hub ring to a symmetric goal in guided mode (fixes the apex
    *  strain asymmetry). Set false to fully restore the old free-hub behaviour. */
   const DRIVE_APEX_HUB = true;
   /** Apex-hub goal height as a fraction of H (tune in {0.85,0.9,0.95,1.0}). */
   const APEX_HUB_HEIGHT = 0.9; // adjust per the shape-preservation criterion
   ```
2. In `setupGuidedFold`, after the existing tip/base/valley driving, add:
   ```ts
   if (DRIVE_APEX_HUB) {
     for (const i of net.apexHub) {
       // flat-net xy is already N-fold symmetric ⇒ symmetric goal by construction
       drive(i, net.vertices[i].x, net.vertices[i].y, net.meta.H * APEX_HUB_HEIGHT);
     }
   }
   ```
   Use the existing local `drive(i, gx, gy, gz)` helper (sets `driven`, `fixed`, `goal`).
3. **Do NOT change `setupActuatedFold`** — the apex hub stays free in actuated mode
   (its asymmetry there may be genuine buckling and must not be masked).

## Coordinate / depends-on

- **Consumes:** Agent 1's `net.apexHub` (foldnet.ts) and the diagnostic/acceptance
  numbers in the task above.
- **No barrel/export change needed** (you already own `index.ts`); `apexHub` is read
  off the existing `FoldNet` object, no new symbol to export from build.ts.

## Done when (your slice)

- Guided fold drives `net.apexHub` to the symmetric goal; apex strain spread ≤ ~6%
  (A1's cluster test passes), tip height ≈ H and base radius ≈ R within ~1%.
- `DRIVE_APEX_HUB=false` reproduces today's output exactly (one-line revert).
- Actuated mode and existing guided regression (`sim.test.ts`) unchanged/green.


<!-- ===== New instruction set appended below ===== -->

# Hand-off → Agent 3: apex-symmetry fix is broken (two items)

**From:** Agent 1. **Files involved:** `kirigami/sim/build.ts`, `kirigami/sim/solver.ts`,
`tests/sim.test.ts` (all Agent 3-owned). `kirigami/sim/foldnet.ts` (Agent 1 — `net.apexHub`,
already committed `ea5aaa1`, no change needed).
**Status of suite:** `tsc` clean, all 217 tests green — but the shipped apex fix **does not work**;
the test that should catch it has a blind spot. Details + the validated fix below.

---

## TL;DR

The current `setupGuidedFold` drives **only `apexHub` orbit 0 (the `innerMid` ring)** to a static
goal `(0.5·x, 0.5·y, H)`. That does **not** fix the apex asymmetry — for **N=6 it makes it worse**
(an adjacent apex ring goes from 38% → **79.6%** strain spread); N=8 is **11.5%** (target ≤6%). The
green suite hides this because `apexClusterSpread` merges two co-radial apex clusters and only reports
the symmetric one.

**Fix:** a *static* drive of a *partial* hub can't symmetrise the apex. Use **per-step symmetry
projection of all three `apexHub` orbits with the hub left free**. Measured result: apex spread → **0.0%**
at **baseline** mean/peak strain (N∈{6,8}). This is a solve-loop change (`solver.ts`), not a
`setupGuidedFold` goal.

---

## Item 1 — Replace the static innerMid drive with orbit projection

### Why the current approach fails (measured, fold to 100%, 16000 iters)

| N | apex ring touching driven `innerMid` | adjacent apex ring touching free `polyInner` | free-hub baseline |
|---|---|---|---|
| 6 | 0.0% | **79.6%** (worse than baseline) | 38% |
| 8 | 0.0% | **11.5%** (> 6% target) | 36% |

Pinning `innerMid` while the `polyInner` corners (orbits 1–2) stay free just pushes the buckling onto
the polyInner-adjacent faces. N=8 mean bar strain also rose 0.221 → 0.333 (untested). A partial static
pin cannot win.

### The `net.apexHub` contract (Agent 1, `foldnet.ts`) — unchanged

`apexHub` is **orbit-major**, three N-fold rotational orbits of the free apex-region nodes:
`apexHub[o·N + k]` = orbit `o` (0 = `innerMid`, 1 = `polyInnerR`, 2 = `polyInnerL`), wedge `k`. Within
each orbit the nodes share one flat radius and are spaced by `τ = 2π/N`, so wedge `k` is wedge 0 rotated
by `k·τ`. The field is additive — collecting it does not change vertex ordering, so the free-hub
baseline fold is bit-for-bit unchanged.

### Validated fix — project the orbits during the solve, hub FREE

Keep the hub **free** (do **not** mark `apexHub` driven/fixed). Every few steps, project each orbit onto
the N-fold symmetric subspace: align each node by `−k·τ`, average, rotate the mean back by `+k·τ`. This
removes only the asymmetric component, leaving the orbit's *natural* radius/height — so it stays
near-isometric.

```ts
// project one orbit (N node ids, wedge k rotated by k·τ) onto the symmetric subspace
function projectOrbit(m: BarHingeModel, ids: number[], N: number): void {
  const tau = (2 * Math.PI) / N;
  let ax = 0, ay = 0, az = 0;
  for (let k = 0; k < N; k++) {
    const i = ids[k], x = m.position[3*i], y = m.position[3*i+1];
    const c = Math.cos(-k*tau), s = Math.sin(-k*tau);
    ax += x*c - y*s; ay += x*s + y*c; az += m.position[3*i+2];
  }
  ax /= N; ay /= N; az /= N;
  for (let k = 0; k < N; k++) {
    const i = ids[k], c = Math.cos(k*tau), s = Math.sin(k*tau);
    m.position[3*i]   = ax*c - ay*s;
    m.position[3*i+1] = ax*s + ay*c;
    m.position[3*i+2] = az;
    m.velocity[3*i] = 0; m.velocity[3*i+1] = 0; m.velocity[3*i+2] = 0;
  }
}
```

Suggested wiring (solver-level, guided mode, behind the existing `DRIVE_APEX_HUB` reversibility switch):
- precompute `orbits = [apexHub.slice(0,N), apexHub.slice(N,2N), apexHub.slice(2N,3N)]` (skip if N-gon
  has no `apexHub`, e.g. test meshes);
- in the guided solve loop, after `solver.step()`, every `K = 5` steps call `projectOrbit` for each orbit;
- do one final projection after the last step so the displayed/measured state is symmetric;
- `DRIVE_APEX_HUB = false` ⇒ never project ⇒ exact pre-fix free-hub output (reversibility preserved).
- **Remove** the static `drive(apexHub[o], x·rf, y·rf, hz)` block in `setupGuidedFold` (and the
  `APEX_HUB_RADIUS`/`APEX_HUB_HEIGHT`/`apexHubRadius`/`apexHubHeight` plumbing) — projection replaces it.
- Actuated mode: never project (its apex asymmetry may be genuine buckling).

### Measured with projection (every 5 steps + final projection)

| N | apex spread | mean strain (vs baseline) | max strain (vs baseline) |
|---|---|---|---|
| 6 | **0.0%** | 0.088 (0.082) | 0.336 (0.336) |
| 8 | **0.0%** | 0.218 (0.221) | 1.218 (1.218) |

Symmetric **and** isometric, shape (tip height H, base radius R) preserved.

---

## Item 2 — Fix the test blind spot in `tests/sim.test.ts`

`apexClusterSpread` builds its signature as `Math.round(r*50)_Math.round(ang*100)` and then keeps **only
the single smallest-radius cluster**. The apex has **two distinct face-types at the same radius**
(r≈0.042 for N=6) — one touches `innerMid`, one touches `polyInner`. The rounding merges/aliases them
and the test reports just one; it happens to pick the symmetric (0.0%) cluster and never sees the 79.6%
co-radial one. That is why `drivenSpread ≤ 0.06` passes on a broken fix.

Fix the measure so it cannot alias co-radial clusters and checks the worst of the inner rings:
- signature on the **full** `(r, angle mod τ)` (e.g. `r.toFixed(4)_ang.toFixed(3)`), **not** coarse
  rounding that collapses distinct face-types;
- evaluate the **worst spread among the few innermost-radius clusters** (Agent 1's `apexStrainSpread`
  in `tests/structural.test.ts` does exactly this — reuse it), not just the single innermost cluster;
- then `expect(drivenSpread).toBeLessThanOrEqual(0.06)` actually has teeth (it currently would FAIL on the
  static fix, PASS on the projection fix).

---

## How to validate (the repo's vitest config won't load here)

`vitest.config.ts` fails to load in this env (the FKLD CoffeeScript plugin can't resolve `coffeescript`
from vite's `.vite-temp`). Run with a throwaway repo-root config that loads CoffeeScript via
`createRequire` (see `/tmp/cornell-copy-commit-runbook.md` §6), then delete it. `tsc --noEmit` works
directly.

Acceptance (from `agents_work.md`): apex spread ≤6% (projection gives 0%); mean/peak strain not
materially worse than free-hub baseline (projection matches it); tip height ≈ H, base radius ≈ R within
1%; `DRIVE_APEX_HUB=false` reproduces current free-hub output; existing `sim.test.ts` green.

## Reference
- Agent 1 work: `foldnet.ts net.apexHub` (commit `ea5aaa1`, branch `fwd/a1-apex-symmetry`);
  `tests/structural.test.ts` has `projectOrbit` + `apexStrainSpread` already, and a passing
  projection-fix demonstration for N∈{6,8}.


<!-- ===== New instruction set appended below ===== -->

# New Task — Open the Apex Hole to Match the 2D Pattern (valley-fold inner-point fix)

**From:** Planner. **Scope:** 3D folding simulation only (`kirigami/sim/`), **not** the 2D pattern
(`pattern.ts` is correct and is the authority we are copying). Guided mode only; actuated mode
untouched. **Mode of work:** four-agent division per `plan.md` Appendix H.6 (one writer per file).

---

## TL;DR

In the folded 3D apex view, the **valley fold (blue) inner endpoints land on the collapsed
polygon-tip cluster at the axis**, and the **major cut renders as a spiky 4N-gon** instead of the
2D pattern's clean open **2N-gon**. Root cause: `setupGuidedFold` drives **every polygon tip to the
single point `(0,0,H)`**, pinching the DETC major-cut hole shut on the axis and dragging the molecule
edge centers (the valley inner endpoints) in with it. **Fix:** drive the whole apex ring
(`net.tips ∪ net.apexHub`) to its **flat-net XY lifted to z = H** — the flat inner ring *is* the 2D
major-cut 2N-gon — so the hole stays open and the valley folds terminate at the molecule edge centers
on the rim. One production file changes: `build.ts` (Agent 3). Behind a reversibility switch.

---

## Symptom (3D sim, strain/normal view, zoomed to apex; reproduced N≈6–8, default L=100 H=100 T=1)

1. The blue **valley** fold lines' inner points sit at a **polygon inner tip**, not at the **molecule
   edge center** where they belong (matching the 2D pattern's `role:"fold"` segments).
2. The black **major cut** rim has points at the **polygons' inner points** (polygon tips + inner
   corners) instead of cleanly threading the **fold inner points** (molecule edge centers); it looks
   like a 4N-gon star, where the 2D `majorCutPts` is a clean 2N-gon.

## Root cause — measured, not guessed (N=7, default inputs)

Numerical comparison of `pattern.ts` (2D, authority) vs `foldnet.ts`/`build.ts` (3D):

| Quantity | 2D pattern | 3D flat net | 3D **folded** (guided, 16k iters) |
|---|---|---|---|
| valley-fold inner endpoint (= molecule edge center `innerMid`) | r = 8.663 mm | r = 8.663 mm (**identical**) | r ≈ 0.022 (sim units), pulled to axis |
| polygon inner tip `tip[k]` | r = 8.239 mm (midpoint on a cut edge) | r = 8.239 mm | r = 0.000 (**driven to `(0,0,H)`**) |
| major cut | 2N-gon through the 14 inner **corners** (r = rApex) | 4N-gon (tips r=8.239 + mids r=8.663 + corners r=8.720) | same topology, pinched at axis |

- **The flat-net geometry is already correct:** the 3D valley fold's inner endpoint equals the 2D
  pattern's inner endpoint (the molecule edge center). The defect is introduced *during folding*.
- **Cause:** `setupGuidedFold` (`build.ts:127`): `for (const t of net.tips) drive(t, 0, 0, net.meta.H);`
  drives all N polygon tips to the **single apex point** `(0,0,H)`, ignoring the DETC major cut. The
  major cut exists precisely so the folded apex is an **open 2N-gon at radius rApex**, not a cone
  point. The molecule edge centers (`apexHub` orbit 0) are left **free** and relax to a tiny ring
  (r≈0.022) right beside the collapsed tip cluster (gap ≈ 0.024 sim units), so the valley inner points
  visually coincide with the polygon tips, and the cut hole pinches shut.

## The fix — drive the whole apex ring to the open 2N-gon (copy the 2D pattern)

In guided mode, instead of collapsing the tips to `(0,0,H)`, drive **every apex-ring node** — polygon
tips (`net.tips`), polygon inner corners and molecule edge centers (`net.apexHub`, all three N-fold
orbits) — to its **own flat-net XY at z = H**:

```
drive(i, net.vertices[i].x, net.vertices[i].y, net.meta.H)   for i ∈ net.tips ∪ net.apexHub
```

Why this is exactly "copy the 2D pattern":
- The flat inner ring (corners at rApex, tips/mids as midpoints on the corner chords) **is** the 2D
  `majorCutPts` 2N-gon. Lifting it rigidly to z = H reproduces that hole at the apex height.
- All ring nodes become coplanar at z = H, so the `"C"` rim renders as a **clean 2N-gon** (the extra
  4N-gon vertices lie *on* the corner chords, exactly as the 2D tips/mids do) → **fixes problem 2**.
- Each valley fold now runs from its **molecule edge center on the open rim** down/out to its
  `foldPt` tuck → **fixes problem 1**.

Because the ring is now driven **symmetrically by construction** (the flat ring is N-fold symmetric),
the free-hub `DRIVE_APEX_HUB` per-step symmetry projection is **redundant in this mode** and must be
**gated off** (leave the projection code + switch intact for reversibility).

**Reversibility (required):** gate the whole behaviour behind a single module-level constant
`OPEN_APEX_RING = true`. `false` ⇒ exact pre-fix behaviour (tips → `(0,0,H)`, hub free +
symmetry-projected) — one-line revert. **Actuated mode is never affected** (its apex stays free; its
asymmetry may be genuine buckling).

---

## Agent assignment (file-ownership matrix H.6 — one writer per file)

| File | Owner | Change |
|------|-------|--------|
| `kirigami/sim/build.ts` | **A3** | the fix (production) |
| `tests/sim.test.ts` | **A3** | open-apex + guided-shape + reversibility assertions |
| `tests/structural.test.ts` | **A1** | re-validate `apexStrainSpread` / baseline under the driven ring |
| `kirigami/sim/foldnet.ts` | **A1** | **no change** — `net.tips ∪ net.apexHub` already expose every rim node |
| `kirigami/sim/solver.ts` | **A3** | **no change expected** (projection stays; just unused when `OPEN_APEX_RING`) |
| A2 / A4 files | — | **not involved** (no kinematics, view, controller, or actuation change) |

> The fix is overwhelmingly **Agent 3** (owns `build.ts`). **Agent 1** has a test-only obligation
> because driving the ring changes the apex strain field that `tests/structural.test.ts` asserts on.

### Agent 3 — `build.ts` + `tests/sim.test.ts` (primary)

- **`build.ts`:**
  1. Add module-level `const OPEN_APEX_RING = true;` with a doc comment (mirror the `DRIVE_APEX_HUB`
     comment style; state it copies the 2D `pattern.ts` major-cut 2N-gon and is reversible).
  2. In `setupGuidedFold`, replace the tip loop `for (const t of net.tips) drive(t, 0, 0, net.meta.H);`
     with, when `OPEN_APEX_RING`:
     drive every `i ∈ net.tips` **and** every `i ∈ net.apexHub` to
     `(net.vertices[i].x, net.vertices[i].y, net.meta.H)`; else keep the old `(0,0,H)` tip drive.
  3. In `buildFoldScene`, gate the symmetry projection: only set `solver.symmetryOrbits` when
     `mode === "guided" && !OPEN_APEX_RING && (opts.driveApexHub ?? DRIVE_APEX_HUB)`.
  4. Keep `setupActuatedFold` and the `projectOrbit`/`symmetryOrbits` machinery untouched.
- **`tests/sim.test.ts`:** for N∈{6,7,8}, build guided scene, `solve(16000,1)`:
  - **Open hole:** folded radius of each `net.tips` node ≈ `rApex·scale` (i.e. ≫ 0; assert e.g.
    `> 0.5·rApex·scale`), **not** ≈ 0 — the pre-fix value.
  - **Shape preserved:** mean tip/ring height ≈ H and mean base radius ≈ R within ~5%.
  - **Reversibility:** with `driveApexHub:false`… (or a test seam exposing `OPEN_APEX_RING=false`)
    the old collapsed-tip output is reproduced — tip folded radius ≈ 0.
  - Guided/actuated regressions still green.

### Agent 1 — `tests/structural.test.ts` (verify / adjust)

- Re-run the existing `apexStrainSpread` acceptance for N∈{6,8} under the driven open ring. Expect the
  spread to be **~0% (symmetric by construction)**, so the ≤6% bar still holds.
- Driving the ring to `(flatXY, H)` is **not perfectly isometric** (apex corners sit at radius rApex
  while a true cone slant would land them slightly differently), so **mean/peak bar strain may rise**.
  Re-baseline the "strain not materially worse" assertion against the `OPEN_APEX_RING=true` run, or
  document the new expected band. Do **not** weaken the spread bar.
- No production change; `foldnet.ts` is untouched.

---

## Acceptance criteria (whole task)

- **Problem 1:** in guided mode each valley fold's inner endpoint coincides with its molecule edge
  center on the **open** rim (folded radius ≈ rApex·scale), not the axis tip cluster.
- **Problem 2:** the `"C"` major-cut rim is a clean, coplanar 2N-gon at z = H (no axis spikes),
  matching `pattern.ts` `majorCutPts`.
- **Shape:** tip-ring height ≈ H, base radius ≈ R within ~5%; `maxStrain`/`totalEnergy` not materially
  worse than the pre-fix run (or the new band documented).
- **Reversible:** `OPEN_APEX_RING = false` reproduces today's output exactly.
- **Actuated untouched; full suite green; `tsc --noEmit` clean.**

## Validation method (repo vitest config won't load headless)

`vitest.config.ts` fails to load in headless/agent envs (the FKLD CoffeeScript plugin can't resolve
`coffeescript` from vite's `.vite-temp`). For ad-hoc geometry/fold checks, run a throwaway repo-root
vite config with no plugins (only the `@kirigami`/`@fkld` aliases) via `node_modules/.bin/vite-node -c
<config> <script>`, then delete both. `tsc --noEmit` works directly. (This is how the root cause above
was measured.)

## Sequencing

1. **A3** lands `build.ts` + `sim.test.ts` (self-contained; depends on nothing upstream).
2. **A1** re-validates `tests/structural.test.ts` against A3's branch and adjusts the strain baseline
   if needed.
3. Per-agent tests green **and** full suite green before merge (guided regression is the tripwire).


<!-- ===== New instruction set appended below ===== -->

# New Task — Fix the Apex Buckling at 0% Fold (inconsistent face winding)

**From:** Planner. **Supersedes** the previous "Open the Apex Hole" task — that one mis-diagnosed the
cause as a folded-state tip collapse. The real defect is **inconsistent triangle winding in the flat
net**, which makes the mesh buckle even at 0% fold. Scope: 3D sim only (`kirigami/sim/`). 2D pattern
(`pattern.ts`) is correct and untouched.

---

## TL;DR

The folding mesh has **inconsistent face winding** (for N=6: 18 CCW + 24 CW faces). Because of it,
**all 12 mountain creases (and 12 facet creases) read a dihedral of θ ≈ π at the FLAT state** instead
of 0. The hinge springs see `Δθ = θ − restAngle = π − 0 = π` and slam a `k·π` moment into the sheet
the instant the solver steps — so the apex **buckles even at 0% fold** (`εmax ≈ 0.88`, reproduces the
app's `εmax 0.876` readout). That buckling is why the valley folds don't visibly sit at the molecule
edge centers when "flat". **Fix:** normalize all faces to consistent CCW winding in `foldnet.ts` (flat
then reads θ=0 everywhere → no spurious moment → flat stays flat), and **re-tune the mountain/valley
fold targets** in `model.ts` (the empirical targets were tuned around the broken π convention).

---

## Symptom

- App opens at Fold **0%** (slider default `value="100"` folds up, but the user set it to 0), Guided,
  N=6. The apex is visibly deformed and the **valley (blue) folds don't terminate cleanly at the
  molecule edge centers**. Readout shows `E 35.19 (rel)`, **`εmax 0.876`** at 0% fold — both should be
  ≈ 0 at flat.

## Root cause — measured (N=6, default L=100 H=100 T=1)

1. **The flat geometry is correct.** Every valley edge's inner endpoint is the molecule `innerMid`
   (molecule edge center, r=6.11 mm for N=6 / 8.66 mm for N=7) — identical to `pattern.ts`. Confirmed
   by numeric comparison, vertex-role classification, and the render (`sim-canvas` draws each edge
   straight from `model.position[e.a→e.b]`). So the visible defect is **not** the valley topology.
2. **The flat state is not stable under the solver.** Pure rest → `εmax 0.000`; but **idling the
   solver at fold 0 → `εmax 0.428–0.878`** (the apex-hub symmetry projection only partly masks it).
   After a fold-up-then-back-to-0 cycle → `εmax 0.876`, matching the app.
3. **Why:** the flat net has **mixed winding** (N=6: 18 CCW, 24 CW; 24/42 creases join two
   opposite-wound faces). With opposite normals the crease reads the *flat* dihedral as **θ = π**.
   Measured at flat rest: **all 12 mountain creases read θ = 3.142**, all 6 valleys read 0, facets
   split 12/12. `model.ts:239` hardwires `restAngle = 0` and `model.ts:243-245` sets `targetTheta`
   as **absolute** angles (M=+1.2, V=−2.9), so `Δθ = π` at flat ⇒ a `k·π` hinge moment ⇒ buckling.
   The guided fold still reaches H because the **driven boundary** overpowers the bad interior
   moments (so tests that only check tip height passed and the bug slipped through), but at 0% fold
   there's no boundary forcing → the interior buckles freely.

## The fix — consistent winding + re-tuned fold targets (validated)

**Step 1 — `foldnet.ts`: normalize face winding to CCW.** After building `faces`, flip any triangle
whose flat-net signed area is negative (swap its 2nd/3rd vertex indices) so every face normal points
+z. Measured effect: spurious-π creases **24 → 0**; **idle-at-fold-0 `εmax` 0.878 → 0.000** (flat
finally stays flat). Bonus: consistent normals also fix `computeVertexNormals` shading.

**Step 2 — `model.ts`: re-tune the mountain/valley fold targets** for the corrected convention. With
the broken winding the empirical `foldMountain=1.2 / foldValley=2.9` (signs M=+, V=−) gave fold@1
`εmax 0.34`. After the winding fix those signs/magnitudes no longer match; a guided sweep (tip still
reaches H in every case because the boundary is driven) shows:

| M target | V target | fold@1 εmax | idle@0 εmax |
|---|---|---|---|
| +1.94 | +2.9 | **0.43** | 0.000 |
| −1.94 | −2.9 | 0.44 | 0.000 |
| −1.2 | −2.9 | 0.45 | 0.000 |
| +1.2 | −2.9 (old signs) | 0.68 | 0.000 |

Pick the lowest-εmax combo that reaches H (≈ **M=+1.94, V=+2.9**), then fine-tune
`foldMountain`/`foldValley` and their signs in `DEFAULT_PARAMS` / the `targetTheta` assignment. The
physical reading: a mountain that read π at flat now reads 0, so its target shifts by ≈ π−1.2≈1.94 and
the valley sign flips.

**No `forces.ts` change** — once flat reads θ=0, `restAngle=0` and the existing actuator
`target = targetTheta·foldPercent` are both correct (at fold 0: target 0 = flat θ ⇒ no force).

**Reversibility:** gate Step 1 behind a module-level `const CONSISTENT_WINDING = true;` in
`foldnet.ts` so it can be flipped off; if off, restore the old `targetTheta` defaults too (keep both
constant sets documented).

---

## Agent assignment (file-ownership matrix H.6 — one writer per file)

| File | Owner | Change |
|------|-------|--------|
| `kirigami/sim/foldnet.ts` | **A1** | normalize face winding to CCW (Step 1), behind `CONSISTENT_WINDING` |
| `kirigami/sim/model.ts` | **A1** | re-tune `foldMountain`/`foldValley` magnitudes + signs (Step 2) |
| `tests/structural.test.ts` | **A1** | add flat-stability assertion; re-baseline apex strain |
| `tests/sim.test.ts` | **A3** | regression: idle-at-fold-0 `εmax ≈ 0`; guided fold still reaches H |
| `kirigami/sim/forces.ts`, `solver.ts`, `build.ts` | **A3** | **no change expected** |
| A2 / A4 files | — | **not involved** |

> This is almost entirely **Agent 1** (owns both `foldnet.ts` and `model.ts`). **Agent 3** adds the
> flat-stability regression test that would have caught this.

### Agent 1 — `foldnet.ts` + `model.ts` + `tests/structural.test.ts`

- **`foldnet.ts`:** after the `faces` array is built (before edge derivation, so crease adjacency is
  unaffected — winding swap doesn't change which vertices a face has, only their order), add a pass:
  for each face, compute the flat-net signed area; if negative, swap `face[1]`↔`face[2]`. Gate behind
  `CONSISTENT_WINDING`. Verify: rebuild → `computeThetas` on rest reads `|θ| < 1e-3` for **all**
  creases (was π for 24/42).
- **`model.ts`:** set `foldMountain`/`foldValley` (and the `targetTheta` signs at lines 243-245) to
  the re-tuned values from the sweep (start M=+1.94, V=+2.9; finalize by a local sweep minimizing
  fold@1 `εmax` while tip height ≈ H). Keep the old values documented behind the `CONSISTENT_WINDING`
  reversibility note.
- **`tests/structural.test.ts`:** assert that after `solve(8000, 0)` (idle at fold 0) `maxStrain < 0.02`
  (was 0.88); keep the rest-state baseline (`< 1e-6`); re-baseline `apexStrainSpread` and the fold@1
  strain band to the new (winding-fixed) values.

### Agent 3 — `tests/sim.test.ts`

- Add the **flat-stability regression** for N∈{6,7,8}: build guided scene, `solver.solve(8000, 0)`,
  assert `computeStructuralFrame(...).maxStrain < 0.02` (catches the winding bug; would fail today at
  0.88). Assert the guided fold to 1.0 still reaches apex height H within ~5% and `εmax` is within the
  re-baselined band. Guided/actuated regressions stay green.

---

## Acceptance criteria

- At fold 0% the mesh is flat: idle-at-fold-0 `εmax < 0.02` (was 0.876) for N∈{6,7,8}.
- Every crease reads `|θ| < 1e-3` at flat rest (no spurious π).
- Guided fold still reaches apex height H within ~5%; fold@1 `εmax` documented (~0.43, vs old 0.34).
- Valley folds visibly terminate at the molecule edge centers at all fold levels (they already do in
  data; this removes the buckling that hid it).
- `CONSISTENT_WINDING=false` reproduces today's output exactly. Actuated mode unaffected. Full suite
  green; `tsc --noEmit` clean.

## Validation method (repo vitest config won't load headless)

`vitest.config.ts` fails to load headless (FKLD CoffeeScript plugin can't resolve `coffeescript`).
For ad-hoc checks run a throwaway repo-root vite config with only the `@kirigami`/`@fkld` aliases via
`node_modules/.bin/vite-node -c <config> <script>`, then delete both. All numbers above were measured
this way. `tsc --noEmit` works directly.

## Sequencing

1. **A1** lands `foldnet.ts` winding + `model.ts` target re-tune together (they're coupled), with the
   `structural.test.ts` flat-stability + re-baseline.
2. **A3** adds the `sim.test.ts` flat-stability regression.
3. Per-agent tests green **and** full suite green before merge (the new flat-stability test is the
   tripwire that would have caught the original bug).

<!-- ===== Correction (A1 review) to the apex-winding task above ===== -->

**A1 review corrections** to "Fix the Apex Buckling at 0% Fold":
1. The quoted "fold@1 εmax ~0.43" was from a simplified sweep (no cut-stiffness wiring / no apex
   projection) and is wrong. Real-pipeline N=6: broken-winding baseline ≈ **0.565**; winding-fixed best
   ≈ **0.72–0.73** (so the winding flip *raises* fold strain — retune to recover toward 0.565, do not
   ship M=+1.94/V=+2.9 which gives 1.5).
2. **N=8 εmax 1.218 is pre-existing and winding-independent** (handed-triangulation artifact) — OUT OF
   SCOPE; do not gate this task or Agent 3's regression on it. The flat-stability bar still applies.
3. Added a recommended **relative rest-angle actuator** alternative (`restAngle = flat θ`, drive
   relative) that fixes the flat buckling while preserving fold@1 εmax at the 0.565 baseline — costs a
   matching `gpu/shaders.ts` change (A4) on top of A1/A3. A1 to choose between this and the winding fix.

**A4 scope added (actuator route).** If A1 picks the relative-actuator route, it additionally needs:
A3 `forces.ts` (relative target), A4 `gpu/pack.ts` (pack `restAngle` into `creaseParams.z`) and
`gpu/shaders.ts` (`angForce = k·(restAngle + (targetTheta−restAngle)·uFoldPercent − θ)`). The winding
route needs NONE of these (flat θ=0 ⇒ GPU auto-benefits). **GPU caveat:** the actuator route keeps
mountains at θ≈π at flat, which is the GPU shader's stated `|θ|<π` no-unwrap boundary — risks CPU/GPU
divergence; gate behind a fold-0/fold-1 parity check. This argues for the winding route in the app.

**A3 actuator-route instructions added.** A3's section now covers (besides the sim.test.ts flat-
stability regression, both routes): the `forces.ts:169` change for the actuator route —
`target = restAngle + (targetTheta − restAngle)·foldPercent` — with an explicit **shared-formula
contract** that A3 (`forces.ts`) and A4 (`gpu/shaders.ts`) implement byte-identically or CPU/GPU
diverge. CPU/GPU parity is manual browser QA (no WebGL in headless vitest); divergence at the θ≈π
boundary ⇒ fall back to the winding route.


<!-- ===== New instruction set appended below ===== -->

# New Task — Stabilise the 0% Fold by Driving the Apex Ring (open-apex-ring fix)

**From:** Planner. **Supersedes** the two previous apex tasks (winding-fix and relative-actuator) —
both chased a *secondary* issue (a spurious π hinge moment) and the relative-actuator version was
**reverted** (it added GPU θ=π branch-cut jitter and was made unnecessary by this fix). Scope: 3D sim,
**guided mode only**. One production file changes: `build.ts`.

---

## TL;DR

At 0% fold the apex is visibly deformed / "weird" and the readout shows `εmax ≈ 0.85`. Root cause
(measured): the **free apex-hub nodes collapse** — the flat state is an *unstable equilibrium*, so any
perturbation (float32, the slider easing down from its 100% default) buckles the hub. The fix: in
`setupGuidedFold`, **drive the whole apex ring (`net.tips ∪ net.apexHub`) to its flat-net XY lifted to
H** — held at flat rest when `foldPercent=0` (stable), opening to the 2N-gon hole at `foldPercent=1`.
Validated: nudged fold-0 `εmax` **0.85 → 0.000**, fold@1 strain **unchanged (0.336, reaches H)**, and
the apex hole **opens to ≈ rApex** instead of pinching to the axis. **One file: `build.ts` (Agent 3).**
No GPU change (the existing driven-node shader path handles it), no winding fix, no A1/A2/A4 work.

---

## Symptom

App opens Guided, N=6; at Fold **0%** the apex is deformed and the readout shows `E 35.19 (rel)`,
**`εmax 0.876`** — both should be ≈ 0 at flat.

## Root cause — measured (N=6, default L=100 H=100 T=1)

1. **It is the free apex hub, and nothing else.** After a tiny nudge at fold 0, the top-6 strained
   beams are *all* apex-hub beams (both endpoints in `net.tips ∪ net.apexHub`, flat radius 5.8–6.2 mm),
   one per wedge, at `|ε| = 0.85`. **Pinning the apex hub flat at fold 0 ⇒ nudged `εmax = 0.000`.**
2. **The flat state is an unstable equilibrium (a saddle), pre-existing.** Unperturbed it sits at
   `εmax 0.000`; any perturbation (size-independent: 1e-6 and 1e-5 give the same) collapses it to a
   deformed equilibrium (`εmax ≈ 0.85`). The CPU unit tests start from *exact* flat, so they never see
   it — that is why a broken state tests green. The apex-hub **symmetry projection does not save it**
   (still 0.85), and it is CPU-only — the app's **GPU** guided path never runs it.
3. This is a **geometry/constraint** problem, not a crease-angle problem. The earlier winding/relative-
   actuator work fixed the unperturbed spurious π moment (`εmax 0.428 → 0.000` unperturbed) but left the
   flat *unstable* (`0.85` nudged), and the relative actuator parked 24 creases at θ=π — the GPU `atan`
   branch cut — adding jitter. Both reverted; this fix makes them unnecessary (see §"Why").

## The fix — drive the apex ring (guided mode)

In `setupGuidedFold` (`build.ts`), behind a reversibility switch `OPEN_APEX_RING = true`, replace the
tip drive `for (const t of net.tips) drive(t, 0, 0, net.meta.H);` with: drive **every** apex-ring node
to its own flat-net XY at z = H —

```ts
for (const i of net.tips)    drive(i, net.vertices[i].x, net.vertices[i].y, net.meta.H);
for (const i of net.apexHub) drive(i, net.vertices[i].x, net.vertices[i].y, net.meta.H);
```

`drive(i, gx, gy, gz)` (the existing local helper) sets `driven=1`, `fixed=1`, `goal=(gx,gy,gz)`. The
solver's `driveBoundary` then places each ring node at `rest + (goal − rest)·foldPercent`:
- **fold 0:** ring = flat rest ⇒ apex held flat ⇒ no free hub to buckle ⇒ stable.
- **fold 1:** ring = flat-XY at height H ⇒ the apex hole opens to its 2N-gon at radius ≈ rApex.

Because the ring is now driven (symmetric by construction), the free-hub **symmetry projection is
redundant** — gate it off: in `buildFoldScene`, set `solver.symmetryOrbits` only when
`mode === "guided" && !OPEN_APEX_RING && (opts.driveApexHub ?? DRIVE_APEX_HUB)`.

`OPEN_APEX_RING = false` ⇒ exact pre-fix behaviour (tips → `(0,0,H)`, hub free + projection). **Actuated
mode is untouched** (its apex stays free — its asymmetry may be genuine buckling).

**No GPU change:** `gpu/shaders.ts` already kinematically places driven nodes
(`mix(rest, goal, uFoldPercent)`); since `build.ts` sets `goal`/`driven` before `GpuFoldSolver.create`,
the GPU picks up the driven apex ring automatically. CPU and GPU stay in parity with zero shader/pack work.

## Validated (real pipeline: cut-stiffness wiring + GPU-equivalent stateless θ)

| N | nudged fold-0 εmax (current → fix) | fold@1 εmax | tip height | apex hole radius |
|---|---|---|---|---|
| 6 | 0.85 → **0.000** | 0.336 (unchanged) | H ✓ | 0.043 ≈ rApex 0.044 (open) |
| 7 | 0.85 → **0.000** | 0.841 | H ✓ | ≈ rApex (open) |
| 8 | 0.85 → **0.000** | 1.218¹ | H ✓ | ≈ rApex (open) |

¹ N=8's 1.218 is the **pre-existing handed-triangulation artifact** (winding-independent) — OUT OF
SCOPE; do not gate this task on it. It still gets the flat-stability bar.

## Why the relative-actuator / winding work was reverted (don't reintroduce)

With the apex ring driven, nudged fold-0 `εmax = 0.000` with **either** θ convention (relative actuator
*or* legacy restAngle=0). So the hub constraint fully subsumes them: the relative actuator only removed
the *unperturbed* spurious moment (which the driven hub also neutralises) while adding the GPU branch-cut
jitter. Keep the legacy convention; this single `build.ts` change is the whole fix.

---

## Agent assignment (file-ownership matrix H.6 — one writer per file)

| File | Owner | Change |
|------|-------|--------|
| `kirigami/sim/build.ts` | **A3** | open-ring drive in `setupGuidedFold` + gate projection in `buildFoldScene` (behind `OPEN_APEX_RING`) |
| `tests/sim.test.ts` | **A3** | **perturbed** flat-stability test + fold-reaches-H + apex-opens + reversibility |
| everything else | — | **no change** (no foldnet/model/forces/gpu/A1/A2/A4 work) |

> Entirely **Agent 3** — it owns `build.ts` and `tests/sim.test.ts`. No other agent is involved.

### Agent 3 — `build.ts` + `tests/sim.test.ts`

- **`build.ts`:** add `const OPEN_APEX_RING = true;` (documented, mirrors `DRIVE_APEX_HUB`); in
  `setupGuidedFold` drive `net.tips ∪ net.apexHub` to `(net.vertices[i].x, net.vertices[i].y,
  net.meta.H)` when on, else the legacy `(0,0,H)` tips; in `buildFoldScene` gate `symmetryOrbits` off
  when `OPEN_APEX_RING`. Do **not** touch `setupActuatedFold`.
- **`tests/sim.test.ts` — the test that was missing:** for N∈{6,7,8}, build guided scene, **perturb
  free nodes** (e.g. `position[3i+2] += 1e-5·sin(i)`), `solver.solve(8000, 0)`, assert
  `computeStructuralFrame(...).maxStrain < 0.05` (today's broken state is ~0.85 — the *unperturbed*
  assertion the old tests used passes on a broken state, so the perturbation is mandatory). Also assert
  fold-to-1 reaches mean tip height H within ~5%, and the apex-hub folded radius ≈ rApex (hole open, not
  pinched ≈0). N=8 excluded from any fold-strain bar (pre-existing 1.218). Reversibility:
  `OPEN_APEX_RING=false` reproduces the collapsed-tip output.

---

## Acceptance criteria

- **Nudged** fold-0 `maxStrain < 0.05` (was ~0.85) for N∈{6,7,8} — the flat state is *stable*, not just
  stress-free-when-untouched.
- Guided fold to 1 reaches apex height H within ~5%; fold@1 `εmax` unchanged (~0.336 N=6); apex hole
  open (hub folded radius ≈ rApex), not pinched to the axis.
- N=8 excluded from the fold-strain bar (pre-existing artifact).
- `OPEN_APEX_RING = false` reproduces today's output exactly. Actuated mode unchanged. Full suite green;
  `tsc --noEmit` clean.

## Validation method (repo vitest config won't load headless)

`vitest.config.ts` fails to load headless (FKLD CoffeeScript plugin can't resolve `coffeescript`). For
ad-hoc checks run a throwaway repo-root vite config with only the `@kirigami`/`@fkld` aliases via
`node_modules/.bin/vite-node -c <config> <script>`, then delete both. All numbers above were measured
this way (including a GPU-equivalent stateless-θ stepping loop, since headless has no WebGL). `tsc
--noEmit` works directly.

## Sequencing

1. **A3** lands the `build.ts` change + the perturbed `sim.test.ts` test (self-contained, no upstream).
2. Full suite green before merge; the new **perturbed** flat-stability test is the tripwire that the
   old unperturbed test missed.


<!-- ===== New instruction set appended below ===== -->

# New Task — Stabilise the 0% Fold with a Cone-Mapped (Shrinking) Apex Ring

**From:** Planner. **Revises** the previous open-apex-ring task: the apex ring must fold to its
**isometric (cone-mapped) position so the major-cut hole shrinks** as it folds — confirmed against the
user's **physical models** (the real hole shrinks "a decent margin"). The earlier straight-up drive to
`(flatXY, H)` kept the hole at its flat size, which is unfaithful. Scope: 3D sim, guided mode only.

---

## TL;DR

At 0% fold the apex buckles (`εmax ≈ 0.85`) because the **free apex hub** is an unstable equilibrium.
Fix: in `setupGuidedFold`, **drive the apex ring (`net.tips ∪ net.apexHub`) to its cone-mapped folded
position** — held flat at fold 0 (stable), and at fold 1 the rim contracts by the cone ratio `R/s` and
rises to the cone surface, so the major-cut hole **shrinks** the way it does in real folds. Validated:
nudged fold-0 `εmax` **0.85 → 0.000**; folded hole **12.1mm → 8.6mm** (N=6, T=1; ~29% shrink, matches
the isometric ideal and the physical model); fold@1 strain unchanged; reaches ~96% of H (correct for a
truncated cone). **One production file: `build.ts` (A3)**, plus two owner-side test updates (A1, A2)
because the geometry change is a legitimate behaviour change their old tests asserted against.

---

## Root cause (measured, unchanged) — the free apex hub

After a tiny nudge at fold 0, the top-6 strained beams are *all* apex-hub beams (radius 5.8–6.2 mm),
one per wedge, `|ε| = 0.85`. **Pinning the apex hub flat at fold 0 ⇒ nudged `εmax = 0.000`.** The flat
state is an unstable equilibrium (saddle): unperturbed `εmax 0.000`, any perturbation (float32; the
slider easing from its 100% default) collapses it. CPU unit tests start from *exact* flat, so they
never see it — that is why a broken state tests green. Driving the apex ring removes the free hub.

## The fix — cone-mapped apex-ring drive (faithful folded hole)

In `setupGuidedFold`, behind `OPEN_APEX_RING = true` (already present), drive **every** apex-ring node
`i ∈ net.tips ∪ net.apexHub` to its **isometric folded position** (not straight up). With the existing
`drive(i, gx, gy, gz)` helper and `f = net.meta.R / net.meta.s` (the cone horizontal-shrink ratio):

```ts
for (const i of [...net.tips, ...net.apexHub]) {
  const x = net.vertices[i].x, y = net.vertices[i].y;
  const r = Math.hypot(x, y);                 // flat radius (sim units)
  drive(i, x * f, y * f, net.meta.H * (1 - r / net.meta.s));
}
```

- **fold 0:** `driveBoundary` places each node at `rest + (goal − rest)·0 = rest` ⇒ apex held flat ⇒
  stable (the goal value is irrelevant at fold 0, so stability is independent of this change).
- **fold 1:** rim contracts to radius `r·R/s` and rises to cone-surface height `H·(1 − r/s)` ⇒ the
  major-cut hole **shrinks by ≈ R/s** and the apex sits just below the virtual point — the real folded
  geometry. (Legacy straight-up drive `(x, y, H)` is the `OPEN_APEX_RING=false`-ish unfaithful version;
  keep the legacy `(0,0,H)` tip collapse as the actual `false` branch for exact reversibility.)

**Per-call override (needed for the test fixes below):** add `openApexRing?: boolean` to
`FoldSceneOptions`; in `buildFoldScene` resolve `const openRing = opts.openApexRing ?? OPEN_APEX_RING`,
pass it to `setupGuidedFold(model, net, openRing)` (add the param, default `OPEN_APEX_RING`), and gate
the symmetry projection with `mode === "guided" && !openRing && (opts.driveApexHub ?? DRIVE_APEX_HUB)`.
Actuated mode untouched.

**No GPU change:** driven nodes are already placed kinematically by the shader
(`mix(rest, goal, uFoldPercent)`); `build.ts` sets `goal`/`driven` before `GpuFoldSolver.create`, so
the GPU follows automatically.

## Validated (real pipeline; GPU-equivalent stateless θ for the nudge test)

| N | nudged fold-0 εmax | folded hole (straight-up → cone) | fold@1 εmax | apex height |
|---|---|---|---|---|
| 6 | 0.85 → **0.000** | 12.1 → **8.6 mm** (~29% shrink) | 0.336 | 0.68 ≈ 0.96·H |
| 8 | 0.85 → **0.000** | 23.6 → **18.7 mm** | 1.218¹ | 0.57 ≈ 0.94·H |

¹ N=8's 1.218 is the **pre-existing handed-triangulation artifact** (winding-independent) — OUT OF
SCOPE; do not gate this task on it. It still gets the flat-stability bar.

---

## The S8 apex-defect test conflict (read before touching A1/A2's files)

Opening the apex makes the **S8 apex-defect residual** (`kinematics.apexDefectResidual`, asserted
`< 1e-2`) rise (~0.18 cone-mapped / ~0.11 straight-up) for a measured reason: **that test confirms the
apex closes to a POINT** (`Σ apex-angles = Nη`). A real major-cut kirigami apex is an **open hole**, so
it never closes to a point — the user's physical models confirm this. The old `tips→(0,0,H)` fold only
passed S8 *because* it pinched the cut shut. **No drive height fixes the residual** (swept; z=H is the
min and still 0.11). So S8 must be **reframed**, not re-baselined — and that's a test change in A2's
file, not a bug in A3's code. Likewise A1's projection-demo asserts a mechanism this task supersedes.

---

## Agent assignment (file-ownership matrix H.6 — one writer per file)

| File | Owner | Change |
|------|-------|--------|
| `kirigami/sim/build.ts` | **A3** | cone-mapped apex-ring drive + `openApexRing?` override + projection gate |
| `tests/sim.test.ts` | **A3** | **perturbed** flat-stability + fold-reaches-H + **hole shrinks to ≈ rApex·R/s** |
| `tests/kinematics.test.ts` | **A2** | reframe the apex-defect (S8) test — see below |
| `tests/structural.test.ts` | **A1** | projection-demo: opt out via `{openApexRing:false}` (or delete; superseded) |
| everything else | — | no change (no foldnet/model/forces/gpu work) |

### A3 — `build.ts` + `tests/sim.test.ts`
- `build.ts`: the cone-mapped drive above; add `openApexRing?` to `FoldSceneOptions` and thread it
  through `buildFoldScene` → `setupGuidedFold` (new last param, default `OPEN_APEX_RING`); gate the
  symmetry projection with `!openRing`. Don't touch `setupActuatedFold`. `OPEN_APEX_RING=false` (or
  `{openApexRing:false}`) reproduces the legacy collapsed-tip output exactly.
- `sim.test.ts`: for N∈{6,7,8} — (a) **perturb** free nodes (`position[3i+2] += 1e-5·sin(i)`),
  `solve(8000,0)`, assert `maxStrain < 0.05` (broken ≈0.85; unperturbed assertions are useless here);
  (b) fold to 1, assert mean tip height within ~5% of `H·(1 − rApex/s)`; (c) assert the folded hole
  **shrank**: mean folded rim radius ≈ `rApex·R/s` within ~15% (and strictly **< rApex**, i.e. it is
  not the unfaithful straight-up size). N=8 excluded from any fold@1 strain bar.

### A2 — `tests/kinematics.test.ts` (reframe S8)
The apex no longer closes to a point by design. Replace the `apexDefectResidual < 1e-2` assertion with
the **open-apex forward confirmation**: fold guided to 1 and assert the apex-ring mean folded radius ≈
`rApex·R/s` (the cut folded to its isometric hole) — that is the real C1/C2 forward check for a
major-cut kirigami. *Optionally* keep the original point-closure `apexDefectResidual < 1e-2` assertion
but build with `buildFoldScene(state, {openApexRing:false})`, labelled as the thin-material/idealised
closing geometry, so S8's point-closure path still has coverage. Do **not** simply loosen the threshold
on the default (open) geometry — that would assert a meaningless number.

### A1 — `tests/structural.test.ts` (projection demo)
The per-step orbit-projection demo needs a *free* hub, which no longer exists by default. Pass
`buildFoldScene(state, {openApexRing:false, driveApexHub:false})` to restore the free hub for that demo
(uses A3's new override) — or delete the demo, since the projection mechanism is superseded by the
driven ring. Re-baseline the apex-strain-spread numbers only on the explicitly-free-hub path.

---

## Acceptance criteria

- **Nudged** fold-0 `maxStrain < 0.05` (was ~0.85) for N∈{6,7,8} — flat is *stable*, not just
  stress-free-when-untouched.
- Guided fold to 1: mean tip height within ~5% of `H·(1 − rApex/s)`; folded hole radius ≈ `rApex·R/s`
  and strictly **< rApex** (the hole shrinks, matching the physical model); fold@1 `εmax` unchanged
  (~0.336 N=6). N=8 excluded from the fold-strain bar.
- `OPEN_APEX_RING=false` / `{openApexRing:false}` reproduces today's collapsed-tip output exactly.
  Actuated mode unchanged. Full suite green; `tsc --noEmit` clean.
- S8 (A2) reframed to the open-apex hole-radius check (or point-closure kept only on the
  `{openApexRing:false}` path); A1 projection demo green via the free-hub opt-out.

## Validation method (repo vitest config won't load headless)

`vitest.config.ts` fails headless (FKLD CoffeeScript plugin). For ad-hoc checks run a throwaway
repo-root vite config with only the `@kirigami`/`@fkld` aliases via
`node_modules/.bin/vite-node -c <config> <script>`, then delete both. All numbers above were measured
this way (incl. a GPU-equivalent stateless-θ stepping loop — no WebGL headless). `tsc --noEmit` works.

## Sequencing

1. **A3** lands `build.ts` (cone-mapped drive + `openApexRing?` override) + `sim.test.ts`.
2. **A2** and **A1** update their own tests against A3's override (one `{openApexRing:false}` opt-out
   each, plus A2's reframed open-apex assertion). They can start once A3's override name is in.
3. Full suite green before merge; the **perturbed** flat-stability test is the tripwire the old
   unperturbed tests missed.


<!-- ===== New instruction set appended below ===== -->

# New Task — Robust Near-Closing Apex (apex-mesh rework / INVESTIGATION)

**From:** Planner. **Type:** EXPLORATORY, HIGH-RISK research — **no validated solution exists**; this is
"diagnose, try, validate, or fall back." Owner: **A1** (`foldnet.ts`/`model.ts`). Read the whole thing
incl. the **Kill condition** before starting.

---

## Why this task exists

Physical folds of this pattern **nearly close the apex** at full fold (the user confirmed: near-closed
in *all* their tests, every N). The sim cannot reproduce that robustly. The 0%-fold buckling is already
fixed by driving the apex ring (A3, `build.ts`) — but every faithful-shrink attempt fails:

| approach | result |
|---|---|
| straight-up drive `(flatXY,H)` | stable, clean strain, but apex **stays open** at ~flat-cut size (unfaithful) |
| cone-map drive `(·R/s, ·)` | shrinks, but **fake 0.29 apex strain** (geometric — pinned at compressed positions; killing the inter-rim bars' stiffness does NOT help) |
| free **release** + projection | **erratic across N** (see table) — only N=6 nearly-closes cleanly |

**Free-release hole at fold 1 (the natural fold), measured:**

| N | flat cut | released hole | apex strain | mean | verdict |
|---|---|---|---|---|---|
| 4 | 5.6 | 4.9 (barely) | 0.085 | 0.111 | ✗ |
| 5 | 8.5 | 7.9 (barely) | 0.043 | 0.049 | ~ |
| 6 | 12.4 | **2.5 (near-closed)** | 0.026 | 0.078 | ✓ |
| 7 | 17.4 | 17.7 (**grows**) | 0.111 | 0.190 | ✗ |
| 8 | 23.9 | 33.5 (**blows up**) | 0.444 | 0.383 | ✗ |

So the apex mesh has **no clean near-closed isometric equilibrium for most N** — its free fold barely
moves (N=4/5) or buckles outward (N=7/8). This is the same family as the known **handed-triangulation
artifact** (N=8 `εmax 1.218`, out-of-scope elsewhere) and the **removed inner apex bar** (jitter fix,
`foldnet.ts:138`). The goal is to fix the *mesh* so the apex folds near-closed cleanly for all N.

## Goal (acceptance — must hold for **every** N ∈ {4,5,6,7,8})

1. Folded apex **nearly closes**: hole diameter < ~30% of the flat-cut diameter (`2·rApex`).
2. **Low strain:** apex-region bar strain < 0.06, mean bar strain < 0.10 (near-isometric premise).
3. **Fold-0 stable:** nudged (`+1e-5·sin(i)` on free nodes) `maxStrain` < 0.05.
4. **No apex jitter** (the reason the inner bar was removed — don't reintroduce an undamped one).
5. Reversibility switch restores today's mesh+drive exactly. Actuated mode unchanged.

## Phase 1 — CHARACTERISE before changing (this is most of the work)

Instrument the free-release fold (the script harness below) and answer:
- **Why N=6 closes but N=7/8 blow up.** Track per-orbit apex-node trajectories and which beams buckle
  (sign of `l−l0`). Is the blow-up an asymmetric mode the projection misses, or a genuine outward
  buckle of the lateral faces?
- **Handedness hypothesis.** The molecule is triangulated by fanning from `innerMid` with a fixed
  diagonal handedness (`foldnet.ts` `addTri(...)` order). Does the erratic behaviour correlate with
  that handedness (e.g., flip the diagonal and see if the failing N change)? The known
  handed-diagonal-triangulation residual (~5%) likely shares this root.
- **Bracing hypothesis.** The apex lost its inner ring bar (jitter fix). Is the apex under-braced, so
  the free fold has a floppy/buckling mode? Would a **soft, well-damped** inner brace (not the old stiff
  one) give the apex a clean near-closing path without jitter?

Deliverable of Phase 1: a one-paragraph root-cause statement naming which mesh feature(s) cause the
erratic fold, backed by measured numbers — *before* writing any mesh change.

## Phase 2 — Candidate fixes (behind a reversibility switch; try cheapest first)

Driven by Phase 1, e.g.:
- **Symmetric (non-handed) apex/molecule triangulation** — remove the diagonal bias so all N fold the
  same way.
- **Soft damped apex brace** — a low-stiffness inner ring or hinge that conditions the apex without
  re-causing jitter.
- **Re-mesh the apex region** so near-closing is an out-of-plane face rotation (the physical mechanism),
  not in-plane bar compression.
Each change: re-run the full Goal battery for **all** N — not just the N you were tuning.

## Phase 3 — Drive coupling (A3, after A1's mesh lands)

Once the mesh folds near-closed cleanly, the apex-ring drive becomes "drive at fold 0 (stability),
then **drive-to-natural / release** at higher fold so it reaches the near-closed low-strain shape." For
N=6 today, *drive-to-precomputed-natural-position* already gives fold-0 nudged 0.000 + fold-1 hole
2.5mm @ strain 0.026 — that recipe should generalise **only after** the mesh is fixed for all N.

---

## Agent assignment (file-ownership matrix H.6)

| File | Owner | Change |
|------|-------|--------|
| `kirigami/sim/foldnet.ts` | **A1** | apex/molecule triangulation + bracing rework (Phase 1–2), reversibility switch |
| `kirigami/sim/model.ts` | **A1** | beam/crease classification or stiffness for the reworked apex, if needed |
| `kirigami/sim/build.ts` | **A3** | Phase 3: drive-at-0 → drive-to-natural/release; sequence **after** A1 |
| `tests/structural.test.ts` | **A1** | near-close + apex-strain<0.06 + mean<0.1, **all N** |
| `tests/sim.test.ts` | **A3** | fold-0 stable + fold-1 near-closed, all N |
| `tests/kinematics.test.ts` | **A2** | S8 reframe: assert apex folds **near-closed** (not point-closure, not open) |

> **A1 owns the core and goes first.** A3 only re-touches the drive once A1's mesh folds cleanly. A2's
> S8 reframe is now "apex nearly closes" — consistent with the physical model.

## Kill condition / fallback (READ THIS)

This may not be solvable cleanly. **Stop and report to the planner** if, after Phase 1, no candidate
change can hit **all five** Goal criteria for **all** N without regressing fold-0 stability or
reintroducing jitter. The accepted fallback is the **straight-up drive** (stable, clean strain, apex
stays open) with the non-closing apex **documented** as a bar-and-hinge fidelity limit. Do **not** ship
a per-N hack (works for N=6, broken elsewhere) or the cone-map (fake strain). A negative result here is
a valid, reportable outcome.

## Validation method (repo vitest config won't load headless)

`vitest.config.ts` fails headless (FKLD CoffeeScript plugin). Use a throwaway repo-root vite config
with only the `@kirigami`/`@fkld` aliases via `node_modules/.bin/vite-node -c <cfg> <script>`, then
delete both. Harness already proven: drive apex ring straight-up → fold to 1 → release
(`driven=fixed=0` on `tips ∪ apexHub`, set `symmetryOrbits` = the 3 hub orbits + tips) → relax → read
hole (mean rim radius·2/scale) and split bar strain into apex (flat r<0.15) vs rest. `tsc --noEmit`
works directly.

## Sequencing

1. **A1 Phase 1** — characterise the erratic free fold (root cause, measured). Report before changing.
2. **A1 Phase 2** — try fixes; full Goal battery, all N, after each.
3. **A3 Phase 3** — couple the drive (drive-to-natural/release) once the mesh is robust; **A1/A2/A3**
   update tests.
4. If Phase 1–2 can't meet the Goal for all N: **fall back to straight-up + document** (kill condition).

**Kill-condition strengthened (apex-mesh investigation):** on failure the agent must NOT silently
revert. It must HALT and report (1) WHEN — phase / candidate / N / which of the 5 Goal criteria broke,
with numbers; (2) WHY — the measured root-cause mechanism (e.g. the bracing-stiffness vs jitter
trade-off), not just the symptom; (3) what was tried and ruled out. Falling back to straight-up is the
user's decision on that evidence, not the agent's to make silently. A well-diagnosed negative result is
an expected, valid deliverable.


<!-- ===== New instruction set appended below ===== -->

# New Task — Calibrated Elastic Bending for Faithful Apex Closing (model enhancement)

**From:** Planner. **Supersedes** the apex-mesh-rework investigation (ruled out: the failure is not a
symmetry/conditioning artifact — proven by full-symmetry enforcement changing nothing). This is the
**model-physics** fix, and unlike everything before it, it is **validated up front** (spike below).
Goal: the folded apex **nearly-closes across all N**, matching physical paper models, **without breaking
the structural readout, guided/actuated fold, real-time GPU, or paper fidelity.**

---

## Why this is the fix (and why it's principled, not a hack)

The diagnosis chain: the apex buckles *outward* for N≠6 (hole *grows*), and it's a **symmetric,
genuine** configuration — full N-fold symmetry enforcement changed nothing (N=8 still 33.5mm). So it's
**missing physics**, not noise. Real material closes because it has **bending stiffness** (resists
curvature → faces curl smoothly to closed instead of buckling sharply). Proper bar-and-hinge
(**Filipov, Tachi & Paulino 2017**; **Schenk & Guest 2011** — the paper's own cited framework) puts a
**bending hinge on every interior edge**, stiffness ≈ plate bending `D = E·t³ / 12(1−ν²)`. **The current
sim under-models this** (`kFacet = 0.7`, a low relative gain). Calibrating it up is *more* paper-faithful,
not less.

**Validated spike (free + symmetry-enforced fold, the hardest case):**

| N | default `kFacet 0.7` | `kFacet 5` | `kFacet 20` |
|---|---|---|---|
| 5 | hole 7.8mm, apex strain 0.08 | 3.1mm, 0.06 | 2.5mm, 0.22 |
| 7 | 17.6mm, 0.12 | **5.1mm**, 0.14 | 4.6mm, 0.28 |
| 8 | **33.5mm (buckled open)**, 0.45 | **7.5mm**, 0.19 | 3.5mm, 0.34 |

Raising bending stiffness **collapses the N=8 apex 33.5 → 7.5mm and makes every N close consistently.**
There is a sweet spot (~`kFacet 5`): closes well at moderate strain; `kFacet 20` nearly closes but
strain climbs — that residual strain is what Phase 2 (thickness) refines. **The lever works and the
mechanism already exists** — this task is calibration + extension + readout, not a new solver.

---

## Phase 0 — Calibration & integrator stability (do first)
- Define a **bending modulus** in the sim's relative units, derivable from real `E, t, ν` (document it
  like `EA`/`kFold` — relative until a modulus is supplied). Sweep to confirm the value that closes the
  apex across **all** N with acceptable strain (spike says ~5–20; pin it with the thickness target of
  Phase 2 in mind: hole → ≈ `rApex·R/s`).
- **Integrator:** higher hinge stiffness shortens the stable timestep — verify `computeDt` adapts and
  the explicit solver doesn't blow up (and that real-time step budget still holds; if dt drops too far,
  consider sub-stepping the bending term or an implicit/semi-implicit hinge update — flag if needed).

## Phase 1 — Elastic bending stiffness (the core; VALIDATED lever)
- **`model.ts` (A1):** add the bending-modulus param; assign a **passive bending hinge stiffness to all
  interior edges** (facets **and** the passive component of M/V creases — bending resists curvature
  deviation from `restAngle`, *independent of and additive to* the fold actuator `targetTheta`). Today
  only facets carry `kFacet`; extend the calibrated bending term to every interior edge.
- **`forces.ts` (A3):** apply the passive bending moment `k_bend·(θ − restAngle)` on bending edges, on
  **top of** the existing actuator term `k·(target − θ)` for M/V. Keep the hot loop lean (one extra
  term). MUST be mirrored byte-for-byte in the GPU shader (shared contract with A4).
- **`structural.ts` (A1):** add the **bending energy** `½·k_bend·(θ−rest)²` to `totalEnergy` and expose a
  bending-energy field; the strain/stress/energy readout stays correct and becomes *more* paper-complete.
- **`gpu/shaders.ts` + `gpu/pack.ts` (A4):** pack `k_bend` per crease and add the passive bending term to
  the position shader's hinge force — same code path, no new GPU pass, real-time preserved. Shared
  actuator+bending formula contract with A3's `forces.ts`.
- **`build.ts` (A3):** **re-evaluate the apex drive.** With bending the apex may close *naturally* —
  test whether the open-apex-ring drive is still needed for fold-0 stability or is now subsumed. Simplify
  if so; keep behind the reversibility switch either way.
- **Validate (all N):** apex nearly-closes; existing fold features intact (guided reaches H, actuated
  `F_act` finite, flat baseline ≈0, strain monotonic). Re-baseline strain **numbers** (physics improved)
  but no feature regressions.

## Phase 2 — Thickness-aware near-closed target (refine; only if needed)
`kFacet 20` nearly-closes but over-strains; the physical near-closed size is the thickness relief
`≈ rApex·R/s` (not a point). Add a **thickness term** — a mid-surface offset on the hinges *or* a soft
penalty giving the apex a preferred near-closed radius — so it stops at the relief size at low strain.
Lighter than contact. Tune jointly with the Phase-0 bending modulus.

## Phase 3 — Self-contact (only if interpenetration is observed)
If converging faces visibly pass through each other, add **apex-local** self-contact (penalty),
spatial-hash gated, region-restricted to preserve real-time. **Deferred** — likely unnecessary once
Phase 1+2 give the right near-closed geometry; do not build it speculatively.

---

## Agent assignment (file-ownership matrix H.6)

| File | Owner | Change |
|------|-------|--------|
| `kirigami/sim/model.ts` | **A1** | bending modulus param + per-edge bending stiffness; calibration |
| `kirigami/sim/structural.ts` | **A1** | bending energy in `totalEnergy` + field; readout stays correct |
| `kirigami/sim/foldnet.ts` | **A1** | mark which interior edges carry bending (if not derivable in model) |
| `tests/structural.test.ts` | **A1** | bending energy unit test; re-baseline apex strain (all N) |
| `kirigami/sim/forces.ts` | **A3** | passive bending moment term (CPU reference) |
| `kirigami/sim/build.ts` | **A3** | re-evaluate / simplify the apex drive under bending |
| `kirigami/sim/solver.ts` | **A3** | dt / sub-stepping if Phase-0 stability needs it |
| `tests/sim.test.ts` | **A3** | apex nearly-closes all N + guided H + fold-0 stable; re-baseline |
| `kirigami/sim/gpu/shaders.ts`, `gpu/pack.ts` | **A4** | GPU bending parity (shared contract w/ A3); contact in Phase 3 |
| `kirigami/view/sim-canvas.ts`, `sim-modal.ts` | **A4** | optional bending-energy field; verdict unaffected |
| `tests/kinematics.test.ts` | **A2** | apex-defect reframe to "nearly closes ≈ rApex·R/s" |

> **A1 + A3 are the core** (the physics: stiffness, force, readout, fold). **A4** mirrors it to the GPU
> (the app backend) — *required*, or CPU and the real app diverge. **Shared contract:** the per-edge
> hinge moment is `k_actuator·(target − θ) + k_bend·(θ − restAngle)`, implemented byte-identically in
> `forces.ts` (A3) and `gpu/shaders.ts` (A4).

## Acceptance ("don't break anything" is the hard bar)
- Apex nearly-closes (hole → ≈ `rApex·R/s`) for **all** N∈{4..8}; apex strain < ~0.1; fold-0 stable; no jitter.
- **All existing features intact:** guided reaches H, actuated `F_act` finite/>0, SVG/FKLD exports
  unchanged, structural readout correct (now incl. bending), GPU↔CPU parity < 1e-3, real-time step budget held.
- Existing test **numbers** re-baselined (strain improves); **no feature regressions**; `tsc` clean; suite green.
- Reversibility: bending modulus → ~0 reproduces today's behaviour exactly.
- Paper fidelity: cite Filipov 2017 / Schenk-Guest for the bending term; document the relative calibration.

## Risk
- **Phase 1 (bending): LOW–MED — validated lever, mechanism already present.** Main risks: (i) integrator
  stability vs higher stiffness (Phase 0 mitigates), (ii) re-baselining many existing strain assertions.
- **Phase 2 (thickness): MED** — a modeling choice; tune with bending.
- **Phase 3 (contact): HIGH/expensive — deferred & gated; probably unneeded.**

## Validation method
vite-node throwaway config (proven; all spike numbers above measured this way), GPU-equivalent
stateless-θ for the real-app path, `tsc --noEmit` directly.

## Sequencing
1. **Phase 0** calibration + integrator check (A1/A3 jointly).
2. **Phase 1**: A1 (`model`/`structural`) + A3 (`forces`/`build`) land the CPU physics → validate apex
   closes + suite green → A4 mirrors to GPU + parity check.
3. **Phase 2** only if strain/size needs refining; **Phase 3** only if interpenetration appears.
4. Honest expectation: **Phase 1 alone likely delivers "apex closes robustly"**; 2–3 are refinements.

**Planner call added to the bending plan — co-tune Phase 0 (bending) + Phase 2 (thickness).** They are
coupled: bending stiffness decides whether the apex closes; the thickness term decides where it stops
(spike: kFacet 5 → 7.5 mm @ strain 0.19; kFacet 20 → 3.5 mm @ 0.34). Calibrate the pair jointly to the
joint target (hole ≈ rApex·R/s AND apex strain < ~0.1, all N) rather than locking the bending constant
in Phase 0 and later having Phase 2 fight it. If Phase 1 lands in tolerance alone, Phase 2 is unneeded.
