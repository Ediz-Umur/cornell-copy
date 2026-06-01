import type { BarHingeModel } from "./model.js";

/**
 * Structural analysis of the fold (DETC2019-97557 §3.2, Eq. 6 `Kd = Fx`). Reads the mechanical
 * state — per-beam strain/stress/energy, per-crease moment/energy, the global mechanical energy,
 * and (in actuated mode) the required actuation force — directly from the current node positions.
 *
 * It is a **pure function of `m.position` + topology**, so it runs as a post-pass after either
 * solver backend (CPU or GPU; the GPU path already syncs positions back into `m.position`). No
 * shader changes are needed for the numbers — see plan §3.1/§5.4.
 *
 * **Units (plan §4.6).** Strain ε = (l − l0)/l0 is dimensionless and scale-invariant — the
 * physically meaningful output (directly comparable to a material's failure strain). Energy and
 * hinge moment scale with the foldnet normalization (`m.meta.scale`); divide by `m.meta.scale`
 * to compare across input sizes. Absolute force/energy are **relative**, because `EA` and the
 * hinge moduli are solver constants, not a calibrated modulus.
 */
export interface StructuralFrame {
  /** The fold parameter this frame was sampled at (for history labelling). */
  foldPercent: number;
  /** Σ ½·k·(l − l0)² + Σ ½·K·Δθ² — mechanical energy required for the fold (relative units). */
  totalEnergy: number;
  /** ‖Σ reaction over anchor nodes‖ in actuated mode; NaN when no reaction array is supplied. */
  actuationForce: number;
  /** max |K·Δθ| over creases — the worst hinge moment (actuator-sizing). */
  peakHingeMoment: number;
  /** max |ε| over beams — the worst membrane strain (vs. material failure strain). */
  maxStrain: number;
  /** Mean |ε| of each face's three boundary beams (the DETC Figure-8 colormap input). */
  strainPerFace: Float32Array;
  /** ½·K·Δθ² per crease. */
  energyPerCrease: Float32Array;
  /** Axial force N = EA·ε per beam (the bar "stress" when area is unknown). */
  stressPerBeam: Float32Array;
}

function beamLength(p: Float32Array, a: number, b: number): number {
  return Math.hypot(p[3 * a] - p[3 * b], p[3 * a + 1] - p[3 * b + 1], p[3 * a + 2] - p[3 * b + 2]);
}

/**
 * Compute the structural frame at the model's current configuration.
 *
 * @param m            bar-and-hinge model with `position` already at the desired fold
 * @param theta        the solver's unwrapped per-crease fold angle (length = `creases.count`)
 * @param foldPercent  the fold parameter this frame is sampled at (history label only)
 * @param reaction     optional per-node reaction forces (3N) captured by `accumulateForces` on
 *                     fixed nodes — present only in actuated mode; used for the actuation force.
 */
export function computeStructuralFrame(
  m: BarHingeModel,
  theta: Float32Array,
  foldPercent: number,
  reaction?: Float32Array,
): StructuralFrame {
  const pos = m.position;
  const strainBeam = new Float32Array(m.beams.count);
  const stressBeam = new Float32Array(m.beams.count);
  let totalEnergy = 0;
  let maxStrain = 0;

  // --- per-beam membrane state ---------------------------------------------------------
  for (let i = 0; i < m.beams.count; i++) {
    const l0 = m.beams.rest[i] || 1e-9;
    const dl = beamLength(pos, m.beams.n0[i], m.beams.n1[i]) - l0;
    const eps = dl / l0;
    strainBeam[i] = eps;
    stressBeam[i] = m.beams.k[i] * dl; // N = (EA/l0)·dl = EA·ε
    totalEnergy += 0.5 * m.beams.k[i] * dl * dl;
    const ae = Math.abs(eps);
    if (ae > maxStrain) maxStrain = ae;
  }

  // --- per-crease bending state (passive hinge K from cut length, G1) -------------------
  const energyPerCrease = new Float32Array(m.creases.count);
  let peakHingeMoment = 0;
  for (let i = 0; i < m.creases.count; i++) {
    const dTheta = theta[i] - m.creases.restAngle[i];
    const K = m.creases.KPassive[i];
    const u = 0.5 * K * dTheta * dTheta;
    energyPerCrease[i] = u;
    totalEnergy += u;
    const moment = Math.abs(K * dTheta);
    if (moment > peakHingeMoment) peakHingeMoment = moment;
  }

  const strainPerFace = facewiseMeanStrain(m, strainBeam);

  // --- required actuation force = ‖Σ reaction over anchor nodes‖ (actuated mode) --------
  let actuationForce = NaN;
  if (reaction) {
    let fx = 0;
    let fy = 0;
    let fz = 0;
    for (let i = 0; i < m.numNodes; i++) {
      // Anchors are fixed but NOT kinematically driven. Driven boundary nodes (guided mode)
      // also carry a constraint force, but that is the kinematic drive, not an actuation
      // reaction, so they are excluded.
      if (!m.fixed[i] || m.driven[i]) continue;
      fx += reaction[3 * i];
      fy += reaction[3 * i + 1];
      fz += reaction[3 * i + 2];
    }
    actuationForce = Math.hypot(fx, fy, fz);
  }

  return {
    foldPercent,
    totalEnergy,
    actuationForce,
    peakHingeMoment,
    maxStrain,
    strainPerFace,
    energyPerCrease,
    stressPerBeam: stressBeam,
  };
}

/** Mean |strain| of each face's three boundary beams (per-face Figure-8 field). */
export function facewiseMeanStrain(m: BarHingeModel, strainBeam: Float32Array): Float32Array {
  const key = (a: number, b: number): string => (a < b ? `${a}_${b}` : `${b}_${a}`);
  const beamOf = new Map<string, number>();
  for (let i = 0; i < m.beams.count; i++) beamOf.set(key(m.beams.n0[i], m.beams.n1[i]), i);

  const out = new Float32Array(m.faces.count);
  for (let f = 0; f < m.faces.count; f++) {
    const a = m.faces.a[f];
    const b = m.faces.b[f];
    const c = m.faces.c[f];
    let sum = 0;
    let n = 0;
    for (const [u, v] of [
      [a, b],
      [b, c],
      [c, a],
    ] as const) {
      const bi = beamOf.get(key(u, v));
      if (bi !== undefined) {
        sum += Math.abs(strainBeam[bi]);
        n++;
      }
    }
    out[f] = n ? sum / n : 0;
  }
  return out;
}
