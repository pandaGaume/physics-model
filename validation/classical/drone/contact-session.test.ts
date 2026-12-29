/**
 * Exercises the boundary between generated contacts, graph extensions and explicit evaluator links.
 * It also checks the physical rejection cases and energy accounting between snow grid samples.
 */
import { expect, test } from "vitest";
import { compileModel, createPhysicsSchema, type ISupport } from "@cyanmycelium/physics-model/model";
import { createSimulation, type IReadonlyPhysicalSnapshot } from "@cyanmycelium/physics-model/classical";
import { sampleContact, snowCompactionDocument, snowLandingDocument } from "./snow-landing.js";

function atRest(doc = snowLandingDocument()) {
    const body = doc.nodes.find(n => n.id === "Corps01")!.values!;
    body.initialPose = { position: [0, 0, 0.09019], orientation: [0, 0, 0, 1] };
    body.initialVelocity = [0, 0, 0];
    return doc;
}

test("a host LINK targets a generated contact with a qualified native pressure ATT", () => {
    const schema = createPhysicsSchema();
    const audit = schema.link("app.audit", "physics.RigidBody", "physics.Interface", { transient: true });
    schema.attribute("app.audit", "pressure", { kind: "string" });
    schema.link("app.annotated", "physics.RigidBody", "physics.Interface", { transient: true }).extends =
        [schema.definition("physics.contact")!, audit];
    schema.link("app.probe", "physics.RigidBody", "physics.contact", { transient: true });
    let seen: IReadonlyPhysicalSnapshot | undefined;
    const sim = createSimulation(compileModel(schema, atRest()), "Systeme01", {
        laws: [{ id: "observe", evaluate(view) {
            seen = view;
            return { sessionLinks: [{ id: "sense", definition: "app.probe", ini: "Corps01", fin: view.contacts[0].id }] };
        } }],
    });
    expect(sim.step(0.004).report.ok).toBe(true);
    const id = seen!.contacts[0].id;
    const item = seen!.resolve(id)!;
    expect(seen!.incoming(id, "app.probe")[0].ofin).toBe(item);
    expect(Object.getOwnPropertyDescriptor(item, "physics.contact:pressure")?.value).toBeCloseTo(1962, 8);
    expect(Object.hasOwn(item, "pressure")).toBe(false);
    sim.dispose();
});

test.each([true, false])("a prescribed patch only replaces the solver force while active (%s)", active => {
    const rows = sampleContact().filter(row => active || row.definition !== "physics.transferOnContact");
    if (!active) Object.assign(rows.find(r => r.id === "Contact01")!.values!, { active, gap: 0, normalForce: 0, pressure: 0 });
    const sim = createSimulation(compileModel(createPhysicsSchema(), atRest()), "Systeme01", {
        laws: [{ id: "prescribed", evaluate: () => ({ sessionLinks: rows }) }],
    });
    const { report, snapshot } = sim.step(0.02);
    expect(report.ok).toBe(true);
    expect(snapshot.contacts.filter(c => c.active)).toHaveLength(1);
    expect(snapshot.contacts.find(c => c.active)!.id === "Contact01").toBe(active);
    expect(snapshot.bodies[0].velocity[2]).toBeCloseTo(0, 12);
    expect(snapshot.interfaces[0].coveredArea).toBe(0.01);
    sim.dispose();
});

test("intersecting finite patches with distinct centres fail before any state is published", () => {
    const doc = snowLandingDocument();
    const pads = doc.nodes.find(n => n.id === "Corps01")!.values!.supports as ISupport[];
    pads.push({ ...pads[0], id: "Offset", centerBody: [0.05, 0, -0.1] });
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01");
    const initial = sim.read();
    const result = sim.step(0.12);
    expect(result.report.diagnostics[0].code).toBe("OVERLAPPING_CONTACTS");
    expect(result.report.balance.dissipatedEnergy).toBe(0);
    expect(result.snapshot).toBe(initial);
    sim.dispose();
});

test("settlement has a single producer and cannot start above its limit", () => {
    const doc = snowCompactionDocument();
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01", {
        laws: [{ id: "duplicate", evaluate: view => ({
            fieldRates: [{ fieldId: view.fieldId("Neige01", "settlement")!, rate: 0.01 }],
        }) }],
    });
    const initial = sim.read();
    expect(sim.step(0.002).report.diagnostics[0].code).toBe("MULTIPLE_PRODUCERS");
    expect(sim.read()).toBe(initial);
    sim.dispose();
    doc.nodes.find(n => n.id === "Neige01")!.values!.initialSettlement = 0.03;
    const compiled = compileModel(createPhysicsSchema(), doc);
    expect(() => createSimulation(compiled, "Systeme01")).toThrow(expect.objectContaining({ code: "INVALID_SETTLEMENT" }));
});

test("compaction loss follows the interpolated depth at the pad between two cells", () => {
    const doc = atRest(snowCompactionDocument());
    doc.nodes.push({ id: "Depth", definition: "physics.Field", values: {
        quantityKind: "Length", unit: "m", componentShape: [], initialValue: [0, 0],
        sampling: { kind: "regularGrid", counts: [2, 1], origin: [-0.1, 0], spacing: [0.2, 1], interpolation: "linear" },
    } });
    doc.links.push(
        { id: "grid", definition: "physics.fieldOn", ini: "Depth", fin: "Surface01" },
        { id: "depth", definition: "physics.representationField", ini: "Neige01", fin: "Depth", values: { role: "settlement" } },
    );
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01");
    const dt = 0.001;
    const { report, snapshot } = sim.step(dt);
    expect(report.ok).toBe(true);
    const ds = dt * (1962 - 800) / 2e5;
    expect(snapshot.contacts[0].gap).toBeCloseTo(-0.00981 + ds / 2, 12);
    expect(report.balance.dissipatedEnergy).toBeCloseTo(2000 * ds / 2 * (0.00981 - ds / 4), 12);
    expect(report.balance.energyResidual).toBeCloseTo(0, 12);
    sim.dispose();
});
