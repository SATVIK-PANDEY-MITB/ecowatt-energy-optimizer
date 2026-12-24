const { z } = require("zod");
const { isRealDay } = require("./dates");
const { CHANNELS } = require("./notifications");

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const text = (label, max) => z.string({ error: `${label} is required` }).trim()
  .min(1, `${label} is required`).max(max, `${label} must be ${max} characters or fewer`);

// z.coerce would turn null, "" and true into numbers, so only real numbers and numeric strings pass.
const number = label => z.union([z.number(), z.string().trim().regex(/^-?\d+(\.\d+)?$/).transform(Number)],
  { error: `${label} must be a number` });

const power = number("Power").pipe(z.number().positive("Power must be above 0").max(100000, "Power must be 100,000 W or less"));
const hours = number("Hours").pipe(z.number().positive("Hours must be above 0").max(24, "Hours must be 24 or less"));
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Month must look like 2026-04");
// A full timestamp is accepted and reduced to its day.
const day = z.string().transform(value => value.slice(0, 10))
  .refine(value => isRealDay(value) && value >= "2000-01-01", "Date must be a real day like 2026-04-06");
const email = z.string({ error: "Email is required" }).trim().toLowerCase().max(160).pipe(z.email("Enter a valid email address"));
const newPassword = z.string({ error: "Password is required" }).min(8, "Password must be at least 8 characters")
  .refine(value => Buffer.byteLength(value) <= 72, "Password must be 72 bytes or fewer");
const intervalMinutes = number("Interval").pipe(z.number().int("Interval must be a whole number")
  .min(15, "Interval minutes must be at least 15").max(10080, "Interval must be 7 days or less"));
const channels = z.array(z.enum(CHANNELS)).min(1, "Choose at least one channel").transform(list => [...new Set(list)]);
const intInRange = (fallback, min, max) => z.coerce.number().catch(fallback)
  .transform(value => Math.min(Math.max(Math.round(value) || fallback, min), max));

const schemas = {
  id: z.object({ id: z.coerce.number({ error: "Invalid id" }).int("Invalid id").positive("Invalid id") }),
  register: z.object({ email, password: newPassword, name: text("Name", 80).optional().or(z.literal("").transform(() => undefined)) }),
  login: z.object({ email, password: z.string({ error: "Password is required" }).min(1, "Password is required").max(128) }),
  guest: z.object({ sample: z.boolean().optional() }),
  deleteAccount: z.object({ password: z.string().max(128).optional() }),
  addAppliance: z.object({ name: text("Name", 80), power, category: text("Category", 40).optional().or(z.literal("").transform(() => undefined)) }),
  updateAppliance: z.object({ name: text("Name", 80).optional(), power: power.optional(), category: text("Category", 40).optional() })
    .refine(value => Object.values(value).some(item => item !== undefined), "No appliance changes provided"),
  addUsage: z.object({ appliance_id: z.coerce.number({ error: "Choose an appliance" }).int().positive("Choose an appliance"), hours, date: day.optional() }),
  updateUsage: z.object({ hours: hours.optional(), date: day.optional() })
    .refine(value => value.hours !== undefined || value.date !== undefined, "No usage changes provided"),
  budget: z.object({ month: month.optional(), budget: number("Budget").pipe(z.number().positive("Budget must be a positive number").max(10000000, "Budget is too large")) }),
  monthQuery: z.object({ month: month.optional() }),
  rangeQuery: z.object({ start: day.optional(), end: day.optional(), limit: intInRange(500, 1, 1000).optional() })
    .refine(value => !value.start || !value.end || value.start <= value.end, "Start date must be on or before the end date"),
  daysQuery: z.object({ days: intInRange(30, 1, 90).optional() }),
  whatIfQuery: z.object({ days: intInRange(30, 7, 90).optional(), deltaPercent: number("Change").pipe(z.number().min(-90).max(100)).optional() }),
  simulate: z.object({
    appliance_id: z.coerce.number({ error: "Choose an appliance" }).int().positive("Choose an appliance"),
    hours: number("Hours").pipe(z.number().min(-744).max(744)),
    per: z.enum(["day", "month"]).optional()
  }).refine(value => value.per !== "day" || Math.abs(value.hours) <= 24, "Hours per day must be 24 or less"),
  sustainability: z.object({ month: month.optional(), emissionFactor: number("Emission factor").pipe(z.number().min(0.01).max(2.5)).optional() }),
  preferences: z.object({ browser: z.boolean().optional(), inApp: z.boolean().optional() }),
  digestSchedule: z.object({ enabled: z.boolean(), intervalMinutes: intervalMinutes.optional(), channels: channels.optional() }),
  digestEnable: z.object({ intervalMinutes: intervalMinutes.optional(), channels: channels.optional() }),
  digestRun: z.object({ month: month.optional() }),
  testDelivery: z.object({ channels: channels.optional(), subject: text("Subject", 120).optional(), message: text("Message", 500).optional() }),
  retryFailed: z.object({ limit: intInRange(25, 1, 100).optional() })
};

function parse(schema, input) {
  const result = schemas[schema].safeParse(input ?? {});
  if (!result.success) throw new HttpError(400, result.error.issues[0].message);
  return result.data;
}

const listLimit = (value, fallback, max) => Math.min(Math.max(Number.parseInt(value, 10) || fallback, 1), max);

module.exports = { parse, HttpError, listLimit };
