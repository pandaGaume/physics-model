/**
 * Supplies the catalogue's wording to MCP hosts in the browser or on Node.
 * The separate entry point keeps MCP transport code out of the model and simulation entries.
 */
import { McpGrammar } from "@cyanmycelium/mcp-core";
import english from "./model/grammars/default/en.json" with { type: "json" };
import french from "./model/grammars/default/fr.json" with { type: "json" };

/**
 * Create independent default:en and default:fr profiles for McpServerBuilder.withGrammars().
 * The host selects a locale through its grammar resolver. The default fallback is English.
 */
export function createPhysicsGrammars(): Map<string, McpGrammar> {
    return new Map([
        ["default:en", McpGrammar.fromJSON(english)],
        ["default:fr", McpGrammar.fromJSON(french)],
    ]);
}
