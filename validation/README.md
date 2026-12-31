# Physics model validation

This private workspace consumes the public `/model` and `/classical` entries of `@cyanmycelium/physics-model`. Build the root first. From this directory, `npm run check` checks the scenario types and runs Vitest. The scenario modules have no relative imports into the public package or into each other.

| Directory | Contract exercised |
| --- | --- |
| `common/` | Shared identities, inheritance, compatible aliases, links targeting links and persistence independent of storage order. |
| `classical/drone/` | The design contains the body, pad, domains, interface, media and reaction and conduction templates. A synthetic contact links both laws to the same patch. |
| `quantum/bell/` | Two qubits reference one joint state. Ordered step and operand links describe H, CNOT and two measurements. XX and ZZ observables share the same factors. |

The root-level `coexistence.test.ts` loads both fixtures into one graph. It checks inherited factor indices, the shared gravity cardinality, transient link inheritance and rejection of reversed endpoints. `compilation.test.ts` observes the native graph validators during compilation and runtime, tests isolated instances and verifies qualified Bell indices through cloning and document export. Both integration tests stay outside each scenario's extraction boundary. The shared-state example in `common/` requires its own incoming `test.inState` link.

## Drone

Use `snowLandingDocument()` with `createPhysicsSchema()` and `compileModel`. Pass the compiled model and `"Systeme01"` to `createSimulation` from the public classical entry. The 2 kg body starts with a 0.10 m clearance and an initial downward speed of 0.5 m/s. Gravity is [0, 0, -9.81] m/s² in ENU. After 2.16 s the 0.010 m² support carries about 19.62 N at 1,962 Pa. The uncovered area is 3.99 m². The separate `sampleContact()` fixture supplies a synthetic pressure for structural tests only.

`snowCompactionDocument()` adds the plastic law. After touchdown, apply a 60 N upward force on `Corps01` for 0.1 s. The exposed area returns to 4 m² and the snow retains its settlement. The tests also exercise independent grid cells, interpolated elastic loss and rollback on overlapping supports.

`thermal.test.ts` checks the first 15 W from the pad to the snow, 0.03 J exchanged over the next 2 ms and the end of conduction at lift-off. It compares automatic, direct and prescribed contact transfers, combined exposed and covered areas, shared temperature fields and sliding heat with multiple recipients.

## Balances without a rigid body

`transfers.test.ts` uses two 100 J/K capacities, thermostats, imposed voltages and a 2D interface. It checks convergence, energy conservation, integrated external rates, cumulative step limits and Joule heating in both current directions.

`gas.test.ts` exercises two isothermal volumes, a vacuum, independently sorted species, several simultaneous outflows and a prescribed withdrawal. It checks pressure and density after integration, rejects competing writes to these fields and verifies conservation and rollback. The scheduler tests also integrate a prescribed constant rate over one second split across calls. A separate stress test uses the final crossing of a snow ramp to force additional time subdivisions. Only that test sets a quantity in the surrounding air as an independent clock. The landing fixture specifies no chemical composition and the aircraft consumes no gas. Stiff diffusion tests check the sign and decay of a small concentration difference, convergence under refinement, unequal volumes and the stability bound at equilibrium.

The `catalogue.test.ts` variant adds state succession, a material layer, a child frame, body composition, a shared settlement field, a compaction law and exposed heat exchange. The design and its session together instantiate every concrete V1 class and relation. The test checks the three abstract classes and all 76 ATT identities.

## Classical session and Bell isolation

`thermal-scope.test.ts` covers direct and aliased heating of spatial fields, heat from sliding and passive grid reads. A class inheriting both `Medium` and `Transfer` conducts alongside a Bell pair and can store heat independently.

`classical/drone/transition.test.ts` checks signed spring work in each direction, retries, rollback and the lifetime of probes on two supports. In the same directory, `thermal.test.ts` varies the work budget across a removal and checks the exposed area when a new patch appears. `settlement-scope.test.ts` checks the grid copy count and reads saved evaluator views after publication, failure, reset and disposal.

`thermal-bell.test.ts` compares the complete landing and lift-off with and without a Bell graph, first independent and then with its quantum laws in the selected system. The checks cover the work balance, thermal fields, identity of both qubits and absence of design validation during simulation.

The lot 4 undecies tests cover typed clients and measurements during a change of contact.

- `session-adapter.test.ts` checks the native drone and Bell IDs after `instanceof`. `../tests/generation.test.ts` verifies that the compiler rejects numeric identifiers and incorrect endpoint types.
- `../tests/schema-bases.test.ts` rejects LINK and ATT bases on ordinary classes after schema edits. Multiple object bases, inherited LINKs and links to links remain valid.
- `indirect-retirement.test.ts` replaces a contact in both directions. Late probes disappear when an omitted measurement loses a required target. Explicit measurements still need valid targets.

The lot 4 decies tests distinguish proposed relations from the hierarchy that a client can navigate.

- `parent-conflicts.test.ts` rejects native parent loops across permanent and temporary relations in either order. The same ordinary LINKs can still form a cycle.
- `retired-parents.test.ts` submits late relations during a contact takeover. A lost endpoint removes dependent OLINKs while malformed ATT values and incompatible endpoints still raise diagnostics.
- `session-adapter.test.ts` checks both generated registries before the first landing. `../tests/class-builder.test.ts` covers an obsolete factory in a current registry, including a changed ATT default and a custom base.

The lot 4 nonies checks cover the identity of each object across revisions.

- `parent-conflicts.test.ts` introduces two native parent roles around a Bell circuit. It checks rejection before publication, both insertion orders and navigation after landing and takeoff.
- `prescribed-identity.test.ts` distinguishes sliding from exchanging two patch IDs. It exercises late probes on contact relations, inherited roles, automatic separation, rollback and reset.
- `../tests/class-builder.test.ts` checks the compiler and generated clients against shared and incompatible graph-core bases, including a transient LINK.

The lot 4 octies checks cover client boundaries, contact lifetimes and repeat submissions.

- `session-adapter.test.ts` runs the drone and Bell registries through the public graph API and uses a separately loaded engine. It checks preparation, settlement, native constructors, graph identities and diagnostic codes.
- `contact-identity.test.ts` checks occupied IDs at touchdown, fresh prescribed IDs, host takeovers, retry, rollback and reset.
- `hierarchy-bell.test.ts` checks that parent and child navigation agree for both permanent and temporary relations in the saved views.
- `probe-bindings.test.ts` counts probe constructors across identical and changed submissions, including aliases and nested ATT values.

The lot 4 septies checks cover three paths through the same compiled graph.

- `contact-existence.test.ts` follows a support through lift-off and a new landing. A probe or a heat transfer cannot bind to the missing contact between those events. One or two substeps give the same result with and without Bell. Constructor counts check that reading a moving contact or a Bell factor through a stable probe list does not rebuild every contact.
- `implicit-fields.test.ts` follows the medium, its field and its domain through session OLINKs. It checks required extension attributes, cardinalities and graph identities.
- `resource-default.test.ts` checks resource descriptors on a qubit, a factor and a temporary measurement, including explicit values and aliases that override defaults.

`landing-bell.test.ts` compares the trajectory, contacts, field updates and balances with and without a Bell circuit. Across 100 substeps the independent qubits keep their identities. With a circuit attached by `physics.includes`, filtered queries still avoid building qubit views. Full navigation through a saved view reaches that revision's contact, including after reset. The tests also reserve a qubit ID matching each generated contact and auxiliary link. The circuit has no classical clock.

The drone regressions in `friction.test.ts`, `prescribed.test.ts`, `patch-lifetime.test.ts` and `settlement-scope.test.ts` cover discrete friction work, pressure-driven compaction, direct area budgets, cell changes and field ownership. The grid test counts repeated scans independently of machine speed.

`contact-grid-bell.test.ts` slides a loaded pad 20 mm across a sampling boundary. It compares a direct conductor and a required probe with the same motion on a translated grid. Two disjoint pads may load the same sample while sharing the material rate limit. A second experiment places four pads at rest on level snow, turns the grid by 180 degrees and moves it by one nanometre. It checks the absence of lateral drift, the actual footprint and the mechanical energy calculated from height, speed and four springs. Each experiment runs with and without a Bell graph.

`simulation.test.ts` consumes the public `/classical` entry outside both scenario directories. It opens two drone sessions on the same compiled graph as the Bell circuit. A test evaluator supplies a heating rate and a synthetic contact. When its second substep fails, the last published contact and temperature survive, and the other session and the circuit keep their own state. Spies check that the runtime calls neither native design validator. A separate Bell-only test needs no classical system or clock. Keep this integration test in the validation workspace when extracting Bell.

`session-scope.test.ts` counts qubit constructions while the drone updates its contact at every substep. The count must stay at the two original qubits across 100 substeps, including navigation after the last update. The test also checks a LINK targeting a local LINK or a materialized ATT and a rejected cross-system change. This gives a repeatable performance regression check independent of machine speed.

`contact-fields.test.ts` exercises pressure through an explicit field and its alias, transfer of write ownership, implicit snow settlement, replacement, removal and rollback. Both files stay outside the extractable Bell scenario.

The slope tests in `classical/drone/settlement-energy.test.ts` reconstruct the mechanical energy including rotation, refine the timestep and compare the same continuous surface under both field lookup modes. `partition-bell.test.ts` compares equivalent durations, read-only probes and a tight budget. `transition-bell.test.ts` checks dependent link expiry and diagnostics during contact replacement. `gas.test.ts` checks the cumulative effect of tiny transfers on each volume. `passive-fields.test.ts` follows 500 previously heated capacities and saved field views across rollback.

The settlement tests cover entry into contact inside one cell, diagonal motion in 13 rotated frames, and a short ramp that ends inside a time interval. The compaction tests distinguish a nearest sample read from the interpolated change in spring energy. The budget tests check nested refinement and recovery of the original step once the slope ends. `settlement-shared.test.ts` checks two automatic springs, property aliases and a prescribed writer. `partition-bell.test.ts` replays a heated crossing from the first accepted step size to detect duplicated heat or compaction after a retry. The transition suite exercises mandatory target links, inherited contact attributes and contact removal. The takeover tests reserve live solver IDs with and without measurement links. The gas suite checks exact exhaustion under different partitions, small remainders and real overdrafts for uniform inventories with or without named species.

## Bell

Load `createBellDocument()` with `createBellSchema()` and inspect it with `readCircuit(model, "Circuit01")`. The circuit starts in the basis state 00. Its two factor links are deliberately stored in reverse index order. The tests verify structural constraints and resource references without calculating amplitudes, probabilities or measurements.

Bell requires incoming `quantum.factor` links and checks the dimension of each factor for both basis bits and vector resources. A separate `physics.stateOf` link may identify a four-level register. Application links can coexist with both relations without changing the order or the membership of the factors.

To check extraction, put only `quantum/bell/` in an isolated test project with the compiled public model entry, its graph and Quantia dependencies and the test tools. Type-check and run `bell.test.ts` there. The common and drone directories must be absent. The generic shared-state regression stays in `common/` when the domain scenario moves to its own repository.
