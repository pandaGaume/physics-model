/**
 * Checks resource ATT defaults on a Bell qubit, a factor and a temporary probe on the drone.
 * A descriptor is required only for the value actually bound to each instance.
 */
import { expect, test } from "vitest";
import { GraphNode, GraphOLink } from "@cyanmycelium/graph-core/graph";
import { compileModel, type IModelClasses, type IModelLink } from "@cyanmycelium/physics-model/model";
import { snowLandingDocument } from "./classical/drone/snow-landing.js";
import { createBellDocument, createBellSchema } from "./quantum/bell/bell.js";

class Qubit extends GraphNode { readonly calibrationRef = "calibration"; }
class CalibratedLink extends GraphOLink { readonly calibrationRef = "calibration"; }

function fixture(owner: string) {
    const schema = createBellSchema(), doc = snowLandingDocument(), bell = createBellDocument();
    doc.nodes.push(...bell.nodes);
    doc.links.push(...bell.links, { id: "circuit", definition: "physics.includes", ini: "Systeme01", fin: "Circuit01" });
    schema.link("app.measure", "physics.RigidBody", "physics.Interface", { transient: true });
    schema.attribute(owner, "calibrationRef", { kind: "resource", defaultValue: "calibration" });
    const probe: IModelLink = { id: "probe", definition: "app.measure", ini: "Corps01", fin: "Surface01" };
    const rows = [...doc.nodes, ...doc.links, probe].filter(row => row.definition === owner);
    const classes: IModelClasses = owner === "quantum.Qubit"
        ? { nodes: { [owner]: Qubit }, links: {} }
        : { nodes: {}, links: { [owner]: CalibratedLink } };
    return { schema, doc, rows, classes, probe };
}

function descriptor(id: string) {
    return { id, codec: "raw", shape: [2], dtype: "float64", revision: 1 };
}

const owners = ["quantum.Qubit", "quantum.factor", "app.measure"];

test.each(owners)("%s rejects an unresolved default at the first instance that uses it", owner => {
    const { schema, doc, rows, classes, probe } = fixture(owner);
    const error = expect.objectContaining({ code: "RESOURCE_MISSING", subjectId: rows[0].id });
    if (owner === "app.measure") {
        const base = compileModel(schema, doc).instantiate(classes);
        expect(() => base.withSessionLinks([probe])).toThrow(error);
        expect(base.resolve(probe.id)).toBeUndefined();
    } else {
        expect(() => compileModel(schema, doc)).toThrow(error);
    }
});

test.each(owners)("%s resolves the effective resource in graph reads and native fields", owner => {
    for (const binding of ["default", "inline", "alias"]) {
        const { schema, doc, rows, classes, probe } = fixture(owner);
        const effective = binding === "default" ? "calibration" : "replacement";
        // With an override, deliberately omit the descriptor named by the ATT default.
        doc.resources = [descriptor(effective)];
        if (binding === "inline") {
            for (const row of rows) (row.values ??= {}).calibrationRef = effective;
        } else if (binding === "alias") {
            schema.attribute("physics.RigidBody", "calibration", { kind: "resource" });
            doc.properties = [{ id: "shared", owner: "Corps01", att: "physics.RigidBody.calibration", value: effective }];
            for (const row of rows) row.refs = { calibrationRef: "shared" };
        }
        const base = compileModel(schema, doc).instantiate(classes);
        const model = base.withSessionLinks([probe]);
        for (const { id } of rows) {
            const att = owner + ".calibrationRef";
            expect(model.getProperty(id, att)).toBe(effective);
            expect(model.propertyId(id, att)).toBe(binding === "alias" ? "shared" : undefined);
            expect(Reflect.get(model.resolve(id)!, "calibrationRef")).toBe(effective);
            expect(model.resource(effective)).toEqual(descriptor(effective));
        }
    }
});
