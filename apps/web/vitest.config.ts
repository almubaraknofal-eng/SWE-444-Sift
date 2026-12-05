import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Unit tests for apps/web. The root `pnpm test` (and CI) runs every package's own test script (SFT-76).
export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL(".", import.meta.url)) },
  },
  oxc: {
    jsx: { runtime: "automatic" },
  },
  test: {
    environment: "node",
    // Auth.js uses Next.js extensionless imports; let Vite resolve them as Next does.
    server: { deps: { inline: ["next-auth"] } },
    include: ["**/*.test.{ts,tsx,mjs}"],
    exclude: ["node_modules/**", ".next/**"],
  },
});
