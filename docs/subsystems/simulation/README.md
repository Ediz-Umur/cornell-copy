# Simulation Docs

This folder documents the forward-folding simulation subsystem.

## Documents

- [overview.md](overview.md)
  - Subsystem purpose and architectural position.

- [foldnet-and-model.md](foldnet-and-model.md)
  - Topology generation and bar-and-hinge model assembly.

- [forces-and-solver.md](forces-and-solver.md)
  - Force computation, stepping logic, and fold-angle measurement.

- [scene-builders.md](scene-builders.md)
  - Scene construction, guided fold setup, and test hinge setup.

- [gpu-path.md](gpu-path.md)
  - GPU packing, shader-side data layout, and browser acceleration path.

- [barrel-and-support.md](barrel-and-support.md)
  - Barrel behavior, vector helpers, and architecture references.

- [file-catalog.md](file-catalog.md)
  - Detailed file-by-file breakdown of the simulation subsystem.

## Forward process (DETC §3.2)

The kinematic + structural forward-process implementation (dihedral γ, strain/
stress/energy, actuation force, fold modes) has its own focused doc set:

- [forward-process/README.md](forward-process/README.md)
  - Index + cross-cutting material (data flow, units, validation, divergences),
    with per-subsystem files: `kinematics.md`, `structural.md`, `actuation.md`,
    `solver-and-modes.md`, `model-and-topology.md`.
