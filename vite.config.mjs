import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

export default defineConfig({
  worker: {format:"es"},
  server: {
    fs: { allow: [".", fileURLToPath(new URL("../ncg2dlut_wat/dist", import.meta.url)),
      fileURLToPath(new URL("../ncg2dlut_vcs/index.ts", import.meta.url)),
      ...["bundle.ts","import.ts","integrate.ts","pkg"].map(path =>
        fileURLToPath(new URL("../ncg2dlut_vcs/" + path, import.meta.url)))] },
  },
});
