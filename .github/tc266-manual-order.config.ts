import { defineConfig } from "@playwright/test"

export default defineConfig({
  testDir: ".",
  testMatch: "tc266-manual-order.spec.js",
  globalSetup: "../tests/e2e/global-setup.ts",
  outputDir: process.env.HOME + "/run-output",
  reporter: "list",
  workers: 1,
  retries: 0,
  timeout: 60000,
  preserveOutput: "never",
  use: { screenshot: "off", trace: "off", video: "off" },
})
