import type { KirigamiState } from "../model/types.js";
import { buildFoldNet, foldNetFromMesh, type FoldNet } from "./foldnet.js";
import { buildModel, DEFAULT_PARAMS, type BarHingeModel, type SolverParams } from "./model.js";
import { FoldSolver } from "./solver.js";
import { vec3 } from "./vec3.js";

/** A ready-to-run folding simulation: topology + bar-and-hinge model + solver. */
export interface FoldScene {
  net: FoldNet;
  model: BarHingeModel;
  solver: FoldSolver;
}

/**
 * The two forward-process fold modes (DETC §3.2):
 *  - **`"guided"`** (default, existing): the boundary is kinematically driven rest→goal, so the
 *    structure is *guided* to the designed goal mesh M0. Fast, crisp, deterministic — the kinematic
 *    reference. `actuationForce` is NaN (driven nodes carry the kinematic drive, not a reaction).
 *  - **`"actuated"`** (paper-faithful, G3): drive only the crease actuator springs against a minimal
 *    anchor; the truss folds *because of the hinge actuation*, so the anchor reaction is the genuine
 *    required actuation force and the strain/energy are the genuine cost of folding (Figure 8).
 */
export type FoldMode = "guided" | "actuated";

export interface FoldSceneOptions {
  mode?: FoldMode;
  params?: SolverParams;
  /**
   * Guided mode only: symmetrise the free apex hub by per-step orbit projection. Defaults to
   * `DRIVE_APEX_HUB`. Only takes effect when `openApexRing` is off (the open-apex-ring drive makes the
   * projection redundant). Set `false` to reproduce the exact pre-fix free-hub output.
   */
  driveApexHub?: boolean;
  /**
   * Guided mode only: drive the whole apex ring (tips ∪ apexHub) to its flat-net XY at height H, so
   * the apex is held flat at fold 0 (no free-hub collapse) and opens to the 2N-gon hole at fold 1.
   * Defaults to `OPEN_APEX_RING`. Set `false` to restore the legacy collapsed-tip behaviour (tips →
   * (0,0,H), hub free + projection).
   */
  openApexRing?: boolean;
}

/**
 * Apex-symmetry fix (guided mode only) — **per-step orbit projection**, not a static drive.
 *
 * `net.apexHub` is the set of all free apex-region nodes, orbit-major (`apexHub[o·N + k]`): three
 * N-fold rotational rings — orbit 0 = per-molecule `innerMid`, orbits 1–2 = the polygon inner
 * corners. Left free, the explicit solver settles these into one arbitrary asymmetric basin — an
 * off-centre apex strain patch (~36–38% wedge-to-wedge spread at N∈{6,8}).
 *
 * The fix keeps the hub **free** and, every few solve steps, projects each orbit onto its N-fold
 * symmetric subspace (`solver.projectOrbit`): it removes only the *asymmetric* component and leaves
 * each ring's natural radius/height, so the apex becomes symmetric (spread → ~0%) **at the free-hub
 * mean/peak strain** — near-isometric, with tip height / base radius unchanged. `buildFoldScene`
 * hands the three orbits to the solver via `solver.symmetryOrbits`.
 *
 * Why not a static goal: pinning the hub to any fixed symmetric position symmetrises but over-strains
 * (a partial innerMid-only pin actually *worsens* the polyInner-adjacent ring, N=6 → ~80%); the
 * projection keeps the hub on its true folded locus, so it is symmetric *and* isometric.
 *
 * `DRIVE_APEX_HUB` is the single reversibility switch: `false` ⇒ no projection ⇒ exact pre-fix
 * free-hub behaviour. Actuated mode is never projected (its apex asymmetry may be genuine buckling).
 */
const DRIVE_APEX_HUB = true;

/** Drive the whole apex ring (tips ∪ apexHub) to its flat-net XY at height H in guided mode:
 *  held flat at fold 0 (fixes the free-apex-hub collapse / 0%-fold buckling), open 2N-gon at
 *  fold 1. `false` restores the legacy collapsed-tip behaviour exactly. Guided mode only. */
const OPEN_APEX_RING = true;

/**
 * The three N-fold apex-hub orbits to project (`[innerMid, polyInnerR, polyInnerL]`), or `undefined`
 * when the net has no full apex hub (e.g. test meshes), in which case no projection runs.
 */
function apexHubOrbits(net: FoldNet): number[][] | undefined {
  const N = net.meta.N;
  const hub = net.apexHub;
  if (!(N >= 3) || hub.length < 3 * N) return undefined;
  return [hub.slice(0, N), hub.slice(N, 2 * N), hub.slice(2 * N, 3 * N)];
}

/**
 * Per-edge kirigami cut ratio for the *actuator* crease stiffness (DETC §3.2 / Eq. 6 coupling): the
 * adjacent cut length over the full un-cut ligament span (both mm), clamped below 1 so the hinge
 * never fully vanishes. Closes G1 for the fold drive — today's default `() => 0` never wired it to
 * a real cut. (The *passive* hinge K in `model.ts` is derived from the same cut length independently.)
 */
function cutRatioFromCutLength(e: { cutLength?: number; restMm?: number }): number {
  return e.cutLength !== undefined && e.restMm !== undefined && e.restMm > 0
    ? Math.min(0.95, e.cutLength / e.restMm)
    : 0;
}

/**
 * Build the full forward-folding simulation from a computed kirigami state:
 * FoldNet (topology) → bar-and-hinge SoA model → Gershenfeld solver.
 *
 * **`mode: "guided"`** (default) — the **DETC forward process** as before: the boundary is driven
 * to the goal mesh M0 (apex tips → apex height H, each molecule's outer-corner pair → the merged
 * base-ring vertex at radius R) as `foldPercent` ramps 0→1, while the bar-and-hinge interior tucks
 * via its creases and cuts, folding to the *designed* shape so the cone lands crisply.
 *
 * **`mode: "actuated"`** — the paper-faithful, force-driven fold (G3): no boundary is imposed; a
 * minimal anchor is pinned and the crease actuators fold the truss, so the anchor reaction reads out
 * the required actuation force (see `setupActuatedFold`).
 *
 * Both modes wire the kirigami stiffness coupling from the **real** per-edge cut length (G1).
 */
export function buildFoldScene(state: KirigamiState, opts: FoldSceneOptions = {}): FoldScene {
  const params = opts.params ?? DEFAULT_PARAMS;
  const mode = opts.mode ?? "guided";
  const net = buildFoldNet(state);
  // G1: drive the kirigami stiffness coupling from the real per-edge cut length (was hardwired 0).
  const model = buildModel(net, params, cutRatioFromCutLength);
  const openApexRing = opts.openApexRing ?? OPEN_APEX_RING;
  if (mode === "actuated") setupActuatedFold(model, net);
  else setupGuidedFold(model, net, openApexRing);
  const solver = new FoldSolver(model);
  // Apex-symmetry fix (guided only): project the free apex-hub orbits onto the symmetric subspace
  // during the solve. Made REDUNDANT by the open-apex-ring drive (which pins the ring symmetrically),
  // so it runs only when the ring is NOT driven. Reversible via DRIVE_APEX_HUB / `driveApexHub`; never
  // in actuated mode.
  if (mode === "guided" && !openApexRing && (opts.driveApexHub ?? DRIVE_APEX_HUB)) {
    solver.symmetryOrbits = apexHubOrbits(net);
  }
  return { net, model, solver };
}

/**
 * Mark the boundary nodes as kinematically driven and store their goal (folded) positions.
 * Coordinates are in the net's normalized units (`meta.scale`), matching `model.position`.
 */
export function setupGuidedFold(model: BarHingeModel, net: FoldNet, openApexRing = OPEN_APEX_RING): void {
  const drive = (i: number, gx: number, gy: number, gz: number): void => {
    model.driven[i] = 1;
    model.fixed[i] = 1; // forces never move a driven node; its position is set kinematically
    model.goal[3 * i] = gx;
    model.goal[3 * i + 1] = gy;
    model.goal[3 * i + 2] = gz;
  };
  // Apex ring (apex-stability fix, OPEN_APEX_RING): drive the WHOLE ring — tips ∪ apexHub — to its own
  // flat-net XY lifted to height H. `driveBoundary` interpolates rest→goal by foldPercent, so at fold
  // 0 the ring sits at flat rest ⇒ the apex is held flat and the free hub cannot collapse (the flat
  // state is otherwise an unstable saddle that buckles to εmax≈0.85 under any perturbation). This
  // straight-up drive is the **stable, clean-strain interim** (apex stays open at ~flat-cut size); the
  // faithful near-closing apex is the subject of the A1 mesh rework + A3 Phase-3 drive coupling (the
  // cone-map shrink was rejected — it produced ~0.29 fake apex strain by pinning bars at compressed
  // positions). Legacy (openApexRing=false): tips converge to the apex point (0,0,H), hub left free.
  if (openApexRing) {
    for (const i of net.tips) drive(i, net.vertices[i].x, net.vertices[i].y, net.meta.H);
    for (const i of net.apexHub) drive(i, net.vertices[i].x, net.vertices[i].y, net.meta.H);
  } else {
    for (const t of net.tips) drive(t, 0, 0, net.meta.H);
  }
  // each molecule's outer-corner pair merges into one cone base vertex at radius R
  for (const [a, b] of net.basePairs) {
    const angA = Math.atan2(net.vertices[a].y, net.vertices[a].x);
    const angB = Math.atan2(net.vertices[b].y, net.vertices[b].x);
    const mid = angA + 0.5 * (((angB - angA) + 2 * Math.PI) % (2 * Math.PI));
    const gx = net.meta.R * Math.cos(mid);
    const gy = net.meta.R * Math.sin(mid);
    drive(a, gx, gy, 0);
    drive(b, gx, gy, 0);
  }
  // Drive each molecule's valley-convergence node to an INSIDE goal (below the cone surface,
  // pulled toward the axis) so the molecule tucks into the pyramid volume rather than buckling
  // outward — the apex-region nodes stay free and relax around it. (DETC: excess is hidden.)
  const TUCK_RADIUS = 0.7; // fraction of base radius R (inside the surface)
  const TUCK_HEIGHT = 0.1; // fraction of apex height H (below the local surface ⇒ inside)
  for (const fp of net.valleyOuter) {
    const ang = Math.atan2(net.vertices[fp].y, net.vertices[fp].x);
    drive(
      fp,
      net.meta.R * TUCK_RADIUS * Math.cos(ang),
      net.meta.R * TUCK_RADIUS * Math.sin(ang),
      net.meta.H * TUCK_HEIGHT,
    );
  }
  // With openApexRing the apex hub is driven above (held flat at fold 0, opening at fold 1). In the
  // legacy path it stays FREE here and apex symmetry is restored instead by per-step orbit projection
  // in the solver (buildFoldScene → solver.symmetryOrbits / FoldSolver.projectOrbit).
}

/**
 * Actuated mode (DETC §3.2-faithful, G3): pin ONE base edge plus a third base node as the anchor
 * and drive **nothing** kinematically. The crease actuator springs (`targetTheta·foldPercent`) fold
 * the truss on their own, so the structure folds *because of the hinge actuation*. The anchor's
 * accumulated constraint force — captured into `solver.reaction` — is then the required actuation
 * force F_act (read by `structural.ts`); the strain/stress/energy are the genuine cost of folding.
 *
 * **Anchor choice** (open decision §11.4): one base edge `(a, b)` removes translation + two
 * rotations; a third, non-collinear base node `c` removes the last rotational DOF. All three are
 * `fixed` but NOT `driven`, which is exactly what `structural.ts` sums as the anchor reaction
 * (`fixed && !driven`). Leaving `model.driven` all-zero is what makes the fold force-driven.
 */
export function setupActuatedFold(model: BarHingeModel, net: FoldNet): void {
  if (net.basePairs.length === 0) return; // non-pyramid mesh (e.g. test fixtures): nothing to anchor
  const [a, b] = net.basePairs[0]; // one base edge
  model.fixed[a] = 1;
  model.fixed[b] = 1;
  // A third base node (not a, not b) locks the remaining rotational DOF about the base edge.
  const c = net.base.find((i) => i !== a && i !== b);
  if (c !== undefined) model.fixed[c] = 1;
  // model.driven stays all-zero ⇒ the fold is force-driven (actuators), not kinematically imposed.
}

/**
 * Minimal two-triangle hinge model for unit-testing the crease force math: faces share the
 * edge (0,1) along x; nodes 2 and 3 are the wings of each face. The shared edge is driven to
 * `target` (signed fold angle). Returns the model with the crease already configured.
 */
export function singleHingeModel(target: number, kFold = 0.7): BarHingeModel {
  const vertices = [
    vec3(0, 0, 0), // 0 — crease node
    vec3(1, 0, 0), // 1 — crease node
    vec3(0.5, 1, 0), // 2 — wing of face 0
    vec3(0.5, -1, 0), // 3 — wing of face 1
  ];
  const faces: [number, number, number][] = [
    [0, 1, 2],
    [1, 0, 3],
  ];
  const net = foldNetFromMesh(vertices, faces, () => "V");
  const model = buildModel(net, { ...DEFAULT_PARAMS, kFold, kFace: 0 });
  // override the design target with the test's requested angle
  for (let i = 0; i < model.creases.count; i++) model.creases.targetTheta[i] = target;
  return model;
}
