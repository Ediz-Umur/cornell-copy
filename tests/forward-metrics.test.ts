import { describe, expect, it } from "vitest";
import {
  buildForwardWarning,
  FORWARD_STRAIN_WARN,
  type ForwardMetrics,
} from "@kirigami/controller/kirigami-controller.js";

const metrics = (over: Partial<ForwardMetrics> = {}): ForwardMetrics => ({
  foldPercent: 1,
  maxStrain: 0,
  totalEnergy: 0,
  actuationForce: NaN,
  peakHingeMoment: 0,
  recommendedActuator: "manual",
  hotCreases: [],
  ...over,
});

describe("forward feedback loop — planner warning (G4)", () => {
  it("stays silent when strain is within the material limit", () => {
    expect(buildForwardWarning(metrics({ maxStrain: FORWARD_STRAIN_WARN - 0.01 }))).toBeNull();
    expect(buildForwardWarning(null)).toBeNull();
  });

  it("a high-strain fold emits a suggestion naming the hot creases and the cut-length lever", () => {
    const w = buildForwardWarning(
      metrics({ maxStrain: 0.18, foldPercent: 1, hotCreases: [4, 7, 11] }),
    );
    expect(w).not.toBeNull();
    expect(w!.message).toContain("0.180");
    expect(w!.message).toContain("100%");
    // suggestion is phrased in the inverse process's own terms (the cut-length / K lever, C5/C6)
    expect(w!.suggestion).toContain("creases 4, 7, 11");
    expect(w!.suggestion.toLowerCase()).toContain("cut");
    expect(w!.suggestion).toContain("K");
    expect(w!.suggestion).toContain("C5/C6");
  });

  it("falls back to a generic crease phrase when none are flagged hot", () => {
    const w = buildForwardWarning(metrics({ maxStrain: 0.2, hotCreases: [] }));
    expect(w!.suggestion).toContain("hottest creases");
  });

  it("honours a custom threshold", () => {
    expect(buildForwardWarning(metrics({ maxStrain: 0.05 }), 0.04)).not.toBeNull();
    expect(buildForwardWarning(metrics({ maxStrain: 0.05 }), 0.06)).toBeNull();
  });
});
