/**
 * Two perpendicular planes can relax the drone's springs together even when only one medium
 * owns the compaction law. Check the spring energies independently of the step report.
 */
import { expect, test } from "vitest";
import { compileModel, createPhysicsSchema } from "@cyanmycelium/physics-model/model";
import { createSimulation, type ISimulationSnapshot } from "@cyanmycelium/physics-model/classical";
import { sampleContact, snowCompactionDocument } from "./classical/drone/snow-landing.js";
import { createBellDocument, createBellSchema } from "./quantum/bell/bell.js";

type Binding = "separate" | "shared" | "alias" | "two writers";

function twoPlanes(binding: Binding, bell = false) {
    const doc = snowCompactionDocument();
    const props = (id: string) => doc.nodes.find(n => n.id === id)!.values!;
    props("Gravite").initialValue = [-10, 0, -10];
    props("Corps01").initialVelocity = [0, 0, 0];
    props("Corps01").initialPose = { position: [-0.01, 0, -0.01], orientation: [0, 0, 0, 1] };
    props("Corps01").supports = [{ id: "Appui01", kind: "point", centerBody: [0, 0, 0], patchArea: 0.01, mediumId: "Patin01" }];
    Object.assign(props("Reaction01").parameters as object, { damping: 0, friction: 0 });
    props("Conduction01").enabled = false;

    for (const id of ["Surface01", "Neige01", "Reaction01", "VolumeNeige"]) {
        const node = structuredClone(doc.nodes.find(n => n.id === id)!);
        node.id += "b";
        doc.nodes.push(node);
        doc.links.push({ id: "include-" + id, definition: "physics.includes", ini: "Systeme01", fin: node.id });
    }
    props("Surface01b").normal = [1, 0, 0];
    props("Surface01b").geometry = { kind: "plane", point: [0, 0, 0], normal: [1, 0, 0] };
    props("VolumeNeigeb").geometry = { kind: "box", min: [-1, -1, -1], max: [0, 1, 1] };
    for (const id of ["Dessous", "Dessus", "ModeleReaction", "NeigeOccupe"]) {
        const link = structuredClone(doc.links.find(l => l.id === id)!);
        doc.links.push({ ...link, id: id + "b", ini: link.ini + "b", fin: id === "Dessus" ? link.fin : link.fin + "b" });
    }

    doc.properties = [{ id: "initial-depth", owner: "Depth", att: "physics.Field.initialValue", value: 0 }];
    for (const id of binding === "alias" ? ["Depth", "Alias"] : ["Depth"]) {
        doc.nodes.push({ id, definition: "physics.Field", refs: id === "Alias" ? { initialValue: "initial-depth" } : undefined,
            values: { quantityKind: "Length", unit: "m", componentShape: [], sampling: { kind: "uniform" } } });
        doc.links.push({ id: "on-" + id, definition: "physics.fieldOn", ini: id, fin: "Monde" });
    }
    doc.links.push({ id: "depth", definition: "physics.representationField", ini: "Neige01", fin: "Depth",
        values: { role: "settlement" } });
    if (binding === "shared" || binding === "alias") {
        doc.links.push({ id: "depthB", definition: "physics.representationField", ini: "Neige01b",
            fin: binding === "alias" ? "Alias" : "Depth", values: { role: "settlement" } });
    } else if (binding === "two writers") {
        doc.links.push({ id: "second-law", definition: "physics.lawForMedium", ini: "Compaction01", fin: "Neige01b",
            values: { role: "compaction" } });
    }
    if (bell) {
        const circuit = createBellDocument();
        doc.nodes.push(...circuit.nodes);
        doc.links.push(...circuit.links, { id: "circuit", definition: "physics.includes", ini: "Systeme01", fin: "Circuit01" });
    }
    return compileModel(bell ? createBellSchema() : createPhysicsSchema(), doc);
}

function energy(snapshot: ISimulationSnapshot) {
    const { pose, velocity, angularVelocity } = snapshot.bodies[0];
    expect(angularVelocity).toEqual([0, 0, 0]);
    const springs = snapshot.contacts.reduce((sum, c) => sum + 1000 * Math.min(0, c.gap) ** 2, 0);
    return velocity.reduce((sum, v) => sum + v * v, 0) + 20 * (pose.position[0] + pose.position[2]) + springs;
}

test.each<Binding>(["separate", "shared", "alias", "two writers"])("spring loss follows the depth seen by each contact (%s)", binding => {
    const sim = createSimulation(twoPlanes(binding), "Systeme01");
    const initial = sim.read();
    const { report, snapshot } = sim.step(0.002);
    expect(report).toMatchObject({ ok: true, substeps: 1, balance: { externalHeat: 0, externalWork: 0 } });
    expect(snapshot.contacts).toHaveLength(2);
    // Initial pressure is 2,000 Pa at each contact. The two reactions balance gravity exactly.
    const ds = 0.002 * (2000 - 800) / 2e5;
    expect(snapshot.fields.find(f => f.id === "Depth")!.value).toBeCloseTo(ds, 14);
    if (binding === "alias") {
        expect(snapshot.fields.find(f => f.id === "Alias")).toMatchObject({ producerId: "Neige01", value: ds });
    }
    const expected = (binding === "separate" ? 1 : 2) * 1000 * (0.01 ** 2 - (0.01 - ds) ** 2);
    expect(energy(initial) - energy(snapshot)).toBeCloseTo(expected, 14);
    expect(report.balance.nonThermalDissipation).toBeCloseTo(expected, 14);
    expect(report.balance.energyResidual).toBeCloseTo(0, 14);
    sim.dispose();
});

test("dissipation converges with a shared depth and an included Bell pair", () => {
    const control = createSimulation(twoPlanes("shared"), "Systeme01", { maxStep: 0.00003125 });
    const mixed = createSimulation(twoPlanes("shared", true), "Systeme01", { maxStep: 0.00003125 });
    const before = energy(control.read());
    const result = control.step(0.02);
    expect(mixed.step(0.02)).toEqual(result);
    expect(result.report.ok).toBe(true);
    const delta = energy(result.snapshot) - before;
    expect(Math.abs(delta + result.report.balance.dissipatedEnergy)).toBeLessThan(2e-8);
    control.dispose();
    mixed.dispose();
});

test("a prescribed writer can relax an automatic spring reading the same depth", () => {
    const imposed = sampleContact();
    Object.assign(imposed.find(c => c.id === "Contact01")!.values!, {
        gap: -0.01, normalForce: 20, pressure: 2000, contactPoint: [-0.01, 0, 0],
    });
    const sim = createSimulation(twoPlanes("alias"), "Systeme01", {
        laws: [{ id: "imposed", evaluate: () => ({ sessionLinks: imposed }) }],
    });
    const { report } = sim.step(0.002);
    expect(report.ok).toBe(true);
    // Only the remaining automatic spring belongs in the dissipation.
    expect(report.balance.externalWork).toBeCloseTo(-0.1, 14);
    expect(report.balance.dissipatedEnergy).toBeCloseTo(1000 * (0.01 ** 2 - (0.01 - 0.000012) ** 2), 14);
    expect(report.balance.energyResidual).toBeCloseTo(0, 14);
    sim.dispose();
});
