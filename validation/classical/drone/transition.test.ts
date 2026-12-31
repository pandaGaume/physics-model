/**
 * A host can replace a loaded solver patch at fixed pose. Its signed work accounts for
 * the spring it takes over, and observers of the retired patch must not affect the step.
 */
import { expect, test } from "vitest";
import { compileModel, createPhysicsSchema, type IModelLink, type ISupport } from "@cyanmycelium/physics-model/model";
import { createSimulation, type IReadonlyPhysicalSnapshot } from "@cyanmycelium/physics-model/classical";
import { sampleContact, snowLandingDocument } from "./snow-landing.js";

const stored = 0.5 * 2000 * 0.00981 ** 2;

function equilibrium() {
    const doc = snowLandingDocument();
    const body = doc.nodes.find(n => n.id === "Corps01")!.values!;
    body.initialPose = { position: [0, 0, 0.09019], orientation: [0, 0, 0, 1] };
    body.initialVelocity = [0, 0, 0];
    return doc;
}

test("taking over a compressed spring withdraws its energy and restoring it returns exactly that work", () => {
    const sim = createSimulation(compileModel(createPhysicsSchema(), equilibrium()), "Systeme01", {
        laws: [{ id: "host", evaluate: view => ({ sessionLinks: view.revision < 2 ? sampleContact() : [] }) }],
    });
    const original = sim.read().contacts[0].id;
    let restored: string | undefined;
    for (const [step, work] of [-stored, 0, stored, 0].entries()) {
        const { report, snapshot } = sim.step(0.002);
        expect(report.diagnostics).toEqual([]);
        if (step === 2) {
            restored = snapshot.contacts[0].id;
            expect(restored).not.toBe(original);
            expect(restored).not.toBe("Contact01");
        }
        expect(snapshot.contacts.map(c => c.id)).toEqual([restored ?? "Contact01"]);
        expect(report.balance.externalWork).toBeCloseTo(work, 12);
        expect(report.balance.energyResidual).toBeCloseTo(0, 12);
        expect(report.balance.dissipatedEnergy).toBeCloseTo(0, 12);
        expect(report.balance.thermalEnergyChange).toBeCloseTo(0, 12);
    }
    sim.dispose();
});

test("the work of a discarded transition never escapes a failed multi-step request", () => {
    const sim = createSimulation(compileModel(createPhysicsSchema(), equilibrium()), "Systeme01", {
        maxStep: 0.002, laws: [{ id: "host", evaluate(view) {
            if (view.clockSeconds > 0) throw new Error("Reject after the first transition");
            return { sessionLinks: sampleContact() };
        } }],
    });
    const initial = sim.read();
    const failed = sim.step(0.004);
    expect(failed.report.diagnostics[0].code).toBe("LAW_FAILED");
    expect(failed.report.balance.externalWork).toBe(0);
    expect(sim.read()).toBe(initial);
    const retry = sim.step(0.002);
    expect(retry.report.ok).toBe(true);
    expect(retry.report.balance.externalWork).toBeCloseTo(-stored, 12);
    sim.dispose();
});

test("a new thermal bound can retry the transition without duplicating spring work", () => {
    const doc = equilibrium();
    doc.links = doc.links.filter(link => link.id !== "ModeleConduction");
    Object.assign(doc.nodes.find(n => n.id === "Conduction01")!.values!.parameters as object, { coefficient: 2.5e6 });
    const trials: number[] = [];
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01", {
        laws: [{ id: "host", evaluate(view, dt) {
            if (!view.clockSeconds) trials.push(dt);
            return { sessionLinks: sampleContact() };
        } }],
    });
    const { report } = sim.step(0.002);
    expect(report.diagnostics).toEqual([]);
    expect(trials[0]).toBeGreaterThan(trials[1]);
    expect(report.balance.externalWork).toBeCloseTo(-stored, 12);
    expect(report.balance.energyResidual).toBeCloseTo(0, 12);
    sim.dispose();
});

test.each([0, 0.2])("a replacement at x = %s retires old probes before the new patch is checked", x => {
    const schema = createPhysicsSchema();
    schema.link("app.probe", "physics.RigidBody", "physics.contact", { transient: true });
    schema.link("app.follow", "physics.RigidBody", "app.probe", { transient: true });
    schema.link("app.meter", "physics.RigidBody", "physics.transferOnContact", { transient: true });
    schema.link("app.other", "physics.RigidBody", "physics.Interface", { transient: true });
    schema.link("app.patch", "physics.RigidBody", "physics.Interface", { transient: true }).extends =
        [schema.definition("physics.contact")!];
    const compiled = compileModel(schema, equilibrium());
    const imposed = sampleContact();
    const contact = imposed.find(row => row.id === "Contact01")!;
    if (x !== 0) contact.definition = "app.patch";
    contact.values!.contactPoint = [x, 0, 0];
    const control = createSimulation(compiled, "Systeme01", {
        laws: [{ id: "host", evaluate: view => view.revision === 0 ? { sessionLinks: imposed } : {} }],
    });
    const seen: IReadonlyPhysicalSnapshot[] = [];
    const sim = createSimulation(compiled, "Systeme01", {
        laws: [{ id: "host", evaluate(view) {
            seen.push(view);
            if (view.revision) return {};
            const id = view.contacts[0].id;
            const transfer = view.incoming(id, "physics.transferOnContact")[0].id;
            return { sessionLinks: [
                { id: "follow", definition: "app.follow", ini: "Corps01", fin: "sense" },
                { id: "sense", definition: "app.probe", ini: "Corps01", fin: id },
                { id: "meter", definition: "app.meter", ini: "Corps01", fin: transfer },
                { id: "keep", definition: "app.other", ini: "Corps01", fin: "Surface01" },
                ...imposed,
            ] };
        } }],
    });
    for (let i = 0; i < 2; i++) {
        const result = sim.step(0.002);
        expect(result.report.diagnostics).toEqual([]);
        expect(result).toEqual(control.step(0.002));
    }
    const [before, after] = seen;
    expect(before.resolve(before.contacts[0].id)).toBeDefined();
    for (const id of ["follow", "sense", "meter", before.contacts[0].id]) expect(after.resolve(id)).toBeUndefined();
    expect(after.resolve("keep")).toBeDefined();
    expect(after.resolve("Contact01")).toBeDefined();
    sim.dispose();
    control.dispose();
});

test.each([0, 0.3])("only the replaced support loses its probe, the other still constrains a patch at x = %s", x => {
    const doc = equilibrium();
    const supports = doc.nodes.find(n => n.id === "Corps01")!.values!.supports as ISupport[];
    supports.push({ ...supports[0], id: "Appui02", centerBody: [0.3, 0, -0.1] });
    const schema = createPhysicsSchema();
    schema.link("app.probe", "physics.RigidBody", "physics.contact", { transient: true });
    const imposed = sampleContact();
    imposed.find(row => row.id === "Contact01")!.values!.contactPoint = [x, 0, 0];
    const seen: IReadonlyPhysicalSnapshot[] = [];
    const sim = createSimulation(compileModel(schema, doc), "Systeme01", {
        laws: [{ id: "host", evaluate(view) {
            seen.push(view);
            if (view.revision) return {};
            const probes = view.contacts.map(c => ({
                id: "probe-" + c.supportId, definition: "app.probe", ini: "Corps01", fin: c.id,
            }));
            return { sessionLinks: [...imposed, ...probes] };
        } }],
    });
    const initial = sim.read();
    const first = sim.step(0.001);
    if (x === 0) {
        expect(first.report.diagnostics).toEqual([]);
        expect(sim.step(0.001).report.ok).toBe(true);
        expect(seen[1].resolve("probe-Appui01")).toBeUndefined();
        const other = initial.contacts.find(c => c.supportId === "Appui02")!;
        expect(seen[1].incoming(other.id, "app.probe").map(p => p.id)).toEqual(["probe-Appui02"]);
    } else {
        expect(first.report.diagnostics[0].code).toBe("OVERLAPPING_CONTACTS");
        expect(sim.read()).toBe(initial);
    }
    sim.dispose();
});

test("retiring a known endpoint does not excuse a missing endpoint on the same probe", () => {
    const schema = createPhysicsSchema();
    schema.link("app.probe", "physics.RigidBody", "physics.contact", { transient: true });
    const sim = createSimulation(compileModel(schema, equilibrium()), "Systeme01", {
        laws: [{ id: "host", evaluate(view) {
            const probe: IModelLink = { id: "sense", definition: "app.probe", ini: "missing", fin: view.contacts[0].id };
            return { sessionLinks: [probe, ...sampleContact()] };
        } }],
    });
    const initial = sim.read();
    expect(sim.step(0.002).report.diagnostics[0].code).toBe("INVALID_ENDPOINT");
    expect(sim.read()).toBe(initial);
    sim.dispose();
});
