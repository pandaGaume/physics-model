/**
 * Optional browser entry. Studio supplies the editor decorators and both registries.
 * Jobs load the ESM plugin directly without evaluating any browser code.
 */
import {
    BodyProbe, ContactProbe, FieldSample, LoadSource, registerPhysicsModel, SimulationNode, StepSource,
    type IPhysicsEditors, type IPhysicsHost,
} from "../src/plugin/index.js";

type Factory = (host: HTMLElement, data: object, key?: string, options?: unknown, editable?: boolean) => { dispose(): void };
interface IContext extends IPhysicsHost {
    editors: { register(kind: string, factory: Factory): void };
}
interface IStudioCore {
    editable(kind: string): (prototype: object, key: string) => void;
    viewable(kind: string): (prototype: object, key: string) => void;
    ONTOLOGY: { register(type: { id: string; isBindingRelation: boolean }): void };
}

// Arrays and structured parameters must stay JSON values through a save/load cycle.
const jsonEditor: Factory = (host, data, key, _options, editable = true) => {
    if (!key) throw new Error("Missing field name");
    const input = document.createElement("textarea");
    input.rows = 4;
    input.style.width = "100%";
    input.setAttribute("aria-label", key);
    input.value = JSON.stringify(Reflect.get(data, key), null, 2) ?? "";
    input.readOnly = !editable;
    if (editable) input.onchange = () => {
        try {
            const value = input.value.trim() ? JSON.parse(input.value) : undefined;
            Reflect.set(data, key, value);
            input.setCustomValidity("");
        } catch (error) {
            input.setCustomValidity(String(error));
            input.reportValidity();
        }
    };
    host.appendChild(input);
    return { dispose() { input.onchange = null; input.remove(); } };
};

// Poll only while a field is visible. The simulation does not push UI events per substep.
const reading: Factory = (host, data, key) => {
    if (!key) throw new Error("Missing field name");
    const output = document.createElement("pre");
    output.style.cssText = "white-space:pre-wrap;overflow-wrap:anywhere;margin:0";
    output.setAttribute("aria-label", key);
    function refresh(): void {
        const value = Reflect.get(data, key!);
        const text = value === undefined ? "" : JSON.stringify(value, null, 2);
        if (output.textContent !== text) output.textContent = text;
    }
    host.appendChild(output);
    refresh();
    const timer = window.setInterval(refresh, 150);
    return { dispose() { window.clearInterval(timer); output.remove(); } };
};

let runtimeDecorated = false;

/** Register the model only when the host explicitly loads this bundle. */
export function activate(ctx: IContext): void {
    const core = (globalThis as typeof globalThis & { SpikypandaCore: IStudioCore }).SpikypandaCore;
    ctx.editors.register("physics.json", jsonEditor);
    ctx.editors.register("physics.reading", reading);
    const editors: IPhysicsEditors = {
        relation(id) { core.ONTOLOGY.register({ id, isBindingRelation: true }); },
        field(prototype, key, kind, readOnly) {
            const editor = kind === "array" || kind === "object" || kind === "fieldValue" ? "physics.json" :
                kind === "integer" ? "int" : kind === "resource" ? "string" : kind;
            (readOnly ? core.viewable("physics.reading") : core.editable(editor))(prototype, key);
        },
    };
    if (!runtimeDecorated) {
        decorateRuntime(editors);
        runtimeDecorated = true;
    }
    registerPhysicsModel(ctx, { editors });
}

function decorateRuntime(editors: IPhysicsEditors): void {
    const register = (prototype: object, fields: Record<string, Parameters<IPhysicsEditors["field"]>[2]>, results: string[]) => {
        for (const [name, kind] of Object.entries(fields)) editors.field(prototype, name, kind, false);
        for (const name of results) editors.field(prototype, name, "object", true);
    };
    register(StepSource.prototype, { stepDuration: "number" }, []);
    register(LoadSource.prototype, { bodyId: "string", force: "array", torque: "array" }, []);
    register(SimulationNode.prototype, { systemId: "string" }, ["revision", "clockSeconds", "report"]);
    register(BodyProbe.prototype, { bodyId: "string" }, ["position", "velocity", "height", "verticalVelocity"]);
    register(FieldSample.prototype, {
        fieldId: "string", ownerId: "string", role: "string", component: "integer", position: "array",
    }, ["value"]);
    register(ContactProbe.prototype, { bodyId: "string", supportId: "string" }, ["count", "contacts", "pressure", "normalForce"]);
}
