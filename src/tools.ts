import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { journalPath, readDisciplineList, readJournal } from "./attendance.ts";
import { page, readDocumentCard, readMain, readProfile, readTeachers } from "./pages.ts";
import { PortalError, withPortal, type Env, type RelayPortal } from "./portal.ts";
import { dateParam, fetchSchedule, modeParam, teacherIdParam } from "./schedule.ts";

const studySections = {
  active_disciplines: "/disciplines-active",
  completed_disciplines: "/disciplines-passed",
  academic_debts: "/academ-debts",
  calendar: "/schedule-educational-process",
  final_certification: "/gia",
  study_chat: "/study/chat",
} as const;
const documentSections = {
  catalog: "/request/document",
  requests: "/request/log",
  certificate: "/certificate",
} as const;
const serviceSections = {
  dormitory: "/dormitory",
  scholarship: "/scholarship",
  portfolio: "/portfolio",
  briefing: "/briefing",
  checklist: "/check-list",
  military: "/military",
  committee: "/committee",
  instructions: "/instructions",
  articles: "/my-articles",
  science_library: "/science-library",
  employment: "/employment",
} as const;
const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };

export function registerTools(server: McpServer, env: Env) {
  function tool<S extends z.ZodRawShape, T>(
    name: string,
    description: string,
    inputSchema: S,
    call: (portal: RelayPortal, args: z.infer<z.ZodObject<S>>) => Promise<T>,
  ) {
    server.registerTool(name, { description, inputSchema: z.object(inputSchema), annotations: readOnly }, async args => {
      try {
        const data = await withPortal(env, portal => call(portal, args));
        return { content: [{ type: "text", text: JSON.stringify(data) }] };
      } catch (error) {
        const text = error instanceof PortalError ? error.message : "The RGSU request could not be processed";
        return { isError: true, content: [{ type: "text", text }] };
      }
    });
  }

  tool("get_schedule", "Get the student's personal schedule by day, week, or month.", { date: dateParam, mode: modeParam },
    (portal, { date, mode }) => fetchSchedule(portal, "/schedule", mode, date));

  tool("search_teachers", "Look up RGSU teachers; returns IDs for get_teacher_schedule.", {
    query: z.string().trim().min(1).max(100),
  }, async (portal, { query }) => readTeachers(await portal.get(`/schedule/teachers?${new URLSearchParams({ q: query })}`)));

  tool("get_teacher_schedule", "Get a teacher's schedule by day, week or month.", {
    teacher_id: teacherIdParam, date: dateParam, mode: modeParam,
  }, (portal, { teacher_id, date, mode }) => fetchSchedule(portal, `/schedule/teachers/${teacher_id}`, mode, date));

  tool("list_disciplines", "List active disciplines with IDs for the attendance journal.", {}, async portal =>
    readDisciplineList(await portal.get("/disciplines-active")));

  tool("get_attendance", "Get lesson attendance and missed-class counts for one active discipline. Call list_disciplines first.", {
    discipline_id: z.string().regex(/^[\w-]{1,100}$/).describe("An ID from list_disciplines"),
  }, async (portal, { discipline_id }) => {
    const disciplines = readDisciplineList(await portal.get("/disciplines-active"));
    const discipline = disciplines.find(({ id }) => id === discipline_id);
    if (!discipline) throw new PortalError("RGSU did not list that discipline for this account");
    return { discipline, ...readJournal(await portal.get(journalPath(discipline_id))) };
  });

  tool("get_absences", "Count missed classes across active disciplines. Request the next offset if the result is paginated. Unrecorded classes are not counted as absences.", {
    offset: z.number().int().nonnegative().default(0),
    limit: z.number().int().min(1).max(20).default(20),
  }, async (portal, { offset, limit }) => {
    const subjects = readDisciplineList(await portal.get("/disciplines-active"));
    const disciplines = [];
    const counts = { present: 0, absent: 0, unrecorded: 0 };
    for (const item of subjects.slice(offset, offset + limit)) {
      await new Promise(resolve => setTimeout(resolve, 500));
      const journal = readJournal(await portal.get(journalPath(item.id)));
      for (const key of ["present", "absent", "unrecorded"] as const) counts[key] += journal.counts[key];
      disciplines.push({ ...item, ...journal.counts });
    }
    const end = offset + disciplines.length;
    return { counts, disciplines, totalDisciplines: subjects.length, nextOffset: end < subjects.length ? end : null };
  });

  tool("get_grades", "Read grades from the portal's grade service. Use get_study_section for completed disciplines and academic debts.", {}, async portal => {
    const view = await portal.get("/disciplines-passed");
    const { $ } = page(view);
    const token = $('meta[name="csrf-token"]').attr("content");
    if (!token) throw new PortalError("RGSU grades page changed");
    const reply = await portal.get("/grades/get/", { Accept: "application/json", "X-CSRF-TOKEN": token, Referer: view.url.href });
    const data = z.object({ grades: z.array(z.unknown()) }).safeParse(reply.json());
    if (!data.success) throw new PortalError("RGSU returned an unknown grades format");
    return data.data;
  });

  tool("get_profile", "Read the student's profile, including enrollment and contact details.", {}, async portal =>
    readProfile(await portal.get("/student/profile")));
  tool("get_notifications", "Read notifications without marking them as read.", {}, async portal =>
    readMain(await portal.get("/notification")));
  tool("get_payments", "Read payment plan, balances, and payment information without making a payment.", {}, async portal =>
    readMain(await portal.get("/student/payment")));

  tool("get_study_section", "Read course lists, academic debts, academic calendar, final certification, or the study chat overview.", {
    section: z.enum(["active_disciplines", "completed_disciplines", "academic_debts", "calendar", "final_certification", "study_chat"]),
  }, async (portal, { section }) => readMain(await portal.get(studySections[section])));

  tool("get_documents", "Read the document catalog, document and application request history, online certificate page, or student ID and record book previews. Never creates a request or downloads a PDF.", {
    section: z.enum(["catalog", "requests", "certificate", "student_id", "record_book"]).default("catalog"),
  }, async (portal, { section }) => {
    if (section === "student_id" || section === "record_book") {
      return readDocumentCard(await portal.get("/student/profile"), section);
    }
    return readMain(await portal.get(documentSections[section]));
  });

  tool("get_student_service", "Read a student service page. Does not submit forms, refresh data, or start SSO.", {
    section: z.enum(["dormitory", "scholarship", "portfolio", "briefing", "checklist", "military", "committee", "instructions", "articles", "science_library", "employment"]),
  }, async (portal, { section }) => readMain(await portal.get(serviceSections[section])));
}
