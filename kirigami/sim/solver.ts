import type { BarHingeModel } from "./model.js";
import {
  accumulateForces,
  computeDt,
  computeFaceNormals,
  computeThetas,
  integrate,
} from "./forces.js";
import { computeKinematicFrame, type DeltaEpsilon, type KinematicFrame } from "./kinematics.js";
import { computeStructuralFrame, type StructuralFrame } from "./structural.js";

/**
 * One sampled state of the forward process (DETC §3.2): the kinematic read-out (γ via Eq. 5,
 * apex-defect) paired with the structural read-out (strain/stress/energy, and — in actuated mode —
 * the required actuation force) at the same `foldPercent`. `FoldSolver` accumulates these into
 * `history` so the UI scrubber can show how the mechanics evolve through the fold ("extracted
 * along with the kinematic simulation").
 */
export interface MechanicsFrame {
  kinematic: KinematicFrame;
  structural: StructuralFrame;
}

/**
 * Project one rotational orbit (N node ids, wedge `k` rotated by `k·τ`) onto the N-fold symmetric
 * subspace: align each node by `−k·τ`, average, then rotate the mean back by `+k·τ`. This removes
 * only the *asymmetric* component, leaving the orbit's natural radius/height — so the apex hub stays
 * **near-isometric** (unlike a static goal, which symmetrises but over-strains). The hub nodes are
 * left free (not driven); projecting their positions every few solve steps is what symmetrises the
 * fold. Velocity on the projected nodes is zeroed so the correction doesn't inject energy.
 * (DETC apex-symmetry fix; see `build.ts` DRIVE_APEX_HUB and `foldnet.ts` `net.apexHub`.)
 */
export function projectOrbit(m: BarHingeModel, ids: number[], N: number): void {
  const tau = (2 * Math.PI) / N;
  let ax = 0;
  let ay = 0;
  let az = 0;
  for (let k = 0; k < N; k++) {
    const i = ids[k];
    const x = m.position[3 * i];
    const y = m.position[3 * i + 1];
    const c = Math.cos(-k * tau);
    const s = Math.sin(-k * tau);
    ax += x * c - y * s;
    ay += x * s + y * c;
    az += m.position[3 * i + 2];
  }
  ax /= N;
  ay /= N;
  az /= N;
  for (let k = 0; k < N; k++) {
    const i = ids[k];
    const c = Math.cos(k * tau);
    const s = Math.sin(k * tau);
    m.position[3 * i] = ax * c - ay * s;
    m.position[3 * i + 1] = ax * s + ay * c;
    m.position[3 * i + 2] = az;
    m.velocity[3 * i] = 0;
    m.velocity[3 * i + 1] = 0;
    m.velocity[3 * i + 2] = 0;
  }
}

/**
 * CPU reference solver — the unit-testable twin of the GPU path (`gpu/gpu-solver.ts`). It runs
 * Gershenfeld's explicit bar-and-hinge integration: per step it computes face normals, crease
 * fold angles, accumulates axial/crease/face/damping forces, then does one forward-Euler update.
 *
 * `foldPercent` (0→1) scales every crease's design target angle, so ramping it animates the
 * flat net folding up into the pyramid; holding it at 1 and iterating relaxes to the folded
 * static state.
 *
 * Two fold modes share this solver (set up by `build.ts`):
 *  - **guided** — boundary nodes are `driven` rest→goal; `step()` places them kinematically.
 *  - **actuated** — no node is driven; the crease actuator springs fold the truss against a minimal
 *    anchor, and `reaction` captures the anchor's constraint force so `sample()` can read the
 *    required actuation force (DETC §3.2 / G3).
 */
export class FoldSolver {
  readonly dt: number;
  /** Persistent per-crease fold angle, unwrapped across steps. */
  readonly theta: Float32Array;
  /** 3N — per-node anchor reaction captured by `accumulateForces` (the actuated-mode F_act). */
  readonly reaction: Float32Array;
  /** Mechanics frames sampled through the fold (one per `sample()` call). */
  readonly history: MechanicsFrame[] = [];
  foldPercent = 0;
  /**
   * Apex-symmetry fix (guided mode only): the free apex-hub orbits (`net.apexHub` split into its
   * three N-fold rings) to project onto the symmetric subspace during the solve. Set by
   * `buildFoldScene` when `DRIVE_APEX_HUB` is on; left `undefined` ⇒ no projection (exact free-hub
   * output, and never in actuated mode, where apex asymmetry may be genuine buckling).
   */
  symmetryOrbits?: number[][];
  /** Project the symmetry orbits once every this many steps (plus a final projection in `solve`). */
  symmetryInterval = 5;
  private stepCount = 0;

  constructor(readonly model: BarHingeModel) {
    this.dt = computeDt(model);
    this.theta = new Float32Array(model.creases.count);
    this.reaction = new Float32Array(3 * model.numNodes);
  }

  /** Advance one explicit step at the current `foldPercent`. */
  step(): void {
    this.driveBoundary(); // no-op in actuated mode (no node is driven)
    computeFaceNormals(this.model);
    computeThetas(this.model, this.theta);
    accumulateForces(this.model, this.theta, this.foldPercent, this.reaction);
    integrate(this.model, this.dt);
    this.stepCount++;
    if (this.symmetryOrbits && this.stepCount % this.symmetryInterval === 0) this.projectSymmetry();
  }

  /**
   * Project every configured apex-hub orbit onto its N-fold symmetric subspace (apex-symmetry fix).
   * No-op when `symmetryOrbits` is unset. Called periodically from `step()` and once at the end of
   * `solve()` so the settled state is symmetric.
   */
  projectSymmetry(): void {
    if (!this.symmetryOrbits) return;
    const N = this.model.meta.N;
    for (const orbit of this.symmetryOrbits) projectOrbit(this.model, orbit, N);
  }

  /**
   * Forward process (DETC §3.2): move each driven boundary node along rest→goal by foldPercent,
   * so the structure is guided to the designed goal mesh M0 while the interior relaxes. Driven
   * nodes are also `fixed`, so the force passes leave them where this puts them.
   */
  private driveBoundary(): void {
    const m = this.model;
    const fp = this.foldPercent;
    for (let i = 0; i < m.numNodes; i++) {
      if (!m.driven[i]) continue;
      for (let d = 0; d < 3; d++) {
        m.position[3 * i + d] = m.rest[3 * i + d] + (m.goal[3 * i + d] - m.rest[3 * i + d]) * fp;
      }
    }
  }

  /**
   * Run `iters` steps, easing foldPercent toward `targetFold` **quasi-statically** (a gradual
   * exponential approach, not a linear slam) so the structure stays near equilibrium throughout
   * and settles to low strain — a fast ramp injects energy the explicit integrator can't
   * dissipate. The remaining steps after the ease relax the fold.
   */
  solve(iters: number, targetFold = this.foldPercent): void {
    for (let i = 0; i < iters; i++) {
      this.foldPercent += (targetFold - this.foldPercent) * 0.004;
      this.step();
    }
    this.foldPercent = targetFold;
    this.projectSymmetry(); // final clean projection so the settled apex is symmetric
  }

  /**
   * Mean nodal kinetic energy Σ ½·m·|v|² / N over the free nodes — the equilibrium gauge for the
   * actuated reaction reading (Appendix G / Risk §10). Sample `F_act` only once this has fallen
   * below a small tolerance, so the captured reaction reflects a quasi-static (settled) anchor load
   * rather than transient dynamics.
   */
  meanKineticEnergy(): number {
    const m = this.model;
    const v = m.velocity;
    let ke = 0;
    let n = 0;
    for (let i = 0; i < m.numNodes; i++) {
      if (m.fixed[i]) continue;
      const vx = v[3 * i];
      const vy = v[3 * i + 1];
      const vz = v[3 * i + 2];
      ke += 0.5 * m.mass[i] * (vx * vx + vy * vy + vz * vz);
      n++;
    }
    return n ? ke / n : 0;
  }

  /**
   * Sample a `MechanicsFrame` from the current (relaxed) state and append it to `history`. The
   * kinematic read-out (γ via Eq. 5) comes from Agent 2's `computeKinematicFrame`; the structural
   * read-out from Agent 1's `computeStructuralFrame`. The anchor reaction is passed only in
   * actuated mode — i.e. when no node is kinematically `driven` — so the actuation force is finite
   * there and NaN in guided mode (a driven node's constraint force is the kinematic drive, not an
   * actuation reaction). Call after relaxing at a held `foldPercent` (see `meanKineticEnergy`).
   */
  sample(de: DeltaEpsilon): MechanicsFrame {
    const kinematic = computeKinematicFrame(this.model, this.theta, de, this.foldPercent);
    const driven = this.model.driven.some((d) => d !== 0);
    const structural = computeStructuralFrame(
      this.model,
      this.theta,
      this.foldPercent,
      driven ? undefined : this.reaction,
    );
    const frame: MechanicsFrame = { kinematic, structural };
    this.history.push(frame);
    return frame;
  }

  /** Current measured fold angle θ of crease `i` (signed; dihedral γ = π − θ). */
  thetaOf(i: number): number {
    return this.theta[i];
  }

  /** Copy current node positions out as an [x,y,z][] (e.g. for assertions). */
  positions(): [number, number, number][] {
    const out: [number, number, number][] = [];
    const p = this.model.position;
    for (let i = 0; i < this.model.numNodes; i++) {
      out.push([p[3 * i], p[3 * i + 1], p[3 * i + 2]]);
    }
    return out;
  }
}

/** Measure the dihedral fold angle θ across two faces sharing edge (e0,e1). Test helper. */
export function measureTheta(
  model: BarHingeModel,
  face1: number,
  face2: number,
  e0: number,
  e1: number,
): number {
  computeFaceNormals(model);
  const N = model.faces.normal;
  const n1 = { x: N[3 * face1], y: N[3 * face1 + 1], z: N[3 * face1 + 2] };
  const n2 = { x: N[3 * face2], y: N[3 * face2 + 1], z: N[3 * face2 + 2] };
  const p = model.position;
  const e = {
    x: p[3 * e1] - p[3 * e0],
    y: p[3 * e1 + 1] - p[3 * e0 + 1],
    z: p[3 * e1 + 2] - p[3 * e0 + 2],
  };
  const el = Math.hypot(e.x, e.y, e.z) || 1;
  const eh = { x: e.x / el, y: e.y / el, z: e.z / el };
  const x = Math.max(-1, Math.min(1, n1.x * n2.x + n1.y * n2.y + n1.z * n2.z));
  const cr = {
    x: n1.y * eh.z - n1.z * eh.y,
    y: n1.z * eh.x - n1.x * eh.z,
    z: n1.x * eh.y - n1.y * eh.x,
  };
  const y = cr.x * n2.x + cr.y * n2.y + cr.z * n2.z;
  return Math.atan2(y, x);
}
