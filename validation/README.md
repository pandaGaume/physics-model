# Physics model validation

This private workspace consumes `@cyanmycelium/physics-model/model`. Build the root first. From this directory, `npm run check` checks the scenario types and runs Vitest. The scenario modules have no relative imports into the public package or into each other.

| Directory | Contract exercised |
| --- | --- |
| `common/` | Shared identities, inheritance, compatible aliases, links targeting links and persistence independent of storage order. |
| `classical/drone/` | The design contains the body, pad, domains, interface, media and reaction and conduction templates. A synthetic contact links both laws to the same patch. |
| `quantum/bell/` | Two qubits reference one joint state. Ordered step and operand links describe H, CNOT and two measurements. XX and ZZ observables share the same factors. |

The root-level `coexistence.test.ts` loads both fixtures into one graph. It checks inherited factor indices, the shared gravity cardinality, transient link inheritance and rejection of reversed endpoints. `compilation.test.ts` observes the native graph validators during compilation and runtime, tests isolated instances and verifies qualified Bell indices through cloning and document export. Both integration tests stay outside each scenario's extraction boundary. The shared-state example in `common/` requires its own incoming `test.inState` link.

## Drone

Use `snowLandingDocument()` with `createPhysicsSchema()` and `compileModel`. Pass the compiled model and `"Systeme01"` to `createSimulation` from the public classical entry. The 2 kg body starts with a 0.10 m clearance and an initial downward speed of 0.5 m/s. Gravity is [0, 0, -9.81] m/s² in ENU. After 2.16 s the 0.010 m² support carries about 19.62 N at 1,962 Pa. The uncovered area is 3.99 m². The separate `sampleContact()` fixture supplies a synthetic pressure for structural tests only.

`snowCompactionDocument()` adds the plastic law. After touchdown, apply a 60 N upward force on `Corps01` for 0.1 s. The exposed area returns to 4 m² and the snow retains its settlement. The tests also exercise independent grid cells, interpolated elastic loss and rollback on overlapping supports. Temperature exchange is outside this mechanical milestone.

The `catalogue.test.ts` variant adds state succession, a material layer, a child frame, body composition, a shared settlement field, a compaction law and exposed heat exchange. The design and its session together instantiate every concrete V1 class and relation. The test checks the three abstract classes and all 77 ATT identities.

## Classical session and Bell isolation

`landing-bell.test.ts` compares the actual trajectory, contacts, field updates and balances with and without a Bell circuit. Across 100 substeps the two qubits keep their identities. The classical evaluator sees live body values and transfer bindings. The circuit has no classical clock.

`simulation.test.ts` consumes the public `/classical` entry outside both scenario directories. It opens two drone sessions on the same compiled graph as the Bell circuit. A test evaluator supplies a heating rate and a synthetic contact. When its second substep fails, the last published contact and temperature survive, and the other session and the circuit keep their own state. Spies check that the runtime calls neither native design validator. A separate Bell-only test needs no classical system or clock. Keep this integration test in the validation workspace when extracting Bell.

`session-scope.test.ts` counts qubit constructions while a drone refreshes its five contact links at every substep. The count must stay at the two original qubits across 100 substeps, including navigation after the last update. The test also checks a LINK targeting a local LINK or a materialized ATT and a rejected cross-system change. This gives a repeatable performance regression check independent of machine speed.

`contact-fields.test.ts` exercises pressure through an explicit field and its alias, transfer of write ownership, implicit snow settlement, replacement, removal and rollback. Both files stay outside the extractable Bell scenario.

## Bell

Load `createBellDocument()` with `createBellSchema()` and inspect it with `readCircuit(model, "Circuit01")`. The circuit starts in the basis state 00. Its two factor links are deliberately stored in reverse index order. The tests verify structural constraints and resource references without calculating amplitudes, probabilities or measurements.

Bell requires incoming `quantum.factor` links and checks the dimension of each factor for both basis bits and vector resources. A separate `physics.stateOf` link may identify a four-level register. Application links can coexist with both relations without changing the order or the membership of the factors.

To check extraction, put only `quantum/bell/` in an isolated test project with the compiled public model entry, its graph and Quantia dependencies and the test tools. Type-check and run `bell.test.ts` there. The common and drone directories must be absent. The generic shared-state regression stays in `common/` when the domain scenario moves to its own repository.
