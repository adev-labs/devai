const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
// cron → plain English: "daily 09:00", "Mon–Fri 08:30", "day 1 of the month 09:00", "every 15 min". Anything else as is.
export function cronText(cron: string | null): string {
  if (!cron) return "";
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return cron;
  const [m, h, dom, mon, dow] = parts as [string, string, string, string, string];
  const num = (x: string) => /^\d+$/.test(x);
  let time: string;
  if (num(m) && num(h)) time = `${h.padStart(2, "0")}:${m.padStart(2, "0")}`;
  else if (/^\*\/\d+$/.test(m) && h === "*") return `every ${m.slice(2)} min`;
  else if (num(m) && /^\*\/\d+$/.test(h)) time = `every ${h.slice(2)} h`;
  else if (num(m) && h === "*") return `hourly at :${m.padStart(2, "0")}`;
  else return cron;
  const dayName = (x: string) => (num(x) ? DOW[Number(x)] : undefined);
  const dowText = dow.split(",").map((part) => {
    const [a, b] = part.split("-");
    return b !== undefined ? (dayName(a!) && dayName(b) ? `${dayName(a!)}–${dayName(b)}` : undefined) : dayName(part);
  });
  if (mon !== "*") return cron;
  if (dom === "*" && dow === "*") return time.startsWith("every") ? time : `daily ${time}`;
  if (dom === "*" && dowText.every(Boolean)) return `${dowText.join(", ")} ${time}`;
  if (num(dom) && dow === "*") return `day ${dom} of the month ${time}`;
  return cron;
}
