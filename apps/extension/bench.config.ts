import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "bench.spec.ts",
  workers: 1,
  timeout: 240_000,
  reporter: [["list"]],
  outputDir: "test-results",
});
