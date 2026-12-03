import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  root: here("."),
  base: "./",
  build: {
    outDir: here("../../.output/fixture"),
    emptyOutDir: true,
    rollupOptions: { input: { index: here("index.html"), frame: here("frame.html") } },
  },
});
