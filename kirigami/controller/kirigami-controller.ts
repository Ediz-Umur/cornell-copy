import { computeState, defaultInputs } from "../model/geometry.js";
import { evaluateConstraints } from "../model/constraints.js";
import { buildPatternNet } from "../model/pattern.js";
import { buildExportPayload, type ExportPayload } from "../model/svg-export.js";
import { buildFkldDownload, buildFkldFile, type FkldFile } from "../model/fkld-export.js";
import {
  APEX_HEIGHT_ERROR,
  MATERIAL_THICKNESS_ERROR,
  validateInputs,
} from "../model/validation.js";
import type { ConstraintState, KirigamiInputs, KirigamiState } from "../model/types.js";
import { formatAngleDeg, formatMm } from "./formatters.js";
import type {
  InputsPanel,
  InputsPanelDerivedField,
  InputsPanelRenderModel,
} from "../view/inputs-panel.js";
import type { ChecklistView } from "../view/checklist-view.js";
import type { PatternCanvas } from "../view/pattern-canvas.js";
import type { FkldMetadataView } from "../view/fkld-metadata-view.js";

export interface KirigamiControllerOptions {
  inputsPanel: InputsPanel;
  checklistView: ChecklistView;
  patternCanvas: PatternCanvas;
  /** Optional metadata panel sourced from the FKLD object. */
  fkldMetadataView?: FkldMetadataView;
  debounceMs?: number;
}

/**
 * Forward-process mechanics fed back from the 3D sim into the planner (DETC2019-97557 Fig. 6, the
 * reciprocal design loop — plan G4). The sim measures these by folding the structure; the planner
 * surfaces them next to the inputs so a hot fold drives the next design change. Energy/force are
 * **relative** (see `structural.ts` §4.6); strain is the dimensionless, physically meaningful one.
 */
export interface ForwardMetrics {
  /** Fold parameter the metrics were sampled at (0..1). */
  foldPercent: number;
  /** max |membrane strain| over bars — the figure to compare against a material's failure strain. */
  maxStrain: number;
  /** Σ elastic energy (relative units). */
  totalEnergy: number;
  /** Required actuation force ‖Σ anchor reaction‖ — finite in actuated mode, NaN in guided. */
  actuationForce: number;
  /** Worst hinge moment (relative units). */
  peakHingeMoment: number;
  /** The recommended actuator class from `classifyActuation`. */
  recommendedActuator: string;
  /** Crease indices carrying the most fold energy — the cut-length lever targets (plan §4.5). */
  hotCreases: number[];
}

/**
 * Strain above which the planner raises a design warning. A **modeling constant** (documented like
 * the C5/C6 tolerances, not asserted physical truth): it stands in for a bonding/auxetic material's
 * failure strain (DETC §4.2). Surfaced so the user can recalibrate it once a real material is known.
 */
export const FORWARD_STRAIN_WARN = 0.1;

/** A planner-side warning + concrete suggestion derived from forward mechanics (G4). */
export interface ForwardWarning {
  message: string;
  suggestion: string;
}

/**
 * Turn forward mechanics into a planner warning + a suggestion in the inverse process's own terms
 * (plan §4.5, DETC Fig. 6 loop). A fold whose peak strain exceeds `threshold` is flagged, and the
 * fix names the cut-length lever on the hottest creases (longer cut → lower K → lower force/strain;
 * ties to C5/C6) plus the curvature lever (reduce H). Returns null when within limits.
 *
 * Pure (no DOM) so the G4 acceptance criterion is unit-testable in the node test environment.
 */
export function buildForwardWarning(
  metrics: ForwardMetrics | null,
  threshold = FORWARD_STRAIN_WARN,
): ForwardWarning | null {
  if (!metrics || !(metrics.maxStrain > threshold)) return null;
  const pct = Math.round(metrics.foldPercent * 100);
  const creases =
    metrics.hotCreases.length > 0
      ? `creases ${metrics.hotCreases.slice(0, 3).join(", ")}`
      : "the hottest creases";
  return {
    message: `Max bar strain ${metrics.maxStrain.toFixed(3)} @ fold ${pct}% exceeds the material limit (${threshold}).`,
    suggestion: `Lengthen the minor cut on ${creases} (lowers K → lower fold force/strain, per C5/C6), or reduce apex height H (less tuck).`,
  };
}

export class KirigamiController {
  private state: KirigamiState | null = null;
  private constraints: ConstraintState[] = [];
  /**
   * Cached FKLD object for the current state. Built once per recompute
   * so the on-screen metadata view and the .fkld download share the
   * same object — there is no second source of truth for what the
   * pattern "is".
   */
  private fkldFile: FkldFile | null = null;
  /** Latest forward-process mechanics pushed from the sim modal (G4); null until a fold is sampled. */
  private forwardMetrics: ForwardMetrics | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly debounceMs: number;

  constructor(private readonly options: KirigamiControllerOptions) {
    this.debounceMs = options.debounceMs ?? 80;
    options.inputsPanel.setInputs(defaultInputs());
    options.inputsPanel.onChange(() => this.scheduleRecompute());
    this.recompute();
  }

  getState(): KirigamiState | null {
    return this.state;
  }

  getConstraints(): ConstraintState[] {
    return this.constraints;
  }

  /**
   * Export payload (cut/score/both previews + the zip archive + the
   * FKLD JSON download); null if inputs are invalid. The SVG side and
   * the FKLD side are composed here because each helper needs a
   * different view of the model (PatternNet vs. KirigamiState +
   * FoldNet), and keeping the composition in the controller avoids
   * pulling FoldNet into the SVG export module. The FKLD download
   * reuses the FKLD object already cached for the metadata view so
   * we don't rebuild the FoldNet on every Export modal open.
   */
  getExportPayload(): ExportPayload | null {
    if (!this.state) return null;
    const payload = buildExportPayload(buildPatternNet(this.state));
    if (!payload) return null;
    payload.fkld = buildFkldDownload(this.fkldFile ?? this.state);
    return payload;
  }

  /** Latest FKLD object built from the current state (null if invalid). */
  getFkldFile(): FkldFile | null {
    return this.fkldFile;
  }

  /**
   * Feed forward-process mechanics from the 3D sim back into the planner (DETC Fig. 6 loop, G4).
   * Re-renders the inputs panel so a hot fold immediately surfaces a warning + cut-length
   * suggestion next to the parameters that produced it. Pass `null` to clear (e.g. modal closed).
   */
  setForwardMetrics(metrics: ForwardMetrics | null): void {
    this.forwardMetrics = metrics;
    this.options.inputsPanel.render(
      this.buildInputsPanelModel(this.options.inputsPanel.getInputs()),
    );
  }

  /** The mechanics most recently fed back from the sim (null if none). */
  getForwardMetrics(): ForwardMetrics | null {
    return this.forwardMetrics;
  }


  recompute(): void {
    const { inputsPanel } = this.options;
    const inputs = inputsPanel.getInputs();
    if (validateInputs(inputs) !== null) {
      this.state = null;
      this.constraints = [];
      this.fkldFile = null;
      this.pushToViews(inputs);
      return;
    }

    this.state = computeState(inputs);
    this.constraints = evaluateConstraints(this.state);
    this.fkldFile = buildFkldFile(this.state);
    this.pushToViews(inputs);
  }

  private scheduleRecompute(): void {
    if (this.debounceTimer !== null) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.recompute();
    }, this.debounceMs);
  }

  private pushToViews(inputs: KirigamiInputs): void {
    const { inputsPanel, checklistView, patternCanvas, fkldMetadataView } =
      this.options;
    inputsPanel.render(this.buildInputsPanelModel(inputs));
    checklistView.render(this.constraints);
    patternCanvas.render(
      this.state,
      this.state ? buildPatternNet(this.state) : null,
    );
    fkldMetadataView?.render(this.fkldFile);
  }

  private buildInputsPanelModel(inputs: KirigamiInputs): InputsPanelRenderModel {
    return {
      derived: this.state ? this.buildDerivedFields(this.state) : [],
      apexHeightError: inputs.totalCurvature > 0 ? null : APEX_HEIGHT_ERROR,
      materialThicknessError:
        inputs.materialThickness > 0 ? null : MATERIAL_THICKNESS_ERROR,
      forwardWarning: buildForwardWarning(this.forwardMetrics),
    };
  }

  private buildDerivedFields(state: KirigamiState): InputsPanelDerivedField[] {
    return [
      { termHtml: "R", valueText: formatMm(state.R) },
      { termHtml: "s (slant)", valueText: formatMm(state.s) },
      { termHtml: "ψ", valueText: formatAngleDeg(state.psi) },
      { termHtml: "κ", valueText: state.kappa.toFixed(4) },
      { termHtml: "η", valueText: formatAngleDeg(state.eta) },
      { termHtml: "δ<sub>apex</sub>", valueText: formatAngleDeg(state.deltaApex) },
      { termHtml: "θ", valueText: formatAngleDeg(state.theta) },
      { termHtml: "w", valueText: formatMm(state.w) },
      { termHtml: "τ", valueText: formatAngleDeg(state.tau) },
      {
        termHtml: "r<sub>apex</sub> (major cut)",
        valueText: formatMm(state.rApex),
      },
      { termHtml: "minor cut", valueText: formatMm(state.minorCutLength) },
    ];
  }
}

export function createController(
  options: KirigamiControllerOptions,
): KirigamiController {
  return new KirigamiController(options);
}

export type { KirigamiInputs, KirigamiState, ConstraintState };
