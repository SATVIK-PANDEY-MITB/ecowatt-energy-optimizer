// Text that starts like a formula is prefixed so spreadsheets show it instead of running it.
function cell(value) {
  let text = String(value ?? "");
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

function toCsv(headers, rows) {
  return [headers.join(","), ...rows.map(row => headers.map(header => cell(row[header])).join(","))].join("\n");
}

module.exports = { toCsv };
