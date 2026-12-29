/**
 * Checks how constitutive laws and transfers bind to media and interfaces.
 * Active kernels require compatible participants, parameter units and transfer modes.
 */
import { describe, expect, it } from "vitest";
import { createPhysicsSchema, loadModel, type IModelDocument, type IModelNode } from "../src/model/index.js";

function law(id: string, type: "ConstitutiveLaw" | "Transfer", parameters: { kind: string; [name: string]: unknown }): IModelNode {
    return { id, definition: `physics.${type}`, values: { kernelKind: parameters.kind, parameters } };
}

function gas(id: string, moles: number): IModelNode {
    return {
        id, definition: "physics.FluidMedium", values: {
            phase: "gas", thermalMode: "fixed", initialTemperature: 300,
            initialMoles: [{ speciesId: "N2", moles, molarMass: 0.028 }],
        },
    };
}

function volume(id: string, x: number): IModelNode {
    return {
        id, definition: "physics.PhysicalDomain", values: {
            dimension: 3, embeddingDimension: 3,
            geometry: { kind: "box", min: [x, 0, 0], max: [x + 1, 1, 1] },
        },
    };
}

function twoGases(): IModelDocument {
    return {
        id: "diffusion", revision: 0,
        nodes: [
            gas("a", 1), gas("b", 0), volume("left", -1), volume("right", 0),
            {
                id: "wall", definition: "physics.Interface", values: {
                    dimension: 2, embeddingDimension: 3, measure: 1,
                    geometry: { kind: "plane", point: [0, 0, 0], normal: [1, 0, 0] },
                },
            },
            law("gas", "ConstitutiveLaw", { kind: "idealGas" }),
            law("flux", "Transfer", { kind: "molarDiffusion", speciesId: "N2", diffusivity: 0.01, pathLength: 1 }),
        ],
        links: [
            { id: "atA", definition: "physics.occupies", ini: "a", fin: "left" },
            { id: "atB", definition: "physics.occupies", ini: "b", fin: "right" },
            { id: "minus", definition: "physics.interfaceParticipant", ini: "wall", fin: "a", values: { role: "left", side: "minus" } },
            { id: "plus", definition: "physics.interfaceParticipant", ini: "wall", fin: "b", values: { role: "right", side: "plus" } },
            { id: "gasA", definition: "physics.lawForMedium", ini: "gas", fin: "a", values: { role: "equationOfState" } },
            { id: "gasB", definition: "physics.lawForMedium", ini: "gas", fin: "b", values: { role: "equationOfState" } },
            { id: "wallFlux", definition: "physics.transferOnInterface", ini: "flux", fin: "wall", values: { mode: "exposed" } },
            { id: "source", definition: "physics.transferSource", ini: "flux", fin: "a" },
            { id: "destination", definition: "physics.transferDestination", ini: "flux", fin: "b" },
        ],
    };
}

const load = (doc: IModelDocument) => loadModel(createPhysicsSchema(), doc);
const diagnostic = (code: string) => expect.objectContaining({ name: "ModelError", code });

describe("constitutive laws and exposed interactions", () => {
    it("allows one constitutive law to serve two distinct volumes including zero inventory", () => {
        const model = load(twoGases()).clone();
        expect(model.outgoing("gas", "physics.lawForMedium")).toHaveLength(2);
        expect(model.ends("destination")).toEqual({ ini: "flux", fin: "b" });
    });

    it("checks uniqueness of each active role per medium", () => {
        const doc = twoGases();
        const alternative = law("alternative", "ConstitutiveLaw", { kind: "idealGas" });
        doc.nodes.push(alternative);
        doc.links.push({ ...doc.links.find(link => link.id === "gasA")!, id: "second", ini: "alternative" });
        expect(() => load(doc)).toThrow(diagnostic("DUPLICATE_LAW"));
        alternative.values!.enabled = false;
        expect(load(doc).resolve("second")).toBeDefined();
    });

    it("validates the medium of a constitutive law", () => {
        const doc = twoGases();
        doc.nodes.push(law("plastic", "ConstitutiveLaw", {
            kind: "snowCompaction", yieldPressure: 800, plasticViscosity: 2e5, maxSettlement: 0.02, maxSettlementRate: 0.01,
        }));
        doc.links.push({ id: "plasticA", definition: "physics.lawForMedium", ini: "plastic", fin: "a", values: { role: "compaction" } });
        expect(() => load(doc)).toThrow(diagnostic("INVALID_MEDIUM"));
    });

    it("accepts a lumped capacity law on a lumped medium", () => {
        const doc: IModelDocument = {
            id: "capacity", revision: 0,
            nodes: [
                volume("v", 0),
                { id: "m", definition: "physics.Medium", values: { thermalMode: "lumped", thermalCapacity: 100, initialTemperature: 280 } },
                law("thermal", "ConstitutiveLaw", { kind: "lumpedThermal" }),
            ],
            links: [
                { id: "where", definition: "physics.occupies", ini: "m", fin: "v" },
                { id: "capacityLaw", definition: "physics.lawForMedium", ini: "thermal", fin: "m", values: { role: "capacity" } },
            ],
        };
        expect(load(doc).ends("capacityLaw").fin).toBe("m");
        const second = law("second", "ConstitutiveLaw", { kind: "lumpedThermal" });
        doc.nodes.push(second);
        doc.links.push({ id: "other", definition: "physics.lawForMedium", ini: second.id, fin: "m", values: { role: "other" } });
        expect(() => load(doc)).toThrow(diagnostic("DUPLICATE_LAW"));
        second.values!.enabled = false;
        expect(load(doc).resolve("other")).toBeDefined();
        doc.nodes[1]!.values!.thermalMode = "fixed";
        expect(() => load(doc)).toThrow(diagnostic("INVALID_MEDIUM"));
    });

    it.each(["source", "destination"])("requires an explicit %s for exposed transfer", missing => {
        const doc = twoGases();
        doc.links = doc.links.filter(link => link.id !== missing);
        expect(() => load(doc)).toThrow(diagnostic("INVALID_TRANSFER"));
    });

    it("rejects explicit media on local templates and direct transfers", () => {
        const doc = twoGases();
        const link = doc.links.find(item => item.id === "wallFlux")!;
        link.values!.mode = "contactTemplate";
        expect(() => load(doc)).toThrow(diagnostic("INVALID_TRANSFER"));
        doc.links = doc.links.filter(item => item !== link);
        expect(() => load(doc)).toThrow(diagnostic("INVALID_TRANSFER"));
    });

    it("requires distinct participants of the actual interface", () => {
        const doc = twoGases();
        const dest = doc.links.find(link => link.id === "destination")!;
        dest.fin = "a";
        expect(() => load(doc)).toThrow(diagnostic("INVALID_EXCHANGE"));
        doc.nodes.push(gas("c", 1));
        doc.links.push({ id: "atC", definition: "physics.occupies", ini: "c", fin: "right" });
        dest.fin = "c";
        expect(() => load(doc)).toThrow(diagnostic("INVALID_TRANSFER"));
    });

    it("requires a common species and consistent molar masses in both volumes", () => {
        const doc = twoGases();
        const values = doc.nodes.find(node => node.id === "b")!.values!;
        values.initialMoles = [{ speciesId: "Ar", moles: 0, molarMass: 0.04 }];
        expect(() => load(doc)).toThrow(diagnostic("INVALID_SPECIES"));
        values.initialMoles = [{ speciesId: "N2", moles: 0, molarMass: 0.04 }];
        expect(() => load(doc)).toThrow(diagnostic("INVALID_SPECIES"));
        delete values.initialMoles;
        expect(() => load(doc)).toThrow(diagnostic("INVALID_MEDIUM"));
    });

    it("rejects a zero gas volume and a volumetric interface used as an exposed area", () => {
        const doc = twoGases();
        const left = doc.nodes.find(node => node.id === "left")!.values!;
        left.measure = 0;
        expect(() => load(doc)).toThrow(diagnostic("INVALID_VOLUME"));
        left.measure = 1;
        doc.nodes.find(node => node.id === "wall")!.values = {
            dimension: 3, embeddingDimension: 3, measure: 0.02, boundaryKind: "diffuse", thickness: 0.02,
            geometry: { kind: "box", min: [-0.01, 0, 0], max: [0.01, 1, 1] },
        };
        expect(() => load(doc)).toThrow(diagnostic("INVALID_EXCHANGE"));
    });

    it.each(["thermalConductance", "molarDiffusion"])("requires an exposed area for active %s", kind => {
        const doc = twoGases(), flux = doc.nodes.find(node => node.id === "flux")!;
        if (kind === "thermalConductance") {
            flux.values = { kernelKind: kind, parameters: { kind, coefficient: 3 } };
        }
        expect(load(doc).resolve("flux")).toBeDefined();
        const surface = doc.nodes.find(node => node.id === "wall")!;
        for (const dimension of [0, 1]) {
            const geometry = dimension === 0 ? { kind: "point", position: [0, 0, 0] } :
                { kind: "box", min: [0, 0, 0], max: [1, 0, 0] };
            surface.values = { dimension, embeddingDimension: 3, geometry, measure: 1 };
            flux.values!.enabled = true;
            expect(() => load(doc)).toThrow(diagnostic("INVALID_EXCHANGE"));
            flux.values!.enabled = false;
            expect(load(doc).resolve("flux")).toBeDefined();
        }
    });

    it("checks thermal recipients for an active ohmic transfer", () => {
        const doc = twoGases();
        doc.nodes = doc.nodes.filter(node => node.id !== "gas" && node.id !== "flux");
        doc.links = doc.links.filter(link => link.ini !== "gas");
        const flow = law("flux", "Transfer", { kind: "ohmic", conductance: 0.5, heatFractionSource: 0.4 });
        doc.nodes.push(flow);
        expect(load(doc).resolve("flux")).toBeDefined();
        doc.nodes.find(node => node.id === "b")!.values!.thermalMode = "none";
        expect(() => load(doc)).toThrow(diagnostic("INVALID_EXCHANGE"));
        flow.values!.enabled = false;
        expect(load(doc).resolve("flux")).toBeDefined();
    });
});

describe("V1 kernel parameter contracts", () => {
    it("keeps the parameter units of each kernel on its attribute declaration", () => {
        const model = load(twoGases()).clone();
        const params = model.definition("physics.Transfer.parameters");
        const units = params!.metadata!.extensions!["physics.parameterUnits"];
        expect(units).toMatchObject({
            molarDiffusion: { pathLength: "m", diffusivity: "m²/s" },
            thermalConductance: { coefficient: "W/(m²·K)" },
        });
        expect(Object.isFrozen(units)).toBe(true);
    });

    const invalid = [
        law("unknown", "Transfer", { kind: "custom" }),
        law("family", "Transfer", { kind: "idealGas" }),
        law("extra", "ConstitutiveLaw", { kind: "idealGas", script: "unused" }),
        law("snow", "ConstitutiveLaw", {
            kind: "snowCompaction", yieldPressure: 800, plasticViscosity: 0, maxSettlement: 0, maxSettlementRate: 0,
        }),
        law("epsilon", "Transfer", {
            kind: "contactPenalty", stiffness: 1, damping: 0, friction: 0, velocityEpsilon: 0, heatFractionBody: 0.5,
        }),
        law("wrongType", "Transfer", { kind: "thermalConductance", coefficient: "5" }),
        law("short", "Transfer", { kind: "molarDiffusion", speciesId: "a", diffusivity: 1, pathLength: 0 }),
        law("missing", "Transfer", { kind: "ohmic", conductance: 0.1 }),
        law("range", "Transfer", { kind: "ohmic", conductance: 0.1, heatFractionSource: 1.1 }),
    ];
    it.each(invalid)("rejects an invalid parameter set ($id)", node => {
        expect(() => load({ id: "parameters", revision: 0, nodes: [node], links: [] })).toThrow(
            expect.objectContaining({ name: "ModelError", subjectId: node.id, code: expect.stringMatching(/^INVALID_(KERNEL|PARAMETER)$/) }),
        );
    });

    it("requires parameters.kind to match the declared kernelKind", () => {
        const node = law("mismatch", "Transfer", { kind: "thermalConductance", coefficient: 0 });
        node.values!.kernelKind = "ohmic";
        expect(() => load({ id: "parameters", revision: 0, nodes: [node], links: [] })).toThrow(diagnostic("INVALID_KERNEL"));
    });
});
