import { api } from "../api.js";
import { button, confirmDialog, dialog, emptyState, field, form, h, iconButton, longDay, pageHeader, plainDay, today, units } from "../ui.js";
import { applianceDialog } from "./appliances.js";

const PAGE = 50;
const LIMIT = 1000;
const filters = { start: "", end: "" };

export function usageDialog(context, { appliances = [], applianceId, entry } = {}) {
  dialog(entry ? `Edit ${entry.name}` : "Log usage", close => form({
    submitLabel: entry ? "Save changes" : "Log usage",
    onSubmit: async values => {
      if (entry) await api.put(`/usage/${entry.id}`, values);
      else await api.post("/add-usage", values);
      close();
      await context.changed(entry ? "Usage updated" : "Usage logged");
    }
  },
  entry ? null : field("Appliance", "appliance_id", {
    options: appliances.map(item => [item.id, `${item.name} (${item.power} W)`]), value: applianceId
  }),
  field("Hours used", "hours", { type: "number", inputmode: "decimal", value: entry?.hours, required: true, min: 0.01, max: 24, step: "any", autofocus: true, hint: "For example, 1.5 is an hour and a half." }),
  field("Date", "date", { type: "date", value: entry?.date || today(), required: true, max: today() })));
}

export async function render(context) {
  const query = new URLSearchParams({ limit: LIMIT });
  if (filters.start) query.set("start", filters.start);
  if (filters.end) query.set("end", filters.end);
  const [appliances, rows] = await Promise.all([api.get("/appliances"), api.get(`/usage-history?${query}`)]);

  const log = () => button("Log usage", { variant: "primary", iconName: "plus", onClick: () => usageDialog(context, { appliances }) });
  const header = pageHeader("Usage", "Hours logged per appliance. One unit is 1 kWh.", appliances.length ? log() : null);
  if (!appliances.length) {
    return [header, h("section", { class: "card" }, emptyState("Add an appliance first", "Usage is logged against an appliance.",
      button("Add appliance", { variant: "primary", iconName: "plus", onClick: () => applianceDialog(context) })))];
  }

  const filterForm = form({
    submitLabel: "Apply",
    variant: "secondary",
    className: "form-inline",
    onSubmit: async values => {
      if (values.start && values.end && values.start > values.end) throw new Error("Start date must be on or before the end date.");
      Object.assign(filters, values);
      await context.refresh();
    },
    extra: (filters.start || filters.end) && button("Clear", { onClick: async () => { Object.assign(filters, { start: "", end: "" }); await context.refresh(); } })
  },
  field("From", "start", { type: "date", value: filters.start }),
  field("To", "end", { type: "date", value: filters.end }));

  if (!rows.length) {
    const filtered = filters.start || filters.end;
    return [header, h("section", { class: "card" }, filtered ? filterForm : null,
      emptyState(filtered ? "No usage in these dates" : "No usage yet", filtered ? "Try a wider range." : "Log the hours an appliance ran today."))];
  }

  const body = h("tbody", {});
  const more = h("div", { class: "row" });
  let shown = 0;
  const showMore = () => {
    body.append(...rows.slice(shown, shown + PAGE).map(row => h("tr", {},
      h("td", { class: "nowrap" }, plainDay(row.date)),
      h("td", {}, row.name),
      h("td", { class: "wide-only" }, row.category),
      h("td", { class: "num" }, units(row.hours, 2)),
      h("td", { class: "num" }, units(row.units, 2)),
      h("td", { class: "actions" },
        iconButton(`Edit ${row.name} on ${row.date}`, "edit", () => usageDialog(context, { entry: row })),
        iconButton(`Delete ${row.name} on ${row.date}`, "trash", () => confirmDialog({
          title: "Delete this entry?",
          text: `${row.name}, ${units(row.hours, 2)} hours on ${longDay(row.date)}.`,
          confirmLabel: "Delete",
          onConfirm: async () => { await api.del(`/usage/${row.id}`); await context.changed("Usage deleted"); }
        }))))));
    shown = Math.min(shown + PAGE, rows.length);
    more.replaceChildren(
      h("p", { class: "muted" }, `Showing ${shown} of ${rows.length}${rows.length === LIMIT ? " most recent" : ""} entries`),
      ...(shown < rows.length ? [button("Show more", { onClick: showMore })] : []));
  };
  showMore();

  return [header, h("section", { class: "card" }, filterForm,
    h("div", { class: "table-wrap" }, h("table", {},
      h("caption", { class: "sr-only" }, "Usage entries"),
      h("thead", {}, h("tr", {}, ["Date", "Appliance"].map(text => h("th", { scope: "col" }, text)),
        h("th", { scope: "col", class: "wide-only" }, "Category"),
        ["Hours", "Units"].map(text => h("th", { scope: "col", class: "num" }, text)),
        h("th", { scope: "col" }, h("span", { class: "sr-only" }, "Actions")))),
      body)), more)];
}
