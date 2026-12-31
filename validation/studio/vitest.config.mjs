/**
 * Optional cross-host suite. Point GRAPH_STUDIO at the built Studio package under test.
 * The ordinary model and plugin checks need no Studio installation.
 */
import { resolve } from "node:path";
import { defineConfig } from "vitest/config";
import { createRequire } from "node:module";

if (!process.env.GRAPH_STUDIO) throw new Error("Set GRAPH_STUDIO to the Graph Studio package directory");
const studio = resolve(process.env.GRAPH_STUDIO).replaceAll("\\", "/");
const host = createRequire(resolve(studio, "package.json"));
export default defineConfig({
    resolve: {
        alias: [
            { find: "@studio", replacement: studio },
            { find: /^@cyanmycelium\/sim-core$/, replacement: resolve(studio, "../sim-core/dist/index.js").replaceAll("\\", "/") },
            { find: "@host/authoring", replacement: resolve(studio, "../graph-node-authoring/dist/index.js").replaceAll("\\", "/") },
            { find: "@host/metadata", replacement: host.resolve("reflect-metadata").replaceAll("\\", "/") },
        ],
    },
    test: { environment: "node", include: ["validation/studio/*.integration.ts"], testTimeout: 60000 },
});
