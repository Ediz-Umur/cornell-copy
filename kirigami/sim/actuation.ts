import type { StructuralFrame } from "./structural.js";

/**
 * Energy/force → actuation method (DETC2019-97557 §3.2 → §4). The paper runs the structural pass
 * so "the proper actuation method can be determined": once the fold's peak hinge moment and
 * mechanical energy are known, they pick an actuator that can supply that work. This module is the
 * bridge from the {@link StructuralFrame} numbers to the paper's actuator classes (manual hand
 * folding, a servo/stepper, an SMA spring, a DNA hydrogel).
 *
 * **Units caveat (plan §4.6).** `peakHingeMoment` and `totalEnergy` are **relative** — `EA` and
 * the hinge moduli are solver constants, not a calibrated modulus. The bands below are therefore
 * tunable *modeling* constants documented in the same spirit as the C5/C6 geometry tolerances:
 * they encode the *ordering* of actuator stiffness (a hydrogel is softer than an SMA spring, which
 * is softer than a stepper), not an asserted physical Newton-metre. They become physically
 * meaningful only once the user supplies a real modulus and the structural pass is unscaled.
 */
export type ActuatorClass = "manual" | "servo-stepper" | "SMA-spring" | "DNA-hydrogel";

export interface ActuationVerdict {
  /** Every actuator class whose moment AND energy bands cover this fold, softest-first. */
  feasible: ActuatorClass[];
  /** The softest feasible actuator (the least-overpowered choice); "manual" if none fit a band. */
  recommended: ActuatorClass;
  /** Human-readable rationale, e.g. why a softer actuator was ruled out. */
  note: string;
}

/**
 * Tunable modeling bands (relative units until calibrated; see module doc). Ordered softest →
 * stiffest. A class is feasible when the fold's peak hinge moment and total energy both fall within
 * the class's caps. `manual` is the catch-all ceiling (a human can push arbitrarily hard).
 */
export const ACTUATION_BANDS: Record<ActuatorClass, { maxMoment: number; maxEnergy: number }> = {
  "DNA-hydrogel": { maxMoment: 0.5, maxEnergy: 1 },
  "SMA-spring": { maxMoment: 5, maxEnergy: 20 },
  "servo-stepper": { maxMoment: 50, maxEnergy: 500 },
  manual: { maxMoment: Infinity, maxEnergy: Infinity },
};

/** Softest → stiffest evaluation order (drives `feasible` ordering and the `recommended` pick). */
const ORDER: ActuatorClass[] = ["DNA-hydrogel", "SMA-spring", "servo-stepper", "manual"];

/**
 * Classify which actuator(s) can fold this structure (DETC §3.2 → §4). A class is feasible when the
 * fold's peak hinge moment and mechanical energy both fit under its caps; the **recommended** pick
 * is the softest feasible one, so we never over-spec the actuator. The `note` explains the choice,
 * naming the band the next-softer actuator failed (its moment or its energy).
 */
export function classifyActuation(s: StructuralFrame): ActuationVerdict {
  const moment = Number.isFinite(s.peakHingeMoment) ? s.peakHingeMoment : 0;
  const energy = Number.isFinite(s.totalEnergy) ? s.totalEnergy : 0;

  const feasible = ORDER.filter(
    (k) => moment <= ACTUATION_BANDS[k].maxMoment && energy <= ACTUATION_BANDS[k].maxEnergy,
  );
  const recommended = feasible[0] ?? "manual";

  let note: string;
  if (recommended === ORDER[0]) {
    note = `peak moment ${moment.toFixed(2)} (rel), energy ${energy.toFixed(2)} (rel) → ${recommended}`;
  } else {
    // Explain why the next-softer class was ruled out: report the binding limit it exceeded.
    const softer = ORDER[Math.max(0, ORDER.indexOf(recommended) - 1)];
    const band = ACTUATION_BANDS[softer];
    const why =
      moment > band.maxMoment
        ? `peak moment ${moment.toFixed(2)} exceeds the ${softer} band (${band.maxMoment})`
        : `energy ${energy.toFixed(2)} exceeds the ${softer} band (${band.maxEnergy})`;
    note = `${why}; use a ${recommended}`;
  }
  return { feasible, recommended, note };
}
