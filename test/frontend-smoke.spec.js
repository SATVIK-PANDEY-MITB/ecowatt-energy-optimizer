const fs = require("node:fs");
const { test, expect } = require("@playwright/test");
const { default: AxeBuilder } = require("@axe-core/playwright");

const VIEWS = ["dashboard", "appliances", "usage", "forecast", "reports", "alerts", "settings"];
const heading = page => page.getByRole("heading", { level: 1 });

let problems;
test.beforeEach(({ page }) => {
  problems = [];
  page.on("pageerror", err => problems.push(String(err)));
  page.on("console", message => { if (message.type() === "error") problems.push(message.text()); });
});
test.afterEach(() => {
  expect(problems, "browser errors").toEqual([]);
});

async function startGuest(page, sample) {
  await page.goto("/");
  await page.getByRole("button", { name: sample ? "Explore with sample data" : "Start empty as guest" }).click();
  await expect(heading(page)).toHaveText("Dashboard");
}

async function open(page, name) {
  await page.goto(`/#/${name}`);
  await expect(page.locator(`.view[data-view="${name}"] h1`)).toBeVisible();
}

test("a new user can register, log usage, correct it and see the bill", async ({ page }) => {
  const email = `journey-${Date.now()}@example.com`;
  await page.goto("/");
  await page.getByRole("button", { name: "Create account" }).first().click();
  await page.getByLabel("Name").fill("Journey");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("Password123!");
  await page.locator("form").getByRole("button", { name: "Create account" }).click();

  await page.getByRole("button", { name: "Add appliance" }).click();
  await page.getByLabel("Name").fill("<b>Heater</b>");
  await page.getByLabel("Power (W)").fill("2000");
  await page.getByLabel("Category").selectOption("Heating");
  await page.getByRole("dialog").getByRole("button", { name: "Add appliance" }).click();

  await page.getByRole("button", { name: "Log usage" }).click();
  await page.getByLabel("Hours used").fill("5");
  await page.getByRole("dialog").getByRole("button", { name: "Log usage" }).click();
  await expect(page.getByText("10 units used")).toBeVisible();
  await expect(page.locator(".stat").first()).toContainText("₹50");

  await open(page, "usage");
  await expect(page.getByRole("cell", { name: "<b>Heater</b>", exact: true })).toBeVisible();
  await page.getByRole("button", { name: /^Edit/ }).click();
  await page.getByLabel("Hours used").fill("2.5");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("cell", { name: "2.5", exact: true })).toBeVisible();
  await page.getByRole("button", { name: /^Delete/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("No usage yet")).toBeVisible();

  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("Password123!");
  await page.locator("form").getByRole("button", { name: "Sign in" }).click();
  await expect(heading(page)).toHaveText("Dashboard");
});

test("a wrong password shows an error in the form", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Email").fill("nobody@example.com");
  await page.getByLabel("Password").fill("wrong-password");
  await page.locator("form").getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toHaveText("Email or password is incorrect");
  await expect(page.getByLabel("Email")).toHaveValue("nobody@example.com");
  // Chromium logs every 401 response; this one is expected.
  problems = problems.filter(text => !text.includes("401"));
});

test("a guest can manage the sample workspace, then keep it as an account", async ({ page }) => {
  await startGuest(page, true);
  await expect(page.getByText("simulated, not readings from a home")).toBeVisible();

  await open(page, "settings");
  await page.getByLabel(/Monthly budget/).fill("100");
  await page.getByRole("button", { name: "Save budget" }).click();
  await expect(page.getByText("Budget saved")).toBeVisible();

  await open(page, "alerts");
  await expect(page.getByText(/is over your INR 100 budget/).first()).toBeVisible();
  await page.getByRole("button", { name: "Mark all read" }).click();
  await expect(page.getByRole("button", { name: "Mark all read" })).toBeHidden();
  await page.getByRole("button", { name: "Clear read" }).click();
  await expect(page.getByText("No alerts", { exact: true })).toBeVisible();

  await open(page, "settings");
  await page.getByLabel("Email").fill(`kept-${Date.now()}@example.com`);
  await page.getByLabel("Password").fill("Password123!");
  await page.getByRole("button", { name: "Create account" }).last().click();
  await expect(heading(page)).toHaveText("Dashboard");
  await expect(page.getByText(/This workspace is deleted/)).toHaveCount(0);

  await page.getByRole("button", { name: "Remove sample data" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove" }).click();
  await expect(page.getByText("Start with one appliance")).toBeVisible();
});

test("appliances can be searched, edited and deleted", async ({ page }) => {
  await startGuest(page, true);
  await open(page, "appliances");
  await page.getByLabel("Search").fill("kitchen");
  await expect(page.locator(".appliances li")).toHaveCount(1);
  await page.getByRole("button", { name: "Edit Refrigerator" }).click();
  await page.getByLabel("Name").fill("Fridge");
  await page.getByRole("button", { name: "Save changes" }).click();
  await page.getByRole("button", { name: "Delete Fridge" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await expect(page.locator(".appliances li")).toHaveCount(5);
});

test("forecast tools respond, and charts can be read by keyboard", async ({ page }) => {
  await startGuest(page, true);
  await open(page, "forecast");
  await expect(page.getByText(/less on a 30-day bill/)).toHaveCount(1);
  await page.getByLabel(/Change in total use/).fill("20");
  await expect(page.getByText(/more on a 30-day bill/)).toBeVisible();
  await page.getByLabel("Change in hours per day").fill("-2");
  await page.getByRole("button", { name: "Compare" }).click();
  await expect(page.getByText(/less on a 30-day bill/)).toBeVisible();

  await page.getByLabel("Appliance", { exact: true }).selectOption({ label: "LED lights" });
  await page.getByLabel("Change in hours per day").fill("-24");
  await page.getByRole("button", { name: "Compare" }).click();
  await expect(page.getByText(/LED lights runs about .* so this removes all of it/)).toBeVisible();

  await page.locator(".chart-stage").focus();
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator(".chart-tip")).toContainText("units");
  await page.getByLabel("Look ahead").selectOption("7");
  await expect(page.getByText("Next 7 days")).toBeVisible();
});

test("tips change with the budget and the entries", async ({ page }) => {
  await startGuest(page, true);
  const tips = page.locator(".card", { has: page.getByRole("heading", { name: "Tips" }) }).locator("li");
  await expect(tips.filter({ hasText: /Bedroom AC used \d+% of your units/ })).toBeVisible();
  await open(page, "settings");
  await page.getByLabel(/Monthly budget/).fill("1");
  await page.getByRole("button", { name: "Save budget" }).click();
  await open(page, "dashboard");
  // On the 1st the month has no sample entries yet, so there is no budget tip.
  if (new Date().getDate() > 1) await expect(tips.first()).toContainText("over your ₹1 budget");

  await page.getByRole("button", { name: "Remove sample data" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove" }).click();
  await expect(page.getByText("Start with one appliance")).toBeVisible();
});

test("reports and logs download, and digests run", async ({ page }) => {
  await startGuest(page, true);
  await open(page, "reports");
  for (const [name, start] of [["Download PDF", "%PDF-"], ["Download CSV", "name,category"]]) {
    // Early in a month the current month may still be empty.
    const [file] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name }).click({ timeout: 3000 }).catch(async () => {
        await page.getByLabel("Month").selectOption({ index: 1 });
        await page.getByRole("button", { name }).click();
      })
    ]);
    expect(file.suggestedFilename()).toMatch(/^ecowatt-report-\d{4}-\d{2}\.(pdf|csv)$/);
    expect(fs.readFileSync(await file.path(), "latin1").startsWith(start)).toBe(true);
  }

  await open(page, "alerts");
  await expect(page.getByText("Simulated. Nothing is sent.", { exact: true })).toHaveCount(2);
  await page.getByLabel("Email webhook").check();
  await page.getByLabel("Create a digest on a schedule").check();
  await page.getByRole("button", { name: "Save schedule" }).click();
  await expect(page.getByText(/Next digest:/)).toBeVisible();
  await page.getByRole("button", { name: "Run now" }).click();
  await expect(page.getByText("Simulated", { exact: true })).toBeVisible();
});

const SIZES = [["phone", 360, 740], ["tablet", 820, 1180], ["desktop", 1440, 900]];
for (const [size, width, height] of SIZES) {
  for (const theme of ["light", "dark"]) {
    test(`every page fits a ${size} screen and passes accessibility checks in ${theme} mode`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ reducedMotion: "reduce", colorScheme: theme });
      const check = async label => {
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, `${label} overflow`).toBeLessThanOrEqual(0);
        const clipped = await page.evaluate(() => [...document.querySelectorAll(".table-wrap")]
          .filter(node => node.scrollWidth > node.clientWidth).length);
        expect(clipped, `${label} tables that need sideways scrolling`).toBe(0);
        const { violations } = await new AxeBuilder({ page }).options({ resultTypes: ["violations"] }).analyze();
        expect(violations.map(item => `${item.id}: ${item.nodes[0].target} ${item.nodes[0].failureSummary}`), label).toEqual([]);
      };
      await page.goto("/");
      await expect(heading(page)).toBeVisible();
      await check("welcome");
      await startGuest(page, true);
      for (const view of VIEWS) {
        await open(page, view);
        await check(view);
      }
    });
  }
}

test("the phone menu opens, navigates and closes", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await startGuest(page, true);
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("link", { name: "Reports" }).click();
  await expect(heading(page)).toHaveText("Reports");
  await expect(page.locator("#sidebar")).toBeHidden();
});

test("the installed app opens offline and recovers", async ({ page, context }) => {
  await startGuest(page, true);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(() => page.evaluate(async () => (await (await caches.open("ecowatt-shell-v3")).keys()).length)).toBe(20);
  const icons = await page.evaluate(async () => {
    const manifest = await (await fetch("/manifest.json")).json();
    return Promise.all(manifest.icons.map(async icon => (await fetch(icon.src)).status));
  });
  expect(icons).toEqual([200, 200, 200]);

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByText("Can't reach the EcoWatt server")).toBeVisible();
  await context.setOffline(false);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(heading(page)).toHaveText("Dashboard");
  // Failed requests while offline are expected.
  problems = problems.filter(text => !text.includes("ERR_INTERNET_DISCONNECTED"));
});

test("an expired session returns to sign in", async ({ page }) => {
  await startGuest(page, false);
  await page.evaluate(() => localStorage.setItem("ecowattToken", "expired"));
  await page.reload();
  await expect(page.getByRole("button", { name: "Explore with sample data" })).toBeVisible();
  await expect(page.getByText(/session has expired/)).toBeVisible();
  problems = problems.filter(text => !text.includes("401"));
});
