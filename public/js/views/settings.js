import { api } from "../api.js";
import { button, card, confirmDialog, field, form, h, pageHeader, toast } from "../ui.js";

export async function render(context) {
  const { session } = context;
  const [{ budget }, tariff, health] = await Promise.all([api.get("/budget"), api.get("/tariff"), api.get("/health/extended")]);

  const budgetForm = form({
    submitLabel: "Save budget",
    onSubmit: async values => { await api.post("/set-budget", values); await context.changed("Budget saved"); }
  }, field("Monthly budget (₹)", "budget", {
    type: "number", inputmode: "decimal", min: 1, max: 10000000, step: "any", required: true, value: budget, hint: "Applies from this month until you change it."
  }));

  const account = session.authenticated
    ? card("Account", {}, h("dl", { class: "facts" }, h("dt", {}, "Name"), h("dd", {}, session.user.name), h("dt", {}, "Email"), h("dd", {}, session.user.email)),
        button("Sign out", { onClick: () => context.signOut() }))
    : card("Keep this workspace", { text: "Create an account to save what you've entered." }, form({
        submitLabel: "Create account",
        onSubmit: async values => {
          await context.signIn(await api.post("/register", values));
          toast("Account created");
        }
      },
      field("Name", "name", { autocomplete: "name", maxlength: 80 }),
      field("Email", "email", { type: "email", autocomplete: "email", required: true }),
      field("Password", "password", { type: "password", autocomplete: "new-password", required: true, minlength: 8, hint: "At least 8 characters." })));

  const theme = field("Appearance", "theme", { options: [["light", "Light"], ["dark", "Dark"]], value: document.documentElement.dataset.theme });
  theme.addEventListener("change", event => context.setTheme(event.target.value));

  const exportData = async () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(await api.get("/data"), null, 2)], { type: "application/json" }));
    h("a", { href: url, download: "ecowatt-data.json" }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    toast("Downloaded ecowatt-data.json");
  };

  const remove = () => confirmDialog({
    title: session.authenticated ? "Delete your account?" : "Delete this workspace?",
    text: "This permanently deletes your appliances, usage, budgets, alerts and reports. It can't be undone.",
    confirmLabel: "Delete everything",
    fields: session.authenticated ? [field("Password", "password", { type: "password", autocomplete: "current-password", required: true })] : [],
    onConfirm: async values => { await api.del("/me", values); await context.signOut(); toast("Your data was deleted"); }
  });

  return [
    pageHeader("Settings"),
    h("div", { class: "grid-2" }, card("Budget", {}, budgetForm), account),
    h("div", { class: "grid-2" },
      card("Tariff", { text: "Example slab rates used for every estimate. Your supplier's rates, fixed charges and taxes will differ." },
        h("table", {}, h("caption", { class: "sr-only" }, "Slab rates"),
          h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Units in a month"), h("th", { scope: "col", class: "num" }, "Rate per unit"))),
          h("tbody", {}, tariff.slabs.map((slab, index) => h("tr", {},
            h("td", {}, index === tariff.slabs.length - 1 ? `Above ${slab.min_units}` : `${slab.min_units} to ${slab.max_units}`),
            h("td", { class: "num" }, `₹${slab.rate}`)))))),
      card("App and data", {}, theme,
        h("div", { class: "row" },
          button("Export my data", { iconName: "download", onClick: exportData }),
          button(session.authenticated ? "Delete account" : "Delete workspace", { variant: "danger", onClick: remove })),
        h("p", { class: "hint" }, `EcoWatt ${context.info.release}. Server up ${Math.max(1, Math.round(health.uptime / 60))} min, database ${health.db.connected ? "connected" : "unavailable"}.`)))
  ];
}
