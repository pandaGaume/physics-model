/** Exercise the exact optional Studio script on CPU, without a renderer or a Studio checkout. */
import { readFileSync } from "node:fs";
import { compileFunction } from "node:vm";
import * as core from "@cyanmycelium/graph-core";
import { expect, test } from "vitest";

test("the browser script uses the host graph, registers on demand and respects read-only fields", () => {
    const fields: string[] = [];
    const relations: string[] = [];
    const decorator = (kind: string) => (_prototype: object, key: string) => fields.push(kind + ":" + key);
    const SpikypandaCore = {
        ...core, editable: decorator, viewable: decorator,
        ONTOLOGY: { register({ id }: { id: string }) { relations.push(id); } },
    };
    const script = readFileSync(new URL("../dist/plugin/studio.js", import.meta.url), "utf8");
    const input = {
        style: {}, setAttribute() {}, remove() {}, setCustomValidity() {},
        readOnly: false, value: "", onchange: null as (() => void) | null,
    };
    const plugin = compileFunction(script + "\nreturn CyanPhysicsModel;", ["globalThis", "document"])(
        { SpikypandaCore }, { createElement: () => input },
    );
    expect(fields).toEqual([]);
    expect(relations).toEqual([]);
    type Editor = (host: object, data: object, key: string, options: unknown, editable: boolean) => { dispose(): void };
    const editors = new Map<string, Editor>();
    const activate = () => {
        const nodes = new core.NodeRegistry(), links = new core.LinkRegistry();
        plugin.activate({ nodes, links, editors: { register: (name: string, editor: Editor) => editors.set(name, editor) } });
        const body = nodes.create("Physics.Model:RigidBody", { mass: 2 });
        expect(body).toBeInstanceOf(core.GraphNode);
        expect(body).toHaveProperty("mass", 2);
        expect(body).not.toHaveProperty("fire");
        expect(links.resolve("physics.includes", "physics.includes")).toBe("Physics.Model:includes");
        expect(nodes.create("Physics.Model:simulation")).toBeInstanceOf(core.RuntimeNode);
    };
    activate();
    expect(relations).toHaveLength(26);
    expect(fields).toContain("number:mass");
    expect(fields).toContain("physics.reading:velocity");
    activate();
    expect(fields.filter(field => field === "number:stepDuration")).toHaveLength(1);
    const host = { appendChild() {} };
    const data = { force: [0, 0, 0] };
    const editor = editors.get("physics.json")!;
    const locked = editor(host, data, "force", undefined, false);
    expect(input.readOnly).toBe(true);
    expect(input.onchange).toBeNull();
    locked.dispose();
    const editable = editor(host, data, "force", undefined, true);
    expect(input.readOnly).toBe(false);
    input.value = "[0,0,2]";
    input.onchange!();
    expect(data.force).toEqual([0, 0, 2]);
    editable.dispose();
    expect(input.onchange).toBeNull();
});
