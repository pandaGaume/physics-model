/**
 * A measurement needs a contact through an inherited role. An observer can still
 * reference the old measurement in the same step that replaces its last contact.
 */
import { expect, test } from "vitest";
import { compileModel, createPhysicsSchema, type IModelLink, type ISupport } from "@cyanmycelium/physics-model/model";
import { createSimulation, type IReadonlyPhysicalSnapshot } from "@cyanmycelium/physics-model/classical";
import { sampleContact, snowLandingDocument } from "./classical/drone/snow-landing.js";
import { createBellDocument, createBellSchema } from "./quantum/bell/bell.js";

const measure = { id: "measure", definition: "app.measure", ini: "Corps01", fin: "Surface01" };
const watch = { id: "watch", definition: "app.watch", ini: "Corps01", fin: "measure", values: { index: 1 } };
const follow = { id: "follow", definition: "app.follow", ini: "Corps01", fin: "watch" };

function fixture(bell: boolean, incoming: boolean, prescribed: boolean, twoPads = false, required = 1) {
    const doc = snowLandingDocument(), schema = bell ? createBellSchema() : createPhysicsSchema();
    if (bell) {
        const circuit = createBellDocument();
        doc.nodes.push(...circuit.nodes);
        doc.links.push(...circuit.links, { id: "circuit", definition: "physics.includes", ini: "Systeme01", fin: "Circuit01" });
    }
    const body = doc.nodes.find(n => n.id === "Corps01")!.values!;
    body.initialPose = { position: [0, 0, 0.09019], orientation: [0, 0, 0, 1] };
    body.initialVelocity = [0, 0, 0];
    const pads = body.supports as ISupport[];
    if (twoPads) pads.push({ ...pads[0], id: "Appui02", centerBody: [0.2, 0, -0.1] });
    schema.link("app.measure", "physics.RigidBody", "physics.Interface", { transient: true });
    const [source, target] = incoming ? ["physics.contact", "app.measure"] : ["app.measure", "physics.contact"];
    const minimum = incoming ? { minIn: required } : { minOut: required };
    const role = schema.link("app.target", source, target, { transient: true, ...minimum });
    schema.link("app.track", source, target, { transient: true }).extends = [role];
    schema.link("app.watch", "physics.RigidBody", "app.measure", { transient: true });
    schema.attribute("app.watch", "index", { kind: "integer", required: true });
    schema.link("app.follow", "physics.RigidBody", "app.watch", { transient: true });

    const views: IReadonlyPhysicalSnapshot[] = [];
    const replacement = prescribed ? [] : sampleContact();
    const late: IModelLink[] = [follow, watch];
    const sim = createSimulation(compileModel(schema, doc), "Systeme01", { laws: [
        { id: "controller", evaluate(view) {
            views.push(view);
            if (view.revision === 1) return { sessionLinks: replacement };
            if (view.revision) return {};
            const ids = prescribed ? ["Contact01"] : view.contacts.map(c => c.id);
            const targets = ids.map((id, i) => ({
                id: "target" + i, definition: "app.track", ini: incoming ? id : "measure", fin: incoming ? "measure" : id,
            }));
            const contacts = prescribed ? sampleContact() : [];
            return { sessionLinks: [...targets, measure, ...contacts] };
        } },
        { id: "observer", evaluate: view => view.revision === 1 ? { sessionLinks: late } : {} },
    ] });
    expect(sim.step(0.001).report.diagnostics).toEqual([]);
    return { sim, views, late, replacement };
}

for (const bell of [false, true]) for (const incoming of [false, true]) {
    const role = incoming ? "minIn" : "minOut";
    test.each([false, true])(`late observers expire with the last ${role} target (Bell ${bell}, prescribed first %s)`, prescribed => {
        const { sim, views } = fixture(bell, incoming, prescribed);
        expect(sim.step(0.001).report.diagnostics).toEqual([]);
        expect(sim.step(0.001).report.diagnostics).toEqual([]);
        sim.dispose();
        const [, before, after] = views;
        const old = before.contacts[0].id;
        const targets = incoming ? before.incoming("measure", "app.target") : before.outgoing("measure", "app.target");
        expect(targets.map(link => link.id)).toEqual(["target0"]);
        expect(after.contacts).toHaveLength(1);
        expect(after.contacts[0].id === "Contact01").toBe(!prescribed);
        for (const id of [old, "measure", "target0", "watch", "follow"]) expect(after.resolve(id)).toBeUndefined();
        if (bell) for (const view of [before, after]) {
            for (const [index, id] of ["QubitA", "QubitB"].entries()) {
                const factor = view.outgoing(id, "quantum.factor")[0];
                expect(factor.ofin).toBe(view.resolve("EtatInitial"));
                expect(view.getProperty(factor.id, "quantum.factor.index")).toBe(index);
            }
        }
    });
}

test("one remaining contact is insufficient for a measurement requiring two", () => {
    const { sim, views } = fixture(false, true, false, true, 2);
    expect(sim.step(0.001).report.diagnostics).toEqual([]);
    expect(sim.step(0.001).report.diagnostics).toEqual([]);
    const [, before, after] = views;
    const second = before.contacts.find(c => c.supportId === "Appui02")!;
    expect(before.incoming("measure", "app.target")).toHaveLength(2);
    expect(after.resolve(second.id)).toBeDefined();
    expect(after.resolve("measure")).toBeUndefined();
    expect(after.resolve("watch")).toBeUndefined();
    sim.dispose();
});

test("a measurement resubmitted with its surviving target keeps its observers", () => {
    const { sim, views, replacement } = fixture(true, false, false, true);
    const second = sim.read().contacts.find(c => c.supportId === "Appui02")!;
    replacement.push(measure, { id: "surviving", definition: "app.track", ini: "measure", fin: second.id });
    expect(sim.step(0.001).report.diagnostics).toEqual([]);
    expect(sim.step(0.001).report.diagnostics).toEqual([]);
    const [, before, after] = views;
    expect(before.outgoing("measure", "app.target")).toHaveLength(2);
    expect(after.outgoing("measure", "app.target").map(link => link.ofin!.id)).toEqual([second.id]);
    expect(after.incoming("measure", "app.watch")[0].id).toBe("watch");
    expect(after.incoming("watch", "app.follow")[0].id).toBe("follow");
    sim.dispose();
});

test.each([
    ["reproposed measurement without a target", "INVALID_INSTANCE", "measure", true, false, watch],
    ["unknown measurement", "INVALID_ENDPOINT", "watch", false, false, { ...watch, fin: "missing" }],
    ["omitted measurement with another live target", "INVALID_ENDPOINT", "watch", false, true, watch],
    ["invalid ATT on a discarded observer", "INVALID_VALUE", "watch", false, false, { ...watch, values: { index: 1.5 } }],
] as const)("rollback on %s", (_, code, subjectId, repropose, second, observer) => {
    const { sim, late, replacement, views } = fixture(true, false, false, second);
    if (repropose) replacement.push(measure);
    late[1] = observer;
    const before = sim.read();
    expect(sim.step(0.001).report.diagnostics[0]).toMatchObject({ code, subjectId });
    expect(sim.read()).toBe(before);
    expect(views[1].outgoing("measure", "app.target")).toHaveLength(second ? 2 : 1);
    sim.dispose();
});
