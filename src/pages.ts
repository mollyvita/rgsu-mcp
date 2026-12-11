import { load } from "cheerio/slim";
import type { PortalResponse } from "./portal.ts";
import { PortalError } from "./portal.ts";

export function clean(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function page(response: PortalResponse) {
  const $ = load(response.text());
  const main = $("main").first();
  if (!main.length || $("form").has('input[name="_token"][type="hidden"]').has('input[name="password"]').length) {
    throw new PortalError("RGSU did not return the expected page");
  }
  main.find("script, style, noscript, template, .popup, [hidden], [aria-hidden=true]").remove();
  return { $, main };
}

export function readMain(response: PortalResponse) {
  const { $, main } = page(response);
  const title = clean(main.find("h1").first().text());
  const tables = main.find("table").slice(0, 15).toArray().map(table => {
    const rows = $(table).find("tr").toArray();
    const selected = rows.slice(0, 100);
    return {
      rows: selected.map(row => $(row).children("th,td").toArray().map(cell => clean($(cell).text()))),
      ...(rows.length > selected.length && { truncated: true }),
    };
  });
  const links = [...new Map(main.find("a[href]").toArray().flatMap(link => {
    const text = clean($(link).text()).slice(0, 250);
    const href = $(link).attr("href") ?? "";
    if (!text || !href || href.startsWith("#")) return [];
    try {
      const url = new URL(href, response.url);
      if (url.origin !== response.url.origin || url.username || url.password) return [];
      return [[url.pathname, { text, path: url.pathname }] as const];
    } catch {
      return [];
    }
  })).values()].slice(0, 40);
  main.find("table").remove();
  main.find("br").replaceWith("\n");
  main.find("p,li,dt,dd,section,article,div,h1,h2,h3,h4").each((_, node) => { $(node).before("\n").after("\n"); });
  const text = main.text().split("\n").map(clean).filter(Boolean).join("\n");
  return { title, text: text.slice(0, 12_000), tables, links, ...(text.length > 12_000 && { truncated: true }) };
}

export function readProfile(response: PortalResponse) {
  const { $, main } = page(response);
  const fields = main.find("dl[id^='item-']").toArray().map(field => ({
    label: clean($(field).find("dt").text()),
    value: clean($(field).find("dd").text()),
  })).filter(({ label, value }) => label && value);
  const name = clean(main.find(".profile__person-name").first().text());
  if (!fields.length) throw new PortalError("RGSU profile fields were not found");
  return { name, fields };
}

export function readTeachers(response: PortalResponse) {
  const { $, main } = page(response);
  const teachers = main.find("table tr").toArray().flatMap(row => {
    const item = $(row);
    const link = item.find('a[href*="/schedule/teachers/"]').first();
    const href = link.attr("href");
    if (!href) return [];
    try {
      const dest = new URL(href, response.url);
      const id = /^\/schedule\/teachers\/([a-z\d_-]+)$/i.exec(dest.pathname)?.[1];
      if (dest.origin !== response.url.origin || !id) return [];
      return [{ id, name: clean(link.text()), department: clean(item.children("td").last().text()) }];
    } catch {
      return [];
    }
  });
  return { teachers, hasMore: main.find('a[rel="next"], a[aria-label*="Next"]').length > 0 };
}

export function readDocumentCard(response: PortalResponse, kind: "student_id" | "record_book") {
  const $ = load(response.text());
  const card = $(kind === "student_id" ? "#popup-id-card" : "#popup-credit-book");
  if (!card.length) throw new PortalError("RGSU document card is unavailable");
  const title = clean(card.find(".popup__title").first().text());
  const body = card.find(".popup__main").first();
  body.find("script, style, input, svg, img, button, [hidden], [aria-hidden=true]").remove();
  const download = card.find("form[method='GET' i]").first();
  let pdfPath: string | undefined;
  if (download.length) {
    const url = new URL(download.attr("action") ?? "", response.url);
    if (url.origin === response.url.origin) pdfPath = url.pathname;
  }
  return { title, text: clean(body.text()).slice(0, 5_000), pdfPath };
}
