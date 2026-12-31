/**
 * Shared V4 design binding for Graph Studio and graph-job. Compilation is a load or
 * design-edit operation. Resetting or stepping the resulting session needs no schema checks.
 */
import type { ILinkRegistry, INodeRegistry, IOlink } from "@cyanmycelium/graph-core";
import { createSimulation } from "../classical/index.js";
import {
    compileModel, createPhysicsSchema, ModelError, type ICompiledModel, type IModelClasses, type IModelDocument,
    type IModelLink, type IModelNode, type ISupport, type PhysicsSchema,
} from "../model/index.js";
import { checkedSnapshot } from "../model/signature.js";
import { ModelDescriptor, ModelRelation, prepareDesign, registerCatalogue, type IPhysicsEditors } from "./catalogue.js";
import { ContactProbe, registerRuntime, SimulationNode, validateRuntimeReferences } from "./runtime.js";

export { ModelDescriptor, ModelRelation, studioType, type IPhysicsEditors } from "./catalogue.js";
export { BodyProbe, ContactProbe, FieldSample, LoadSource, SimulationNode, StepSource } from "./runtime.js";

/** Only the two graph-core registries are required. No editor or DOM in a headless job. */
export interface IPhysicsHost {
    readonly nodes: INodeRegistry;
    readonly links: ILinkRegistry;
}

/** Extensions supply a complete schema and, optionally, its generated native constructors. */
export interface IPhysicsPluginOptions {
    readonly schema?: PhysicsSchema;
    readonly classes?: IModelClasses;
    readonly editors?: IPhysicsEditors;
}

function row(id: string, instance: ModelDescriptor | ModelRelation): IModelNode {
    const values: Record<string, unknown> = {};
    for (const key of instance.inputKeys) {
        if (!Object.hasOwn(instance, key)) continue;
        const value = Reflect.get(instance, key);
        if (value !== undefined) values[key] = value;
    }
    return { id, definition: instance.definitionId, values, refs: instance.refs ?? {} };
}

/** Rebuild the design from actual endpoints. A V4 connection cannot end on another connection. */
export function compileStudioModel(
    schema: PhysicsSchema, nodes: ReadonlyMap<string, unknown>, links: ReadonlyMap<string, IOlink>,
): ICompiledModel {
    prepareDesign(nodes, links);
    const document: IModelDocument = { id: "studio", revision: 0, nodes: [], links: [] };
    const ids = new Map<unknown, string>();
    const indirect: IModelLink[] = [];
    for (const [id, node] of nodes) {
        if (!(node instanceof ModelDescriptor)) continue;
        ids.set(node, id);
        document.nodes.push(row(id, node));
        if (node.properties) (document.properties ??= []).push(...node.properties);
        if (node.resources) (document.resources ??= []).push(...node.resources);
        if (node.semanticRelations) indirect.push(...node.semanticRelations);
    }
    for (const [id, link] of links) {
        if (!(link instanceof ModelRelation)) continue;
        const ini = ids.get(link.oini), fin = ids.get(link.ofin);
        if (!ini || !fin) throw new ModelError("INVALID_ENDPOINT", id, "Expected two model descriptors");
        document.links.push({ ...row(id, link), ini, fin });
    }
    if (indirect.length) {
        const targets = new Set([...document.links, ...indirect, ...document.properties ?? []].map(r => r.id));
        for (const relation of indirect) {
            if (!targets.has(relation.ini) && !targets.has(relation.fin)) {
                throw new ModelError("INVALID_ENDPOINT", relation.id, "Use a V4 connection between ordinary nodes");
            }
            document.links.push(relation);
        }
    }
    return compileModel(schema, document);
}

/** Install all concrete descriptors, typed LINK definitions and the six execution nodes. */
export function registerPhysicsModel(host: IPhysicsHost, options: IPhysicsPluginOptions = {}): void {
    const schema = checkedSnapshot(options.schema ?? createPhysicsSchema());
    registerCatalogue(schema, host.nodes, host.links, options.editors);

    class DocumentSimulation extends SimulationNode {
        #nodes?: ReadonlyMap<string, unknown>;
        #links?: ReadonlyMap<string, IOlink>;

        bindGraphDocument(nodes: ReadonlyMap<string, unknown>, links: ReadonlyMap<string, IOlink>): void {
            this.#nodes = nodes;
            this.#links = links;
            this.rebindGraphDocument();
        }

        rebindGraphDocument(): void {
            if (!this.#nodes || !this.#links) return;
            const compiled = compileStudioModel(schema, this.#nodes, this.#links);
            const design = compiled.instantiate(options.classes);
            const simulation = createSimulation(compiled, this.systemId, { classes: options.classes });
            try {
                validateRuntimeReferences(this, simulation.read(), design);
                for (const link of this.onsc()) {
                    const probe = link.ofin;
                    if (!(probe instanceof ContactProbe) || !probe.supportId) continue;
                    const supports = design.getProperty<readonly ISupport[]>(probe.bodyId, "physics.RigidBody.supports");
                    if (!supports?.some(s => s.id === probe.supportId)) {
                        throw new ModelError("UNKNOWN_SUPPORT", probe.supportId, "No such support on " + probe.bodyId);
                    }
                }
            } catch (error) {
                simulation.dispose();
                throw error;
            }
            this.bindSimulation(simulation);
            for (const [id, node] of this.#nodes) {
                if (node instanceof ModelDescriptor) node.observe(id, () => this.snapshot);
            }
        }

        stopGraphDocument(): void { this.stopSimulation(); }

        disposeGraphDocument(): void {
            if (this.#nodes) for (const [id, node] of this.#nodes) {
                if (node instanceof ModelDescriptor) node.observe(id);
            }
            this.#nodes = this.#links = undefined;
            this.disposeSimulation();
        }

        override dispose(): void {
            this.disposeGraphDocument();
            super.dispose();
        }
    }
    registerRuntime(host.nodes, DocumentSimulation);
}

/** Standard activation without Studio-specific metadata. */
export default { activate: registerPhysicsModel };
