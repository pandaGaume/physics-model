/**
 * Follows pressure and snow settlement bindings as session contacts change.
 * Rollback must restore both the sampled values and the identity of their producers.
 */
import { expect, test } from "vitest";
import { compileModel, createPhysicsSchema, type IModelLink } from "@cyanmycelium/physics-model/model";
import {
    createSimulation, type IContribution, type IReadonlyPhysicalSnapshot,
} from "@cyanmycelium/physics-model/classical";
import { sampleContact, snowLandingDocument } from "./classical/drone/snow-landing.js";

function withPressureFields() {
    const doc = snowLandingDocument();
    for (const id of ["P", "Alias", "Replacement"]) {
        doc.nodes.push({
            id, definition: "physics.Field",
            values: {
                quantityKind: "Pressure", unit: "kPa", componentShape: [], sampling: { kind: "uniform" },
                ...(id === "Replacement" ? { initialValue: 2.5 } : {}),
            },
            refs: id === "Alias" ? { initialValue: "shared" } : undefined,
        });
        doc.links.push(
            { id: "in-" + id, definition: "physics.includes", ini: "Systeme01", fin: id },
            { id: "on-" + id, definition: "physics.fieldOn", ini: id, fin: "Surface01" },
        );
    }
    doc.properties = [{ id: "shared", owner: "P", att: "physics.Field.initialValue", value: 1.962 }];
    return compileModel(createPhysicsSchema(), doc);
}

function contactField(fin: string, role: string): IModelLink {
    return { id: "local-" + fin, definition: "physics.contactField", ini: "Contact01", fin, values: { role } };
}

function pressureContact(fin: string) {
    const links = sampleContact();
    delete links.find(link => link.id === "Contact01")!.values!.pressure;
    return [...links, contactField(fin, "Pressure")];
}

test("contact pressure follows the SI field and its canonical writer until replacement or removal", () => {
    const compiled = withPressureFields();
    let contribution: IContribution = { sessionLinks: pressureContact("P") };
    const seen: IReadonlyPhysicalSnapshot[] = [];
    const session = createSimulation(compiled, "Systeme01", {
        laws: [{ id: "contact", evaluate(view) { seen.push(view); return contribution; } }],
    });
    const attached = session.step(0.002).snapshot;
    expect(attached.contacts[0]?.pressure).toBe(1962);
    for (const id of ["P", "Alias"]) {
        expect(attached.fields.find(f => f.id === id)).toMatchObject({ unit: "Pa", producerId: "Contact01", value: 1962 });
    }
    contribution = { fieldRates: [{ fieldId: "Alias", rate: 500 }] };
    const advanced = session.step(0.002).snapshot;
    expect(advanced.contacts[0]?.pressure).toBe(1963);
    expect(advanced.fields.find(f => f.id === "P")?.value).toBe(1963);
    expect(attached.contacts[0]?.pressure).toBe(1962);
    contribution = { sessionLinks: pressureContact("Replacement") };
    const replaced = session.step(0.002).snapshot;
    expect(seen[2].getProperty("Contact01", "physics.contact.pressure")).toBe(1963);
    expect(seen[2].fieldId("Contact01", "PRESSURE")).toBe("P");
    expect(seen[2].sampleField("Alias")).toBe(1963);
    expect(replaced.contacts[0]?.pressure).toBe(2500);
    expect(replaced.fields.find(f => f.id === "P")?.bindings).toEqual([]);
    expect(replaced.fields.find(f => f.id === "Alias")?.producerId).toBeUndefined();
    contribution = { sessionLinks: [] };
    const removed = session.step(0.002).snapshot;
    expect(seen[3].fieldId("Contact01", "pressure")).toBe("Replacement");
    expect(removed.contacts).toEqual([]);
    expect(removed.fields.find(f => f.id === "Replacement")?.producerId).toBeUndefined();
    contribution = { fieldRates: [{ fieldId: "Replacement", rate: 1 }] };
    expect(session.step(0.002).report.diagnostics[0]?.code).toBe("READ_ONLY_FIELD");
    expect(seen[4].fieldId("Contact01", "pressure")).toBeUndefined();
    expect(seen[2].fieldId("Contact01", "Pressure")).toBe("P");
    expect(compiled.instantiate().getProperty("P", "physics.Field.initialValue")).toBe(1.962);
});

test("a rejected second substep restores pressure ownership, contact bindings and values", () => {
    const seen: IReadonlyPhysicalSnapshot[] = [];
    const session = createSimulation(withPressureFields(), "Systeme01", {
        laws: [{ id: "replace", evaluate(view) {
            seen.push(view);
            if (seen.length === 1) return { sessionLinks: pressureContact("P") };
            if (seen.length === 2) return {
                fieldRates: [{ fieldId: "P", rate: 500 }], sessionLinks: pressureContact("Replacement"),
            };
            if (seen.length === 3) return { sessionLinks: [...sampleContact(), contactField("P", "pressure")] };
            return { fieldRates: [{ fieldId: "P", rate: 500 }] };
        } }],
    });
    const published = session.step(0.002).snapshot;
    const rejected = session.step(0.004);
    expect(rejected.report).toMatchObject({ ok: false, acceptedDuration: 0, substeps: 2 });
    expect(rejected.report.diagnostics[0]?.code).toBe("DUPLICATE_PRESSURE");
    expect(seen[2].fieldId("Contact01", "pressure")).toBe("Replacement");
    expect(seen[2].sampleField("P")).toBe(1963);
    expect(session.read()).toBe(published);
    expect(session.step(0.002).snapshot.contacts[0].pressure).toBe(1963);
    expect(seen[3].fieldId("Contact01", "pressure")).toBe("P");
    expect(seen[3].sampleField("P")).toBe(1962);
});

test("a pressure grid cannot silently become a single pressure value for a patch", () => {
    const doc = snowLandingDocument();
    doc.nodes.push({
        id: "grid", definition: "physics.Field", values: {
            quantityKind: "Pressure", unit: "Pa", componentShape: [], initialValue: [1000, 2000],
            sampling: { kind: "regularGrid", counts: [1, 2], origin: [0, 0], spacing: [1, 1], interpolation: "nearest" },
        },
    });
    doc.links.push(
        { id: "in", definition: "physics.includes", ini: "Systeme01", fin: "grid" },
        { id: "on", definition: "physics.fieldOn", ini: "grid", fin: "Surface01" },
    );
    const session = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01", {
        laws: [{ id: "grid", evaluate: () => ({ sessionLinks: pressureContact("grid") }) }],
    });
    const initial = session.read();
    expect(session.step(0.002).report.diagnostics[0]?.code).toBe("INVALID_FIELD_SHAPE");
    expect(session.read()).toBe(initial);
});

test("multiple extension targets stay navigable without selecting one arbitrarily", () => {
    const seen: IReadonlyPhysicalSnapshot[] = [];
    const session = createSimulation(withPressureFields(), "Systeme01", {
        laws: [{ id: "observe", evaluate(view) {
            seen.push(view);
            return { sessionLinks: [
                ...sampleContact(), contactField("P", "query"), contactField("Replacement", "query"), contactField("Alias", "Query"),
            ] };
        } }],
    });
    expect(session.step(0.004).report.ok).toBe(true);
    expect(seen[1].fieldId("Contact01", "query")).toBeUndefined();
    expect(seen[1].fieldId("Contact01", "Query")).toBe("Alias");
    expect(seen[1].outgoing("Contact01", "physics.contactField")).toHaveLength(3);
});

test("a contact can target the snow's implicit settlement field without changing the design", () => {
    const compiled = compileModel(createPhysicsSchema(), snowLandingDocument());
    const seen: IReadonlyPhysicalSnapshot[] = [];
    const session = createSimulation(compiled, "Systeme01", {
        laws: [{ id: "observe", evaluate(view) {
            seen.push(view);
            const snow = view.fieldId("Neige01", "SETTLEMENT")!;
            if (!view.contacts.length) return { sessionLinks: [...sampleContact(), contactField(snow, "Settlement")] };
            return { sessionLinks: [] };
        } }],
    });
    const attached = session.step(0.002);
    expect(attached.report.ok).toBe(true);
    const snow = seen[0].fieldId("Neige01", "settlement")!;
    expect(attached.snapshot.fields.find(f => f.id === snow)?.bindings).toContainEqual({
        ownerId: "Contact01", role: "settlement",
    });
    const cleared = session.step(0.002).snapshot;
    expect(seen[1].fieldId("Contact01", "settlement")).toBe(snow);
    expect(seen[1].sampleField(snow)).toBe(0);
    expect(seen[1].resolve(snow)).toBeDefined();
    expect(seen[1].outgoing("Contact01", "physics.contactField")[0]?.ofin).toBe(seen[1].resolve(snow));
    expect(seen[1].incoming(snow, "physics.contactField")[0]?.oini).toBe(seen[1].resolve("Contact01"));
    expect(cleared.fields.find(f => f.id === snow)?.bindings).toEqual([{ ownerId: "Neige01", role: "settlement" }]);
    expect(compiled.instantiate().resolve(snow)).toBeUndefined();
});
