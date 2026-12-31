/**
 * Owns the lifetime, clock and published state of one compiled system's classical session.
 * A request respects contact stability bounds and publishes only after all substeps succeed.
 */

import { freezeData, isModelError, ModelError, type ICompiledModel, type IModelClasses, type IModelLink, type IModelNode } from "../model/contracts.js";
import { bindSessionScope, sessionSource } from "../model/model.js";
import type {
    IExternalLoad, IPhysicsSimulation, ISimulationLaw, ISimulationOptions, ISimulationSnapshot, IStepDiagnostic, IStepReport,
} from "./contracts.js";
import { bindMechanics, type Balance, type Mechanics } from "./mechanics.js";
import { exceedsLimit, partition } from "./partition.js";
import { bindWorld, initialStage, publish, type Stage, type World } from "./snapshot.js";
import { PrivateGrids } from "./storage.js";
import { advance, bindLoads } from "./substep.js";

type Settings = Required<Omit<ISimulationOptions, "classes">>;

// A slope-limited step can itself cross a change in slope. Keep both return points.
interface PartitionTail {
    readonly count: number;
    readonly dt: number;
    readonly at: number;
    readonly reserved: number;
    readonly parent?: PartitionTail;
}

interface Session {
    readonly world: World;
    readonly options: Settings;
    readonly mechanics: Mechanics;
    published: Stage;
    snapshot: ISimulationSnapshot;
    clockRemainder: number;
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

function emptyBalance(): Balance {
    return {
        externalWork: 0, electricalWork: 0, externalHeat: 0, thermalEnergyChange: 0,
        energyResidual: 0, dissipatedEnergy: 0, frictionHeat: 0, nonThermalDissipation: 0,
        heatToThermostats: 0, maxSpeciesResidual: 0,
    };
}

function stepLimit(stage: Stage, options: Settings): number {
    // The host can change both contact and exposed areas. Check the actual routes after
    // evaluation. The budget may reject a partition but must never choose another one.
    const hasSurface = stage.snapshot.contacts.length || stage.snapshot.interfaces.length;
    if (options.laws.length && stage.motion.bodies.length && hasSurface) {
        // A prescribed patch can also take over a spring on a steep slope.
        return stage.motion.pairLimit;
    }
    // A slope is local to the current interval. Check it after any contact takeover in advance().
    return Math.min(stage.motion.pairLimit, stage.exchange.limit);
}

function report(revision: number, duration: number, substeps: number, failure?: IStepDiagnostic, balance?: Balance): IStepReport {
    const value: IStepReport = {
        revision, ok: failure === undefined, acceptedDuration: duration, substeps,
        diagnostics: failure ? [failure] : [],
        balance: balance ?? emptyBalance(),
    };
    freezeData(value);
    return value;
}

class Simulation implements IPhysicsSimulation {
    #session?: Session;
    #stepping = false;

    constructor(compiled: ICompiledModel, systemId: string, input: Partial<ISimulationOptions>) {
        const options = settings(input);
        const world = prepareSession(bindWorld(sessionSource(compiled), systemId), input.classes);
        const mechanics = bindMechanics(world, systemId);
        const published = initialStage(world, mechanics);
        this.#session = { options, world, mechanics, published, snapshot: publish(published), clockRemainder: 0 };
    }

    #active(): Session {
        if (!this.#session) throw new ModelError("DISPOSED", "simulation", "This simulation was disposed");
        return this.#session;
    }

    #requireIdle(): void {
        if (this.#stepping) throw new ModelError("BUSY", "simulation", "A step is already in progress");
    }

    read(): ISimulationSnapshot {
        return this.#active().snapshot;
    }

    step(duration: number, loads: readonly IExternalLoad[] = []) {
        this.#requireIdle();
        const session = this.#active();
        const { published, options, world, mechanics, clockRemainder } = session;
        const { clockSeconds, revision } = published.snapshot;
        let attempted = 0;
        this.#stepping = true;
        try {
            let candidate = published, elapsed = 0, carry = 0;
            let left = partition(duration, clockSeconds, options, stepLimit(candidate, options), 0);
            let dt = duration / left;
            // Refine only the interval crossing a ramp. Reserve the rest of the original
            // partition so a short change of slope does not slow down a long flat run.
            let resume: PartitionTail | undefined;
            const balance = emptyBalance();
            const grids = world.compaction.size ? new PrivateGrids(options.laws.length > 0) : undefined;
            const fixed = loads.some(load => load.pointWorld !== undefined) ? undefined : bindLoads(published.motion.bodies, loads);
            while (left > 0) {
                // Inertia, exposed areas and inventories may tighten the bound after every accepted step.
                const limit = stepLimit(candidate, options);
                if (exceedsLimit(dt, limit)) {
                    // Integrate the pending intervals themselves. Subtracting two nearly
                    // equal clock readings loses precision near the end of a request.
                    const remaining = !resume && elapsed === 0 ? duration : left * dt;
                    left = partition(remaining, candidate.snapshot.clockSeconds, options, limit, attempted + (resume?.reserved ?? 0), dt);
                    dt = remaining / left;
                }
                const last = --left === 0;
                const increment = dt + carry;
                const end = last ? resume?.at ?? duration : elapsed + increment;
                const clock = clockSeconds + (end + clockRemainder);
                if (clock <= candidate.snapshot.clockSeconds) {
                    throw new ModelError("INVALID_DURATION", "step", "Substep cannot advance the session clock");
                }
                const wrenches = fixed ?? bindLoads(candidate.motion.bodies, loads);
                const checkpoint = mechanics.retired.checkpoint;
                attempted++;
                const result = advance(world, mechanics, candidate, options.laws, wrenches, dt, clock,
                    last && !resume ? revision + 1 : revision, balance, grids);
                if ("retry" in result) {
                    mechanics.retired.rollback(checkpoint);
                    // A read-only probe can reveal that the existing routes are unchanged.
                    // Do not charge a discarded observation against the physical step budget.
                    if (result.observation) attempted--;
                    if (result.spatial && left) {
                        resume = { count: left, dt, at: end, reserved: left + (resume?.reserved ?? 0), parent: resume };
                    }
                    // A spatial retry replaces exactly one interval, including the last
                    // interval of a nested partition. A temporal retry replaces the tail.
                    const remaining = result.spatial ? dt :
                        !resume && elapsed === 0 ? duration : (left + 1) * dt;
                    left = partition(remaining, candidate.snapshot.clockSeconds, options, result.retry,
                        attempted + (resume?.reserved ?? 0), dt);
                    dt = remaining / left;
                    continue;
                }
                candidate = result;
                carry = (elapsed - end) + increment;
                elapsed = end;
                if (last && resume) {
                    left = resume.count;
                    dt = resume.dt;
                    resume = resume.parent;
                }
            }
            grids?.finish();
            balance.nonThermalDissipation = Math.max(0, balance.dissipatedEnergy - balance.frictionHeat);
            const result = report(revision + 1, duration, attempted, undefined, balance);
            const snapshot = publish(candidate);
            // Commit the compensated clock only when the entire request succeeds.
            session.clockRemainder = (clockSeconds - snapshot.clockSeconds) + (duration + clockRemainder);
            session.published = candidate;
            session.snapshot = snapshot;
            mechanics.retired.commit();
            return { snapshot, report: result };
        } catch (error) {
            mechanics.retired.rollback();
            const diagnostic = isModelError(error)
                ? { code: error.code, subjectId: error.subjectId, message: error.message }
                : { code: "STEP_FAILED", message: error instanceof Error ? error.message : "Substep failed" };
            return { snapshot: session.snapshot, report: report(revision, 0, attempted, diagnostic) };
        } finally {
            this.#stepping = false;
        }
    }

    reset(): ISimulationSnapshot {
        this.#requireIdle();
        const session = this.#active();
        session.published = initialStage(session.world, session.mechanics);
        session.mechanics.retired.reset();
        session.clockRemainder = 0;
        session.snapshot = publish(session.published);
        return session.snapshot;
    }

    dispose(): void {
        this.#requireIdle();
        this.#session = undefined;
    }
}

// Complete the selected system once. Links can themselves be the endpoints of other links.
function prepareSession(world: World, classes?: IModelClasses): World {
    const members = new Set(world.members);
    const implicit: IModelNode[] = [];
    const links: IModelLink[] = [];
    const { design, fields } = world;
    function linkId(base: string): string {
        let id = base;
        for (let i = 1; design.resolve(id) || design.resource(id) || fields.has(id); ++i) id = base + "#" + i;
        return id;
    }
    for (const { id, quantityKind, unit, value, sampling, componentShape, bindings } of fields.values()) {
        if (design.resolve(id)) {
            members.add(id);
            continue;
        }
        const { ownerId, role } = bindings[0];
        // A system without a gravity field has a uniform zero acceleration. No
        // domain is implied, so the value remains available through fieldId and
        // sampleField without constructing a physics.Field that lacks fieldOn.
        if (role === "gravity") continue;
        const domain = design.outgoing(ownerId, "physics.occupies")[0]?.ofin;
        if (!domain) throw new ModelError("INVALID_INSTANCE", ownerId, "Missing domain for " + role);
        members.add(id);
        implicit.push({ id, definition: "physics.Field", values: { quantityKind, unit, initialValue: value, sampling, componentShape } });
        links.push(
            { id: linkId(id + "/domain"), definition: "physics.fieldOn", ini: id, fin: domain.id },
            { id: linkId(id + "/owner"), definition: "physics.representationField", ini: ownerId, fin: id, values: { role } },
        );
    }
    return { ...world, ...bindSessionScope(design, implicit, links, members, classes), members };
}

/** Bind one compiled PhysicalSystem. This entry point never compiles or revalidates the design graph. */
export function createSimulation(
    compiled: ICompiledModel, systemId: string, options: Partial<ISimulationOptions> = {},
): IPhysicsSimulation {
    return new Simulation(compiled, systemId, options);
}
