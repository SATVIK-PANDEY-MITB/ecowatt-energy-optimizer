const PDFDocument = require("pdfkit");
const { parse, listLimit } = require("../validation");
const { toCsv } = require("../csv");
const energy = require("../energy");

module.exports = function reportRoutes(router, { db, auth, store }) {
  const user = auth.requireUser;

  router.get("/monthly-summary", user, async (req, res) => {
    const { month } = parse("monthQuery", req.query);
    const summary = await store.monthlySummary(req.user.id, month);
    if (summary.entryCount) await store.saveSnapshot(req.user.id, summary);
    res.json(summary);
  });

  router.get("/report-history", user, async (req, res) => {
    res.json(await db.all(
      `SELECT id, month, total_units, cost, budget, budget_delta, top_appliance, created_at
       FROM report_snapshots WHERE user_id = ? ORDER BY month DESC LIMIT ?`,
      [req.user.id, listLimit(req.query.limit, 10, 50)]
    ));
  });

  router.post("/digest", user, async (req, res) => {
    const { month } = parse("digestRun", req.body);
    const summary = await store.monthlySummary(req.user.id, month);
    await store.saveSnapshot(req.user.id, summary);
    res.json({ message: "Digest generated", month: summary.month, summary });
  });

  router.get("/report", user, async (req, res) => {
    const { month = store.currentMonth() } = parse("monthQuery", req.query);
    const [summary, rows] = await Promise.all([
      store.monthlySummary(req.user.id, month), store.usageRows(req.user.id, { month })
    ]);
    res.json({
      generatedAt: new Date().toISOString(),
      month,
      totalUnits: summary.totalUnits,
      cost: summary.cost,
      categoryBreakdown: summary.categoryBreakdown,
      rows
    });
  });

  // Without a month, the CSV holds the full usage history.
  router.get("/report.csv", user, async (req, res) => {
    const { month } = parse("monthQuery", req.query);
    const rows = await store.usageRows(req.user.id, { month });
    res.attachment(`ecowatt-report${month ? `-${month}` : ""}.csv`).type("text/csv")
      .send(toCsv(["name", "category", "power", "hours", "date", "units"], rows));
  });

  router.get("/report.pdf", user, async (req, res) => {
    const { month = store.currentMonth() } = parse("monthQuery", req.query);
    const [summary, rows] = await Promise.all([
      store.monthlySummary(req.user.id, month), store.usageRows(req.user.id, { month })
    ]);
    res.attachment(`ecowatt-report-${month}.pdf`).type("application/pdf");
    const doc = new PDFDocument({ margin: 48, size: "A4", info: { Title: `EcoWatt report ${month}`, Author: "EcoWatt" } });
    doc.pipe(res);
    writeReport(doc, month, summary, rows);
    doc.end();
  });
};

const DAILY_ROWS = 40;

function writeReport(doc, month, summary, rows) {
  const left = doc.page.margins.left;
  const width = doc.page.width - left * 2;

  const table = (title, widths, header, body) => {
    if (doc.y > doc.page.height - 140) doc.addPage();
    doc.moveDown(1.2).font("Helvetica-Bold").fontSize(13).fillColor("#163218").text(title, left);
    doc.moveDown(0.4);
    const drawRow = (cells, bold) => {
      if (doc.y > doc.page.height - 72) doc.addPage();
      const y = doc.y;
      let x = left;
      cells.forEach((value, index) => {
        doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(10).fillColor(bold ? "#4d6350" : "#163218")
          .text(String(value), x, y, { width: widths[index] * width - 8, height: 13, ellipsis: true, align: index ? "right" : "left" });
        x += widths[index] * width;
      });
      doc.moveTo(left, y + 16).lineTo(left + width, y + 16).lineWidth(0.5).strokeColor("#d5e0d5").stroke();
      doc.x = left;
      doc.y = y + 21;
    };
    drawRow(header, true);
    body.forEach(row => drawRow(row, false));
  };

  doc.font("Helvetica-Bold").fontSize(20).fillColor("#215c28").text("EcoWatt monthly report");
  doc.font("Helvetica").fontSize(11).fillColor("#4d6350").text(`${month}. Estimated from logged appliance hours and example slab rates.`);

  table("Summary", [0.6, 0.4], ["Measure", "Value"], [
    ["Energy used", `${summary.totalUnits.toFixed(2)} units (kWh)`],
    ["Estimated cost", `INR ${summary.cost.toFixed(2)}`],
    ["Budget", `INR ${summary.budget.toFixed(2)}`],
    [summary.budgetDelta < 0 ? "Over budget by" : "Budget left", `INR ${Math.abs(summary.budgetDelta).toFixed(2)}`],
    ["Highest-use appliance", summary.topAppliance || "None"]
  ]);

  if (!rows.length) {
    doc.moveDown().font("Helvetica").fontSize(11).fillColor("#163218").text("No usage was logged in this month.", left);
    return;
  }
  table("Units by category", [0.6, 0.4], ["Category", "Units"],
    Object.entries(summary.categoryBreakdown).map(([name, units]) => [name, units.toFixed(2)]));
  table("Units by appliance", [0.6, 0.4], ["Appliance", "Units"],
    Object.entries(energy.totalsBy(rows, "name")).map(([name, units]) => [name, units.toFixed(2)]));
  table(rows.length > DAILY_ROWS ? `Latest ${DAILY_ROWS} of ${rows.length} entries` : "Entries",
    [0.4, 0.24, 0.18, 0.18], ["Appliance", "Date", "Hours", "Units"],
    rows.slice(0, DAILY_ROWS).map(row => [row.name, row.date, row.hours, row.units.toFixed(2)]));
}
