/**
 * Compares prescribed loads with automatic reactions for the same snow and interface.
 * Both sources must obey area budgets, field ownership and the pressure at the start of the step.
 */
import { expect, test } from "vitest";
import { compileModel, createPhysicsSchema, type IModelDocument, type ISupport } from "@cyanmycelium/physics-model/model";
import { createSimulation, type ISimulationSnapshot } from "@cyanmycelium/physics-model/classical";
import { sampleContact, snowCompactionDocument, snowLandingDocument } from "./snow-landing.js";

function place(doc: IModelDocument) {
    const body = doc.nodes.find(n => n.id === "Corps01")!.values!;
    body.initialPose = { position: [0, 0, 0.09019], orientation: [0, 0, 0, 1] };
    body.initialVelocity = [0, 0, 0];
    return body;
}

function depth(s: ISimulationSnapshot) {
    return s.fields.find(field => field.bindings.some(b => b.role === "settlement"))!.value;
}

function otherPad(doc: IModelDocument, offset: number) {
    const supports = doc.nodes.find(n => n.id === "Corps01")!.values!.supports as ISupport[];
    supports.push({ ...supports[0], id: "Appui02", centerBody: [offset, 0, -0.1] });
    const extra = sampleContact();
    for (const row of extra) {
        row.id += "B";
        if (row.ini === "Contact01") row.ini += "B";
        if (row.fin === "Contact01") row.fin += "B";
        if (row.definition === "physics.contact") {
            Object.assign(row.values!, { supportId: "Appui02", patchId: "Zone02", contactPoint: [offset, 0, 0] });
        }
    }
    return extra;
}

test.each(["template", "direct"])("prescribed %s pressure drives compaction once and stops on removal", mode => {
    const doc = snowCompactionDocument();
    const body = place(doc);
    const automatic = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01");
    if (mode === "direct") {
        doc.links = doc.links.filter(l => l.id !== "ModeleReaction");
        body.collisionEnabled = false;
    }
    const prescribed = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01", {
        laws: [{ id: "host", evaluate: view => ({ sessionLinks: view.clockSeconds === 0 ? sampleContact() : [] }) }],
    });
    const expected = automatic.step(0.001), actual = prescribed.step(0.001);
    expect(expected.report.ok && actual.report.ok).toBe(true);
    expect(depth(actual.snapshot)).toBeCloseTo(5.81e-6, 14);
    expect(depth(actual.snapshot)).toBeCloseTo(depth(expected.snapshot) as number, 14);
    expect(actual.snapshot.interfaces).toEqual(expected.snapshot.interfaces);
    const removed = prescribed.step(0.001);
    expect(removed.report.ok).toBe(true);
    if (mode === "direct") {
        expect(depth(removed.snapshot)).toBe(depth(actual.snapshot));
        expect(removed.snapshot.interfaces[0].exposedArea).toBe(4);
    } else {
        expect(removed.snapshot.contacts[0].id).not.toBe("Contact01");
        expect(depth(removed.snapshot)).toBeCloseTo(depth(automatic.step(0.001).snapshot) as number, 14);
    }
    automatic.dispose();
    prescribed.dispose();
});

test("persistent pressure links use the current SI sample before integrating a rate", () => {
    const doc = snowCompactionDocument();
    place(doc);
    doc.nodes.push({ id: "P", definition: "physics.Field", values: {
        quantityKind: "Pressure", unit: "kPa", initialValue: 1.2, componentShape: [], sampling: { kind: "uniform" },
    } });
    doc.links.push(
        { id: "member", definition: "physics.includes", ini: "Systeme01", fin: "P" },
        { id: "support", definition: "physics.fieldOn", ini: "P", fin: "Surface01" },
    );
    const rows = sampleContact();
    delete rows.find(row => row.id === "Contact01")!.values!.pressure;
    rows.push({ id: "read", definition: "physics.contactField", ini: "Contact01", fin: "P", values: { role: "pressure" } });
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01", {
        laws: [{ id: "host", evaluate(view) {
            if (view.clockSeconds === 0) return { sessionLinks: rows };
            return { fieldRates: [{ fieldId: "P", rate: 200000 }] };
        } }],
    });
    // Two 1.5 ms substeps see 1,200 Pa. The next 1 ms starts at 1,500 Pa.
    const { report, snapshot } = sim.step(0.003);
    expect(report).toMatchObject({ ok: true, substeps: 2 });
    expect(depth(snapshot)).toBeCloseTo(6e-6, 14);
    expect(snapshot.contacts[0].pressure).toBeCloseTo(1500, 10);
    const last = sim.step(0.001);
    expect(last.report.ok).toBe(true);
    expect(depth(last.snapshot)).toBeCloseTo(9.5e-6, 14);
    sim.dispose();
});

test.each([true, false])("prescribed discs must be disjoint even without a penalty template (%s)", template => {
    const doc = snowLandingDocument();
    place(doc).collisionEnabled = false;
    if (!template) doc.links = doc.links.filter(l => l.id !== "ModeleReaction");
    const extra = otherPad(doc, 0.2);
    const point = extra.find(row => row.definition === "physics.contact")!.values!;
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01", {
        laws: [{ id: "host", evaluate: () => ({ sessionLinks: [...sampleContact(), ...extra] }) }],
    });
    const accepted = sim.step(0.001);
    expect(accepted.report.ok).toBe(true);
    expect(accepted.snapshot.interfaces[0]).toMatchObject({ coveredArea: 0.02, exposedArea: 3.98 });
    point.contactPoint = [0.05, 0, 0];
    const rejected = sim.step(0.001);
    expect(rejected.report.diagnostics[0].code).toBe("OVERLAPPING_CONTACTS");
    expect(sim.read()).toBe(accepted.snapshot);
    sim.dispose();
});

test.each([true, false])("a uniform snow field cannot distinguish two writers, including mixed sources (%s)", mixed => {
    const doc = snowCompactionDocument();
    const extra = otherPad(doc, 0.2);
    const body = place(doc);
    body.collisionEnabled = false;
    if (mixed) {
        body.collisionEnabled = true;
        // Only the second support starts in contact. The host prescribes the first.
        const supports = body.supports as ISupport[];
        supports[0] = { ...supports[0], centerBody: [0, 0, 0] };
    }
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01", {
        laws: [{ id: "host", evaluate: () => ({ sessionLinks: mixed ? sampleContact() : [...sampleContact(), ...extra] }) }],
    });
    const before = sim.read();
    const rejected = sim.step(0.001);
    expect(rejected.report.diagnostics[0].code).toBe("OVERLAPPING_CONTACTS");
    expect(sim.read()).toBe(before);
    sim.dispose();
});

test("moving contacts with stable identifiers still reject a new overlap and roll back all substeps", () => {
    const doc = snowLandingDocument();
    const first = place(doc);
    doc.links = doc.links.filter(link => link.id !== "ModeleConduction");
    doc.nodes.push({
        id: "Corps02", definition: "physics.RigidBody", values: {
            ...first, initialPose: { position: [0.12, 0, 0.09019], orientation: [0, 0, 0, 1] },
            initialVelocity: [-2, 0, 0],
            supports: [{ id: "Appui02", kind: "point", centerBody: [0, 0, -0.1], patchArea: 0.01 }],
        },
    });
    doc.links.push({ id: "other", definition: "physics.includes", ini: "Systeme01", fin: "Corps02" });
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01");
    const initial = sim.read();
    expect(initial.contacts).toHaveLength(2);
    const { report } = sim.step(0.004);
    expect(report.substeps).toBe(2);
    expect(report.diagnostics[0].code).toBe("OVERLAPPING_CONTACTS");
    expect(sim.read()).toBe(initial);
    sim.dispose();
});
