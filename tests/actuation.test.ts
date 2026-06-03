import { describe, expect, it } from "vitest";
import { classifyActuation, ACTUATION_BANDS } from "@kirigami/sim/actuation.js";
import type { StructuralFrame } from "@kirigami/sim/structural.js";

/** Minimal StructuralFrame with only the fields the classifier reads (moment + energy). */
const frame = (peakHingeMoment: number, totalEnergy: number): StructuralFrame => ({
  foldPercent: 1,
  totalEnergy,
  actuationForce: NaN,
  peakHingeMoment,
  maxStrain: 0,
  strainPerFace: new Float32Array(0),
  energyPerCrease: new Float32Array(0),
  stressPerBeam: new Float32Array(0),
});

describe("actuation — band table (F6)", () => {
  it("a near-zero fold is feasible for every actuator; recommends the softest (DNA-hydrogel)", () => {
    const v = classifyActuation(frame(0.1, 0.2));
    expect(v.recommended).toBe("DNA-hydrogel");
    expect(v.feasible).toEqual(["DNA-hydrogel", "SMA-spring", "servo-stepper", "manual"]);
  });

  it("a moment just above the hydrogel cap steps up to the SMA spring", () => {
    const below = classifyActuation(frame(ACTUATION_BANDS["DNA-hydrogel"].maxMoment - 0.01, 0.5));
    const above = classifyActuation(frame(ACTUATION_BANDS["DNA-hydrogel"].maxMoment + 0.01, 0.5));
    expect(below.recommended).toBe("DNA-hydrogel");
    expect(above.recommended).toBe("SMA-spring");
    expect(above.feasible).not.toContain("DNA-hydrogel");
  });

  it("a moment beyond the servo band falls back to manual", () => {
    const v = classifyActuation(frame(ACTUATION_BANDS["servo-stepper"].maxMoment + 1, 1));
    expect(v.recommended).toBe("manual");
    expect(v.feasible).toEqual(["manual"]);
  });

  it("energy alone can rule out a softer actuator even when the moment fits", () => {
    // moment fits the hydrogel band, but energy exceeds it ⇒ step up to SMA, and say so.
    const v = classifyActuation(frame(0.3, ACTUATION_BANDS["DNA-hydrogel"].maxEnergy + 0.5));
    expect(v.recommended).toBe("SMA-spring");
    expect(v.note).toContain("energy");
  });

  it("the note names the band a stiffer choice crossed", () => {
    const v = classifyActuation(frame(ACTUATION_BANDS["SMA-spring"].maxMoment + 1, 1));
    expect(v.recommended).toBe("servo-stepper");
    expect(v.note).toContain("SMA-spring");
    expect(v.note).toContain("servo-stepper");
  });

  it("monotonic: stiffer folds never recommend a softer actuator", () => {
    const order = ["DNA-hydrogel", "SMA-spring", "servo-stepper", "manual"];
    const moments = [0.2, 2, 20, 200];
    let prev = -1;
    for (const m of moments) {
      const idx = order.indexOf(classifyActuation(frame(m, m)).recommended);
      expect(idx).toBeGreaterThanOrEqual(prev);
      prev = idx;
    }
  });

  it("guards non-finite inputs (guided-mode NaN force never crashes the verdict)", () => {
    const v = classifyActuation(frame(NaN, NaN));
    expect(v.recommended).toBe("DNA-hydrogel"); // NaN→0 treated as a trivially-soft fold
  });
});
