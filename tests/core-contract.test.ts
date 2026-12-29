/**
 * Checks that the model depends only on the graph entry point and Quantia.
 * A transfer must still target the contact LINK and its pressure attribute after cloning.
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import {
    Graph, GraphAtt, GraphClass, GraphLink, GraphNode, GraphOLink, checkInstance, checkSchema, cloneable,
} from "@cyanmycelium/graph-core/graph";

test("the model uses the graph-only entry without a scheduler or plugin", () => {
    const root = fileURLToPath(new URL("../src/model/", import.meta.url));
    const packages = new Set<string>();
    for (const file of readdirSync(root, { recursive: true, encoding: "utf8" }).filter(name => name.endsWith(".ts"))) {
        const source = readFileSync(join(root, file), "utf8");
        for (const match of source.matchAll(/\b(?:from\s+|import\s*\(?\s*)["']([^"']+)["']/g)) {
            const specifier = match[1]!;
            if (specifier.startsWith(".")) {
                const target = resolve(root, dirname(file), specifier);
                expect(relative(root, target), file + " imports " + specifier).not.toMatch(/^\.\./);
            } else {
                packages.add(specifier);
            }
        }
    }
    expect([...packages].sort()).toEqual(["@cyanmycelium/graph-core/graph", "@spacexr/quantia"]);
});

test("a transfer can target a typed contact with its own pressure, even after cloning", () => {
    const bodyType = new GraphClass();
    const surfaceType = new GraphClass();
    const lawType = new GraphClass();
    const contactType = new GraphLink(bodyType, surfaceType);
    const pressure = new GraphAtt(contactType);
    pressure.metadata = { name: "pressure" };
    pressure.required = true;
    const transferType = new GraphLink(lawType, contactType);
    expect(checkSchema(contactType)).toEqual([]);
    expect(pressure.owner).toBe(transferType.fin);

    class Contact extends GraphOLink {
        public pressure?: number;
    }
    cloneable(Contact.prototype, "pressure");
    const body = new GraphNode(null, null, bodyType);
    const surface = new GraphNode(null, null, surfaceType);
    const law = new GraphNode(null, null, lawType);
    const contact = new Contact(body, surface, contactType);
    expect(checkInstance(contact)).toContain("pressure is required");
    contact.pressure = 1500;
    const transfer = new GraphOLink(law, contact, transferType);
    expect(checkInstance(contact)).toEqual([]);
    expect(checkInstance(transfer)).toEqual([]);
    expect(contact.opsc()).toEqual([transfer]);
    expect(body.opsc()).toHaveLength(0);
    expect(surface.opsc()).toEqual([contact]);

    // Visit the referring link before its target to exercise the two-pass clone.
    const copy = new Graph([body, surface, law], [transfer, contact]).clone();
    const clonedContact = copy.links[1]!;
    const clonedTransfer = copy.links[0]!;
    expect(clonedContact).not.toBe(contact);
    expect(clonedContact.class).toBe(contactType);
    expect(clonedContact).toHaveProperty("pressure", 1500);
    expect(clonedTransfer.ofin).toBe(clonedContact);
    expect(clonedContact.oini).toBe(copy.nodes[0]);
    expect(clonedContact.ofin).toBe(copy.nodes[1]);
    clonedContact.dispose();
    expect(clonedTransfer.ofin).toBeNull();
    expect(copy.nodes[0]!.onsc()).toHaveLength(0);
    expect(copy.nodes[1]!.opsc()).toHaveLength(0);
    expect(transfer.ofin).toBe(contact);
    expect(contact.oini).toBe(body);
    expect(contact.ofin).toBe(surface);
});
