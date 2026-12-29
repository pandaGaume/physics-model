/**
 * Tracks graph checks and model rules through compilation of a mixed drone and Bell design.
 * Sessions reuse the compiled structure and qualified attribute names without rerunning checks.
 */
import { expect, test, vi } from "vitest";
import { compileModel, generateTypescript, type IPhysicsModel } from "@cyanmycelium/physics-model/model";
import { sampleContact, snowLandingDocument } from "./classical/drone/snow-landing.js";
import { createBellDocument, createBellSchema, readCircuit } from "./quantum/bell/bell.js";

// Observe the actual graph-core checks without replacing their results.
const checks = vi.hoisted(() => ({ checkSchema: vi.fn(), checkInstance: vi.fn() }));
vi.mock("@cyanmycelium/graph-core/graph", async importOriginal => {
    const core = await importOriginal<Record<keyof typeof checks, (...args: unknown[]) => string[]>>();
    checks.checkSchema.mockImplementation(core.checkSchema);
    checks.checkInstance.mockImplementation(core.checkInstance);
    return { ...core, ...checks };
});

test("only compilation runs graph checks and design rules, including for a mixed drone and Bell graph", () => {
    const drone = snowLandingDocument(), bell = createBellDocument(), schema = createBellSchema();
    let captured: IPhysicsModel | undefined;
    const rule = vi.fn((model: IPhysicsModel) => { captured = model.clone(); });
    schema.validateWith(rule);
    const doc = {
        id: "combined", revision: 1,
        nodes: [...drone.nodes, ...bell.nodes], links: [...drone.links, ...bell.links],
    };
    vi.clearAllMocks();
    const compiled = compileModel(schema, doc);
    expect(checks.checkSchema).toHaveBeenCalled();
    expect(checks.checkInstance).toHaveBeenCalled();
    expect(rule).toHaveBeenCalledTimes(1);

    vi.clearAllMocks();
    doc.links.length = 0;
    schema.define("app.AddedLater", "physics.PhysicalElement");
    const design = compiled.instantiate();
    expect(design.definition("app.AddedLater")).toBeUndefined();
    const before = design.toDocument();
    const links = sampleContact();
    const live = design.withSessionLinks(links);
    links.find(link => link.id === "Contact01")!.values!.pressure = 0;
    const copy = live.clone();
    const other = compiled.instantiate();
    expect(other.resolve("FactorA") === design.resolve("FactorA")).toBe(false);
    expect(copy.resolve("Contact01") === live.resolve("Contact01")).toBe(false);
    for (const model of [design, live, copy, other]) {
        expect(readCircuit(model, "Circuit01").factors).toEqual(["QubitA", "QubitB"]);
        expect(model.getProperty("Corps01", "physics.RigidBody.mass")).toBe(2);
        expect(model.toDocument()).toEqual(before);
    }
    expect(copy.getProperty("Contact01", "physics.contact.pressure")).toBe(1962);
    const invalid = sampleContact();
    invalid.find(link => link.id === "MilieuCible")!.fin = "QubitA";
    expect(() => other.withSessionLinks(invalid)).toThrow();
    expect(() => captured!.withSessionLinks(sampleContact().filter(link => link.id !== "ReactionLocale")))
        .toThrow(expect.objectContaining({ code: "INVALID_REACTION" }));
    expect(other.resolve("Contact01")).toBeUndefined();
    expect(design.resolve("Contact01")).toBeUndefined();
    expect(checks.checkSchema).not.toHaveBeenCalled();
    expect(checks.checkInstance).not.toHaveBeenCalled();
    expect(rule).not.toHaveBeenCalled();
});

test("a session cannot change the compiled composition of a quantum state", () => {
    const schema = createBellSchema();
    const late = schema.link("app.lateFactor", "quantum.Qubit", "quantum.QuantumState", { transient: true });
    late.extends = [schema.definition("quantum.factor")!];
    expect(() => compileModel(schema, createBellDocument())).toThrow(expect.objectContaining({
        code: "INVALID_LIFETIME", subjectId: "app.lateFactor",
    }));
});

test("a transient dimensionless attribute cannot alias the volume of snow", () => {
    const schema = createBellSchema(), doc = snowLandingDocument();
    schema.link("app.reading", "physics.RigidBody", "physics.Interface", { transient: true });
    schema.attribute("app.reading", "fraction", { kind: "number" });
    doc.properties = [{ id: "volume", owner: "VolumeNeige", att: "physics.PhysicalDomain.measure", value: 4 }];
    const model = compileModel(schema, doc).instantiate();
    expect(() => model.withSessionLinks([{
        id: "reading", definition: "app.reading", ini: "Corps01", fin: "Surface01", refs: { fraction: "volume" },
    }])).toThrow(expect.objectContaining({ code: "INVALID_ALIAS" }));
    expect(model.resolve("reading")).toBeUndefined();
});

function auditedBell() {
    const schema = createBellSchema(), doc = createBellDocument();
    const link = (id: string) => schema.link(id, "quantum.Qubit", "quantum.QuantumState");
    const left = link("app.left"), right = link("app.right"), audit = link("app.audit");
    left.extends = [schema.definition("quantum.factor")!];
    right.extends = [schema.definition("quantum.factor")!];
    schema.attribute("app.audit", "index", { kind: "string", required: true });
    const combined = link("app.combined");
    combined.extends = [left, right, audit];
    const factor = doc.links.find(row => row.id === "FactorA")!;
    factor.definition = "app.combined";
    factor.values = { "quantum.factor:index": 0 };
    doc.links.find(row => row.id === "FactorB")!.values = { "quantum.factor:index": 1 };
    return { schema, doc, factor, combined };
}

test("a diamond and a homonym keep the two index declarations distinct through clone and recompile", () => {
    const { schema, doc, combined } = auditedBell();
    const types = generateTypescript(schema);
    expect(types).toContain('readonly "quantum.factor:index": number');
    expect(types).toContain('readonly "app.audit:index": string');
    expect(types).toContain("interface I_physics_contact ");
    doc.properties = [{ id: "p", owner: "FactorA", att: "app.audit.index", value: "batch" }];
    doc.links.push({
        id: "AuditB", definition: "app.audit", ini: "QubitB", fin: "EtatInitial", refs: { "app.audit:index": "p" },
    });
    const model = compileModel(schema, doc).instantiate();
    combined.extends!.reverse();
    const copy = model.clone();
    const restored = compileModel(schema, JSON.parse(JSON.stringify(copy.toDocument()))).instantiate();
    for (const graph of [model, copy, restored]) {
        expect(graph.toDocument()).toEqual(doc);
        expect(readCircuit(graph, "Circuit01").factors).toEqual(["QubitA", "QubitB"]);
        expect(graph.getProperty("FactorA", "quantum.factor.index")).toBe(0);
        expect(graph.propertyId("FactorA", "quantum.factor.index")).toBeUndefined();
        expect(graph.getProperty("FactorA", "app.audit.index")).toBe("batch");
        expect(graph.propertyId("FactorA", "app.audit.index")).toBe("p");
        expect(graph.propertyId("AuditB", "app.audit.index")).toBe("p");
    }
});

test("an ambiguous short index or a missing qualified index fails before instantiation", () => {
    const { schema, doc, factor } = auditedBell();
    expect(() => compileModel(schema, doc)).toThrow(/app\.audit:index/);
    factor.values = { index: 0, "app.audit:index": "batch" };
    expect(() => compileModel(schema, doc)).toThrow(/index/);
    factor.values = { "quantum.factor:index": 0, "app.audit:index": "batch" };
    expect(compileModel(schema, doc).instantiate().getProperty("FactorA", "app.audit.index")).toBe("batch");
});
