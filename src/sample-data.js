const { addDays, weekdayOf } = require("./dates");

const SAMPLE_DAYS = 45;
const UNUSUAL_DAY = 4; // days ago, so the anomaly check has something to find

const APPLIANCES = [
  { name: "Bedroom AC", power: 1500, category: "Cooling", hours: 2.8, weekend: 1.25 },
  { name: "Refrigerator", power: 150, category: "Kitchen", hours: 9, weekend: 1 },
  { name: "Water heater", power: 2000, category: "Heating", hours: 0.5, weekend: 1.2 },
  { name: "Washing machine", power: 500, category: "Laundry", hours: 1, weekend: 1.5, every: 3 },
  { name: "Television", power: 120, category: "Entertainment", hours: 3.5, weekend: 1.5 },
  { name: "LED lights", power: 60, category: "Lighting", hours: 6, weekend: 1.1 }
];

// Repeatable variation between 0.85 and 1.15, so every visitor sees the same data.
const vary = seed => 0.85 + (Math.abs(Math.sin(seed * 12.9898) * 43758.5453) % 1) * 0.3;

function buildSampleUsage(today) {
  return APPLIANCES.map((appliance, index) => {
    const entries = [];
    for (let ago = SAMPLE_DAYS; ago >= 1; ago -= 1) {
      if (appliance.every && ago % appliance.every) continue;
      const day = addDays(today, -ago);
      const weekend = [0, 6].includes(weekdayOf(day)) ? appliance.weekend : 1;
      const spike = ago === UNUSUAL_DAY && index === 0 ? 2.4 : 1;
      const hours = appliance.hours * weekend * spike * vary(ago * 7 + index);
      entries.push({ day, hours: Math.round(hours * 10) / 10 });
    }
    return { ...appliance, entries };
  });
}

async function addSampleData(db, userId, today) {
  for (const appliance of buildSampleUsage(today)) {
    const { lastID } = await db.run(
      "INSERT INTO appliances (name, power, category, user_id, is_sample) VALUES (?, ?, ?, ?, 1)",
      [appliance.name, appliance.power, appliance.category, userId]
    );
    await db.run(
      `INSERT INTO usage (appliance_id, hours, date, user_id)
       SELECT ?, json_extract(value, '$.hours'), json_extract(value, '$.day'), ? FROM json_each(?)`,
      [lastID, userId, JSON.stringify(appliance.entries)]
    );
  }
}

module.exports = { addSampleData, buildSampleUsage };
