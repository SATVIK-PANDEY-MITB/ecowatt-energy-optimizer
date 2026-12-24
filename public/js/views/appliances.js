import { api } from "../api.js";
import { button, confirmDialog, dialog, emptyState, field, form, h, iconButton, pageHeader } from "../ui.js";
import { usageDialog } from "./usage.js";

const CATEGORIES = ["Cooling", "Heating", "Kitchen", "Laundry", "Lighting", "Entertainment", "Office", "General"];

export function applianceDialog(context, appliance) {
  dialog(appliance ? "Edit appliance" : "Add appliance", close => {
    const known = appliance && !CATEGORIES.includes(appliance.category) ? [appliance.category, ...CATEGORIES] : CATEGORIES;
    return form({
      submitLabel: appliance ? "Save changes" : "Add appliance",
      onSubmit: async values => {
        if (appliance) await api.put(`/appliances/${appliance.id}`, values);
        else await api.post("/add-appliance", values);
        close();
        await context.changed(appliance ? "Appliance updated" : "Appliance added");
      }
    },
    field("Name", "name", { value: appliance?.name, required: true, maxlength: 80, autofocus: true }),
    field("Power (W)", "power", {
      type: "number", inputmode: "decimal", value: appliance?.power, required: true, min: 0.1, max: 100000, step: "any",
      hint: appliance ? "Changing this also recalculates past usage." : "Usually printed on the rating label."
    }),
    field("Category", "category", { options: known.map(name => [name, name]), value: appliance?.category || "General" }));
  });
}

export async function render(context) {
  const appliances = await api.get("/appliances");
  const add = () => button("Add appliance", { variant: "primary", iconName: "plus", onClick: () => applianceDialog(context) });
  const header = pageHeader("Appliances", "The devices whose hours you log.", appliances.length ? add() : null);
  if (!appliances.length) {
    return [header, h("section", { class: "card" }, emptyState("No appliances yet", "Add one with its power in watts to start logging.", add()))];
  }

  const list = h("ul", { class: "appliances" });
  const draw = (query = "") => {
    const term = query.trim().toLowerCase();
    const matches = appliances.filter(item => `${item.name} ${item.category}`.toLowerCase().includes(term));
    list.replaceChildren(...(matches.length ? matches.map(item => h("li", {},
      h("div", {}, h("strong", {}, item.name),
        h("span", { class: "muted" }, `${item.power.toLocaleString("en-IN")} W · ${item.category}${item.is_sample ? " · Sample" : ""}`)),
      h("div", { class: "row" },
        button("Log usage", { onClick: () => usageDialog(context, { appliances, applianceId: item.id }), "aria-label": `Log usage for ${item.name}` }),
        iconButton(`Edit ${item.name}`, "edit", () => applianceDialog(context, item)),
        iconButton(`Delete ${item.name}`, "trash", () => confirmDialog({
          title: `Delete ${item.name}?`,
          text: "This also deletes every usage entry logged for it.",
          confirmLabel: "Delete",
          onConfirm: async () => { await api.del(`/appliances/${item.id}`); await context.changed("Appliance deleted"); }
        }))))) : [h("li", {}, h("p", { class: "muted" }, `Nothing matches "${query.trim()}".`))]));
  };
  draw();

  const search = field("Search", "search", { type: "search", placeholder: "Name or category" });
  search.addEventListener("input", event => draw(event.target.value));
  return [header, h("section", { class: "card" }, search, list)];
}
