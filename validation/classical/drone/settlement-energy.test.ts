/**
 * Recompute kinetic and spring energy on a stationary, nonuniform snow grid.
 * No external load, dissipation or heating can supply the work of a slope.
 */
import { expect, test } from "vitest";
import { compileModel, createPhysicsSchema } from "@cyanmycelium/physics-model/model";
import { createSimulation, type ISimulationSnapshot } from "@cyanmycelium/physics-model/classical";
import { sampleContact, snowLandingDocument } from "./snow-landing.js";

function terrain(depths: number[], interpolation = "linear", x = 0, z = 0.089, vx = 0.5, spacing = 0.1) {
    const doc = snowLandingDocument();
    const props = (id: string) => doc.nodes.find(n => n.id === id)!.values!;
    props("Gravite").initialValue = [0, 0, 0];
    props("Corps01").initialPose = { position: [x, 0, z], orientation: [0, 0, 0, 1] };
    props("Corps01").initialVelocity = [vx, 0, 0];
    Object.assign(props("Reaction01").parameters as object, { damping: 0, friction: 0 });
    props("Conduction01").enabled = false;
    doc.nodes.push({ id: "depth", definition: "physics.Field", values: {
        quantityKind: "Length", unit: "m", componentShape: [], initialValue: depths,
        sampling: { kind: "regularGrid", counts: [depths.length, 1], origin: [0, 0], spacing: [spacing, 1], interpolation },
    } });
    doc.links.push(
        { id: "grid", definition: "physics.fieldOn", ini: "depth", fin: "Surface01" },
        { id: "snow", definition: "physics.representationField", ini: "Neige01", fin: "depth", values: { role: "settlement" } },
    );
    return doc;
}

function energy(snapshot: ISimulationSnapshot): number {
    const { velocity, angularVelocity } = snapshot.bodies[0];
    // The test paths rotate about a horizontal principal axis (Ix = Iy = 0.1 kg m²).
    expect(angularVelocity[2]).toBeCloseTo(0, 12);
    const compression = Math.max(0, -(snapshot.contacts[0]?.gap ?? 0));
    return velocity.reduce((sum, v) => sum + v * v, 0) + 0.05 * (angularVelocity[0] ** 2 + angularVelocity[1] ** 2) + 1000 * compression ** 2;
}

test.each([[0.01, 0], [0.005, 0.01]])("a linear slope from %f to %f exchanges spring and kinetic energy", (a, b) => {
    const model = compileModel(createPhysicsSchema(), terrain([a, b]));
    const drift = [0.002, 0.0005, 0.000125, 0.00003125].map(maxStep => {
        const sim = createSimulation(model, "Systeme01", { maxStep });
        const before = sim.read();
        const c = before.contacts[0];
        expect(Math.hypot(...c.normal)).toBeCloseTo(1, 13);
        expect(c.normal[0] / c.normal[2]).toBeCloseTo((b - a) / 0.1, 13);
        expect(c.normalForce * c.normal[2]).toBeCloseTo(-2000 * c.gap, 12);
        const { report, snapshot } = sim.step(0.05);
        expect(report).toMatchObject({ ok: true, balance: { externalWork: 0, dissipatedEnergy: 0, externalHeat: 0 } });
        const delta = energy(snapshot) - energy(before);
        expect(delta).toBeCloseTo(report.balance.energyResidual, 12);
        expect(Math.abs(snapshot.bodies[0].angularVelocity[1])).toBeGreaterThan(0);
        sim.dispose();
        return Math.abs(delta);
    });
    for (let i = 1; i < drift.length; i++) expect(drift[i]).toBeLessThan(drift[i - 1] / 3);
    expect(drift[3]).toBeLessThan(5e-6);
});

function rotateGrid(doc: ReturnType<typeof terrain>, c: number, s: number) {
    doc.nodes.push({ id: "rotated", definition: "physics.ReferenceFrame", values: {
        dimension: 3, transform: { translation: [0, 0, 0], basis: [c, -s, 0, s, c, 0, 0, 0, 1] },
    } });
    doc.links.push(
        { id: "parent", definition: "physics.frameParent", ini: "rotated", fin: "ENU" },
        { id: "frame", definition: "physics.domainFrame", ini: "Surface01", fin: "rotated" },
    );
}

test("a rotated sampling frame rotates the gradient and damping follows the gap rate", () => {
    const doc = terrain([0.01, 0]);
    const props = (id: string) => doc.nodes.find(n => n.id === id)!.values!;
    props("Corps01").initialVelocity = [0, 0.5, 0];
    rotateGrid(doc, 0, 1);
    Object.assign(props("Reaction01").parameters as object, { damping: 30 });
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01");
    const c = sim.read().contacts[0];
    expect(c.normal[0]).toBe(0);
    expect(c.normal[1] / c.normal[2]).toBeCloseTo(-0.1, 13);
    expect(c.normalForce * c.normal[2]).toBeCloseTo(2 + 30 * 0.05, 12);
    const result = sim.step(0.001);
    expect(result.report.ok).toBe(true);
    expect(result.report.balance.dissipatedEnergy).toBeCloseTo(30 * 0.05 ** 2 * 0.001, 14);
    sim.dispose();
});

test("a prescribed patch can remove a steep spring and releasing it restores the slope bound", () => {
    const doc = terrain([0, 0.01], "linear", 0, 0.099, 0, 0.001);
    const model = compileModel(createPhysicsSchema(), doc);
    const fixed = createSimulation(model, "Systeme01", { minStep: 0.002 });
    expect(fixed.step(0.002).report.diagnostics[0]?.code).toBe("MIN_STEP");
    const sim = createSimulation(model, "Systeme01", {
        minStep: 0.002, laws: [{ id: "host", evaluate: v => ({ sessionLinks: v.revision ? [] : sampleContact() }) }],
    });
    const takeover = sim.step(0.002);
    expect(takeover.report.ok).toBe(true);
    expect(sim.step(0.002).report.diagnostics[0]?.code).toBe("MIN_STEP");
    expect(sim.read()).toBe(takeover.snapshot);
    fixed.dispose();
    sim.dispose();
});

test.each([
    { samples: [0.01, 0], x: 0.045, z: 0.089, vx: 0.5 },
    { samples: [0.005, 0.01], x: 0.055, z: 0.089, vx: -0.5 },
    { samples: [0.01, 0], x: 0.045, z: 0.095, vx: 0.5 },
    { samples: [0.01, 0, 0.01], x: 0.04, z: 0.089, vx: 60 },
])("a contact sees the same surface with either field lookup ($samples, vx=$vx)", ({ samples, x, z, vx }) => {
    const run = (method: string) => {
        const doc = terrain(samples, method, x, z, vx);
        const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01");
        const initial = sim.read();
        // Keep the 60 m/s crossing inside the finite domain.
        const { report, snapshot } = sim.step(vx === 60 ? 0.002 : 0.012);
        expect(report.ok).toBe(true);
        expect(energy(snapshot) - energy(initial)).toBeCloseTo(report.balance.energyResidual, 10);
        expect(Math.sign(snapshot.bodies[0].pose.position[0] - 0.05)).toBe(Math.sign(vx));
        sim.dispose();
        return { report, bodies: snapshot.bodies, contacts: snapshot.contacts };
    };
    expect(run("nearest")).toEqual(run("linear"));
});

test.each([[0.01, 0.01, 0.089], [0.01, 0, 0.105]])("equal depths or a clear support allow a crossing", (a, b, z) => {
    const doc = terrain([a, b], "nearest", 0.045, z);
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01");
    const { report, snapshot } = sim.step(0.012);
    expect(report.ok).toBe(true);
    expect(snapshot.bodies[0].pose.position[0]).toBeGreaterThan(0.05);
    sim.dispose();
});

test.each([
    [1, 0, 1e-15, 0.002], [1, 45, 0, 0.002], [2, 0, -1e-15, 0.002],
    [2, 15, 0, 0.002], [2, 5, 0, 0.00003125], [2, 90, 0, 0.00003125],
])("the grid edge is shared by sampling and sweeping (width %i, angle %i, drift %f)", (width, angle, drift, maxStep) => {
    const doc = terrain([0.01, 0], "nearest");
    const theta = angle * Math.PI / 180, c = Math.cos(theta), s = Math.sin(theta);
    rotateGrid(doc, c, s);
    const body = doc.nodes.find(n => n.id === "Corps01")!.values!;
    body.initialVelocity = [0.5 * c, 0.5 * s + drift, 0];
    body.initialPose = { position: [0.045 * c, 0.045 * s, 0.089], orientation: [0, 0, 0, 1] };
    const depth = doc.nodes.find(n => n.id === "depth")!.values!;
    Object.assign(depth.sampling as object, { counts: [2, width] });
    depth.initialValue = width === 1 ? [0.01, 0] : [0.01, 0.01, 0, 0];
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01", { maxStep });
    const initial = sim.read();
    const { report, snapshot } = sim.step(0.05);
    expect(report).toMatchObject({ ok: true, acceptedDuration: 0.05 });
    expect(energy(snapshot) - energy(initial)).toBeCloseTo(report.balance.energyResidual, 11);
    const [x, y] = snapshot.bodies[0].pose.position;
    expect(x * c + y * s).toBeGreaterThan(0.05);
    expect(y * c - x * s).toBeCloseTo(0, 12);
    sim.dispose();
});

test("crossing the diagonal of four samples gives the same contact in every frame", () => {
    function run(angle: number) {
        const c = Math.cos(angle * Math.PI / 180), s = Math.sin(angle * Math.PI / 180);
        const doc = terrain([0.01, 0, 0, 0.01], "nearest");
        rotateGrid(doc, c, s);
        const body = doc.nodes.find(n => n.id === "Corps01")!.values!;
        const diagonal = (x: number, z: number) => [x * (c - s), x * (c + s), z];
        body.initialPose = { position: diagonal(0.0496, 0.089), orientation: [0, 0, 0, 1] };
        body.initialVelocity = diagonal(0.5, 0);
        const field = doc.nodes.find(n => n.id === "depth")!.values!;
        Object.assign(field.sampling as object, { counts: [2, 2], spacing: [0.1, 0.1] });
        const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01");
        const initial = sim.read();
        const u = 0.496;
        expect(initial.contacts[0].gap).toBeCloseTo(-0.011 + 0.01 * ((1 - u) ** 2 + u ** 2), 13);
        const { snapshot, report } = sim.step(0.002);
        expect(report.ok).toBe(true);
        const [x, y] = snapshot.bodies[0].pose.position;
        expect(x * c + y * s).toBeGreaterThan(0.05);
        expect(y * c - x * s).toBeGreaterThan(0.05);
        const delta = energy(snapshot) - energy(initial);
        expect(delta).toBeCloseTo(report.balance.energyResidual, 12);
        sim.dispose();
        return [snapshot.contacts[0].gap, snapshot.contacts[0].normalForce, delta];
    }
    const reference = run(0);
    for (const angle of [1, 2, 3, 5, 10, 15, 20, 30, 45, 60, 75, 90]) {
        run(angle).forEach((value, i) => expect(value).toBeCloseTo(reference[i], 11));
    }
});

test.each([2, 3])("resolve contact within the first interval on an axis of %i samples", n => {
    for (const diagonal of [false, true]) {
        const width = diagonal ? n : 1;
        const samples = Array.from({ length: n * width }, (_, i) => i < width || (diagonal && i % width === 0) ? 0.01 : 0);
        const doc = terrain(samples, "linear", 1e-6, 0.091, 0.49, 0.001);
        const field = doc.nodes.find(row => row.id === "depth")!.values!;
        Object.assign(field.sampling as object, { counts: [n, width], spacing: [0.001, 0.001] });
        if (diagonal) {
            const body = doc.nodes.find(row => row.id === "Corps01")!.values!;
            body.initialPose = { position: [1e-6, 1e-6, 0.089], orientation: [0, 0, 0, 1] };
            body.initialVelocity = [0.49, 0.49, 0];
        }
        const model = compileModel(createPhysicsSchema(), doc);
        const run = (maxStep: number) => {
            const sim = createSimulation(model, "Systeme01", { maxStep });
            const before = sim.read();
            expect(before.contacts.length).toBe(diagonal ? 1 : 0);
            const { report, snapshot } = sim.step(0.002);
            expect(report).toMatchObject({ ok: true, balance: { externalWork: 0, dissipatedEnergy: 0, externalHeat: 0 } });
            expect(report.substeps).toBeGreaterThan(1);
            expect(snapshot.contacts).toHaveLength(1);
            expect(snapshot.bodies[0].pose.position[0]).toBeLessThan(0.001);
            const delta = energy(snapshot) - energy(before);
            expect(delta).toBeCloseTo(report.balance.energyResidual, 11);
            sim.dispose();
            return Math.abs(delta);
        };
        const coarse = run(0.002);
        expect(coarse).toBeLessThan(diagonal ? 0.003 : 0.0012);
        expect(run(0.000001)).toBeLessThan(coarse / 10);
    }
});

test("first contact on the same physical incline is independent of grid density and reference height", () => {
    const run = (n: number, offset: number, maxStep = 0.002) => {
        const samples = Array.from({ length: n }, (_, i) => offset + 0.02 * (n - 1 - i) / (n - 1));
        const doc = terrain(samples, "linear", 0.000997, 0.09, 0.015, 0.002 / (n - 1));
        const surface = doc.nodes.find(row => row.id === "Surface01")!.values!;
        Object.assign(surface.geometry as object, { point: [0, 0, offset] });
        const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01", { maxStep });
        const initial = sim.read();
        expect(initial.contacts).toHaveLength(0);
        const { report, snapshot } = sim.step(0.002);
        expect(report).toMatchObject({ ok: true, balance: { externalWork: 0, externalHeat: 0, dissipatedEnergy: 0 } });
        // The pad starts 30 micrometres clear and moves less than 1/64 of the coarsest interval.
        const body = snapshot.bodies[0], [, qy, , qw] = body.pose.orientation;
        const x = body.pose.position[0] - 0.2 * qy * qw;
        const z = body.pose.position[2] - 0.1 * (1 - 2 * qy * qy);
        const gap = z + 0.02 - 10 * x;
        expect(gap).toBeLessThan(0);
        expect(snapshot.contacts[0].gap).toBeCloseTo(gap, 13);
        const drift = energy(snapshot) - energy(initial);
        expect(drift).toBeCloseTo(report.balance.energyResidual, 12);
        expect(Math.abs(drift)).toBeLessThan(0.005 * energy(initial));
        sim.dispose();
        return { count: report.substeps, drift, speed: body.velocity[0] };
    };
    const reference = run(2, 0);
    for (const n of [2, 9, 129]) for (const offset of [0, 0.01]) {
        const trial = run(n, offset);
        expect(trial.count).toBe(reference.count);
        expect(trial.speed).toBeCloseTo(reference.speed, 12);
        expect(trial.drift).toBeCloseTo(reference.drift, 12);
    }
    expect(Math.abs(run(2, 0, 0.000001).drift)).toBeLessThan(Math.abs(reference.drift) / 10);
});

test("a gentle incline keeps its time step under resampling and a one-ulp perturbation", () => {
    for (const n of [3, 41, 401, 801]) for (const noisy of [false, true]) {
        const samples = Array.from({ length: n }, (_, i) => 400 * 2 ** -23 * (n - 1 - i) / (n - 1));
        if (noisy) samples[(n - 1) / 2] += 2 ** -68;
        const doc = terrain(samples, "linear", 0.01, 0.089, 10, 0.04 / (n - 1));
        const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01", { maxSubsteps: 1 });
        const before = sim.read();
        const { report, snapshot } = sim.step(0.002);
        expect(report).toMatchObject({ ok: true, substeps: 1 });
        expect(energy(snapshot) - energy(before)).toBeCloseTo(report.balance.energyResidual, 11);
        sim.dispose();
    }
});

function narrowRamp(height = 0.01, z = 0.089, samples = 7) {
    return terrain([height, height, ...new Array<number>(samples - 2).fill(0)], "linear", 0.00025, z, 0.5, 0.0005);
}

test("a single request resolves the ramp between two flat regions and accounts for rotation", () => {
    const model = compileModel(createPhysicsSchema(), narrowRamp());
    const run = (maxStep: number) => {
        const sim = createSimulation(model, "Systeme01", { maxStep });
        const before = sim.read();
        const { report, snapshot } = sim.step(0.002);
        expect(report).toMatchObject({ ok: true, balance: { externalWork: 0, dissipatedEnergy: 0, externalHeat: 0 } });
        expect(report.substeps).toBeGreaterThan(1);
        expect(snapshot.bodies[0].velocity[0]).toBeCloseTo(0.355, 2);
        const delta = energy(snapshot) - energy(before);
        expect(delta).toBeCloseTo(report.balance.energyResidual, 12);
        sim.dispose();
        return Math.abs(delta);
    };
    const coarse = run(0.002);
    expect(coarse).toBeLessThan(0.001);
    expect(run(0.000001)).toBeLessThan(coarse / 3);
});

test.each([
    { options: { maxSubsteps: 2 }, code: "MAX_SUBSTEPS" },
    { options: { minStep: 0.0001 }, code: "MIN_STEP" },
])("spatial refinement respects $code and rolls back all proposed heat and motion", ({ options, code }) => {
    const sim = createSimulation(compileModel(createPhysicsSchema(), narrowRamp()), "Systeme01", {
        ...options, laws: [{ id: "heat", evaluate: v => ({
            fieldRates: [{ fieldId: v.fieldId("Patin01", "temperature")!, rate: 1 }],
        }) }],
    });
    const initial = sim.read();
    const { report, snapshot } = sim.step(0.002);
    expect(report).toMatchObject({ ok: false, substeps: 1, acceptedDuration: 0, diagnostics: [{ code }] });
    expect(snapshot).toBe(initial);
    expect(Object.values(report.balance).every(n => n === 0)).toBe(true);
    sim.dispose();
});

test("a short ramp does not impose its resolution on the rest of a flat path", () => {
    const model = compileModel(createPhysicsSchema(), narrowRamp(0.0005, 0.0985, 60));
    const sim = createSimulation(model, "Systeme01", { maxSubsteps: 200 });
    const result = sim.step(0.04);
    expect(result.report).toMatchObject({ ok: true, acceptedDuration: 0.04, revision: 1 });
    expect(result.snapshot.clockSeconds).toBe(0.04);
    expect(result.report.substeps).toBeGreaterThan(20);
    expect(result.report.substeps).toBeLessThan(200);
    expect(Math.abs(result.report.balance.energyResidual)).toBeLessThan(0.0001);
    sim.dispose();
});

test.each([[0, 0.089], [0.01, 0.105]])("flat or airborne motion needs no spatial retry", (height, z) => {
    const sim = createSimulation(compileModel(createPhysicsSchema(), narrowRamp(height, z)), "Systeme01", { maxSubsteps: 1 });
    expect(sim.step(0.002).report).toMatchObject({ ok: true, substeps: 1 });
    sim.dispose();
});
