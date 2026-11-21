import { defineConfig } from "vitest/config"

// The engine tests run in Node; the server tests run inside the Workers runtime (see apps/server/vitest.config.ts).
export default defineConfig({
  test: {
    projects: [{ test: { name: "engine", include: ["packages/*/test/**/*.test.ts"] } }, "apps/server"],
  },
})
