# Structural — Eq. (6), the "ANSYS" pass

**Module:** `kirigami/sim/structural.ts` · **Paper:** DETC2019-97557 §3.2, Eq. (6),
Fig. 8 · **Index:** [README.md](README.md)

Reads the mechanical state of the fold — per-beam strain/stress/energy, per-crease
moment/energy, the global mechanical energy, and (in actuated mode) the required
actuation force — directly from the current node positions. The bar-and-hinge
truss is the reduced-order FE discretization (Schenk & Guest 2011 — the paper's
own cited structural framework), so bars give axial strain/stress and hinge
springs give the fold moment.

It is a **pure function of `m.position` + topology**, so it runs as a post-pass
after either solver backend. No shader change is needed for the numbers.

---

## Entry point

```ts
computeStructuralFrame(m, theta, foldPercent, reaction?) → StructuralFrame
```

- `m` — bar-and-hinge model with `position` already at the desired fold.
- `theta` — the solver's unwrapped per-crease fold angle (length = `creases.count`).
- `foldPercent` — history label only.
- `reaction` — optional per-node reaction forces (3N) captured by
  `accumulateForces` on fixed nodes; present only in **actuated** mode.

---

## Formulas

**Per-beam (membrane):**
```
ε_b = (l − l0) / l0                    // strain — dimensionless, scale-invariant
N_b = k_b · (l − l0) = EA · ε_b        // axial force (the bar "stress")
U_b = ½ · k_b · (l − l0)²              // axial energy
```

**Per-crease (bending) — passive stiffness `KPassive`, not the actuator spring:**
```
Δθ  = θ_i − restAngle_i                 // restAngle = 0 (flat) in fold-angle convention
M_i = KPassive_i · Δθ                   // hinge moment (Eq. 6 per hinge)
U_i = ½ · KPassive_i · Δθ²              // hinge energy
```

**Global:**
```
totalEnergy     = Σ U_b + Σ U_i
peakHingeMoment = max |M_i|
maxStrain       = max |ε_b|
strainPerFace[f]= mean |ε_b| of the face's 3 boundary beams   // Figure-8 colormap input
```

`strainPerFace` is built by the exported helper `facewiseMeanStrain(m,
strainBeam)`, which maps each face's three edges back to their beams.

---

## Actuation force (actuated mode only)

```
actuationForce = ‖ Σ reaction over anchor nodes ‖
```

summing only nodes that are `fixed && !driven` (true anchors). Driven boundary
nodes carry the kinematic drive, not a reaction, so they are excluded.
`actuationForce` is **`NaN`** when no `reaction` array is supplied (guided mode).
The reaction array itself is captured upstream in `forces.ts` — see
[solver-and-modes.md](solver-and-modes.md).

---

## Passive vs. actuator stiffness (the key distinction)

The plan calls this out and the code enforces it:

- `creases.k` / `creases.targetTheta` — the **actuator** spring. Its rest angle is
  the *target*, so it actively folds (models a self-folding hinge).
- `creases.KPassive` (rest angle = flat = 0) — the paper's **K**: the **passive**
  elastic resistance the actuator works *against*. The "force/energy required to
  fold" is the work done against `KPassive`.

`KPassive` is derived from the cut pattern (G1) — see
[model-and-topology.md](model-and-topology.md).

---

## Output type

```ts
interface StructuralFrame {
  foldPercent: number;
  totalEnergy: number;          // Σ U_b + Σ U_i (relative units)
  actuationForce: number;       // NaN in guided mode; finite in actuated mode
  peakHingeMoment: number;      // max |K·Δθ| over creases
  maxStrain: number;            // max |ε| over beams
  strainPerFace: Float32Array;  // mean |ε| of each face's 3 beams (Fig. 8 field)
  energyPerCrease: Float32Array;// ½·K·Δθ² per crease
  stressPerBeam: Float32Array;  // axial force N = EA·ε per beam
}
```

---

## Units (summary — full table in [README.md](README.md))

Strain is **scale-invariant** and the physically meaningful output. Hinge moment
and energy scale with `meta.scale` (divide to compare across input sizes).
Absolute force/energy are **relative** because `EA` and the hinge moduli are
solver constants, not a calibrated modulus.

---

## Validation

- Single hinge: drive Δθ = 0.5 rad with `KPassive = 2.0` ⇒ `M = 1.0`, `U = 0.25`.
- Flat net (`foldPercent = 0`): `maxStrain < 1e-6`, `totalEnergy < 1e-6`.
- Cut law: longer cut ⇒ lower `KPassive` ⇒ lower fold energy (strict monotonicity).
- Energy ramp monotone non-decreasing under the quasi-static ease.

Tests: `tests/structural.test.ts`.

See also: [kinematics.md](kinematics.md) (the paired geometric read-out),
[actuation.md](actuation.md) (consumes this frame).
