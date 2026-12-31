/**
 * Exercise the editable design before Play and after JSON save/load. The same descriptors
 * must preserve shared data for classical systems, links and standalone quantum circuits.
 */
import { Channel, LinkRegistry, NodeRegistry, type IOlink } from "@cyanmycelium/graph-core";
import { createPhysicsSchema, type IModelDocument, type PhysicsSchema } from "@cyanmycelium/physics-model/model";
import {
    compileStudioModel, ModelDescriptor, ModelRelation, registerPhysicsModel, studioType, type SimulationNode,
} from "@cyanmycelium/physics-model/plugin";
import { expect, test } from "vitest";
import { snowLandingDocument } from "./classical/drone/snow-landing.js";
import { createBellDocument, createBellSchema, readCircuit } from "./quantum/bell/bell.js";

function open(schema: PhysicsSchema, doc: IModelDocument, root: string) {
    const host = { nodes: new NodeRegistry(), links: new LinkRegistry() };
    registerPhysicsModel(host, { schema });
    const nodes = new Map<string, ModelDescriptor>(), links = new Map<string, ModelRelation>();
    for (const n of doc.nodes) {
        const node: unknown = host.nodes.create(studioType(n.definition));
        if (!(node instanceof ModelDescriptor)) throw new Error(n.id);
        node.deserialize({ ...n.values, refs: n.refs });
        nodes.set(n.id, node);
    }
    for (const l of doc.links) {
        const link = host.links.create(studioType(l.definition));
        if (!(link instanceof ModelRelation)) throw new Error(l.id);
        link.deserialize({ ...l.values, refs: l.refs });
        link.oini = nodes.get(l.ini)!;
        link.ofin = nodes.get(l.fin)!;
        links.set(l.id, link);
    }
    const owner = nodes.get(root)!;
    owner.deserialize({ properties: doc.properties, resources: doc.resources });
    const prepare = () => owner.prepareDocumentDesign(nodes, links);
    prepare();
    const compile = () => compileStudioModel(schema, nodes, links).instantiate();
    function reload() {
        const data = (item: ModelDescriptor | ModelRelation) => JSON.parse(JSON.stringify(item.serialize()));
        for (const [id, node] of nodes) {
            const copy: unknown = host.nodes.create(studioType(node.definitionId), data(node));
            if (!(copy instanceof ModelDescriptor)) throw new Error(id);
            nodes.set(id, copy);
        }
        for (const l of doc.links) {
            const copy = host.links.create(studioType(l.definition), data(links.get(l.id)!));
            if (!(copy instanceof ModelRelation)) throw new Error(l.id);
            copy.oini = nodes.get(l.ini)!;
            copy.ofin = nodes.get(l.fin)!;
            links.set(l.id, copy);
        }
        nodes.get(root)!.prepareDocumentDesign(nodes, links);
    }
    return { host, nodes, links, compile, reload, prepare };
}

test("the canonical collision setting replaces the default without a second inline value", () => {
    const doc = snowLandingDocument();
    const att = "physics.RigidBody.collisionEnabled";
    doc.properties = [{ id: "p", owner: "Corps01", att, value: false }];
    delete doc.nodes.find(n => n.id === "Corps01")!.values!.initialAngularVelocity;
    const { nodes, reload, compile } = open(createPhysicsSchema(), doc, "Systeme01");
    const body = nodes.get("Corps01")!;
    expect(Reflect.get(body, "collisionEnabled")).toBe(false);
    expect(body.clone().serialize()).not.toHaveProperty("collisionEnabled");
    expect(Reflect.get(body, "initialAngularVelocity")).toEqual([0, 0, 0]);
    expect(body.clone().serialize()).not.toHaveProperty("initialAngularVelocity");
    expect(nodes.get("Surface01")!.serialize()).not.toHaveProperty("boundaryKind");
    reload();
    const restored = compile();
    expect(restored.getProperty("Corps01", att)).toBe(false);
    expect(restored.getProperty("Surface01", "physics.Interface.boundaryKind")).toBe("sharp");
    expect(restored.getProperty("Corps01", "physics.RigidBody.initialAngularVelocity")).toEqual([0, 0, 0]);
});

test("editing a temperature through either descriptor updates the one saved property", () => {
    const doc = snowLandingDocument();
    const att = "physics.Medium.initialTemperature";
    doc.properties = [{ id: "p", owner: "Neige01", att, value: 263.15 }];
    delete doc.nodes.find(n => n.id === "Neige01")!.values!.initialTemperature;
    const pad = doc.nodes.find(n => n.id === "Patin01")!;
    delete pad.values!.initialTemperature;
    pad.refs = { initialTemperature: "p" };
    const { nodes, reload, compile, prepare } = open(createPhysicsSchema(), doc, "Systeme01");
    const snow = nodes.get("Neige01")!, skid = nodes.get("Patin01")!;
    expect(Reflect.get(skid, "initialTemperature")).toBe(263.15);
    Reflect.set(snow, "initialTemperature", 264);
    prepare();
    expect(Reflect.get(skid, "initialTemperature")).toBe(264);
    Reflect.set(skid, "initialTemperature", 299);
    expect(Reflect.get(snow, "initialTemperature")).toBe(299);
    expect(doc.properties[0].value).toBe(263.15);
    const independent = open(createPhysicsSchema(), doc, "Systeme01");
    expect(Reflect.get(independent.nodes.get("Patin01")!, "initialTemperature")).toBe(263.15);
    expect(skid.serialize()).not.toHaveProperty("initialTemperature");
    expect(skid.serialize().refs).toEqual({ initialTemperature: "p" });
    reload();
    const restored = compile();
    expect(restored.propertyId("Patin01", att)).toBe("p");
    expect(restored.getProperty("Patin01", att)).toBe(299);
    expect(restored.getProperty("Neige01", att)).toBe(299);
});

test("an ambiguous edit cannot be silently saved alongside a reference", () => {
    const doc = snowLandingDocument();
    doc.properties = [{ id: "p", owner: "Neige01", att: "physics.Medium.initialTemperature", value: 263.15 }];
    delete doc.nodes.find(n => n.id === "Neige01")!.values!.initialTemperature;
    doc.nodes.find(n => n.id === "Patin01")!.refs = { initialTemperature: "p" };
    const { nodes, compile } = open(createPhysicsSchema(), doc, "Systeme01");
    const skid = nodes.get("Patin01")!;
    expect(() => skid.serialize()).toThrow(expect.objectContaining({ code: "INVALID_ATTRIBUTE" }));
    expect(compile).toThrow(expect.objectContaining({ code: "INVALID_ATTRIBUTE" }));
    expect(skid.refs).toEqual({ initialTemperature: "p" });
});

test("an unused velocity homonym keeps the qualified drone observation live", () => {
    const schema = createPhysicsSchema();
    schema.define("app.OtherBody", "physics.RigidBody");
    schema.attribute("app.OtherBody", "velocity", { kind: "number" });
    const { nodes, links, host } = open(schema, snowLandingDocument(), "Systeme01");
    const run = host.nodes.create(studioType("simulation"), { systemId: "Systeme01" }) as SimulationNode & {
        bindGraphDocument(items: ReadonlyMap<string, unknown>, relations: ReadonlyMap<string, IOlink>): void;
        disposeGraphDocument(): void;
    };
    const step = host.nodes.create(studioType("step-source"))!;
    const dt = new Channel(step, run, "stepDuration");
    const body = nodes.get("Corps01")!;
    try {
        const items = new Map<string, unknown>(nodes).set("step", step).set("run", run);
        run.bindGraphDocument(items, new Map<string, IOlink>(links).set("dt", dt));
        expect(Reflect.get(body, "physics.RigidBody:velocity")).toEqual([0, 0, -0.5]);
        expect(body.serialize()).not.toHaveProperty("physics.RigidBody:velocity");
    } finally {
        run.disposeGraphDocument();
        dt.dispose();
    }
    expect(Reflect.get(body, "physics.RigidBody:velocity")).toBeUndefined();
});

test("a standalone circuit carries a state resource and a materialized factor index", () => {
    const doc = createBellDocument();
    doc.nodes.find(n => n.id === "EtatInitial")!.values = { representation: "statevector", resource: "psi" };
    doc.resources = [{ id: "psi", dtype: "complex128", codec: "row-major-interleaved", shape: [4], revision: 1 }];
    doc.properties = [{ id: "bit", owner: "FactorB", att: "quantum.factor.index", value: 1 }];
    delete doc.links.find(l => l.id === "FactorB")!.values;
    const { links, reload, compile } = open(createBellSchema(), doc, "Circuit01");
    expect(Reflect.get(links.get("FactorB")!, "index")).toBe(1);
    expect(links.get("FactorB")!.clone().serialize()).not.toHaveProperty("index");
    reload();
    const model = compile();
    expect(model.resource("psi")).toEqual(doc.resources[0]);
    expect(model.propertyId("FactorB", "quantum.factor.index")).toBe("bit");
    expect(readCircuit(model, "Circuit01").factors).toEqual(["QubitA", "QubitB"]);
    expect(model.instances("physics.PhysicalSystem")).toHaveLength(0);
});
