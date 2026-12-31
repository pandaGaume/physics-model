/**
 * A contact identity lasts for one uninterrupted use of a support and interface.
 * New automatic contacts must coexist with any earlier contribution from the host.
 */
import { expect, test } from "vitest";
import { compileModel, createPhysicsSchema, type IModelLink, type ISupport } from "@cyanmycelium/physics-model/model";
import { createSimulation, type IReadonlyPhysicalSnapshot } from "@cyanmycelium/physics-model/classical";
import { sampleContact, snowCompactionDocument, snowLandingDocument } from "./classical/drone/snow-landing.js";
import { createBellDocument, createBellSchema } from "./quantum/bell/bell.js";

function scene(bell: boolean, doc = snowLandingDocument()) {
    if (bell) {
        const circuit = createBellDocument();
        doc.nodes.push(...circuit.nodes);
        doc.links.push(...circuit.links, { id: "circuit", definition: "physics.includes", ini: "Systeme01", fin: "Circuit01" });
    }
    const schema = bell ? createBellSchema() : createPhysicsSchema();
    schema.link("app.read", "physics.RigidBody", "physics.Interface", { transient: true });
    schema.link("app.probe", "physics.RigidBody", "physics.contact", { transient: true });
    return { doc, schema, body: doc.nodes.find(n => n.id === "Corps01")!.values! };
}

function imposed(id: string) {
    return sampleContact().map(row => {
        for (const key of ["id", "ini", "fin"] as const) if (row[key] === "Contact01") row[key] = id;
        return row;
    });
}

test.each([false, true])("host identities reserved in flight survive the entire automatic contact family (Bell = %s)", bell => {
    const { doc, schema } = scene(bell, snowCompactionDocument());
    const model = compileModel(schema, doc);
    const control = createSimulation(model, "Systeme01");
    control.step(0.09);
    const landing = control.step(0.01);
    const original = landing.snapshot.contacts[0].id;
    control.dispose();
    for (const suffix of ["", "/target", "/body", "/settlement", "/transfer/Reaction01", "/transfer/Conduction01"]) {
        const occupied = original + suffix;
        const seen: IReadonlyPhysicalSnapshot[] = [];
        const sim = createSimulation(model, "Systeme01", { laws: [{ id: "reader", evaluate(view) {
            seen.push(view);
            return view.clockSeconds ? {} : { sessionLinks: [
                { id: occupied, definition: "app.read", ini: "Corps01", fin: "Surface01" },
            ] };
        } }] });
        expect(sim.step(0.09).snapshot.contacts).toEqual([]);
        const actual = sim.step(0.01);
        expect(actual.report).toEqual(landing.report);
        expect(actual.snapshot.bodies).toEqual(landing.snapshot.bodies);
        const id = actual.snapshot.contacts[0].id;
        expect(id).not.toBe(original);
        expect(sim.step(0.002).snapshot.contacts[0].id).toBe(id);
        const view = seen.at(-1)!;
        expect(view.resolve(occupied)?.class?.id).toBe("app.read");
        expect(view.resolve(id + suffix)).toBeDefined();
        expect(view.resolve(id + suffix)).not.toBe(view.resolve(occupied));
        expect(view.outgoing("Corps01", "physics.contact")[0]).toBe(view.resolve(id));
        if (bell) expect(view.outgoing("QubitA", "quantum.factor")[0].ofin).toBe(view.resolve("EtatInitial"));
        sim.dispose();
    }
});

test.each([false, true])("a stale probe cannot follow a prescribed ID after release (Bell = %s)", bell => {
    const { doc, schema, body } = scene(bell);
    body.collisionEnabled = false;
    let rows = sampleContact(), rejectRelease = false;
    let probes: IModelLink[] | undefined;
    const seen: IReadonlyPhysicalSnapshot[] = [];
    const sim = createSimulation(compileModel(schema, doc), "Systeme01", {
        maxStep: 0.002, laws: [
            { id: "controller", evaluate: () => ({ sessionLinks: rows }) },
            { id: "reader", evaluate(view) {
                seen.push(view);
                if (rejectRelease && !view.contacts.length) throw new Error("Discard the release");
                return probes ? { sessionLinks: probes } : {};
            } },
        ],
    });
    const first = sim.step(0.002);
    expect(first.report.ok).toBe(true);
    rows = [];
    rejectRelease = true;
    expect(sim.step(0.004).report.diagnostics[0].code).toBe("LAW_FAILED");
    expect(sim.read()).toBe(first.snapshot);
    rejectRelease = false;
    rows = sampleContact();
    expect(sim.step(0.002).report.ok).toBe(true);
    const saved = seen.at(-1)!;
    rows = [];
    const released = sim.step(0.002);
    expect(released.snapshot.contacts).toEqual([]);
    probes = [{ id: "probe", definition: "app.probe", ini: "Corps01", fin: "Contact01" }];
    rows = sampleContact();
    expect(sim.step(0.002).report.diagnostics[0]).toMatchObject({ code: "DUPLICATE_ID", subjectId: "Contact01" });
    expect(seen.at(-1)!.resolve("Contact01")).toBeUndefined();
    expect(sim.read()).toBe(released.snapshot);
    rows = imposed("Contact02");
    expect(sim.step(0.002).report.diagnostics[0].code).toBe("INVALID_ENDPOINT");
    expect(sim.read()).toBe(released.snapshot);
    probes[0].fin = "Contact02";
    expect(sim.step(0.002).report.ok).toBe(true);
    expect(sim.step(0.002).report.ok).toBe(true);
    const resumed = seen.at(-1)!;
    expect(resumed.resolve("Contact01")).toBeUndefined();
    expect(resumed.outgoing("Corps01", "app.probe")[0].ofin).toBe(resumed.resolve("Contact02"));
    sim.reset();
    rows = sampleContact();
    probes = undefined;
    expect(sim.step(0.002).report.ok).toBe(true);
    sim.dispose();
    expect(saved.resolve("Contact01")).toBe(saved.outgoing("Corps01", "physics.contact")[0]);
    expect(saved.resolve("Contact02")).toBeUndefined();
});

test("a discarded thermal trial cannot retire the prescribed contact that the shorter step keeps", () => {
    const { doc, schema, body } = scene(true);
    body.collisionEnabled = false;
    doc.links = doc.links.filter(link => link.id !== "ModeleConduction");
    Object.assign(doc.nodes.find(node => node.id === "Conduction01")!.values!.parameters as object, { coefficient: 2.5e6 });
    const kept = imposed("kept").filter(link => link.id !== "ConductionLocale");
    const trials: number[] = [];
    const sim = createSimulation(compileModel(schema, doc), "Systeme01", {
        laws: [{ id: "host", evaluate(view, dt) {
            if (view.revision === 1) trials.push(dt);
            return { sessionLinks: dt > 0.001 ? imposed("candidate") : kept };
        } }],
    });
    expect(sim.step(0.001).snapshot.contacts[0].id).toBe("kept");
    const result = sim.step(0.002);
    expect(result.report.diagnostics).toEqual([]);
    expect(trials).toEqual([0.002, 0.001, 0.001]);
    expect(result.snapshot.contacts[0].id).toBe("kept");
    sim.dispose();
});

test("handovers cannot recycle a contact ID in either direction, even within a single substep", () => {
    const { doc, schema, body } = scene(true);
    body.initialPose = { position: [0, 0, 0.1001], orientation: [0, 0, 0, 1] };
    body.initialVelocity = [0, 0, -0.5];
    const compiled = compileModel(schema, doc);
    const control = createSimulation(compiled, "Systeme01");
    const reserved = control.step(0.002).snapshot.contacts[0].id;
    control.dispose();
    let rows = imposed(reserved);
    const sim = createSimulation(compiled, "Systeme01", {
        laws: [{ id: "controller", evaluate: () => ({ sessionLinks: rows }) }],
    });
    expect(sim.step(0.002).snapshot.contacts[0].id).toBe(reserved);
    rows = [];
    const automatic = sim.step(0.002).snapshot.contacts[0].id;
    expect(automatic).not.toBe(reserved);
    rows = sampleContact();
    const takeover = sim.step(0.002);
    expect(takeover.snapshot.contacts[0].id).toBe("Contact01");
    rows = imposed(automatic);
    expect(sim.step(0.002).report.diagnostics[0]).toMatchObject({ code: "DUPLICATE_ID", subjectId: automatic });
    expect(sim.read()).toBe(takeover.snapshot);
    sim.dispose();
});

test("a host cannot move a live contact identity to another support", () => {
    const { doc, schema, body } = scene(false);
    body.collisionEnabled = false;
    const supports = body.supports as ISupport[];
    supports.push({ ...supports[0], id: "Appui02", centerBody: [0.2, 0, -0.1] });
    const rows = sampleContact();
    const sim = createSimulation(compileModel(schema, doc), "Systeme01", {
        laws: [{ id: "controller", evaluate: () => ({ sessionLinks: rows }) }],
    });
    const first = sim.step(0.002);
    expect(first.report.ok).toBe(true);
    Object.assign(rows.find(r => r.id === "Contact01")!.values!, {
        supportId: "Appui02", patchId: "Zone02", contactPoint: [0.2, 0, 0],
    });
    expect(sim.step(0.002).report.diagnostics[0]).toMatchObject({ code: "DUPLICATE_ID", subjectId: "Contact01" });
    expect(sim.read()).toBe(first.snapshot);
    sim.dispose();
});
