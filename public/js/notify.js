import { api } from "./api.js";

const SEEN_KEY = "ecowattLastAlert";
export const supported = () => "Notification" in window;

// Browser notifications come from the open page. EcoWatt has no push server, so
// nothing arrives while the app is closed.
export async function checkAlerts(userId) {
  const [alerts, prefs] = await Promise.all([api.get("/alerts"), api.get("/notification-preferences")]);
  const pending = alerts.filter(alert => !alert.acknowledged);

  const [seenUser, seenId] = (localStorage.getItem(SEEN_KEY) || ":0").split(":");
  const lastSeen = seenUser === String(userId) ? Number(seenId) : 0;
  const fresh = pending.filter(alert => alert.id > lastSeen);
  if (alerts.length) localStorage.setItem(SEEN_KEY, `${userId}:${Math.max(lastSeen, ...alerts.map(alert => alert.id))}`);

  if (fresh.length && prefs.browser && supported() && Notification.permission === "granted") {
    const body = fresh.length === 1 ? fresh[0].message : `You have ${fresh.length} new alerts.`;
    const registration = await navigator.serviceWorker?.getRegistration();
    const options = { body, icon: "/icons/icon-192.png", tag: "ecowatt-alerts" };
    if (registration?.active) await registration.showNotification("EcoWatt", options);
    else new Notification("EcoWatt", options);
  }
  return prefs.inApp ? pending.length : 0;
}
