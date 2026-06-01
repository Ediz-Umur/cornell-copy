import type { BarHingeModel } from "./model.js";
import { cross, dot, length, sub, type Vec3 } from "./vec3.js";

/**
 * Kinematic analysis (DETC2019-97557 §3.2 / Eq. 5) — the paper's *geometric* read-out of the
 * fold, computed as a pure function of the current node positions so it runs as a CPU post-pass
 * after either solver backend (the GPU path syncs positions into `model.position`).
 *
 * The solver itself drives on θ (the branch-safe unwrapped fold angle from `forces.computeThetas`,
 * θ = π − γ). This module adds the paper-faithful dihedral γ from Eq. (5) for fidelity, validation,
 * and the Figure-7 read-out, plus the folded-geometry apex-defect residual that re-confirms the
 * inverse-process closure constraint C1/C2 on the *3D* fold (roadmap item S8).
 *
 * Dependency-free: uses the sim core's plain `{x,y,z}` vec3 helpers, no `three`.
 */

const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));
const nodeOf = (p: Float32Array, i: number): Vec3 => ({ x: p[3 * i], y: p[3 * i + 1], z: p[3 * i + 2] });

/** Per-crease constants of the FLAT pattern: angle of each molecule edge to the crease line. */
export interface DeltaEpsilon {
  /** δ = ∠(a, b): crease line vs the edge into face1 (the wing n1). length = creases.count. */
  delta: Float32Array;
  /** ε = ∠(a, c): crease line vs the edge into face2 (the wing n2). length = creases.count. */
  epsilon: Float32Array;
}

export interface KinematicFrame {
  foldPercent: number;
  /** Dihedral γ via Eq. (5), one per interior crease. */
  gammaPerCrease: Float32Array;
  /** Solver's measured fold angle θ = π − γ (for cross-check). */
  thetaPerCrease: Float32Array;
  meanGamma: number;
  /** |Σ apex face-angles − Nη| on the FOLDED geometry — forward re-check of C1/C2 (closes S8). */
  apexDefectResidual: number;
  /** 3N snapshot of the current node positions (the nodal-coordinate trajectory). */
  nodePositions: Float32Array;
}

/**
 * DETC Eq. (5): dihedral γ from the three edge vectors a, b, c at the shared crease vertex and the
 * flat molecule angles δ, ε. `a` runs along the crease line; `b`, `c` go into face1, face2.
 *
 *   sin γ = (1 / (sin δ · sin ε)) · (1 / (|a|³·|b|·|c|)) · (a × (c × a)) · (a × b)
 *
 * Returns asin(sin γ) — the paper's closed form. Near the flat/degenerate molecule (sin δ·sin ε → 0)
 * the denominator vanishes; we return NaN so the caller falls back to the branch-safe normal-based
 * θ (see `computeKinematicFrame`). `asin` yields the principal value in [−π/2, π/2]; the signed
 * `sin γ` it carries is the quantity Eq. (5) actually defines (see `gammaConsistentWithTheta`).
 */
export function gammaEq5(a: Vec3, b: Vec3, c: Vec3, delta: number, eps: number): number {
  const den = Math.sin(delta) * Math.sin(eps) * Math.pow(length(a), 3) * length(b) * length(c);
  if (Math.abs(den) < 1e-12) return NaN; // degenerate δ,ε — caller falls back to π − θ
  const num = dot(cross(a, cross(c, a)), cross(a, b));
  return Math.asin(clamp(num / den, -1, 1));
}

/**
 * The raw signed `sin γ` from Eq. (5) (before `asin`). Eq. (5) is an equation for *sin* γ, so this
 * is the branch-independent quantity to validate against the solver: `sinGammaEq5 ≈ sin(π − θ)`
 * holds across the whole fold range, whereas `asin(...)` only equals π − θ inside [−π/2, π/2].
 */
export function sinGammaEq5(a: Vec3, b: Vec3, c: Vec3, delta: number, eps: number): number {
  const den = Math.sin(delta) * Math.sin(eps) * Math.pow(length(a), 3) * length(b) * length(c);
  if (Math.abs(den) < 1e-12) return NaN;
  const num = dot(cross(a, cross(c, a)), cross(a, b));
  return clamp(num / den, -1, 1);
}

/** Measure flat δ, ε once from the rest positions (constants of the pattern; fold-invariant). */
export function computeDeltaEpsilon(m: BarHingeModel): DeltaEpsilon {
  const n = m.creases.count;
  const delta = new Float32Array(n);
  const epsilon = new Float32Array(n);
  const P = m.rest;
  for (let i = 0; i < n; i++) {
    const p1 = nodeOf(P, m.creases.n1[i]);
    const p2 = nodeOf(P, m.creases.n2[i]);
    const p3 = nodeOf(P, m.creases.n3[i]);
    const p4 = nodeOf(P, m.creases.n4[i]);
    const a = sub(p4, p3); // along the crease line (n3 → n4)
    const b = sub(p1, p3); // into face1 (toward wing n1)
    const c = sub(p2, p3); // into face2 (toward wing n2)
    delta[i] = Math.acos(clamp(dot(a, b) / (length(a) * length(b) || 1), -1, 1));
    epsilon[i] = Math.acos(clamp(dot(a, c) / (length(a) * length(c) || 1), -1, 1));
  }
  return { delta, epsilon };
}

/** Build the kinematic frame from current positions + the solver's unwrapped θ. */
export function computeKinematicFrame(
  m: BarHingeModel,
  theta: Float32Array,
  de: DeltaEpsilon,
  foldPercent: number,
): KinematicFrame {
  const n = m.creases.count;
  const gammaPerCrease = new Float32Array(n);
  const thetaPerCrease = theta.slice(0, n);
  const P = m.position;
  let acc = 0;
  for (let i = 0; i < n; i++) {
    const p1 = nodeOf(P, m.creases.n1[i]);
    const p2 = nodeOf(P, m.creases.n2[i]);
    const p3 = nodeOf(P, m.creases.n3[i]);
    const p4 = nodeOf(P, m.creases.n4[i]);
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
 * Test/validation helper: does Eq. (5) reproduce the solver's measured fold angle at this crease?
 * Eq. (5) defines `sin γ`, and the geometric identity is γ = π − θ, so the branch-independent check
 * is `sin γ_Eq5 ≈ sin(π − θ)`. This holds across the FULL fold range (mountains past π/2, valleys
 * near π) where comparing the `asin` principal value directly would spuriously wrap. Returns the
 * absolute sine mismatch; the kinematics test asserts it stays below 1e-3.
 */
export function gammaConsistencyError(
  m: BarHingeModel,
  theta: Float32Array,
  de: DeltaEpsilon,
  i: number,
): number {
  const P = m.position;
  const p1 = nodeOf(P, m.creases.n1[i]);
  const p2 = nodeOf(P, m.creases.n2[i]);
  const p3 = nodeOf(P, m.creases.n3[i]);
  const p4 = nodeOf(P, m.creases.n4[i]);
  const s = sinGammaEq5(sub(p4, p3), sub(p1, p3), sub(p2, p3), de.delta[i], de.epsilon[i]);
  if (Number.isNaN(s)) return 0; // degenerate δ,ε — not cross-checkable, frame falls back to π − θ
  return Math.abs(s - Math.sin(Math.PI - theta[i]));
}

const TWO_PI = 2 * Math.PI;

/** Interior angle (rad) at vertex `apex` of the triangle (apex, q, r), from position array `P`. */
function apexAngle(P: Float32Array, apex: number, q: number, r: number): number {
  const u = sub(nodeOf(P, q), nodeOf(P, apex));
  const v = sub(nodeOf(P, r), nodeOf(P, apex));
  return Math.acos(clamp(dot(u, v) / ((length(u) * length(v)) || 1), -1, 1));
}

/**
 * Folded-geometry C1/C2 re-check (closes roadmap item S8). The N lateral faces meet at the cone
 * apex; each subtends the pyramid apex face-angle η, so Σ over the N wedges = Nη = 2π − δ_apex.
 * We sum the apex angle of each lateral face on the CURRENT (folded) positions and compare to the
 * designed Nη (η recovered from the scale-invariant ratio R/s in `meta`). A near-isometric fold —
 * the kirigami premise — keeps this residual tiny, so a large residual flags apex distortion.
 *
 * Lateral faces are identified topology-independently: in the flat net they are the only triangles
 * with two corners on the outer ring (rest radius ≈ meta.s) and one near the centre (the tip). The
 * residual is 0 for non-pyramid meshes (e.g. the single-hinge test fixture, where meta.N < 3).
 */
export function apexDefectResidual(m: BarHingeModel): number {
  const N = m.meta.N;
  const s = m.meta.s;
  if (!(N >= 3) || !(s > 0)) return 0;

  // η from the scale-invariant ratio R/s: η = 2·asin(R·sin(π/N) / s) (computeEta, no extra import).
  const eta = 2 * Math.asin(clamp((m.meta.R * Math.sin(Math.PI / N)) / s, 0, 1));

  const rest = m.rest;
  const onOuterRing = (i: number): boolean => {
    const r = Math.hypot(rest[3 * i], rest[3 * i + 1], rest[3 * i + 2]);
    return Math.abs(r - s) < 0.02 * s;
  };

  let sumApex = 0;
  let found = 0;
  for (let f = 0; f < m.faces.count; f++) {
    const a = m.faces.a[f];
    const b = m.faces.b[f];
    const c = m.faces.c[f];
    const oa = onOuterRing(a);
    const ob = onOuterRing(b);
    const oc = onOuterRing(c);
    const outer = (oa ? 1 : 0) + (ob ? 1 : 0) + (oc ? 1 : 0);
    if (outer !== 2) continue; // a lateral face has exactly two outer-ring corners
    // The apex vertex is the remaining (inner) corner; measure its angle on the folded geometry.
    let apex: number, q: number, r: number;
    if (!oa) {
      apex = a;
      q = b;
      r = c;
    } else if (!ob) {
      apex = b;
      q = a;
      r = c;
    } else {
      apex = c;
      q = a;
      r = b;
    }
    sumApex += apexAngle(m.position, apex, q, r);
    found++;
  }
  if (found === 0) return 0;
  return Math.abs(sumApex - found * eta);
}
