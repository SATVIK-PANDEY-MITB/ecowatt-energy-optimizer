// Runs before the page is drawn, so the saved theme never flashes.
(() => {
  let saved = null;
  try { saved = localStorage.getItem("ecowattTheme"); } catch { /* storage is blocked */ }
  const dark = saved ? saved === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.dataset.theme = dark ? "dark" : "light";
})();
