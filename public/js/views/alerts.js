import { api } from "../api.js";
import { button, card, checkbox, confirmDialog, dateTime, emptyState, field, form, h, icon, iconButton, pageHeader, toast } from "../ui.js";
import { supported } from "../notify.js";

const TYPES = { budget: "Budget", usage: "High use", anomaly: "Unusual day" };
const CHANNELS = { in_app: "In app", push: "Push webhook", email: "Email webhook" };
const INTERVALS = [[1440, "Every day"], [10080, "Every week"], [720, "Every 12 hours"], [60, "Every hour"]];
const STATUS = { sent: ["good", "check", "Sent"], failed: ["danger", "warning", "Failed"], simulated: ["muted", "warning", "Simulated"] };

export async function render(context) {
  const [alerts, prefs, schedule, deliveries, provider] = await Promise.all([
    api.get("/alerts"), api.get("/notification-preferences"), api.get("/digest-schedule"),
    api.get("/notification-deliveries?limit=20"), api.get("/notification-provider-status")
  ]);
  const act = (message, action) => async () => { await action(); toast(message); await context.refresh(); };
  const pending = alerts.some(alert => !alert.acknowledged);
  const read = alerts.some(alert => alert.acknowledged);

  const alertCard = card("Current alerts", {
    text: "Budget, high use and unusual days",
    actions: [
      pending && button("Mark all read", { onClick: act("Alerts marked read", () => api.post("/alerts/ack-all")) }),
      read && button("Clear read", { onClick: act("Read alerts cleared", () => api.del("/alerts?acknowledged=true")) })
    ]
  }, alerts.length ? h("ul", { class: "alerts" }, alerts.map(alert => h("li", { class: alert.acknowledged ? "read" : "" },
    h("div", {}, h("strong", {}, TYPES[alert.type] || alert.type), h("p", {}, alert.message), h("time", { class: "muted", datetime: alert.created_at }, dateTime(alert.created_at))),
    h("div", { class: "row" },
      !alert.acknowledged && iconButton("Mark read", "check", act("Alert marked read", () => api.post(`/alerts/${alert.id}/ack`))),
      iconButton("Dismiss alert", "close", act("Alert dismissed", () => api.del(`/alerts/${alert.id}`)))))))
    : emptyState("No alerts", "You'll see one here when a projection passes your budget or a day looks unusual."));

  const prefsForm = form({
    submitLabel: "Save",
    onSubmit: async (_, node) => {
      const browser = node.elements.browser.checked;
      if (browser) {
        if (!supported()) throw new Error("This browser doesn't support notifications.");
        if (await Notification.requestPermission() !== "granted") {
          throw new Error("Notifications are blocked. Allow them for this site in your browser settings.");
        }
      }
      await api.post("/notification-preferences", { browser, inApp: node.elements.inApp.checked });
      toast("Preferences saved");
      await context.updateBadge();
    }
  },
  checkbox("Count new alerts in the menu", "inApp", prefs.inApp),
  checkbox("Browser notifications", "browser", prefs.browser, "Shown only while EcoWatt is open."));

  const webhook = provider.mode === "webhook";
  const intervals = INTERVALS.some(([value]) => value === schedule.intervalMinutes)
    ? INTERVALS : [...INTERVALS, [schedule.intervalMinutes, `Every ${schedule.intervalMinutes} minutes`]];
  const digestForm = form({
    submitLabel: "Save schedule",
    onSubmit: async (values, node) => {
      const channels = Object.keys(CHANNELS).filter(name => node.elements[name].checked);
      if (!channels.length) throw new Error("Choose at least one channel.");
      await api.post("/digest-schedule", { enabled: node.elements.enabled.checked, intervalMinutes: Number(values.intervalMinutes), channels });
      toast("Digest schedule saved");
      await context.refresh();
    },
    extra: button("Run now", { onClick: act("Digest created", () => api.post("/digest/run-now")) })
  },
  checkbox("Create a digest on a schedule", "enabled", schedule.enabled),
  field("How often", "intervalMinutes", { options: intervals, value: schedule.intervalMinutes }),
  h("fieldset", {}, h("legend", {}, "Record it in"), Object.entries(CHANNELS).map(([name, label]) =>
    checkbox(label, name, schedule.channels.includes(name), name !== "in_app" && !webhook ? "Simulated. Nothing is sent." : null))),
  h("p", { class: "hint" }, schedule.nextRunAt ? `Next digest: ${dateTime(schedule.nextRunAt)}. ` : "", schedule.lastRunAt ? `Last digest: ${dateTime(schedule.lastRunAt)}.` : ""));

  const failed = deliveries.some(row => row.status === "failed");
  const log = card("Delivery log", {
    text: webhook ? "Push and email entries go to the configured webhook." : "No webhook is set up, so push and email entries are simulated. Nothing is sent.",
    actions: [
      button("Send test", { onClick: act("Test recorded", () => api.post("/notification-deliveries/test", { channels: schedule.channels })) }),
      failed && button("Retry failed", { onClick: act("Retry finished", () => api.post("/notification-deliveries/retry-failed")) }),
      deliveries.length > 0 && button("CSV", { iconName: "download", "aria-label": "Download delivery log as CSV", onClick: async () => toast(`Downloaded ${await api.download("/notification-deliveries.csv?limit=200")}`) }),
      deliveries.length > 0 && button("Clear log", { onClick: () => confirmDialog({
        title: "Clear the delivery log?", text: "This removes every entry in the log. Alerts are not affected.", confirmLabel: "Clear log",
        onConfirm: act("Delivery log cleared", () => api.del("/notification-deliveries"))
      }) })
    ]
  }, deliveries.length ? h("div", { class: "table-wrap" }, h("table", {},
    h("caption", { class: "sr-only" }, "Latest deliveries"),
    h("thead", {}, h("tr", {}, ["Notification", "Channel", "Status"].map(text => h("th", { scope: "col" }, text)), h("th", { scope: "col", class: "wide-only" }, "Time"))),
    h("tbody", {}, deliveries.map(row => {
      const [tone, statusIcon, label] = STATUS[row.status] || STATUS.simulated;
      return h("tr", {},
        h("td", {}, h("strong", {}, row.subject), h("p", { class: "muted" }, row.message)),
        h("td", {}, CHANNELS[row.channel] || row.channel),
        h("td", {}, h("span", { class: `status status-${tone}` }, icon(statusIcon), label)),
        h("td", { class: "wide-only" }, dateTime(row.created_at)));
    })))) : emptyState("Nothing recorded yet", "Alerts and digests are listed here as they are created."));

  return [
    pageHeader("Alerts", "What needs attention, and how you hear about it."),
    alertCard,
    h("div", { class: "grid-2" }, card("Notifications", {}, prefsForm), card("Digest", { text: "A short summary of the month so far" }, digestForm)),
    log
  ];
}
