import { decodeEntities } from './entities';
import * as z from 'zod/v4';
import { text, tool } from './mcp';

export const EXAM_SCHEDULE = 'https://tools.students.ubc.ca/exam-schedule/';
const MAX_ROWS = 200;

// The page is one public HTML table holding every exam of the season; the browser pages through it.
// ponytail: regex over the table's column classes; breaks if Student Services rebuilds the page.
const ROW =
  /class="column-2">(.*?)<\/td><td class="column-3">(.*?)<\/td><td class="column-4">(.*?)<\/td><td class="column-5">(.*?)<\/td><td class="column-6">(.*?)<\/td>/gs;
const clean = (s: string) => decodeEntities(s.replace(/<[^>]+>/g, '')).trim();
/** "MATH_V 300.101", "math 300 101" and "MATH300" all reduce to the same prefix. */
const key = (s: string) => s.toUpperCase().replace(/_V\b/, '').replace(/[^A-Z0-9]/g, '');

export const examSchedule = tool({
  name: 'ubc_exam_schedule',
  title: 'UBC exam schedule',
  description: `Look up UBC Vancouver final exams by course on the public exam schedule (${EXAM_SCHEDULE}): date and time (Pacific), room, alpha split (which last names sit in which room) and notes such as date changes and cancellations. It only holds the exam season currently posted. The signed-in student's own exams are also in Workday.`,
  inputSchema: z.object({
    courses: z
      .array(z.string().min(2))
      .min(1)
      .max(20)
      .describe('Course codes, optionally with a section: ["MATH 300", "CPSC 110 101", "EOSC_V 118.99A"]. A shorter code matches more, e.g. "MATH 3" is every 300-level Math exam.'),
  }),
  async run({ courses }) {
    const r = await fetch(EXAM_SCHEDULE, { signal: AbortSignal.timeout(30_000) });
    if (!r.ok) throw new Error(`The exam schedule answered ${r.status}.`);
    const rows = [...(await r.text()).matchAll(ROW)].map((m) => m.slice(1).map(clean));
    if (!rows.length) throw new Error(`Found no exams on ${EXAM_SCHEDULE}; the page may have changed.`);
    const out = ['| Course | Date and time | Room | Alpha split | Notes |', '|---|---|---|---|---|'];
    const missing: string[] = [];
    let found = 0;
    for (const course of courses) {
      const hits = rows.filter(([name]) => key(name).startsWith(key(course)));
      if (!hits.length) missing.push(course);
      for (const row of hits) if (found++ < MAX_ROWS) out.push(`| ${row.join(' | ')} |`);
    }
    if (found > MAX_ROWS) out.push(`\n[${found - MAX_ROWS} more rows; ask for fewer or more specific courses]`);
    if (missing.length) out.push(`\nNo exam listed for ${missing.join(', ')}. The course may have no final, be in another term, or have its exam set by the instructor.`);
    return [text(found ? out.join('\n') : out.slice(2).join('\n').trim())];
  },
});
