import { fileURLToPath } from "node:url"
import { defineConfig } from "vite"

// Files that go into the pre-bundled engine: its source and the rules data it imports.
const engineInputs = ["../../packages/engine/src", "../../docs/specs/data"].map((p) => fileURLToPath(new URL(p, import.meta.url)))

export default defineConfig({
  // Dev server only: Vite does not pre-bundle linked workspace packages by default, so the engine
  // would load as a chain of separate modules (index → hex/rules/map/game → rules-v1.json), one
  // network round trip per level. Pre-bundling serves it as one file. Production builds ignore this.
  optimizeDeps: { include: ["@game/engine"] },
  // Online matches in the dev server: the API and match sockets go to `wrangler dev` (apps/server).
  server: { proxy: { "/api": { target: "http://127.0.0.1:8787", ws: true } } },
  plugins: [
    {
      // Vite does not watch pre-bundled dependencies, so rebuild the bundle when an engine file changes.
      name: "rebundle-engine",
      apply: "serve",
      configureServer(server) {
        server.watcher.add(engineInputs)
        server.watcher.on("change", (file) => {
          if (engineInputs.some((dir) => file.startsWith(dir))) void server.restart(true)
        })
      },
    },
  ],
})
