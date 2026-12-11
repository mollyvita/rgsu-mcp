import { load } from "cheerio/slim";
import { z } from "zod";
import { PortalError, portalUrl, type RelayPortal } from "./portal.ts";

const lesson = z.object({
  name: z.string(),
  teacher: z.string().nullable().optional(),
  name_group: z.string().nullable().optional(),
  sub_group_code: z.string().nullable().optional(),
  dateStart: z.string(),
  dateEnd: z.string(),
  type: z.string().nullable().optional(),
  caption: z.string().nullable().optional(),
  aud_num: z.string().nullable().optional(),
  aud_address: z.string().nullable().optional(),
  Online: z.boolean().optional(),
});
const day = z.object({
  date: z.string(),
  day: z.object({ ru: z.string() }),
  body: z.array(lesson),
});
const schedule = z.object({
  schedule: z.union([z.record(day), z.array(day)]).nullable().optional(),
  period_text: z.string().optional(),
  week_type: z.string().optional(),
  next_date: z.string().optional(),
  previous_date: z.string().optional(),
  message: z.string().optional(),
});

export const dateParam = z.string().date().optional().describe("Start date in YYYY-MM-DD; defaults to today in Moscow");
export const modeParam = z.enum(["day", "week", "month"]).default("week");
export const teacherIdParam = z.string().regex(/^[a-z\d_-]{1,100}$/i).describe("Teacher ID from search_teachers");
type Mode = z.infer<typeof modeParam>;

function today(): string {
  const parts = new Intl.DateTimeFormat("en", { timeZone: "Europe/Moscow", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts();
  const part = (name: Intl.DateTimeFormatPartTypes) => parts.find(({ type }) => type === name)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export function readSchedule(payload: unknown, mode: Mode, date: string) {
  const parsed = schedule.safeParse(payload);
  if (!parsed.success || (!parsed.data.schedule && !parsed.data.message)) {
    throw new PortalError("RGSU returned an unknown schedule format");
  }
  const { schedule: raw, period_text, week_type, next_date, previous_date, message } = parsed.data;
  const days = Object.values(raw ?? {}).filter(day => mode !== "day" || day.date === date);
  return {
    mode, date, period: period_text, weekType: week_type, nextDate: next_date, previousDate: previous_date, message,
    days: days.map(({ day, date, body }) => ({ date, weekday: day.ru, lessons: body })),
  };
}

export async function fetchSchedule(portal: RelayPortal, path: string, mode: Mode, date = today()) {
  const page = await portal.get(path);
  const $ = load(page.text());
  const csrf = $('meta[name="csrf-token"]').attr("content");
  if (!csrf || !$(".js-schedule-page").length) throw new PortalError("RGSU schedule page changed");
  const url = portalUrl(path);
  url.searchParams.set("startDate", date);
  url.searchParams.set("mode", mode);
  const response = await portal.request(url.href, {
    form: new URLSearchParams(),
    headers: { Accept: "application/json", "X-CSRF-TOKEN": csrf, Referer: page.url.href },
  });
  if (response.status >= 400) throw new PortalError(`RGSU schedule returned HTTP ${response.status}`);
  return readSchedule(response.json(), mode, date);
}
