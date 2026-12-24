import { api } from "../api.js";
import { barList, meter, timeChart } from "../charts.js";
import { button, card, emptyState, h, icon, longDay, money, monthName, pageHeader, percent, shortDay, units, unitsText } from "../ui.js";
import { usageDialog } from "./usage.js";
import { applianceDialog } from "./appliances.js";

let trendDays = 30;
let breakdownBy = "breakdown";

const stat = (label, value, note, ...extra) =>
  h("div", { class: "stat" }, h("dt", {}, label), h("dd", {}, h("strong", {}, value), note && h("span", {}, note)), extra);

function segmented(options, current, onChange, label) {
  const group = h("div", { class: "segmented", role: "group", "aria-label": label }, options.map(([value, text]) =>
    h("button", { type: "button", "aria-pressed": String(value === current), onClick: event => {
      group.querySelectorAll("button").forEach(item => item.setAttribute("aria-pressed", String(item === event.currentTarget)));
      onChange(value);
    } }, text)));
  return group;
}

export async function render(context) {
  const [status, appliances, sustainability, trend] = await Promise.all([
    api.get("/calculate"), api.get("/appliances"), api.get("/sustainability"), api.get("/usage-trend?days=30")
  ]);
  const month = monthName(status.month);

  if (!appliances.length) {
    return [
      pageHeader("Dashboard", month),
      h("section", { class: "card" }, emptyState("Start with one appliance",
        "Add an appliance and its power in watts, then log the hours it runs.",
        button("Add appliance", { variant: "primary", iconName: "plus", onClick: () => applianceDialog(context) }),
        button("Load sample data", { onClick: async () => { await api.post("/sample-data"); await context.changed("Sample data added"); } })))
    ];
  }

  const over = status.predictedCost > status.budget;
  const near = !over && status.predictedCost > status.budget * 0.85;
  const state = over ? "danger" : near ? "warning" : "good";
  const budgetText = over
    ? `Projected to go ${money(-status.budgetDelta)} over budget`
    : near ? `Close to budget, with ${money(status.budgetDelta)} to spare` : `On track, with ${money(status.budgetDelta)} to spare`;

  const hero = h("section", { class: "card hero" },
    h("div", {},
      h("h2", {}, "Projected bill this month"),
      h("p", { class: "hero-value" }, money(status.predictedCost)),
      h("p", { class: `status status-${state}` }, icon(state === "good" ? "check" : "warning"), budgetText),
      meter({ label: "Projected bill as a share of budget", value: status.predictedCost, max: status.budget, state }),
      h("p", { class: "muted" }, `Budget ${money(status.budget)}. `, h("a", { href: "#/settings" }, "Change budget"))),
    h("dl", { class: "stats" },
      stat("Cost so far", money(status.cost), `${unitsText(status.totalUnits)} used`),
      stat("Daily average", unitsText(status.averageDailyUnits), "Days with entries, last 30 days"),
      stat("Highest use", status.topAppliance || "None yet",
        status.topAppliance ? `${percent((status.breakdown[status.topAppliance] / status.totalUnits) * 100).replace("+", "")} of this month` : "No usage this month"),
      stat("CO₂ estimate", `${units(sustainability.co2Kg, 0)} kg`, `At ${sustainability.emissionFactorKgPerUnit} kg per unit`)));

  const trendSlot = h("div", {});
  const drawTrend = days => {
    trendDays = days;
    trendSlot.replaceChildren(timeChart({
      title: `Daily usage, last ${days} days`,
      rows: trend.trend.slice(-days).map(row => ({ label: shortDay(row.day), longLabel: longDay(row.day), value: row.tracked ? row.units : null }))
    }));
  };
  drawTrend(trendDays);

  const breakdownSlot = h("div", {});
  const drawBreakdown = key => {
    breakdownBy = key;
    const rows = Object.entries(status[key]).map(([name, value]) => ({ name, value }));
    const shown = rows.length > 8
      ? [...rows.slice(0, 7), { name: `Other (${rows.length - 7})`, value: rows.slice(7).reduce((sum, row) => sum + row.value, 0) }]
      : rows;
    breakdownSlot.replaceChildren(rows.length ? barList(shown, unitsText)
      : emptyState("Nothing logged this month", "Log usage to see where your units go."));
  };
  drawBreakdown(breakdownBy);

  return [
    pageHeader("Dashboard", month, button("Log usage", { variant: "primary", iconName: "plus", onClick: () => usageDialog(context, { appliances }) })),
    hero,
    h("div", { class: "grid-2" },
      card("Daily usage", { text: "Units (kWh) per day", actions: segmented([[7, "7 days"], [30, "30 days"]], trendDays, drawTrend, "Period") },
        trend.trend.some(row => row.tracked) ? trendSlot : emptyState("No usage in the last 30 days", "Entries appear here once you log them.")),
      card("Where it goes", { text: "Units this month", actions: segmented([["breakdown", "Appliance"], ["categoryBreakdown", "Category"]], breakdownBy, drawBreakdown, "Group by") }, breakdownSlot)),
    h("div", { class: "grid-2" },
      card("Unusual days", { text: "Above 1.5 times your typical day, last 30 days" },
        status.anomalies.length
          ? h("ul", { class: "list" }, status.anomalies.slice(0, 5).map(row =>
              h("li", {}, h("span", {}, longDay(row.day)), h("span", { class: "list-value" }, `${unitsText(row.units)}, typical ${units(row.baseline)}`))))
          : h("p", { class: "muted" }, "None found. At least 5 days of entries are needed.")),
      card("Tips", { text: status.generalTips.length < status.recommendedTips.length ? "Worked out from your entries" : "General advice until you log usage" },
        h("ul", { class: "list" }, status.recommendedTips.map(tip => h("li", {}, status.generalTips.includes(tip) ? `General tip: ${tip}` : tip)))))
  ];
}
