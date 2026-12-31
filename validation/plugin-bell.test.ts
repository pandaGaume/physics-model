/**
 * Load descriptors through the public plugin without an editor. The Bell extension supplies its
 * own ordering and state rules. Only the drone needs a clock or an executable simulation node.
 */
import { Channel, LinkRegistry, NodeRegistry, RuntimeGraphBuilder, Session, type IOlink } from "@cyanmycelium/graph-core";
import { expect, test } from "vitest";
import { createPhysicsSchema, type IModelClasses, type IModelDocument, type PhysicsSchema } from "@cyanmycelium/physics-model/model";
import {
    compileStudioModel, ModelDescriptor, ModelRelation, registerPhysicsModel, studioType, type SimulationNode,
} from "@cyanmycelium/physics-model/plugin";
import { snowLandingDocument } from "./classical/drone/snow-landing.js";
import { modelClasses as droneClasses } from "./classical/drone/model.generated.js";
import { createBellDocument, createBellSchema, readCircuit } from "./quantum/bell/bell.js";
import { modelClasses as bellClasses } from "./quantum/bell/model.generated.js";

function restore(schema: PhysicsSchema, doc: IModelDocument, classes?: IModelClasses) {
    const host = { nodes: new NodeRegistry(), links: new LinkRegistry() };
    registerPhysicsModel(host, { schema, classes });
    const nodes = new Map<string, ModelDescriptor>();
    const links = new Map<string, ModelRelation>();
    for (const row of doc.nodes) {
        const node: unknown = host.nodes.create(studioType(row.definition));
        if (!(node instanceof ModelDescriptor)) throw new Error(row.definition);
        node.deserialize(row.values ?? {});
        nodes.set(row.id, node);
    }
    for (const row of doc.links) {
        const edge = host.links.create(studioType(row.definition));
        if (!(edge instanceof ModelRelation)) throw new Error(row.definition);
        edge.deserialize(row.values ?? {});
        edge.oini = nodes.get(row.ini)!;
        edge.ofin = nodes.get(row.fin)!;
        links.set(row.id, edge);
    }
    return { host, nodes, links, compile: () => compileStudioModel(schema, nodes, links).instantiate(classes) };
}

function combined() {
    const doc = snowLandingDocument(), bell = createBellDocument();
    doc.nodes.push(...bell.nodes);
    doc.links.push(...bell.links, { id: "circuit", definition: "physics.includes", ini: "Systeme01", fin: "Circuit01" });
    return doc;
}

test("Bell alone uses native factor indices and shares its state without a physical system", () => {
    const { compile, links } = restore(createBellSchema(), createBellDocument(), bellClasses);
    const model = compile();
    expect(model.instances("physics.PhysicalSystem")).toHaveLength(0);
    const circuit = readCircuit(model, "Circuit01");
    expect(circuit.factors).toEqual(["QubitA", "QubitB"]);
    expect(circuit.steps.map(step => step.operationId)).toEqual(["H", "CNOT", "MeasureA", "MeasureB"]);
    expect(circuit.steps[1].operands.map(item => item.role)).toEqual(["control", "target"]);
    for (const [index, qubit] of circuit.factors.entries()) {
        const [factor] = model.outgoing(qubit, "quantum.factor");
        if (!(factor instanceof bellClasses.links["quantum.factor"])) throw new Error("Missing generated factor");
        expect(factor.index).toBe(index);
        expect(factor.ofin).toBe(model.resolve(circuit.stateId));
    }
    links.get("FactorB")!.deserialize({ index: 0 });
    expect(compile).toThrow(expect.objectContaining({ code: "INVALID_ORDER" }));
});

test("only the association targeting a factor is stored in semanticRelations", () => {
    const schema = createBellSchema();
    schema.link("test.observeFactor", "quantum.QuantumCircuit", "quantum.factor");
    // This schema adds a declaration, so the unmodified Bell constructor table no longer applies.
    const { compile, nodes, links } = restore(schema, combined());
    const system = nodes.get("Systeme01")!;
    const relation = { id: "watch", definition: "test.observeFactor", ini: "Circuit01", fin: "FactorB" };
    system.deserialize({ semanticRelations: [relation] });
    expect(system.serialize()).toMatchObject({ semanticRelations: [relation] });
    expect(links.has("watch")).toBe(false);
    const model = compile();
    const [watch] = model.outgoing("Circuit01", "test.observeFactor");
    expect(watch.ofin).toBe(model.resolve("FactorB"));
    expect(model.incoming("EtatInitial", "quantum.factor")).toHaveLength(2);
    system.deserialize({ semanticRelations: [{ ...relation, fin: "MissingFactor" }] });
    expect(compile).toThrow(expect.objectContaining({ code: "INVALID_ENDPOINT" }));
});

function landing(bell: boolean) {
    const { host, nodes, links } = bell
        ? restore(createBellSchema(), combined(), bellClasses)
        : restore(createPhysicsSchema(), snowLandingDocument(), droneClasses);
    const step = host.nodes.create(studioType("step-source"), { stepDuration: 0.002 })!;
    const run = host.nodes.create(studioType("simulation"), { systemId: "Systeme01" }) as SimulationNode & {
        bindGraphDocument(nodes: ReadonlyMap<string, unknown>, links: ReadonlyMap<string, IOlink>, session: Session): void;
        disposeGraphDocument(): void;
    };
    const channel = new Channel(step, run, "stepDuration");
    const graph = new RuntimeGraphBuilder().withMode("dynamic").withNodes(step, run).withLinks(channel).build();
    const session = new Session(graph);
    try {
        const items = new Map<string, unknown>(nodes).set("step", step).set("run", run);
        run.bindGraphDocument(items, new Map<string, IOlink>(links).set("dt", channel), session);
        session.reset();
        for (let k = 0; k < 60; k++) session.run(k * 0.002);
        expect(run.report).toMatchObject({ ok: true, revision: 60, diagnostics: [] });
        expect(run.snapshot!.contacts).toHaveLength(1);
        return { snapshot: run.snapshot, report: run.report };
    } finally {
        run.disposeGraphDocument();
        channel.dispose();
    }
}

test("adding Bell to the same system leaves the drone contact, fields and balance unchanged", () => {
    expect(landing(true)).toEqual(landing(false));
});
