/**
 * Compares the bundled MCP profiles with the directory loader and reads them through a local MCP client.
 * Independent hosts may edit their own wording without changing any other host or schema.
 */
import { fileURLToPath } from "node:url";
import {
    GRAMMAR_PHRASES_URI, LoopbackTransport, McpClient, McpGrammarBehavior, McpGrammarStore, McpServerBuilder,
} from "@cyanmycelium/mcp-core";
import { loadGrammarDirectory } from "@cyanmycelium/mcp-core/node";
import { expect, test } from "vitest";
import { createPhysicsGrammars } from "../src/grammars.js";
import { createPhysicsSchema } from "../src/model/index.js";

test("the bundled profiles match the MCP directory and the English reference phrases", () => {
    const root = fileURLToPath(new URL("../src/model/grammars/", import.meta.url));
    const loaded = loadGrammarDirectory(root, { referenceLocale: "en" });
    const profiles = createPhysicsGrammars();
    expect(loaded.problems).toEqual([]);
    expect([...loaded.grammars.keys()]).toEqual(["default:en", "default:fr"]);
    expect([...profiles.keys()]).toEqual([...loaded.grammars.keys()]);
    for (const [key, grammar] of profiles) {
        expect(grammar.toJSON()).toEqual(loaded.grammars.get(key)!.toJSON());
    }
});

test("an MCP host can adjust its own wording without affecting another host or the physical catalogue", () => {
    const local = createPhysicsGrammars().get("default:en")!;
    const id = "physics.contact.pressure";
    const original = local.getPhrase(id + ".instructions");
    local.setPhrase(id + ".instructions", "Local wording");
    expect(createPhysicsGrammars().get("default:en")!.getPhrase(id + ".instructions")).toBe(original);
    expect(createPhysicsSchema().definition(id)!.metadata!.grammar!.instructions).toBe(original);
});

test.each([
    [undefined, "default:en"], ["en-GB", "default:en"], ["fr", "default:fr"],
    ["fr-CA", "default:fr"], ["es", "default:en"],
] as const)("an agent reads the physics phrases for locale %s", async (locale, key) => {
    const [host, peer] = LoopbackTransport.createPair();
    const profiles = createPhysicsGrammars();
    const server = new McpServerBuilder()
        .withName("physics-test")
        .withTransport(host)
        .register(new McpGrammarBehavior(new McpGrammarStore()))
        .withGrammars(profiles)
        .withGrammarResolver({ localeSource: () => locale })
        .build();
    const client = new McpClient({ name: "test-agent", version: "1" }, peer);
    await server.start();
    try {
        const info = await client.connect();
        expect(info.capabilities.resources).toBeDefined();
        expect((await client.listResources()).map(resource => resource.uri)).toContain(GRAMMAR_PHRASES_URI);
        const resource = await client.readResource(GRAMMAR_PHRASES_URI);
        expect(resource.mimeType).toBe("application/json");
        expect(JSON.parse(resource.text!)).toEqual({ grammar: key, phrases: profiles.get(key)!.getPhrases() });
    } finally {
        client.disconnect();
        await server.stop();
    }
});
