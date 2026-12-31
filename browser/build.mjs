/** Bundle a standalone browser extension. Reuse Studio's constructors and registries. */
import { build } from "esbuild";

await build({
    entryPoints: ["browser/index.ts"],
    outfile: "dist/plugin/studio.js",
    format: "iife",
    globalName: "CyanPhysicsModel",
    platform: "browser",
    target: "es2022",
    bundle: true,
    plugins: [{
        name: "studio-core",
        setup(builder) {
            builder.onResolve({ filter: /^@cyanmycelium\/graph-core(\/graph)?$/ },
                () => ({ path: "core", namespace: "studio-core" }));
            builder.onLoad({ filter: /.*/, namespace: "studio-core" },
                () => ({ contents: "module.exports = globalThis.SpikypandaCore;", loader: "js" }));
        },
    }],
});
