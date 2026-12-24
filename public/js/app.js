import { api, clearToken, getToken, setToken, whenSessionEnds } from "./api.js";
import { button, confirmDialog, dateTime, emptyState, h, icon, iconButton, toast } from "./ui.js";
import { checkAlerts } from "./notify.js";
import * as welcome from "./views/welcome.js";
import * as dashboard from "./views/dashboard.js";
import * as appliances from "./views/appliances.js";
import * as usage from "./views/usage.js";
import * as forecast from "./views/forecast.js";
import * as reports from "./views/reports.js";
import * as alerts from "./views/alerts.js";
import * as settings from "./views/settings.js";

const VIEWS = {
  dashboard: ["Dashboard", dashboard],
  appliances: ["Appliances", appliances],
  usage: ["Usage", usage],
  forecast: ["Forecast", forecast],
  reports: ["Reports", reports],
  alerts: ["Alerts", alerts],
  settings: ["Settings", settings]
};
const REFRESH_AFTER_MS = 5 * 60 * 1000;

const root = document.getElementById("app");
const state = { session: null, info: {}, shell: null, renderId: 0, loadedAt: 0 };

const routeName = () => {
  const name = location.hash.replace(/^#\//, "");
  return VIEWS[name] ? name : "dashboard";
};

export function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem("ecowattTheme", theme);
  document.querySelector('meta[name="theme-color"]').content = theme === "dark" ? "#0d1410" : "#edf4ea";
}
const toggleTheme = () => setTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");

// What views may use from the shell.
const context = {
  get session() { return state.session; },
  get info() { return state.info; },
  setTheme,
  refresh: () => render(),
  go: name => { location.hash = `#/${name}`; },
  async signIn(result) {
    setToken(result.token);
    if (location.hash) history.replaceState(null, "", "/");
    await start();
  },
  async signOut(message) {
    clearToken();
    state.session = null;
    state.shell = null;
    await start();
    if (message) toast(message, "error");
  },
  // Call after anything that changes data: refreshes the session, badge and view.
  async changed(message) {
    if (message) toast(message);
    await loadSession();
    await render();
  },
  async updateBadge() {
    if (!state.session?.user) return;
    const count = await checkAlerts(state.session.user.id).catch(() => null);
    if (count === null || !state.shell) return;
    state.shell.badge.textContent = count || "";
    state.shell.badge.hidden = !count;
    state.shell.badge.setAttribute("aria-label", `${count} unread`);
  }
};

async function loadSession() {
  state.session = getToken() ? await api.get("/me") : { user: null, authenticated: false };
}

function confirmSignOut() {
  if (state.session.authenticated) return context.signOut();
  return confirmDialog({
    title: "Leave guest session?",
    text: "You won't be able to get back into this workspace. Create an account in Settings if you want to keep it.",
    confirmLabel: "Leave",
    onConfirm: () => context.signOut()
  });
}

function buildShell() {
  const { user, authenticated } = state.session;
  const badge = h("span", { class: "badge", hidden: true });
  const links = Object.entries(VIEWS).map(([name, [label]]) =>
    h("a", { href: `#/${name}`, "data-route": name }, icon(name), h("span", {}, label), name === "alerts" && badge));

  const sidebar = h("aside", { class: "sidebar", "aria-label": "Sidebar", id: "sidebar" },
    h("a", { class: "brand", href: "#/dashboard" }, h("span", { class: "brand-mark" }, icon("bolt")), "EcoWatt"),
    h("nav", { "aria-label": "Main" }, links),
    h("div", { class: "sidebar-foot" },
      h("p", {}, h("strong", {}, user.name), h("span", {}, authenticated ? user.email : "Guest session")),
      h("div", { class: "row" },
        iconButton("Switch between light and dark", "theme", toggleTheme),
        iconButton("Sign out", "signout", confirmSignOut))));

  const menu = h("button", { type: "button", class: "icon-btn", "aria-label": "Menu", "aria-expanded": "false", "aria-controls": "sidebar" }, icon("menu"));
  const setMenu = open => {
    sidebar.classList.toggle("open", open);
    menu.setAttribute("aria-expanded", String(open));
    menu.replaceChildren(icon(open ? "close" : "menu"));
  };
  menu.addEventListener("click", () => setMenu(menu.getAttribute("aria-expanded") !== "true"));

  const topbar = h("header", { class: "topbar" },
    h("a", { class: "brand", href: "#/dashboard" }, h("span", { class: "brand-mark" }, icon("bolt")), "EcoWatt"), menu);
  const notices = h("div", { class: "notices" });
  const view = h("div", { class: "view" });
  const main = h("main", { id: "main", tabindex: "-1" }, notices, view);
  root.replaceChildren(topbar, sidebar, main);
  root.className = "shell";
  state.shell = { links, badge, notices, view, setMenu, menu };
}

function renderNotices() {
  const { session, info, shell } = state;
  const items = [];
  const guest = !session.authenticated && session.expiresAt;
  if (session.hasSampleData || guest) {
    items.push(h("div", { class: "notice" },
      h("p", {},
        session.hasSampleData && [h("strong", {}, "Sample data. "), "These appliances and hours are simulated, not readings from a home. "],
        guest && [h("strong", {}, "Guest session. "), `This workspace is deleted on ${dateTime(session.expiresAt)}.`]),
      h("div", { class: "row" },
        session.hasSampleData && button("Remove sample data", {
          onClick: () => confirmDialog({
            title: "Remove sample data?",
            text: "This deletes the sample appliances and all usage logged on them. Appliances you added stay.",
            confirmLabel: "Remove",
            onConfirm: async () => { await api.del("/sample-data"); await context.changed("Sample data removed"); }
          })
        }),
        guest && routeName() !== "settings" && button("Create account", { onClick: () => context.go("settings") }))));
  }
  if (info.ephemeralStorage) {
    items.push(h("div", { class: "notice" },
      h("p", {}, h("strong", {}, "Demo server. "), "Its storage is temporary, so accounts and data can be erased at any time.")));
  }
  shell.notices.replaceChildren(...items);
}

const skeleton = () => h("div", { class: "skeleton", role: "status" }, h("span", { class: "sr-only" }, "Loading"),
  h("div", {}), h("div", {}), h("div", {}));

async function render({ focus = false } = {}) {
  if (!state.session?.user) return;
  state.renderId += 1;
  const id = state.renderId;
  const name = routeName();
  const [label, view] = VIEWS[name];
  const { shell } = state;

  document.title = `${label} · EcoWatt`;
  shell.links.forEach(link => {
    if (link.dataset.route === name) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
  renderNotices();
  const sameView = shell.view.dataset.view === name;
  if (!sameView) shell.view.replaceChildren(skeleton());

  let content;
  try {
    content = await view.render(context);
  } catch (err) {
    if (err.status === 401) return;
    content = emptyState("This page didn't load", err.message, button("Try again", { variant: "primary", onClick: () => render() }));
  }
  // A newer navigation has started, or the session ended, while this was loading.
  if (id !== state.renderId || shell !== state.shell) return;
  shell.view.replaceChildren(...[content].flat());
  shell.view.dataset.view = name;
  state.loadedAt = Date.now();
  if (focus) {
    window.scrollTo(0, 0);
    shell.view.querySelector("h1")?.focus({ preventScroll: true });
  }
  context.updateBadge();
}

async function start() {
  try {
    const [info] = await Promise.all([api.get("/version"), loadSession()]);
    state.info = info;
  } catch (err) {
    if (err.status === 401) return;
    root.className = "";
    root.replaceChildren(h("main", { id: "main", class: "boot", tabindex: "-1" },
      emptyState("EcoWatt can't load your data", err.message, button("Try again", { variant: "primary", onClick: start }))));
    return;
  }
  if (!state.session.user) {
    document.title = "EcoWatt";
    root.className = "";
    root.replaceChildren(welcome.render(context, { toggleTheme }));
    return;
  }
  buildShell();
  await render();
}

whenSessionEnds(message => { if (getToken()) context.signOut(message); });

window.addEventListener("hashchange", () => {
  if (location.hash === "#main") return;
  state.shell?.setMenu(false);
  document.querySelectorAll("dialog").forEach(node => node.close());
  render({ focus: true });
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && state.shell?.menu.getAttribute("aria-expanded") === "true") {
    state.shell.setMenu(false);
    state.shell.menu.focus();
  }
});
// Coming back after a while shows current figures, unless something is being typed.
document.addEventListener("visibilitychange", () => {
  const editing = document.querySelector("dialog[open]") || document.activeElement?.matches("input, select");
  if (!document.hidden && !editing && Date.now() - state.loadedAt > REFRESH_AFTER_MS) render();
});

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
start();
