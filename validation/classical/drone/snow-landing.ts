/**
 * Builds the reference drone and snow surface in SI units, with an optional compaction law.
 * Each fixture creates a fresh design and keeps the sample contact separate for session tests.
 */
import type { IModelDocument, IModelLink, IModelNode } from "@cyanmycelium/physics-model/model";

/** Initial design from section 22, in SI units, with the ground at world z = 0. */
export function snowLandingDocument(): IModelDocument {
    const nodes: IModelNode[] = [
        { id: "Systeme01", definition: "physics.PhysicalSystem", values: { label: "Drone sur neige" } },
        { id: "Drone01", definition: "physics.PhysicalEntity" },
        box("Monde", [-1, -1, -1], [1, 1, 2]),
        {
            id: "ENU", definition: "physics.ReferenceFrame",
            values: { dimension: 3, transform: { translation: [0, 0, 0], basis: [1, 0, 0, 0, 1, 0, 0, 0, 1] } },
        },
        {
            id: "Gravite", definition: "physics.Field",
            values: {
                quantityKind: "Acceleration", unit: "m/s²", componentShape: [3],
                sampling: { kind: "uniform" }, initialValue: [0, 0, -9.81],
            },
        },
        {
            id: "Corps01", definition: "physics.RigidBody",
            values: {
                mass: 2,
                inertiaBody: [0.1, 0, 0, 0, 0.1, 0, 0, 0, 0.15],
                initialPose: { position: [0, 0, 0.2], orientation: [0, 0, 0, 1] },
                initialVelocity: [0, 0, -0.5],
                initialAngularVelocity: [0, 0, 0],
                supports: [{ id: "Appui01", kind: "point", centerBody: [0, 0, -0.1], patchArea: 0.01, mediumId: "Patin01" }],
            },
        },
        { id: "Air01", definition: "physics.FluidMedium", values: { phase: "gas", thermalMode: "none" } },
        {
            id: "Neige01", definition: "physics.GranularMedium",
            values: { initialSettlement: 0, thermalMode: "lumped", initialTemperature: 263.15, thermalCapacity: 1000 },
        },
        {
            id: "Patin01", definition: "physics.SolidMedium",
            values: { thermalMode: "lumped", initialTemperature: 293.15, thermalCapacity: 100 },
        },
        // The boxes give each medium a finite domain at the initial pose.
        box("VolumeAir", [-1, -1, 0], [1, 1, 2]),
        box("VolumeNeige", [-1, -1, -1], [1, 1, 0]),
        box("VolumePatin", [-0.05, -0.05, 0.1], [0.05, 0.05, 0.11]),
        {
            id: "Surface01", definition: "physics.Interface",
            values: {
                dimension: 2, embeddingDimension: 3, measure: 4,
                geometry: { kind: "plane", point: [0, 0, 0], normal: [0, 0, 1] },
                normal: [0, 0, 1], normalFrame: "world",
            },
        },
        {
            id: "Reaction01", definition: "physics.Transfer",
            values: {
                kernelKind: "contactPenalty",
                parameters: { kind: "contactPenalty", stiffness: 2000, damping: 30, friction: 0.4, velocityEpsilon: 0.02, heatFractionBody: 0.5 },
            },
        },
        {
            id: "Conduction01", definition: "physics.Transfer",
            values: { kernelKind: "thermalConductance", parameters: { kind: "thermalConductance", coefficient: 50 } },
        },
    ];
    const links: IModelLink[] = [
        ...nodes.filter(node => node.id !== "Systeme01").map(node => ({
            id: `Inclut-${node.id}`, definition: "physics.includes", ini: "Systeme01", fin: node.id,
        })),
        { id: "RepereMonde", definition: "physics.domainFrame", ini: "Monde", fin: "ENU" },
        { id: "DomaineAir", definition: "physics.domainPartOf", ini: "VolumeAir", fin: "Monde" },
        { id: "DomaineNeige", definition: "physics.domainPartOf", ini: "VolumeNeige", fin: "Monde" },
        { id: "SupportGravite", definition: "physics.fieldOn", ini: "Gravite", fin: "Monde" },
        { id: "RepereGravite", definition: "physics.fieldFrame", ini: "Gravite", fin: "ENU" },
        { id: "Pesanteur", definition: "physics.gravityField", ini: "Systeme01", fin: "Gravite" },
        { id: "Represente", definition: "physics.represents", ini: "Corps01", fin: "Drone01" },
        { id: "Constituant", definition: "physics.bodyMedium", ini: "Corps01", fin: "Patin01", values: { role: "pad" } },
        { id: "AirOccupe", definition: "physics.occupies", ini: "Air01", fin: "VolumeAir" },
        { id: "NeigeOccupe", definition: "physics.occupies", ini: "Neige01", fin: "VolumeNeige" },
        { id: "PatinOccupe", definition: "physics.occupies", ini: "Patin01", fin: "VolumePatin" },
        { id: "Dessous", definition: "physics.interfaceParticipant", ini: "Surface01", fin: "Neige01", values: { role: "snow", side: "minus" } },
        { id: "Dessus", definition: "physics.interfaceParticipant", ini: "Surface01", fin: "Air01", values: { role: "air", side: "plus" } },
        { id: "ModeleReaction", definition: "physics.transferOnInterface", ini: "Reaction01", fin: "Surface01", values: { mode: "contactTemplate" } },
        { id: "ModeleConduction", definition: "physics.transferOnInterface", ini: "Conduction01", fin: "Surface01", values: { mode: "contactTemplate" } },
    ];
    return { id: "DroneSurNeige", revision: 0, nodes, links };
}

/** Landing variant with irreversible snow compaction. Settlement belongs to the snow medium. */
export function snowCompactionDocument(): IModelDocument {
    const doc = snowLandingDocument();
    doc.nodes.push({
        id: "Compaction01", definition: "physics.ConstitutiveLaw",
        values: {
            kernelKind: "snowCompaction",
            parameters: {
                kind: "snowCompaction", yieldPressure: 800, plasticViscosity: 2e5,
                maxSettlement: 0.02, maxSettlementRate: 0.01,
            },
        },
    });
    doc.links.push(
        { id: "Inclut-Compaction01", definition: "physics.includes", ini: "Systeme01", fin: "Compaction01" },
        { id: "Tassement01", definition: "physics.lawForMedium", ini: "Compaction01", fin: "Neige01", values: { role: "compaction" } },
    );
    return doc;
}

function box(id: string, min: number[], max: number[]): IModelNode {
    return { id, definition: "physics.PhysicalDomain", values: { dimension: 3, embeddingDimension: 3, geometry: { kind: "box", min, max } } };
}

/** Synthetic equilibrium sample. The bindings deliberately precede their shared contact. */
export function sampleContact(): IModelLink[] {
    return [
        { id: "ReactionLocale", definition: "physics.transferOnContact", ini: "Reaction01", fin: "Contact01" },
        { id: "ConductionLocale", definition: "physics.transferOnContact", ini: "Conduction01", fin: "Contact01" },
        { id: "MilieuDuCorps", definition: "physics.contactBodyMedium", ini: "Contact01", fin: "Patin01" },
        { id: "MilieuCible", definition: "physics.contactTargetMedium", ini: "Contact01", fin: "Neige01" },
        {
            id: "Contact01", definition: "physics.contact", ini: "Corps01", fin: "Surface01",
            values: {
                supportId: "Appui01", patchId: "Zone01", active: true,
                gap: -0.00981, contactPoint: [0, 0, 0], normal: [0, 0, 1], area: 0.01,
                normalForce: 19.62, tangentialForce: [0, 0, 0], pressure: 1962,
            },
        },
    ];
}
