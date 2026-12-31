/**
 * Repeated host contributions keep the same contact topology. Constructors
 * count actual bindings independently of the machine's wall clock speed.
 */
import { expect, test } from "vitest";
import { GraphOLink } from "@cyanmycelium/graph-core/graph";
import { compileModel, type IModelLink } from "@cyanmycelium/physics-model/model";
import { createSimulation, type IReadonlyPhysicalSnapshot } from "@cyanmycelium/physics-model/classical";
import { snowLandingDocument } from "./classical/drone/snow-landing.js";
import { createBellDocument, createBellSchema } from "./quantum/bell/bell.js";

test("empty, equal, changed and invalid probe values and aliases on one continuous touch", () => {
    const doc = snowLandingDocument(), circuit = createBellDocument();
    doc.nodes.push(...circuit.nodes);
    doc.links.push(...circuit.links, { id: "circuit", definition: "physics.includes", ini: "Systeme01", fin: "Circuit01" });
    const body = doc.nodes.find(n => n.id === "Corps01")!.values!;
    body.initialPose = { position: [0, 0, 0.09019], orientation: [0, 0, 0, 1] };
    body.initialVelocity = [0, 0, 0];
    const schema = createBellSchema();
    schema.link("app.probe", "physics.RigidBody", "physics.contact", { transient: true });
    schema.attribute("app.probe", "index", { kind: "integer" });
    schema.attribute("app.probe", "calibration", { kind: "object" });
    schema.attribute("physics.RigidBody", "first", { kind: "integer" });
    schema.attribute("physics.RigidBody", "second", { kind: "integer" });
    doc.properties = ["first", "second"].map((id, value) => ({ id, owner: "Corps01", att: "physics.RigidBody." + id, value }));
    let constructions = 0;
    class Probe extends GraphOLink {
        constructor(...args: ConstructorParameters<typeof GraphOLink>) {
            super(...args);
            constructions++;
        }
    }
    const views: IReadonlyPhysicalSnapshot[] = [];
    let values: IModelLink["values"], refs: IModelLink["refs"];
    const sim = createSimulation(compileModel(schema, doc), "Systeme01", {
        classes: { nodes: {}, links: { "app.probe": Probe } },
        laws: [{ id: "observe", evaluate(view) {
            views.push(view);
            return { sessionLinks: [{ id: "probe", definition: "app.probe", ini: "Corps01", fin: view.contacts[0].id, values, refs }] };
        } }],
    });
    function tick(count = 1) {
        const result = sim.step(0.002 * count);
        expect(result.report.diagnostics).toEqual([]);
        expect(result.report.substeps).toBe(count);
        return views.at(-1)!;
    }
    tick();
    const bare = constructions;
    expect(bare).toBe(1);
    values = {};
    refs = {};
    tick(8);
    expect(constructions).toBe(bare);
    const input = { axes: [1, 2], label: "pad" };
    values = { calibration: input, index: 4 };
    tick();
    const bound = constructions;
    expect(bound).toBe(bare + 1);
    values = { index: 4, calibration: { label: "pad", axes: [1, 2] } };
    const previous = tick(8);
    expect(constructions).toBe(bound);
    values = { calibration: input, index: 4 };
    input.axes.reverse();
    tick();
    expect(constructions).toBeGreaterThan(bound);
    const updated = tick();
    values = {};
    refs = { index: "first" };
    tick();
    const aliased = constructions;
    refs = { index: "first" };
    const first = tick(8);
    expect(constructions).toBe(aliased);
    refs.index = "second";
    tick();
    expect(constructions).toBeGreaterThan(aliased);
    const second = tick();
    const before = sim.read();
    refs.index = "unknown";
    expect(sim.step(0.002).report.diagnostics[0]?.code).toBe("INVALID_REFERENCE");
    refs = undefined;
    values = { index: "bad" };
    expect(sim.step(0.002).report.diagnostics[0]?.code).toBe("INVALID_VALUE");
    expect(sim.read()).toBe(before);
    sim.dispose();
    expect(previous.getProperty("probe", "app.probe.calibration")).toEqual({ label: "pad", axes: [1, 2] });
    expect(updated.getProperty("probe", "app.probe.calibration")).toEqual({ label: "pad", axes: [2, 1] });
    for (const [index, view] of [first, second].entries()) {
        const probe = view.outgoing("Corps01", "app.probe")[0];
        expect(probe).toBeInstanceOf(Probe);
        expect(probe.ofin).toBe(view.resolve(view.contacts[0].id));
        expect(Reflect.get(probe, "index")).toBe(index);
        expect(view.getProperty("probe", "app.probe.index")).toBe(index);
        expect(view.getProperty("FactorB", "quantum.factor.index")).toBe(1);
    }
});
