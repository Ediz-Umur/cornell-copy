import type { KirigamiState } from "../model/types.js";
import { buildFoldScene, classifyActuation } from "../sim/index.js";
import type { FoldMode } from "../sim/index.js";
import type { ForwardMetrics } from "../controller/kirigami-controller.js";
import type { SimCanvas, FieldMode, SimFrameInfo } from "./sim-canvas.js";

/** Returns the current model state when the simulation opens; null when inputs are invalid. */
export type SimStateProvider = () => KirigamiState | null;

/** Receives forward-process mechanics so the planner can close the DETC Fig. 6 loop (G4). */
export type ForwardMetricsSink = (metrics: ForwardMetrics | null) => void;

/** Push the forward metrics back to the planner at most this often (ms) — the panel re-renders. */
const METRICS_PUSH_MS = 400;

/** Indices of the highest-energy creases (the cut-length levers, plan §4.5), strongest first. */
function hotCreases(energyPerCrease: Float32Array, limit = 3): number[] {
  let max = 0;
  for (let i = 0; i < energyPerCrease.length; i++) max = Math.max(max, energyPerCrease[i]);
  if (max <= 0) return [];
  const idx = Array.from(energyPerCrease.keys()).filter((i) => energyPerCrease[i] > 0.25 * max);
  idx.sort((a, b) => energyPerCrease[b] - energyPerCrease[a]);
  return idx.slice(0, limit);
}

/**
 * "3D Sim" trigger + modal hosting the Three.js fold simulation (`SimCanvas`). Opening builds a
 * fold world from the current state and starts the solver; closing stops the loop (the WebGL
 * context is kept and reused). "Reset fold" rebuilds the world from the latest state.
 *
 * The canvas is constructed lazily on first open, after the overlay is shown, so its mount has
 * layout (non-zero size) when Three.js reads the dimensions.
 */
export class SimModal {
  private readonly overlay: HTMLElement;
  private readonly trigger: HTMLButtonElement;
  private readonly mount: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly foldSlider: HTMLInputElement;
  private readonly foldValue: HTMLElement;
  private readonly modeSelect: HTMLSelectElement;
  private readonly fieldSelect: HTMLSelectElement;
  private readonly monoCheck: HTMLInputElement;
  private readonly roEnergy: HTMLElement;
  private readonly roForce: HTMLElement;
  private readonly roStrain: HTMLElement;
  private readonly roActuator: HTMLElement;
  private readonly legendEl: HTMLElement;
  private readonly legendLabel: HTMLElement;
  private readonly legendMax: HTMLElement;
  private provider: SimStateProvider | null = null;
  private metricsSink: ForwardMetricsSink | null = null;
  private canvas: SimCanvas | null = null;
  private frameWired = false;
  /** Throttle gate (performance.now() ms) for pushing metrics back to the planner. */
  private lastMetricsPush = 0;

  constructor() {
    this.trigger = document.createElement("button");
    this.trigger.type = "button";
    this.trigger.className = "sim-trigger";
    this.trigger.textContent = "3D Sim";
    this.trigger.addEventListener("click", () => {
      this.open().catch((err) => {
        this.statusEl.textContent = "Failed to load the 3D viewer.";
        console.error(err);
      });
    });

    this.overlay = document.createElement("div");
    this.overlay.className = "sim-overlay";
    this.overlay.hidden = true;
    this.overlay.innerHTML = `
      <div class="sim-modal" role="dialog" aria-modal="true" aria-label="3D fold simulation">
        <header class="sim-modal-header">
          <span class="sim-modal-title">3D fold simulation</span>
          <button type="button" class="sim-modal-close" aria-label="Close">×</button>
        </header>
        <div class="sim-modal-body">
          <div class="sim-canvas-mount"></div>
        </div>
        <footer class="sim-modal-footer">
          <span class="sim-status"></span>
          <label class="sim-mode">Mode
            <select class="sim-mode-select">
              <option value="guided">Guided (fast)</option>
              <option value="actuated">Actuated (mechanics)</option>
            </select>
          </label>
          <label class="sim-field">Field
            <select class="sim-field-select">
              <option value="none">None</option>
              <option value="strain">Strain (faces)</option>
              <option value="energy">Energy (creases)</option>
              <option value="stress">Stress (bars)</option>
            </select>
          </label>
          <label class="sim-mono"><input type="checkbox" class="sim-mono-check" /> B/W</label>
          <label class="sim-fold-control">
            Fold <span class="sim-fold-value">100%</span>
            <input type="range" class="sim-fold-slider" min="0" max="100" step="1" value="100" />
          </label>
          <div class="sim-readout" title="Relative units until a real modulus is supplied (plan §4.6)">
            <span class="ro-energy">E —</span>
            <span class="ro-force">F —</span>
            <span class="ro-strain">εmax —</span>
            <span class="ro-actuator">actuator —</span>
          </div>
          <div class="sim-legend" hidden>
            <span class="legend-label">strain</span>
            <span class="legend-bar"></span>
            <span class="legend-min">0</span><span class="legend-max">—</span>
          </div>
          <button type="button" class="sim-reset-btn">Reset fold</button>
        </footer>
      </div>
    `;
    document.body.appendChild(this.overlay);
    this.mount = this.overlay.querySelector(".sim-canvas-mount")!;
    this.statusEl = this.overlay.querySelector(".sim-status")!;
    this.foldSlider = this.overlay.querySelector(".sim-fold-slider")!;
    this.foldValue = this.overlay.querySelector(".sim-fold-value")!;
    this.modeSelect = this.overlay.querySelector(".sim-mode-select")!;
    this.fieldSelect = this.overlay.querySelector(".sim-field-select")!;
    this.monoCheck = this.overlay.querySelector(".sim-mono-check")!;
    this.roEnergy = this.overlay.querySelector(".ro-energy")!;
    this.roForce = this.overlay.querySelector(".ro-force")!;
    this.roStrain = this.overlay.querySelector(".ro-strain")!;
    this.roActuator = this.overlay.querySelector(".ro-actuator")!;
    this.legendEl = this.overlay.querySelector(".sim-legend")!;
    this.legendLabel = this.overlay.querySelector(".legend-label")!;
    this.legendMax = this.overlay.querySelector(".legend-max")!;

    this.foldSlider.addEventListener("input", () => this.applyFold());
    // Changing the mode rebuilds the world (guided vs actuated solver); field/mono apply live.
    this.modeSelect.addEventListener("change", () => this.loadWorld());
    this.fieldSelect.addEventListener("change", () => this.applyFieldControls());
    this.monoCheck.addEventListener("change", () => this.applyFieldControls());

    this.overlay
      .querySelector(".sim-modal-close")!
      .addEventListener("click", () => this.close());
    this.overlay
      .querySelector(".sim-reset-btn")!
      .addEventListener("click", () => this.loadWorld());
    this.overlay.addEventListener("click", (e) => {
      if (e.target === this.overlay) this.close();
    });
    document.addEventListener("keydown", (e) => {
      if (!this.overlay.hidden && e.key === "Escape") this.close();
    });
  }

  /** Mount the "3D Sim" trigger button into a container. */
  mountTrigger(container: HTMLElement): void {
    container.appendChild(this.trigger);
  }

  /** Supply the current model state; called each time the simulation opens or resets. */
  setProvider(provider: SimStateProvider): void {
    this.provider = provider;
  }

  /** Supply the sink that feeds forward mechanics back into the planner (DETC Fig. 6 loop, G4). */
  setMetricsSink(sink: ForwardMetricsSink): void {
    this.metricsSink = sink;
  }

  async open(): Promise<void> {
    this.overlay.hidden = false;
    // Lazy-load Three.js (and the canvas) only on first open, so it stays out of the
    // initial app bundle. Construct after the overlay is shown so the mount has layout.
    if (!this.canvas) {
      this.statusEl.textContent = "Loading 3D viewer…";
      const { SimCanvas } = await import("./sim-canvas.js");
      if (this.overlay.hidden) return; // user closed before it finished loading
      this.canvas = new SimCanvas(this.mount);
    }
    this.loadWorld();
  }

  close(): void {
    this.overlay.hidden = true;
    this.canvas?.stop();
    this.metricsSink?.(null); // clear the planner's fold-feedback row when the sim is dismissed
  }

  private loadWorld(): void {
    const state = this.provider?.() ?? null;
    if (!state) {
      this.statusEl.textContent =
        "Inputs are invalid — adjust the parameters, then reopen.";
      this.canvas?.stop();
      return;
    }
    if (!this.canvas) return;

    // Wire the per-frame mechanics callback once; it drives the readout, legend and feedback loop.
    if (!this.frameWired) {
      this.canvas.onFrame((info) => this.onMechanicsFrame(info));
      this.frameWired = true;
    }

    const mode = this.modeSelect.value as FoldMode;
    this.canvas.setScene(buildFoldScene(state, { mode }), mode);
    this.applyFieldControls(); // honour the current field/mono selection for this scene
    this.applyFold(); // honour the slider's current value for this scene
    this.canvas.start();
    const n = Math.round(state.inputs.edgeCount);
    const modeNote =
      mode === "actuated"
        ? "crease-actuated fold; reading required force/energy"
        : "boundary-guided fold (kinematic reference)";
    this.statusEl.textContent = `Folding N=${n} pyramid — apex rises to H=${state.H.toFixed(0)} mm. ${modeNote}. Drag to orbit.`;
  }

  /** Push field/monochrome selections to the canvas and toggle the legend visibility. */
  private applyFieldControls(): void {
    const field = this.fieldSelect.value as FieldMode;
    this.canvas?.setField(field);
    this.canvas?.setMonochrome(this.monoCheck.checked);
    this.legendEl.hidden = field === "none";
    this.legendLabel.textContent = field;
  }

  /**
   * Per-frame: write the mechanics readout (relative units), update the legend, classify the
   * actuator, and throttle-push forward metrics to the planner (DETC Fig. 6 loop, G4).
   */
  private onMechanicsFrame(info: SimFrameInfo): void {
    const s = info.structural;
    const verdict = classifyActuation(s);
    this.roEnergy.textContent = `E ${s.totalEnergy.toFixed(2)} (rel)`;
    this.roForce.textContent = Number.isFinite(s.actuationForce)
      ? `F ${s.actuationForce.toFixed(2)} (rel)`
      : "F — (guided)";
    this.roStrain.textContent = `εmax ${s.maxStrain.toFixed(3)}`;
    this.roActuator.textContent = `actuator: ${verdict.recommended}`;
    this.roActuator.title = verdict.note;

    if (!this.legendEl.hidden) this.legendMax.textContent = info.range.max.toExponential(2);

    if (this.metricsSink) {
      const now = performance.now();
      if (now - this.lastMetricsPush >= METRICS_PUSH_MS) {
        this.lastMetricsPush = now;
        this.metricsSink({
          foldPercent: s.foldPercent,
          maxStrain: s.maxStrain,
          totalEnergy: s.totalEnergy,
          actuationForce: s.actuationForce,
          peakHingeMoment: s.peakHingeMoment,
          recommendedActuator: verdict.recommended,
          hotCreases: hotCreases(s.energyPerCrease),
        });
      }
    }
  }

  /** Push the slider value to the canvas and update the readout. */
  private applyFold(): void {
    const pct = Number(this.foldSlider.value);
    this.foldValue.textContent = `${pct}%`;
    this.canvas?.setFoldPercent(pct / 100);
  }
}
