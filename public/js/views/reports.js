import { api } from "../api.js";
import { barList } from "../charts.js";
import { button, card, emptyState, field, h, money, monthName, pageHeader, toast, today, unitsText } from "../ui.js";

let selected = null;

function lastMonths(count) {
  const [year, month] = today().split("-").map(Number);
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(Date.UTC(year, month - 1 - index, 1));
    return date.toISOString().slice(0, 7);
  });
}

export async function render(context) {
  const months = lastMonths(24);
  if (!months.includes(selected)) [selected] = months;
  const month = selected;
  // The summary saves this month's snapshot, so the history is read after it.
  const summary = await api.get(`/monthly-summary?month=${month}`);
  const history = await api.get("/report-history?limit=24");

  const picker = field("Month", "month", { options: months.map(value => [value, monthName(value)]), value: month });
  picker.classList.add("field-inline");
  picker.addEventListener("change", event => { selected = event.target.value; context.refresh(); });

  const save = path => async () => toast(`Downloaded ${await api.download(path)}`);
  const over = summary.budgetDelta < 0;
  const categories = Object.entries(summary.categoryBreakdown).map(([name, value]) => ({ name, value }));

  return [
    pageHeader("Reports", "Monthly totals from your logged usage.", picker),
    card(monthName(month), {
      actions: summary.entryCount ? [
        button("PDF", { iconName: "download", onClick: save(`/report.pdf?month=${month}`), "aria-label": "Download PDF" }),
        button("CSV", { iconName: "download", onClick: save(`/report.csv?month=${month}`), "aria-label": "Download CSV" })
      ] : null
    }, summary.entryCount ? h("dl", { class: "stats stats-wide" },
      [["Energy used", unitsText(summary.totalUnits)], ["Estimated cost", money(summary.cost)], ["Budget", money(summary.budget)],
        [over ? "Over budget by" : "Budget left", money(Math.abs(summary.budgetDelta))], ["Highest use", summary.topAppliance]]
        .map(([label, value]) => h("div", { class: "stat" }, h("dt", {}, label), h("dd", {}, h("strong", {}, value)))))
      : emptyState("No usage in this month", "Choose another month, or log usage with a date in it.")),
    h("div", { class: "grid-2" },
      card("By category", { text: "Units this month" }, categories.length ? barList(categories, unitsText) : h("p", { class: "muted" }, "Nothing to show.")),
      card("Saved months", { text: "The totals when each month was last opened" },
        history.length ? h("div", { class: "table-wrap" }, h("table", {},
          h("caption", { class: "sr-only" }, "Saved monthly reports"),
          h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Month"), ["Units", "Cost", "Budget"].map(text => h("th", { scope: "col", class: "num" }, text)))),
          h("tbody", {}, history.map(row => h("tr", {}, h("td", {}, monthName(row.month)),
            h("td", { class: "num" }, Math.round(row.total_units)), h("td", { class: "num" }, money(row.cost)), h("td", { class: "num" }, money(row.budget)))))))
          : h("p", { class: "muted" }, "A month is saved here when you open it.")))
  ];
}
