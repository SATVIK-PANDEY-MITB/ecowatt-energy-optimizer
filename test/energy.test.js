const test = require("node:test");
const assert = require("node:assert");
const energy = require("../src/energy");
const { addDays, daysInMonth, isRealDay, dayKey } = require("../src/dates");
const { toCsv } = require("../src/csv");
const { buildSampleUsage } = require("../src/sample-data");

const slabs = [
  { min_units: 0, max_units: 100, rate: 5 },
  { min_units: 100, max_units: 200, rate: 7 },
  { min_units: 200, max_units: 100000, rate: 10 }
];
const today = "2026-04-20";
const history = (days, units) => Array.from({ length: days }, (_, i) => ({ day: addDays(today, i - days), units }));

test("slab cost charges each unit once, including at the slab edges", () => {
  assert.strictEqual(energy.computeSlabCost(0, slabs), 0);
  assert.strictEqual(energy.computeSlabCost(100, slabs), 500);
  assert.strictEqual(energy.computeSlabCost(101, slabs), 507);
  assert.strictEqual(energy.computeSlabCost(200, slabs), 1200);
  assert.strictEqual(energy.computeSlabCost(250, slabs), 1700);
  assert.strictEqual(energy.computeSlabCost(100001, slabs), 1200 + 99801 * 10);
});

test("month projection adds the daily average for the days that are left", () => {
  const result = energy.projectMonth(100, history(10, 5), today);
  assert.strictEqual(result.daysLeft, 10);
  assert.strictEqual(result.predictedUnits, 150);
});

test("averages leave out today when earlier days exist", () => {
  const daily = [...history(5, 10), { day: today, units: 1 }];
  assert.strictEqual(energy.averageDaily(daily, today), 10);
  assert.strictEqual(energy.averageDaily([{ day: today, units: 1 }], today), 1);
});

test("anomalies compare with the median and need five days", () => {
  const daily = history(10, 5);
  daily[4].units = 11;
  const found = energy.findAnomalies(daily, today);
  assert.deepStrictEqual(found.map(row => [row.day, row.severity]), [[daily[4].day, "high"]]);
  assert.deepStrictEqual(energy.findAnomalies(history(4, 5), today), []);
});

test("forecast is flat for steady use and prices any horizon as 30-day bills", () => {
  const input = { daily: history(28, 5), today, slabs, budget: 900 };
  const month = energy.buildForecast({ ...input, horizonDays: 30 });
  const quarter = energy.buildForecast({ ...input, horizonDays: 90 });
  assert.ok(Math.abs(month.forecastUnits - 150) < 1e-9);
  assert.ok(Math.abs(month.forecastCost - 850) < 1e-9);
  assert.ok(Math.abs(quarter.monthlyCost - 850) < 1e-9);
  assert.ok(Math.abs(quarter.forecastCost - 2550) < 1e-9);
  assert.strictEqual(month.growthRate, 0);
  assert.strictEqual(energy.forecastRisk(month), "medium");
});

test("forecast without history says so instead of predicting zero with confidence", () => {
  const empty = energy.buildForecast({ daily: [], today, horizonDays: 30, slabs, budget: 1000 });
  assert.strictEqual(empty.insufficientData, true);
  assert.strictEqual(empty.confidence, 0);
  assert.strictEqual(energy.forecastRisk(empty), "unknown");
});

test("savings are priced at the highest slab in use", () => {
  const [first] = energy.buildSavingsPlan({ applianceUnits: [{ name: "AC", units: 200 }, { name: "TV", units: 100 }], slabs });
  assert.strictEqual(first.savedUnits, 30);
  assert.strictEqual(first.estimatedMonthlySavingsINR, 300);
});

test("a budget converts back to the units it pays for", () => {
  for (const units of [0, 40, 100, 150, 320]) {
    assert.ok(Math.abs(energy.unitsForCost(energy.computeSlabCost(units, slabs), slabs) - units) < 1e-9);
  }
});

test("tips use the user's own figures and change with them", () => {
  const build = (status, applianceUnits) => energy.buildTips({
    status: { budget: 1000, daysLeft: 10, averageDailyUnits: 5, totalUnits: 50, cost: 100, predictedCost: 500, ...status },
    applianceUnits, daily: [], today, slabs
  });
  const [room, ac] = build({}, [{ name: "AC", power: 1000, units: 90 }, { name: "TV", power: 100, units: 10 }]);
  assert.match(room, /^You can use up to .* 10 days left .*₹1,000/);
  assert.match(ac, /^AC used 90% .*1 hour less a day saves about ₹\d+/);

  const [limit, heater] = build({ predictedCost: 1500 }, [{ name: "Heater", power: 2000, units: 6 }]);
  assert.match(limit, /^Keep to /);
  assert.match(heater, /^Heater used 100% .*Each extra hour costs about ₹/);
  assert.match(build({ cost: 1200 }, [])[0], /already costs ₹1,200/);
  assert.deepStrictEqual(build({ totalUnits: 0 }, []), []);
});

test("calendar helpers handle month ends and time zones", () => {
  assert.strictEqual(addDays("2028-02-28", 1), "2028-02-29");
  assert.strictEqual(daysInMonth("2026-02"), 28);
  assert.strictEqual(isRealDay("2026-02-30"), false);
  assert.strictEqual(dayKey("Asia/Kolkata", new Date("2026-04-05T20:00:00Z")), "2026-04-06");
});

test("CSV output quotes text and neutralizes spreadsheet formulas", () => {
  assert.strictEqual(toCsv(["a", "b"], [{ a: '=1+1 "x"', b: -5 }]), 'a,b\n"\'=1+1 ""x""","-5"');
});

test("sample data is repeatable and never runs longer than a day", () => {
  assert.deepStrictEqual(buildSampleUsage(today), buildSampleUsage(today));
  for (const appliance of buildSampleUsage(today)) {
    assert.ok(appliance.entries.length);
    assert.ok(appliance.entries.every(entry => entry.hours > 0 && entry.hours <= 24 && entry.day < today));
  }
});
