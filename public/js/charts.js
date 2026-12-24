import { h, units } from "./ui.js";

const NS = "http://www.w3.org/2000/svg";
const HEIGHT = 240;
const PAD = { top: 16, right: 8, bottom: 28, left: 40 };

function s(tag, attributes, text) {
  const node = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  if (text !== undefined) node.textContent = text;
  return node;
}

function niceScale(max) {
  if (max <= 0) return [0, 1];
  const rough = max / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map(factor => factor * power).find(value => value >= rough);
  return Array.from({ length: Math.ceil(max / step - 1e-9) + 1 }, (_, index) => index * step);
}

// Column with a rounded top and a square base.
function columnPath(x, y, width, base) {
  const r = Math.min(4, width / 2, base - y);
  return `M${x} ${base}V${y + r}Q${x} ${y} ${x + r} ${y}H${x + width - r}Q${x + width} ${y} ${x + width} ${y + r}V${base}Z`;
}

// One series over time. Rows are { label, longLabel, value, note }; a null value is a gap.
export function timeChart({ title, rows, type = "column", valueLabel = "units" }) {
  const describe = row => row.value === null ? row.note || "No entries" : `${units(row.value, 2)} ${valueLabel}`;
  const plot = h("div", { class: "chart-plot" });
  const tooltip = h("div", { class: "chart-tip", hidden: true });
  const live = h("p", { class: "sr-only", "aria-live": "polite" });
  const stage = h("div", {
    class: "chart-stage", tabindex: "0", role: "group",
    "aria-label": `${title}. Use the left and right arrow keys to read each value, or open the data table.`
  }, plot, tooltip);
  let active = -1;
  let geometry = null;

  function draw() {
    const width = Math.max(plot.clientWidth, 200);
    const right = width - PAD.right;
    const base = HEIGHT - PAD.bottom;
    const ticks = niceScale(Math.max(...rows.map(row => row.value || 0)));
    const top = ticks.at(-1);
    const band = (right - PAD.left) / rows.length;
    const x = index => PAD.left + band * (index + 0.5);
    const y = value => base - (value / top) * (base - PAD.top);
    const svg = s("svg", { width, height: HEIGHT, viewBox: `0 0 ${width} ${HEIGHT}`, "aria-hidden": "true" });

    for (const tick of ticks) {
      svg.append(s("line", { x1: PAD.left, x2: right, y1: y(tick), y2: y(tick), class: tick ? "grid" : "axis" }));
      svg.append(s("text", { x: PAD.left - 8, y: y(tick) + 4, "text-anchor": "end" }, units(tick, 2)));
    }
    const every = Math.ceil(rows.length / Math.max(1, Math.floor((right - PAD.left) / 64)));
    rows.forEach((row, index) => {
      // Counted from the end, so the latest day is always labelled.
      if ((rows.length - 1 - index) % every === 0) {
        // A label near the right edge ends at the edge instead of being cut off.
        const atEdge = x(index) + 24 > width;
        svg.append(s("text", { x: atEdge ? width : x(index), y: HEIGHT - 8, "text-anchor": atEdge ? "end" : "middle" }, row.label));
      }
    });

    const marks = [];
    if (type === "column") {
      const barWidth = Math.min(24, Math.max(2, band - 2));
      rows.forEach((row, index) => {
        if (!row.value) return;
        marks[index] = s("path", { d: columnPath(x(index) - barWidth / 2, y(row.value), barWidth, base), class: "column" });
        svg.append(marks[index]);
      });
    } else {
      const points = rows.map((row, index) => `${x(index)},${y(row.value || 0)}`);
      svg.append(s("polygon", { points: `${x(0)},${base} ${points.join(" ")} ${x(rows.length - 1)},${base}`, class: "area" }));
      svg.append(s("polyline", { points: points.join(" "), class: "line" }));
    }
    const cursor = s("line", { y1: PAD.top, y2: base, class: "cursor", visibility: "hidden" });
    const dot = s("circle", { r: 5, class: "dot", visibility: "hidden" });
    svg.append(cursor, dot);
    plot.replaceChildren(svg);
    geometry = { width, band, x, y, marks, cursor, dot };
    if (active >= 0) show(active);
  }

  function show(index) {
    active = Math.min(Math.max(index, 0), rows.length - 1);
    const row = rows[active];
    const { x, y, cursor, dot, marks, width } = geometry;
    marks.forEach((mark, i) => mark.classList.toggle("faded", i !== active));
    if (type === "line") {
      for (const attribute of ["x1", "x2"]) cursor.setAttribute(attribute, x(active));
      dot.setAttribute("cx", x(active));
      dot.setAttribute("cy", y(row.value || 0));
      cursor.setAttribute("visibility", "visible");
      dot.setAttribute("visibility", "visible");
    }
    tooltip.replaceChildren(h("strong", {}, describe(row)), h("span", {}, row.longLabel || row.label));
    tooltip.hidden = false;
    const half = tooltip.offsetWidth / 2;
    tooltip.style.left = `${Math.min(Math.max(x(active), half), width - half)}px`;
    tooltip.style.top = `${Math.max(y(row.value || 0) - tooltip.offsetHeight - 10, 0)}px`;
  }

  function hide() {
    active = -1;
    tooltip.hidden = true;
    geometry?.marks.forEach(mark => mark.classList.remove("faded"));
    geometry?.cursor.setAttribute("visibility", "hidden");
    geometry?.dot.setAttribute("visibility", "hidden");
  }

  stage.addEventListener("pointermove", event => {
    const offset = event.clientX - plot.getBoundingClientRect().left - PAD.left;
    show(Math.floor(offset / geometry.band));
  });
  stage.addEventListener("pointerleave", hide);
  stage.addEventListener("blur", hide);
  stage.addEventListener("keydown", event => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (event.key === "Escape") return hide();
    if (!step) return undefined;
    event.preventDefault();
    show(active < 0 ? rows.length - 1 : active + step);
    live.textContent = `${rows[active].longLabel || rows[active].label}: ${describe(rows[active])}`;
    return undefined;
  });

  new ResizeObserver(() => {
    if (plot.isConnected && plot.clientWidth && plot.clientWidth !== geometry?.width) draw();
  }).observe(plot);

  return h("div", { class: "chart" }, stage, live,
    h("details", { class: "chart-data" },
      h("summary", {}, "View as table"),
      h("div", { class: "table-wrap" }, h("table", {},
        h("caption", { class: "sr-only" }, title),
        h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Day"), h("th", { scope: "col", class: "num" }, valueLabel[0].toUpperCase() + valueLabel.slice(1)))),
        h("tbody", {}, rows.map(row => h("tr", {}, h("td", {}, row.longLabel || row.label), h("td", { class: "num" }, row.value === null ? row.note || "No entries" : units(row.value, 2)))))))));
}

// Ranked horizontal bars. Every row carries its name and value as text.
export function barList(rows, format) {
  const max = Math.max(...rows.map(row => row.value), 0);
  return h("ul", { class: "bars" }, rows.map(row => {
    const fill = h("span", { class: "bar-fill" });
    fill.style.width = `${max ? Math.max((row.value / max) * 100, 0.5) : 0}%`;
    return h("li", {}, h("span", { class: "bar-name" }, row.name), h("span", { class: "bar-value" }, format(row.value)), h("span", { class: "bar-track", "aria-hidden": "true" }, fill));
  }));
}

export function meter({ label, value, max, state }) {
  const share = max > 0 ? value / max : 0;
  const fill = h("span", { class: "meter-fill" });
  fill.style.width = `${Math.min(share * 100, 100)}%`;
  return h("div", {
    class: `meter meter-${state}`, role: "meter", "aria-label": label,
    "aria-valuemin": 0, "aria-valuemax": Math.round(max), "aria-valuenow": Math.round(Math.min(value, max)),
    "aria-valuetext": `${Math.round(share * 100)}%`
  }, fill);
}
