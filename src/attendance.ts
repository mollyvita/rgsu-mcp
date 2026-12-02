import { clean, page } from "./pages.ts";
import type { PortalResponse } from "./portal.ts";

export function readDisciplineList(response: PortalResponse) {
  const { $, main } = page(response);
  const disciplines = new Map<string, { id: string; name: string }>();
  for (const link of main.find('.study-table__row a[href*="/study/journal?"]').toArray()) {
    const href = $(link).attr("href");
    if (!href) continue;
    try {
      const url = new URL(href, response.url);
      const id = url.searchParams.get("discipline_id");
      if (url.origin !== response.url.origin || url.pathname !== "/study/journal" || !id || !/^[\w-]{1,100}$/.test(id)) continue;
      const name = clean($(link).closest(".study-table__row").find(".study-table__row-text").text());
      if (name) disciplines.set(id, { id, name });
    } catch {
      continue;
    }
  }
  return [...disciplines.values()];
}

export function journalPath(id: string) {
  return `/study/journal?${new URLSearchParams({ discipline_id: id })}`;
}

export function readJournal(response: PortalResponse) {
  const { $, main } = page(response);
  const counts = { present: 0, absent: 0, unrecorded: 0 };
  const lessons = main.find("tr.table__lecture-tr").toArray().map(row => {
    const value = (selector: string) => clean($(row).find(selector).text());
    const label = value(".table__lecture-visit");
    const attendance = /^не был[аи]?$/iu.test(label) ? "absent" : /^был[аи]?$/iu.test(label) ? "present" : "unrecorded";
    counts[attendance]++;
    return {
      number: value(".table__lecture-number"),
      date: value(".table__lecture-date"),
      type: value(".table__lecture-type"),
      result: value(".table__lecture-status"),
      attendance, label,
    };
  });
  return { counts, lessons };
}
