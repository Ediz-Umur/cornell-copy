import { describe, expect, it } from "vitest";
import { computeState } from "@kirigami/model/index.js";
import {
  buildFoldNet,
  buildModel,
  buildFoldScene,
  setupActuatedFold,
  singleHingeModel,
  FoldSolver,
  measureTheta,
  computeDeltaEpsilon,
  DEFAULT_PARAMS,
  type BarHingeModel,
  type FoldNet,
} from "@kirigami/sim/index.js";
import { accumulateForces, computeFaceNormals, computeThetas } from "@kirigami/sim/forces.js";
import { computeStructuralFrame } from "@kirigami/sim/structural.js";
import { packModel } from "@kirigami/sim/gpu/pack.js";

const STATE = computeState({
  edgeCount: 6,
  edgeLength: 100,
  totalCurvature: 100,
  materialThickness: 1,
});

describe("FoldNet topology", () => {
  it("builds a connected mesh with the kirigami cut structure", () => {
    const net = buildFoldNet(STATE);
    const N = 6;
    // 1 lateral triangle per polygon (anchored at the midpoint tip) + 6 molecule tris per
    // molecule = N + 6N = 7N faces. The single inner node per polygon keeps the integrator
    // stable as all N tips converge at the apex (no load-bearing inner edge to resist).
    expect(net.faces.length).toBe(7 * N);
    // every vertex is referenced by some face
    const used = new Set<number>();
    for (const f of net.faces) f.forEach((v) => used.add(v));
    expect(used.size).toBe(net.vertices.length);
    // the apex tips are DISTINCT nodes (major cut keeps them separate = kirigami, not a cone point)
    expect(net.tips.length).toBe(N);
    expect(new Set(net.tips).size).toBe(N);
  });

  it("classifies creases and cuts: mountains, valleys, minor cuts + major-cut rim", () => {
    const net = buildFoldNet(STATE);
    const count = (a: string) => net.edges.filter((e) => e.assignment === a).length;
    expect(count("V")).toBe(6); // one valley per molecule
    expect(count("M")).toBe(12); // two slants per molecule (shared with the polygons)
    expect(count("B")).toBeGreaterThan(0); // free boundary edges (base perimeter)
    // cuts: 2 minor cuts per molecule (12) + the major-cut hole rim → all "C", carrying no crease
    expect(count("C")).toBeGreaterThanOrEqual(12);
    for (const e of net.edges) {
      if (e.assignment === "C") expect(e.faces.length).toBe(1); // cuts are free boundaries
    }
  });

  it("the molecule tucks via its minor cuts — guided fold stays near-isometric", () => {
    // With the minor cuts opening the molecule dart, the guided fold to the goal mesh tucks the
    // excess material instead of stretching it: mean bar strain stays small (the kirigami premise).
    const { model, solver } = buildFoldScene(STATE);
    solver.solve(16000, 1);
    let s = 0;
    for (let i = 0; i < model.beams.count; i++) {
      const a = model.beams.n0[i];
      const b = model.beams.n1[i];
      const l = Math.hypot(
        model.position[3 * a] - model.position[3 * b],
        model.position[3 * a + 1] - model.position[3 * b + 1],
        model.position[3 * a + 2] - model.position[3 * b + 2],
      );
      s += Math.abs(l / model.beams.rest[i] - 1);
    }
    expect(s / model.beams.count).toBeLessThan(0.1);
  });
});

describe("bar-and-hinge model", () => {
  it("maps edges→beams with k_axial = EA/l0 and interior edges→creases", () => {
    const net = buildFoldNet(STATE);
    const model = buildModel(net);
    expect(model.beams.count).toBe(net.edges.length);
    const interior = net.edges.filter((e) => e.faces.length >= 2).length;
    expect(model.creases.count).toBe(interior);
    // k_axial = EA / l0
    expect(model.beams.k[0]).toBeCloseTo(DEFAULT_PARAMS.EA / model.beams.rest[0], 6);
  });

  it("kirigami coupling: a cut ligament loss softens the hinge (DETC Eq 6)", () => {
    const net = buildFoldNet(STATE);
    const full = buildModel(net);
    const halfCut = buildModel(net, DEFAULT_PARAMS, (e) => (e.assignment === "V" ? 0.5 : 0));
    // find a valley crease index and compare stiffness
    const interior = net.edges.filter((e) => e.faces.length >= 2);
    const vi = interior.findIndex((e) => e.assignment === "V");
    expect(vi).toBeGreaterThanOrEqual(0);
    expect(halfCut.creases.k[vi]).toBeCloseTo(0.5 * full.creases.k[vi], 6);
  });
});

describe("GPU packing (data layout for the shaders)", () => {
  it("packs node/beam/crease/face incidence consistently with the model", () => {
    const net = buildFoldNet(STATE);
    const model = buildModel(net);
    const p = packModel(model, model.params.zeta);

    // node texture holds all nodes
    expect(p.dim[0] * p.dim[1]).toBeGreaterThanOrEqual(model.numNodes);
    // each beam contributes 2 incidence entries (one per endpoint)
    let beamEntries = 0;
    for (let i = 0; i < model.numNodes; i++) beamEntries += p.nodeMeta[4 * i + 1];
    expect(beamEntries).toBe(2 * model.beams.count);
    // each crease contributes 4 incidence entries (n1..n4)
    let creaseEntries = 0;
    for (let i = 0; i < model.numNodes; i++) creaseEntries += p.nodeMeta[4 * i + 3];
    expect(creaseEntries).toBe(4 * model.creases.count);
    // each face contributes 3 incidence entries (a,b,c)
    let faceEntries = 0;
    for (let i = 0; i < model.numNodes; i++) faceEntries += p.nodeMeta2[4 * i + 1];
    expect(faceEntries).toBe(3 * model.faces.count);
    // crease params carry the kirigami-coupled stiffness + target
    expect(p.creaseParams[0]).toBeCloseTo(model.creases.k[0], 6);
    expect(p.creaseParams[1]).toBeCloseTo(model.creases.targetTheta[0], 6);
  });
});

describe("crease force (Gershenfeld §2.3–2.6) — single hinge", () => {
  it("folds a two-triangle hinge to its target dihedral angle", () => {
    const target = 1.2; // rad
    const model = singleHingeModel(target);
    // pin the crease edge (0,1) and one wing (2); the other wing (3) folds up
    model.fixed[0] = 1;
    model.fixed[1] = 1;
    model.fixed[2] = 1;
    const solver = new FoldSolver(model);
    solver.foldPercent = 1;
    solver.solve(4000, 1);

    const theta = measureTheta(model, 0, 1, 0, 1);
    expect(Math.abs(theta)).toBeCloseTo(Math.abs(target), 1); // within ~0.05 rad
  });
});

describe("full-net forward fold (DETC forward process → goal mesh)", () => {
  it("folds the flat net crisply into the designed pyramid: apex closes, height = H, low strain", () => {
    const { net, model, solver } = buildFoldScene(STATE);
    solver.solve(16000, 1);

    // no NaNs
    for (let i = 0; i < model.position.length; i++) {
      expect(Number.isFinite(model.position[i])).toBe(true);
    }

    const meanZ = (ids: number[]) => ids.reduce((a, i) => a + model.position[3 * i + 2], 0) / ids.length;
    const meanR = (ids: number[]) =>
      ids.reduce((a, i) => a + Math.hypot(model.position[3 * i], model.position[3 * i + 1]), 0) / ids.length;

    // apex tips driven to the axis (major cut closes — kirigami apex), base spread to radius R
    expect(meanR(net.tips)).toBeLessThan(0.05 * net.meta.R);
    expect(meanR(net.base)).toBeCloseTo(net.meta.R, 1);

    // cone height = the designed apex altitude H (normalized as net.meta.H = STATE.H · scale)
    const height = Math.abs(meanZ(net.base) - meanZ(net.tips));
    expect(height).toBeCloseTo(net.meta.H, 1);

    // near-isometric: the molecules tuck via their cuts, so mean bar strain is small
    let strain = 0;
    for (let i = 0; i < model.beams.count; i++) {
      const a = model.beams.n0[i];
      const b = model.beams.n1[i];
      const l = Math.hypot(
        model.position[3 * a] - model.position[3 * b],
        model.position[3 * a + 1] - model.position[3 * b + 1],
        model.position[3 * a + 2] - model.position[3 * b + 2],
      );
      strain += Math.abs(l / model.beams.rest[i] - 1);
    }
    strain /= model.beams.count;
    expect(strain).toBeLessThan(0.1);

    // molecules tuck INSIDE the pyramid (no node protrudes beyond the cone surface z = H(1−r/R))
    const driven = new Set<number>([
      ...net.tips,
      ...net.basePairs.flat(),
      ...net.valleyOuter,
    ]);
    for (let i = 0; i < model.numNodes; i++) {
      if (driven.has(i)) continue;
      const r = Math.hypot(model.position[3 * i], model.position[3 * i + 1]);
      const zSurface = net.meta.H * (1 - Math.min(1, r / net.meta.R));
      expect(model.position[3 * i + 2]).toBeLessThan(zSurface + 0.05 * net.meta.H);
    }
  });
});

// --- Agent 3 (F4): reaction capture, fold modes, MechanicsFrame history --------------------
//
// The structural reading of the *required actuation force* (DETC §3.2 / Eq 6, G3) comes from the
// anchor reaction captured during force accumulation. These tests pin down (a) that capture, (b)
// the new actuated fold mode vs the existing guided mode, and (c) the per-fold mechanics sampling.

describe("reaction capture (forces.ts, G3)", () => {
  it("copies the pre-zero force on fixed nodes into the reaction buffer; leaves free nodes zero", () => {
    // A folded single hinge: pin the crease edge + one wing so node 3 pulls against the anchors.
    const model = singleHingeModel(1.2);
    model.fixed[0] = 1;
    model.fixed[1] = 1;
    model.fixed[2] = 1;
    const theta = new Float32Array(model.creases.count);
    // Put it part-folded so there is a real restoring force on the pinned nodes.
    model.position[3 * 3 + 2] = 0.3; // lift the free wing out of plane
    computeFaceNormals(model);
    computeThetas(model, theta);

    const reaction = new Float32Array(3 * model.numNodes);
    accumulateForces(model, theta, 1, reaction);

    // fixed nodes carry a captured reaction; their own force is zeroed for the integrator.
    let anchorMag = 0;
    for (const i of [0, 1, 2]) {
      anchorMag += Math.hypot(reaction[3 * i], reaction[3 * i + 1], reaction[3 * i + 2]);
      expect(model.force[3 * i]).toBe(0);
      expect(model.force[3 * i + 1]).toBe(0);
      expect(model.force[3 * i + 2]).toBe(0);
    }
    expect(anchorMag).toBeGreaterThan(0); // the anchors really are loaded
    // the free node (3) is not a constraint, so its reaction entry stays zero.
    expect(reaction[3 * 3]).toBe(0);
    expect(reaction[3 * 3 + 1]).toBe(0);
    expect(reaction[3 * 3 + 2]).toBe(0);
  });

  it("accumulateForces still runs without a reaction buffer (backward compatible)", () => {
    const model = singleHingeModel(1.0);
    const theta = new Float32Array(model.creases.count);
    computeFaceNormals(model);
    computeThetas(model, theta);
    expect(() => accumulateForces(model, theta, 1)).not.toThrow();
  });
});

describe("setupActuatedFold (build.ts, G3)", () => {
  it("anchors a minimal base frame and drives no node", () => {
    const net = buildFoldNet(STATE);
    const model = buildModel(net);
    setupActuatedFold(model, net);
    // exactly the anchor frame is fixed (one base edge + a third base node = 3 nodes), none driven.
    let nFixed = 0;
    for (let i = 0; i < model.numNodes; i++) nFixed += model.fixed[i];
    expect(nFixed).toBe(3);
    expect(model.driven.some((d) => d !== 0)).toBe(false);
  });
});

describe("fold modes (F4): guided vs actuated", () => {
  it("guided mode drives the boundary and reports NO actuation force (F_act = NaN)", () => {
    const { model, solver } = buildFoldScene(STATE, { mode: "guided" });
    expect(model.driven.some((d) => d !== 0)).toBe(true); // boundary is kinematically driven
    solver.solve(4000, 1);
    const de = computeDeltaEpsilon(model);
    const frame = solver.sample(de);
    // a driven node's constraint force is the kinematic drive, not an actuation reaction.
    expect(frame.structural.actuationForce).toBeNaN();
    expect(solver.history.length).toBe(1);
    expect(frame.kinematic.gammaPerCrease.length).toBe(model.creases.count);
  });

  it("actuated mode folds force-driven and reports a finite, positive actuation force", () => {
    const { net, model, solver } = buildFoldScene(STATE, { mode: "actuated" });
    expect(model.driven.some((d) => d !== 0)).toBe(false); // nothing kinematically imposed
    solver.solve(16000, 1); // fold under the crease actuators
    solver.solve(4000, 1); //  hold + relax toward equilibrium (Appendix G)

    // no NaNs leaked into the geometry
    for (let i = 0; i < model.position.length; i++) expect(Number.isFinite(model.position[i])).toBe(true);

    const de = computeDeltaEpsilon(model);
    const frame = solver.sample(de);

    // The genuine cost of folding: a finite, strictly positive required actuation force (G3).
    expect(Number.isFinite(frame.structural.actuationForce)).toBe(true);
    expect(frame.structural.actuationForce).toBeGreaterThan(0);
    expect(frame.structural.totalEnergy).toBeGreaterThan(0);

    // The fold actually happens: the apex rises substantially out of the flat plane.
    const meanZ = (ids: number[]) => ids.reduce((a, i) => a + model.position[3 * i + 2], 0) / ids.length;
    const apexRise = Math.abs(meanZ(net.base) - meanZ(net.tips));
    expect(apexRise).toBeGreaterThan(0.5 * net.meta.H);

    // NOTE (Risk §10): with only a minimal anchor and no driven boundary, the actuated fold does
    // NOT reach the *designed* cone — the base flares and bar strain is large (it crumples). The
    // actuated mode is the paper-faithful *mechanics probe* (force/strain/energy), not a shape
    // generator; use guided mode for the crisp shape and actuated for the F_act/strain read-out.
  });

  it("mode is selectable; default is guided (backward compatible single-arg call)", () => {
    const def = buildFoldScene(STATE); // no opts → guided
    expect(def.model.driven.some((d) => d !== 0)).toBe(true);
  });
});

describe("MechanicsFrame history (F4)", () => {
  it("accumulates one frame per sample with paired kinematic + structural read-outs", () => {
    const { model, solver } = buildFoldScene(STATE, { mode: "guided" });
    const de = computeDeltaEpsilon(model);
    for (const fp of [0.25, 0.5, 1.0]) {
      solver.solve(3000, fp);
      solver.sample(de);
    }
    expect(solver.history.length).toBe(3);
    expect(solver.history.map((f) => f.kinematic.foldPercent)).toEqual([0.25, 0.5, 1.0]);
    // structural and kinematic read-outs are paired and shaped to the model.
    for (const f of solver.history) {
      expect(f.structural.strainPerFace.length).toBe(model.faces.count);
      expect(f.kinematic.gammaPerCrease.length).toBe(model.creases.count);
      expect(Number.isFinite(f.kinematic.apexDefectResidual)).toBe(true);
    }
  });
});

// --- Agent 3 (apex-symmetry fix): per-step orbit projection in the guided solve ------------------
//
// The apex-hub rings (net.apexHub, three N-fold orbits) are symmetric in the flat net but, left free,
// the explicit solver settles them into one asymmetric basin — a real ~36–38% apex-strain spread
// across wedges (computed, not a rendering artifact). The fix keeps the hub FREE and projects each
// orbit onto its N-fold symmetric subspace every few steps (FoldSolver.projectOrbit), removing only
// the asymmetric component so it stays near-isometric. Guided mode only; reversible via DRIVE_APEX_HUB
// (overridable per-call by `driveApexHub`). A static drive of the hub symmetrises but over-strains —
// and a partial static pin even *worsens* a co-radial ring — so projection is the correct fix.

/**
 * Worst within-cluster relative strain spread over the innermost (apex) rotational clusters. Faces
 * are grouped by the FULL flat-net (radius, angle mod 2π/N) signature, so co-radial-but-distinct
 * apex face-types form SEPARATE clusters (a coarse-rounded signature would alias them and hide an
 * asymmetric ring). Mirrors Agent 1's `apexStrainSpread` in structural.test.ts.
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
    let cl = clusters.get(key);
    if (!cl) clusters.set(key, (cl = { fs: [], r }));
    cl.fs.push(f);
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
    const a = m.beams.n0[i];
    const b = m.beams.n1[i];
    const l = Math.hypot(
      m.position[3 * a] - m.position[3 * b],
      m.position[3 * a + 1] - m.position[3 * b + 1],
      m.position[3 * a + 2] - m.position[3 * b + 2],
    );
    s += Math.abs(l / m.beams.rest[i] - 1);
  }
  return s / m.beams.count;
}

const meanZsim = (m: BarHingeModel, ids: number[]) =>
  ids.reduce((a, i) => a + m.position[3 * i + 2], 0) / ids.length;
const meanRsim = (m: BarHingeModel, ids: number[]) =>
  ids.reduce((a, i) => a + Math.hypot(m.position[3 * i], m.position[3 * i + 1]), 0) / ids.length;

for (const N of [6, 8]) {
  describe(`apex-symmetry fix (guided projection, N=${N})`, () => {
    const st = computeState({ edgeCount: N, edgeLength: 100, totalCurvature: 100, materialThickness: 1 });

    it("orbit projection collapses the apex strain asymmetry (free ≫ projected)", () => {
      const free = buildFoldScene(st, { driveApexHub: false });
      free.solver.solve(16000, 1);
      const freeSpread = apexStrainSpread(
        free.net,
        computeStructuralFrame(free.model, free.solver.theta, 1).strainPerFace,
      );

      const fixed = buildFoldScene(st); // default: projection on
      fixed.solver.solve(16000, 1);
      const fixedSpread = apexStrainSpread(
        fixed.net,
        computeStructuralFrame(fixed.model, fixed.solver.theta, 1).strainPerFace,
      );

      expect(freeSpread).toBeGreaterThan(0.2); // the documented ~36–38% asymmetry
      expect(fixedSpread).toBeLessThanOrEqual(0.06); // acceptance ≤ 6% (projection → ~0%)
    });

    it("stays near-isometric: mean bar strain not materially worse than the free-hub baseline", () => {
      const free = buildFoldScene(st, { driveApexHub: false });
      free.solver.solve(16000, 1);
      const fixed = buildFoldScene(st);
      fixed.solver.solve(16000, 1);
      expect(meanBeamStrain(fixed.model)).toBeLessThan(meanBeamStrain(free.model) + 0.02);
    });

    it("preserves the cone shape: tip height ≈ H and base radius ≈ R within 1%", () => {
      const { net, model, solver } = buildFoldScene(st);
      solver.solve(16000, 1);
      const tipH = Math.abs(meanZsim(model, net.base) - meanZsim(model, net.tips));
      const baseR = meanRsim(model, net.base);
      expect(Math.abs(tipH - net.meta.H) / net.meta.H).toBeLessThan(0.01);
      expect(Math.abs(baseR - net.meta.R) / net.meta.R).toBeLessThan(0.01);
    });

    it("is reversible: projection wired only when on; the hub is never kinematically driven", () => {
      const on = buildFoldScene(st);
      const off = buildFoldScene(st, { driveApexHub: false });
      // on ⇒ three N-fold orbits handed to the solver to project …
      expect(on.solver.symmetryOrbits?.length).toBe(3);
      expect(on.solver.symmetryOrbits?.every((o) => o.length === N)).toBe(true);
      // … off ⇒ no projection ⇒ exact pre-fix free-hub output.
      expect(off.solver.symmetryOrbits).toBeUndefined();
      // the hub is projected (free), never kinematically driven, either way.
      expect(on.net.apexHub.every((i) => on.model.driven[i] === 0)).toBe(true);
    });
  });
}
