/**
 * A LINK is a declaration. Each uninterrupted touch produces a single contact
 * OLINK. An old identifier must never carry a probe or heat to the next touch.
 */
import { expect, test } from "vitest";
import { GraphOLink } from "@cyanmycelium/graph-core/graph";
import { compileModel, type IModelLink } from "@cyanmycelium/physics-model/model";
import { createSimulation, type IReadonlyPhysicalSnapshot } from "@cyanmycelium/physics-model/classical";
import { snowLandingDocument } from "./classical/drone/snow-landing.js";
import { createBellDocument, createBellSchema } from "./quantum/bell/bell.js";

function scene(bell: boolean) {
    const doc = snowLandingDocument();
    if (bell) {
        const circuit = createBellDocument();
        doc.nodes.push(...circuit.nodes);
        doc.links.push(...circuit.links, { id: "circuit", definition: "physics.includes", ini: "Systeme01", fin: "Circuit01" });
    }
    const schema = createBellSchema();
    schema.link("app.probe", "physics.RigidBody", "physics.contact", { transient: true });
    schema.link("app.target", "physics.RigidBody", "physics.contactTargetMedium", { transient: true });
    return { doc, schema };
}

function fly(bell: boolean, split: boolean) {
    const h = 1 / 1024;
    const { doc, schema } = scene(bell);
    const body = doc.nodes.find(n => n.id === "Corps01")!.values!;
    body.initialPose = { position: [0, 0, 0.1 - 2 ** -17], orientation: [0, 0, 0, 1] };
    body.initialVelocity = [0, 0, 1 / 32];
    doc.nodes.find(n => n.id === "Gravite")!.values!.initialValue = [0, 0, 0];
    doc.links = doc.links.filter(link => link.id !== "ModeleConduction");
    const compiled = compileModel(schema, doc);
    const design = compiled.instantiate();
    const declaration = design.definition("physics.contact");
    expect(declaration).toBeDefined();
    let proposal: IModelLink | undefined;
    let rejectLanding = false;
    const views: IReadonlyPhysicalSnapshot[] = [];
    const sim = createSimulation(compiled, "Systeme01", {
        maxStep: split ? h : 2 * h, laws: [{ id: "attach", evaluate(view) {
            views.push(view);
            if (rejectLanding && view.contacts.length) throw new Error("Reject the trial landing");
            return proposal ? { sessionLinks: [proposal] } : {};
        } }],
    });
    const first = sim.read().contacts[0];
    expect(first).not.toHaveProperty("active");
    const up = sim.step(h);
    expect(up.report.diagnostics).toEqual([]);
    expect(up.snapshot.contacts).toEqual([]);
    const air = sim.step(h, [{ bodyId: "Corps01", force: [0, 0, -84] }]);
    expect(air.report.diagnostics).toEqual([]);
    expect(air.snapshot.contacts).toEqual([]);
    expect(air.snapshot.interfaces[0].coveredArea).toBe(0);
    for (proposal of [
        { id: "probe", definition: "app.probe", ini: "Corps01", fin: first.id },
        { id: "probe", definition: "app.target", ini: "Corps01", fin: first.id + "/target" },
        { id: "probe", definition: "physics.transferOnContact", ini: "Conduction01", fin: first.id },
    ]) {
        const bad = sim.step(2 * h);
        expect(bad.report.diagnostics[0]?.code).toBe("INVALID_ENDPOINT");
        expect(sim.read()).toBe(air.snapshot);
    }
    const detached = views.at(-1)!;
    expect(detached.outgoing("Corps01", "physics.contact")).toEqual([]);
    expect(detached.incoming("Surface01", "physics.contact")).toEqual([]);
    expect(detached.resolve(first.id)).toBeUndefined();
    expect(detached.resolve(first.id + "/target")).toBeUndefined();
    proposal = undefined;
    // Discard a trial that already contains the second touch, then replay
    // its first two milliseconds. The rejected attempt consumes no identity.
    rejectLanding = true;
    expect(sim.step(4 * h).report.diagnostics[0]?.code).toBe("LAW_FAILED");
    const trial = views.at(-1)!;
    expect(sim.read()).toBe(air.snapshot);
    rejectLanding = false;
    const down = sim.step(2 * h);
    expect(down.report.diagnostics).toEqual([]);
    const second = down.snapshot.contacts[0];
    expect(second.id).toBe(trial.contacts[0].id);
    expect(trial.resolve(second.id)).toBeDefined();
    expect(second.patchId).toBe(first.patchId);
    expect(second.id).not.toBe(first.id);
    expect(down.snapshot.transfers.some(t => t.id === "Conduction01")).toBe(false);
    proposal = { id: "new", definition: "app.probe", ini: "Corps01", fin: second.id };
    expect(sim.step(h).report.diagnostics).toEqual([]);
    proposal = undefined;
    expect(sim.step(h).report.diagnostics).toEqual([]);
    const resumed = views.at(-1)!;
    expect(resumed.resolve(first.id)).toBeUndefined();
    expect(resumed.outgoing("Corps01", "app.probe")[0].ofin).toBe(resumed.resolve(second.id));
    expect(sim.reset().contacts[0].id).toBe(first.id);
    sim.dispose();
    expect(views[0].resolve(first.id)).toBe(views[0].incoming("Surface01", "physics.contact")[0]);
    expect(views[0].resolve(first.id + "/target")).toBeDefined();
    expect(design.definition("physics.contact")).toBe(declaration);
    if (bell) for (const view of views) {
        const state = view.resolve("EtatInitial");
        for (const [index, id] of ["QubitA", "QubitB"].entries()) {
            const factor = view.outgoing(id, "quantum.factor")[0];
            expect(factor.ofin).toBe(state);
            expect(view.getProperty(factor.id, "quantum.factor.index")).toBe(index);
        }
    }
    return down.snapshot;
}

test("no in-flight binding can survive by choosing a different step size, with or without Bell", () => {
    const reference = fly(false, false);
    expect(fly(false, true)).toEqual(reference);
    expect(fly(true, false)).toEqual(reference);
    expect(fly(true, true)).toEqual(reference);
});

test.each([false, true])("a stable probe does not rebuild contacts while reading ATT (resubmit = %s)", resubmit => {
    const { doc, schema } = scene(true);
    let count = 0;
    class Contact extends GraphOLink {
        constructor(...args: ConstructorParameters<typeof GraphOLink>) {
            super(...args);
            count++;
        }
    }
    const body = doc.nodes.find(n => n.id === "Corps01")!.values!;
    body.initialPose = { position: [0, 0, 0.09], orientation: [0, 0, 0, 1] };
    const seen: IReadonlyPhysicalSnapshot[] = [];
    const sim = createSimulation(compileModel(schema, doc), "Systeme01", {
        classes: { nodes: {}, links: { "physics.contact": Contact } },
        laws: [{ id: "reader", evaluate(view) {
            seen.push(view);
            const c = view.contacts[0];
            expect(view.getProperty(c.id, "physics.contact.contactPoint")).toEqual(c.contactPoint);
            expect(view.outgoing("QubitA", "quantum.factor")[0].ofin).toBe(view.resolve("EtatInitial"));
            if (resubmit || !view.clockSeconds) {
                return { sessionLinks: [{ id: "sensor", definition: "app.probe", ini: "Corps01", fin: c.id }] };
            }
            return {};
        } }],
    });
    expect(sim.step(0.002).report.diagnostics).toEqual([]);
    const initial = count;
    expect(initial).toBeGreaterThan(0);
    expect(sim.step(0.04).report.diagnostics).toEqual([]);
    expect(count).toBe(initial);
    sim.dispose();
    const first = seen[1], last = seen.at(-1)!;
    expect(first.contacts[0].pressure).not.toBe(last.contacts[0].pressure);
    for (const view of [last, first]) {
        const c = view.contacts[0];
        const node = view.resolve(c.id)!;
        expect(node).toBeInstanceOf(Contact);
        expect(Reflect.get(node, "pressure")).toBe(c.pressure);
        expect(Reflect.get(node, "contactPoint")).toEqual(c.contactPoint);
        expect(view.outgoing("Corps01", "app.probe")[0].ofin).toBe(node);
        expect(node.opsc().find(item => item.id === "sensor")).toBe(view.resolve("sensor"));
        expect(view.incoming("Surface01", "physics.contact")[0]).toBe(node);
        expect(view.getProperty(c.id, "physics.contact.active")).toBeUndefined();
    }
    expect(count).toBe(initial + 2);
});
