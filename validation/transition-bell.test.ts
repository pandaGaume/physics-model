/**
 * Follow a prescribed patch with independent observer OLINKs while a Bell circuit shares the design.
 * Retirement is atomic for the patch and its probes. An invalid contribution must still roll back.
 */
import { expect, test } from "vitest";
import { compileModel, type IModelLink } from "@cyanmycelium/physics-model/model";
import { createSimulation, type IReadonlyPhysicalSnapshot } from "@cyanmycelium/physics-model/classical";
import { sampleContact, snowLandingDocument } from "./classical/drone/snow-landing.js";
import { createBellDocument, createBellSchema } from "./quantum/bell/bell.js";

function equilibrium(withBell = true) {
    const doc = snowLandingDocument();
    const body = doc.nodes.find(n => n.id === "Corps01")!.values!;
    body.initialPose = { position: [0, 0, 0.09019], orientation: [0, 0, 0, 1] };
    body.initialVelocity = [0, 0, 0];
    if (withBell) {
        const bell = createBellDocument();
        doc.nodes.push(...bell.nodes);
        doc.links.push(...bell.links);
    }
    return doc;
}

function fixture(withBell = true) {
    const doc = equilibrium(withBell);
    const schema = createBellSchema();
    schema.link("app.probe", "physics.RigidBody", "physics.contact", { transient: true });
    schema.link("app.follow", "physics.RigidBody", "app.probe", { transient: true });
    schema.link("app.meter", "physics.RigidBody", "physics.transferOnContact", { transient: true });
    schema.link("app.other", "physics.RigidBody", "physics.Interface", { transient: true });
    schema.link("app.pair", "physics.contact", "physics.contact", { transient: true });
    schema.attribute("app.probe", "index", { kind: "integer", required: true });
    return compileModel(schema, doc);
}

function measurement(withBell: boolean, targetMedium: boolean) {
    const schema = createBellSchema();
    schema.link("app.measure", "physics.RigidBody", targetMedium ? "physics.Medium" : "physics.Interface", { transient: true });
    schema.attribute("app.measure", "active", { kind: "boolean" });
    schema.attribute("app.measure", "supportId", { kind: "string" });
    schema.link("app.target", "app.measure", "physics.contact", { transient: true, minOut: 1, maxOut: 1 });
    const rows: IModelLink[] = [{
        id: "measure", definition: "app.measure", ini: "Corps01", fin: targetMedium ? "Neige01" : "Surface01",
        values: { active: !targetMedium, supportId: "Appui01" },
    }];
    return { compiled: compileModel(schema, equilibrium(withBell)), rows };
}

test.each([[false, false], [true, false], [false, true], [true, true]])(
    "a required automatic target survives a measure (Bell %s, medium %s)", (withBell, targetMedium) => {
        const { compiled, rows } = measurement(withBell, targetMedium);
        const seen: IReadonlyPhysicalSnapshot[] = [];
        const sim = createSimulation(compiled, "Systeme01", { laws: [{ id: "observer", evaluate(view) {
            seen.push(view);
            return view.revision ? {} : { sessionLinks: [
                { id: "target", definition: "app.target", ini: "measure", fin: view.contacts[0].id }, ...rows,
            ] };
        } }] });
        const before = sim.read();
        for (let i = 0; i < 2; i++) {
            const result = sim.step(0.002);
            expect(result.report.diagnostics).toEqual([]);
            expect(result.report.balance.externalWork).toBe(0);
            expect(result.snapshot.contacts.map(c => c.id)).toEqual([before.contacts[0].id]);
        }
        expect(seen[1].outgoing("measure", "app.target").map(link => link.ofin?.id)).toEqual([before.contacts[0].id]);
        expect(seen[1].getProperty("measure", "app.measure.active")).toBe(!targetMedium);
        if (withBell) expect(seen[1].resolve("QubitA")).toBe(seen[0].resolve("QubitA"));
        sim.dispose();
    },
);

test.each(["retired", "duplicate"])("a %s target violates the final cardinality and rolls back", mode => {
    const { compiled, rows } = measurement(true, false);
    const sim = createSimulation(compiled, "Systeme01", { laws: [{ id: "observer", evaluate(view) {
        const target = { id: "target", definition: "app.target", ini: "measure", fin: view.contacts[0].id };
        const more = mode === "retired" ? sampleContact() : [{ ...target, id: "duplicate" }];
        return { sessionLinks: [...rows, target, ...more] };
    } }] });
    const before = sim.read();
    const result = sim.step(0.002);
    expect(result.report.diagnostics[0]).toMatchObject({ code: "INVALID_INSTANCE", subjectId: "measure" });
    expect(result.report.diagnostics[0].message).toContain(mode === "retired" ? "minOut" : "maxOut");
    expect(result.snapshot).toBe(before);
    sim.dispose();
});

function probe(fin: string): IModelLink {
    return { id: "sense", definition: "app.probe", ini: "Corps01", fin, values: { index: 1 } };
}

test.each([false, true])("solver IDs stay reserved at takeover with or without observers (Bell %s)", withBell => {
    const compiled = fixture(withBell);
    for (const target of ["none", "contact", "transfer"]) {
        for (const collision of ["contact", "transfer", "none"]) {
            const seen: IReadonlyPhysicalSnapshot[] = [];
            let reserved: string | undefined;
            const sim = createSimulation(compiled, "Systeme01", { laws: [{ id: "host", evaluate(view) {
                seen.push(view);
                if (view.revision) return {};
                const contact = view.contacts[0].id;
                const transfer = view.incoming(contact, "physics.transferOnContact")[0].id;
                const rows = sampleContact();
                // A shared prefix is valid. Only an exact match belongs to the solver.
                const next = collision === "contact" ? contact : contact + "/prescribed";
                for (const row of rows) {
                    if (row.id === "Contact01") row.id = next;
                    if (row.ini === "Contact01") row.ini = next;
                    if (row.fin === "Contact01") row.fin = next;
                }
                if (collision === "contact") reserved = contact;
                if (collision === "transfer") {
                    rows.find(row => row.id === "ReactionLocale")!.id = transfer;
                    reserved = transfer;
                }
                if (target === "contact") rows.push(probe(contact));
                if (target === "transfer") rows.push({ id: "sense", definition: "app.meter", ini: "Corps01", fin: transfer });
                return { sessionLinks: rows };
            } }] });
            const before = sim.read();
            const { report, snapshot } = sim.step(0.002);
            if (collision === "none") {
                expect(report.diagnostics).toEqual([]);
                expect(report.balance.externalWork).toBeCloseTo(-0.0962361, 12);
                expect(snapshot.contacts[0].id).toBe(before.contacts[0].id + "/prescribed");
                expect(sim.step(0.002).report.ok).toBe(true);
                expect(seen[1].resolve("sense")).toBeUndefined();
                if (withBell) expect(seen[1].resolve("QubitA")).toBe(seen[0].resolve("QubitA"));
            } else {
                expect(report).toMatchObject({
                    ok: false, diagnostics: [{ code: "DUPLICATE_ID", subjectId: reserved }], balance: { externalWork: 0 },
                });
                expect(snapshot).toBe(before);
            }
            sim.dispose();
        }
    }
});

test.each([true, false])("a specialized patch resolves its qualified aliases independently of app.audit.active (%s)", auditEnabled => {
    const schema = createBellSchema(), doc = equilibrium();
    const audit = schema.link("app.audit", "physics.RigidBody", "physics.Interface", { transient: true });
    schema.attribute("app.audit", "active", { kind: "boolean" });
    schema.attribute("app.audit", "supportId", { kind: "string" });
    schema.link("app.patch", "physics.RigidBody", "physics.Interface", { transient: true }).extends =
        [audit, schema.definition("physics.contact")!];
    schema.link("app.probe", "physics.RigidBody", "physics.contact", { transient: true });
    schema.attribute("app.probe", "index", { kind: "integer", required: true });
    schema.attribute("physics.RigidBody", "auditEnabled", { kind: "boolean" });
    schema.attribute("physics.RigidBody", "pad", { kind: "string" });
    doc.properties = [
        { id: "state", owner: "Corps01", att: "physics.RigidBody.auditEnabled", value: auditEnabled },
        { id: "pad", owner: "Corps01", att: "physics.RigidBody.pad", value: "Appui01" },
    ];
    const patch = sampleContact(), contact = patch.find(row => row.id === "Contact01")!;
    contact.definition = "app.patch";
    delete contact.values!.supportId;
    contact.values!["app.audit:supportId"] = "unrelated";
    contact.refs = { active: "state", "physics.contact:supportId": "pad" };
    const seen: IReadonlyPhysicalSnapshot[] = [];
    const sim = createSimulation(compileModel(schema, doc), "Systeme01", { laws: [{ id: "observer", evaluate(view) {
        seen.push(view);
        return view.revision ? {} : { sessionLinks: [probe(view.contacts[0].id), ...patch] };
    } }] });
    expect(sim.step(0.002).report.diagnostics).toEqual([]);
    expect(sim.step(0.002).report.diagnostics).toEqual([]);
    expect(seen[1].contacts.map(c => c.id)).toEqual(["Contact01"]);
    expect(seen[1].getProperty("Contact01", "app.audit.active")).toBe(auditEnabled);
    expect(seen[1].getProperty("Contact01", "app.audit.supportId")).toBe("unrelated");
    expect(seen[1].getProperty("Contact01", "physics.contact.supportId")).toBe("Appui01");
    expect(seen[1].getProperty("Contact01", "physics.contact.active")).toBeUndefined();
    expect(seen[1].resolve("sense")).toBeUndefined();
    sim.dispose();
});

test.each(["automatic", "replacement", "retained"])("a host patch with observers becomes %s", mode => {
    const compiled = fixture();
    const seen: IReadonlyPhysicalSnapshot[] = [];
    const next = mode === "automatic" ? [] : sampleContact();
    if (mode === "replacement") {
        for (const row of next) {
            if (row.ini === "Contact01") row.ini = "next";
            if (row.fin === "Contact01") row.fin = "next";
            row.id = row.id === "Contact01" ? "next" : row.id + "-next";
        }
    }
    const controller = { id: "control", evaluate(view: IReadonlyPhysicalSnapshot) {
        if (view.revision === 0) return { sessionLinks: sampleContact() };
        return view.revision === 1 ? { sessionLinks: next } : {};
    } };
    const control = createSimulation(compiled, "Systeme01", { laws: [controller] });
    const sim = createSimulation(compiled, "Systeme01", {
        laws: [controller, { id: "observe", evaluate(view) {
            seen.push(view);
            if (view.revision !== 1) return {};
            const id = view.contacts[0].id;
            const transfer = view.incoming(id, "physics.transferOnContact")[0].id;
            const sessionLinks = [
                { id: "follow", definition: "app.follow", ini: "Corps01", fin: "sense" },
                probe(id),
                { id: "meter", definition: "app.meter", ini: "Corps01", fin: transfer },
                { id: "keep", definition: "app.other", ini: "Corps01", fin: "Surface01" },
            ];
            if (mode === "replacement") sessionLinks.push({ id: "pair", definition: "app.pair", ini: id, fin: "next" });
            return { sessionLinks };
        } }],
    });
    for (let i = 0; i < 3; i++) {
        const actual = sim.step(0.002);
        expect(actual.report.diagnostics).toEqual([]);
        expect(actual).toEqual(control.step(0.002));
        if (i === 1) expect(actual.report.balance.externalWork).toBeCloseTo(mode === "automatic" ? 0.0962361 : 0, 12);
    }
    const [, before, after] = seen;
    expect(before.resolve("Contact01")).toBeDefined();
    expect(before.resolve("sense")).toBeUndefined();
    expect(after.resolve("keep")).toBeDefined();
    for (const id of ["Contact01", "sense", "follow", "meter"]) {
        expect(!!after.resolve(id)).toBe(mode === "retained");
    }
    expect(after.resolve("pair")).toBeUndefined();
    expect(after.outgoing("QubitA", "quantum.factor")[0]).toBe(before.outgoing("QubitA", "quantum.factor")[0]);
    sim.dispose();
    control.dispose();
});

test("a previous probe expires with its host patch and cannot be targeted again", () => {
    const seen: IReadonlyPhysicalSnapshot[] = [];
    const sim = createSimulation(fixture(), "Systeme01", { laws: [{ id: "host", evaluate(view) {
        seen.push(view);
        if (!view.revision) return { sessionLinks: [...sampleContact(), probe("Contact01")] };
        return { sessionLinks: [{ id: "follow", definition: "app.follow", ini: "Corps01", fin: "sense" }] };
    } }] });
    expect(sim.step(0.002).report.ok).toBe(true);
    const released = sim.step(0.002);
    expect(released.report.ok).toBe(true);
    expect(released.report.balance.externalWork).toBeCloseTo(0.0962361, 12);
    const stale = sim.step(0.002);
    expect(stale.report.diagnostics[0]?.code).toBe("INVALID_ENDPOINT");
    expect(stale.snapshot).toBe(released.snapshot);
    expect(seen[1].resolve("sense")).toBeDefined();
    expect(seen[2].resolve("sense")).toBeUndefined();
    expect(seen[2].resolve("follow")).toBeUndefined();
    sim.dispose();
});

test.each([
    [{ definition: "app.unknown" }, "INVALID_DEFINITION"],
    [{ ini: "Patin01" }, "INVALID_INSTANCE"],
    [{ values: { unknown: true } }, "INVALID_ATTRIBUTE"],
    [{ values: {} }, "INVALID_INSTANCE"],
    [{ values: { index: 0.5 } }, "INVALID_VALUE"],
    [{ id: "QubitA" }, "DUPLICATE_ID"],
] as const)("a malformed probe cannot escape diagnostics at takeover (%o)", (change, code) => {
    const sim = createSimulation(fixture(), "Systeme01", { laws: [{ id: "host", evaluate(view) {
        const row = { ...probe(view.contacts[0].id), ...change };
        return { sessionLinks: [...sampleContact(), row] };
    } }] });
    const before = sim.read();
    const { report, snapshot } = sim.step(0.002);
    expect(report).toMatchObject({ ok: false, diagnostics: [{ code }], balance: { externalWork: 0 } });
    expect(snapshot).toBe(before);
    sim.dispose();
});
