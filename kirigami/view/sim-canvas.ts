import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { FoldScene } from "../sim/index.js";
import type { FoldSolver } from "../sim/solver.js";
import { computeFaceNormals, computeThetas } from "../sim/index.js";
import type { FoldMode } from "../sim/index.js";
import { computeStructuralFrame, type StructuralFrame } from "../sim/structural.js";
import { GpuFoldSolver } from "../sim/gpu/gpu-solver.js";

/** Which structural field paints the mesh (the in-browser DETC Figure-8). "none" = plain shading. */
export type FieldMode = "none" | "strain" | "energy" | "stress";

/** Emitted once per animation frame so the modal can drive its readout, legend and feedback loop. */
export interface SimFrameInfo {
  /** Structural state at the current (eased) fold — pure function of the live node positions. */
  structural: StructuralFrame;
  /** The field currently painted (matches `setField`). */
  field: FieldMode;
  /** Value range of the active per-vertex field, for the legend (min..max; both 0 when "none"). */
  range: { min: number; max: number };
  /** True when the monochrome ("hot crease") ramp is active instead of the colour ramp. */
  monochrome: boolean;
}

/**
 * Viridis-style colour ramp (perceptually ordered, colour-blind-friendlier than jet). `t∈[0,1]`
 * → [r,g,b] in 0..1. Used to paint the strain/energy/stress field on the fold.
 */
const VIRIDIS: [number, number, number][] = [
  [0.267, 0.005, 0.329],
  [0.254, 0.265, 0.53],
  [0.128, 0.567, 0.551],
  [0.369, 0.789, 0.383],
  [0.993, 0.906, 0.144],
];
function ramp(t: number, monochrome: boolean): [number, number, number] {
  const u = Math.max(0, Math.min(1, t));
  if (monochrome) {
    // light → dark so the hottest regions read as the darkest ink (B/W-print friendly).
    const g = 1 - 0.9 * u;
    return [g, g, g];
  }
  const seg = u * (VIRIDIS.length - 1);
  const i = Math.min(VIRIDIS.length - 2, Math.floor(seg));
  const f = seg - i;
  const a = VIRIDIS[i];
  const b = VIRIDIS[i + 1];
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}

/**
 * Three.js viewport for the forward kirigami fold (the only module that imports `three`; the sim
 * core stays dependency-free so it runs in Node tests). It renders the FoldNet as lit triangle
 * faces plus mountain/valley/boundary crease lines, and drives the **GPU** bar-and-hinge solver
 * (`GpuFoldSolver`, GPUComputationRenderer — Gershenfeld's GPGPU method), falling back to the
 * CPU `FoldSolver` when WebGL float support is unavailable. `foldPercent` ramps 0→1 so the flat
 * net visibly folds into the pyramid, then keeps stepping to relax.
 *
 * The face/line geometries share the model's own `position` Float32Array as their buffer, so the
 * CPU solver (which mutates it) and the GPU solver (which reads back into it) both feed the
 * render with no extra copy.
 */
const COLOR_FACE = 0xec008b;
const COLOR_MOUNTAIN = 0xff3b30;
const COLOR_VALLEY = 0x1f6feb;
const COLOR_BOUNDARY = 0x888888;
const COLOR_CUT = 0x000000; // kirigami cuts (apex-hole rim + molecule dart mouths)

const STEPS_PER_FRAME = 40;
/** Per-frame easing of the applied fold toward the slider target (smooth scrub + intro). */
const FOLD_EASE = 0.05;

export class SimCanvas {
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly controls: OrbitControls;
  private readonly group = new THREE.Group();

  private fold: FoldScene | null = null;
  private gpu: GpuFoldSolver | null = null;
  private cpu: FoldSolver | null = null;
  private geo: THREE.BufferGeometry | null = null;
  private posAttr: THREE.BufferAttribute | null = null;
  private colorAttr: THREE.BufferAttribute | null = null;
  private faceMat: THREE.MeshStandardMaterial | null = null;
  /** Persistent unwrapped per-crease fold angle (recomputed each frame; backend-agnostic). */
  private theta: Float32Array | null = null;
  /** Scratch per-node field value + incident-element count, reused each frame. */
  private vertexScalar: Float32Array | null = null;
  private vertexCount: Float32Array | null = null;
  private field: FieldMode = "none";
  private monochrome = false;
  /** Fold mode of the loaded scene; actuated mode runs on the CPU solver so F_act can be read. */
  private mode: FoldMode = "guided";
  private readonly frameCallbacks: ((info: SimFrameInfo) => void)[] = [];
  /** Eased fold value actually fed to the solver each frame (0 = flat, 1 = fully folded). */
  private foldPercent = 0;
  /** Slider-controlled fold target the eased value chases. */
  private targetFold = 1;
  private running = false;

  constructor(container: HTMLElement) {
    const w = container.clientWidth || 480;
    const h = container.clientHeight || 360;

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setSize(w, h);
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.setClearColor(0xf4f4f6, 1);
    container.appendChild(this.renderer.domElement);

    this.scene.background = new THREE.Color(0xf4f4f6);
    this.camera = new THREE.PerspectiveCamera(50, w / h, 0.5, 20000);
    this.camera.position.set(260, -260, 220);
    this.camera.up.set(0, 0, 1); // z-up to match the model's vertical apex axis

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;

    this.scene.add(new THREE.AmbientLight(0xffffff, 0.65));
    const keyLight = new THREE.DirectionalLight(0xffffff, 0.9);
    keyLight.position.set(1, -1, 2);
    this.scene.add(keyLight);
    const fillLight = new THREE.DirectionalLight(0xffffff, 0.35);
    fillLight.position.set(-1, 1, 0.5);
    this.scene.add(fillLight);
    this.scene.add(this.group);

    this.loop = this.loop.bind(this);
  }

  /**
   * Load a fold scene: build render meshes, pick the solver backend, reset fold. In **actuated**
   * mode we force the CPU `FoldSolver` (which captures the anchor reaction → finite F_act); guided
   * mode prefers the fast GPU path.
   */
  setScene(scene: FoldScene, mode: FoldMode = "guided"): void {
    this.disposeGeo();
    this.fold = scene;
    this.mode = mode;
    const { net, model } = scene;

    this.posAttr = new THREE.BufferAttribute(model.position, 3);
    this.posAttr.setUsage(THREE.DynamicDrawUsage);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", this.posAttr);
    // Per-vertex colour buffer for the structural field overlay (init white = no tint).
    this.colorAttr = new THREE.BufferAttribute(new Float32Array(3 * model.numNodes).fill(1), 3);
    this.colorAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute("color", this.colorAttr);
    geo.setIndex(net.faces.flat());
    geo.computeVertexNormals();
    this.geo = geo;

    const faceMat = new THREE.MeshStandardMaterial({
      color: COLOR_FACE,
      side: THREE.DoubleSide,
      flatShading: true,
      metalness: 0.0,
      roughness: 0.75,
      vertexColors: this.field !== "none",
    });
    if (this.field !== "none") faceMat.color.setRGB(1, 1, 1); // let vertex colours show pure
    this.faceMat = faceMat;
    this.group.add(new THREE.Mesh(geo, faceMat));

    // per-frame mechanics scratch (recomputed from positions each frame, both backends)
    this.theta = new Float32Array(model.creases.count);
    this.vertexScalar = new Float32Array(model.numNodes);
    this.vertexCount = new Float32Array(model.numNodes);

    // crease/cut lines coloured by assignment (facets hidden); all share the live position buffer
    const byKind: Record<string, number[]> = { M: [], V: [], B: [], C: [] };
    for (const e of net.edges) {
      if (e.assignment === "F") continue;
      byKind[e.assignment]?.push(e.a, e.b);
    }
    const colors: Record<string, number> = {
      M: COLOR_MOUNTAIN,
      V: COLOR_VALLEY,
      B: COLOR_BOUNDARY,
      C: COLOR_CUT,
    };
    const widths: Record<string, number> = { M: 1, V: 1, B: 1, C: 2 };
    for (const kind of ["B", "M", "V", "C"]) {
      const idx = byKind[kind];
      if (!idx || idx.length === 0) continue;
      const lg = new THREE.BufferGeometry();
      lg.setAttribute("position", this.posAttr);
      lg.setIndex(idx);
      this.group.add(
        new THREE.LineSegments(
          lg,
          new THREE.LineBasicMaterial({ color: colors[kind], linewidth: widths[kind] }),
        ),
      );
    }

    // solver backend: actuated mode runs on the CPU solver so the anchor reaction (F_act) is
    // captured; guided mode prefers the fast GPU path, with the CPU solver as fallback.
    this.gpu = mode === "actuated" ? null : GpuFoldSolver.create(model, this.renderer);
    this.cpu = this.gpu ? null : scene.solver;
    this.foldPercent = 0; // ease up from flat toward the current slider target

    // frame the model in view
    const reach = Math.max(net.meta.s, net.meta.H, 1) * 2.4;
    this.camera.position.set(reach, -reach, reach * 0.85);
    this.controls.target.set(0, 0, net.meta.H * 0.2);
    this.controls.update();
  }

  /** Active solver backend, for status display. */
  backend(): "gpu" | "cpu" | "none" {
    return this.gpu ? "gpu" : this.cpu ? "cpu" : "none";
  }

  /** Set the fold target (0..1); the view eases the applied fold toward it (smooth scrub). */
  setFoldPercent(p: number): void {
    this.targetFold = Math.min(1, Math.max(0, p));
  }

  /** Current fold target (0..1). */
  getFoldPercent(): number {
    return this.targetFold;
  }

  /** Choose the structural field painted on the mesh (DETC Figure-8); "none" restores plain shading. */
  setField(field: FieldMode): void {
    this.field = field;
    if (!this.faceMat) return;
    const on = field !== "none";
    this.faceMat.vertexColors = on;
    this.faceMat.color.setHex(on ? 0xffffff : COLOR_FACE);
    this.faceMat.needsUpdate = true;
  }

  /** Toggle the monochrome ("hot crease") ramp for B/W-friendly display. */
  setMonochrome(on: boolean): void {
    this.monochrome = on;
  }

  /** Register a per-frame callback receiving the latest structural state, field and legend range. */
  onFrame(cb: (info: SimFrameInfo) => void): void {
    this.frameCallbacks.push(cb);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    requestAnimationFrame(this.loop);
  }

  stop(): void {
    this.running = false;
  }

  dispose(): void {
    this.stop();
    this.disposeGeo();
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  private advance(): void {
    if (!this.fold) return;
    // ease the applied fold toward the slider target so the intro and scrubbing stay smooth
    this.foldPercent += (this.targetFold - this.foldPercent) * FOLD_EASE;
    const foldPercent = this.foldPercent;
    if (this.gpu) {
      this.gpu.foldPercent = foldPercent;
      this.gpu.step(STEPS_PER_FRAME);
      this.gpu.readInto(this.fold.model);
    } else if (this.cpu) {
      this.cpu.foldPercent = foldPercent;
      for (let i = 0; i < STEPS_PER_FRAME; i++) this.cpu.step();
    }
    if (this.posAttr) this.posAttr.needsUpdate = true;
    this.geo?.computeVertexNormals();
    this.refreshMechanics(foldPercent);
  }

  /**
   * Post-pass after the solver step (plan §3.1): recompute the structural state from the live node
   * positions (so it works for the GPU backend too, which only syncs positions back), paint the
   * selected field on the mesh, and emit a frame to listeners. Pure read of `model.position`.
   */
  private refreshMechanics(foldPercent: number): void {
    if (!this.fold || !this.theta) return;
    const m = this.fold.model;
    computeFaceNormals(m);
    computeThetas(m, this.theta);
    // In actuated mode the CPU solver captures the anchor reaction each step → finite F_act.
    const reaction = this.mode === "actuated" && this.cpu ? this.cpu.reaction : undefined;
    const structural = computeStructuralFrame(m, this.theta, foldPercent, reaction);
    const range = this.field === "none" ? { min: 0, max: 0 } : this.paintField(structural);
    if (this.frameCallbacks.length) {
      const info: SimFrameInfo = { structural, field: this.field, range, monochrome: this.monochrome };
      for (const cb of this.frameCallbacks) cb(info);
    }
  }

  /**
   * Splat the active field onto per-vertex colours and return its value range (for the legend).
   * Each per-element scalar is averaged onto its incident nodes: faces→strain, beams→|stress|,
   * creases→energy (spread over the crease's 4 nodes). All three fields are non-negative, so the
   * ramp runs 0→max.
   */
  private paintField(s: StructuralFrame): { min: number; max: number } {
    const m = this.fold!.model;
    const val = this.vertexScalar!;
    const cnt = this.vertexCount!;
    val.fill(0);
    cnt.fill(0);

    const add = (node: number, x: number): void => {
      val[node] += x;
      cnt[node] += 1;
    };
    if (this.field === "strain") {
      for (let f = 0; f < m.faces.count; f++) {
        const v = s.strainPerFace[f];
        add(m.faces.a[f], v);
        add(m.faces.b[f], v);
        add(m.faces.c[f], v);
      }
    } else if (this.field === "stress") {
      for (let i = 0; i < m.beams.count; i++) {
        const v = Math.abs(s.stressPerBeam[i]);
        add(m.beams.n0[i], v);
        add(m.beams.n1[i], v);
      }
    } else {
      // energy → colour the four nodes of each crease (wings + crease edge)
      for (let i = 0; i < m.creases.count; i++) {
        const v = s.energyPerCrease[i];
        add(m.creases.n1[i], v);
        add(m.creases.n2[i], v);
        add(m.creases.n3[i], v);
        add(m.creases.n4[i], v);
      }
    }

    let max = 0;
    for (let n = 0; n < m.numNodes; n++) {
      const avg = cnt[n] > 0 ? val[n] / cnt[n] : 0;
      val[n] = avg;
      if (avg > max) max = avg;
    }

    const colors = this.colorAttr!;
    const arr = colors.array as Float32Array;
    const inv = max > 1e-12 ? 1 / max : 0;
    for (let n = 0; n < m.numNodes; n++) {
      const [r, g, b] = ramp(val[n] * inv, this.monochrome);
      arr[3 * n] = r;
      arr[3 * n + 1] = g;
      arr[3 * n + 2] = b;
    }
    colors.needsUpdate = true;
    return { min: 0, max };
  }

  private loop(): void {
    if (!this.running) return;
    this.advance();
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
    requestAnimationFrame(this.loop);
  }

  private disposeGeo(): void {
    this.group.clear();
    this.geo?.dispose();
    this.geo = null;
    this.posAttr = null;
    this.colorAttr = null;
    this.faceMat = null;
    this.theta = null;
    this.vertexScalar = null;
    this.vertexCount = null;
    this.gpu = null;
    this.cpu = null;
  }
}
