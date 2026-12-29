/**
 * Owns the lifetime, clock and published state of one compiled system's classical session.
 * A request respects contact stability bounds and publishes only after all substeps succeed.
 */

import { freezeData, ModelError, type ICompiledModel, type IModelNode } from "../model/contracts.js";
import { bindSessionScope } from "../model/model.js";
import type {
    IExternalLoad, IPhysicsSimulation, ISimulationLaw, ISimulationOptions, ISimulationSnapshot, IStepDiagnostic, IStepReport,
} from "./contracts.js";
import { bindMechanics, type Balance, type Mechanics } from "./mechanics.js";
import { bindWorld, initialStage, type Stage, type World } from "./snapshot.js";
import { advance, bindLoads } from "./substep.js";

type Settings = Required<Omit<ISimulationOptions, "classes">>;

interface Session {
    readonly world: World;
    readonly options: Settings;
    readonly mechanics: Mechanics;
    published: Stage;
}

function settings(input: Partial<ISimulationOptions>): Settings {
    const { maxStep = 0.002, minStep = 1e-7, maxSubsteps = 10000, deterministic = true } = input;
    if (!Number.isFinite(maxStep) || !Number.isFinite(minStep) || minStep <= 0 || minStep > maxStep ||
        !Number.isSafeInteger(maxSubsteps) || maxSubsteps < 1 || typeof deterministic !== "boolean") {
        throw new ModelError("INVALID_OPTIONS", "simulation", "Expected positive ordered step bounds and an integer step limit");
    }
    const ids = new Set<string>();
    const laws: ISimulationLaw[] = [];
    for (const law of input.laws ?? []) {
        if (!law.id?.trim() || ids.has(law.id) || typeof law.evaluate !== "function") {
            throw new ModelError("INVALID_LAW", law.id, "Expected an evaluator with a unique, nonempty ID");
        }
        ids.add(law.id);
        laws.push({ id: law.id, evaluate: law.evaluate.bind(law) });
    }
    if (deterministic) laws.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    return { maxStep, minStep, maxSubsteps, deterministic, laws };
}

// Split evenly to avoid a last remainder below minStep when a valid partition exists.
function partition(duration: number, clock: number, options: ISimulationOptions, limit: number, used: number): number {
    if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(clock + duration) || clock + duration <= clock) {
        throw new ModelError("INVALID_DURATION", "step", "Expected a positive, representable duration in seconds");
    }
    if (limit < options.minStep) throw new ModelError("MIN_STEP", "step", "Contact stability requires a smaller substep");
    const ratio = duration / Math.min(options.maxStep, limit);
    const steps = Math.max(1, Math.ceil(ratio - 4 * Number.EPSILON * ratio));
    if (!Number.isFinite(steps) || steps > options.maxSubsteps - used) {
        throw new ModelError("MAX_SUBSTEPS", "step", "Requested duration exceeds the substep budget");
    }
    if (duration < options.minStep || duration / steps < options.minStep * (1 - 4 * Number.EPSILON)) {
        throw new ModelError("MIN_STEP", "step", "No partition fits the minimum substep");
    }
    return steps;
}

function report(revision: number, duration: number, substeps: number, failure?: IStepDiagnostic, balance?: Balance): IStepReport {
    const value: IStepReport = {
        revision, ok: failure === undefined, acceptedDuration: duration, substeps,
        diagnostics: failure ? [failure] : [],
        balance: { externalWork: 0, energyResidual: 0, dissipatedEnergy: 0, ...balance, heatToThermostats: 0, maxSpeciesResidual: 0 },
    };
    freezeData(value);
    return value;
}

class Simulation implements IPhysicsSimulation {
    #session?: Session;
    #stepping = false;

    constructor(compiled: ICompiledModel, systemId: string, input: Partial<ISimulationOptions>) {
        const options = settings(input);
        const world = prepareSession(bindWorld(compiled.instantiate(input.classes), systemId));
        const mechanics = bindMechanics(world, systemId);
        this.#session = { options, world, mechanics, published: initialStage(world, mechanics) };
    }

    #active(): Session {
        if (!this.#session) throw new ModelError("DISPOSED", "simulation", "This simulation was disposed");
        return this.#session;
    }

    #requireIdle(): void {
        if (this.#stepping) throw new ModelError("BUSY", "simulation", "A step is already in progress");
    }

    read(): ISimulationSnapshot {
        return this.#active().published.snapshot;
    }

    step(duration: number, loads: readonly IExternalLoad[] = []) {
        this.#requireIdle();
        const session = this.#active();
        const { published, options, world, mechanics } = session;
        const { clockSeconds, revision } = published.snapshot;
        let attempted = 0;
        this.#stepping = true;
        try {
            let candidate = published, elapsed = 0;
            let left = partition(duration, clockSeconds, options, candidate.motion.limit, 0);
            let dt = duration / left;
            const balance: Balance = { externalWork: 0, dissipatedEnergy: 0, energyResidual: 0 };
            const fixed = loads.some(load => load.pointWorld !== undefined) ? undefined : bindLoads(published.motion.bodies, loads);
            while (left > 0) {
                // Rotation changes the contact inertia. Repartition only the remaining time if the bound tightens.
                if (dt > candidate.motion.limit * (1 + 4 * Number.EPSILON)) {
                    left = partition(duration - elapsed, candidate.snapshot.clockSeconds, options, candidate.motion.limit, attempted);
                    dt = (duration - elapsed) / left;
                }
                const last = --left === 0;
                elapsed = last ? duration : elapsed + dt;
                const clock = clockSeconds + elapsed;
                if (clock <= candidate.snapshot.clockSeconds) {
                    throw new ModelError("INVALID_DURATION", "step", "Substep cannot advance the session clock");
                }
                const wrenches = fixed ?? bindLoads(candidate.motion.bodies, loads);
                attempted++;
                candidate = advance(world, mechanics, candidate, options.laws, wrenches, dt, clock,
                    last ? revision + 1 : revision, balance);
            }
            const result = report(revision + 1, duration, attempted, undefined, balance);
            session.published = candidate;
            return { snapshot: candidate.snapshot, report: result };
        } catch (error) {
            const diagnostic = error instanceof ModelError
                ? { code: error.code, subjectId: error.subjectId, message: error.message }
                : { code: "STEP_FAILED", message: error instanceof Error ? error.message : "Substep failed" };
            return { snapshot: published.snapshot, report: report(revision, 0, attempted, diagnostic) };
        } finally {
            this.#stepping = false;
        }
    }

    reset(): ISimulationSnapshot {
        this.#requireIdle();
        const session = this.#active();
        session.published = initialStage(session.world, session.mechanics);
        return session.published.snapshot;
    }

    dispose(): void {
        this.#requireIdle();
        this.#session = undefined;
    }
}

// Complete the selected system once. Links can themselves be the endpoints of other links.
function prepareSession(world: World): World {
    const members = new Set(world.members);
    const implicit: IModelNode[] = [];
    for (const { id, quantityKind, unit, value, sampling, componentShape } of world.fields.values()) {
        members.add(id);
        if (!world.design.resolve(id)) {
            implicit.push({ id, definition: "physics.Field", values: { quantityKind, unit, initialValue: value, sampling, componentShape } });
        }
    }
    const design = bindSessionScope(world.design, implicit, members);
    return { ...world, design, members };
}

/** Bind one compiled PhysicalSystem. This entry point never compiles or revalidates the design graph. */
export function createSimulation(
    compiled: ICompiledModel, systemId: string, options: Partial<ISimulationOptions> = {},
): IPhysicsSimulation {
    return new Simulation(compiled, systemId, options);
}
