# Kinematics — Eq. (5) dihedral γ

**Module:** `kirigami/sim/kinematics.ts` · **Paper:** DETC2019-97557 §3.2, Eq. (5),
Fig. 7 · **Index:** [README.md](README.md)

Source of truth for the **geometric** read-out of the fold. The solver itself
drives on θ (the branch-safe unwrapped fold angle from `forces.computeThetas`,
with the identity γ = π − θ); this module adds the paper-faithful dihedral γ for
fidelity, validation, and the Figure-7 read-out, plus the folded-geometry
apex-defect check.

It is a **pure function of `model.position` + topology**, so it runs as a CPU
post-pass after either solver backend.

---

## Public surface (`sim/index.ts` barrel)

- `gammaEq5(a, b, c, δ, ε) → number` — Eq. (5), returns `asin(sin γ)` (principal
  value in [−π/2, π/2]). Returns **`NaN`** when the denominator
  `sin δ·sin ε·|a|³·|b||c|` < 1e-12 (degenerate/flat molecule); callers fall back
  to `π − θ`.
- `sinGammaEq5(a, b, c, δ, ε) → number` — **refinement beyond the plan.** Eq. (5)
  is an equation for *sin γ*, not γ. This returns the raw signed `sin γ` *before*
  `asin`, which is the branch-independent quantity to validate against the solver
  across the **full** fold range (mountains past π/2, valleys near π) where
  comparing the `asin` principal value would spuriously wrap.
- `computeDeltaEpsilon(m) → {delta, epsilon}` — measures δ = ∠(a,b) and ε = ∠(a,c)
  once from the **flat rest** geometry. These are constants of the pattern
  (fold-invariant), one per crease.
- `computeKinematicFrame(m, theta, de, foldPercent) → KinematicFrame` — assembles
  γ per crease (with the `π − θ` fallback baked in), mean γ, the apex-defect
  residual, and a 3N snapshot of positions.
- `gammaConsistencyError(m, theta, de, i) → number` — test helper: returns
  `|sinGammaEq5 − sin(π − θ)|` at crease `i`. The kinematics test asserts < 1e-3.
- `apexDefectResidual(m) → number` — folded-geometry C1/C2 re-check (see below).

---

## Vector convention

At crease `i` the shared crease edge is nodes (n3, n4); the opposite "wing"
vertices are n1 (on face1) and n2 (on face2). With the shared vertex p₃ (node n3):

```
a = p₄ − p₃   // along the crease line (n3 → n4)
b = p₁ − p₃   // into face1 (toward wing n1)  → δ = ∠(a, b)
c = p₂ − p₃   // into face2 (toward wing n2)  → ε = ∠(a, c)
```

Eq. (5):

```
sin γ = (1 / (sin δ · sin ε)) · (1 / (|a|³·|b|·|c|)) · (a × (c × a)) · (a × b)
```

δ and ε are **constants of the flat pattern** — they do not change as the net
folds, so `computeDeltaEpsilon` measures them once from `m.rest`.

---

## `apexDefectResidual` (fully implemented — closes S8)

The plan shipped a `return 0` TODO stub; the code implements it in full. It
re-checks the inverse-process closure constraint **C1/C2 on the folded 3D
geometry**:

- Lateral faces are found **topology-independently** — in the flat net they are
  the only triangles with exactly **two** corners on the outer ring (rest radius
  ≈ `meta.s`, within 2%) and one inner corner (the tip).
- For each lateral face, the apex angle is measured on the **current folded**
  positions and summed.
- The residual is `|Σ apex angles − N·η|`, where η is recovered from the
  scale-invariant ratio `η = 2·asin(R·sin(π/N) / s)`.
- A near-isometric fold (the kirigami premise) keeps this tiny; a large residual
  flags apex distortion. Returns **0** for non-pyramid meshes (e.g. the
  single-hinge fixture where `meta.N < 3`).

---

## Output type

```ts
interface KinematicFrame {
  foldPercent: number;
  gammaPerCrease: Float32Array;   // γ via Eq. (5), one per interior crease
  thetaPerCrease: Float32Array;   // solver θ = π − γ (cross-check)
  meanGamma: number;
  apexDefectResidual: number;     // folded-geometry C1/C2 re-check (S8)
  nodePositions: Float32Array;    // 3N snapshot (nodal-coordinate trajectory)
}
```

---

## Validation

- `sinGammaEq5 ≈ sin(π − θ)` within 1e-3 at every crease and every
  `foldPercent ∈ {0.25, 0.5, 1.0}` for `N ∈ {3, 4, 6}`.
- Measured δ, ε ≈ analytic (uniform-pyramid closed form, plan Appendix F) < 1e-6.
- Folded apex-defect residual < 1e-2 at `foldPercent = 1`.

Tests: `tests/kinematics.test.ts`.

---

## Divergence from the plan

1. `sinGammaEq5` and `gammaConsistencyError` are new — Eq. (5) defines *sin γ*, so
   validating the raw sine is branch-safe over the full fold range, whereas the
   plan's `asin`-vs-`(π−θ)` check would wrap for mountains past π/2 / valleys near π.
2. `apexDefectResidual` is fully implemented (plan had `return 0`), with
   topology-independent lateral-face detection.

See also: [structural.md](structural.md) (the paired structural read-out),
[solver-and-modes.md](solver-and-modes.md) (where `sample()` calls this).
