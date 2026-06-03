# Model & Topology — cut→K coupling (G1)

**Modules:** `kirigami/sim/foldnet.ts`, `kirigami/sim/model.ts` · **Paper:**
DETC2019-97557 §3.2, Eq. (6) / G1 · **Index:** [README.md](README.md)

These two modules carry the forward process's **central structural claim**: the
hinge stiffness **K is set by the cut pattern**. The paper:

> "The increase of the total length of a cut line will weaken the hinge, resulting
> in the decrease of the K value. The K value will increase if the hinge is
> reinforced by additional stiff materials."

Before this work the coupling defaulted to a hardwired `cutRatio = () => 0`, so the
kirigami stiffness was never wired to real cut lengths (gap **G1**). Now it is —
in **two independent places** (the actuator spring and the passive `KPassive`),
both derived from the same per-edge cut length.

---

## `foldnet.ts` — expose cut & hinge lengths

`FoldNetEdge` gained two optional fields, populated during edge classification:

- **`restMm?: number`** — the un-normalized rest length (mm): the full un-cut
  ligament span, captured **before** the final scale normalization
  (`e.rest *= scale`).
- **`cutLength?: number`** — the length of cut removed from this hinge's ligament
  (mm): the molecule dart-mouth (`computeMinorCutLength`) or the apex-rim arc at
  `r_apex`.

These give every interior crease the two numbers needed for the cut ratio.

`foldnet.ts` also exposes **`net.apexHub: number[]`** — the free apex-region node
ids (orbit-major, three N-fold rings), an additive field used by the guided-mode
apex-symmetry fix. See [apex-symmetry.md](apex-symmetry.md).

---

## `model.ts` — passive stiffness + rest angle

The `creases` struct gained:

- **`KPassive: Float32Array`** — the passive elastic hinge stiffness (the paper's
  K), stress-free when flat, that the actuator works against.
- **`restAngle: Float32Array`** — the flat-net dihedral; 0 in the fold-angle
  convention.

And `SolverParams` gained **`basePassive`** — the un-cut hinge modulus (a
documented modeling constant, distinct from the actuator `kFold` gain).

Stiffness from cut length:

```
cutRatio(edge)  = clamp(cutLength / restMm, 0, 0.95)     // longer cut ⇒ higher ratio ⇒ weaker hinge
KPassive(edge)  = (1 − cutRatio(edge)) · basePassive · edge.rest
restAngle(edge) = 0   // flat
```

This makes predicted fold force and energy **respond monotonically to the cut
pattern**, exactly as DETC §3.2 states, and ties the forward result back to the
edge-molecule cut parameters (C5/C6).

---

## Two places, one cut length (passive vs. actuator)

The same per-edge cut length drives **two** stiffnesses, kept separate on purpose
(see [structural.md](structural.md) for why):

| Stiffness | Where | Role | Rest angle |
|-----------|-------|------|------------|
| actuator `creases.k` | `model.ts` from `cutRatioFromCutLength` (called in `build.ts`) | actively folds the truss toward `targetTheta` | the *target* angle |
| passive `creases.KPassive` | `model.ts` from `cutRatio(edge)` | elastic resistance the actuator works against (the "cost") | 0 (flat) |

Both decrease as the modeled cut length grows — the structural read-out's energy
and the actuation force fall with it, the checkable instance of the paper's
"longer cut → weaker hinge."

**Reinforcement** (the paper's "additional stiff materials" → higher K) is a future
per-face multiplier keyed by `fkld:faces_structuralRole = "reinforcement"`, wired
when FKLD lands.

---

## Validation

- Doubling the modeled cut length strictly lowers `KPassive`.
- With a longer cut, the actuated `F_act` and the global energy `E` are strictly
  lower (monotone).
- `cutRatio ∈ [0, 0.95]`; existing sim tests still pass.

Tests: `tests/structural.test.ts`.

See also: [structural.md](structural.md) (consumes `KPassive`/`restAngle`),
[solver-and-modes.md](solver-and-modes.md) (where `cutRatioFromCutLength` is wired
into `buildFoldScene`).
