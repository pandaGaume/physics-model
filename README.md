# @cyanmycelium/physics-model

A TypeScript and ESM model built on the declarations and instances from `@cyanmycelium/graph-core/graph`. The physical schema provides 18 classes, 26 directed relations and 77 attribute declarations. Three classes are abstract. The root and `/model` expose the same API. The separate `/classical` entry runs independent simulation sessions on compiled designs.

## Local development

The root and private `validation/` workspace use the sibling checkouts `../graph-core/node` and `../quantia`. Build both first. The graph package must include `GraphAtt.qualifiedName`, the attribute key map argument to `checkInstance` and LINK inheritance. The local Quantia registry includes `AmountOfSubstance.Units.mol`. Both file references must be resolved to compatible releases before distributing this package independently.

With dependencies available, run `npm run check` at the root. It builds the model with TypeScript, checks the root sources and tests, then checks the private consumer against the public entry. Run `npm pack --dry-run` to inspect the distributable files. Only the public sources, compiled declarations, JavaScript and package documentation belong in the archive.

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

### Native TypeScript classes

At design time, call `new TypescriptClassBuilder(schema).build()` from the model entry. Save the returned ESM source as, for example, `model.generated.ts`. Compile that module with the application. Regenerate it when the schema changes. The generator needs the schema only and exports no instance data.

The generated module exports `modelClasses` for direct use and a factory per declaration. TypeScript needs a constructor value for `extends`, so each factory takes a base derived from `GraphNode` or `GraphOLink`. The default table covers concrete definitions. Each class contains all its inherited ATT fields, including each shared ancestor once. The same qualification rule applies to interfaces and classes.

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

`withSessionLinks` adds transient relations to an immutable graph. Each revision has its own adjacency lists where needed. Navigation through permanent and temporary links preserves the same object identity within a revision. The compiler indexes connected components once, so a contact update in the drone leaves an independent circuit untouched. The session checks dynamic invariants including contact targets, local transfers and active area. A rejected addition leaves the previous graph intact.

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

The session scope includes owned properties and permanent links whose two endpoints belong to the system. Temporary links can target those elements and the session's implicit fields. An alias cannot bring a foreign owner into scope. Graph navigation can read the entire frozen design. The selected system determines field integration and valid endpoints for temporary links.

Each request is split evenly into substeps (default bounds 1e-7 to 0.002 seconds, at most 10,000). A tighter stability bound during rotation repartitions the remaining time. Synchronous evaluators see the same immutable stage per substep and run in ID order unless `deterministic` is false. Their rates are summed by shared field identity before integration. Their `sessionLinks` replace the previous host links. Omit the key to retain these links, or return an empty array to clear them. Host links may target generated contacts. An active prescribed contact supplies the reaction for its body, support and interface. An inactive one leaves detection enabled. A failed substep rolls back the full request, including the energy balance. Evaluators must avoid external side effects because the session cannot undo those.

A contact has one pressure source, either the inline ATT or a `physics.contactField` of role `pressure` targeting a uniform scalar field. The published pressure is in pascals. A newly active contact supplies the producer for that field and its aliases from the next evaluation onward. Replacing or removing the contact updates the roles and writers atomically. Use `view.fieldId(owner, role)` for a single target. Standard roles are case-insensitive. Extension roles preserve case. For multiple distinct targets the lookup returns `undefined` and `view.outgoing` exposes the full set.

### Rigid bodies and snow

The solver runs without host evaluators. Supply external forces and torques in world coordinates through `session.step(seconds, loads)`. It recomputes moments about the current centre of mass, adds the system gravity once, integrates world velocities semi-implicitly and normalizes the body-to-world quaternion. The rotational equation uses the full inertia and gyroscopic term. For each enabled support the step is capped at `0.1 sqrt(mEff / k)` and, with positive damping, `0.2 mEff / c`. The effective mass includes the rotational lever arm.

A point or sphere meeting a plane creates a temporary contact LINK. Its pressure, unilateral normal force, regularized sliding friction and moment use the current pose and velocity. After separation the contact becomes inactive with zero force. The supporting medium retains its settlement. `snapshot.interfaces` reports the covered and exposed areas of contact planes with known area in square metres. Two transfers on one patch count its area once. Since only a patch area is specified, the solver tests overlap using equal-area discs in the tangent plane.

An enabled `snowCompaction` law limits irreversible settlement by yield pressure, viscosity, rate, available penetration and maximum depth. A uniform settlement field represents a single writable cell. For multiple independent pads use a grid. The closest cell owns the increment, with one active writer per cell. Geometry and elastic loss use the field's declared interpolation. A competing evaluator rate for that field rejects the transaction.

The mechanical balance reports applied work, dissipation from damping, sliding and settlement, and the residual after accounting for gravity, kinetic and elastic energy. The residual includes time discretization error. The local conduction LINK can already follow the active patch. Heat and species integration are scheduled for lot 4.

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
- An active contact requires one enabled local penalty binding. Local exchanges identify both media through the contact. Exposed thermal conduction and molar diffusion require a 2D interface. Active contacts cannot occupy the same patch or the same point on one interface, and their explicit areas must fit within its known area. The catalogue has no footprint polygons for testing arbitrary geometric intersections.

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
