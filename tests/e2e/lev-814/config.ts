import { defineConfig } from "@playwright/test"

export default defineConfig({
  testDir: "../specs/lev-814",
  testMatch: "menu.device.ts",
  globalSetup: "./setup.ts",
  workers: 1,
  retries: 0,
  repeatEach: 1,
  timeout: 420_000,
  forbidOnly: true,
  reporter: "list",
  expect: { timeout: 10_000 },
  use: { actionTimeout: 15_000 },
})
