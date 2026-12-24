import { buildPlugin } from "@infinite-canvas/plugin-sdk/build";
await buildPlugin(import.meta.url, {
    publicDir: new URL("../../packages/workbench/public/plugins/", import.meta.url),
    esbuild: { define: { WAYVIA_CLOUD: String(process.argv.includes("--wayvia")) } },
});
