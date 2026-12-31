/**
 * Combine all contributions at the start of a substep, then advance each canonical field once.
 * Carry unrepresented heat in joules and inventory increments in moles for each species.
 */

import { ModelError } from "../model/contracts.js";
import { checkSamples } from "./fields.js";
import type { Balance } from "./mechanics.js";
import type { Stage } from "./snapshot.js";
import { SparseValues } from "./storage.js";
import { requireUniform, type Network, type Sink } from "./transfers.js";

type Rates = ReadonlyMap<string, readonly number[]>;
const noRates: Rates = new Map();

/** Share accepted sliding work only with thermal recipients. The rest remains mechanical loss. */
function slidingHeat(current: Stage, heat: Map<Sink, number>, losses: ReadonlyMap<string, number>) {
    let total = 0;
    function deposit(sink: Sink | undefined, energy: number) {
        if (!sink || energy === 0) return;
        requireUniform(sink);
        heat.set(sink, (heat.get(sink) ?? 0) + energy);
        total += energy;
    }
    for (const [id, joules] of losses) {
        const split = current.exchange.routes.friction.get(id);
        if (!split) continue;
        const { a, b, share } = split;
        deposit(a, share * joules);
        deposit(b, (1 - share) * joules);
    }
    return total;
}

/** Advance thermal capacities and species using exactly the fluxes of the current immutable view. */
export function integrate(
    network: Network, current: Stage, mechanical: Stage["values"], dt: number, clock: number, balance: Balance,
    losses?: ReadonlyMap<string, number>, external: Rates = noRates,
): Pick<Stage, "values" | "rounding"> {
    const { exchange, values } = current;
    const { watts, rates } = exchange;
    if (!watts && !losses && !external.size && !rates?.size) return { values: mechanical, rounding: current.rounding };
    const { storage, gas } = network;
    // Accumulate exactly one entry per receiving medium. Passive capacities stay out of the hot loop.
    const heat = new Map<Sink, number>();
    if (watts) for (const [sink, power] of watts) heat.set(sink, dt * power);
    const friction = losses ? slidingHeat(current, heat, losses) : 0;
    let stored = 0, thermostats = 0, supplied = 0;
    for (const [key, rate] of external) {
        const sink = storage.get(key);
        if (!sink) continue;
        requireUniform(sink);
        const source = dt * rate[0] * sink.capacity;
        heat.set(sink, (heat.get(sink) ?? 0) + source);
        supplied += source;
    }
    // A compaction update already owns an unpublished fork of the fields.
    let next = mechanical === values ? undefined : mechanical;
    let rounding: SparseValues<number> | undefined;
    for (const [{ key, capacity }, energy] of heat) {
        if (energy === 0) continue;
        if (!capacity) {
            thermostats += energy;
            continue;
        }
        stored += energy;
        // Carry heat below one ULP of the absolute temperature into the next accepted step.
        const before = values.get(key) as number;
        const available = energy + (current.rounding?.get(key) ?? 0);
        const temperature = before + available / capacity;
        if (!Number.isFinite(temperature) || temperature <= 0) {
            throw new ModelError("INVALID_FIELD_VALUE", key, "Expected a finite positive absolute temperature");
        }
        const remainder = available - (temperature - before) * capacity;
        if (!Number.isFinite(remainder)) throw new ModelError("INVALID_BALANCE", key, "Non-finite heat increment");
        if (remainder || current.rounding?.has(key)) {
            rounding ??= current.rounding?.fork() ?? new SparseValues<number>();
            if (remainder) rounding.set(key, remainder);
            else rounding.delete(key);
        }
        if (temperature === before) continue;
        (next ??= mechanical.fork()).set(key, temperature);
    }

    // Canonical inventories can receive both host sources and several simultaneous routes.
    function advance(key: string, rate: readonly number[], addition?: readonly number[]) {
        const before = values.get(key)!;
        const inventory = gas?.inventories.has(key);
        const carry = inventory ? mechanical.getCorrection(key) : undefined;
        const hostOnly = inventory && !rates?.has(key);
        const previous = hostOnly ? mechanical.getWithdrawal(key, current.snapshot.clockSeconds) : undefined;
        let remainder: number[] | undefined, withdrawn: number[] | undefined;
        const value = typeof before === "number" ? before + dt * rate[0] : rate.map((n, i) => {
            const change = dt * (n + (addition?.[i] ?? 0));
            if (!inventory) return before[i] + change;
            const increment = change + (carry?.[i] ?? 0);
            const amount = before[i] + increment;
            if (hostOnly && change < 0 && before[i] > 0) {
                // Rounding the partition duration and its product with the rate can leave a
                // signed residue at exhaustion. A continuous draw can span many requests.
                // A pause, refill or changed rate starts a new scale for that component.
                const out = (previous?.rate[i] === n ? previous.moles[i] : 0) - change;
                if (Number.isFinite(out) && Math.abs(amount) <= Number.EPSILON * out) return 0;
                (withdrawn ??= new Array<number>(rate.length).fill(0))[i] = out;
            }
            // Subtract the larger term first to recover the low part even when filling a nearly empty volume.
            const low = before[i] >= Math.abs(increment)
                ? (before[i] - amount) + increment : (increment - amount) + before[i];
            if (low) (remainder ??= new Array<number>(rate.length).fill(0))[i] = low;
            return amount;
        });
        for (const id of network.aliases.get(key)!) {
            const field = current.fields.get(id)!;
            checkSamples(field, value);
            if (field.bindings.some(b => b.role === "settlement") && rate.some(n => n < 0)) {
                throw new ModelError("INVALID_FIELD_VALUE", id, "Settlement cannot decrease");
            }
        }
        (next ??= mechanical.fork()).set(key, value);
        if (inventory) next.setCorrection(key, remainder,
            withdrawn && { until: clock, rate, moles: Object.freeze(withdrawn) });
    }
    if (rates) for (const [key, rate] of rates) advance(key, rate, external.get(key));
    for (const [key, rate] of external) {
        if (!rates?.has(key) && !network.storage.has(key)) advance(key, rate);
    }
    if (next && gas && (rates?.size || external.size)) {
        const residual = gas.residual(values, next, external, dt, rates);
        balance.maxSpeciesResidual = Math.max(balance.maxSpeciesResidual, residual);
    }
    // A prescribed gas temperature may be a read alias of another medium's capacity.
    if (next && gas) gas.update(next);
    const joule = dt * exchange.electricalPower;
    balance.electricalWork += joule;
    balance.externalWork += joule;
    balance.externalHeat += supplied;
    balance.thermalEnergyChange += stored;
    balance.heatToThermostats += thermostats;
    balance.frictionHeat += friction;
    // The mechanical residual already accounts for the complete loss, including the converted share.
    balance.energyResidual += stored + thermostats - supplied - joule - friction;
    if (!Number.isFinite(balance.energyResidual) || !Number.isFinite(balance.thermalEnergyChange) ||
        !Number.isFinite(balance.externalWork) || !Number.isFinite(balance.electricalWork) ||
        !Number.isFinite(balance.externalHeat) || !Number.isFinite(balance.heatToThermostats) ||
        !Number.isFinite(balance.maxSpeciesResidual) || !Number.isFinite(balance.frictionHeat)) {
        throw new ModelError("INVALID_BALANCE", "step", "Non-finite energy or material balance");
    }
    return { values: next ?? mechanical, rounding: rounding ?? current.rounding };
}
