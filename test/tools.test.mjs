import assert from "node:assert/strict";
import { timingSafeEqual } from "node:crypto";
import test from "node:test";
import { readDisciplineList, readJournal } from "../src/attendance.ts";
import worker from "../src/index.ts";
import { readDocumentCard, readMain, readProfile, readTeachers } from "../src/pages.ts";
import { PortalResponse } from "../src/portal.ts";
import { fetchSchedule, readSchedule } from "../src/schedule.ts";

const base = "https://my.rgsu.net";

function response(html, path = "/") {
  return new PortalResponse({ status: 200, body: Buffer.from(html).toString("base64"), headers: {} }, new URL(path, base));
}

test("maps only genuine journal links and distinguishes absence from missing marks", () => {
  const disciplines = readDisciplineList(response(`<main>
    <div class="study-table__row"><span class="study-table__row-text">Математика</span>
      <a href="/study/journal?discipline_id=first-id">Journal</a>
      <a href="https://other.example/study/journal?discipline_id=external">Other</a>
    </div></main>`));
  assert.deepEqual(disciplines, [{ id: "first-id", name: "Математика" }]);
  const journal = readJournal(response(`<main><table>
    <tr class="table__lecture-tr"><td class="table__lecture-date">1 декабря 2026</td>
      <td class="table__lecture-visit"><span>Не был</span></td></tr>
    <tr class="table__lecture-tr"><td class="table__lecture-visit">Был</td></tr>
    <tr class="table__lecture-tr"><td class="table__lecture-visit">—</td></tr>
  </table></main>`));
  assert.deepEqual(journal.counts, { present: 1, absent: 1, unrecorded: 1 });
  assert.equal(journal.lessons[0].date, "1 декабря 2026");
  assert.equal(journal.lessons[0].attendance, "absent");
});

test("posts the verified schedule query, filters one day and omits conferencing details", async () => {
  const first = { date: "2026-12-01", day: { ru: "Вторник" }, body: [] };
  const expected = {
    date: "2026-12-02", day: { ru: "Среда" }, body: [{
      name: "Математика", dateStart: "09:00", dateEnd: "10:30", aud_num: "101",
      teacher_data: { vks_links: "https://meeting.example/private" },
    }],
  };
  const client = {
    get: async () => response('<meta name="csrf-token" content="fake"><main class="js-schedule-page"></main>', "/schedule"),
    request: async (url, options) => {
      assert.equal(url, `${base}/schedule?startDate=2026-12-02&mode=day`);
      assert.equal(options.headers["X-CSRF-TOKEN"], "fake");
      assert.equal(options.form.toString(), "");
      return { status: 200, json: () => ({ schedule: { first, expected } }) };
    },
  };
  const result = await fetchSchedule(client, "/schedule", "day", "2026-12-02");
  assert.equal(result.days.length, 1);
  assert.equal(result.days[0].date, "2026-12-02");
  assert.equal(result.days[0].lessons[0].aud_num, "101");
  assert.equal("teacher_data" in result.days[0].lessons[0], false);
  assert.throws(() => readSchedule({ unrelated: true }, "week", "2026-12-02"), /unknown schedule format/);
});

test("extracts structured views and keeps only same-origin link paths", () => {
  const data = readMain(response(`<main><h1>Documents</h1><p>Summary</p>
    <table><tr><th>Status</th></tr><tr><td>Done</td></tr></table>
    <script>secret</script><a href="/detail?key=secret">Detail</a><a href="https://elsewhere.example">Other</a>
  </main>`));
  assert.deepEqual(data.tables[0].rows, [["Status"], ["Done"]]);
  assert.deepEqual(data.links, [{ text: "Detail", path: "/detail" }]);
  assert.match(data.text, /Summary/);
  assert.doesNotMatch(data.text, /secret/);
  const profile = readProfile(response('<main><h1>Профиль</h1><span class="profile__person-name">Ф.И.О.</span><dl id="item-group"><dt>Группа</dt><dd>Тест</dd></dl></main>'));
  assert.deepEqual(profile, { name: "Ф.И.О.", fields: [{ label: "Группа", value: "Тест" }] });
  const teachers = readTeachers(response('<main><table><tr><td>1</td><td><a href="/schedule/teachers/0abc-id">И. И.</a></td><td>Факультет</td></tr></table></main>'));
  assert.deepEqual(teachers.teachers, [{ id: "0abc-id", name: "И. И.", department: "Факультет" }]);
  const card = readDocumentCard(response(`<div id="popup-id-card"><h2 class="popup__title">Билет</h2>
    <div class="popup__main">Preview <form method="GET" action="/student-id/export-to-pdf?key=secret">
    <input value="another-secret"></form></div></div>`), "student_id");
  assert.deepEqual(card, { title: "Билет", text: "Preview", pdfPath: "/student-id/export-to-pdf" });
});

test("requires the MCP bearer token and registers read-only tools", async (t) => {
  Object.defineProperty(crypto.subtle, "timingSafeEqual", { value: timingSafeEqual, configurable: true });
  t.after(() => { delete crypto.subtle.timingSafeEqual; });
  const url = "http://localhost/mcp";
  assert.equal((await worker.fetch(new Request(url), {})).status, 401);
  assert.equal((await worker.fetch(new Request(url + "?key=test-token"), { MCP_AUTH_TOKEN: "test-token" })).status, 401);
  const response = await worker.fetch(new Request(url, {
    method: "POST",
    headers: { Authorization: "Bearer test-token", "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  }), { MCP_AUTH_TOKEN: "test-token" });
  assert.equal(response.status, 200);
  const { result } = await response.json();
  for (const name of ["get_schedule", "get_attendance", "get_absences", "get_grades", "get_documents"]) {
    assert.equal(result.tools.find(tool => tool.name === name)?.annotations.readOnlyHint, true);
  }
});
