import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

export default defineConfig({
  server: {
    fs: { allow: [".", fileURLToPath(new URL("../ncg2dlut_wat/dist", import.meta.url))] },
  },
});
