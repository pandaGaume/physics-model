/**
 * Binds uniform isothermal volumes and species axes once per classical session.
 * Diffusion reads one revision, then the equation of state derives pressure and density
 * from the accepted inventory. No gas quantity is written to the design graph.
 */

import { ModelError } from "../model/contracts.js";
import type { IGeometry, ISpeciesAmount, ITransferParameters } from "../model/values.js";
import type { NumericValue } from "./contracts.js";
import { sortedSpecies } from "./fields.js";
import type { World } from "./snapshot.js";
import type { FieldValues } from "./storage.js";

/** Derived quantities for an active ideal gas in SI units, in stable species-ID order. */
export interface IGasView {
    readonly mediumId: string;
    readonly pressure: number;
    readonly density: number;
    readonly mass: number;
    readonly totalMoles: number;
    readonly speciesIds: readonly string[];
    /** Undefined composition at zero inventory is represented by null. */
    readonly moleFractions: readonly number[] | null;
}

// At binding time the initial map has no rounding history. Accepted stages supply carried moles.
type Values = Pick<FieldValues, "get"> & Partial<Pick<FieldValues, "getCorrection">>;
type Rates = ReadonlyMap<string, readonly number[]>;
type Parameters = Extract<ITransferParameters, { kind: "molarDiffusion" }>;
type Routes = readonly { readonly law: Diffusion; readonly area: number }[];

const gasConstant = 8.314462618; // J/(mol K)

interface Inventory {
    readonly id: string;
    readonly key: string;
    readonly volume: number;
    readonly species: readonly ISpeciesAmount[];
    readonly speciesIds: readonly string[];
}

interface Equation {
    readonly gas: Inventory;
    readonly temperature: string;
    readonly pressure: string;
    readonly density: string;
}

interface Port {
    readonly gas: Inventory;
    readonly index: number;
}

/** One oriented species route. Its effective area can change with contact coverage. */
export interface Diffusion {
    readonly id: string;
    readonly source: Port;
    readonly destination: Port;
    readonly coefficient: number;
}

/** Session-local bindings. Values and rates use the canonical field identity, including aliases. */
export interface GasNetwork {
    readonly derived: ReadonlySet<string>;
    /** Uniform molar axes by canonical key. Null keeps a host's unnamed components independent. */
    readonly inventories: ReadonlyMap<string, readonly string[] | null>;
    bind(id: string, sourceId: string, destinationId: string, params: Parameters): Diffusion;
    evaluate(values: Values, routes: Routes, external?: Rates): {
        readonly limit: number;
        readonly flows: readonly number[];
        readonly rates: Rates;
    };
    update(values: Values & { set(key: string, value: NumericValue): void }): void;
    read(values: Values): readonly IGasView[];
    residual(before: FieldValues, after: FieldValues, external: Rates, dt: number, rates?: Rates): number;
}

function volumeOf({ design }: World, id: string): number {
    const domain = design.outgoing(id, "physics.occupies")[0]!.ofin!.id;
    const measure = design.getProperty<number>(domain, "physics.PhysicalDomain.measure");
    if (measure !== undefined) return measure;
    const shape = design.getProperty<IGeometry>(domain, "physics.PhysicalDomain.geometry")!;
    if (shape.kind === "sphere") return 4 * Math.PI * shape.radius ** 3 / 3;
    if (shape.kind === "box") {
        // A 3D box embedded in more than three dimensions has zero-width axes.
        return shape.max.reduce((v, x, i) => x === shape.min[i] ? v : v * (x - shape.min[i]), 1);
    }
    return NaN;
}

function quantity(values: Values, gas: Inventory): readonly number[] {
    return values.get(gas.key) as readonly number[];
}

function totals(values: Values, gas: Inventory) {
    const amounts = quantity(values, gas);
    let totalMoles = 0, mass = 0;
    for (let i = 0; i < amounts.length; i++) {
        totalMoles += amounts[i];
        mass += amounts[i] * gas.species[i].molarMass;
    }
    return { totalMoles, mass };
}

/** Bound explicit diffusion even near equilibrium, where the net withdrawal can be arbitrarily small. */
function diffusionLimit(routes: Routes): number {
    const totals = new Map<Inventory, number[]>();
    let limit = Infinity;
    function include({ gas, index }: Port, conductance: number) {
        let sums = totals.get(gas);
        if (!sums) {
            sums = new Array<number>(gas.species.length).fill(0);
            totals.set(gas, sums);
        }
        // For each species the concentration update retains at least 75% of the local value.
        // Both directions contribute to the bound regardless of the current sign of the flux.
        sums[index] += conductance;
        limit = Math.min(limit, 0.25 * gas.volume / sums[index]);
    }
    for (const { law, area } of routes) {
        const conductance = law.coefficient * area;
        if (!Number.isFinite(conductance)) throw new ModelError("INVALID_RATE", law.id, "Non-finite diffusion coefficient");
        if (conductance === 0) continue;
        include(law.source, conductance);
        include(law.destination, conductance);
    }
    return limit;
}

function evaluate(values: Values, routes: Routes, equations: readonly Equation[], limit: number, external?: Rates) {
    const flows: number[] = [];
    const rates = new Map<string, number[]>(), outgoing = new Map<Inventory, number[]>();
    // Apply host withdrawals only to participating inventories. Host-only fields keep their own integration policy.
    function withdrawals(gas: Inventory) {
        let losses = outgoing.get(gas);
        if (!losses) {
            const rate = external?.get(gas.key);
            losses = rate ? rate.map(n => Math.max(0, -n)) : new Array<number>(gas.species.length).fill(0);
            outgoing.set(gas, losses);
        }
        return losses;
    }
    if (external?.size) {
        for (const { gas } of equations) if (external.has(gas.key)) withdrawals(gas);
    }
    function contribute({ gas, index }: Port, delta: number): void {
        const rate = rates.get(gas.key) ?? new Array<number>(gas.species.length).fill(0);
        rate[index] += delta;
        rates.set(gas.key, rate);
        if (!Number.isFinite(rate[index])) throw new ModelError("INVALID_RATE", gas.id, "Non-finite molar rate");
        // Incoming fluxes cannot replenish a donor until this explicit substep is accepted.
        if (delta < 0) withdrawals(gas)[index] -= delta;
    }
    for (const { law, area } of routes) {
        const { source: a, destination: b, coefficient } = law;
        if (external?.has(a.gas.key)) withdrawals(a.gas);
        if (external?.has(b.gas.key)) withdrawals(b.gas);
        const na = quantity(values, a.gas)[a.index], nb = quantity(values, b.gas)[b.index];
        // Include pending moles in the difference. Adding them directly to each inventory
        // would round them away and could reverse a weak flux near equilibrium.
        const da = values.getCorrection?.(a.gas.key)?.[a.index] ?? 0;
        const db = values.getCorrection?.(b.gas.key)?.[b.index] ?? 0;
        const va = a.gas.volume, vb = b.gas.volume;
        const gradient = va === vb ? ((na - nb) + (da - db)) / va :
            (na / va - nb / vb) + (da / va - db / vb);
        const flow = coefficient * area * gradient;
        if (!Number.isFinite(flow)) throw new ModelError("INVALID_RATE", law.id, "Non-finite diffusive flux");
        flows.push(flow || 0);
        if (flow === 0) continue;
        contribute(a, -flow);
        contribute(b, flow);
    }
    for (const [gas, losses] of outgoing) {
        const amounts = quantity(values, gas);
        for (let i = 0; i < losses.length; i++) {
            if (losses[i] > 0) limit = Math.min(limit, 0.25 * amounts[i] / losses[i]);
        }
    }
    return { limit, flows, rates };
}

/** Bind only inventories in the selected system. A diffusion route does not implicitly activate an ideal gas law. */
export function bindGases(world: World): GasNetwork | undefined {
    const byMedium = new Map<string, Inventory>(), derived = new Set<string>();
    const inventories = new Map<string, readonly string[] | null>();
    const equations: Equation[] = [];
    const { design, roles, fields } = world;

    function field(id: string, role: string) {
        const key = roles.get(id)?.get(role);
        const bound = key && fields.get(key);
        if (!bound || bound.sampling.kind !== "uniform") {
            throw new ModelError("INVALID_FIELD_SHAPE", id, "Expected uniform gas field " + role);
        }
        return bound.key;
    }

    function checkVolume(gas: Inventory) {
        if (!Number.isFinite(gas.volume) || gas.volume <= 0) {
            throw new ModelError("INVALID_VOLUME", gas.id, "Expected finite positive volume");
        }
        field(gas.id, "molarInventory");
    }

    for (const [id, bindings] of roles) {
        const key = bindings.get("molarInventory");
        if (!key || design.getProperty(id, "physics.FluidMedium.phase") !== "gas") continue;
        const bound = fields.get(key)!;
        const amounts = design.getProperty<readonly ISpeciesAmount[]>(id, "physics.FluidMedium.initialMoles");
        if (!amounts) {
            if (bound.sampling.kind === "uniform") inventories.set(bound.key, null);
            continue;
        }
        const species = sortedSpecies(amounts);
        const gas: Inventory = {
            id, key: bound.key, volume: volumeOf(world, id), species,
            speciesIds: Object.freeze(species.map(item => item.speciesId)),
        };
        byMedium.set(id, gas);
        // A declared species axis constrains every uniform SI vector, even with host rates alone.
        // A spatial extension owns its cells. Only a volume law requires uniform sampling.
        if (bound.sampling.kind === "uniform") {
            const samples = bound.value;
            if (typeof samples === "number" || samples.length !== species.length ||
                species.some(({ moles }, i) => Math.abs(samples[i] - moles) > 1e-12 * Math.max(samples[i], moles))) {
                throw new ModelError("INVALID_SPECIES", id, "Initial molar field disagrees with initialMoles in SI");
            }
            inventories.set(gas.key, gas.speciesIds);
        }
        // A medium reading another producer's pressure has no equation of state of its own.
        const pressureId = bindings.get("pressure"), densityId = bindings.get("density");
        if (!pressureId || fields.get(pressureId)?.producerId !== id) continue;
        if (!densityId || fields.get(densityId)?.producerId !== id) {
            throw new ModelError("MULTIPLE_PRODUCERS", id, "The gas law must own both pressure and density");
        }
        checkVolume(gas);
        const pressure = field(id, "pressure"), density = field(id, "density");
        derived.add(pressure);
        derived.add(density);
        equations.push({ gas, temperature: field(id, "temperature"), pressure, density });
    }
    if (!byMedium.size && !inventories.size) return undefined;
    equations.sort((a, b) => a.gas.id < b.gas.id ? -1 : a.gas.id > b.gas.id ? 1 : 0);
    // Contact coverage changes create new route arrays. Stable areas keep their precomputed limit.
    const limits = new WeakMap<Routes, number>();

    function port(id: string, speciesId: string): Port {
        const gas = byMedium.get(id);
        if (!gas) throw new ModelError("INVALID_MEDIUM", id, "Missing local gas inventory");
        checkVolume(gas);
        const index = gas.speciesIds.indexOf(speciesId);
        if (index < 0) throw new ModelError("INVALID_SPECIES", id, "Missing species " + speciesId);
        return { gas, index };
    }

    return {
        derived, inventories,
        evaluate(values, routes, external) {
            let limit = limits.get(routes);
            if (limit === undefined) {
                limit = diffusionLimit(routes);
                limits.set(routes, limit);
            }
            return evaluate(values, routes, equations, limit, external);
        },
        bind(id, sourceId, destinationId, { speciesId, diffusivity, pathLength }) {
            const source = port(sourceId, speciesId), destination = port(destinationId, speciesId);
            return { id, source, destination, coefficient: diffusivity / pathLength };
        },
        update(values) {
            for (const { gas, temperature, pressure, density } of equations) {
                const { totalMoles, mass } = totals(values, gas);
                const p = totalMoles * gasConstant * (values.get(temperature) as number) / gas.volume;
                const rho = mass / gas.volume;
                if (!Number.isFinite(p) || !Number.isFinite(rho)) {
                    throw new ModelError("INVALID_FIELD_VALUE", gas.id, "Non-finite gas pressure or density");
                }
                values.set(pressure, p);
                values.set(density, rho);
            }
        },
        read(values) {
            return equations.map(({ gas, pressure, density }) => {
                const { totalMoles, mass } = totals(values, gas);
                return {
                    mediumId: gas.id, pressure: values.get(pressure) as number, density: values.get(density) as number,
                    mass, totalMoles, speciesIds: gas.speciesIds,
                    moleFractions: totalMoles === 0 ? null : quantity(values, gas).map(n => n / totalMoles),
                };
            });
        },
        residual(before, after, external, dt, rates) {
            const errors = new Map<string, number>();
            let maximum = 0;
            // Include the unrepresented moles on both sides of each update, once per canonical inventory.
            function account(key: string) {
                const speciesIds = inventories.get(key);
                if (speciesIds === undefined) return;
                const start = before.get(key) as readonly number[], end = after.get(key) as readonly number[];
                const rate = external.get(key);
                const previous = before.getCorrection(key), current = after.getCorrection(key);
                for (let i = 0; i < start.length; i++) {
                    const carry = (current?.[i] ?? 0) - (previous?.[i] ?? 0);
                    const difference = (end[i] - start[i]) + carry - dt * (rate?.[i] ?? 0);
                    // Without a species identity, components cannot cancel across fields or indices.
                    if (speciesIds === null) maximum = Math.max(maximum, Math.abs(difference));
                    else {
                        const id = speciesIds[i];
                        errors.set(id, (errors.get(id) ?? 0) + difference);
                    }
                }
            }
            if (rates) for (const key of rates.keys()) account(key);
            for (const key of external.keys()) if (!rates?.has(key)) account(key);
            for (const error of errors.values()) maximum = Math.max(maximum, Math.abs(error));
            return maximum;
        },
    };
}
