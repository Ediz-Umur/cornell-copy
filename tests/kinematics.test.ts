import { describe, expect, it } from "vitest";
import { computeState, computeMoleculeDeltaEpsilon } from "@kirigami/model/index.js";
import { buildFoldScene, singleHingeModel, FoldSolver } from "@kirigami/sim/index.js";
import {
  gammaEq5,
  sinGammaEq5,
  computeDeltaEpsilon,
  computeKinematicFrame,
  gammaConsistencyError,
  apexDefectResidual,
} from "@kirigami/sim/kinematics.js";

/**
 * Agent 2 — Kinematics (DETC §3.2 / Eq. 5), forward-process plan §4.1 / Appendix A.1, F3.
 *
 * What Eq. (5) is, and where it applies. Eq. (5) is a closed form for **sin γ** of the dihedral
 * between two *whole* molecule faces, from the three edge vectors at the shared vertex and the flat
 * molecule angles δ, ε. It is exact for that geometry (the synthetic + single-hinge suites below
 * pin it to <1e-6). The full foldnet (`buildFoldNet`) triangulates each molecule half into thin
 * sub-triangles, so its per-crease faces are NOT whole molecule halves and Eq. (5) does not
 * reproduce the solver's θ there — that is a geometry-mismatch, not an implementation error. For
 * the full net the forward-process kinematic confirmation is the **apex-defect residual** (closes
 * roadmap item S8), asserted per N below.
 *
 * Branch note: Eq. (5) yields sin γ, recovered with `asin` → principal value in [−π/2, π/2]. The
 * geometric identity is γ = π − θ, and sin(π − θ) = sin θ, so the range-safe cross-check is on the
 * **sine** (`gammaConsistencyError`). The direct `γ_Eq5 = π − θ` equality only holds once the
 * dihedral falls below π/2 (θ ≥ π/2); we assert it exactly in that regime.
 */

// ---------------------------------------------------------------------------------------------
// 1. gammaEq5 is an exact dihedral formula — controlled symmetric hinge with a known answer.
// ---------------------------------------------------------------------------------------------
// Crease along x at the origin; flat molecule angles δ (wing b, +side) and ε (wing c, −side);
// fold each face up around the crease by α. Known dihedral γ = π − 2α ⇒ sin γ = sin 2α.
function foldedHinge(delta: number, eps: number, alpha: number) {
  return {
    a: { x: 1, y: 0, z: 0 },
    b: { x: Math.cos(delta), y: Math.sin(delta) * Math.cos(alpha), z: Math.sin(delta) * Math.sin(alpha) },
    c: { x: Math.cos(eps), y: -Math.sin(eps) * Math.cos(alpha), z: Math.sin(eps) * Math.sin(alpha) },
  };
}

describe("kinematics — Eq. (5) exactness (synthetic symmetric hinge)", () => {
  it("sinGammaEq5 reproduces the known dihedral sine to <1e-9 over δ,ε,α", () => {
    for (const delta of [0.4, 0.7, 1.0, 1.3]) {
      for (const eps of [0.4, 0.9, 1.2]) {
        for (const alpha of [0.2, 0.5, 0.9, 1.2, 1.5]) {
          const { a, b, c } = foldedHinge(delta, eps, alpha);
          expect(sinGammaEq5(a, b, c, delta, eps)).toBeCloseTo(Math.sin(2 * alpha), 9);
        }
      }
    }
  });

  it("gammaEq5 returns the asin principal value of that sine", () => {
    const { a, b, c } = foldedHinge(0.8, 1.0, 0.6);
    expect(gammaEq5(a, b, c, 0.8, 1.0)).toBeCloseTo(Math.asin(Math.sin(2 * 0.6)), 9);
  });

  it("returns NaN at the degenerate flat molecule (sin δ·sin ε → 0)", () => {
    const { a, b, c } = foldedHinge(0.0, 1.0, 0.5);
    expect(Number.isNaN(gammaEq5(a, b, c, 0.0, 1.0))).toBe(true);
    expect(Number.isNaN(sinGammaEq5(a, b, c, 0.0, 1.0))).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// 2. Eq. (5) tracks the SOLVER on a genuine bar-and-hinge fold (each face = one triangle).
// ---------------------------------------------------------------------------------------------
describe("kinematics — Eq. (5) vs solver θ on a true two-triangle hinge", () => {
  for (const target of [0.5, 1.0, 1.5, 2.0, 2.5]) {
    it(`sin γ_Eq5 ≈ sin(π − θ) within 1e-3 (fold target ${target} rad)`, () => {
      const model = singleHingeModel(target);
      model.fixed[0] = 1; // crease node
      model.fixed[1] = 1; // crease node
      model.fixed[2] = 1; // one wing pinned; the other folds up
      const de = computeDeltaEpsilon(model); // δ,ε measured from the flat rest geometry
      const solver = new FoldSolver(model);
      solver.foldPercent = 1;
      solver.solve(6000, 1);

      // Range-safe: Eq. (5) is an equation for sin γ, and γ = π − θ.
      expect(gammaConsistencyError(model, solver.theta, de, 0)).toBeLessThan(1e-3);

      // Direct γ_Eq5 = π − θ holds once the dihedral drops below π/2 (θ ≥ π/2): the asin branch.
      const k = computeKinematicFrame(model, solver.theta, de, 1);
      if (solver.theta[0] >= Math.PI / 2) {
        expect(Math.abs(k.gammaPerCrease[0] - (Math.PI - solver.theta[0]))).toBeLessThan(1e-3);
      }
    });
  }
});

// ---------------------------------------------------------------------------------------------
// 3. Analytic δ, ε closed form (Appendix F) — the pattern constants the inverse process exposes.
// ---------------------------------------------------------------------------------------------
describe("kinematics — analytic molecule angles δ, ε (Appendix F)", () => {
  for (const N of [3, 4, 6]) {
    it(`valley δ=ε=θ/2 and mountain {δ,ε}={η/2,θ/2} for N=${N}`, () => {
      const state = computeState({ edgeCount: N, edgeLength: 100, totalCurvature: 100, materialThickness: 1 });
      const de = computeMoleculeDeltaEpsilon(state);
      expect(de.valley.delta).toBeCloseTo(state.theta / 2, 12);
      expect(de.valley.epsilon).toBeCloseTo(state.theta / 2, 12);
      expect(de.mountain.delta).toBeCloseTo(state.eta / 2, 12);
      expect(de.mountain.epsilon).toBeCloseTo(state.theta / 2, 12);
    });
  }
});

// ---------------------------------------------------------------------------------------------
// 4. Folded apex-defect residual — forward re-check of C1/C2 on the 3D fold (closes S8).
// ---------------------------------------------------------------------------------------------
describe("kinematics — folded apex-defect residual (closes S8)", () => {
  for (const N of [3, 4, 6]) {
    it(`Σ apex angles ≈ Nη after the guided fold (residual < 1e-2) for N=${N}`, () => {
      const state = computeState({ edgeCount: N, edgeLength: 100, totalCurvature: 100, materialThickness: 1 });
      const { model, solver } = buildFoldScene(state);
      // Flat net is not yet a closed pyramid apex; the residual must shrink as the net folds up.
      const flatResidual = apexDefectResidual(model);
      solver.solve(16000, 1);
      const foldedResidual = apexDefectResidual(model);
      expect(foldedResidual).toBeLessThan(1e-2);
      expect(foldedResidual).toBeLessThan(flatResidual + 1e-9);
    });
  }

  it("returns 0 for a non-pyramid mesh (single-hinge fixture, meta.N < 3)", () => {
    expect(apexDefectResidual(singleHingeModel(1.0))).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
// 5. computeKinematicFrame wiring — shapes, finiteness, the θ cross-check channel, snapshot.
// ---------------------------------------------------------------------------------------------
describe("kinematics — computeKinematicFrame frame contract", () => {
  it("emits per-crease γ/θ, a 3N node snapshot, and finite aggregates", () => {
    const state = computeState({ edgeCount: 6, edgeLength: 100, totalCurvature: 100, materialThickness: 1 });
    const { model, solver } = buildFoldScene(state);
    const de = computeDeltaEpsilon(model);
    solver.solve(12000, 1);
    const k = computeKinematicFrame(model, solver.theta, de, 1);

    expect(k.foldPercent).toBe(1);
    expect(k.gammaPerCrease.length).toBe(model.creases.count);
    expect(k.thetaPerCrease.length).toBe(model.creases.count);
    expect(k.nodePositions.length).toBe(3 * model.numNodes);
    expect(Number.isFinite(k.meanGamma)).toBe(true);
    expect(Number.isFinite(k.apexDefectResidual)).toBe(true);
    // thetaPerCrease is the solver's measured θ, surfaced for cross-checking.
    for (let i = 0; i < model.creases.count; i++) {
      expect(k.thetaPerCrease[i]).toBe(solver.theta[i]);
      expect(Number.isFinite(k.gammaPerCrease[i])).toBe(true);
    }
    // The snapshot is a copy, not an alias of the live position buffer.
    expect(k.nodePositions).not.toBe(model.position);
    expect(k.nodePositions[0]).toBe(model.position[0]);
  });

  it("computeDeltaEpsilon reads flat-net constants (fold-invariant): sizes match creases", () => {
    const state = computeState({ edgeCount: 6, edgeLength: 100, totalCurvature: 100, materialThickness: 1 });
    const { model } = buildFoldScene(state);
    const de = computeDeltaEpsilon(model);
    expect(de.delta.length).toBe(model.creases.count);
    expect(de.epsilon.length).toBe(model.creases.count);
    for (let i = 0; i < model.creases.count; i++) {
      expect(de.delta[i]).toBeGreaterThan(0);
      expect(de.epsilon[i]).toBeGreaterThan(0);
    }
  });
});
