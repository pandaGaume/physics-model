/**
 * Compares contact identity and heat exchange on different samplings of the same flat snow.
 * A Bell circuit shares the compiled system in the second run of each scenario.
 */
import { expect, test } from "vitest";
import { compileModel, createPhysicsSchema, type ISupport } from "@cyanmycelium/physics-model/model";
import { createSimulation, type IReadonlyPhysicalSnapshot, type ISimulationSnapshot } from "@cyanmycelium/physics-model/classical";
import { snowCompactionDocument, snowLandingDocument } from "./classical/drone/snow-landing.js";
import { createBellDocument, createBellSchema } from "./quantum/bell/bell.js";

function grid(bell: boolean, interpolation: string, count: number, offset = 0, doc = snowLandingDocument(), spacing = 2 / (count - 1)) {
    if (bell) {
        const circuit = createBellDocument();
        doc.nodes.push(...circuit.nodes);
        doc.links.push(...circuit.links, { id: "circuit", definition: "physics.includes", ini: "Systeme01", fin: "Circuit01" });
    }
    const start = -(count - 1) * spacing / 2;
    doc.nodes.push({ id: "Depth", definition: "physics.Field", values: {
        quantityKind: "Length", unit: "m", componentShape: [], initialValue: Array(count * count).fill(0),
        sampling: { kind: "regularGrid", counts: [count, count], origin: [offset + start, start], spacing: [spacing, spacing], interpolation },
    } });
    doc.links.push(
        { id: "grid", definition: "physics.fieldOn", ini: "Depth", fin: "Surface01" },
        { id: "depth", definition: "physics.representationField", ini: "Neige01", fin: "Depth", values: { role: "settlement" } },
    );
    const body = doc.nodes.find(n => n.id === "Corps01")!.values!;
    return { doc, body, schema: bell ? createBellSchema() : createPhysicsSchema() };
}

function twoPads(pad: ISupport, separation: number) {
    return ["left", "right"].map((id, i) => ({ ...pad, id, centerBody: [(i - 0.5) * separation, 0, -0.1] }));
}

function temperature(snapshot: ISimulationSnapshot, medium: string): number {
    const field = snapshot.fields.find(f => f.bindings.some(b => b.ownerId === medium && b.role === "temperature"));
    if (typeof field?.value !== "number") throw new Error("Missing temperature for " + medium);
    return field.value;
}

test.each(["nearest", "linear"])("a direct conductor and a required probe follow the pad across a %s grid", interpolation => {
    function slide(bell: boolean, offset: number) {
        const { doc, body, schema } = grid(bell, interpolation, 21, offset);
        body.initialPose = { position: [0.049, 0, 0.09019], orientation: [0, 0, 0, 1] };
        body.initialVelocity = [1, 0, 0];
        Object.assign(doc.nodes.find(n => n.id === "Reaction01")!.values!.parameters as object, { friction: 0 });
        doc.links = doc.links.filter(l => l.id !== "ModeleConduction");
        schema.link("app.measure", "physics.RigidBody", "physics.Interface", { transient: true });
        schema.link("app.target", "app.measure", "physics.contact", { transient: true, minOut: 1, maxOut: 1 });
        const seen: IReadonlyPhysicalSnapshot[] = [];
        const sim = createSimulation(compileModel(schema, doc), "Systeme01", {
            laws: [{ id: "observe", evaluate(view) {
                seen.push(view);
                if (view.clockSeconds > 0) return {};
                const fin = view.contacts[0].id;
                return { sessionLinks: [
                    { id: "direct", definition: "physics.transferOnContact", ini: "Conduction01", fin },
                    { id: "measure", definition: "app.measure", ini: "Corps01", fin: "Surface01" },
                    { id: "target", definition: "app.target", ini: "measure", fin },
                ] };
            } }],
        });
        const initial = sim.read(), { id, patchId } = initial.contacts[0];
        const { report, snapshot } = sim.step(0.02);
        expect(report.ok).toBe(true);
        expect(snapshot.bodies[0].pose.position[0]).toBeCloseTo(0.069, 12);
        expect(snapshot.contacts[0]).toMatchObject({ id, patchId, normalForce: expect.closeTo(19.62, 10) });
        expect(seen).toHaveLength(10);
        // A LINK can itself be the endpoint of other LINKs. Read saved revisions
        // after the crossing so a stale native ATT or a rebound target cannot pass.
        for (const view of seen.slice(1)) {
            const contact = view.resolve(id)!;
            expect(Object.hasOwn(contact, "active")).toBe(false);
            expect(view.outgoing("Corps01", "physics.contact")[0]).toBe(contact);
            expect(view.incoming("Surface01", "physics.contact")[0]).toBe(contact);
            expect(view.outgoing("measure", "app.target")[0]?.ofin).toBe(contact);
            expect(view.outgoing("Conduction01", "physics.transferOnContact")[0]?.ofin).toBe(contact);
            expect(Reflect.get(contact, "patchId")).toBe(patchId);
            expect(Reflect.get(contact, "contactPoint")).toEqual(view.contacts[0].contactPoint);
            expect(view.getProperty(id, "physics.contact.pressure")).toBe(view.contacts[0].pressure);
            if (!bell) continue;
            const state = view.resolve("EtatInitial")!;
            const factors = view.incoming("EtatInitial", "quantum.factor");
            expect(factors).toHaveLength(2);
            for (const [index, qubit] of ["QubitA", "QubitB"].entries()) {
                const factor = view.outgoing(qubit, "quantum.factor")[0];
                expect(factors.includes(factor)).toBe(true);
                expect(factor.oini).toBe(view.resolve(qubit));
                expect(factor.ofin).toBe(state);
                expect(Reflect.get(factor, "index")).toBe(index);
                expect(view.getProperty(factor.id, "quantum.factor.index")).toBe(index);
            }
        }
        expect(seen[0].contacts[0].contactPoint[0]).toBeLessThan(0.05);
        expect(seen[9].contacts[0].contactPoint[0]).toBeGreaterThan(0.05);
        // Ten 2 ms Euler updates with conductance 0.5 W/K and capacities 100 and 1000 J/K.
        const ratio = 1 - 0.002 * 0.5 * (1 / 100 + 1 / 1000);
        const heat = 0.002 * 15 * (1 - ratio ** 10) / (1 - ratio);
        expect(snapshot.transfers).toMatchObject([{ contactId: id, heatFlow: expect.closeTo(15 * ratio ** 10, 9) }]);
        expect(100 * (temperature(initial, "Patin01") - temperature(snapshot, "Patin01"))).toBeCloseTo(heat, 9);
        expect(1000 * (temperature(snapshot, "Neige01") - temperature(initial, "Neige01"))).toBeCloseTo(heat, 9);
        expect(report.balance.energyResidual).toBeCloseTo(0, 9);
        sim.dispose();
        return { contacts: snapshot.contacts, transfers: snapshot.transfers, report };
    }
    const reference = slide(false, 0.025); // The next cell starts beyond the end of the trajectory.
    for (const bell of [false, true]) expect(slide(bell, 0)).toEqual(reference);
});

test.each(["nearest", "linear"])("two pads can share a %s sample, but their footprints must stay disjoint", interpolation => {
    function land(bell: boolean, count: number, separation: number) {
        const { doc, body, schema } = grid(bell, interpolation, count);
        const [pad] = body.supports as ISupport[];
        body.supports = twoPads(pad, separation);
        const sim = createSimulation(compileModel(schema, doc), "Systeme01");
        const initial = sim.read(), { report, snapshot } = sim.step(0.102);
        if (separation === 0.08) {
            expect(report.diagnostics[0].code).toBe("OVERLAPPING_CONTACTS");
            expect(sim.read()).toBe(initial);
        } else {
            expect(report.ok).toBe(true);
            expect(snapshot.interfaces[0].coveredArea).toBeCloseTo(0.02, 12);
            expect(new Set(snapshot.contacts.map(c => c.patchId)).size).toBe(2);
            expect(snapshot.transfers).toHaveLength(2);
            for (const c of snapshot.contacts) {
                expect(c.normalForce).toBeGreaterThan(0);
                expect(snapshot.transfers).toContainEqual(expect.objectContaining({ contactId: c.id, heatFlow: expect.closeTo(15, 2) }));
            }
        }
        sim.dispose();
        return { contacts: snapshot.contacts, transfers: snapshot.transfers, report };
    }
    const reference = land(false, 7, 0.4);
    for (const bell of [false, true]) {
        expect(land(bell, 3, 0.4)).toEqual(reference);
        land(bell, 41, 0.08);
    }
});

test.each(["nearest", "linear"])("two loads share one compaction rate limit on a %s grid", interpolation => {
    for (const bell of [false, true]) {
        const { doc, body, schema } = grid(bell, interpolation, 3, 0, snowCompactionDocument());
        const pads = twoPads((body.supports as ISupport[])[0], 0.2);
        body.supports = bell ? pads.reverse() : pads;
        body.initialPose = { position: [0, 0, 0.09], orientation: [0, 0, 0, 1] };
        body.initialVelocity = [0, 0, 0];
        doc.nodes.find(n => n.id === "Gravite")!.values!.initialValue = [0, 0, -20];
        const sim = createSimulation(compileModel(schema, doc), "Systeme01");
        const { report, snapshot } = sim.step(0.001);
        expect(report.ok).toBe(true);
        // Each spring balances 20 N. Of its 6 µm, 90% goes to the same central sample, capped at 10 µm.
        const depth = snapshot.fields.find(f => f.id === "Depth")!.value;
        const side = expect.closeTo(6e-7, 14);
        expect(depth).toEqual([0, side, 0, 0, expect.closeTo(1e-5, 14), 0, 0, side, 0]);
        const loss = snapshot.contacts.reduce((sum, c) => sum + 1000 * (0.01 ** 2 - c.gap ** 2), 0);
        expect(loss).toBeGreaterThan(0);
        expect(report.balance.nonThermalDissipation).toBeCloseTo(loss, 12);
        expect(report.balance.energyResidual).toBeCloseTo(0, 9);
        sim.dispose();
    }
});

test.each(["nearest", "linear"])("four resting pads stay level in either orientation of a %s grid", interpolation => {
    function resting(bell: boolean, count: number, sign: number, offset: number, maxStep: number) {
        const { doc, body, schema } = grid(bell, interpolation, count, offset, snowCompactionDocument(), 0.01);
        const [pad] = body.supports as ISupport[];
        body.supports = [-1, 1].flatMap(i => [-1, 1].map(j => ({
            ...pad, id: "pad" + i + "y" + j, centerBody: [0.1 * i, 0.1 * j, -0.1], patchArea: 0.0025,
        })));
        body.initialPose = { position: [0, 0, 0.0975475], orientation: [0, 0, 0, 1] };
        body.initialVelocity = [0, 0, 0];
        doc.nodes.push({ id: "local", definition: "physics.ReferenceFrame", values: {
            dimension: 3, transform: { translation: [0, 0, 0], basis: [sign, 0, 0, 0, sign, 0, 0, 0, 1] },
        } });
        doc.links.push(
            { id: "parent", definition: "physics.frameParent", ini: "local", fin: "ENU" },
            { id: "axes", definition: "physics.domainFrame", ini: "Surface01", fin: "local" },
        );
        const sim = createSimulation(compileModel(schema, doc), "Systeme01", { maxStep });
        const before = sim.read();
        for (const c of before.contacts) expect(c.normalForce).toBeCloseTo(4.905, 11);
        const { report, snapshot } = sim.step(2.16);
        expect(report.ok).toBe(true);
        const { pose, velocity, angularVelocity } = snapshot.bodies[0];
        expect(Math.hypot(pose.position[0], pose.position[1], velocity[0], velocity[1], ...angularVelocity)).toBeLessThan(1e-12);
        expect(pose.position[2]).toBeLessThan(0.09);
        expect(report.balance.frictionHeat).toBe(0);
        const samples = snapshot.fields.find(f => f.id === "Depth")!.value as readonly number[];
        // Resolve the interior and exterior of the 28.2 mm radius disc at (0.1, 0.1).
        const middle = Math.floor((count - 1) / 2) + 10;
        const under = samples[middle * count + middle];
        expect(under).toBeGreaterThan(0.01);
        expect(samples[middle * count + middle + 1]).toBeCloseTo(under, 13);
        expect(samples[middle * count + middle + 5]).toBe(0);
        // Translation and four vertical springs are the only changing mechanical energies.
        const energy = (z: number, vz: number, depth: number) =>
            19.62 * z + vz ** 2 + 4 * 1000 * (z - 0.1 + depth) ** 2;
        const residual = energy(pose.position[2], velocity[2], under) - energy(0.0975475, 0, 0)
            + report.balance.dissipatedEnergy;
        expect(report.balance.energyResidual).toBeCloseTo(residual, 11);
        expect(Math.abs(residual)).toBeLessThan(0.0006);
        sim.dispose();
        return { z: pose.position[2], under, residual };
    }
    const reference = resting(false, 101, 1, 0, 0.002);
    for (const [bell, sign, offset] of [[false, 1, 0], [true, -1, 0], [true, 1, 1e-9], [false, -1, -1e-9]] as const) {
        const result = resting(bell, 100, sign, offset, 0.002);
        expect(result.z).toBeCloseTo(reference.z, 12);
        expect(result.under).toBeCloseTo(reference.under, 12);
        expect(result.residual).toBeCloseTo(reference.residual, 12);
    }
    const finer = resting(true, 100, -1, 0, 0.0005);
    expect(Math.abs(finer.residual)).toBeLessThan(0.26 * Math.abs(reference.residual));
});
