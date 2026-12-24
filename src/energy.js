// Pure calculations: no database or HTTP code, so every rule here is unit tested.
const { addDays, daysInMonth, weekdayOf } = require("./dates");

const BILLING_DAYS = 30;
const MIN_DAYS_FOR_ANOMALIES = 5;

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
const sum = values => values.reduce((total, value) => total + value, 0);
const mean = values => (values.length ? sum(values) / values.length : 0);
const unitsOf = row => (Number(row.power) * Number(row.hours)) / 1000;

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

// Cost of one month's units. The last slab has no upper limit.
function computeSlabCost(totalUnits, slabs) {
  const ordered = [...slabs].sort((a, b) => a.min_units - b.min_units);
  return ordered.reduce((cost, slab, index) => {
    const upper = index === ordered.length - 1 ? Infinity : slab.max_units;
    return cost + Math.max(0, Math.min(totalUnits, upper) - slab.min_units) * slab.rate;
  }, 0);
}

// How many units a month's budget pays for.
function unitsForCost(cost, slabs) {
  const ordered = [...slabs].sort((a, b) => a.min_units - b.min_units);
  let left = cost;
  for (const [index, slab] of ordered.entries()) {
    const size = index === ordered.length - 1 ? Infinity : slab.max_units - slab.min_units;
    if (left <= size * slab.rate) return slab.min_units + left / slab.rate;
    left -= size * slab.rate;
  }
  return Infinity;
}

function totalsBy(rows, key) {
  const totals = {};
  for (const row of rows) {
    const name = row[key] || "General";
    totals[name] = (totals[name] || 0) + unitsOf(row);
  }
  return Object.fromEntries(Object.entries(totals).sort((a, b) => b[1] - a[1]));
}

// Averages use only days that have entries. Today is usually incomplete, so it
// is left out whenever an earlier day is available.
function completedDays(daily, today) {
  const earlier = daily.filter(row => row.day < today);
  return earlier.length ? earlier : daily.filter(row => row.day === today);
}

function averageDaily(daily, today, windowDays = 30) {
  const start = addDays(today, -windowDays);
  return mean(completedDays(daily.filter(row => row.day >= start), today).map(row => row.units));
}

function projectMonth(monthUnits, daily, today) {
  const averageDailyUnits = averageDaily(daily, today);
  const daysLeft = daysInMonth(today.slice(0, 7)) - Number(today.slice(8, 10));
  return { averageDailyUnits, daysLeft, predictedUnits: monthUnits + averageDailyUnits * daysLeft };
}

function findAnomalies(daily, today) {
  const recent = daily.filter(row => row.day >= addDays(today, -30) && row.day <= today);
  if (recent.length < MIN_DAYS_FOR_ANOMALIES) return [];

  const baseline = median(recent.map(row => row.units));
  const threshold = baseline * 1.5;
  return recent
    .filter(row => row.units > threshold)
    .sort((a, b) => b.day.localeCompare(a.day))
    .map(row => ({
      day: row.day,
      units: row.units,
      baseline,
      threshold,
      severity: row.units > baseline * 2 ? "high" : "medium"
    }));
}

function buildForecast({ daily, today, horizonDays, slabs, budget }) {
  const horizon = clamp(Math.round(Number(horizonDays)) || 30, 7, 90);
  const between = (from, to) => completedDays(daily, today)
    .filter(row => row.day >= addDays(today, from) && row.day <= addDays(today, to));

  const history = between(-28, 0);
  const recent = between(-7, 0);
  const previous = between(-14, -8);
  const overallAverage = mean(history.map(row => row.units));
  const recentAverage = recent.length ? mean(recent.map(row => row.units)) : overallAverage;
  const previousAverage = mean(previous.map(row => row.units));
  const growthRate = previousAverage > 0 ? (recentAverage - previousAverage) / previousAverage : 0;
  const variance = Math.sqrt(mean(history.map(row => (row.units - overallAverage) ** 2)));

  const weekdayProfile = Array.from({ length: 7 }, (_, weekday) => {
    const values = history.filter(row => weekdayOf(row.day) === weekday).map(row => row.units);
    return { weekday, units: values.length ? mean(values) : overallAverage };
  });

  const dailyForecast = Array.from({ length: horizon }, (_, index) => {
    const day = addDays(today, index + 1);
    const trend = clamp(1 + growthRate * ((index + 1) / horizon), 0.75, 1.5);
    return { day, units: weekdayProfile[weekdayOf(day)].units * trend };
  });

  const forecastUnits = sum(dailyForecast.map(row => row.units));
  // Slabs apply per month, so other horizons are priced as 30-day bills.
  const monthlyUnits = forecastUnits * (BILLING_DAYS / horizon);
  const monthlyCost = computeSlabCost(monthlyUnits, slabs);
  const trackedDays = history.length;

  // A rule-of-thumb score for how much the history supports the forecast. It is
  // not a statistical probability.
  const confidence = trackedDays
    ? Math.round(clamp(
        95 - (1 - trackedDays / 28) * 45
          - Math.min(Math.abs(growthRate) * 60, 20)
          - Math.min((overallAverage ? variance / overallAverage : 0) * 40, 20),
        10, 95))
    : 0;

  return {
    horizonDays: horizon,
    trackedDays,
    insufficientData: trackedDays < 7,
    recentAverage,
    previousAverage,
    growthRate,
    variance,
    forecastUnits,
    forecastCost: monthlyCost * (horizon / BILLING_DAYS),
    monthlyUnits,
    monthlyCost,
    budget,
    budgetDelta: budget - monthlyCost,
    confidence,
    peakForecastDay: trackedDays
      ? dailyForecast.reduce((best, row) => (row.units > best.units ? row : best)).day
      : null,
    dailyForecast,
    weekdayProfile,
    recommendations: recommend({ trackedDays, growthRate, recentAverage, previousAverage, monthlyCost, budget })
  };
}

function recommend({ trackedDays, growthRate, recentAverage, previousAverage, monthlyCost, budget }) {
  if (!trackedDays) return ["Log some usage to get a forecast."];
  const items = [];
  if (previousAverage > 0) {
    const change = Math.round(Math.abs(growthRate) * 100);
    const averages = `${recentAverage.toFixed(1)} units a day in the last 7 days, ${previousAverage.toFixed(1)} in the 7 before`;
    items.push(change ? `Use is ${growthRate > 0 ? "up" : "down"} ${change}%: ${averages}.` : `Use is steady: ${averages}.`);
  }
  const gap = Math.abs(budget - monthlyCost);
  items.push(`At this pace a 30-day bill is ${rupees(monthlyCost)}, ${rupees(gap)} ${monthlyCost > budget ? "over" : "under"} your budget.`);
  return items;
}

const rupees = value => `₹${Math.round(value).toLocaleString("en-IN")}`;

const minutesText = minutes => (minutes === 60 ? "1 hour" : `${minutes} minutes`);

// Tips worked out from the user's own entries. Each one is left out when the
// data can't support it.
function buildTips({ status, applianceUnits, daily, today, slabs }) {
  const tips = [];
  const { budget, daysLeft, averageDailyUnits, totalUnits, cost, predictedCost } = status;

  if (totalUnits > 0 && daysLeft > 0) {
    if (cost >= budget) {
      tips.push(`This month's use already costs ${rupees(cost)}, which is over your ${rupees(budget)} budget.`);
    } else {
      const allowed = (unitsForCost(budget, slabs) - totalUnits) / daysLeft;
      const days = `${daysLeft} day${daysLeft === 1 ? "" : "s"} left`;
      tips.push(predictedCost > budget
        ? `Keep to ${allowed.toFixed(1)} units a day for the ${days} to stay within ${rupees(budget)}. You average ${averageDailyUnits.toFixed(1)}.`
        : `You can use up to ${allowed.toFixed(1)} units a day for the ${days} and stay within ${rupees(budget)}. You average ${averageDailyUnits.toFixed(1)}.`);
    }
  }

  const [top] = applianceUnits;
  const total = sum(applianceUnits.map(row => row.units));
  if (top && total > 0) {
    const share = Math.round((top.units / total) * 100);
    const hoursADay = (top.units * 1000) / top.power / BILLING_DAYS;
    const minutes = [[2, 60], [1, 30], [0.5, 15]].find(([hours]) => hoursADay >= hours)?.[1];
    const fullCost = computeSlabCost(total, slabs);
    if (minutes) {
      const saved = (top.power * (minutes / 60) * BILLING_DAYS) / 1000;
      tips.push(`${top.name} used ${share}% of your units in the last 30 days. Running it ${minutesText(minutes)} less a day saves about ${rupees(fullCost - computeSlabCost(total - saved, slabs))} a month.`);
    } else {
      const hourCost = computeSlabCost(total + top.power / 1000, slabs) - fullCost;
      tips.push(`${top.name} used ${share}% of your units in the last 30 days. Each extra hour costs about ₹${hourCost.toFixed(2)}.`);
    }
  }

  const recent = completedDays(daily.filter(row => row.day >= addDays(today, -28) && row.day <= today), today);
  const isWeekend = row => [0, 6].includes(weekdayOf(row.day));
  const weekend = recent.filter(isWeekend).map(row => row.units);
  const weekdays = recent.filter(row => !isWeekend(row)).map(row => row.units);
  if (weekend.length >= 2 && weekdays.length >= 4) {
    const change = Math.round((mean(weekend) / mean(weekdays) - 1) * 100);
    if (Math.abs(change) >= 10) {
      const [high, low] = change > 0 ? ["Weekends", "weekdays"] : ["Weekdays", "weekends"];
      const [highUnits, lowUnits] = change > 0 ? [mean(weekend), mean(weekdays)] : [mean(weekdays), mean(weekend)];
      tips.push(`${high} average ${highUnits.toFixed(1)} units a day and ${low} ${lowUnits.toFixed(1)}, so look for savings on ${high.toLowerCase()} first.`);
    }
  }
  return tips;
}

function forecastRisk(forecast) {
  if (!forecast.trackedDays) return "unknown";
  if (forecast.monthlyCost > forecast.budget) return "high";
  if (forecast.monthlyCost > forecast.budget * 0.85 || forecast.growthRate > 0.08) return "medium";
  return "low";
}

// Savings are priced off the top of the bill, because that is where cut units come from.
function buildSavingsPlan({ applianceUnits, slabs }) {
  const total = sum(applianceUnits.map(row => row.units));
  const fullCost = computeSlabCost(total, slabs);
  return applianceUnits.slice(0, 3).map((row, index) => {
    const percent = [15, 10, 10][index];
    const savedUnits = (row.units * percent) / 100;
    return {
      appliance: row.name,
      currentUnits: row.units,
      suggestedReductionPercent: percent,
      savedUnits,
      minutesPerDay: row.power ? Math.round((savedUnits * 60000) / row.power / BILLING_DAYS) : null,
      estimatedMonthlySavingsINR: fullCost - computeSlabCost(total - savedUnits, slabs)
    };
  });
}

module.exports = {
  clamp, sum, unitsOf, computeSlabCost, totalsBy, averageDaily, projectMonth,
  findAnomalies, buildForecast, buildTips, unitsForCost, forecastRisk, buildSavingsPlan
};
