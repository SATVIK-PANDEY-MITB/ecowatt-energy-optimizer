import { api } from "../api.js";
import { button, field, form, h, icon, iconButton } from "../ui.js";

export function render(context, { toggleTheme }) {
  const signIn = () => form({
    submitLabel: "Sign in",
    onSubmit: async values => context.signIn(await api.post("/login", values))
  },
  field("Email", "email", { type: "email", autocomplete: "email", required: true }),
  field("Password", "password", { type: "password", autocomplete: "current-password", required: true }));

  const register = () => form({
    submitLabel: "Create account",
    onSubmit: async values => context.signIn(await api.post("/register", values))
  },
  field("Name", "name", { autocomplete: "name", maxlength: 80 }),
  field("Email", "email", { type: "email", autocomplete: "email", required: true }),
  field("Password", "password", { type: "password", autocomplete: "new-password", required: true, minlength: 8, hint: "At least 8 characters." }));

  const panel = h("div", {});
  const tabs = [["Sign in", signIn], ["Create account", register]].map(([label, build]) =>
    h("button", { type: "button", "aria-pressed": "false", onClick: event => choose(event.currentTarget, build) }, label));
  function choose(tab, build) {
    tabs.forEach(item => item.setAttribute("aria-pressed", String(item === tab)));
    panel.replaceChildren(build());
  }
  choose(tabs[0], signIn);

  const guest = sample => async () => context.signIn(await api.post("/guest", { sample }));

  return h("main", { id: "main", class: "welcome", tabindex: "-1" },
    h("div", { class: "welcome-top" },
      h("span", { class: "brand" }, h("span", { class: "brand-mark" }, icon("bolt")), "EcoWatt"),
      iconButton("Switch between light and dark", "theme", toggleTheme)),
    h("div", { class: "welcome-grid" },
      h("section", { class: "welcome-intro" },
        h("h1", {}, "Know your electricity bill before it arrives"),
        h("p", {}, "Log how long your appliances run. EcoWatt estimates the cost, projects the month and shows which change saves the most."),
        h("div", { class: "row" },
          button("Explore with sample data", { variant: "primary", onClick: guest(true) }),
          button("Start empty as guest", { onClick: guest(false) })),
        h("p", { class: "muted" }, `Guest sessions need no account and are deleted after ${context.info.guestTtlHours} hours. `,
          "EcoWatt works from the hours you enter. It does not connect to or control devices.")),
      h("section", { class: "card", "aria-label": "Account" },
        context.info.ephemeralStorage && h("p", { class: "notice" }, "This demo server's storage is temporary, so accounts can be erased at any time."),
        h("div", { class: "segmented" }, tabs), panel)));
}
