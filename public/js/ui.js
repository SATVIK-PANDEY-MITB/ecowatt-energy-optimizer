// Small DOM toolkit. Text always goes in as text nodes, never as HTML.
export function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith("on")) node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === "class") node.className = value;
    else if (key === "value" || key === "checked") node[key] = value;
    else node.setAttribute(key, value === true ? "" : value);
  }
  node.append(...children.flat(Infinity).filter(child => child !== null && child !== undefined && child !== false));
  return node;
}

const ICONS = {
  dashboard: "M4 13h6V4H4Zm10 7h6V4h-6ZM4 20h6v-3H4Z",
  appliances: "M9 3v5m6-5v5M6 8h12v4a6 6 0 0 1-12 0Zm6 10v3",
  usage: "M12 7v5l3 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z",
  forecast: "M4 18 10 11l4 4 6-8m0 0h-5m5 0v5",
  reports: "M7 3h7l5 5v13H7ZM14 3v5h5M10 13h6m-6 4h6",
  alerts: "M6 17V11a6 6 0 1 1 12 0v6l2 2H4Zm4 4h4",
  settings: "M4 7h9m5 0h2M4 17h3m5 0h8M16 5v4M10 15v4",
  menu: "M4 7h16M4 12h16M4 17h16",
  close: "m6 6 12 12M18 6 6 18",
  plus: "M12 5v14M5 12h14",
  edit: "m4 20 1-4L16 5l3 3L8 19Z",
  trash: "M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13",
  check: "m5 13 4 4L19 7",
  warning: "M12 4 2.5 20h19ZM12 10v4m0 3v.01",
  bolt: "M13 3 5 14h6l-1 7 8-11h-6Z",
  download: "M12 4v11m-4-4 4 4 4-4M5 20h14",
  theme: "M20 14A8 8 0 1 1 10 4a6.5 6.5 0 0 0 10 10Z",
  signout: "M14 4H6v16h8M11 12h9m-3-3 3 3-3 3"
};

export function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  const path = document.createElementNS(ns, "path");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  path.setAttribute("d", ICONS[name]);
  svg.append(path);
  return svg;
}

// Formatting
const rupees = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
export const money = value => rupees.format(Number(value) || 0).replace("-", "−");
export const units = (value, digits = 1) =>
  (Number(value) || 0).toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: digits });
export const unitsText = value => `${units(value)} ${Number(units(value)) === 1 ? "unit" : "units"}`;
export const percent = value => `${value > 0 ? "+" : ""}${Math.round(value)}%`.replace("-", "−");

const dateFrom = day => new Date(`${day}T12:00:00`);
export const shortDay = day => dateFrom(day).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
export const longDay = day => dateFrom(day).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
// The year is left out for this year's dates.
export const plainDay = day => day.startsWith(today().slice(0, 4)) ? shortDay(day)
  : dateFrom(day).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
export const monthName = month => dateFrom(`${month}-01`).toLocaleDateString("en-IN", { month: "long", year: "numeric" });
export const dateTime = value => new Date(value).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
export function today() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

// Feedback
export function toast(message, kind = "success") {
  const node = h("div", { class: `toast toast-${kind}` }, icon(kind === "error" ? "warning" : "check"), h("span", {}, message));
  document.getElementById("toasts").append(node);
  setTimeout(() => node.remove(), kind === "error" ? 7000 : 4000);
}

// Runs an action from a button: blocks double clicks and reports failures.
export async function busy(button, action) {
  if (button.getAttribute("aria-busy") === "true") return;
  button.setAttribute("aria-busy", "true");
  button.disabled = true;
  try {
    await action();
  } catch (err) {
    toast(err.message, "error");
  } finally {
    button.removeAttribute("aria-busy");
    button.disabled = false;
  }
}

export function button(label, { variant = "secondary", iconName, onClick, ...props } = {}) {
  const node = h("button", { type: "button", class: `btn btn-${variant}`, ...props }, iconName && icon(iconName), h("span", {}, label));
  if (onClick) node.addEventListener("click", () => busy(node, onClick));
  return node;
}

export function iconButton(label, iconName, onClick, props = {}) {
  const node = h("button", { type: "button", class: "icon-btn", "aria-label": label, title: label, ...props }, icon(iconName));
  node.addEventListener("click", () => busy(node, onClick));
  return node;
}

export const emptyState = (title, text, ...actions) =>
  h("div", { class: "empty" }, h("p", { class: "empty-title" }, title), h("p", {}, text), actions.length ? h("div", { class: "row" }, actions) : null);

export const pageHeader = (title, text, ...actions) =>
  h("header", { class: "page-header" },
    h("div", {}, h("h1", { tabindex: "-1" }, title), text && h("p", {}, text)),
    actions.length ? h("div", { class: "row" }, actions) : null);

export const card = (title, { text, actions, className = "" } = {}, ...children) =>
  h("section", { class: `card ${className}` },
    h("div", { class: "card-head" },
      h("div", {}, h("h2", {}, title), text && h("p", { class: "muted" }, text)),
      actions && h("div", { class: "row" }, actions)),
    children);

// Forms
let fieldId = 0;
export function field(label, name, { hint, options, ...props } = {}) {
  fieldId += 1;
  const id = `field-${fieldId}`;
  const shared = { id, name, "aria-describedby": hint ? `${id}-hint` : undefined, ...props };
  const input = options
    ? h("select", shared, options.map(([value, text]) => h("option", { value }, text)))
    : h("input", { type: "text", ...shared });
  if (options && props.value !== undefined) input.value = props.value;
  return h("div", { class: "field" }, h("label", { for: id }, label), input, hint && h("p", { class: "hint", id: `${id}-hint` }, hint));
}

export function checkbox(label, name, checked, hint) {
  return h("label", { class: "check" },
    h("input", { type: "checkbox", name, checked: Boolean(checked) }),
    h("span", {}, label, hint && h("small", {}, hint)));
}

// Collects the values, shows a failure inside the form and keeps the input.
export function form({ submitLabel, onSubmit, className = "", variant = "primary", extra }, ...fields) {
  const error = h("p", { class: "form-error", role: "alert", hidden: true });
  const submit = h("button", { type: "submit", class: `btn btn-${variant}` }, submitLabel);
  const node = h("form", { class: `form ${className}` }, fields, error, h("div", { class: "row form-actions" }, submit, extra));
  node.addEventListener("submit", async event => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    submit.setAttribute("aria-busy", "true");
    error.hidden = true;
    try {
      await onSubmit(Object.fromEntries(new FormData(node)), node);
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
    } finally {
      submit.disabled = false;
      submit.removeAttribute("aria-busy");
    }
  });
  return node;
}

// Dialogs
export function dialog(title, build) {
  const node = h("dialog", { class: "dialog", "aria-label": title });
  const close = () => node.close();
  node.append(h("div", { class: "card-head" }, h("h2", {}, title), iconButton("Close", "close", close)), build(close));
  node.addEventListener("close", () => node.remove());
  document.body.append(node);
  node.showModal();
  return node;
}

export function confirmDialog({ title, text, confirmLabel, onConfirm, fields = [] }) {
  dialog(title, close => h("div", {},
    h("p", {}, text),
    form({
      submitLabel: confirmLabel,
      variant: "danger",
      onSubmit: async values => { await onConfirm(values); close(); },
      extra: h("button", { type: "button", class: "btn btn-secondary", onClick: close }, "Cancel")
    }, fields)));
}
