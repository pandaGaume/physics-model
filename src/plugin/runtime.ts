/**
 * Studio and graph-job share these CPU nodes. Only stepDuration events advance the physical clock.
 * The design is bound once by the host. Published snapshots and reports never enter the saved graph.
 */
import {
    RuntimeNode, cloneable, inSlotOf, type IChannel, type INodeRegistry, type IPortDescriptor, type ISession,
} from "@cyanmycelium/graph-core";
import type {
    IContactView, IExternalLoad, IFieldView, IPhysicsSimulation, ISimulationSnapshot, IStepReport,
} from "../classical/index.js";
import { fieldRole } from "../classical/fields.js";
import { sampleField } from "../classical/sampling.js";
import { ModelError, type IPhysicsModel, type ISampling, type Vec3 } from "../model/index.js";

const zero: Vec3 = Object.freeze([0, 0, 0]);
const step = { slot: "stepDuration", type: "float", optional: false } as const;
const loads = { slot: "loads", type: "physics.loads", optional: true } as const;
const snapshot = { slot: "snapshot", type: "physics.snapshot", optional: false } as const;
const scalar = (slot: string) => ({ slot, type: "float", optional: false });

abstract class PhysicsNode extends RuntimeNode {
    readonly preserveDocumentId = true;
    readonly inputPorts: readonly IPortDescriptor[] = [];
    abstract readonly outputPorts: readonly IPortDescriptor[];
}

/** Publish a duration in seconds on each graph tick, independently of the wall clock. */
export class StepSource extends PhysicsNode {
    stepDuration = 0.002;
    readonly outputPorts = [step];

    override fire(session: ISession): void {
        this.publishAll(session, "stepDuration", this.stepDuration);
    }
}
cloneable(StepSource.prototype, "stepDuration");

/** Apply a force at the centre of mass and a torque, both in world coordinates (N and N·m). */
export class LoadSource extends PhysicsNode {
    readonly documentSettings = ["bodyId", "force", "torque"] as const;
    bodyId = "";
    force: Vec3 = [0, 0, 0];
    torque: Vec3 = [0, 0, 0];
    readonly outputPorts = [loads];

    override fire(session: ISession): void {
        const { bodyId, force, torque } = this;
        this.publishAll(session, "loads", [{ bodyId, force, torque }]);
    }
}
for (const name of ["bodyId", "force", "torque"]) cloneable(LoadSource.prototype, name);

/** Run exactly one physical request per event. Failed requests still publish their report and last valid state. */
export class SimulationNode extends PhysicsNode {
    readonly documentSettings = ["systemId"] as const;
    systemId = "";
    override readonly inputPorts = [step, { ...loads, kind: "signal" as const }];
    readonly outputPorts = [
        snapshot, { slot: "report", type: "physics.report", optional: false }, scalar("revision"), scalar("clockSeconds"),
    ];

    #simulation?: IPhysicsSimulation;
    #stopped = false;
    #snapshot?: ISimulationSnapshot;
    #report?: IStepReport;
    #checkedRevision = 0;

    get snapshot(): ISimulationSnapshot | undefined { return this.#snapshot; }
    get report(): IStepReport | undefined { return this.#report; }
    get revision(): number { return this.#snapshot?.revision ?? 0; }
    get clockSeconds(): number { return this.#snapshot?.clockSeconds ?? 0; }

    /** A recording job expects a fresh accepted step per sample. Interactive runs keep their last valid view. */
    assertDocumentStep(initial = false): void {
        if (initial) {
            const input = this.inputChannels("stepDuration")[0];
            const source = input?.oini;
            if (!this.enabled || !input?.enabled || (source instanceof StepSource && !source.enabled)) {
                throw new Error("Missing or disabled stepDuration input");
            }
            if (source instanceof StepSource && !(Number.isFinite(source.stepDuration) && source.stepDuration > 0)) {
                throw new Error("INVALID_DURATION: stepDuration must be a positive number of seconds");
            }
            this.#checkedRevision = this.revision;
            return;
        }
        const report = this.#report;
        if (report && !report.ok) {
            const issue = report.diagnostics[0];
            throw new Error(issue ? issue.code + ": " + issue.message : "Simulation step rejected");
        }
        if (!report || report.revision <= this.#checkedRevision) {
            throw new Error("No new simulation step for this sample");
        }
        this.#checkedRevision = report.revision;
    }

    /** Take ownership of a session prepared from the compiled model. */
    bindSimulation(simulation: IPhysicsSimulation): void {
        if (simulation !== this.#simulation) this.#simulation?.dispose();
        this.#simulation = simulation;
        this.#stopped = false;
        this.#snapshot = simulation.read();
        this.#report = undefined;
        this.refreshProbes();
    }

    override fire(session: ISession): void {
        const duration = this.consumeLatest(session, "stepDuration");
        if (this.#stopped || duration === undefined) return;
        if (!this.#simulation) throw new ModelError("INVALID_ROOT", this.systemId, "No physical session bound");
        // A load is a held value. Updating it without a duration never queues a second physical request.
        const channel = this.inputChannels("loads")[0];
        const applied = channel?.enabled ? session.readSignal(this.channelIndex(session, channel)) : undefined;
        const result = this.#simulation.step(duration as number, applied as readonly IExternalLoad[] | undefined);
        this.#snapshot = result.snapshot;
        this.#report = result.report;
        this.publishAll(session, "snapshot", this.#snapshot);
        this.publishAll(session, "report", this.#report);
        this.publishAll(session, "revision", this.revision);
        this.publishAll(session, "clockSeconds", this.clockSeconds);
    }

    override reset(_session: ISession): void {
        // graph-core also resets freshly constructed nodes before document binding.
        this.#snapshot = this.#simulation?.reset();
        this.#report = undefined;
        this.#stopped = false;
        this.refreshProbes();
    }

    // Reset is synchronous and may visit probes first. Expose revision zero immediately,
    // without injecting synthetic events into the scheduler or retaining an old view.
    private refreshProbes(): void {
        for (const channel of this.outputChannels("snapshot")) {
            if (channel.ofin instanceof Probe) {
                if (this.#snapshot && channel.enabled) channel.ofin.measure(this.#snapshot);
                else channel.ofin.clear();
            }
        }
    }

    /** Ignore the final traversal used by Studio to dispatch its stop markers. */
    stopSimulation(): void { this.#stopped = true; }

    /** Release the current physical graph while leaving the editor node reusable. */
    disposeSimulation(): void {
        this.#simulation?.dispose();
        this.#simulation = undefined;
        this.#snapshot = undefined;
        this.#report = undefined;
        this.#stopped = true;
        this.refreshProbes();
    }

    override dispose(): void {
        this.disposeSimulation();
        super.dispose();
    }
}
cloneable(SimulationNode.prototype, "systemId");

abstract class Probe extends PhysicsNode {
    override readonly inputPorts = [snapshot];
    #sampleRevision = -1;

    override fire(session: ISession): void {
        const view = this.consumeLatest(session, "snapshot") as ISimulationSnapshot | undefined;
        if (view) {
            this.measure(view, session);
            this.#sampleRevision = view.revision;
        }
    }

    override reset(_session: ISession): void {
        this.#sampleRevision = -1;
    }

    /** Protect numeric exports against disconnected probes and stale readings. */
    assertDocumentProbe(property: string, initial = false): void {
        const channels = this.inputChannels("snapshot");
        const channel = channels[0];
        const source = channel?.oini;
        if (!this.enabled || channels.length !== 1 || !channel.enabled || channel.slot !== "snapshot" ||
            !(source instanceof SimulationNode) || !source.enabled || !source.snapshot) {
            throw new Error("No active snapshot input for " + property);
        }
        if (!initial && this.#sampleRevision !== source.revision) {
            throw new Error("Missing measurement for revision " + source.revision);
        }
    }

    abstract measure(view: ISimulationSnapshot, session?: ISession): void;
    abstract clear(): void;
}

/** Read the world position (m) and velocity (m/s). Height is the world Z coordinate in metres. */
export class BodyProbe extends Probe {
    readonly documentSettings = ["bodyId"] as const;
    bodyId = "";
    position = zero;
    velocity = zero;
    get height(): number { return this.position[2]; }
    get verticalVelocity(): number { return this.velocity[2]; }
    readonly outputPorts = [
        { slot: "position", type: "vec3", optional: false }, { slot: "velocity", type: "vec3", optional: false },
        scalar("height"), scalar("verticalVelocity"),
    ];

    measure(view: ISimulationSnapshot, session?: ISession): void {
        const body = requireBody(view, this.bodyId);
        this.position = body.pose.position;
        this.velocity = body.velocity;
        if (!session) return;
        this.publishAll(session, "position", this.position);
        this.publishAll(session, "velocity", this.velocity);
        this.publishAll(session, "height", this.height);
        this.publishAll(session, "verticalVelocity", this.verticalVelocity);
    }

    clear(): void { this.position = this.velocity = zero; }
}
cloneable(BodyProbe.prototype, "bodyId");

/** Read one SI component of a uniform or gridded field, using its declared interpolation in support coordinates. */
export class FieldSample extends Probe {
    readonly documentSettings = ["fieldId", "ownerId", "role", "position", "component"] as const;
    fieldId = "";
    ownerId = "";
    role = "";
    position?: readonly number[];
    component = 0;
    value = 0;
    readonly outputPorts = [scalar("value")];
    #index = -1;
    #grid?: Parameters<typeof sampleField>[0];

    /** Resolve explicit and implicit field IDs before the first tick and check the requested sample. */
    bindField(view: ISimulationSnapshot, model: IPhysicsModel): void {
        const fields = view.fields;
        const role = fieldRole(this.role);
        const matches = fields.filter(f => this.fieldId ? f.id === this.fieldId :
            f.bindings.some(b => b.ownerId === this.ownerId && fieldRole(b.role) === role));
        if (matches.length !== 1) {
            throw new ModelError("UNKNOWN_FIELD", this.fieldId || this.ownerId, "Expected one field in the selected system");
        }
        const field = matches[0], id = field.id;
        const sampling = model.resolve(id) && model.getProperty<ISampling>(id, "physics.Field.sampling");
        this.#grid = sampling?.kind === "regularGrid" ?
            { id, sampling, componentShape: model.getProperty<readonly number[]>(id, "physics.Field.componentShape")! } : undefined;
        this.#index = fields.indexOf(field);
        this.readValue(field);
    }

    private readValue(field: IFieldView): number {
        const sample = this.#grid ? sampleField(this.#grid, field.value, this.position) : field.value;
        const value = typeof sample === "number" ? this.component === 0 ? sample : undefined : sample[this.component];
        if (!Number.isInteger(this.component) || value === undefined) {
            throw new ModelError("INVALID_SAMPLE_COMPONENT", field.id, "Component is outside the sampled value");
        }
        return value;
    }

    measure(view: ISimulationSnapshot, session?: ISession): void {
        if (this.#index < 0) throw new ModelError("UNKNOWN_FIELD", this.fieldId, "Field probe is not bound");
        this.value = this.readValue(view.fields[this.#index]);
        if (session) this.publishAll(session, "value", this.value);
    }

    clear(): void { this.value = 0; }
}
for (const name of ["fieldId", "ownerId", "role", "position", "component"]) cloneable(FieldSample.prototype, name);

/** Current contact OLINKs of a body, optionally filtered by support. Sum force in N and average pressure by area in Pa. */
export class ContactProbe extends Probe {
    readonly documentSettings = ["bodyId", "supportId"] as const;
    bodyId = "";
    supportId = "";
    contacts: readonly IContactView[] = [];
    get count(): number { return this.contacts.length; }
    normalForce = 0;
    pressure = 0;
    readonly outputPorts = [
        { slot: "contacts", type: "physics.contacts", optional: false }, scalar("count"), scalar("normalForce"), scalar("pressure"),
    ];

    measure(view: ISimulationSnapshot, session?: ISession): void {
        this.contacts = Object.freeze(view.contacts.filter(c =>
            c.bodyId === this.bodyId && (!this.supportId || c.supportId === this.supportId)));
        let force = 0, area = 0, weighted = 0;
        for (const contact of this.contacts) {
            force += contact.normalForce;
            area += contact.area;
            weighted += contact.pressure * contact.area;
        }
        this.normalForce = force;
        this.pressure = area ? weighted / area : 0;
        if (!session) return;
        this.publishAll(session, "contacts", this.contacts);
        this.publishAll(session, "count", this.count);
        this.publishAll(session, "normalForce", this.normalForce);
        this.publishAll(session, "pressure", this.pressure);
    }

    clear(): void {
        this.contacts = [];
        this.normalForce = this.pressure = 0;
    }
}
for (const name of ["bodyId", "supportId"]) cloneable(ContactProbe.prototype, name);

function requireBody(view: ISimulationSnapshot, bodyId: string) {
    const body = view.bodies.find(b => b.id === bodyId);
    if (!body) throw new ModelError("UNKNOWN_BODY", bodyId, "Body outside the selected system");
    return body;
}

/** Check the simulation's input and probe references against the prepared system, before the first traversal. */
export function validateRuntimeReferences(node: SimulationNode, view: ISimulationSnapshot, model: IPhysicsModel): void {
    let stepCount = 0;
    let force: IChannel | undefined;
    // Inspect every incoming channel before treating the optional load as absent.
    // External sources may use their own output names.
    for (const cable of node.opsc<IChannel>()) {
        if (!("slot" in cable)) continue;
        const input = inSlotOf(cable);
        if (cable.oini instanceof PhysicsNode && !cable.oini.outputPorts.some(port => port.slot === cable.slot)) {
            throw new ModelError("INVALID_INPUT", node.systemId, "Unknown output port " + cable.slot);
        }
        if ((cable.oini instanceof StepSource && input !== step.slot) ||
            (cable.oini instanceof LoadSource && input !== loads.slot)) {
            throw new ModelError("INVALID_INPUT", node.systemId, "Wrong input port " + input + " for " + cable.slot);
        }
        if (input === step.slot) stepCount++;
        else if (input === loads.slot) {
            if (force) throw new ModelError("INVALID_INPUT", node.systemId, "Expected at most one loads channel");
            force = cable;
        } else {
            throw new ModelError("INVALID_INPUT", node.systemId, "Unknown input port " + input);
        }
    }
    if (stepCount !== 1) throw new ModelError("INVALID_INPUT", node.systemId, "Expected one stepDuration channel");
    const source = force?.oini;
    if (source instanceof LoadSource) {
        requireBody(view, source.bodyId);
        for (const vector of [source.force, source.torque]) {
            if (!Array.isArray(vector) || vector.length !== 3 || !vector.every(Number.isFinite)) {
                throw new ModelError("INVALID_LOAD", source.bodyId, "Force and torque require three finite components");
            }
        }
    }
    for (const channel of node.onsc<IChannel>()) {
        const probe = channel.ofin;
        if (!(probe instanceof Probe)) continue;
        if (channel.slot !== "snapshot" || inSlotOf(channel) !== "snapshot" ||
            probe.opsc<IChannel>().filter(c => "slot" in c && inSlotOf(c) === "snapshot").length !== 1) {
            throw new ModelError("INVALID_INPUT", node.systemId, "A probe needs exactly one snapshot channel");
        }
        if (probe instanceof BodyProbe || probe instanceof ContactProbe) requireBody(view, probe.bodyId);
        if (probe instanceof FieldSample) probe.bindField(view, model);
    }
}

/** Register the six CPU nodes and their data ports in the host registry. */
export function registerRuntime(nodes: INodeRegistry, Simulation: typeof SimulationNode = SimulationNode): void {
    const entries = [
        ["simulation", "Simulation", Simulation],
        ["step-source", "Step duration", StepSource],
        ["load-source", "External load", LoadSource],
        ["body-probe", "Body probe", BodyProbe],
        ["field-sample", "Field sample", FieldSample],
        ["contact-probe", "Contact probe", ContactProbe],
    ] as const;
    for (const [id, label, Node] of entries) {
        const { inputPorts, outputPorts } = new Node();
        nodes.register("Physics.Model:" + id, config => {
            const node = new Node();
            if (config) node.deserialize(config);
            return node;
        }, { label, category: "Physics.Model", inputPorts, outputPorts });
    }
}
