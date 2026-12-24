import { api } from "../api.js";
import { barList, timeChart } from "../charts.js";
import { button, card, emptyState, field, form, h, icon, longDay, money, pageHeader, percent, shortDay, units, unitsText } from "../ui.js";
import { usageDialog } from "./usage.js";

let horizon = 30;
const RISK = {
  low: ["good", "check", "Likely within budget"],
  medium: ["warning", "warning", "Close to budget"],
  high: ["danger", "warning", "Likely over budget"]
};

const comparison = (before, after) => {
  const difference = after - before;
  return h("div", {},
    barList([{ name: "Current pattern", value: before }, { name: "With this change", value: after }], money),
    h("p", { class: "result" }, Math.round(difference) === 0 ? "No real change to a 30-day bill."
      : `${money(Math.abs(difference))} ${difference < 0 ? "less" : "more"} on a 30-day bill.`));
};

export async function render(context) {
  const [forecast, explanation, savings, profile, appliances] = await Promise.all([
    api.get(`/forecast-advanced?days=${horizon}`), api.get("/forecast-explanation"), api.get("/forecast-savings-plan"),
    api.get("/forecast-weekday-profile"), api.get("/appliances")
  ]);

  const horizonField = field("Look ahead", "horizon", { options: [[7, "7 days"], [30, "30 days"], [60, "60 days"], [90, "90 days"]], value: horizon });
  horizonField.classList.add("field-inline");
  horizonField.addEventListener("change", event => { horizon = Number(event.target.value); context.refresh(); });

  if (!forecast.trackedDays) {
    return [pageHeader("Forecast", "Based on your last 4 weeks of entries."),
      h("section", { class: "card" }, emptyState("Nothing to forecast yet", "Log usage for a few days. A week or more gives a useful forecast.",
        appliances.length ? button("Log usage", { variant: "primary", onClick: () => usageDialog(context, { appliances }) })
          : button("Go to appliances", { variant: "primary", onClick: () => context.go("appliances") })))];
  }

  const [tone, riskIcon, riskLabel] = RISK[forecast.risk];
  const onlyRising = forecast.risk === "medium" && forecast.monthlyCost <= forecast.budget * 0.85;
  const riskText = onlyRising ? "Within budget, but use is rising" : riskLabel;
  const summary = h("section", { class: "card hero" },
    h("div", {},
      h("h2", {}, "Next 30-day bill at this pace"),
      h("p", { class: "hero-value" }, money(forecast.monthlyCost)),
      h("p", { class: `status status-${tone}` }, icon(riskIcon), `${riskText} (${money(forecast.budget)})`)),
    h("dl", { class: "stats" },
      [["Expected use", unitsText(forecast.forecastUnits), `Next ${forecast.horizonDays} days`],
        ["Weekly change", percent(forecast.growthRate * 100), "Last 7 days against the 7 before"],
        ["Highest day ahead", shortDay(forecast.peakForecastDay), "By your weekday pattern"],
        ["History score", `${forecast.confidence} of 100`, `${forecast.trackedDays} of 28 days logged. A rule of thumb.`]]
        .map(([label, value, note]) => h("div", { class: "stat" }, h("dt", {}, label), h("dd", {}, h("strong", {}, value), h("span", {}, note))))));

  const whatIfResult = h("div", { "aria-live": "polite" });
  const output = h("output", {}, "−10%");
  const slider = h("input", { type: "range", id: "what-if", min: -50, max: 50, step: 5, value: -10, "aria-describedby": "what-if-hint" });
  let request = 0;
  const runWhatIf = async () => {
    request += 1;
    const id = request;
    output.textContent = percent(Number(slider.value));
    try {
      const data = await api.get(`/forecast-advanced/what-if?days=30&deltaPercent=${slider.value}`);
      if (id === request) whatIfResult.replaceChildren(comparison(data.baseline.monthlyCost, data.scenario.monthlyCost));
    } catch (err) {
      if (id === request) whatIfResult.replaceChildren(h("p", { class: "form-error" }, err.message));
    }
  };
  slider.addEventListener("input", () => { output.textContent = percent(Number(slider.value)); });
  slider.addEventListener("change", runWhatIf);
  runWhatIf();

  const simulationResult = h("div", { "aria-live": "polite" });
  const simulator = form({
    submitLabel: "Compare",
    onSubmit: async ({ appliance_id: id, hours }) => {
      const data = await api.get(`/simulate?per=day&appliance_id=${encodeURIComponent(id)}&hours=${encodeURIComponent(hours)}`);
      simulationResult.replaceChildren(comparison(data.currentCost, data.simulatedCost), data.capped
        ? h("p", { class: "hint" }, `${data.appliance.name} runs about ${units(data.currentHoursPerDay)} hours a day, so this removes all of it.`) : "");
    }
  },
  field("Appliance", "appliance_id", { options: appliances.map(item => [item.id, item.name]) }),
  field("Change in hours per day", "hours", { type: "number", inputmode: "decimal", value: -1, min: -24, max: 24, step: "any", required: true, hint: "Use a minus sign for fewer hours." }));

  return [
    pageHeader("Forecast", "Based on your last 4 weeks of entries.", horizonField),
    summary,
    card("Expected daily usage", { text: "Units (kWh) per day, from your weekday averages and recent trend" },
      timeChart({ title: "Expected daily usage", type: "line", rows: forecast.dailyForecast.map(row => ({ label: shortDay(row.day), longLabel: longDay(row.day), value: row.units })) })),
    h("div", { class: "grid-2" },
      card("If total use changes", {},
        h("div", { class: "field" }, h("label", { for: "what-if" }, "Change in total use ", output), slider,
          h("p", { class: "hint", id: "what-if-hint" }, "From 50% less to 50% more.")),
        whatIfResult),
      card("If one appliance runs differently", {}, simulator, simulationResult)),
    h("div", { class: "grid-2" },
      card("Where cuts pay most", { text: savings.note },
        savings.plan.length ? h("ul", { class: "list" }, savings.plan.map(row => h("li", {},
          h("span", {}, `Cut ${row.appliance} by ${row.suggestedReductionPercent}%${row.minutesPerDay ? ` (about ${row.minutesPerDay} min a day)` : ""}`),
          h("span", { class: "list-value" }, `Save about ${money(row.estimatedMonthlySavingsINR)}`))))
          : h("p", { class: "muted" }, "No usage in the last 30 days.")),
      card("Average by weekday", { text: "Units (kWh), last 4 weeks" },
        barList(profile.profile.map(row => ({ name: row.weekdayName, value: row.units })), value => units(value)))),
    card("How this was worked out", {}, h("ul", { class: "list" }, explanation.reasons.map(reason => h("li", {}, reason))))
  ];
}
