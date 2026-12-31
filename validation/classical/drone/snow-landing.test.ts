/**
 * Checks the landing design and its transient contact graph across loading and cloning.
 * Reaction and conduction must share one patch without counting its area twice.
 */
import { expect, test } from "vitest";
import { createPhysicsSchema, loadModel, type IPhysicsModel } from "@cyanmycelium/physics-model/model";
import { sampleContact, snowLandingDocument } from "./snow-landing.js";

function checkDesign(model: IPhysicsModel): void {
    expect(model.definition("physics.contact")).toBeDefined();
    expect(model.outgoing("Systeme01", "physics.includes").map(link => link.ofin?.id)).toContain("Corps01");
    expect(model.outgoing("Corps01", "physics.represents")[0]?.ofin).toBe(model.resolve("Drone01"));
    expect(model.getProperty("Corps01", "physics.RigidBody.mass")).toBe(2);
    const pad = model.outgoing("Corps01", "physics.bodyMedium")[0]?.ofin;
    expect(pad?.id).toBe("Patin01");
    expect(model.getProperty("Corps01", "physics.RigidBody.supports")).toEqual([
        { id: "Appui01", kind: "point", centerBody: [0, 0, -0.1], patchArea: 0.01, mediumId: pad?.id },
    ]);

    expect(model.getProperty("Surface01", "physics.PhysicalDomain.dimension")).toBe(2);
    expect(model.getProperty("Surface01", "physics.PhysicalDomain.embeddingDimension")).toBe(3);
    expect(model.getProperty("Surface01", "physics.PhysicalDomain.measure")).toBe(4);
    expect(model.getProperty("Surface01", "physics.Interface.normal")).toEqual([0, 0, 1]);
    const sides = model.outgoing("Surface01", "physics.interfaceParticipant");
    expect(sides).toHaveLength(2);
    expect(Object.fromEntries(sides.map(link => [
        link.ofin?.id, model.getProperty(link.id, "physics.interfaceParticipant.side"),
    ]))).toEqual({ Neige01: "minus", Air01: "plus" });

    const templates = model.incoming("Surface01", "physics.transferOnInterface");
    expect(templates.map(link => link.oini?.id).sort()).toEqual(["Conduction01", "Reaction01"]);
    for (const link of templates) {
        expect(model.getProperty(link.id, "physics.transferOnInterface.mode")).toBe("contactTemplate");
    }
    expect(model.resolve("Contact01")).toBeUndefined();
    expect(model.outgoing("Corps01", "physics.contact")).toHaveLength(0);
}

function checkContact(model: IPhysicsModel): void {
    const [contact] = model.outgoing("Corps01", "physics.contact");
    expect(contact?.id).toBe("Contact01");
    expect(contact).toBe(model.resolve("Contact01"));
    expect(contact?.oini).toBe(model.resolve("Corps01"));
    expect(contact?.ofin).toBe(model.resolve("Surface01"));
    expect(model.getProperty("Contact01", "physics.contact.pressure")).toBe(1962);
    expect(model.getProperty("Contact01", "physics.contact.supportId")).toBe("Appui01");
    expect(model.outgoing("Contact01", "physics.contactBodyMedium")[0]?.ofin).toBe(model.resolve("Patin01"));
    expect(model.outgoing("Contact01", "physics.contactTargetMedium")[0]?.ofin).toBe(model.resolve("Neige01"));
    expect(model.incoming("Contact01", "physics.transferOnContact")).toHaveLength(2);
    for (const law of ["Reaction01", "Conduction01"]) {
        const [binding] = model.outgoing(law, "physics.transferOnContact");
        expect(binding?.ofin).toBe(contact);
    }
}

test("the two interface templates and the pad survive a reordered JSON round trip", () => {
    const design = loadModel(createPhysicsSchema(), snowLandingDocument());
    checkDesign(design);
    const saved = design.toDocument();
    saved.nodes.reverse();
    saved.links.reverse();
    checkDesign(loadModel(createPhysicsSchema(), JSON.parse(JSON.stringify(saved))));
});

test("the reaction and conduction share one transient contact, including in an independent clone", () => {
    const design = loadModel(createPhysicsSchema(), snowLandingDocument());
    const before = design.toDocument();
    const active = design.withSessionLinks(sampleContact());
    expect(active.definition("physics.contact")).toBe(design.definition("physics.contact"));
    checkContact(active);
    const copy = active.clone();
    checkContact(copy);
    for (const id of ["Contact01", "Corps01", "Surface01", "ReactionLocale", "ConductionLocale"]) {
        expect(copy.resolve(id) === active.resolve(id)).toBe(false);
    }
    checkDesign(design);
    const during = active.toDocument();
    expect(during).toEqual(before);
    expect(copy.toDocument()).toEqual(before);
    expect(JSON.stringify(during)).not.toMatch(/Contact01|pressure/);
    checkDesign(loadModel(createPhysicsSchema(), during));
});

test("an incomplete contact is rejected without changing the design", () => {
    const design = loadModel(createPhysicsSchema(), snowLandingDocument());
    const incomplete = sampleContact().filter(link => link.definition !== "physics.contactTargetMedium");
    expect(() => design.withSessionLinks(incomplete)).toThrow(/Contact01/);
    checkDesign(design);
});

test("the support must refer to a medium of its own body", () => {
    const doc = snowLandingDocument();
    doc.links = doc.links.filter(link => link.id !== "Constituant");
    expect(() => loadModel(createPhysicsSchema(), doc)).toThrow(/Corps01/);
});

test("session contacts cannot leak into a design or point outside the surface", () => {
    const doc = snowLandingDocument();
    const contact = sampleContact();
    expect(() => loadModel(createPhysicsSchema(), { ...doc, links: [...doc.links, ...contact] })).toThrow(/lifetime/);
    const design = loadModel(createPhysicsSchema(), doc);
    contact.find(link => link.id === "MilieuCible")!.fin = "Patin01";
    expect(() => design.withSessionLinks(contact)).toThrow(/Contact01/);
});

test("a failed attempt to rewire the drone leaves both endpoints and the revision intact", () => {
    const model = loadModel(createPhysicsSchema(), snowLandingDocument());
    const before = model.toDocument();
    const link = model.outgoing("Corps01", "physics.represents")[0]!;
    expect(() => Object.assign(link, { ofin: model.resolve("Neige01") })).toThrow(TypeError);
    expect(() => Object.assign(link, { oini: model.resolve("Neige01") })).toThrow(TypeError);
    expect(model.incoming("Drone01", "physics.represents")[0]).toBe(link);
    expect(model.incoming("Neige01", "physics.represents")).toHaveLength(0);
    expect(model.outgoing("Corps01", "physics.represents")[0]).toBe(link);
    expect(model.toDocument()).toEqual(before);
    expect(model.clone().toDocument()).toEqual(before);
});

test("a local exchange needs a material on the body while a reaction alone does not", () => {
    const design = loadModel(createPhysicsSchema(), snowLandingDocument());
    const contact = sampleContact().filter(link => link.id !== "MilieuDuCorps");
    expect(() => design.withSessionLinks(contact)).toThrow(expect.objectContaining({ code: "MISSING_MEDIUM" }));
    const reaction = contact.filter(link => link.id !== "ConductionLocale");
    expect(design.withSessionLinks(reaction).resolve("Contact01")).toBeDefined();
});

test("an exposed exchange cannot also be bound to a contact", () => {
    const doc = snowLandingDocument();
    doc.nodes.find(node => node.id === "Air01")!.values = { phase: "gas", thermalMode: "fixed", initialTemperature: 270 };
    doc.links.find(link => link.id === "ModeleConduction")!.values!.mode = "exposed";
    doc.links.push(
        { id: "FromAir", definition: "physics.transferSource", ini: "Conduction01", fin: "Air01" },
        { id: "ToSnow", definition: "physics.transferDestination", ini: "Conduction01", fin: "Neige01" },
    );
    const design = loadModel(createPhysicsSchema(), doc);
    expect(() => design.withSessionLinks(sampleContact())).toThrow(expect.objectContaining({ code: "INVALID_TRANSFER" }));
});

test("a diffuse interface is legal but cannot drive the V1 plane penalty", () => {
    const doc = snowLandingDocument();
    Object.assign(doc.nodes.find(node => node.id === "Surface01")!.values!, { boundaryKind: "diffuse", thickness: 0.02 });
    expect(() => loadModel(createPhysicsSchema(), doc)).toThrow(expect.objectContaining({ code: "INVALID_CONTACT_SURFACE" }));
    doc.links = doc.links.filter(link => link.id !== "ModeleReaction");
    const direct = loadModel(createPhysicsSchema(), doc);
    expect(() => direct.withSessionLinks(sampleContact())).toThrow(expect.objectContaining({ code: "INVALID_CONTACT_SURFACE" }));
});

test("a direct reaction may be wired at runtime without an interface template", () => {
    const doc = snowLandingDocument();
    doc.links = doc.links.filter(link => link.id !== "ModeleReaction");
    const design = loadModel(createPhysicsSchema(), doc);
    checkContact(design.withSessionLinks(sampleContact()));
    const missing = sampleContact().filter(link => link.id !== "ReactionLocale");
    expect(() => design.withSessionLinks(missing)).toThrow(expect.objectContaining({ code: "INVALID_REACTION" }));
});

test("a contact requires a unique enabled mechanical reaction", () => {
    const doc = snowLandingDocument();
    const reaction = doc.nodes.find(node => node.id === "Reaction01")!;
    doc.nodes.push({ ...reaction, id: "Alternative" });
    const design = loadModel(createPhysicsSchema(), doc);
    const links = sampleContact();
    const second = { ...links.find(link => link.id === "ReactionLocale")!, id: "Second" };
    expect(() => design.withSessionLinks([...links, second])).toThrow(expect.objectContaining({ code: "DUPLICATE_TRANSFER" }));
    second.ini = "Alternative";
    expect(() => design.withSessionLinks([...links, second])).toThrow(expect.objectContaining({ code: "INVALID_REACTION" }));
    reaction.values!.enabled = false;
    expect(() => loadModel(createPhysicsSchema(), doc).withSessionLinks(links)).toThrow(expect.objectContaining({ code: "INVALID_REACTION" }));
});

test("renaming a contact or its patch cannot duplicate an exchange area", () => {
    const design = loadModel(createPhysicsSchema(), snowLandingDocument()).withSessionLinks(sampleContact());
    const second = sampleContact().map(link => ({
        ...link, id: link.id + "bis",
        ini: link.ini === "Contact01" ? "Contact01bis" : link.ini,
        fin: link.fin === "Contact01" ? "Contact01bis" : link.fin,
    }));
    expect(() => design.withSessionLinks(second)).toThrow(expect.objectContaining({ code: "DUPLICATE_CONTACT" }));
    const patch = second.find(link => link.id === "Contact01bis")!.values!;
    patch.patchId = "Other";
    expect(() => design.withSessionLinks(second)).toThrow(expect.objectContaining({ code: "OVERLAPPING_CONTACTS" }));
    expect(design.outgoing("Corps01", "physics.contact")).toHaveLength(1);
});
