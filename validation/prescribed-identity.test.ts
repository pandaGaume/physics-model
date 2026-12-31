/**
 * A prescribed contact can slide without moving its probes to another patch.
 * Rejected controller updates leave the last published graph and saved views intact.
 */
import { expect, test } from "vitest";
import { compileModel, createPhysicsSchema, type IModelLink } from "@cyanmycelium/physics-model/model";
import { createSimulation, type IReadonlyPhysicalSnapshot } from "@cyanmycelium/physics-model/classical";
import { sampleContact, snowLandingDocument } from "./classical/drone/snow-landing.js";
import { createBellDocument, createBellSchema } from "./quantum/bell/bell.js";

function scene(bell: boolean) {
    const doc = snowLandingDocument();
    if (bell) {
        const circuit = createBellDocument();
        doc.nodes.push(...circuit.nodes);
        doc.links.push(...circuit.links, { id: "circuit", definition: "physics.includes", ini: "Systeme01", fin: "Circuit01" });
    }
    const body = doc.nodes.find(n => n.id === "Corps01")!.values!;
    body.collisionEnabled = false;
    body.initialPose = { position: [0, 0, 0.09019], orientation: [0, 0, 0, 1] };
    body.initialVelocity = [0, 0, 0];
    const schema = bell ? createBellSchema() : createPhysicsSchema();
    return { doc, schema };
}

function checkFactors(view: IReadonlyPhysicalSnapshot) {
    const state = view.resolve("EtatInitial");
    expect(state).toBeDefined();
    for (const [index, id] of ["QubitA", "QubitB"].entries()) {
        const factor = view.outgoing(id, "quantum.factor")[0];
        expect(factor.ofin).toBe(state);
        expect(view.getProperty(factor.id, "quantum.factor.index")).toBe(index);
    }
}

function patch(side: "left" | "right", id: string, y = 0): IModelLink[] {
    const rows = sampleContact();
    for (const row of rows) {
        if (row.id === "Contact01") {
            row.id = id;
            Object.assign(row.values!, {
                patchId: side, contactPoint: [side === "left" ? -0.1 : 0.1, y, 0],
                area: 0.005, normalForce: 9.81, pressure: 1962,
            });
        } else row.id += "-" + side;
        if (row.ini === "Contact01") row.ini = id;
        if (row.fin === "Contact01") row.fin = id;
    }
    return rows;
}

test.each([false, true])("two prescribed patches may slide but cannot swap live IDs (Bell = %s)", bell => {
    const { doc, schema } = scene(bell);
    schema.link("app.probe", "physics.RigidBody", "physics.contact", { transient: true });
    let rows = [...patch("left", "A"), ...patch("right", "B")];
    const views: IReadonlyPhysicalSnapshot[] = [];
    const sim = createSimulation(compileModel(schema, doc), "Systeme01", { laws: [
        { id: "controller", evaluate: () => ({ sessionLinks: rows }) },
        { id: "reader", evaluate(view) {
            views.push(view);
            const left = view.contacts.find(contact => contact.patchId === "left");
            return left ? { sessionLinks: [{ id: "probe", definition: "app.probe", ini: "Corps01", fin: left.id }] } : {};
        } },
    ] });
    const first = sim.step(0.001);
    expect(first.report.diagnostics).toEqual([]);
    expect(first.snapshot.contacts).toHaveLength(2);
    rows = [...patch("left", "B"), ...patch("right", "A")];
    expect(sim.step(0.001).report.diagnostics[0]).toMatchObject({ code: "DUPLICATE_ID", subjectId: "A" });
    expect(sim.read()).toBe(first.snapshot);
    const saved = views.at(-1)!;
    rows = [...patch("left", "A", 0.001), ...patch("right", "B", 0.001)];
    expect(sim.step(0.001).report.diagnostics).toEqual([]);
    expect(sim.step(0.001).report.diagnostics).toEqual([]);
    const current = views.at(-1)!;
    sim.dispose();
    expect(saved.resolve("probe")).toBeUndefined();
    expect(saved.getProperty("A", "physics.contact.contactPoint")).toEqual([-0.1, 0, 0]);
    expect(current.outgoing("Corps01", "app.probe")[0].ofin).toBe(current.resolve("A"));
    expect(current.getProperty("A", "physics.contact.patchId")).toBe("left");
    expect(current.getProperty("A", "physics.contact.contactPoint")).toEqual([-0.1, 0.001, 0]);
    if (bell) for (const view of views) checkFactors(view);
});

for (const [kind, auxiliary] of [
    ["physics.contactTargetMedium", "MilieuCible"],
    ["physics.transferOnContact", "ConductionLocale"],
] as const) {
    test.each([false, true])(`a late probe cannot follow ${kind} into another contact (Bell = %s)`, bell => {
        const { doc, schema } = scene(bell);
        schema.link("app.read", "physics.RigidBody", kind, { transient: true });
        let rows = sampleContact();
        let target: string | undefined;
        const views: IReadonlyPhysicalSnapshot[] = [];
        const sim = createSimulation(compileModel(schema, doc), "Systeme01", { laws: [
            { id: "controller", evaluate: () => ({ sessionLinks: rows }) },
            { id: "reader", evaluate(view) {
                views.push(view);
                return target ? { sessionLinks: [{ id: "probe", definition: "app.read", ini: "Corps01", fin: target }] } : {};
            } },
        ] });
        const first = sim.step(0.001);
        expect(first.snapshot.contacts[0].id).toBe("Contact01");
        const next = sampleContact();
        for (const row of next) {
            if (row.id === "Contact01") row.id = "Contact02";
            else if (row.id !== auxiliary) row.id += "-2";
            if (row.ini === "Contact01") row.ini = "Contact02";
            if (row.fin === "Contact01") row.fin = "Contact02";
        }
        // Only the relation named by the late probe keeps its previous ID.
        rows = next;
        target = auxiliary;
        const duplicate = { code: "DUPLICATE_ID", subjectId: auxiliary };
        expect(sim.step(0.001).report.diagnostics[0]).toMatchObject(duplicate);
        expect(sim.read()).toBe(first.snapshot);
        const saved = views.at(-1)!;
        rows = [];
        target = undefined;
        const released = sim.step(0.001);
        expect(released.snapshot.contacts).toEqual([]);

        rows = next;
        target = auxiliary;
        expect(sim.step(0.001).report.diagnostics[0]).toMatchObject(duplicate);
        expect(views.at(-1)!.resolve(auxiliary)).toBeUndefined();
        expect(sim.read()).toBe(released.snapshot);
        rows.find(row => row.id === auxiliary)!.id += "-2";
        expect(sim.step(0.001).report.diagnostics[0].code).toBe("INVALID_ENDPOINT");
        expect(sim.read()).toBe(released.snapshot);
        target = auxiliary + "-2";
        expect(sim.step(0.001).report.diagnostics).toEqual([]);
        expect(sim.step(0.001).report.diagnostics).toEqual([]);
        const resumed = views.at(-1)!;
        sim.reset();
        rows = sampleContact();
        target = auxiliary;
        expect(sim.step(0.001).report.diagnostics).toEqual([]);
        sim.dispose();
        expect(saved.resolve(auxiliary)).toBeDefined();
        expect(saved.resolve("Contact02")).toBeUndefined();
        expect(resumed.resolve(auxiliary)).toBeUndefined();
        expect(resumed.resolve("Contact01")).toBeUndefined();
        expect(resumed.outgoing("Corps01", "app.read")[0].ofin).toBe(resumed.resolve(auxiliary + "-2"));
        if (bell) for (const view of views) checkFactors(view);
    });
}

for (const incoming of [false, true]) {
    const minimum = incoming ? "minIn" : "minOut";
    test.each([false, true])(`a late observer loses its last ${minimum} conduction on a retained patch (Bell = %s)`, bell => {
        const { doc, schema } = scene(bell);
        const source = incoming ? "physics.transferOnContact" : "app.measure";
        const target = incoming ? "app.measure" : "physics.transferOnContact";
        schema.link("app.measure", "physics.RigidBody", "physics.Interface", { transient: true });
        const role = schema.link("app.target", source, target, { transient: true, [minimum]: 1 });
        schema.link("app.track", source, target, { transient: true }).extends = [role];
        schema.link("app.watch", "physics.RigidBody", "app.measure", { transient: true });
        schema.link("app.read", "physics.RigidBody", "physics.contactTargetMedium", { transient: true });
        const measure = { id: "measure", definition: "app.measure", ini: "Corps01", fin: "Surface01" };
        const watch = { id: "watch", definition: "app.watch", ini: "Corps01", fin: "measure" };
        let rows = [...patch("left", "A"), ...patch("right", "B"), measure];
        for (const side of ["left", "right"]) {
            const id = "ConductionLocale-" + side;
            rows.push({ id: side, definition: "app.track", ini: incoming ? id : "measure", fin: incoming ? "measure" : id });
        }
        const views: IReadonlyPhysicalSnapshot[] = [];
        const sim = createSimulation(compileModel(schema, doc), "Systeme01", { laws: [
            { id: "controller", evaluate: () => ({ sessionLinks: rows }) },
            { id: "observer", evaluate(view) {
                views.push(view);
                return view.revision === 1 ? { sessionLinks: [watch] } : {};
            } },
        ] });
        const first = sim.step(0.001);
        expect(first.report.diagnostics).toEqual([]);
        expect(first.snapshot.transfers.map(t => t.contactId).sort()).toEqual(["A", "B"]);
        // Replacing a required medium binding does not end B or its conduction.
        rows = patch("right", "B");
        rows.find(row => row.id === "MilieuCible-right")!.id = "replacement";
        expect(sim.step(0.001).report.diagnostics[0]).toMatchObject({ code: "INVALID_ENDPOINT", subjectId: "watch" });
        expect(sim.read()).toBe(first.snapshot);

        // A re-submitted measurement is still required to supply a target.
        rows = rows.filter(row => row.id !== "ConductionLocale-right");
        rows.push(measure);
        expect(sim.step(0.001).report.diagnostics[0]).toMatchObject({ code: "INVALID_INSTANCE", subjectId: "measure" });
        expect(sim.read()).toBe(first.snapshot);
        rows.pop();
        const stopped = sim.step(0.001);
        expect(stopped.report.diagnostics).toEqual([]);
        expect(stopped.snapshot.contacts.map(c => c.id)).toEqual(["B"]);
        expect(stopped.snapshot.transfers).toEqual([]);
        expect(sim.step(0.001).report.diagnostics).toEqual([]);
        sim.dispose();
        const before = views[1], after = views.at(-1)!;
        for (const id of ["A", "ConductionLocale-left", "ConductionLocale-right", "left", "right", "measure"]) {
            expect(before.resolve(id)).toBeDefined();
            expect(after.resolve(id)).toBeUndefined();
        }
        expect(after.resolve("watch")).toBeUndefined();
        expect(after.incoming("B", "physics.transferOnContact").map(r => r.id)).toEqual(["ReactionLocale-right"]);
        if (bell) for (const view of views) checkFactors(view);
    });
}

test("the addressable relation of an automatic contact cannot be reused by the next controller", () => {
    const { doc, schema } = scene(true);
    doc.nodes.find(n => n.id === "Corps01")!.values!.collisionEnabled = true;
    schema.link("app.read", "physics.contactTargetMedium", "physics.RigidBody", { transient: true });
    let rows: IModelLink[] | undefined;
    let id: string | undefined;
    const sim = createSimulation(compileModel(schema, doc), "Systeme01", { laws: [{
        id: "controller", evaluate(view) {
            if (!id && view.contacts.length) id = view.outgoing(view.contacts[0].id, "physics.contactTargetMedium")[0].id;
            return rows ? { sessionLinks: rows } : {};
        },
    }] });
    const flight = sim.step(0.1, [{ bodyId: "Corps01", force: [0, 0, 60] }]);
    expect(flight.report.diagnostics).toEqual([]);
    expect(flight.snapshot.contacts).toEqual([]);
    expect(id).toBeDefined();
    rows = sampleContact();
    rows.find(row => row.id === "MilieuCible")!.id = id!;
    expect(sim.step(0.001).report.diagnostics[0]).toMatchObject({ code: "DUPLICATE_ID", subjectId: id });
    expect(sim.read()).toBe(flight.snapshot);
    sim.dispose();
});

test("inherited targets survive a failed release and expire on commit without reserving probe names", () => {
    const { doc, schema } = scene(true);
    schema.link("app.medium", "physics.contact", "physics.Medium", { transient: true }).extends =
        [schema.definition("physics.contactTargetMedium")!];
    schema.link("app.read", "physics.RigidBody", "physics.contactTargetMedium", { transient: true });
    const rows = sampleContact(), target = rows.find(row => row.id === "MilieuCible")!;
    target.definition = "app.medium";
    const probe = { id: "reader", definition: "app.read", ini: "Corps01", fin: target.id };
    let release = false, reject = false;
    const sim = createSimulation(compileModel(schema, doc), "Systeme01", { maxStep: 0.001, laws: [{
        id: "controller", evaluate(view) {
            if (reject && !view.contacts.length) throw new Error("Discard the release");
            return { sessionLinks: release ? [] : [...rows, probe] };
        },
    }] });
    const first = sim.step(0.001);
    expect(first.report.diagnostics).toEqual([]);
    release = reject = true;
    expect(sim.step(0.002).report.diagnostics[0].code).toBe("LAW_FAILED");
    expect(sim.read()).toBe(first.snapshot);
    release = reject = false;
    expect(sim.step(0.001).report.diagnostics).toEqual([]);
    release = true;
    expect(sim.step(0.001).snapshot.contacts).toEqual([]);
    release = false;
    for (const row of rows) {
        for (const key of ["ini", "fin", "id"] as const) if (row[key] === "Contact01") row[key] = "Contact02";
    }
    expect(sim.step(0.001).report.diagnostics[0]).toMatchObject({ code: "DUPLICATE_ID", subjectId: target.id });
    target.id = probe.fin = "MilieuCible2";
    expect(sim.step(0.001).report.diagnostics).toEqual([]);
    sim.dispose();
});
