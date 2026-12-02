export type AudienceId = "us" | "europe" | "australia" | "middle-east" | "pakistan";

export type Country = { code: string; name: string };

export type Audience = {
  id: AudienceId;
  name: string;
  tier: "primary" | "secondary" | "third";
  countries: Country[];
  /** Google News English edition used for this audience. */
  news: { hl: string; gl: string; ceid: string };
  /** Time zone used for publish slots and busy hours. */
  tz: string;
  tzLabel: string;
  /** Local hour when planned posts go out (people read before work). */
  publishHour: number;
  /** Local working hours, when LinkedIn shares get seen. */
  busy: [number, number];
  spelling: "US English" | "UK English";
  /** Pakistan focuses mostly on industrial topics (CEO review). Other audiences see everything. */
  focus?: { subs: string[]; note: string };
};

export const AUDIENCES: Audience[] = [
  {
    id: "us",
    name: "United States",
    tier: "primary",
    countries: [{ code: "US", name: "United States" }],
    news: { hl: "en-US", gl: "US", ceid: "US:en" },
    tz: "America/New_York",
    tzLabel: "ET",
    publishHour: 7,
    busy: [9, 17],
    spelling: "US English",
  },
  {
    id: "europe",
    name: "Europe",
    tier: "primary",
    countries: [
      { code: "GB", name: "United Kingdom" },
      { code: "DE", name: "Germany" },
      { code: "NL", name: "Netherlands" },
      { code: "IE", name: "Ireland" },
      { code: "FR", name: "France" },
    ],
    news: { hl: "en-GB", gl: "GB", ceid: "GB:en" },
    tz: "Europe/Berlin",
    tzLabel: "CET",
    publishHour: 7,
    busy: [9, 17],
    spelling: "UK English",
  },
  {
    id: "australia",
    name: "Australia",
    tier: "secondary",
    countries: [{ code: "AU", name: "Australia" }],
    news: { hl: "en-AU", gl: "AU", ceid: "AU:en" },
    tz: "Australia/Sydney",
    tzLabel: "AET",
    publishHour: 7,
    busy: [9, 17],
    spelling: "UK English",
  },
  {
    id: "middle-east",
    name: "Middle East",
    tier: "third",
    countries: [
      { code: "AE", name: "United Arab Emirates" },
      { code: "SA", name: "Saudi Arabia" },
      { code: "QA", name: "Qatar" },
    ],
    news: { hl: "en-AE", gl: "AE", ceid: "AE:en" },
    tz: "Asia/Dubai",
    tzLabel: "GST",
    publishHour: 7,
    busy: [9, 17],
    spelling: "UK English",
  },
  {
    id: "pakistan",
    name: "Pakistan",
    tier: "third",
    countries: [{ code: "PK", name: "Pakistan" }],
    news: { hl: "en-PK", gl: "PK", ceid: "PK:en" },
    tz: "Asia/Karachi",
    tzLabel: "PKT",
    publishHour: 8,
    busy: [10, 18],
    spelling: "UK English",
    focus: {
      subs: [
        "industrial-iot", "iot-product-development", "robotics-development", "custom-hardware-development", "rf-microwave-engineering",
        "computer-vision", "predictive-ai", "ai-automation", "erp-business-systems", "workflow-automation", "ai-powered-operations",
      ],
      note: "Pakistan focuses mostly on Industrial IoT, manufacturing AI and ERP/automation.",
    },
  },
];

export const TIER_LABEL: Record<Audience["tier"], string> = { primary: "Primary", secondary: "Secondary", third: "Third" };
export const TIER_WEIGHT: Record<Audience["tier"], number> = { primary: 100, secondary: 80, third: 65 };

export function getAudience(id: string | null | undefined): Audience | undefined {
  return AUDIENCES.find((a) => a.id === id);
}

export function audienceForCountry(code: string): Audience | undefined {
  return AUDIENCES.find((a) => a.countries.some((c) => c.code === code.toUpperCase()));
}

/** True when the selection is inside the audience's focus (always true without a focus list). */
export function inFocus(audience: Audience, subSlug?: string | null, serviceSlug?: string | null): boolean {
  if (!audience.focus) return true;
  if (subSlug) return audience.focus.subs.includes(subSlug);
  if (serviceSlug === "robotics-connected-systems") return true;
  return false;
}

/* ---------- time zone helpers (no libraries; DST handled by Intl) ---------- */

function parts(date: Date, tz: string) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    weekday: "short",
  });
  const out: Record<string, string> = {};
  for (const p of fmt.formatToParts(date)) out[p.type] = p.value;
  return {
    year: Number(out.year),
    month: Number(out.month),
    day: Number(out.day),
    hour: Number(out.hour),
    minute: Number(out.minute),
    second: Number(out.second),
    weekday: out.weekday,
  };
}

function offsetMinutes(date: Date, tz: string): number {
  const p = parts(date, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - date.getTime()) / 60000);
}

/** Converts a wall-clock time in a time zone to a real instant. */
export function zonedTime(year: number, month: number, day: number, hour: number, minute: number, tz: string): Date {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  let t = guess - offsetMinutes(new Date(guess), tz) * 60000;
  const second = guess - offsetMinutes(new Date(t), tz) * 60000;
  if (second !== t) t = second;
  return new Date(t);
}

export function formatIn(date: Date, tz: string, opts: Intl.DateTimeFormatOptions = {}): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23", ...opts }).format(date);
}

export const PKT = "Asia/Karachi";

/** Next planned publish slot for an audience: its local publish hour, weekdays only. */
export function nextSlot(audience: Audience, now: Date, minLeadMinutes = 30): Date {
  const local = parts(now, audience.tz);
  for (let addDays = 0; addDays < 8; addDays++) {
    const base = new Date(Date.UTC(local.year, local.month - 1, local.day + addDays));
    const slot = zonedTime(base.getUTCFullYear(), base.getUTCMonth() + 1, base.getUTCDate(), audience.publishHour, 0, audience.tz);
    const weekday = parts(slot, audience.tz).weekday;
    if (weekday === "Sat" || weekday === "Sun") continue;
    if (slot.getTime() - now.getTime() >= minLeadMinutes * 60000) return slot;
  }
  return new Date(now.getTime() + 24 * 3600000);
}

/** "Tue 07:00 ET = 17:00 PKT" */
export function slotLabel(audience: Audience, slot: Date): string {
  const local = formatIn(slot, audience.tz, { weekday: "short" });
  if (audience.tz === PKT) return `${local} PKT`;
  const pk = formatIn(slot, PKT, { weekday: "short" });
  return `${local} ${audience.tzLabel} = ${pk} PKT`;
}

/** Busy hours shown in Pakistan time, e.g. "19:00–03:00 PKT". */
export function busyHoursPkt(audience: Audience, now: Date): string {
  const p = parts(now, audience.tz);
  const start = zonedTime(p.year, p.month, p.day, audience.busy[0], 0, audience.tz);
  const end = zonedTime(p.year, p.month, p.day, audience.busy[1], 0, audience.tz);
  return `${formatIn(start, PKT)}–${formatIn(end, PKT)} PKT`;
}

export function localNow(audience: Audience, now: Date): string {
  return formatIn(now, audience.tz, { weekday: "short" });
}
