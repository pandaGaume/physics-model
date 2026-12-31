/**
 * Bind heat capacities, imposed voltages and exposed transfers once per classical session.
 * A contact transition rebuilds only the routes for the new active area and its local LINKs.
 */

import { ModelError, type IPhysicsModel } from "../model/contracts.js";
import type { IGeometry, ITransferParameters } from "../model/values.js";
import type { IContactView, IInterfaceView, ITransferView, NumericValue } from "./contracts.js";
import type { Diffusion } from "./gas.js";
import type { World } from "./snapshot.js";

type Values = Pick<ReadonlyMap<string, NumericValue>, "get">;
type Ends = { id: string; sourceId: string; destinationId: string; contactId?: string };
/** Keep the declared receiver distinct from its canonical temperature, including a thermostat reading an alias. */
export interface Sink {
    readonly fieldId: string;
    readonly key: string;
    readonly capacity: number;
    readonly uniform: boolean;
}
type Conduction = { view: Ends; area: number; a: Sink; b: Sink; conductance: number };
type Diffusive = { view: Ends; area: number; law: Diffusion; speciesId: string };
type Split = { a?: Sink; b?: Sink; share: number };
type Electric = Split & { view: Ends; va: string; vb: string; conductance: number };

export interface Routes {
    readonly conduction: readonly Conduction[];
    readonly diffusion: readonly Diffusive[];
    readonly electric: readonly Electric[];
    readonly friction: ReadonlyMap<string, Split>;
    readonly limit: number;
}

/** One state of the transfer network. Rates and snapshots refer to the same beginning of a step. */
export interface Exchange {
    readonly routes: Routes;
    readonly limit: number;
    readonly transfers: readonly ITransferView[];
    readonly rates?: ReadonlyMap<string, readonly number[]>;
    readonly watts?: ReadonlyMap<Sink, number>;
    readonly electricalPower: number;
}

function areaOf(graph: IPhysicsModel, id: string): number {
    const measure = graph.getProperty<number>(id, "physics.PhysicalDomain.measure");
    const shape = graph.getProperty<IGeometry>(id, "physics.PhysicalDomain.geometry")!;
    const area = measure ?? (shape.kind === "plane" ? shape.area :
        shape.kind === "sphere" ? 4 * Math.PI * shape.radius ** 2 :
        shape.kind === "box" ? shape.max.reduce((a, x, i) => a * (x - shape.min[i] || 1), 1) : undefined);
    if (!area || !Number.isFinite(area) || area < 0) {
        throw new ModelError("INVALID_AREA", id, "An exposed surface transfer needs a finite positive area");
    }
    return area;
}

function scalar(world: World, medium: string, role: string): string {
    const id = world.roles.get(medium)?.get(role);
    const field = id ? world.fields.get(id) : undefined;
    if (!field || typeof field.value !== "number") {
        throw new ModelError("INVALID_FIELD_SHAPE", medium, "Expected a uniform scalar " + role);
    }
    return field.key;
}

/** A spatial temperature may be read by extensions. V1 cannot distribute a capacity or heat across its cells. */
export function requireUniform(sink: Sink): Sink {
    if (!sink.uniform) {
        throw new ModelError("INVALID_FIELD_SHAPE", sink.fieldId, "A thermal receiver requires a uniform scalar temperature");
    }
    return sink;
}

/** Pre-resolve active members only. Transfers carry SI parameters and never look up units during integration. */
export function bindTransfers(world: World) {
    const { design, members, gas } = world;
    const sinks = new Map<string, Sink>();
    const storage = new Map<string, Sink>();
    // Session contact roles can change, but the canonical field identities are fixed at bind time.
    const aliases = new Map<string, string[]>();
    for (const { id, key } of world.fields.values()) {
        const ids = aliases.get(key);
        if (ids) ids.push(id);
        else aliases.set(key, [id]);
    }
    const params = new Map<string, ITransferParameters>();
    const exposed: { view: Ends; surface: string; area: number }[] = [];
    for (const id of [...members].sort()) {
        // Multiple inheritance can make one instance both a medium and an active transfer.
        if (design.isA(id, "physics.Medium")) {
            const mode = design.getProperty(id, "physics.Medium.thermalMode");
            if (mode !== "none") {
                const field = world.fields.get(world.roles.get(id)!.get("temperature")!)!;
                const capacity = mode === "lumped" ? design.getProperty<number>(id, "physics.Medium.thermalCapacity")! : 0;
                const sink = { key: field.key, fieldId: field.id, capacity, uniform: typeof field.value === "number" };
                sinks.set(id, sink);
                if (capacity) storage.set(sink.key, sink);
            }
        }
        if (!design.isA(id, "physics.Transfer") || !design.getProperty(id, "physics.PhysicalLaw.enabled")) continue;
        const law = design.getProperty<ITransferParameters>(id, "physics.Transfer.parameters")!;
        params.set(id, law);
        const binding = design.outgoing(id, "physics.transferOnInterface")[0];
        if (!binding || design.getProperty(binding.id, "physics.transferOnInterface.mode") !== "exposed") continue;
        const surface = binding.ofin!.id;
        const sourceId = design.outgoing(id, "physics.transferSource")[0].ofin!.id;
        const destinationId = design.outgoing(id, "physics.transferDestination")[0].ofin!.id;
        if (!members.has(surface) || !members.has(sourceId) || !members.has(destinationId)) {
            throw new ModelError("INVALID_EXCHANGE", id, "An exposed transfer must belong to one selected system");
        }
        exposed.push({ view: { id, sourceId, destinationId }, surface, area: law.kind === "ohmic" ? 0 : areaOf(design, surface) });
    }
    // Sharing a temperature for reading does not change a thermostat into a capacity.
    // Only host rates use the canonical storage key. Heat goes to the declared receiving medium.
    function recipient(id: string): Sink {
        const sink = sinks.get(id);
        if (!sink) throw new ModelError("INVALID_EXCHANGE", id, "Heat exchange needs a uniform thermal medium");
        return requireUniform(sink);
    }

    function bind(graph: IPhysicsModel, contacts: readonly IContactView[], interfaces: readonly IInterfaceView[]): Routes {
        const conduction: Conduction[] = [], diffusion: Diffusive[] = [], electric: Electric[] = [];
        const friction = new Map<string, Split>();
        const totals = new Map<Sink, number>();
        function attach(view: Ends, area: number) {
            const { id, sourceId, destinationId, contactId } = view;
            const law = params.get(id);
            if (!law) return;
            if (law.kind === "contactPenalty") {
                friction.set(contactId!, { a: sinks.get(sourceId), b: sinks.get(destinationId), share: law.heatFractionBody });
            } else if (law.kind === "thermalConductance") {
                const a = recipient(sourceId), b = recipient(destinationId);
                const conductance = area * law.coefficient;
                if (a.key !== b.key) {
                    totals.set(a, (totals.get(a) ?? 0) + conductance);
                    totals.set(b, (totals.get(b) ?? 0) + conductance);
                }
                conduction.push({ view, a, b, area, conductance });
            } else if (law.kind === "ohmic") {
                const share = law.heatFractionSource;
                electric.push({
                    view, share, conductance: law.conductance,
                    a: share > 0 ? recipient(sourceId) : undefined, b: share < 1 ? recipient(destinationId) : undefined,
                    va: scalar(world, sourceId, "electricPotential"), vb: scalar(world, destinationId, "electricPotential"),
                });
            } else {
                if (!gas) throw new ModelError("INVALID_EXCHANGE", id, "Diffusion requires local gas inventories");
                diffusion.push({ view, area, law: gas.bind(id, sourceId, destinationId, law), speciesId: law.speciesId });
            }
        }
        for (const { view, surface, area } of exposed) {
            const budget = interfaces.find(item => item.id === surface);
            const covered = budget?.coveredArea ?? contacts.reduce((sum, c) =>
                sum + (c.interfaceId === surface ? c.area : 0), 0);
            if (area && covered > area * (1 + 1e-12)) {
                throw new ModelError("CONTACT_AREA_EXCEEDED", surface, "Contact area exceeds the exposed surface");
            }
            attach(view, Math.max(0, area - covered));
        }
        for (const contact of contacts) {
            const contactId = contact.id;
            const sourceId = graph.outgoing(contactId, "physics.contactBodyMedium")[0]?.ofin?.id ?? "";
            const destinationId = graph.outgoing(contactId, "physics.contactTargetMedium")[0].ofin!.id;
            for (const link of graph.incoming(contactId, "physics.transferOnContact")) {
                attach({ id: link.oini!.id, sourceId, destinationId, contactId }, contact.area);
            }
        }
        let limit = Infinity;
        for (const [sink, total] of totals) {
            if (sink.capacity && total) limit = Math.min(limit, 0.25 * sink.capacity / total);
        }
        return { conduction, diffusion, electric, friction, limit };
    }

    function evaluate(routes: Routes, values: Values): Exchange {
        const transfers: ITransferView[] = [];
        const watts = routes.conduction.length || routes.electric.length ? new Map<Sink, number>() : undefined;
        for (const { view, area, conductance, a, b } of routes.conduction) {
            const heatFlow = conductance * ((values.get(a.key) as number) - (values.get(b.key) as number));
            if (!Number.isFinite(heatFlow)) throw new ModelError("INVALID_RATE", view.id, "Non-finite heat flow");
            watts!.set(a, (watts!.get(a) ?? 0) - heatFlow);
            watts!.set(b, (watts!.get(b) ?? 0) + heatFlow);
            transfers.push(Object.freeze({ ...view, kind: "thermalConductance", area, heatFlow } as const));
        }
        let electricalPower = 0;
        for (const { view, a, b, share, va, vb, conductance } of routes.electric) {
            const voltage = (values.get(va) as number) - (values.get(vb) as number);
            const current = conductance * voltage, power = current * voltage;
            if (!Number.isFinite(power)) throw new ModelError("INVALID_RATE", view.id, "Non-finite Joule power");
            if (a) watts!.set(a, (watts!.get(a) ?? 0) + share * power);
            if (b) watts!.set(b, (watts!.get(b) ?? 0) + (1 - share) * power);
            electricalPower += power;
            transfers.push(Object.freeze({ ...view, kind: "ohmic", current, power } as const));
        }
        const flux = gas?.evaluate(values, routes.diffusion);
        routes.diffusion.forEach(({ view, area, speciesId }, i) => {
            transfers.push(Object.freeze({ ...view, kind: "molarDiffusion", area, speciesId, molarFlow: flux!.flows[i] } as const));
        });
        return {
            routes, transfers: Object.freeze(transfers), watts, electricalPower, rates: flux?.rates,
            limit: Math.min(routes.limit, flux?.limit ?? Infinity),
        };
    }

    return { bind, evaluate, storage, aliases, gas };
}
export type Network = ReturnType<typeof bindTransfers>;
