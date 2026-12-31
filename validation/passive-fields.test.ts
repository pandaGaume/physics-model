/**
 * Previously active capacities can remain idle for many steps. Only the pad and snow
 * keep exchanging heat. A later write must still respect sub-ULP heat and rollback.
 */
import { expect, test, vi } from "vitest";
import { compileModel } from "@cyanmycelium/physics-model/model";
import { createSimulation, type IReadonlyPhysicalSnapshot } from "@cyanmycelium/physics-model/classical";
import { snowLandingDocument } from "./classical/drone/snow-landing.js";
import { createBellDocument, createBellSchema } from "./quantum/bell/bell.js";

test("idle fields retain their scalar views without copying all historical changes or corrections", () => {
    const doc = snowLandingDocument(), bell = createBellDocument();
    doc.nodes.push(...bell.nodes);
    doc.links.push(...bell.links);
    const body = doc.nodes.find(n => n.id === "Corps01")!.values!;
    body.initialPose = { position: [0, 0, 0.09019], orientation: [0, 0, 0, 1] };
    body.initialVelocity = [0, 0, 0];
    const ids = Array.from({ length: 500 }, (_, i) => "idle" + i);
    for (const id of ids) {
        doc.nodes.push({ id, definition: "physics.Medium", values: {
            thermalMode: "lumped", thermalCapacity: 10, initialTemperature: 300,
        } });
        doc.links.push(
            { id: "in-" + id, definition: "physics.includes", ini: "Systeme01", fin: id },
            { id: "vol-" + id, definition: "physics.occupies", ini: id, fin: "Monde" },
        );
    }
    const model = compileModel(createBellSchema(), doc);
    const seen: IReadonlyPhysicalSnapshot[] = [];
    let abort = true;
    const sim = createSimulation(model, "Systeme01", { laws: [{ id: "source", evaluate(view) {
        if (view.revision === 1) return {};
        seen.push(view);
        if (abort && view.revision === 2 && view.clockSeconds > 0.203) throw new Error("cancel changes");
        return { fieldRates: ids.map(id => ({
            fieldId: view.fieldId(id, "temperature")!, rate: view.revision === 0 ? 1 : -1,
        })) };
    } }] });
    const first = sim.step(0.002);
    expect(first.report.balance.externalHeat).toBeCloseTo(10, 10);
    const idle = seen[0].fieldId("idle499", "temperature")!;
    const original = first.snapshot.fields.find(f => f.id === idle)!;
    expect(original.value).toBe(300.002);
    const iterate = vi.spyOn(Map.prototype, Symbol.iterator);
    const measure = () => {
        try {
            const result = sim.step(0.2);
            const copies = iterate.mock.contexts.filter(map => map instanceof Map && map.size >= ids.length).length;
            return { result, copies };
        } finally {
            iterate.mockRestore();
        }
    };
    const { result, copies } = measure();
    expect(result.report).toMatchObject({ ok: true, substeps: 100 });
    expect(copies).toBe(0);
    expect(result.snapshot.fields.find(f => f.id === idle)).toBe(original);
    expect(sim.step(0.004).snapshot).toBe(result.snapshot);
    expect(seen.at(-1)!.sampleField(idle)).toBe(300);
    expect(sim.read().fields.find(f => f.id === idle)).toBe(original);
    abort = false;
    const restored = sim.step(0.002);
    expect(restored.report.balance.externalHeat).toBeCloseTo(-10, 10);
    expect(restored.snapshot.fields.find(f => f.id === idle)!.value).toBe(300);
    expect(original.value).toBe(300.002);
    expect(seen[0].outgoing("QubitA", "quantum.factor")).toHaveLength(1);
    sim.dispose();
});
