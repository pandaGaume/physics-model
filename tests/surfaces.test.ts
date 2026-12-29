/**
 * Checks how a simulation resolves gravity and contact planes through nested frames.
 * An enabled penalty needs one target medium and a normal pointing out of that medium.
 */
import { expect, test } from "vitest";
import { compileModel, createPhysicsSchema, type IModelDocument } from "../src/model/index.js";
import { bindWorld } from "../src/classical/snapshot.js";
import { bindGravity, bindSurfaces, fieldCoordinates } from "../src/classical/surfaces.js";

const penalty = {
    kernelKind: "contactPenalty",
    parameters: { kind: "contactPenalty", stiffness: 2000, damping: 30, friction: 0.4, velocityEpsilon: 0.02, heatFractionBody: 0.5 },
};

function fixture(): IModelDocument {
    const doc: IModelDocument = {
        id: "surfaces", revision: 1,
        nodes: [
            { id: "world", definition: "physics.PhysicalSystem" },
            { id: "other", definition: "physics.PhysicalSystem" },
            { id: "volume", definition: "physics.PhysicalDomain", values: {
                dimension: 3, embeddingDimension: 3, geometry: { kind: "box", min: [0, 0, 0], max: [2, 2, 2] },
            } },
            { id: "terrain", definition: "physics.Interface", values: {
                dimension: 2, embeddingDimension: 3,
                geometry: { kind: "plane", point: [1, 0, 0], normal: [0, 0, 1], area: 4 },
            } },
            { id: "snow", definition: "physics.GranularMedium" },
            { id: "air", definition: "physics.FluidMedium", values: { phase: "gas" } },
            { id: "penalty", definition: "physics.Transfer", values: { ...penalty } },
            { id: "heat", definition: "physics.Transfer", values: {
                kernelKind: "thermalConductance", parameters: { kind: "thermalConductance", coefficient: 50 },
            } },
            { id: "compact", definition: "physics.ConstitutiveLaw", values: {
                kernelKind: "snowCompaction", parameters: {
                    kind: "snowCompaction", yieldPressure: 800, plasticViscosity: 2e5, maxSettlement: 0.02, maxSettlementRate: 0.01,
                },
            } },
            { id: "root", definition: "physics.ReferenceFrame", values: {
                dimension: 3, transform: { translation: [0, 0, 0], basis: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
            } },
            { id: "rotated", definition: "physics.ReferenceFrame", values: {
                dimension: 3, transform: { translation: [1, 2, 3], basis: [0, -1, 0, 1, 0, 0, 0, 0, 1] },
            } },
            { id: "child", definition: "physics.ReferenceFrame", values: {
                dimension: 3, transform: { translation: [2, 0, 0], basis: [1, 0, 0, 0, 0, -1, 0, 1, 0] },
            } },
        ],
        links: [
            { id: "snow-volume", definition: "physics.occupies", ini: "snow", fin: "volume" },
            { id: "air-volume", definition: "physics.occupies", ini: "air", fin: "volume" },
            { id: "minus", definition: "physics.interfaceParticipant", ini: "terrain", fin: "snow", values: { side: "minus", role: "snow" } },
            { id: "plus", definition: "physics.interfaceParticipant", ini: "terrain", fin: "air", values: { side: "plus", role: "air" } },
            { id: "reaction", definition: "physics.transferOnInterface", ini: "penalty", fin: "terrain", values: { mode: "contactTemplate" } },
            { id: "exchange", definition: "physics.transferOnInterface", ini: "heat", fin: "terrain", values: { mode: "contactTemplate" } },
            { id: "law", definition: "physics.lawForMedium", ini: "compact", fin: "snow", values: { role: "compaction" } },
            { id: "frame", definition: "physics.domainFrame", ini: "terrain", fin: "child" },
            { id: "child-parent", definition: "physics.frameParent", ini: "child", fin: "rotated" },
            { id: "rotated-parent", definition: "physics.frameParent", ini: "rotated", fin: "root" },
        ],
    };
    for (const id of ["terrain", "snow", "air", "penalty", "heat", "compact"]) {
        doc.links.push({ id: "include-" + id, definition: "physics.includes", ini: "world", fin: id });
    }
    return doc;
}

function bind(doc: IModelDocument, system = "world") {
    return bindWorld(compileModel(createPhysicsSchema(), doc).instantiate(), system);
}

test("nested frames move the plane point, rotate its normal and retain the transfer templates", () => {
    const doc = fixture();
    const values = doc.nodes.find(n => n.id === "terrain")!.values!;
    Object.assign(values, { normal: [1, 0, 0], normalFrame: "world" });
    expect(bindSurfaces(bind(doc))).toMatchObject([{
        id: "terrain", point: [1, 5, 3], normal: [1, 0, 0], area: 4, targetId: "snow",
        transferIds: ["heat", "penalty"], penalty: penalty.parameters,
        compaction: { kind: "snowCompaction" }, settlementId: "session:snow:settlement",
    }]);
    expect(bindSurfaces(bind(doc, "other"))).toEqual([]);
});

test("an opposite-side solid flips the reaction, ignoring disabled laws", () => {
    const doc = fixture();
    doc.nodes.find(n => n.id === "snow")!.definition = "physics.SolidMedium";
    for (const id of ["compact", "heat"]) doc.nodes.find(n => n.id === id)!.values!.enabled = false;
    for (const link of doc.links.filter(link => link.id === "minus" || link.id === "plus")) {
        link.values!.side = link.id === "minus" ? "plus" : "minus";
    }
    const [surface] = bindSurfaces(bind(doc));
    expect(surface.normal).toEqual([-1, 0, 0]);
    expect(surface.transferIds).toEqual(["penalty"]);
    expect(surface.compaction).toBeUndefined();
    expect(surface.settlementId).toBeUndefined();
    doc.nodes.find(n => n.id === "penalty")!.values!.enabled = false;
    expect(bindSurfaces(bind(doc))).toEqual([]);
});

test("an active plane cannot silently pick one of two targets or enabled penalties", () => {
    const doc = fixture();
    doc.nodes.find(n => n.id === "air")!.definition = "physics.SolidMedium";
    delete doc.nodes.find(n => n.id === "air")!.values;
    expect(() => bindSurfaces(bind(doc))).toThrow(expect.objectContaining({ code: "AMBIGUOUS_TARGET" }));
    const second = fixture();
    second.nodes.find(n => n.id === "heat")!.values = penalty;
    expect(() => bindSurfaces(bind(second))).toThrow(expect.objectContaining({ code: "INVALID_REACTION" }));
});

test("nonfinite positions from otherwise finite local frames fail at bind time", () => {
    const doc = fixture();
    const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    for (const id of ["child", "rotated"]) {
        doc.nodes.find(n => n.id === id)!.values!.transform = { translation: [Number.MAX_VALUE, 0, 0], basis: identity };
    }
    expect(() => bindSurfaces(bind(doc))).toThrow(expect.objectContaining({ code: "INVALID_TRANSFORM" }));
});

test("an interface cannot compact a different field from its target", () => {
    const doc = fixture();
    doc.nodes.push({ id: "s", definition: "physics.Field", values: {
        quantityKind: "Length", unit: "m", componentShape: [], sampling: { kind: "uniform" }, initialValue: 0,
    } });
    doc.links.push(
        { id: "depth", definition: "physics.interfaceField", ini: "terrain", fin: "s", values: { role: "settlement" } },
        { id: "on", definition: "physics.fieldOn", ini: "s", fin: "terrain" },
    );
    expect(() => bindSurfaces(bind(doc))).toThrow(expect.objectContaining({ code: "INVALID_SETTLEMENT" }));
    doc.links.push({ id: "same", definition: "physics.representationField", ini: "snow", fin: "s", values: { role: "settlement" } });
    expect(bindSurfaces(bind(doc))[0].settlementId).toBe("s");
});

test("gravity uses the support frame by default and rotates only the components of a uniform vector", () => {
    const doc = fixture();
    expect(bindGravity(bind(doc), "world")([1, 2, 3])).toEqual([0, 0, 0]);
    doc.nodes.push({ id: "g", definition: "physics.Field", values: {
        quantityKind: "Acceleration", unit: "m/s²", componentShape: [3], sampling: { kind: "uniform" }, initialValue: [0, 0, -9.81],
    } });
    doc.links.push(
        { id: "gravity", definition: "physics.gravityField", ini: "world", fin: "g" },
        { id: "on", definition: "physics.fieldOn", ini: "g", fin: "terrain" },
    );
    const gravity = bindGravity(bind(doc), "world");
    const initial = gravity([1, 5, 3]);
    expect(initial).toEqual([-9.81, 0, 0]);
    expect(gravity([100, 0, 0])).toBe(initial);
});

test("grid positions use the domain frame while vector components use their own frame", () => {
    const doc = fixture();
    doc.nodes.push({ id: "g", definition: "physics.Field", values: {
        quantityKind: "Acceleration", unit: "m/s²", componentShape: [3],
        sampling: { kind: "regularGrid", counts: [2, 1], origin: [0, 0], spacing: [1, 1], interpolation: "linear" },
        initialValue: [0, 0, -8, 0, 0, -10],
    } });
    doc.links.push(
        { id: "gravity", definition: "physics.gravityField", ini: "world", fin: "g" },
        { id: "on", definition: "physics.fieldOn", ini: "g", fin: "terrain" },
        { id: "components", definition: "physics.fieldFrame", ini: "g", fin: "root" },
    );
    const world = bind(doc);
    expect(fieldCoordinates(world, "g")([1, 4.5, 3])).toEqual([0.5, 0, 0]);
    const gravity = bindGravity(world, "world");
    expect(gravity([1, 4.5, 3])).toEqual([0, 0, -9]);
    expect(() => gravity([1, 6, 3])).toThrow(expect.objectContaining({ code: "OUTSIDE_FIELD" }));
});
