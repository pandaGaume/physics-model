/**
 * Extends the drone fixture to exercise the full catalogue of concrete classes and links.
 * Reloading the design must preserve declarations while leaving temporary contacts behind.
 */
import { expect, test } from "vitest";
import { createPhysicsSchema, loadModel } from "@cyanmycelium/physics-model/model";
import { sampleContact, snowLandingDocument } from "./snow-landing.js";

// Exercise the complete catalogue on a variant, keeping the reference landing fixture minimal.
function extendedLanding() {
    const doc = snowLandingDocument();
    const air = doc.nodes.find(n => n.id === "Air01")!;
    Object.assign(air.values!, { thermalMode: "fixed", initialTemperature: 270 });
    doc.nodes.push(
        { id: "Assembly", definition: "physics.Body" },
        { id: "Layer", definition: "physics.Medium" },
        { id: "Before", definition: "physics.PhysicalState" },
        { id: "After", definition: "physics.PhysicalState" },
        {
            id: "Local", definition: "physics.ReferenceFrame",
            values: { dimension: 3, transform: { translation: [0, 0, 0.2], basis: [1, 0, 0, 0, 1, 0, 0, 0, 1] } },
        },
        {
            id: "Settlement", definition: "physics.Field",
            values: { quantityKind: "Length", unit: "m", componentShape: [], sampling: { kind: "uniform" }, initialValue: 0 },
        },
        {
            id: "Compaction", definition: "physics.ConstitutiveLaw",
            values: {
                kernelKind: "snowCompaction",
                parameters: {
                    kind: "snowCompaction", yieldPressure: 800, plasticViscosity: 2e5,
                    maxSettlement: 0.02, maxSettlementRate: 0.01,
                },
            },
        },
        {
            id: "Exposed", definition: "physics.Transfer",
            values: { kernelKind: "thermalConductance", parameters: { kind: "thermalConductance", coefficient: 5 } },
        },
    );
    doc.links.push(
        { id: "part", definition: "physics.bodyPart", ini: "Assembly", fin: "Corps01" },
        { id: "boundary", definition: "physics.bodyBoundary", ini: "Assembly", fin: "Surface01" },
        { id: "layer", definition: "physics.occupies", ini: "Layer", fin: "VolumeNeige" },
        { id: "parent", definition: "physics.frameParent", ini: "Local", fin: "ENU" },
        { id: "initial", definition: "physics.stateOf", ini: "Before", fin: "Corps01" },
        { id: "final", definition: "physics.stateOf", ini: "After", fin: "Corps01" },
        { id: "order", definition: "physics.precedes", ini: "Before", fin: "After", values: { cause: "landing", elapsed: 0.2 } },
        { id: "patches", definition: "physics.fieldOn", ini: "Settlement", fin: "Surface01" },
        { id: "snow", definition: "physics.representationField", ini: "Neige01", fin: "Settlement", values: { role: "settlement" } },
        { id: "depth", definition: "physics.interfaceField", ini: "Surface01", fin: "Settlement", values: { role: "settlement" } },
        { id: "law", definition: "physics.lawForMedium", ini: "Compaction", fin: "Neige01", values: { role: "compaction" } },
        { id: "exposed", definition: "physics.transferOnInterface", ini: "Exposed", fin: "Surface01", values: { mode: "exposed" } },
        { id: "from", definition: "physics.transferSource", ini: "Exposed", fin: "Air01" },
        { id: "to", definition: "physics.transferDestination", ini: "Exposed", fin: "Neige01" },
    );
    return doc;
}

test("all 15 concrete classes and all 26 relations coexist in a reloadable design plus session", () => {
    const schema = createPhysicsSchema();
    const doc = extendedLanding();
    const design = loadModel(schema, doc);
    const session = sampleContact();
    session.push({ id: "local", definition: "physics.contactField", ini: "Contact01", fin: "Settlement", values: { role: "settlement" } });
    const copy = design.withSessionLinks(session).clone();
    const concrete = new Set(doc.nodes.map(row => row.definition));
    const links = new Set([...doc.links, ...session].map(row => row.definition));
    expect(concrete.size).toBe(15);
    expect(links.size).toBe(26);
    for (const name of [...concrete, ...links]) {
        expect(copy.instances(name).some(item => copy.definitionId(item.id) === name)).toBe(true);
    }
    const abstract = ["PhysicalElement", "PhysicalRepresentation", "PhysicalLaw"];
    const declarations = [...abstract.map(name => "physics." + name), ...concrete, ...links];
    const attributes = declarations.flatMap(name => schema.definition(name)!.atts());
    expect(new Set(attributes.map(att => att.id)).size).toBe(76);
    for (const att of attributes) {
        expect(att.id).toBe(att.owner.id + "." + att.metadata!.name);
        expect(schema.definition(att.id)).toBe(att);
        expect(schema.options(att).kind).toBeDefined();
    }
    for (const name of abstract) {
        const definition = "physics." + name;
        expect(schema.isAbstract(schema.definition(definition)!)).toBe(true);
        expect(() => loadModel(schema, { id: "bad", revision: 0, nodes: [{ id: "bad", definition }], links: [] }))
            .toThrow(expect.objectContaining({ code: "INVALID_DEFINITION" }));
    }
    expect(copy.outgoing("Contact01", "physics.contactField")[0]!.ofin).toBe(copy.resolve("Settlement"));
    expect(copy.incoming("Settlement")).toHaveLength(3);
    const saved = copy.toDocument();
    expect(saved).toEqual(doc);
    saved.nodes.reverse();
    saved.links.reverse();
    const restored = loadModel(schema, JSON.parse(JSON.stringify(saved)));
    expect(restored.resolve("local")).toBeUndefined();
    expect(restored.incoming("Settlement")).toHaveLength(2);
    expect(restored.getProperty("order", "physics.precedes.elapsed")).toBe(0.2);
});

test("a contact cannot carry both an inline pressure and a pressure field", () => {
    const doc = snowLandingDocument();
    doc.nodes.push({
        id: "pressure", definition: "physics.Field",
        values: { quantityKind: "Pressure", unit: "Pa", componentShape: [], sampling: { kind: "uniform" }, initialValue: 1962 },
    });
    doc.links.push({ id: "on", definition: "physics.fieldOn", ini: "pressure", fin: "Surface01" });
    const model = loadModel(createPhysicsSchema(), doc);
    const session = sampleContact();
    session.push({ id: "local", definition: "physics.contactField", ini: "Contact01", fin: "pressure", values: { role: "pressure" } });
    expect(() => model.withSessionLinks(session)).toThrow(expect.objectContaining({ code: "DUPLICATE_PRESSURE" }));
    delete session.find(link => link.id === "Contact01")!.values!.pressure;
    expect(model.withSessionLinks(session).resolve("local")).toBeDefined();
});
