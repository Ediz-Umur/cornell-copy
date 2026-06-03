/**
 * Kirigami forward-folding simulation — Gershenfeld bar-and-hinge model (Ghassaei, Demaine,
 * Gershenfeld) over the DETC2019-97557 edge-molecule geometry, in struct-of-arrays form so the
 * same data drives both the CPU reference solver and the GPU (GPUComputationRenderer) path.
 *
 * The Three.js view (`kirigami/view/sim-canvas.ts`) and the GPU solver (`./gpu/`) are NOT
 * re-exported here, so this barrel stays importable in plain Node (vitest). See
 * `theory/sim-ecs.md` for architecture.
 */
export { buildFoldNet, foldNetFromMesh } from "./foldnet.js";
export type { FoldNet, FoldNetEdge, EdgeAssignment } from "./foldnet.js";

export { buildModel, setFixed, DEFAULT_PARAMS } from "./model.js";
export type { BarHingeModel, SolverParams } from "./model.js";

export {
  computeFaceNormals,
  computeThetas,
  accumulateForces,
  integrate,
  computeDt,
} from "./forces.js";

export { FoldSolver, measureTheta, projectOrbit } from "./solver.js";
export type { MechanicsFrame } from "./solver.js";

export { buildFoldScene, setupGuidedFold, setupActuatedFold, singleHingeModel } from "./build.js";
export type { FoldScene, FoldSceneOptions, FoldMode } from "./build.js";

// Structural analysis (Agent 1 — DETC §3.2 / Eq. 6, the "ANSYS" pass).
export { computeStructuralFrame, facewiseMeanStrain } from "./structural.js";
export type { StructuralFrame } from "./structural.js";

// Kinematic analysis (Agent 2 — DETC §3.2 / Eq. 5, dihedral γ from nodal coordinates).
export {
  gammaEq5,
  sinGammaEq5,
  computeDeltaEpsilon,
  computeKinematicFrame,
  gammaConsistencyError,
  apexDefectResidual,
} from "./kinematics.js";
export type { KinematicFrame, DeltaEpsilon } from "./kinematics.js";

// Energy/force → actuator class (Agent 4 — DETC §4, "the proper actuation method").
export { classifyActuation, ACTUATION_BANDS } from "./actuation.js";
export type { ActuationVerdict, ActuatorClass } from "./actuation.js";

export * as vec3 from "./vec3.js";
export type { Vec3 } from "./vec3.js";
