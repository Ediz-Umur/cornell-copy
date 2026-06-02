# Actuation — energy/force → actuator class

**Module:** `kirigami/sim/actuation.ts` · **Paper:** DETC2019-97557 §3.2 → §4 ·
**Index:** [README.md](README.md)

The paper runs the structural pass so "the proper actuation method can be
determined": once the fold's peak hinge moment and mechanical energy are known,
they pick an actuator that can supply that work. This module is the bridge from
the [`StructuralFrame`](structural.md) numbers to the paper's actuator classes
(manual hand folding, a servo/stepper, an SMA spring, a DNA hydrogel).

---

## Entry point

```ts
classifyActuation(s: StructuralFrame) → ActuationVerdict
```

A class is **feasible** when the fold's peak hinge moment *and* total energy both
fit under its caps. The **recommended** pick is the **softest** feasible one (so
the actuator is never over-specced). The `note` explains why the next-softer class
was ruled out, naming the binding limit (its moment or its energy band) it
exceeded.

---

## Bands (softest → stiffest)

```
DNA-hydrogel : maxMoment 0.5,  maxEnergy 1
SMA-spring   : maxMoment 5,    maxEnergy 20
servo-stepper: maxMoment 50,   maxEnergy 500
manual       : maxMoment ∞,    maxEnergy ∞     (catch-all ceiling)
```

Exported as `ACTUATION_BANDS`. These are **relative modeling constants**
(documented in the same spirit as the C5/C6 geometry tolerances): they encode the
*ordering* of actuator stiffness (a hydrogel is softer than an SMA spring, which
is softer than a stepper), **not** an asserted physical Newton-metre. They become
physically meaningful only once the user supplies a real modulus and the
structural pass is unscaled.

---

## Output type

```ts
type ActuatorClass = "manual" | "servo-stepper" | "SMA-spring" | "DNA-hydrogel";

interface ActuationVerdict {
  feasible: ActuatorClass[];     // every class whose moment AND energy cover this fold, softest-first
  recommended: ActuatorClass;    // the softest feasible one; "manual" if none fit a band
  note: string;                  // rationale, naming the band the next-softer class failed
}
```

Non-finite inputs (`peakHingeMoment`/`totalEnergy`) are treated as 0 so a guided
frame (with `NaN` actuation force but finite moment/energy) still classifies.

---

## Validation

- Threshold table unit test.
- The verdict changes when the cut length (→ `KPassive` → moment/energy) crosses a
  band boundary.

Tests: `tests/actuation.test.ts`.

See also: [structural.md](structural.md) (produces the input frame). This module
is the paper's §4 hook for the actuated prototypes (SMA, servo, DNA hydrogel) and
the future FKLD `fkld:meta_architecture` material library.
