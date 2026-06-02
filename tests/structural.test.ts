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

import { buildFoldNet } from "@kirigami/sim/index.js";
import type { FoldNet } from "@kirigami/sim/foldnet.js";
import type { BarHingeModel } from "@kirigami/sim/model.js";

/**
 * Worst within-cluster relative strain spread among the innermost (apex) rotational clusters.
 * Faces are grouped by their flat-net (radius, angle mod 2π/N) signature, so each cluster is the
 * N rotational copies of one face-type; a symmetric fold has ~0 spread inside every cluster.
 */
function apexStrainSpread(net: FoldNet, strainPerFace: Float32Array, innerRings = 3): number {
  const tau = (2 * Math.PI) / net.meta.N;
  const clusters = new Map<string, { fs: number[]; r: number }>();
  for (let f = 0; f < net.faces.length; f++) {
    const [a, b, c] = net.faces[f];
    const cx = (net.vertices[a].x + net.vertices[b].x + net.vertices[c].x) / 3;
    const cy = (net.vertices[a].y + net.vertices[b].y + net.vertices[c].y) / 3;
    const r = Math.hypot(cx, cy);
    let ang = Math.atan2(cy, cx) % tau;
    if (ang < 0) ang += tau;
    const key = `${r.toFixed(4)}_${ang.toFixed(3)}`;
    if (!clusters.has(key)) clusters.set(key, { fs: [], r });
    clusters.get(key)!.fs.push(f);
  }
  const rows = [...clusters.values()]
    .filter((cl) => cl.fs.length >= 2)
    .map((cl) => {
      const vals = cl.fs.map((f) => Math.abs(strainPerFace[f]));
      const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
      return { r: cl.r, spread: mean > 1e-9 ? (Math.max(...vals) - Math.min(...vals)) / mean : 0 };
    })
    .sort((p, q) => p.r - q.r);
  return Math.max(...rows.slice(0, innerRings).map((row) => row.spread));
}

function meanBeamStrain(m: BarHingeModel): number {
  let s = 0;
  for (let i = 0; i < m.beams.count; i++) {
    const a = m.beams.n0[i], b = m.beams.n1[i];
    const l = Math.hypot(
      m.position[3 * a] - m.position[3 * b],
      m.position[3 * a + 1] - m.position[3 * b + 1],
      m.position[3 * a + 2] - m.position[3 * b + 2],
    );
    s += Math.abs(l / m.beams.rest[i] - 1);
  }
  return s / m.beams.count;
}

/**
 * Project one rotational orbit (N node ids, wedge k rotated by k·τ) onto the N-fold symmetric
 * subspace: align each node by −k·τ, average, rotate the mean back by +k·τ. Removes the asymmetric
 * component while leaving the orbit's natural radius/height (so it stays near-isometric).
 */
function projectOrbit(m: BarHingeModel, ids: number[], N: number): void {
  const tau = (2 * Math.PI) / N;
  let ax = 0, ay = 0, az = 0;
  for (let k = 0; k < N; k++) {
    const i = ids[k], x = m.position[3 * i], y = m.position[3 * i + 1];
    const c = Math.cos(-k * tau), s = Math.sin(-k * tau);
    ax += x * c - y * s; ay += x * s + y * c; az += m.position[3 * i + 2];
  }
  ax /= N; ay /= N; az /= N;
  for (let k = 0; k < N; k++) {
    const i = ids[k], c = Math.cos(k * tau), s = Math.sin(k * tau);
    m.position[3 * i] = ax * c - ay * s;
    m.position[3 * i + 1] = ax * s + ay * c;
    m.position[3 * i + 2] = az;
    m.velocity[3 * i] = 0; m.velocity[3 * i + 1] = 0; m.velocity[3 * i + 2] = 0;
  }
}

describe("apex hub (foldnet.apexHub) — structure + additivity", () => {
  for (const N of [3, 6, 8]) {
    it(`N=${N}: exposes 3 N-fold-symmetric orbits, ordered innerMid|polyInnerR|polyInnerL`, () => {
      const net = buildFoldNet(
        computeState({ edgeCount: N, edgeLength: 100, totalCurvature: 100, materialThickness: 1 }),
      );
      expect(net.apexHub.length).toBe(3 * N); // three orbits of N
      // within each orbit: equal flat radius + even τ spacing ⇒ symmetric ring
      for (let o = 0; o < 3; o++) {
        const ids = net.apexHub.slice(o * N, o * N + N);
        const radii = ids.map((i) => Math.hypot(net.vertices[i].x, net.vertices[i].y));
        const rMean = radii.reduce((a, v) => a + v, 0) / N;
        expect(rMean).toBeGreaterThan(0);
        for (const r of radii) expect(Math.abs(r - rMean)).toBeLessThan(1e-6 * rMean + 1e-9);
      }
    });
  }

  it("is additive: the free-hub baseline fold stays near-isometric (mean strain < 0.1, N=6)", () => {
    // collecting apexHub must not reorder vertices; the pre-fix guided fold is unchanged.
    const { model, solver } = buildFoldScene(STATE, { driveApexHub: false });
    solver.solve(16000, 1);
    expect(meanBeamStrain(model)).toBeLessThan(0.1);
  });
});

/**
 * The recommended apex-symmetry fix (validated here on `apexHub`; the live integration is the
 * solver-level hand-off to Agent 3). Driving the hub to any *static* goal symmetrises but
 * over-strains; projecting the hub orbits onto the symmetric subspace every few solve steps keeps
 * the hub at its natural radius/height, so it is symmetric AND near-isometric.
 */
describe("apex symmetry via per-step orbit projection (recommended fix)", () => {
  for (const N of [6, 8]) {
    it(`N=${N}: projection → symmetric apex at baseline strain + preserved shape`, () => {
      const s = computeState({ edgeCount: N, edgeLength: 100, totalCurvature: 100, materialThickness: 1 });

      // baseline: free hub (asymmetric)
      const b = buildFoldScene(s, { driveApexHub: false });
      b.solver.solve(16000, 1);
      const bFr = computeStructuralFrame(b.model, b.solver.theta, 1);
      const baseSpread = apexStrainSpread(b.net, bFr.strainPerFace);
      const baseMean = meanBeamStrain(b.model);

      // fixed: free hub + project the three orbits every 5 steps (and once at the end)
      const f = buildFoldScene(s, { driveApexHub: false });
      const orbits = [f.net.apexHub.slice(0, N), f.net.apexHub.slice(N, 2 * N), f.net.apexHub.slice(2 * N, 3 * N)];
      for (let step = 0; step < 16000; step++) {
        f.solver.foldPercent += (1 - f.solver.foldPercent) * 0.004;
        f.solver.step();
        if (step % 5 === 0) for (const o of orbits) projectOrbit(f.model, o, N);
      }
      for (const o of orbits) projectOrbit(f.model, o, N);
      const fFr = computeStructuralFrame(f.model, f.solver.theta, 1);

      // baseline is asymmetric; projection makes it symmetric
      expect(baseSpread).toBeGreaterThan(0.2);
      expect(apexStrainSpread(f.net, fFr.strainPerFace)).toBeLessThanOrEqual(0.06);
      // near-isometric: mean strain not materially worse than the free-hub baseline
      expect(meanBeamStrain(f.model)).toBeLessThan(baseMean + 0.02);
      // shape preserved (tips/base are driven identically in both runs)
      const meanZ = (m: BarHingeModel, ids: number[]) => ids.reduce((a, i) => a + m.position[3 * i + 2], 0) / ids.length;
      const meanR = (m: BarHingeModel, ids: number[]) =>
        ids.reduce((a, i) => a + Math.hypot(m.position[3 * i], m.position[3 * i + 1]), 0) / ids.length;
      const tipH = (m: BarHingeModel, n: FoldNet) => Math.abs(meanZ(m, n.tips) - meanZ(m, n.base));
      expect(Math.abs(tipH(f.model, f.net) - tipH(b.model, b.net)) / tipH(b.model, b.net)).toBeLessThan(0.01);
      expect(Math.abs(meanR(f.model, f.net.base) - meanR(b.model, b.net.base)) / meanR(b.model, b.net.base)).toBeLessThan(0.01);
    });
  }
});
