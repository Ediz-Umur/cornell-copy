import { describe, expect, it } from "vitest";
import { computeState } from "@kirigami/model/index.js";
import { buildFoldScene, singleHingeModel, DEFAULT_PARAMS } from "@kirigami/sim/index.js";
import { computeStructuralFrame, facewiseMeanStrain } from "@kirigami/sim/structural.js";

const state = (T = 1) =>
  computeState({ edgeCount: 6, edgeLength: 100, totalCurvature: 100, materialThickness: T });

const STATE = state();

describe("structural — exact hinge energy/moment (F2)", () => {
  it("U = ½·K·Δθ² and M = K·Δθ for a prescribed fold angle", () => {
    const m = singleHingeModel(0.5);
    // override the passive stiffness + flat rest angle so the arithmetic is exact and solver-free
    m.creases.KPassive = new Float32Array([2.0]);
    m.creases.restAngle = new Float32Array([0]);
    const theta = new Float32Array([0.5]); // prescribed Δθ from flat

    const fr = computeStructuralFrame(m, theta, 1);
    expect(fr.energyPerCrease[0]).toBeCloseTo(0.25, 6); // ½·2·0.5²
    expect(fr.peakHingeMoment).toBeCloseTo(1.0, 6); //   2·0.5
    expect(fr.actuationForce).toBeNaN(); // no reaction array supplied
  });
});

describe("structural — flat baseline (F2)", () => {
  it("the unfolded net has ~zero strain and energy", () => {
    const { model, solver } = buildFoldScene(STATE);
    const fr = computeStructuralFrame(model, solver.theta, 0);

    expect(fr.maxStrain).toBeLessThan(1e-6);
    expect(fr.totalEnergy).toBeLessThan(1e-6);
    // shapes line up with the model
    expect(fr.strainPerFace.length).toBe(model.faces.count);
    expect(fr.energyPerCrease.length).toBe(model.creases.count);
    expect(fr.stressPerBeam.length).toBe(model.beams.count);
  });

  it("facewiseMeanStrain is zero at rest and non-negative", () => {
    const { model } = buildFoldScene(STATE);
    const zero = new Float32Array(model.beams.count); // all strains 0
    const perFace = facewiseMeanStrain(model, zero);
    expect(perFace.length).toBe(model.faces.count);
    expect(perFace.every((v) => v === 0)).toBe(true);
  });
});

describe("structural — cut weakens the hinge (G1 / DETC Eq 6)", () => {
  it("each valley crease carrying a minor cut has K below the un-cut value", () => {
    const { net, model } = buildFoldScene(STATE);
    const interior = net.edges.filter((e) => e.faces.length >= 2); // same order as model.creases

    let checked = 0;
    for (let i = 0; i < interior.length; i++) {
      const e = interior[i];
      if (e.assignment === "V" && e.cutLength && e.restMm) {
        const uncut = DEFAULT_PARAMS.basePassive * e.rest;
        expect(model.creases.KPassive[i]).toBeGreaterThan(0);
        expect(model.creases.KPassive[i]).toBeLessThan(uncut);
        checked++;
      }
    }
    expect(checked).toBe(6); // one valley crease per molecule (N = 6)
  });

  it("a longer cut ⇒ lower K (monotonic in material thickness T)", () => {
    // thicker sheet → larger r_apex → longer minor cut → weaker hinge.
    const avgRetainedK = (T: number): number => {
      const { net, model } = buildFoldScene(state(T));
      const interior = net.edges.filter((e) => e.faces.length >= 2);
      let sum = 0;
      let n = 0;
      for (let i = 0; i < interior.length; i++) {
        const e = interior[i];
        if (e.assignment === "V" && e.cutLength && e.restMm) {
          sum += model.creases.KPassive[i] / (DEFAULT_PARAMS.basePassive * e.rest); // = (1 − cutRatio)
          n++;
        }
      }
      return sum / n;
    };

    expect(avgRetainedK(4)).toBeLessThan(avgRetainedK(0.5));
  });
});
