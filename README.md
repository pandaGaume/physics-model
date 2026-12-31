# @cyanmycelium/physics-model

A TypeScript and ESM model built on the declarations and instances from `@cyanmycelium/graph-core/graph`. The physical schema provides 18 classes, 26 directed relations and 76 attribute declarations. Three classes are abstract. The root and `/model` expose the same API. The separate `/classical` entry runs independent simulation sessions on compiled designs.

See [LIMITES.md](LIMITES.md) for the supported graph and session contracts, known TypeScript limitations and the scope of the drone and Bell examples (in French).

## Local development

The model uses `@spacexr/quantia` from npm. Version 0.3.0 adds `AmountOfSubstance.Units.mol` for molar inventories.

The model uses the npm release of `@cyanmycelium/graph-core` with qualified ATT names, key maps and LINK inheritance. A fresh checkout builds without any sibling repositories. The Studio integration tests are a separate opt-in check.

With dependencies available, run `npm run check` at the root. It builds the model with TypeScript, checks the root sources and tests, then checks the private consumer against the public entry. Run `npm pack --dry-run` to inspect the distributable files. Only the public sources, compiled declarations, JavaScript and package documentation belong in the archive.

## Optional Graph Studio and graph-job plugin

Run `npm install` and `npm run check` in this checkout. The build produces a browser script and an ESM entry for jobs. Studio needs no dependency on this repository. Ordinary data graphs use the host's default registry. The examples require a host with document binding support and `@cyanmycelium/graph-core` 0.6.0.

### Browser

Serve [dist/plugin/studio.js](dist/plugin/studio.js) and the desired [V4 example](validation/studio/fixtures/) from a trusted location allowed by Studio. For example, with both files served under `/examples/`, activate the plugin before opening the document.

```js
await window.Studio.loadPlugin({
    url: "/examples/studio.js", globalName: "CyanPhysicsModel", id: "Physics.Model"
});
const response = await fetch("/examples/snow-landing.spikypanda");
if (!response.ok) throw new Error(response.statusText);
await window.Studio.openDocument(await response.text());
```

The script uses the host's graph constructors and editor services. esbuild is only a development dependency. No extension is downloaded or activated by a saved document. In Studio, change the mass on `Corps01` before starting the simulation. Inspect `body` for height and velocity, `contacts` for current supports and pressure, and `temperature` for the snow reading. Stop and start again to restore the initial conditions.

### CPU jobs

From this checkout, set `GRAPH_STUDIO` to the built Graph Studio package you want to test. The following shell commands use its CLI. Choose the plugin file explicitly and only load trusted code.

```sh
node "$GRAPH_STUDIO/dist/graph-job.js" validation/studio/fixtures/snow-landing.json --plugin ./dist/plugin/index.js --out ./dist/jobs/snow
node "$GRAPH_STUDIO/dist/graph-job.js" validation/studio/fixtures/two-volumes.json --plugin ./dist/plugin/index.js --out ./dist/jobs/volumes
npm run test:studio
```

The second example measures diffusion between two volumes of gas. It is independent of the drone. The optional cross-host test uses Studio's source and test harness, its built workspace dependencies and the actual browser script. It runs in Node without graphics. The ordinary `npm run check` exercises the plugin, drone and Bell extension without Studio.

### Document contract

The public `/plugin` entry exposes `registerPhysicsModel({ nodes, links }, { schema, classes })`. Omit the options for the bundled physical schema. An extension can provide a complete schema and its generated TypeScript constructors. The Bell tests exercise this path with two ordered factors sharing a state. No quantum solver is loaded.

The default palette contains 15 concrete descriptors, 26 relation definitions and six executable nodes. Only persistent relations with node endpoints have design ports. V4 stores explicit ATT values as native fields in `data`. Session contacts are created and removed as the bodies move. Saving the design excludes the current snapshot, reports and session contacts.

Any descriptor can carry the document's `properties`, `resources` and `semanticRelations`. Store each entry once. For example, a Bell circuit can carry its state resource without a physical system. Use `semanticRelations` for links targeting a relation or materialized ATT. Use `refs` to point to a shared property. Editing a reference updates that one property. An ATT cannot also hold an independent inline value. Defaults remain implicit, and homonyms use their qualified keys.

Set `simulation.systemId` to a physical system. Connect `step-source` to its duration input, optionally connect `load-source`, then wire the snapshot to `body-probe`, `contact-probe` or `field-sample`. One duration event advances the CPU simulation once. A failed request publishes diagnostics and retains the last valid snapshot. Binding the document or changing design settings in a job recompiles the model. Stepping and resetting use the compiled graph.

The CLI checks each complete set of settings during a dry run. While recording, a rejected step or a missing measurement fails the job. The interactive runner keeps the last valid snapshot and exposes the diagnostic. When reusing a loaded document after a settings error, reapply corrected settings through `runDocument` or `applyDocumentSettings` before advancing the session. A caller that owns a loaded document must call `disposeGraphDocument(loaded.session)` when finished, including after a failure.

Studio and the headless loader prepare shared properties automatically. If you instantiate descriptors directly from registries, call `descriptor.prepareDocumentDesign(nodes, links)` once after restoring all endpoints and before editing shared ATT. A write through an unresolved reference is rejected. Each loaded document owns its editable property values.

## Serve the physics grammar to MCP agents

MCP wording lives in [default/en.json](src/model/grammars/default/en.json) and [default/fr.json](src/model/grammars/default/fr.json). Both use the `mcp-core` grammar directory format. Under `phrases`, each CLASS, LINK and ATT has two keys built from its full declaration ID, such as `physics.contact.pressure.description` and `physics.contact.pressure.instructions`. Keep both files in sync when changing a declaration. A Node host can check them with `loadGrammarDirectory("dist/model/grammars", { referenceLocale: "en" })` from `@cyanmycelium/mcp-core/node`, relative to the package root.

The `/grammars` entry creates independent `McpGrammar` profiles for an existing MCP host. Register them before building the server. Use the host's session locale in the resolver. A client can then list and read `grammar://phrases` to obtain the selected profile and its 242 phrases.

```ts
import type { McpServerBuilder } from "@cyanmycelium/mcp-core";
import { createPhysicsGrammars } from "@cyanmycelium/physics-model/grammars";

function registerPhysics(builder: McpServerBuilder, locale?: string) {
    return builder.withGrammars(createPhysicsGrammars())
        .withGrammarResolver({ localeSource: () => locale });
}
```

The resolver selects `default:fr` for French, including `fr-CA`, and falls back to `default:en`. If the host already uses the same profile keys, combine the corresponding grammars with `McpGrammar.merge` before registration. With mcp-core 1.6, the host needs a behavior declaring resources or resource templates to advertise the resources capability during initialization.

## Compile a design and create independent graphs

The ordered CLASS, LINK and ATT declarations live in [physics.schema.json](src/model/physics.schema.json). `createPhysicsSchema()` loads them, binds the named validators in `physics.ts` and attaches the graph rules. TypeScript copies the JSON into `dist/model` for ESM consumers. The same catalogue describes role names, component axes and compatibility aliases. Quantia owns quantity identity, unit keys, symbols and numeric conversions.

`createPhysicsSchema()` binds the bundled phrases to declaration metadata at design time. English is the default `grammar` and French is in `grammars.fr`. Use `grammarFor` from `@cyanmycelium/graph-core/graph` before or after compilation. For example, `grammarFor(model.definition("physics.contact.pressure")?.metadata, "fr-CA")` returns French. An omitted or unsupported locale returns English. Instance documents and generated ATT fields remain independent of the wording. Only the `/grammars` entry imports `@cyanmycelium/mcp-core`.

```ts
import { compileModel, createPhysicsSchema, generateTypescript } from "@cyanmycelium/physics-model/model";

const schema = createPhysicsSchema();
schema.define("example.Sensor", "physics.PhysicalRepresentation");
const typescript = generateTypescript(schema);
const compiled = compileModel(schema, {
    id: "measurement",
    revision: 1,
    nodes: [
        { id: "sensor", definition: "example.Sensor" },
        { id: "state", definition: "physics.PhysicalState" },
    ],
    links: [
        { id: "scope", definition: "physics.stateOf", ini: "state", fin: "sensor" },
    ],
});

const model = compiled.instantiate();
const target = model.outgoing("state", "physics.stateOf")[0]?.ofin;
const independent = compiled.instantiate();
const savedDesign = JSON.stringify(model.toDocument());
```

Extend the schema with `define`, `link` and `attribute` before generating types or compiling a document. Register design constraints with `validateWith`. A `ModelError` identifies the subject and the diagnostic code.

### Design time

`generateTypescript(schema)` returns a deterministic standalone TypeScript module as text. It writes no files. The generated interfaces include inherited fields, concrete class IDs, typed LINK endpoints and required or optional attributes. An abstract class admits the IDs of its concrete descendants. An attribute's declared kind determines its TypeScript type. Structured arrays and objects keep generic types and their domain validators check the details.

Generation and compilation use the same schema-wide attribute naming rule. A single declaration inherited through multiple paths still uses its short name. If a specialization sees two distinct declarations of `index`, use the qualified keys `quantum.factor:index` and `app.audit:index` everywhere those declarations occur, including on their original parents. An unrelated `quantum.operand` can still use `index`. Missing or ambiguous qualified names fail compilation. Regenerate the module and update affected document keys when extending the schema introduces a collision. The stable property declaration ID, for example `quantum.factor.index`, stays unchanged.

`compileModel(schema, document)` takes an isolated snapshot, checks the schema, resolves all endpoints and attributes, and runs `checkInstance` with the generated key map. Domain rules run on the frozen graph. The returned `ICompiledModel` is an in-memory artifact bound to the design ID and revision. `loadModel(schema, document)` is a design-time shortcut that returns the first resolved graph. Loading an exported design document is a new compilation.

The final schema check also covers base lists edited after declaration. Every base must belong to this schema. Only a LINK can specialize another LINK and only an ATT can specialize another ATT. Ordinary CLASS bases remain available to all three kinds. A LINK may target another LINK or a materialized ATT.

### Native TypeScript classes

At design time, call `new TypescriptClassBuilder(schema).build()` from the model entry. Save the returned ESM source as, for example, `model.generated.ts`. Compile that module with the application. Regenerate it when the schema changes. The generator needs the schema only and exports no instance data.

The generated module exports `modelClasses` for direct use and a factory per declaration. TypeScript needs a constructor value for `extends`, so each factory takes a base derived from `GraphNode` or `GraphOLink`. The default table covers concrete definitions. Each class contains all its inherited ATT fields, including each shared ancestor once. The same qualification rule applies to interfaces and classes.

**Generated clients.** Each factory records the declaration ID and schema signature on the constructor since lot 4 decies. The metadata is shared by all instances. A custom base can still be passed to the current factory as shown below.

Regenerate older clients to use the types from lot 4 duodecies. After an `instanceof` check, the instance and endpoint IDs are read-only strings. Each `class.id` retains its schema literals. Plugins can export inferred constructors and registries, including bases with private or protected members. Preserve declaration comments as explained in [LIMITES.md](LIMITES.md). This typing adds no runtime fields or accessors.

The schema provider, generator, compiler and generated clients must share the same instance of `@cyanmycelium/graph-core/graph`. A foreign declaration raises `INCOMPATIBLE_GRAPH_CORE` before generation or binding. At graph creation the binder checks the supplied prototypes and the individual contracts, including LINKs that might only appear later. An incompatible base, missing generated entry or wrong declaration raises `INVALID_CONSTRUCTOR`. A constructor from a different schema raises `CLASS_SCHEMA_MISMATCH`. These checks do not construct instances.

A registry with `schemaSignature` must cover every concrete CLASS and LINK. A hand-written partial registry can omit the signature and use the generic constructors for missing entries. Generated constructors in a partial registry still carry their own contracts.

```ts
import { GraphNode } from "@cyanmycelium/graph-core/graph";
import { modelClasses, with_physics_RigidBody } from "./model.generated.js";

class Instrumented extends GraphNode {
    describe() { return this.id; }
}
const Body = with_physics_RigidBody(Instrumented);
const classes = { ...modelClasses, nodes: { ...modelClasses.nodes, "physics.RigidBody": Body } };
const graph = compiled.instantiate(classes);
const body = graph.resolve("Corps01");
if (body instanceof Body) {
    const mass: number = body.mass;
    const id = body.describe();
}
const factor = graph.resolve("FactorA");
if (factor instanceof modelClasses.links["quantum.factor"]) {
    const index: number = factor.index;
}
```

This example uses the combined drone and Bell schema. Pass `modelClasses` unchanged when no custom base is needed. A custom base must keep the graph constructor signature and leave ATT names available. Let the compiled graph construct and connect the objects before reading required fields. The graph freezes its instances after binding. Native reads use ordinary data fields, without a wrapper or a getter per ATT. Explicit document identities in `properties` and `refs` are tracked separately for navigation and export. Clones and transient relations retain the selected constructors.

Use `graph.isA(id, definitionId)` for schema specialization, including multiple inheritance. Use `instanceof` to narrow by the actual TypeScript constructor. For example, a Bell qubit satisfies `graph.isA("QubitA", "quantum.QuantumSystem")` even though its constructor is the one for `quantum.Qubit`.

The generated class types prevent direct construction and individual cloning. Use `compiled.instantiate(modelClasses)` and `graph.clone()` to preserve required ATT values, aliases and LINK endpoints. A generated registry includes a structural signature computed at design time. Keep that signature when overriding a base as in the example above. An incompatible signature raises `CLASS_SCHEMA_MISMATCH` when associating the registry with the compiled graph. A constructor that drops the definition raises `INVALID_CONSTRUCTOR`. Hand-written partial registries without a signature are trusted for their field types.

### Runtime

Use `compiled.instantiate()` to create each independent graph. Instantiation, cloning, navigation, export and session operations never call `checkSchema`, `checkInstance` or design rules. Copies reuse frozen declarations and copy the resolved instances, endpoints and alias groups directly. A transient relation can specialize another transient relation. It cannot change a persistent role after compilation.

`withSessionLinks` adds transient relations to an immutable graph. Each revision has its own adjacency lists where needed. Navigation through permanent and temporary links preserves the same object identity within a revision. The compiler indexes connected components once, so a contact update in the drone leaves an independent circuit untouched. The session checks dynamic invariants including contact targets, local transfers and active area. A rejected addition leaves the previous graph intact. For an ATT of kind `resource`, the effective resource ID must have a descriptor. An explicit value or a shared property takes precedence over an unused default. A missing effective descriptor raises `RESOURCE_MISSING` when the instance is bound.

### Classical sessions

```ts
import { createSimulation } from "@cyanmycelium/physics-model/classical";

const session = createSimulation(compiled, "Systeme01", {
    classes: modelClasses,
    maxStep: 0.002,
    laws: [{
        id: "example.heating",
        evaluate(view) {
            const fieldId = view.fieldId("Neige01", "temperature")!;
            return { fieldRates: [{ fieldId, rate: 1 }] }; // Test input in K/s.
        },
    }],
});
const before = session.read();
const { snapshot, report } = session.step(0.01);
if (!report.ok && session.read() !== before) throw new Error("Unexpected publication");
session.reset();
session.dispose();
```

`createSimulation` selects a physical system, follows `physics.includes` recursively and binds its fields and producers. A session requires numeric samples in supported units for the fields it uses. Resource descriptors alone supply no numerical payload. The session converts to SI and supplies implicit uniform fields where applicable. Use `view.resolve` for frozen graph instances, `view.getProperty` for current values in SI and `view.sampleField` for uniform or regular grid samples in support coordinates. The original design retains its units.

A medium’s implicit fields are session instances of `physics.Field`. Follow `physics.representationField` from the medium to the field and `physics.fieldOn` from the field to its domain. The session binds their required attributes and cardinalities before the first view. If an extension adds a required attribute, provide an explicit field with that value. An optional attribute can declare a default. The design document stays unchanged. Without a declared gravity field the system supplies zero acceleration through `fieldId` and `sampleField`. This fallback has no domain and creates no graph instance.

A session uses the structural `ISessionGraph` contract of the compiled graph. A client adapter can forward the session operations or delegate `clone()` to the underlying session-capable graph. A separate copy of the compiler can provide the same operations. A client that cannot supply them receives `UNSUPPORTED_SESSION_MODEL` at preparation. The compiler and engine must agree on the schema and native constructor contract. Neither design validation nor code generation runs in a step.

The session scope includes owned properties and permanent links whose two endpoints belong to the system. Temporary links can target those elements and the session's implicit fields. An alias cannot bring a foreign owner into scope. Graph navigation can read the entire frozen design. The selected system determines field integration and valid endpoints for temporary links.

Each request starts with an even partition into substeps (default bounds 1e-7 to 0.002 seconds, at most 10,000 charged attempts). A tighter stability bound during rotation repartitions the remaining time. Synchronous evaluators see the same immutable stage per substep and run in ID order unless `deterministic` is false. Their rates are summed by shared field identity before integration. Their `sessionLinks` replace the previous host links. Omit the key to retain these links, or return an empty array to clear them. `report.substeps` and `maxSubsteps` count accepted steps and discarded attempts that supplied field rates or replaced session links. A discarded probe with neither contribution is free, including a retry for spatial resolution. Returning `sessionLinks: []` counts as a replacement. For example, an observer may see trial durations of 2, 1 and 1 ms while the report counts two substeps. Use `session.read()` to observe published revisions only. The work budget can reject a request. Increasing a sufficient budget leaves the partition unchanged. A failed substep rolls back the full request, including the energy balance. Evaluators must avoid external side effects because the session cannot undo those.

The LINK `physics.contact` declares a possible relation. A contact OLINK exists in the current graph only for the duration of a contact. Its `id` and `patchId` stay stable while the support slides across the grid. Separation or a prescribed takeover removes the automatic OLINK and its dependent relations. A new touch on the same patch gets a fresh automatic ID within the session. Treat IDs as opaque and read them from the current view. Reset starts the sequence again. Saved views retain their original instances and values. Native `child` relations resolve parents and children in that same view.

**Contact identities.** Each prescribed contact ID identifies one uninterrupted combination of body, support, interface and `patchId`. The point can move across sampling cells. Two patches on one support must keep their own IDs. Give a new contact a fresh ID after separation or takeover.

If the schema lets a LINK use a contact medium, field or transfer relation as an endpoint, that relation also needs a fresh ID when it ends or changes endpoints. This includes inherited roles. For example, a controller can use `touch-1/target` and `touch-2/target` for successive target relations. A late measurement for the first target then fails with `INVALID_ENDPOINT` instead of reaching the second. Ordinary application probes can reuse their names.

The session reserves the ID strings of retired automatic and prescribed contacts and their addressable auxiliary relations until reset or disposal. Recycling one raises `DUPLICATE_ID`. A retry or rejected request releases only its own tentative reservations. Removed objects remain reachable through saved views only. A new automatic contact chooses its ID and all associated relation IDs around any occupied host or design IDs.

**Native hierarchy.** An object has at most one incoming native `child` relation across permanent and temporary roles. A second parent raises `MULTIPLE_PARENTS`. A self-parent or circular parent chain raises `HIERARCHY_CYCLE` with the objects in the cycle. Both leave the last published graph intact. A replacement list can change a temporary parent by omitting the previous relation. These hierarchy rules apply only to native `child` relations. Other LINKs can form cycles under their own rules.

If a controller replaces a contact while another law proposes an OLINK targeting the previous contact, the discarded proposal must still supply compatible endpoints and valid ATT values. Only surviving OLINKs count towards cardinalities and the final hierarchy.

The same rule applies to a late probe targeting an omitted measurement that loses enough targets to fall below a required incoming or outgoing minimum. For example, a local conduction can end while the mechanical contact remains. The session counts the old targets that survive the replacement, including specializations of the required LINK. If enough targets survive, a probe cannot reference an omitted measurement. A measurement explicitly submitted again must satisfy all its bounds in the proposed graph.

**Migration for lot 4 septies.** Regenerate the TypeScript classes. Remove `physics.contact.active` from input data and replace tests on `contact.active` with membership in `snapshot.contacts` or `view.outgoing(bodyId, "physics.contact")`. A prescribed contact requires a nonpositive gap. End it by excluding its rows from the next `sessionLinks` list. Use `sessionLinks: []` to remove all host links. Omitting the key retains valid host links.

Host links may target a current contact or one of its links. A probe submitted against a known target in the starting view can expire in the same step. On natural separation, a transient measurement also expires if it loses the last target required by an inherited or direct role. Other valid measurements persist. Explicit replacements must satisfy the declared cardinalities. A new reference to a contact absent from the starting view fails with `INVALID_ENDPOINT` and rolls back the request. Direct heat transfers and probes follow the contact. To observe a fixed location, use `sampleField` at that location.

While the contact and its links remain unchanged, the session reuses their topology. For probes submitted again in the same order, the engine compares IDs, types, endpoints, ATT values and property references after reading the contribution. Empty `values` and `refs` are equivalent to omitted maps. Object key order is immaterial. Array order and property identity matter. Changed rows are bound and validated again. Prescribed contacts may depend on evolving pressure fields and are rebound separately. `view.getProperty` reads current contact values by ATT declaration ID. Navigation creates native instances on demand for each view. Permanent links in a disjoint component keep their original identities.

A contact has one pressure source, either the inline ATT or a `physics.contactField` of role `pressure` targeting a uniform scalar field. The published pressure is in pascals. A new contact supplies the producer for that field and its aliases from the next evaluation onward. Replacing or removing the contact updates the roles and writers atomically. Use `view.fieldId(owner, role)` for a single target. Standard roles are case-insensitive. Extension roles preserve case. For multiple distinct targets the lookup returns `undefined` and `view.outgoing` exposes the full set.

### Rigid bodies and snow

The solver runs without host evaluators. Supply external forces and torques in world coordinates through `session.step(seconds, loads)`. It recomputes moments about the current centre of mass, adds the system gravity once, integrates world velocities semi-implicitly and normalizes the body-to-world quaternion. The rotational equation uses the full inertia and gyroscopic term. For each enabled support the step is capped at `0.1 sqrt(mEff / k)` and, with positive damping, `0.2 mEff / c`. The effective mass includes the rotational lever arm.

A point or sphere meeting a plane creates a temporary contact OLINK. Its pressure, unilateral normal force, regularized sliding friction and moment use the current pose and velocity. After separation the contact leaves the graph and the supporting medium retains its settlement. `snapshot.interfaces` reports the covered and exposed areas of contact planes with known area in square metres. Two transfers on one patch count its area once. Since only a patch area is specified, the solver tests overlap using equal-area discs in the tangent plane.

The reported tangential force is instantaneous. To integrate it, the solver predicts free motion under the other loads and limits the combined tangential impulse of all sliding supports on the body. Friction stops at the first exhausted slip along a resisting direction. Dissipation uses the work of the accepted impulse at the midpoint velocity.

A prescribed contact supplies the reaction for its body, support and interface. Removing it restores automatic detection. The solver resolves the inherited contact type and support through the compiled attribute keys, including aliases. It checks interaction rules and cardinalities after identifying the surviving links. A measurement with the same endpoints can still target the automatic contact. A host replacement must use IDs distinct from every live solver OLINK, including the contact's auxiliary links. Reusing an ID fails with `DUPLICATE_ID` regardless of which measurements are present. A prescribed force counts as external work. At takeover or release the host also exchanges the change in stored solver spring energy at fixed pose. Taking over a compressed spring withdraws energy. Restoring it adds the energy of the new compression. Its pressure at the start of the substep still loads the target snow. Direct and template contacts share the same area, overlap and compaction rules.

An enabled `snowCompaction` law limits irreversible settlement by yield pressure, viscosity, rate, available penetration and maximum depth. A uniform settlement field has one depth and permits one loaded patch. On a regular surface grid, distinct pads may share samples if their equal-area discs do not overlap. The solver samples a disc centred on each neighbouring node and blends those footprints using the pad centre's interpolation weights. Samples inside all contributing discs receive the full increment. Unresolved pads distribute it to the neighbours of their centre. The grid truncates the footprint at its outer edge. On supports without two grid axes the law distributes a point load by multilinear interpolation. The solver sums simultaneous increments per canonical sample and applies the material rate and depth limits once. The contact geometry and the elastic loss use the same continuous surface at the support position. After all cell writes, each active automatic spring reading the changed field contributes its loss at fixed pose. This includes other media sharing the field or a property alias. A competing evaluator rate for that field rejects the transaction.

Field queries through `sampleField` respect the declared interpolation. For contact, every settlement grid defines a continuous surface by multilinear interpolation of its samples. For example, a pad one quarter of the way from a 4 mm sample to a 0 mm sample sees 3 mm of settlement. A `nearest` query there returns 4 mm. If the pad radius is smaller than the grid spacing, the two samples receive 75% and 25% of the requested increment. Interpolating again gives 62.5% of that increment under the centre. Use a spacing small enough to resolve the footprint when the local pressure profile matters.

The solver differentiates this surface in the support frame and projects the gradient onto the plane. The gap gradient determines the reaction direction, damping speed and effective mass. At interior sample points each derivative uses the mean of the adjacent slopes on its axis. Singleton axes have zero slope. At an outer edge the derivative is one-sided. The samples describe no vertical wall.

Before modifying a grid, the solver checks the projected straight segment between the two support poses, including the offset due to rotation. Inside each crossed cell it bounds the possible change in depth using the differences between adjacent samples along each axis. This covers entry into contact and diagonal travel within a single cell, even with zero initial slope. Refinement uses the loaded part of the path, the slope along the motion and the spring response time √(mass / stiffness). The step on a slope is bounded by that time divided by 128 times the absolute grade. At bends, the extra refinement targets 1/64 of the estimated compression, bounded at 1,024 intervals per spring response time near first touch. Adding samples to a flat or gently sloped plane no longer imposes a step proportional to grid spacing. Mechanical accuracy still depends on the integration step.

A steep slope and further changes within it can both restrict the same time interval. The integrator reserves the following steps and resumes the previous schedule after each local refinement. A failed refinement rolls back the full request with `MIN_STEP` or `MAX_SUBSTEPS`.

Only an enabled law included in the selected system can own the settlement buffer. Its reservation covers every alias even without a collision pair. An airborne support continues to sample the interpolated elevation while over the grid. Outside it, clearance is relative to the undeformed plane. Penetration outside the grid fails with `OUTSIDE_FIELD`.

While automatic contact identities and activation stay unchanged, the session reuses field bindings. It publishes current numeric views and materializes each revision's LINK objects on demand. A disjoint circuit can be read directly from the compiled design. For a connected circuit, typed queries project the matching relations. Resolving a connected node can construct a view for that revision so navigation from an older snapshot still reaches the original contact.

Each request makes one working copy per modified settlement grid. Successful publication freezes it and a failed request discards it. A point sample during evaluation uses the current buffer. Retained views use a log of edited cells to reconstruct their own frozen array on demand, even after rollback. Accessing a full array at every substep still incurs a copy per observed version. The session builds the public field list on first access in each revision. This still visits every field. Unchanged scalar views can be reused. Each stage copies a page directory and detaches only the pages it writes.

### Energy and material transfers

The classical session binds enabled transfers from the selected system. A class that inherits both `Medium` and `Transfer` participates in both roles. A `contactTemplate` follows each contact. A direct `transferOnContact` OLINK can also target a prescribed or generated contact. The two media come from the contact. An `exposed` exchange uses its own source and destination and the interface area left uncovered by the contacts. Removing a local OLINK stops that exchange. The solver caches the routes and their stability limits while the topology stays unchanged.

Read `snapshot.transfers` for instantaneous SI rates at the published revision. Identify a local exchange by its design `id` and its `contactId`. Each substep integrates the rates of its starting state. A new contact therefore reports a flux before its first temperature update.

| Kind | Observation | Rule |
| --- | --- | --- |
| `thermalConductance` | `heatFlow` in W, `area` in m² | The signed flow from source to destination is `h A (Ta - Tb)`. Each lumped medium uses its total heat capacity in J/K. A fixed temperature receives or supplies heat through a thermostat. |
| `ohmic` | `current` in A, `power` in W | The two `electricPotential` fields supply prescribed voltages. Conductance in S multiplies their difference directly. `heatFractionSource` splits Joule power between the endpoints. |
| `molarDiffusion` | `molarFlow` in mol/s, `speciesId`, `area` in m² | Diffusivity times area divided by path length multiplies the concentration difference. Species IDs determine the axis order in each volume. |

These kernels use uniform temperature, voltage and inventory fields. Extensions may read spatial temperature grids. A heating rate on a gridded capacity or a nonzero friction deposit on a gridded thermal receiver rejects the request with `INVALID_FIELD_SHAPE`, even for one sample or an alias. An active conductance also requires uniform temperatures when its route is bound.

A uniform molar inventory must agree with any declared `initialMoles` after SI conversion, even if the host alone supplies its rates. Without declared species, the host may update a uniform vector. Each component carries its own rounding remainder and contributes independently to the maximum residual. A spatial inventory managed by an extension retains its grid semantics. An active `idealGas` law derives pressure and density from the inventory, fixed temperature and volume. `snapshot.gases` also reports mass, total moles and mole fractions. Empty volumes have zero pressure and density and null fractions. The integrator carries sub-resolution changes per inventory and species across accepted steps. Diffusion and host rates share this correction, which participates in the species balance and rolls back with the inventory. The isothermal model does not transport enthalpy or solve a potential field.

The explicit step is capped at one quarter of capacity divided by total conductance. For each volume and species, diffusion also requires `dt ≤ 0.25 V / Σ(D A / ℓ)`. Both ends of every active route contribute even at equilibrium. For inventories participating in diffusion or an equation of state, the additional withdrawal limit is one quarter of the available amount divided by the summed outgoing rate, including external withdrawals. A host-only rate has no such limit. At exhaustion of a uniform inventory by a constant host withdrawal, a signed remainder within `Number.EPSILON` times the amount removed at that uninterrupted rate is treated as roundoff. This scale carries across calls to `step` and restarts after a pause, a refill or a rate change. A local subdivision preserves the duration of its parent interval. The session carries clock roundoff between successful calls and clears it on reset. Each species has its own scale. The residual retains the rounding difference. A negative amount beyond that bound rejects the request.

When an evaluator can replace a contact or cover an exposed area, the solver checks the resulting routes before accepting work. Partitioning and acceptance use the same relative tolerance of eight times `Number.EPSILON`. A tighter bound requires a strictly smaller retry or a diagnostic. A rejected request discards all trial contributions and rounding corrections.

The step report uses joules for energy and moles for `maxSpeciesResidual`, the maximum absolute species imbalance of any substep after external rates. Positive `heatToThermostats` means energy left the simulated system. `externalHeat` measures imposed temperature rates times capacity. `externalWork` includes applied loads, prescribed forces, signed spring work at contact handover and `electricalWork`. The latter equals the supplied Joule energy.

The solver distributes accepted sliding work with `heatFractionBody`. A recipient with thermal mode `none` leaves its share in `nonThermalDissipation`, along with normal damping and compaction. `dissipatedEnergy` includes both that loss and `frictionHeat`. Prescribed forces remain external work. The thermal part of the residual is `thermalEnergyChange + heatToThermostats - externalHeat - electricalWork - frictionHeat`. The mechanical part includes time discretization error. The integrator carries heat below the resolution of an absolute temperature into the next accepted step. Radiative exchange is reserved for the separate Thermodynamique plugin.

### State membership

`physics.stateOf` is optional and points from a state to a representation. A model can introduce a different LINK between existing classes. Use the multiplicities of that LINK or a rule in the consuming model to require it. A model with no such requirement can load an isolated state.

Unrelated relations have independent counts. For example, two incoming factor links may identify the parts of a shared state while one outgoing `stateOf` identifies the whole register. Neither relation supplies the other's minimum count. The loader never creates a reverse link.

### LINK inheritance

Set `extends` on the native declaration returned by `schema.link`. Each endpoint must match or specialize the corresponding endpoint of every LINK base. The graph validates cardinalities on each ancestor, counting a shared ancestor once. A session-only link remains transient when specialized. The model's `incoming`, `outgoing` and `instances` queries include specializations. Use `definitionId` to identify an exact declaration. Original ATT identifiers stay valid on specialized links.

### V1 physical data

- Domains separate topological dimension N from embedding dimension M. Frames use a row-major orthonormal basis. Root frames have an identity transform. The graph checks cycles independently for domain containment, frame parents, body parts and state succession.
- A field has one support via `fieldOn`. A scalar uses `componentShape: []`. A three-vector uses `[3]`. Regular grids have one to three axes in support coordinates. Store numeric arrays in row-major order with components last. A resource's shape is the concatenation of the sampling counts and component axes.
- A known quantity accepts its Quantia unit key or symbol. Equivalent spellings such as `k` and `K` can share a value. Different scales such as kelvin and Celsius cannot alias the same number. Quantia also resolves moles and checks ownership of the unit. The V1 names `MassDensity`, `Velocity` and `ElectricPotential` alias `Density`, `Speed` and `Voltage`. Additional quantity kinds and roles are validated by their owning extensions. Loading preserves the original units. Conversion to SI belongs to simulation binding.
- The model checks material fractions, inventories, thermal modes, poses, rigid-body inertia and supports. The `parameters` declarations expose SI units by kernel under `metadata.extensions["physics.parameterUnits"]`. The loader checks parameter sets and participants for the three constitutive laws and four transfers.
- When a role is writable, the enabled V1 producer must be unique for its field or aliased property. A medium can have at most one enabled `lumpedThermal` capacity law across all roles. Other readers can share the value. The model checks only explicit bindings. Creating missing session fields and integrating contributions belong to the solver.
- Each contact requires one enabled local penalty binding. Local exchanges identify both media through the contact. Exposed thermal conduction and molar diffusion require a 2D interface. Contacts cannot occupy the same patch or the same point on one interface, and their explicit areas must fit within its known area. The catalogue has no footprint polygons for testing arbitrary geometric intersections.

### Values and identity

- `getProperty` returns the declared default of an omitted field without adding it to `toDocument()`. Design records cannot supply derived state, current field values or live body poses. Contact values are allowed on transient session links.
- Object and link records have an `id`, a `definition` and optional `values` or `refs` keyed by the generated attribute name. A link also has `ini` and `fin`. Either can refer to an existing link by id, even a link declared later in the file.
- A canonical property record has its own `id`, one `owner` instance id, a fully qualified `att` id and a `value`. This binds the owner's field. Other fields can refer to that id through `refs` if their kinds, units and constraints agree. Two equal inline values remain independent.
- Read a field with `getProperty(instanceId, fullAttributeId)`. Use `propertyId` to distinguish a materialized value from an inline value. The shared definition owns the declaration. The original instance owns the materialized value.
- Resource fields refer to a descriptor id. The document carries the codec, dtype, shape, revision and optional digest. The binary payload and numerical interpretation remain the consumer's responsibility.
- A CLASS or LINK can declare an ATT. Nested ATT declarations are rejected. A LINK may still target a materialized property.
- `loadModel` takes a snapshot of the schema. The builder remains editable. Loaded instances, adjacency lists, structured values and declarations are frozen before domain rules run. Use the model's own `definition(id)` for reference comparisons. A clone shares these immutable definitions and has its own instances.
- Navigation returns read-only views. To edit a design, change the detached document from `toDocument()` and load it again.
- `withSessionLinks` returns a new graph including temporary relations. `clone()` preserves these relations and alias groups within an independent graph. `toDocument()` exports only the design. It does not persist live contacts or derived contact pressures.

## Validation cases

The repository's private validation workspace contains the snow landing and Bell circuit descriptions. They use the public model entry and require neither a classical nor a quantum solver. The source checkout includes `validation/README.md` and `PLAN.md` with the scenarios and remaining milestones.
