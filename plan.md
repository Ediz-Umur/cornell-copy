# Forward Process Plan — Aligning AKDE's Simulation with DETC2019-97557 §3.2

**Goal:** Turn AKDE's folding simulation into a faithful implementation of the
**forward process** of Liu, Chuang, Sang & Sabin, *Programmable Kirigami*
(DETC2019-97557, §3.2) — a coupled **kinematic + structural** analysis of the
fold that reads out **dihedral angle, stress, strain, and mechanical energy**,
uses those to estimate the **actuation force/energy**, and **feeds the results
back** into the kirigami pattern design (the paper's Figure-6 reciprocal loop).

**Authority:** DETC2019-97557 §3.2, Eqs. (5)–(6), Figures 6–8; the pin-joint
truss framework of Schenk & Guest (2011); the bar-and-hinge GPU solver of
Ghassaei, Demaine & Gershenfeld (already in `kirigami/sim/`).
**Companion docs:** `theory/plan.md` (inverse process — geometry authority,
unchanged by this work), `theory/sim-ecs.md` (current sim architecture).
**Status:** Plan / not yet implemented.
**Scope guard:** Changes are confined to `kirigami/sim/`, its `gpu/` shaders, and
the sim view/controller wiring. **No change** to v1 geometry
(`model/geometry.ts`), the C1–C6 constraints, validation, or SVG/FKLD export.
Units stay **mm**; angles **rad** internally. Default inputs unchanged
(N=6, L=L₀=100, H=R=100, T=1).

---

## 0. Symbol map (paper ↔ code)

| Paper | Meaning | Code today | This plan |
|-------|---------|-----------|-----------|
| γ | dihedral angle between adjacent faces | `computeThetas` measures θ = π − γ (`forces.ts`) | add Eq. (5) `gammaEq5` in `kinematics.ts`; keep θ as solver workhorse |
| δ, ε | angles between molecule edges and the crease line | — | `computeMoleculeDeltaEpsilon(state)` in `geometry.ts` (flat-net measure + analytic) |
| a, b, c | three edge vectors at the vertex (Eq. 5) | crease nodes n1(wing₁), n2(wing₂), n3,n4(crease) in `model.ts` | a = (p₄−p₃), b = (p₁−p₃), c = (p₂−p₃) |
| K | hinge stiffness, set by **cut length** | `creases.k = (1−cutRatio)·base·l0`, but `cutRatio≡0` | wire `cutRatio` from real cut length (G1) |
| d | displacement / fold deviation | — | per hinge: Δθ = θ − θ_rest; global: node displacement |
| F (Eq. 6) | required actuation force | unobtainable (driven nodes zeroed) | anchor reaction in **actuated** mode (G3) |
| stress / strain | membrane state of faces | beam `(l−l0)` computed then discarded | surfaced per-beam/per-face (G2) |
| mechanical energy | folding energy | discarded | `E = ΣU_beam + ΣU_crease` (G2) |
| Fig. 6 loop | Rhino/GH ⇄ ANSYS ⇄ Unity | one-way viewer | `getForwardMetrics()` → planner (G4) |

---

## 1. What the paper's forward process actually is

DETC §3.2 simulates the fold from the flat 2D net to the 3D goal in **two coupled
analyses**:

**1.1 Kinematic analysis** — the geometric transformation, characterized by
**dihedral angles** and **nodal coordinates**. The dihedral angle γ between two
adjacent faces is computed from the three edge vectors `a, b, c` meeting at the
shared vertex and the molecule angles δ, ε (angles between the molecule edges and
the crease line):

> **Eq. (5):**  `sin γ = (1 / (sin δ · sin ε)) · (1 / (|a|³·|b|·|c|)) · (a × (c × a)) · (a × b)`

Kinematic engines the paper lists: rigid-origami (Tachi 2009), FEM (McGough 2014),
Kangaroo (Piker). AKDE uses the bar-and-hinge truss.

**1.2 Structural analysis** — the **force and energy required** for folding, *from
which the proper actuation method can be determined*, coupled to the kinematics by
a per-hinge material **stiffness K**:

> **Eq. (6):**  `K d = F x`  (linear structural relation; read as `F = K·d`, force = stiffness × displacement)

**K is set by the cut pattern** (the paper's central structural statement):
> "The increase of the total length of a cut line will weaken the hinge,
> resulting in the decrease of the K value. The K value will increase if the
> hinge is reinforced by additional stiff materials."

Built on the **pin-joint truss** of **Schenk & Guest (2011)**, run as a
**reciprocal feedback loop** (Figure 6):

```
Rhino + Grasshopper  ⇄  ANSYS (FEA: stress/strain)  ⇄  Unity 3D (dynamic sim)
   (computational modeling)        (structural)            (kinematic / display)
```

Strain, stress, and mechanical energy are extracted **along with** the kinematic
simulation and **used to inform the design of the kirigami pattern**. Figure 7
shows γ from nodal coordinates; Figure 8 shows the ANSYS stress field on the
folding molecule.

**Essential character:** the forward process is **actuation-and-mechanics
centric** — assign stiffness, drive the creases, and *measure the force/energy/
stress it costs to fold*, so you can (a) choose an actuator and (b) revise the
cut pattern. It is **not** "just play the fold to the answer."

---

## 2. What AKDE has today (gap analysis)

Current forward sim (`kirigami/sim/`; see `theory/sim-ecs.md`):

- **Topology** `foldnet.ts` — analytic apex-centered fan; cuts = absent edges;
  distinct apex tips; `basePairs`, `valleyOuter`, `tips`, `meta.scale`. **Keep.**
- **Model** `model.ts` — bar-and-hinge SoA. `beams.k = EA/l0`; crease torsional
  springs `creases.k = (1 − cutRatio)·base·l0`; face interior-angle springs.
  This **is** a Schenk–Guest pin-joint truss with hinge springs. **Keep, extend.**
- **Forces** `forces.ts` — axial + crease + face + viscous damping; explicit
  Euler; `computeThetas` = signed unwrapped θ via `atan2`(normals). The beam
  strain `(l−l0)` and crease moment `k(target−θ)` are computed *inside* the loop.
- **Solver** `solver.ts` — `FoldSolver.step/solve`; `driveBoundary` moves driven
  nodes rest→goal by `foldPercent`.
- **Fold setup** `build.ts` — `setupGuidedFold` **kinematically drives the
  boundary** to the goal mesh (tips→`(0,0,H)`, base pairs→radius R, valley→inside
  tuck). The structure is *guided to the answer*.
- **GPU** `gpu/{pack,shaders,gpu-solver}.ts` — per-node gather transcription of
  `forces.ts`; `pack.ts` already reserves the **`position.w` channel for "strain
  out"** (line 19). **View** `sim-canvas.ts` shares `model.position` as the render
  buffer and reads the GPU result back via `readInto`.

### The four gaps vs the paper

| # | Paper requirement | AKDE today | Fix |
|---|-------------------|-----------|-----|
| **G1** | Stiffness **K set by cut length** (Eq. 6) | `buildFoldScene` calls `buildModel(net, params)` with the **default `cutRatio = () => 0`** — the kirigami stiffness coupling is never wired to real cut lengths. | Derive `cutRatio` per crease from `computeMinorCutLength`/`r_apex`. |
| **G2** | **Structural readout:** stress, strain, **mechanical energy**, required **actuation force** | beam strain and crease moment computed then discarded; nothing surfaced. | `structural.ts` extracts per-element + global mechanics. |
| **G3** | **Actuation-centric fold:** drive creases, *measure the cost* | fold kinematically driven to goal; driven nodes are `fixed`, so their reaction (the actuation force) is **zeroed and lost**. | new **actuated** mode: drive creases, pin minimal anchor, read reaction. |
| **G4** | **Feedback loop** informs pattern design (Fig. 6) | one-way viewer. | `getForwardMetrics()` → planner warnings + design suggestions. |

---

## 3. Target architecture

Three new modules mirror the paper, consolidating the Figure-6 toolchain in-browser:

```
kirigami/sim/
  kinematics.ts   NEW  — γ via Eq (5) + δ,ε; nodal trajectory; folded apex-defect (closes S8)
  structural.ts   NEW  — per-element strain/stress/energy, global E, actuation force ("ANSYS")
  actuation.ts    NEW  — energy/force → actuator class (manual/servo/SMA/DNA); paper §4 hook
  foldnet.ts      edit — expose per-edge cutLength + fullHingeLength for K
  model.ts        edit — split crease stiffness (actuator vs passive K); store restAngle, KPassive
  forces.ts       edit — optional reaction capture (pre-zero force on fixed nodes)
  solver.ts       edit — actuated mode; record MechanicsFrame history per foldPercent
  build.ts        edit — buildFoldScene(state, {mode:"guided"|"actuated", params})
  gpu/shaders.ts  edit — write per-node strain into position.w (already reserved)
kirigami/view/
  sim-canvas.ts   edit — per-vertex field colormap (strain/energy/stress); legend
  sim-modal.ts    edit — mode toggle, field selector, mechanics readout, actuation verdict
kirigami/controller/
  kirigami-controller.ts edit — getForwardMetrics(); push aggregates to planner (G4)
```

**Toolchain mapping (Figure 6 → AKDE):**

| Paper node | Paper tool | AKDE realization |
|------------|-----------|------------------|
| Computational modeling | Rhino + Grasshopper | `model/geometry.ts` + `model/pattern.ts` + `sim/foldnet.ts` |
| Structural (FEA) | ANSYS | `sim/structural.ts` (bar-and-hinge as the FE discretization) |
| Dynamic simulation | Unity 3D | `sim/solver.ts` + `view/sim-canvas.ts` (Three.js) |
| Feedback loop | manual round-trip | `controller.getForwardMetrics()` → planner (G4) |

**Why bar-and-hinge is a legitimate "ANSYS":** Schenk & Guest (2011) — the paper's
cited structural framework — *is* a pin-jointed bar truss with torsional hinge
stiffness, which is exactly `model.ts`. Bars give axial strain/stress; hinge
springs give the fold moment; the sum gives mechanical energy. It is a
reduced-order FE model, not a continuum mesh (fidelity boundary in §11).

### 3.1 Data flow (new)

```
                    buildFoldScene(state, {mode})
                               │
            ┌──────────────────┼───────────────────┐
            ▼                  ▼                    ▼
        foldnet.ts          model.ts             solver.ts
     (cutLength per     (KPassive per crease   (step → positions)
      edge, topology)    from G1; restAngle)        │
                                                     ▼  every eased foldPercent
                                   ┌──────────── model.position ───────────┐
                                   ▼                                        ▼
                            kinematics.ts                            structural.ts
                        (γ Eq5, apex defect)                 (strain/stress/energy, F_act)
                                   └───────────────┬───────────────────────┘
                                                   ▼
                                            MechanicsFrame
                                   ┌───────────────┴───────────────┐
                                   ▼                               ▼
                             sim-canvas.ts                   controller
                          (field colormap)            getForwardMetrics() → planner (G4)
```

**Key simplification:** `kinematics.ts` and `structural.ts` are **pure functions
of `model.position` + topology**, so they run as a **CPU post-pass after each
frame regardless of backend** (the GPU `readInto` already syncs positions into
`model.position`). No shader change is required for the per-frame mechanics
*numbers*; the only optional GPU work is writing per-node strain into the reserved
`position.w` for fast per-pixel coloring (§5.4).

---

## 4. Detailed design

### 4.1 Kinematic analysis (`kinematics.ts`) — Eq. (5)

Keep `computeThetas` (robust unwrapped θ) as the quantity that drives the solver.
Add a paper-faithful Eq. (5) evaluator for fidelity, validation, and readout.

**Vector definitions** (mapped to the existing crease record in `model.ts`):
at crease *i*, the shared crease edge is (n3, n4); the two opposite "wing"
vertices are n1 (on face1) and n2 (on face2). Take the shared vertex = p₃ (node
n3) and:

```
a = p₄ − p₃     // along the crease line (n3 → n4)
b = p₁ − p₃     // into face1 (toward wing n1)  → δ = ∠(a, b)
c = p₂ − p₃     // into face2 (toward wing n2)  → ε = ∠(a, c)
```

**δ, ε** are fixed by the flat net (they do not change as it folds). Provide
`computeMoleculeDeltaEpsilon(state)` in `model/geometry.ts`:

- **Measured form (robust, default):** read δ = ∠(a,b), ε = ∠(a,c) from the
  **flat foldnet** at build time and store per crease (they are constants of the
  pattern).
- **Analytic cross-check (uniform pyramid):** for the symmetric edge molecule the
  valley crease is the wedge bisector and each molecule slant leg sits at the
  half-wedge from it; δ = ε reduces to a closed form in η, θ (document the
  derivation next to `computeEta`/`computeTheta`). Assert measured ≈ analytic.

**Eq. (5) evaluator:**

```ts
// kinematics.ts
export function gammaEq5(a: V3, b: V3, c: V3, delta: number, eps: number): number {
  const num = dot(cross(a, cross(c, a)), cross(a, b));
  const den = Math.sin(delta) * Math.sin(eps) * Math.pow(len(a), 3) * len(b) * len(c);
  return Math.asin(clamp(den !== 0 ? num / den : 0, -1, 1));
}
```

**Outputs:**

```ts
export interface KinematicFrame {
  foldPercent: number;
  gammaPerCrease: Float32Array;   // Eq (5), one per interior crease
  thetaPerCrease: Float32Array;   // solver's measured θ = π − γ (for cross-check)
  meanGamma: number;
  apexDefectResidual: number;     // |Σ(2π − Σγ_apex)| on the FOLDED geometry — re-checks C1
  nodePositions: Float32Array;    // 3N snapshot (nodal-coordinate trajectory)
}
```

**Validation invariant:** `gammaEq5 ≈ π − thetaPerCrease` within `1e-3` at every
crease and every `foldPercent ∈ {0.25, 0.5, 1.0}` for `N ∈ {3,4,6}`. The
`apexDefectResidual` closes roadmap item **S8** (forward confirmation of C1/C2).

### 4.2 Structural analysis (`structural.ts`) — Eq. (6), the "ANSYS" pass

All quantities are pure functions of the current node positions; this module makes
them first-class. **Passive vs. actuator stiffness** must be separated (a
subtlety the current code conflates):

- The existing `creases.k`/`targetTheta` spring is an **actuator** (its rest angle
  is the *target*, so it actively folds — this models a self-folding hinge).
- The paper's **K** is the **passive elastic resistance** of the hinge (stress-free
  when flat), which the actuator works *against*. The "force/energy required to
  fold" is the work done against this passive K. Add `KPassive` per crease (rest
  angle = flat = 0), set by cut length (G1).

**Per-beam (axial / membrane):**

```
ε_b = (l − l0) / l0                       // strain (dimensionless, scale-invariant)
N_b = k_b · (l − l0) = EA · ε_b            // axial force
σ_b = E · ε_b   (reported as N_b when A unknown; see §4.6 units)
U_b = ½ · k_b · (l − l0)²                  // axial elastic energy
```

**Per-crease (bending / hinge):**

```
Δθ   = θ_i − θ_rest,i                      // θ_rest = flat-net dihedral (0 for fold angle)
M_i  = KPassive_i · Δθ                     // hinge moment — Eq. (6) per hinge: F = K·d, d = Δθ
U_i  = ½ · KPassive_i · Δθ²                // hinge elastic energy
```

**Global:**

```
E(foldPercent)   = Σ U_b + Σ U_i           // mechanical energy required (actuator sizing)
F_act            = ‖ Σ_{a∈anchor} reaction_a ‖   // required external force (actuated mode, §4.4)
peakHingeMoment  = max_i |M_i|
strainPerFace[f] = mean of its 3 beams' |ε_b|   // Figure-8 colormap input
energyPerCrease  = U_i
stressPerBeam    = N_b
```

**G1 — wire K to cut length (the paper's core structural claim).** In `foldnet.ts`
expose, per interior edge, the **adjacent cut length** removed from that hinge's
ligament and the **full hinge length**:

```
cutLength(edge)      = molecule dart → computeMinorCutLength(γ, w, T, θ, rApex)
                       apex-rim       → arc length at r_apex
fullHingeLength(edge)= edge.rest (the un-cut ligament span, pre-normalization)
cutRatio(edge)       = clamp(cutLength / fullHingeLength, 0, CUT_MAX)   // CUT_MAX ≈ 0.95
KPassive(edge)       = (1 − cutRatio(edge)) · basePassive · edge.rest
```

`basePassive` is a new documented modeling constant (the un-cut hinge modulus;
distinct from the `kFold` *actuator* gain). Reinforcement (paper: "additional
stiff materials") → future per-face multiplier keyed by
`fkld:faces_structuralRole = "reinforcement"`. This makes predicted fold force and
energy **respond monotonically to the cut pattern**, exactly as DETC §3.2 states,
and ties the forward result back to the [[edge-molecule]] cut parameters and C5/C6.

**Result type:**

```ts
export interface StructuralFrame {
  foldPercent: number;
  totalEnergy: number;          // Σ U_b + Σ U_i  (relative units; §4.6)
  actuationForce: number;       // NaN in guided mode; finite in actuated mode
  peakHingeMoment: number;
  maxStrain: number;
  strainPerFace: Float32Array;
  energyPerCrease: Float32Array;
  stressPerBeam: Float32Array;
}
export function computeStructuralFrame(m: BarHingeModel, foldPercent: number): StructuralFrame;
```

### 4.3 Energy → actuation (`actuation.ts`)

The paper runs the structural pass so "the proper actuation method can be
determined." Map the computed peak moment / energy / force to actuator classes
used in the paper (§4):

```ts
export interface ActuationVerdict {
  feasible: ("manual" | "servo-stepper" | "SMA-spring" | "DNA-hydrogel")[];
  recommended: string;
  note: string; // e.g. "peak hinge moment 8.2 (rel) exceeds the SMA band; use a stepper"
}
export function classifyActuation(s: StructuralFrame): ActuationVerdict;
```

Thresholds are tunable modeling constants, documented (same posture as C5/C6 — not
asserted as physical truth). This is the bridge to the paper's actuated prototypes
([[shape-memory-alloy]], servo, [[dna-hydrogel]]) and the hook for the FKLD
`fkld:meta_architecture` material library.

### 4.4 Two fold modes (`build.ts`, `solver.ts`, `forces.ts`) — G3

Keep current behavior; add the paper-faithful one.

- **`"guided"` (existing):** boundary driven rest→goal (`setupGuidedFold`). Fast,
  crisp, deterministic. Use for "does the design close?" and as the kinematic
  reference. `actuationForce = NaN` (driven nodes are fixed).
- **`"actuated"` (NEW):** drive **only the crease target angles**
  (`targetTheta · foldPercent`); pin a **minimal anchor** (one base edge +
  rotation lock) instead of the whole boundary; let the truss relax to
  equilibrium each step. The structure folds *because of the hinge actuation*, so
  stress/strain/energy are the genuine cost (the reading of Figure 8).

**Reaction-force extraction (the required actuation force).** In `accumulateForces`
the loop zeroes forces on fixed nodes (current lines ~220–227). Add an optional
`reaction: Float32Array` (3N) that **captures the accumulated force on fixed nodes
*before* zeroing** — that captured value is exactly the constraint (reaction)
force. Then:

```
F_act = ‖ Σ_{a ∈ anchorNodes} reaction_a ‖    // net external force the actuator must supply
```

At equilibrium (quasi-static ease) this is stable; record it in the
`MechanicsFrame`.

**Solver history.** `FoldSolver` accumulates, at each eased `foldPercent`:

```ts
export interface MechanicsFrame { kinematic: KinematicFrame; structural: StructuralFrame; }
// FoldSolver.history: MechanicsFrame[]   (sampled every K steps; ring-buffered)
```

so the UI scrubber shows how energy/force/strain evolve through the fold ("extracted
along with the kinematic simulation").

### 4.5 Feedback loop (`controller`, `view`) — G4

Close the Figure-6 loop:

- **Field display** (`sim-canvas.ts`): per-face strain colormap and per-crease
  energy colormap (toggle) with a legend — the in-browser Figure 8.
- **Readout panel** (`sim-modal.ts`): total energy, peak hinge moment, max strain,
  required actuation force, actuation verdict — live as the scrubber moves.
- **Back-propagate to the planner** (`controller.getForwardMetrics()`): the inputs
  panel surfaces e.g. *"max bar strain 0.12 @ fold 100% — exceeds the auxetic
  bonding-material limit"* and **suggests a design change in the inverse process's
  own terms**: increase minor-cut length on the hottest creases (lowers K, lowers
  force), or reduce H (less curvature → less tuck). This is the reciprocal coupling
  the paper draws as the central loop.

### 4.6 Units, normalization, and what is physically meaningful

`foldnet.ts` scales all coordinates by `scale = 1/maxR` (Gershenfeld stability).
Consequences the structural pass **must** account for (else energies are reported
off by the normalization factor):

| Quantity | Scaling vs physical (mm) | Action |
|----------|--------------------------|--------|
| strain ε = (l−l0)/l0 | **scale-invariant** (a ratio) | report as-is — the robust output |
| axial force N = k·Δl | with `k = EA/l0`, `EA` const ⇒ **scale-invariant** | report as-is (relative to EA) |
| hinge moment M = K·Δθ | K ∝ l0 ∝ scale; Δθ scale-free ⇒ **∝ scale** | divide by `scale` to compare across sizes |
| energy U = ½k·Δl² | **∝ scale** | divide by `scale` for a size-consistent figure |

**Honest framing:** `EA` (=20) and the hinge gains are **solver constants, not a
calibrated modulus**, so absolute force/energy are **relative**. The **strain
field is the physically meaningful, dimensionless output** (directly comparable to
a material's failure strain, e.g. the auxetic bonding limit in DETC §4.2).
Force/energy become physical only if the user supplies a real `EA`/modulus and `T`
→ area; expose those as optional inputs and apply the unscaling above. Document
this prominently in the readout panel (label "relative" until calibrated).

---

## 5. Implementation specifics

### 5.1 `foldnet.ts` (edit)
Add to `FoldNetEdge`: `cutLength?: number`, `fullHingeLength?: number`. Populate
during edge classification: molecule dart-mouth edges already know their
`computeMinorCutLength`; apex-rim edges use the `r_apex` arc; interior creases get
`fullHingeLength = rest` (pre-scale, so keep a `restMm` before the normalization
multiply at the end). Store `restMm` per edge alongside the scaled `rest`.

### 5.2 `model.ts` (edit)
- Add `creases.KPassive: Float32Array`, `creases.restAngle: Float32Array` (flat
  dihedral; 0 for fold-angle convention).
- Compute `KPassive` from `cutRatio(edge)` (now driven by `edge.cutLength`).
- Keep `creases.k`/`targetTheta` as the **actuator** spring (guided/actuated drive).
- `BarHingeModel` gains scratch outputs filled by `structural.ts`:
  `strainBeam: Float32Array`, `stressBeam: Float32Array`, `energyCrease: Float32Array`.

### 5.3 `forces.ts` (edit)
- Add optional `reaction?: Float32Array` param to `accumulateForces`; when present,
  copy the accumulated `F[3i..]` into `reaction[3i..]` for `fixed[i]` nodes
  **before** zeroing them.
- No change to the physics; the structural reads happen in `structural.ts` from
  positions, not here (keeps the hot loop lean).

### 5.4 `gpu/shaders.ts` + `gpu/pack.ts` (edit, optional/parallel)
- The node position texture's **`.w` channel is already reserved for strain**
  (`pack.ts` line 19). In the force-gather fragment shader, accumulate the node's
  max incident-beam |strain| and write it to `position.w`. `gpu-solver.readInto`
  then carries it back; `sim-canvas` can color from it without a CPU pass.
- This is an **optimization, not a correctness requirement**: the CPU
  `structural.ts` post-pass already produces every number for both backends.
  Ship CPU-path coloring first; add the shader write only if profiling shows the
  per-frame CPU structural pass is a bottleneck (it is O(beams+creases), cheap).

### 5.5 `sim-canvas.ts` (edit)
- Add a per-vertex `THREE.BufferAttribute("color", 3)` and a vertex-colored
  material variant. Each frame, map the chosen `StructuralFrame` field
  (strain/energy/stress) → per-vertex color via a colormap (e.g. viridis or a
  monochrome ramp); write into the color buffer; `needsUpdate = true`.
- Field selector + legend (min/mid/max in real or "relative" units).
- Per-face scalars → per-vertex by averaging incident faces; per-crease scalars →
  color the existing M/V line segments.

### 5.6 `sim-modal.ts` / `controller` (edit)
- Mode toggle (Guided / Actuated); field selector; readout panel; actuation verdict.
- Controller exposes `getForwardMetrics(): { maxStrain, totalEnergy, F_act,
  verdict, hotCreases: number[] }` and raises planner-side warnings/suggestions.

---

## 6. Phased implementation (with acceptance criteria)

| Phase | Deliverable | Files | Acceptance criteria |
|-------|-------------|-------|---------------------|
| **F1** | **Wire K from cut length** (G1) + `KPassive`, `restAngle`, `cutLength`/`restMm` on edges. | `foldnet.ts`, `model.ts` | `structural.test.ts`: doubling modeled cut length strictly lowers `KPassive`; with longer cut, F4's `F_act` and F2's `E` are strictly lower (monotone). `cutRatio∈[0,CUT_MAX]`. Existing sim tests still pass. |
| **F2** | **Structural readout** (G2): `structural.ts` — per-beam strain/stress/energy, per-crease moment/energy, global `E`, `maxStrain`. | `structural.ts`, `model.ts` | single-hinge: `U = ½·KPassive·Δθ²` and `M = KPassive·Δθ` to 1e-6. Flat net (foldPercent 0): all strains ≈ 0, `E ≈ 0`. `E` monotone non-decreasing under quasi-static ease. |
| **F3** | **Eq. (5) kinematics** (`kinematics.ts`) + `computeMoleculeDeltaEpsilon`; folded apex-defect residual (closes **S8**). | `kinematics.ts`, `model/geometry.ts` | `gammaEq5 ≈ π − θ_solver` < 1e-3 across foldPercent {.25,.5,1} × N {3,4,6}; measured δ,ε ≈ analytic < 1e-6; folded apex-defect residual < 1e-2. |
| **F4** | **Actuated fold mode** (G3): crease-driven fold + minimal anchor + reaction capture; `F_act`; `MechanicsFrame` history. | `build.ts`, `solver.ts`, `forces.ts` | actuated fold reaches apex height H within 5% for N=4,6; `F_act` finite, > 0, and ↑ with `basePassive`; guided mode unchanged (regression). |
| **F5** | **Field visualization** (paper Fig 8): strain/energy/stress colormaps + legend; scrubber drives history (closes **S7**). | `sim-canvas.ts`, `sim-modal.ts` | manual QA: hottest creases at apex/tuck zones; color range tracks scrubber; B/W fallback overlay present. |
| **F6** | **Actuation classifier** + readout verdict. | `actuation.ts`, `sim-modal.ts` | threshold table unit test; verdict changes when cut length (→K) crosses a band. |
| **F7** | **Feedback to planner** (G4): `getForwardMetrics()`; inputs-panel warnings + suggestions tied to C5/C6 and cut length. | `controller`, `view/inputs-panel.ts` | controller test: a high-strain state emits a concrete suggestion naming the hot creases and the cut-length lever. |
| **F8** *(opt)* | **GPU strain channel** (`position.w`) for per-pixel coloring. | `gpu/shaders.ts`, `gpu/pack.ts` | GPU strain readback ≈ CPU `structural.ts` strain < 1e-3; gated behind profiling. |

F1–F2 are mostly *surfacing data already computed* (low risk, high fidelity).
F3 adds the paper's kinematic equation. F4 is the one genuinely new solver mode.
F5–F7 are UI/loop. F8 is optional optimization.

---

## 7. Test strategy

Extend `tests/sim.test.ts`; add `tests/structural.test.ts`,
`tests/kinematics.test.ts`. Analytic / hand-checkable cases with expected values:

- **Single hinge energy/moment (F2):** drive crease to Δθ = 0.5 rad with
  `KPassive = 2.0` ⇒ expect `M = 1.0`, `U = 0.25` exactly (extends the existing
  single-hinge dihedral test in `build.ts::singleHingeModel`).
- **K monotonicity / cut law (F1):** for fixed inputs, `cutLength ↑` ⇒
  `KPassive ↓` ⇒ `F_act ↓` and `E ↓` — assert strict monotonic over 3 cut levels.
- **Eq. (5) fidelity (F3):** `|gammaEq5 − (π − θ_atan2)| < 1e-3` over the grid
  above; `δ,ε` measured vs analytic < 1e-6.
- **Flat baseline (F2):** at `foldPercent = 0`, `maxStrain < 1e-6`, `E < 1e-6`.
- **Folded closure (F3):** apex-defect residual of the folded net < 1e-2 (forward
  confirmation of C1/C2).
- **Energy ramp (F2):** `E(foldPercent)` monotone non-decreasing under the
  quasi-static ease (no energy injected by the explicit integrator).
- **Mode parity (F4):** guided vs actuated reach the same final shape (apex height,
  base radius within 5%) but only actuated reports finite `F_act`.
- **Units (F4.6):** strain identical for L=100 vs L=1 (scale-invariance); energy
  rescaled by `scale` matches between the two.

---

## 8. UI / UX (sim modal)

- **Mode toggle:** Guided (fast) / Actuated (paper-faithful).
- **Field selector:** None | Strain (faces) | Energy (creases) | Stress (bars).
- **Mechanics readout:** total energy, peak hinge moment, max strain, required
  actuation force, actuation verdict — updated as the scrubber moves. Labeled
  **"relative"** until the user supplies a calibrated modulus (§4.6).
- **Scrubber:** existing `foldPercent` slider also scrubs the recorded
  `MechanicsFrame` history.
- **Legend:** colormap scale; monochrome-friendly "hot crease" fallback overlay.

---

## 9. Validation against the paper

| Paper artifact | AKDE check |
|----------------|-----------|
| **Eq. (5)** dihedral from nodal coords (Fig. 7) | `kinematics.gammaEq5` matches the solver's measured θ. |
| **Eq. (6)** `Kd = Fx`, K from cut length | F2/F4: fold force/energy scale with `KPassive`; `KPassive` driven by cut length. |
| **Fig. 8** ANSYS stress field on a folding molecule | F5 strain/stress colormap on the same molecule. |
| **Fig. 6** reciprocal feedback loop | G4: forward metrics return to the planner with cut/curvature suggestions. |
| §3.2 "force/energy → actuation method" | `actuation.classifyActuation`. |

---

## 10. Risk register

| Risk | Likelihood | Mitigation |
|------|-----------|-----------|
| Actuated mode buckles/crumples (no driven boundary to guide it) | high | quasi-static ease (already proven in guided); start from a small symmetric out-of-plane seed; fall back to guided for shape, actuated only for `F_act` readout if needed. |
| Reaction force noisy (explicit dynamics not at exact equilibrium) | med | sample `F_act` only after N relaxation steps at held `foldPercent`; report a moving average; assert residual KE below a threshold before trusting it. |
| Energy/force misreported due to normalization | med | §4.6 unscaling table + unit test comparing L=100 vs L=1. |
| GPU/CPU divergence if shader strain added | low | F8 gated behind a CPU-vs-GPU parity test < 1e-3; CPU path is the source of truth. |
| δ,ε degenerate (θ→0 flat pyramid) makes Eq. (5) denominator → 0 | low | clamp `sinδ·sinε`; fall back to the normal-based θ when denominator < ε. |
| Scope creep into real continuum FE | med | §11 boundary; bar-and-hinge is the explicit deliverable. |

---

## 11. Open decisions / scope boundaries

1. **Reduced-order, not continuum FE.** We replace ANSYS with the bar-and-hinge
   (Schenk–Guest) truss — the paper's *own* cited structural framework — so strain
   and energy are element-level, not a meshed continuum stress tensor. A true FE
   export (e.g. `.inp`) is out of scope.
2. **Eq. (6) "x" notation.** The paper writes `Kd = Fx`; we adopt the standard
   linear-structural reading `F = K·d` per hinge and globally, treating `x` as
   notational/unity. Flagged in code comments.
3. **Passive vs. actuator stiffness** are split (§4.2); `basePassive` and the
   actuator `kFold` are distinct documented constants.
4. **Anchor choice (actuated mode)** affects the reaction reading; default one base
   edge + rotation lock, documented and testable.
5. **Stress units** are relative until a modulus is supplied (§4.6); expose `EA`/
   `T`-area as optional calibration inputs.
6. **Material library / reinforcement** (`K` boost) defers to FKLD
   `fkld:faces_structuralRole`; wire when that lands.

---

## 12. Worked example (default inputs, sanity targets)

N=6, L=L₀=100 mm, H=R=100 mm (ψ=45°), T=1 mm ⇒ from `geometry.ts`: s≈141.4,
η≈0.723, θ≈0.324, w≈45.7, r_apex≈3.16 (clamped), γ from `computeDihedralGamma`.
Forward-process expectations to assert once implemented:

- 6 molecule valley creases + 12 polygon/molecule mountain slants; flat-state
  strain ≈ 0.
- As `foldPercent: 0→1`, apex tips rise to z ≈ H·scale, mean |γ| increases from ≈0,
  `E` rises monotonically.
- Increasing T (thicker sheet → larger r_apex → more material removed at apex,
  longer relief) lowers `KPassive` at the apex ring ⇒ lower `F_act` — a checkable
  instance of the paper's "longer cut → weaker hinge."

---

## 13. References

- **[LS]** Liu, Chuang, Sang & Sabin (2019), *Programmable Kirigami*,
  DETC2019-97557 — §3.2, Eqs. (5)–(6), Figs. 6–8. (Primary authority.)
- **[SG]** Schenk & Guest (2011), *Origami Folding: A Structural Engineering
  Approach* — pin-joint truss framework.
- **[GDG]** Ghassaei, Demaine & Gershenfeld, *Fast, Interactive Origami Simulation
  using GPU Computation* — the bar-and-hinge solver already in `kirigami/sim/`.
- Tachi (2009) rigid origami; McGough et al. (2014) FEM active origami — kinematic
  alternatives listed in the paper.
- AKDE: `theory/plan.md` (inverse process), `theory/sim-ecs.md` (current sim),
  `kirigami/sim/{foldnet,model,forces,solver,build}.ts`, `kirigami/sim/gpu/*`,
  `kirigami/view/sim-canvas.ts`.

---

## Summary for implementers

- **The shift:** from a **kinematically-guided** fold that *imposes* the goal and
  treats strain as a byproduct, to a **structural, actuation-centric** forward
  process that **assigns K from the cut pattern** (G1), **drives the creases and
  measures the force/stress/strain/energy** it costs to fold (G2/G3), and **feeds
  that back** into design (G4). That is DETC §3.2.
- **Biggest leverage, least risk:** F1–F2 — wire `K` to real cut length (today it
  defaults to 0) and surface the strain/energy the force loop already computes.
- **The one new solver mode:** F4 actuated fold + reaction capture, for `F_act`.
- **Backend-agnostic mechanics:** `kinematics.ts`/`structural.ts` run as a CPU
  post-pass over `model.position`, so no shader rewrite is needed for the numbers;
  the reserved `position.w` strain channel (F8) is an optional speedup.
- **Physically meaningful output:** the **dimensionless strain field**; force/energy
  are **relative** until a modulus is supplied (§4.6).
- **Keep intact:** geometry, C1–C6, exports, guided mode (the fast kinematic
  reference), mm/rad units.

---

# Appendix A — New module reference skeletons

Near-complete source for the three new files. Imports follow the repo's
dependency-free sim core (`vec3.ts` helpers, no `three`). These are reference
skeletons: types are exact; numeric bodies are intended to be lifted directly.

## A.1 `kirigami/sim/kinematics.ts`

```ts
import type { BarHingeModel } from "./model.js";
import { cross, dot, length, sub, type Vec3 } from "./vec3.js";

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
const nodeOf = (p: Float32Array, i: number): Vec3 => ({ x: p[3 * i], y: p[3 * i + 1], z: p[3 * i + 2] });

/** Per-crease constants of the FLAT pattern: angle of each molecule edge to the crease line. */
export interface DeltaEpsilon { delta: Float32Array; epsilon: Float32Array; } // length = creases.count

export interface KinematicFrame {
  foldPercent: number;
  gammaPerCrease: Float32Array;   // Eq (5)
  thetaPerCrease: Float32Array;   // solver θ = π − γ (cross-check)
  meanGamma: number;
  apexDefectResidual: number;     // folded-geometry C1 re-check (closes S8)
  nodePositions: Float32Array;    // 3N snapshot
}

/**
 * DETC Eq. (5): dihedral γ from the three edge vectors a,b,c at the shared vertex and the flat
 * molecule angles δ, ε. a is along the crease line; b,c go into face1,face2.
 *   sin γ = (1/(sinδ sinε)) · (1/(|a|³|b||c|)) · (a × (c × a)) · (a × b)
 */
export function gammaEq5(a: Vec3, b: Vec3, c: Vec3, delta: number, eps: number): number {
  const den = Math.sin(delta) * Math.sin(eps) * Math.pow(length(a), 3) * length(b) * length(c);
  if (Math.abs(den) < 1e-12) return NaN; // caller falls back to the normal-based θ
  const num = dot(cross(a, cross(c, a)), cross(a, b));
  return Math.asin(clamp(num / den, -1, 1));
}

/** Measure flat δ, ε once from the rest positions (constants of the pattern). */
export function computeDeltaEpsilon(m: BarHingeModel): DeltaEpsilon {
  const n = m.creases.count;
  const delta = new Float32Array(n), epsilon = new Float32Array(n);
  const P = m.rest;
  for (let i = 0; i < n; i++) {
    const p1 = nodeOf(P, m.creases.n1[i]); const p2 = nodeOf(P, m.creases.n2[i]);
    const p3 = nodeOf(P, m.creases.n3[i]); const p4 = nodeOf(P, m.creases.n4[i]);
    const a = sub(p4, p3), b = sub(p1, p3), c = sub(p2, p3);
    delta[i]   = Math.acos(clamp(dot(a, b) / (length(a) * length(b) || 1), -1, 1));
    epsilon[i] = Math.acos(clamp(dot(a, c) / (length(a) * length(c) || 1), -1, 1));
  }
  return { delta, epsilon };
}

/** Build the kinematic frame from current positions + the solver's unwrapped θ. */
export function computeKinematicFrame(
  m: BarHingeModel, theta: Float32Array, de: DeltaEpsilon, foldPercent: number,
): KinematicFrame {
  const n = m.creases.count;
  const gammaPerCrease = new Float32Array(n);
  const thetaPerCrease = theta.slice(0, n);
  const P = m.position;
  let acc = 0;
  for (let i = 0; i < n; i++) {
    const p1 = nodeOf(P, m.creases.n1[i]); const p2 = nodeOf(P, m.creases.n2[i]);
    const p3 = nodeOf(P, m.creases.n3[i]); const p4 = nodeOf(P, m.creases.n4[i]);
    let g = gammaEq5(sub(p4, p3), sub(p1, p3), sub(p2, p3), de.delta[i], de.epsilon[i]);
    if (Number.isNaN(g)) g = Math.PI - theta[i]; // degenerate δ,ε fallback
    gammaPerCrease[i] = g;
    acc += g;
  }
  return {
    foldPercent,
    gammaPerCrease,
    thetaPerCrease,
    meanGamma: n ? acc / n : 0,
    apexDefectResidual: apexDefectResidual(m),
    nodePositions: P.slice(),
  };
}

/**
 * Folded-geometry C1 re-check. Each lateral face subtends an apex angle at its (converged) tip;
 * Σ over the N wedges should equal 2π − δ_apex within tolerance once folded. Returns |residual|.
 * (Uses meta.N tips; see foldnet.tips. Implementation gathers the two slant edges at each tip.)
 */
export function apexDefectResidual(m: BarHingeModel): number {
  // pseudocode: sum apex face-angles at the N tip nodes from current positions, compare to 2π − Nη.
  // Kept as a small helper so the test in §7 can assert < 1e-2 at foldPercent = 1.
  return 0; // TODO F3
}
```

## A.2 `kirigami/sim/structural.ts`

```ts
import type { BarHingeModel } from "./model.js";

export interface StructuralFrame {
  foldPercent: number;
  totalEnergy: number;          // Σ U_beam + Σ U_crease (relative units; §4.6)
  actuationForce: number;       // NaN in guided mode; finite in actuated mode
  peakHingeMoment: number;
  maxStrain: number;
  strainPerFace: Float32Array;  // mean |ε_b| of the face's 3 beams
  energyPerCrease: Float32Array;
  stressPerBeam: Float32Array;  // axial force N_b = EA·ε_b
}

const dist = (p: Float32Array, a: number, b: number) =>
  Math.hypot(p[3 * a] - p[3 * b], p[3 * a + 1] - p[3 * b + 1], p[3 * a + 2] - p[3 * b + 2]);

/**
 * Structural state from the current positions (DETC §3.2 / Eq 6). Pure function of `m.position`,
 * so it runs as a post-pass after either solver backend. `theta` is the solver's unwrapped
 * per-crease fold angle; KPassive/restAngle come from model.ts (G1).
 *
 * Energies/forces are RELATIVE (EA is a solver constant). Divide energy and moment by
 * `m.meta.scale` to compare across input sizes (§4.6). Strain is scale-invariant.
 */
export function computeStructuralFrame(
  m: BarHingeModel, theta: Float32Array, foldPercent: number, reaction?: Float32Array,
): StructuralFrame {
  const strainBeam = new Float32Array(m.beams.count);
  const stressBeam = new Float32Array(m.beams.count);
  let energy = 0, maxStrain = 0;

  for (let i = 0; i < m.beams.count; i++) {
    const l0 = m.beams.rest[i];
    const l = dist(m.position, m.beams.n0[i], m.beams.n1[i]);
    const eps = (l - l0) / l0;            // dimensionless, scale-invariant
    strainBeam[i] = eps;
    stressBeam[i] = m.beams.k[i] * (l - l0); // N_b = EA·ε_b
    energy += 0.5 * m.beams.k[i] * (l - l0) * (l - l0);
    if (Math.abs(eps) > maxStrain) maxStrain = Math.abs(eps);
  }

  const energyPerCrease = new Float32Array(m.creases.count);
  let peakMoment = 0;
  for (let i = 0; i < m.creases.count; i++) {
    const dTheta = theta[i] - m.creases.restAngle[i];   // Δθ from flat
    const K = m.creases.KPassive[i];                    // passive hinge stiffness (G1)
    const M = K * dTheta;
    energyPerCrease[i] = 0.5 * K * dTheta * dTheta;
    energy += energyPerCrease[i];
    if (Math.abs(M) > peakMoment) peakMoment = Math.abs(M);
  }

  // per-face strain = mean |ε| of its 3 boundary beams (lookup built once; omitted here)
  const strainPerFace = facewiseMeanStrain(m, strainBeam);

  // actuation force = ‖Σ reaction over anchor nodes‖ (actuated mode only)
  let actuationForce = NaN;
  if (reaction) {
    let fx = 0, fy = 0, fz = 0;
    for (let i = 0; i < m.numNodes; i++) {
      if (!m.fixed[i] || m.driven[i]) continue;        // anchors are fixed-but-not-driven
      fx += reaction[3 * i]; fy += reaction[3 * i + 1]; fz += reaction[3 * i + 2];
    }
    actuationForce = Math.hypot(fx, fy, fz);
  }

  return { foldPercent, totalEnergy: energy, actuationForce, peakHingeMoment: peakMoment,
           maxStrain, strainPerFace, energyPerCrease, stressPerBeam: stressBeam };
}

function facewiseMeanStrain(m: BarHingeModel, strainBeam: Float32Array): Float32Array { /* … */ return new Float32Array(m.faces.count); }
```

## A.3 `kirigami/sim/actuation.ts`

```ts
import type { StructuralFrame } from "./structural.js";

export type ActuatorClass = "manual" | "servo-stepper" | "SMA-spring" | "DNA-hydrogel";
export interface ActuationVerdict { feasible: ActuatorClass[]; recommended: ActuatorClass; note: string; }

// Tunable modeling bands (relative units until calibrated; documented like C5/C6).
const BANDS: Record<ActuatorClass, { maxMoment: number; maxEnergy: number }> = {
  "DNA-hydrogel": { maxMoment: 0.5, maxEnergy: 1 },
  "SMA-spring":   { maxMoment: 5,   maxEnergy: 20 },
  "servo-stepper":{ maxMoment: 50,  maxEnergy: 500 },
  "manual":       { maxMoment: Infinity, maxEnergy: Infinity },
};

export function classifyActuation(s: StructuralFrame): ActuationVerdict {
  const feasible = (Object.keys(BANDS) as ActuatorClass[])
    .filter((k) => s.peakHingeMoment <= BANDS[k].maxMoment && s.totalEnergy <= BANDS[k].maxEnergy);
  const recommended = feasible[0] ?? "manual";
  return { feasible, recommended,
    note: `peak moment ${s.peakHingeMoment.toFixed(2)} (rel), energy ${s.totalEnergy.toFixed(2)} (rel) → ${recommended}` };
}
```

---

# Appendix B — Edit diffs to existing files

Targeted hunks (before → after). Line numbers are indicative.

## B.1 `kirigami/sim/foldnet.ts` — expose cut/hinge lengths (G1)

```diff
 export interface FoldNetEdge {
   a: number; b: number;
   assignment: EdgeAssignment;
   rest: number;          // scaled (sim units)
   faces: number[];
+  /** Un-normalized rest length (mm) — the full un-cut ligament span. */
+  restMm?: number;
+  /** Length of cut removed from this hinge's ligament (mm): minor dart or apex-rim arc. */
+  cutLength?: number;
 }
```
In `buildFoldNet`, when classifying edges, set `restMm` from the pre-scale `dist`
(capture before the final `for (const e of edges) e.rest *= scale;`), and set
`cutLength` for `"C"`/valley edges from the already-imported
`computeMinorCutLength(...)` (molecule darts) or the `r_apex` arc (apex rim).

## B.2 `kirigami/sim/model.ts` — passive stiffness + rest angle (G1/G2)

```diff
 export interface SolverParams {
   EA: number; kFold: number; kFacet: number; kFace: number; zeta: number;
   foldMountain: number; foldValley: number;
+  /** Passive (un-cut) hinge modulus for the structural pass — distinct from the actuator gains. */
+  basePassive: number;   // default e.g. 0.7
 }
@@ creases: {
   count: number; n1; n2; n3; n4; face1; face2;
   k: Float32Array;            // actuator spring stiffness (drives the fold)
   targetTheta: Float32Array;  // actuator target angle
   assignment: EdgeAssignment[];
+  KPassive: Float32Array;     // passive elastic stiffness, set by cut length (Eq 6 / G1)
+  restAngle: Float32Array;    // flat-net dihedral (0 in fold-angle convention)
 }
@@ for (let i = 0; i < interior.length; i++) {
   const c = Math.max(0, Math.min(1, cutRatio(e)));
   const base = e.assignment === "F" ? params.kFacet : params.kFold;
   creases.k[i] = (1 - c) * base * e.rest;
+  // Passive hinge stiffness from REAL cut length (G1): default cutRatio derives from edge.cutLength.
+  const cr = e.cutLength && e.restMm ? Math.min(0.95, e.cutLength / e.restMm) : c;
+  creases.KPassive[i] = (1 - cr) * params.basePassive * e.rest;
+  creases.restAngle[i] = 0; // flat
 }
```

## B.3 `kirigami/sim/forces.ts` — capture reaction (G3)

```diff
-export function accumulateForces(m: BarHingeModel, lastTheta: Float32Array, foldPercent: number): void {
+export function accumulateForces(
+  m: BarHingeModel, lastTheta: Float32Array, foldPercent: number, reaction?: Float32Array,
+): void {
   …
   // zero out forces on fixed nodes so they never move
   for (let i = 0; i < m.numNodes; i++) {
     if (m.fixed[i]) {
+      if (reaction) { reaction[3*i] = F[3*i]; reaction[3*i+1] = F[3*i+1]; reaction[3*i+2] = F[3*i+2]; }
       F[3 * i] = 0; F[3 * i + 1] = 0; F[3 * i + 2] = 0;
     }
   }
 }
```

## B.4 `kirigami/sim/build.ts` — fold mode + actuated anchor (G3)

```diff
-export function buildFoldScene(state: KirigamiState, params = DEFAULT_PARAMS): FoldScene {
-  const net = buildFoldNet(state);
-  const model = buildModel(net, params);
-  setupGuidedFold(model, net);
-  const solver = new FoldSolver(model);
-  return { net, model, solver };
+export type FoldMode = "guided" | "actuated";
+export function buildFoldScene(
+  state: KirigamiState, opts: { mode?: FoldMode; params?: SolverParams } = {},
+): FoldScene {
+  const params = opts.params ?? DEFAULT_PARAMS;
+  const net = buildFoldNet(state);
+  // G1: drive the kirigami stiffness coupling from the real per-edge cut length.
+  const model = buildModel(net, params, (e) =>
+    e.cutLength && e.restMm ? Math.min(0.95, e.cutLength / e.restMm) : 0);
+  if ((opts.mode ?? "guided") === "guided") setupGuidedFold(model, net);
+  else setupActuatedFold(model, net);
+  const solver = new FoldSolver(model);
+  return { net, model, solver };
}

+/**
+ * Actuated mode (DETC-faithful): pin ONE base edge (+ a rotation lock) as the anchor; do NOT drive
+ * any node. The crease actuator springs fold the structure; the anchor reaction = required force.
+ */
+export function setupActuatedFold(model: BarHingeModel, net: FoldNet): void {
+  const [a, b] = net.basePairs[0];        // one base edge
+  model.fixed[a] = 1; model.fixed[b] = 1; // anchors: fixed but NOT driven
+  const c = net.base.find((i) => i !== a && i !== b); // a third base node locks rotation
+  if (c !== undefined) model.fixed[c] = 1;
+  // leave model.driven all-zero ⇒ DETC forward fold is force-driven, not kinematically imposed
+}
```

## B.5 `kirigami/sim/solver.ts` — actuated step + mechanics history (G2/G3)

```diff
 export class FoldSolver {
   readonly dt: number; readonly theta: Float32Array; foldPercent = 0;
+  readonly reaction: Float32Array;            // 3N, anchor reactions (actuated mode)
+  history: MechanicsFrame[] = [];             // sampled per eased foldPercent
   constructor(readonly model: BarHingeModel) {
     this.dt = computeDt(model);
     this.theta = new Float32Array(model.creases.count);
+    this.reaction = new Float32Array(3 * model.numNodes);
   }
   step(): void {
     this.driveBoundary();                     // no-op when no node is driven (actuated mode)
     computeFaceNormals(this.model);
     computeThetas(this.model, this.theta);
-    accumulateForces(this.model, this.theta, this.foldPercent);
+    accumulateForces(this.model, this.theta, this.foldPercent, this.reaction);
     integrate(this.model, this.dt);
   }
+  /** Sample a MechanicsFrame from the current state (call after relaxing at a held foldPercent). */
+  sample(de: DeltaEpsilon): MechanicsFrame {
+    const kinematic = computeKinematicFrame(this.model, this.theta, de, this.foldPercent);
+    const anchored = this.model.driven.some((d) => d) ? undefined : this.reaction;
+    const structural = computeStructuralFrame(this.model, this.theta, this.foldPercent, anchored);
+    const frame = { kinematic, structural };
+    this.history.push(frame);
+    return frame;
+  }
 }
```

## B.6 `kirigami/sim/index.ts` — barrel exports

```diff
 export { buildFoldScene, setupGuidedFold, singleHingeModel } from "./build.js";
+export { setupActuatedFold } from "./build.js";
 export type { FoldScene } from "./build.js";
+export { computeStructuralFrame } from "./structural.js";
+export type { StructuralFrame } from "./structural.js";
+export { gammaEq5, computeDeltaEpsilon, computeKinematicFrame } from "./kinematics.js";
+export type { KinematicFrame, DeltaEpsilon } from "./kinematics.js";
+export { classifyActuation } from "./actuation.js";
+export type { ActuationVerdict } from "./actuation.js";
```

---

# Appendix C — GPU strain channel (F8, optional)

`pack.ts` already reserves `position.w` "strain out". Write it in the position
shader so coloring needs no CPU pass:

```diff
   // POSITION_SHADER, after computing the new position p:
-    gl_FragColor = vec4(p, 0.0);
+    // accumulate this node's max incident-beam |strain| into .w for readback/coloring
+    float maxStrain = 0.0;
+    vec4 meta = fetch(uNodeMeta, self, resolution);
+    for (int j = 0; j < MAXDEG; j++){
+      if (float(j) >= meta.y) break;
+      vec4 bm = fetch(uBeamMeta, meta.x + float(j), uBeamDim);
+      float l = length(nodePos(bm.y) - p);
+      maxStrain = max(maxStrain, abs(l / bm.z - 1.0));
+    }
+    gl_FragColor = vec4(p, maxStrain);
```

`GpuFoldSolver.readInto` then carries `.w` back; `sim-canvas` reads it for the
strain colormap. Gate behind a CPU-vs-GPU parity test (< 1e-3). The CPU
`structural.ts` remains the source of truth for the numeric readouts.

---

# Appendix D — Test file skeletons

Follow the existing vitest style (`tests/sim.test.ts`): `@kirigami/...` aliases,
`computeState` for fixtures.

## D.1 `tests/structural.test.ts`

```ts
import { describe, expect, it } from "vitest";
import { computeState } from "@kirigami/model/index.js";
import { buildFoldScene, singleHingeModel, FoldSolver, computeStructuralFrame } from "@kirigami/sim/index.js";

const STATE = computeState({ edgeCount: 6, edgeLength: 100, totalCurvature: 100, materialThickness: 1 });

describe("structural — single hinge energy/moment (F2)", () => {
  it("U = ½·K·Δθ² and M = K·Δθ exactly", () => {
    const m = singleHingeModel(0.5);              // target Δθ = 0.5 rad
    m.creases.KPassive = new Float32Array([2.0]); // K = 2.0
    m.creases.restAngle = new Float32Array([0]);
    const s = new FoldSolver(m); s.solve(4000, 1);
    const fr = computeStructuralFrame(m, s.theta, 1);
    expect(fr.energyPerCrease[0]).toBeCloseTo(0.25, 2);  // ½·2·0.5²
    expect(fr.peakHingeMoment).toBeCloseTo(1.0, 2);      // 2·0.5
  });
});

describe("structural — flat baseline + cut monotonicity (F1/F2)", () => {
  it("flat net has ~zero strain and energy", () => {
    const { model, solver } = buildFoldScene(STATE, { mode: "guided" });
    const fr = computeStructuralFrame(model, solver.theta, 0);
    expect(fr.maxStrain).toBeLessThan(1e-6);
    expect(fr.totalEnergy).toBeLessThan(1e-6);
  });
  it("longer cut ⇒ lower K ⇒ lower fold energy", () => {
    // build three models with increasing modeled cutRatio; assert KPassive and E strictly decrease
  });
});
```

## D.2 `tests/kinematics.test.ts`

```ts
import { describe, expect, it } from "vitest";
import { computeState } from "@kirigami/model/index.js";
import { buildFoldScene, FoldSolver, computeDeltaEpsilon, computeKinematicFrame } from "@kirigami/sim/index.js";

for (const N of [3, 4, 6]) {
  describe(`kinematics — Eq (5) vs solver θ (N=${N})`, () => {
    it("gammaEq5 ≈ π − θ across the fold", () => {
      const state = computeState({ edgeCount: N, edgeLength: 100, totalCurvature: 100, materialThickness: 1 });
      const { model, solver } = buildFoldScene(state, { mode: "guided" });
      const de = computeDeltaEpsilon(model);
      for (const fp of [0.25, 0.5, 1.0]) {
        solver.solve(6000, fp);
        const k = computeKinematicFrame(model, solver.theta, de, fp);
        for (let i = 0; i < k.gammaPerCrease.length; i++) {
          if (Number.isNaN(k.gammaPerCrease[i])) continue;
          expect(Math.abs(k.gammaPerCrease[i] - (Math.PI - k.thetaPerCrease[i]))).toBeLessThan(1e-3);
        }
      }
    });
  });
}
```

---

# Appendix E — View / controller wiring

## E.1 `sim-modal.ts` footer additions

```diff
         <footer class="sim-modal-footer">
           <span class="sim-status"></span>
+          <label class="sim-mode">Mode
+            <select class="sim-mode-select">
+              <option value="guided">Guided (fast)</option>
+              <option value="actuated">Actuated (mechanics)</option>
+            </select>
+          </label>
+          <label class="sim-field">Field
+            <select class="sim-field-select">
+              <option value="none">None</option>
+              <option value="strain">Strain</option>
+              <option value="energy">Energy</option>
+              <option value="stress">Stress</option>
+            </select>
+          </label>
           <label class="sim-fold-control">Fold <span class="sim-fold-value">100%</span>
             <input type="range" class="sim-fold-slider" min="0" max="100" step="1" value="100" /></label>
+          <div class="sim-readout">
+            <span class="ro-energy">E —</span><span class="ro-force">F —</span>
+            <span class="ro-strain">εmax —</span><span class="ro-actuator">—</span>
+          </div>
           <button type="button" class="sim-reset-btn">Reset fold</button>
         </footer>
```
`loadWorld()` passes the selected mode: `buildFoldScene(state, { mode })`. A new
`SimCanvas.onFrame(cb)` emits the latest `MechanicsFrame` each animation frame;
the modal writes `E/F/εmax/verdict` into `.sim-readout` and feeds the field
selector to `SimCanvas.setField(...)`.

## E.2 `kirigami-controller.ts` — forward metrics (G4)

```diff
+  private forwardMetrics: ForwardMetrics | null = null;
+  /** Called by the sim modal when a fold settles, to surface mechanics back in the planner. */
+  setForwardMetrics(m: ForwardMetrics | null): void {
+    this.forwardMetrics = m;
+    this.options.inputsPanel.render(this.buildInputsPanelModel(this.options.inputsPanel.getInputs()));
+  }
+  getForwardMetrics(): ForwardMetrics | null { return this.forwardMetrics; }
```
`buildInputsPanelModel` appends a warning row when `forwardMetrics.maxStrain`
exceeds a threshold, naming the hot creases and the cut-length lever (the G4
suggestion), tying the forward result back to C5/C6.

---

# Appendix F — δ, ε analytic derivation (uniform pyramid)

For the symmetric edge molecule the valley crease is the wedge bisector at the
apex-centered fan (`foldnet.ts`: `valleyKeys` run radially inward). At a crease
endpoint the crease line is radial; each adjacent molecule/polygon slant leg sits
at the half-wedge angle from it. With apex wedge angles η (polygon) and θ
(molecule) alternating around O and τ = 2π/N:

- For a **valley** crease (molecule centerline), the two faces are the molecule
  halves; δ = ε = θ/2 (each half-trapezoid leans θ/2 off the bisector).
- For a **mountain** crease (polygon↔molecule slant), the incident faces are a
  polygon (apex half-angle η/2) and a molecule half (θ/2); δ = η/2, ε = θ/2.

`computeDeltaEpsilon` measures these directly from the flat rest geometry (robust
for any net, incl. L₀ ≠ L); the analytic values above are the cross-check asserted
in `kinematics.test.ts` (< 1e-6 for the standard net). Degenerate θ → 0 (flat
pyramid) makes sin δ·sin ε → 0; `gammaEq5` returns NaN and the frame falls back to
π − θ (Appendix A.1).

---

# Appendix G — Actuated-mode relaxation & reaction sampling (algorithm)

1. `buildFoldScene(state, { mode: "actuated" })` → anchors one base edge + a third
   base node (rotation lock); **no** driven nodes.
2. Ramp `foldPercent` 0→1 with the existing quasi-static ease
   (`solver.solve(iters, target)`), so the actuator springs fold the truss.
3. **Hold** at the target `foldPercent` for `R` extra relaxation steps until the
   mean nodal kinetic energy `KE = Σ ½·m·|v|²` falls below `KE_tol` (equilibrium).
4. The captured `solver.reaction` on the anchor nodes is now stable; the **net
   anchor reaction magnitude = required actuation force** `F_act` (structural.ts).
5. `solver.sample(de)` records the `MechanicsFrame`. Repeat steps 2–5 at scrubber
   stops to build the force/energy-vs-fold history (paper's "extracted along with
   the kinematic simulation").

**Guard (Risk §10):** if the actuated relax buckles (KE never settles, or apex
height misses H by > tol), fall back to guided mode for the *shape* and report
`F_act` from a short actuated probe around the guided configuration.

---

# Appendix H — Four-Agent Work Breakdown

The implementation (phases F1–F8 + G1–G4) is split across **four agents**. The
split follows the dependency order and assigns **exactly one owner per file** so
the agents can work in parallel branches without merge conflicts. Map back to the
phases in §6.

## H.0 Dependency graph & critical path

```
                ┌──────────────────────────────────────────────┐
                │  PHASE 0 — interface freeze (Agent 1 lands     │
                │  the shared type stubs; §H.1). ~1 short PR.    │
                └───────────────┬──────────────────────────────┘
                                ▼
        ┌────────────── Agent 1 ───────────────┐   (foundation: G1 + F1/F2)
        │  foldnet/model/structural + cut→K     │
        └───────┬───────────────────┬───────────┘
                │                   │
     (StructuralFrame, KPassive,    │ (cutLength on edges,
      cutLength, restAngle)         │  StructuralFrame)
                ▼                   ▼
   ┌──── Agent 2 ────┐      ┌──────────── Agent 3 ────────────┐  (integration: F4)
   │ kinematics F3   │────▶ │ forces/build/solver + actuated   │
   │ (Eq 5, δ,ε)     │ Kin- │ mode + MechanicsFrame history    │
   └─────────────────┘ Frame└───────────────┬──────────────────┘
                                             │ (MechanicsFrame, FoldMode,
                                             │  solver.sample/history, barrel)
                                             ▼
                              ┌──────────── Agent 4 ────────────┐  (front end: F5/F6/F7/F8 + G4)
                              │ sim-canvas/sim-modal/controller  │
                              │ + actuation.ts + GPU strain      │
                              └──────────────────────────────────┘
```

**Critical path:** Phase 0 → Agent 1 → Agent 3 → Agent 4. **Agent 2** runs fully
parallel and merges into Agent 3 at `solver.sample()`. Agents 2/3/4 can start
against the frozen stubs (§H.1) immediately and replace stubs with real bodies as
upstream lands.

## H.1 Shared contracts (frozen in Phase 0, before any agent diverges)

Agent 1 lands these **type-only** additions first so everyone compiles against
them (bodies can be `TODO`-stubbed):

```ts
// model.ts
interface SolverParams { /* …existing… */ basePassive: number; }   // default 0.7
// creases struct gains:
KPassive: Float32Array; restAngle: Float32Array;
// foldnet.ts — FoldNetEdge gains:
restMm?: number; cutLength?: number;
// structural.ts (new) — published interface + signature:
export interface StructuralFrame { foldPercent; totalEnergy; actuationForce; peakHingeMoment;
  maxStrain; strainPerFace; energyPerCrease; stressPerBeam; }
export function computeStructuralFrame(m, theta, foldPercent, reaction?): StructuralFrame;
// kinematics.ts (Agent 2 publishes, but the names are reserved here):
export interface KinematicFrame { /* …A.1… */ }
export interface DeltaEpsilon { delta: Float32Array; epsilon: Float32Array; }
// solver.ts (Agent 3 publishes):
export interface MechanicsFrame { kinematic: KinematicFrame; structural: StructuralFrame; }
export type FoldMode = "guided" | "actuated";
```

Once this stub PR is merged, the four agents branch.

> **Note:** The per-agent job descriptions (Agents 1–4) have been moved to
> [`agents_work.md`](agents_work.md).

## H.6 File-ownership matrix (one writer each — no conflicts)

| File | Owner | Kind |
|------|-------|------|
| `sim/foldnet.ts` | **A1** | edit |
| `sim/model.ts` | **A1** | edit |
| `sim/structural.ts` | **A1** | new |
| `tests/structural.test.ts` | **A1** | new |
| `sim/kinematics.ts` | **A2** | new |
| `model/geometry.ts` | **A2** | edit (additive) |
| `tests/kinematics.test.ts` | **A2** | new |
| `sim/forces.ts` | **A3** | edit |
| `sim/build.ts` | **A3** | edit |
| `sim/solver.ts` | **A3** | edit |
| `sim/index.ts` (barrel) | **A3** | edit |
| `tests/sim.test.ts` | **A3** | edit |
| `sim/actuation.ts` | **A4** | new |
| `view/sim-canvas.ts` | **A4** | edit |
| `view/sim-modal.ts` | **A4** | edit |
| `controller/kirigami-controller.ts` | **A4** | edit |
| `view/inputs-panel.ts` | **A4** | edit (additive) |
| `sim/gpu/shaders.ts`, `gpu/pack.ts` | **A4** | edit (F8) |

The only file multiple agents *depend on* but one *writes* is the barrel
`sim/index.ts` (Agent 3). Agents 2 & 4 hand Agent 3 their export names (listed in
their deliverables) rather than editing it.

## H.7 Sequencing & merge protocol

1. **Phase 0 (Agent 1):** land the §H.1 type stubs (small PR). Everyone rebases.
2. **Parallel:** A1 fills bodies (F1/F2); A2 builds kinematics (F3); A3 builds the
   actuated solver against stubbed `computeStructuralFrame`/`computeKinematicFrame`.
3. **Merge A1 → A3, A2 → A3:** replace stubs with real calls in `solver.sample()`;
   run mode-parity tests.
4. **A4 last:** wire UI/feedback against the now-real `MechanicsFrame`; ship F8 only
   if profiling needs it.
5. **Per-agent gate:** each agent's own tests green **and** the full `npm run test`
   green before merge (guided-mode regression is the shared tripwire).
6. **Integration owner:** Agent 3 (owns the barrel + the solver seam where all
   three other workstreams meet).

**Suggested branches:** `fwd/a1-structural-core`, `fwd/a2-kinematics`,
`fwd/a3-actuated-solver`, `fwd/a4-viz-feedback`.

