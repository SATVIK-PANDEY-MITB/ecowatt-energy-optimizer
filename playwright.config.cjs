const { defineConfig, devices } = require("@playwright/test");

const PORT = 4173;

module.exports = defineConfig({
  testDir: "./test",
  testMatch: "**/*.spec.js",
  timeout: 30000,
  workers: 4,
  fullyParallel: true,
  use: {
    baseURL: `http://localhost:${PORT}`,
    screenshot: "only-on-failure"
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  // Always a fresh server with an in-memory database, never a running one.
  webServer: {
    command: "node server.js",
    url: `http://localhost:${PORT}/ready`,
    reuseExistingServer: false,
    env: { PORT: String(PORT), DATABASE_PATH: ":memory:", LOG_REQUESTS: "false" }
  }
});
