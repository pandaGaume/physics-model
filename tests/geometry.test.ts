/**
 * Checks domain dimensions, coordinate frames and rigid body supports in the design graph.
 * Each interface accounts for its own contact area in a consistent frame.
 */
import { describe, expect, it } from "vitest";
import { createPhysicsSchema, loadModel, type IModelDocument, type IModelLink, type IModelNode } from "../src/model/index.js";

const origin = [0, 0, 0];
const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const pose = { position: origin, orientation: [0, 0, 0, 1] };
const point = { id: "tip", kind: "point", patchArea: 0.1, centerBody: origin };
const plane = { kind: "plane", point: origin, normal: [0, 0, 1] };
const box = { kind: "box", min: origin, max: [1, 1, 1] };

function domain(id: string, dimension: number, embeddingDimension: number, geometry: unknown): IModelNode {
    return { id, definition: "physics.PhysicalDomain", values: { dimension, embeddingDimension, geometry } };
}

function frame(id: string, basis = identity, translation = origin): IModelNode {
    return { id, definition: "physics.ReferenceFrame", values: { dimension: translation.length, transform: { basis, translation } } };
}

function body(values: Record<string, unknown> = {}): IModelNode {
    return {
        id: "rigid", definition: "physics.RigidBody",
        values: { mass: 2, initialPose: pose, inertiaBody: [4, 1, 0, 1, 3, 1, 0, 1, 2], ...values },
    };
}

function design(...nodes: IModelNode[]): IModelDocument {
    return { id: "test", revision: 0, nodes, links: [] };
}

function load(doc: IModelDocument) {
    return loadModel(createPhysicsSchema(), doc);
}

function reject(doc: IModelDocument, subjectId: string): void {
    expect(() => load(doc)).toThrow(expect.objectContaining({ name: "ModelError", subjectId }));
}

describe("domain dimensions and frames", () => {
    it("shares equal-dimensional measures but prevents an area alias being reused as a volume", () => {
        const a = domain("a", 2, 3, plane);
        const b = domain("b", 2, 3, plane);
        const doc = design(a, b);
        doc.properties = [{ id: "area", owner: "a", att: "physics.PhysicalDomain.measure", value: 1 }];
        b.refs = { measure: "area" };
        expect(load(doc).propertyId("b", "physics.PhysicalDomain.measure")).toBe("area");
        Object.assign(b.values!, { dimension: 3, geometry: box });
        expect(() => load(doc)).toThrow(expect.objectContaining({ code: "INVALID_ALIAS", subjectId: "b" }));
    });

    it.each([true, false])("rejects a volume shared with a porosity (volume owns property: %s)", volumeOwns => {
        const volume = domain("volume", 3, 3, { ...box, max: [1, 1, 0.5] });
        const snow: IModelNode = { id: "snow", definition: "physics.GranularMedium" };
        const doc = design(snow, volume);
        doc.links.push({ id: "occupies", definition: "physics.occupies", ini: snow.id, fin: volume.id });
        const owner = volumeOwns ? volume : snow;
        const user = volumeOwns ? snow : volume;
        const att = volumeOwns ? "physics.PhysicalDomain.measure" : "physics.GranularMedium.initialPorosity";
        const name = volumeOwns ? "initialPorosity" : "measure";
        doc.properties = [{ id: "shared", owner: owner.id, att, value: 0.5 }];
        user.refs = { [name]: "shared" };
        expect(() => load(doc)).toThrow(expect.objectContaining({ code: "INVALID_ALIAS", subjectId: user.id }));
        delete user.refs;
        (user.values ??= {})[name] = 0.5;
        expect(load(doc).propertyId(user.id, user.definition + "." + name)).toBeUndefined();
    });

    it("allows embedded domains, finite volumes and resources by id or descriptor", () => {
        const mesh = { id: "mesh", shape: [3, 3], revision: 1, codec: "vertices", dtype: "float64" };
        const doc = design(
            domain("point", 0, 3, { kind: "point", position: origin }),
            domain("edge", 1, 2, { kind: "box", min: [0, 0], max: [2, 0] }),
            domain("sphere", 2, 3, { kind: "sphere", center: origin, radius: 2 }),
            domain("box", 3, 3, box),
            domain("asset", 2, 3, { kind: "asset", resource: "mesh" }),
            domain("topology", 2, 3, { kind: "topology", resource: mesh }),
        );
        doc.resources = [mesh];
        expect(load(doc).clone().toDocument()).toEqual(doc);
        mesh.revision++;
        doc.resources = [{ ...mesh, revision: 1 }];
        reject(doc, "topology");
        delete doc.resources;
        reject(doc, "asset");
    });

    it.each([
        domain("N exceeds M", 3, 2, box),
        domain("point rank", 1, 3, { kind: "point", position: origin }),
        domain("box bounds", 3, 3, { ...box, min: [2, 0, 0] }),
        domain("plane normal", 2, 3, { ...plane, normal: [0, 0, 2] }),
        domain("sphere radius", 3, 3, { kind: "sphere", center: origin, radius: 0 }),
        domain("unknown geometry", 2, 3, { kind: "other" }),
        frame("root translation", identity, [0, 1, 0]),
        frame("root rotation", [0, -1, 0, 1, 0, 0, 0, 0, 1]),
        frame("basis size", [1, 0]),
    ])("rejects $id", node => reject(design(node), node.id));

    it("matches the frame to the embedding dimension and checks parent transforms", () => {
        const doc = design(domain("D", 2, 3, plane), frame("root"), frame("local", [1, 0, 0, 1], [0, 0]));
        doc.links.push({ id: "located", definition: "physics.domainFrame", ini: "D", fin: "local" });
        reject(doc, "D");
        doc.links.push({ id: "relative", definition: "physics.frameParent", ini: "local", fin: "root" });
        reject(doc, "local");
        doc.nodes[2] = frame("local", [1, 0, 0, 0, 1, 0, 0, 1, 0]);
        reject(doc, "local");
    });
});

function boundary(): IModelDocument {
    const doc = design(
        { id: "surface", definition: "physics.Interface", values: { dimension: 2, embeddingDimension: 3, geometry: plane } },
        { id: "a", definition: "physics.Medium" },
        { id: "b", definition: "physics.Medium" },
        domain("below", 3, 3, { ...box, min: [0, -1, 0], max: [1, 0, 1] }),
        domain("above", 3, 3, box),
    );
    doc.links.push(
        { id: "left", definition: "physics.interfaceParticipant", ini: "surface", fin: "a", values: { role: "a", side: "minus" } },
        { id: "right", definition: "physics.interfaceParticipant", ini: "surface", fin: "b", values: { role: "b", side: "plus" } },
        { id: "aDomain", definition: "physics.occupies", ini: "a", fin: "below" },
        { id: "bDomain", definition: "physics.occupies", ini: "b", fin: "above" },
    );
    return doc;
}

describe("interfaces", () => {
    function contactDesign(): IModelDocument {
        const doc = boundary();
        doc.nodes.push(body({ supports: [point, { ...point, id: "heel", patchArea: 0.2, centerBody: [1, 0, 0] }] }), {
            id: "reaction", definition: "physics.Transfer", values: {
                kernelKind: "contactPenalty", parameters: {
                    kind: "contactPenalty", stiffness: 1, damping: 0, friction: 0, velocityEpsilon: 1, heatFractionBody: 0,
                },
            },
        });
        return doc;
    }

    function patch(id: string, area: number, surface = "surface"): IModelLink[] {
        return [
            { id, definition: "physics.contact", ini: "rigid", fin: surface, values: { supportId: id, patchId: id, area } },
            { id: "target-" + id, definition: "physics.contactTargetMedium", ini: id, fin: "a" },
            { id: "law-" + id, definition: "physics.transferOnContact", ini: "reaction", fin: id },
        ];
    }

    it("represents contact by the OLINK alone and rejects a separated support", () => {
        const model = load(contactDesign());
        expect(model.definition("physics.contact.active")).toBeUndefined();
        const rows = patch("tip", 0.1);
        for (const active of [false, true]) {
            rows[0].values!.active = active;
            expect(() => model.withSessionLinks(rows)).toThrow(expect.objectContaining({ code: "INVALID_ATTRIBUTE" }));
        }
        delete rows[0].values!.active;
        rows[0].values!.gap = 0.001;
        expect(() => model.withSessionLinks(rows)).toThrow(expect.objectContaining({ code: "INVALID_VALUE" }));
        for (const gap of [0, -0.001]) {
            rows[0].values!.gap = gap;
            const view = model.withSessionLinks(rows);
            expect(view.outgoing("rigid", "physics.contact")).toHaveLength(1);
            expect(view.getProperty("tip", "physics.contact.gap")).toBe(gap);
            expect(view.resolve("tip")).not.toHaveProperty("active");
        }
        expect(model.outgoing("rigid", "physics.contact")).toHaveLength(0);
    });

    it("an extension ATT named active cannot disable inherited contact obligations", () => {
        const schema = createPhysicsSchema();
        schema.link("test.contact", "physics.RigidBody", "physics.Interface", { transient: true }).extends =
            [schema.definition("physics.contact")!];
        schema.attribute("test.contact", "active", { kind: "boolean", required: true });
        const doc = contactDesign();
        doc.nodes[0].values!.measure = 0.2;
        const model = loadModel(schema, doc);
        const rows = patch("tip", 0.1);
        rows[0].definition = "test.contact";
        rows[0].values!.active = false;
        const view = model.withSessionLinks(rows);
        expect(view.getProperty("tip", "test.contact.active")).toBe(false);
        expect(view.instances("physics.contact")).toHaveLength(1);
        expect(() => view.withSessionLinks(patch("heel", 0.2))).toThrow(
            expect.objectContaining({ code: "CONTACT_AREA_EXCEEDED" }),
        );
        expect(() => model.withSessionLinks(rows.slice(0, 2))).toThrow(expect.objectContaining({ code: "INVALID_REACTION" }));
        expect(() => model.withSessionLinks([rows[0], rows[2]])).toThrow(
            expect.objectContaining({ code: "INVALID_INSTANCE" }),
        );
        expect(() => model.withSessionLinks([...rows, { ...rows[1], id: "extra" }])).toThrow(
            expect.objectContaining({ code: "INVALID_INSTANCE" }),
        );
    });

    it.each(["measure", "plane"])("bounds cumulative contact area from %s with rounding tolerance", source => {
        const doc = contactDesign(), values = doc.nodes[0].values!;
        if (source === "measure") values.measure = 0.3;
        else values.geometry = { ...plane, area: 0.3 };
        const first = load(doc).withSessionLinks(patch("tip", 0.1));
        expect(first.withSessionLinks(patch("heel", 0.2)).resolve("heel")).toBeDefined();
        expect(() => first.withSessionLinks(patch("heel", 0.21))).toThrow(expect.objectContaining({
            code: "CONTACT_AREA_EXCEEDED", subjectId: "surface",
        }));
        expect(first.resolve("heel")).toBeUndefined();
    });

    it("accounts for each interface separately and preserves a zero area", () => {
        const doc = contactDesign();
        doc.nodes[0].values!.measure = 0;
        expect(() => load(doc).withSessionLinks(patch("tip", 1e-14))).toThrow(expect.objectContaining({
            code: "CONTACT_AREA_EXCEEDED", subjectId: "surface",
        }));
        doc.nodes[0].values!.measure = 0.2;
        doc.nodes.push({ ...doc.nodes[0], id: "other", values: { ...doc.nodes[0].values } });
        doc.links.push(...doc.links.slice(0, 2).map(link => ({ ...link, id: "other-" + link.id, ini: "other" })));
        const session = load(doc).withSessionLinks([...patch("tip", 0.1), ...patch("heel", 0.2, "other")]);
        expect(session.instances("physics.contact")).toHaveLength(2);
    });

    it("composes child-to-parent bases for world normals and ignores translation", () => {
        const doc = boundary();
        doc.nodes.push(frame("world"), frame("turn", [0, -1, 0, 1, 0, 0, 0, 0, 1], [0, 0, 1]),
            frame("tilt", [0, 0, 1, 0, 1, 0, -1, 0, 0]));
        doc.links.push(
            { id: "located", definition: "physics.domainFrame", ini: "surface", fin: "tilt" },
            { id: "tiltParent", definition: "physics.frameParent", ini: "tilt", fin: "turn" },
            { id: "turnParent", definition: "physics.frameParent", ini: "turn", fin: "world" },
        );
        const values = doc.nodes[0]!.values!;
        values.normal = [0, 0, 1];
        expect(load(doc).toDocument()).toEqual(doc);
        values.normalFrame = "world";
        reject(doc, "surface");
        values.normal = [0, 1, 0];
        expect(load(doc).clone().toDocument()).toEqual(doc);
        values.normal = [0, -1, 0];
        reject(doc, "surface");
    });

    it("permits mixed sides on a diffuse volume with positive thickness and two distinct media", () => {
        const doc = boundary();
        doc.links[0]!.values!.side = "mixed";
        reject(doc, "surface");
        const values = doc.nodes[0]!.values!;
        Object.assign(values, { boundaryKind: "diffuse", geometry: box, dimension: 3 });
        reject(doc, "surface");
        values.thickness = 0.01;
        expect(load(doc).toDocument()).toEqual(doc);
        doc.links[1]!.fin = "a";
        reject(doc, "surface");
    });
});

describe("rigid bodies", () => {
    it.each([
        ["asymmetric inertia", { inertiaBody: [2, 1, 0, 0, 2, 0, 0, 0, 1] }],
        ["singular inertia", { inertiaBody: [2, 2, 0, 2, 2, 0, 0, 0, 1] }],
        ["indefinite inertia", { inertiaBody: [1, 0, 0, 0, 1, 2, 0, 2, 1] }],
        ["nonunit orientation", { initialPose: { ...pose, orientation: [0, 0, 0, 1 + 1e-10] } }],
        ["duplicate support", { supports: [point, point] }],
        ["zero patch area", { supports: [{ ...point, patchArea: 0 }] }],
        ["missing sphere radius", { supports: [{ ...point, kind: "sphere" }] }],
        ["point with nonzero radius", { supports: [{ ...point, radius: 1 }] }],
        ["foreign medium", { supports: [{ ...point, mediumId: "other" }] }],
    ] as const)("rejects %s", (_, values) => reject(design(body(values)), "rigid"));

    it("checks poses on body parts and constitutive media and resolves the support by body", () => {
        const support = { ...point, kind: "sphere", radius: 0.1, mediumId: "pad" };
        const doc = design(body({ supports: [support] }), { id: "parent", definition: "physics.Body" },
            { id: "pad", definition: "physics.SolidMedium" }, domain("volume", 3, 3, box));
        doc.links.push(
            { id: "part", definition: "physics.bodyPart", ini: "parent", fin: "rigid", values: { localPose: pose } },
            { id: "mounted", definition: "physics.bodyMedium", ini: "rigid", fin: "pad", values: { role: "pad", localPose: pose } },
            { id: "occupies", definition: "physics.occupies", ini: "pad", fin: "volume" },
        );
        expect(load(doc).clone().toDocument()).toEqual(doc);
        for (const link of doc.links.slice(0, 2)) {
            link.values!.localPose = { ...pose, orientation: [0, 0, 0, 0] };
            reject(doc, link.id);
            link.values!.localPose = pose;
        }
    });
});
