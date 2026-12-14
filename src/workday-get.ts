import * as z from 'zod/v4';
import { text, type Tool, tool } from './mcp';
import { render } from './render';
import { type Choices, MAX_GRID_ROWS, type Workday } from './workday';
import { type Choice, type FieldValue, pickChoice, sameLabel } from './workday-choices';
import { facetedSearch, PAGE_SIZE } from './workday-facets';
import { type Page, titleOf, widgets } from './workday-page';

/** Choices listed per prompt; the model can still pick one past this by its exact name. */
const MAX_CHOICES = 60;
const PROMPT_TYPES: Record<string, string> = {
  monikerListInput: '',
  textInput: 'text',
  numberInput: 'number',
  dateInput: 'date YYYY-MM-DD',
  checkBoxInput: 'true/false',
};

const promptFields = (p: Page) => Object.keys(PROMPT_TYPES).flatMap((kind) => widgets(p.body, kind));

/** Words in a task's name that mean it changes something. A page named like this never gets a form sent. */
const WRITES = /\b(add|apply|cancel|change|create|delete|drop|edit|enroll|maintain|manage|pay|print|register|remove|request|set up|submit|swap|update|withdraw)\b/i;

export function workdayGet(wd: Workday): Tool {
  return tool({
    name: 'workday_get',
    title: 'Open a Workday page',
    description: `Open a Workday page as the signed-in UBC student, by task id, path or URL, and get it as text: "label: value" lines, one JSON line per table row (up to ${MAX_GRID_ROWS} rows) and "- label (path)" lines for linked pages. Values that are links show their path in parentheses; pass it back to open it (a course, section, instructor, charge). Paths under /repository-doc/ are files: read them with workday_read_file.
Useful pages: 2998$28771 View My Courses (registrations, sections, meeting times, rooms, instructors), 2998$30300 View My Academic Record (grades, averages), 2997$11934 View My Grades, 2998$29782 View My Academic Progress, 2997$14514 View Evaluated Academic Requirements, 2997$19694 View Account Activity (balance, charges, payments), 2997$11318 View Statement, 2998$45124 View My Saved Schedules, 2998$34036 View My Registration Appointments, 2998$44123 View My Active Holds, 2997$1605 My Reports (generated PDFs such as statements), /ubc/unifiedinbox/initialinbox/2998$23221 Notifications, /ubc/unifiedinbox/initialinbox/2998$44084 My Tasks (to-dos), 23819$44 Academics and 2997$11931 Finances (menus of everything else). Anything else: workday_search.
Course search: 1422$5132 Find Course Sections (prompts: "Start Date within" as a term, e.g. "Future Periods > 2026-27 UBC-V Academic Year > 2026-27 Winter Term 2", and "Academic Level", e.g. "Undergraduate"; both are required), then search "CPSC_V 310" (subject codes end in _V for Vancouver, _O for Okanagan), filters like {"Section Status": "Open", "Meeting Days": "Tue Thu"} (Meeting Days values are whole patterns; an array matches any of them) and offset to page through results. 3005$2765 Find Courses works the same without prompts.
Reports that ask for parameters list each prompt with its type and choices; open them again with prompts, e.g. {"Academic Period": "2025-26 Winter Session (UBC-V)"}. Dates are YYYY-MM-DD, checkboxes true/false, and lists accept several values as an array. Prompts are only sent to reports, never to tasks that change anything.`,
    inputSchema: z.object({
      page: z.string().min(1).describe('Task id like "2998$28771", or a path like "/ubc/inst/15$363616/14847$15439"'),
      prompts: z
        .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.union([z.string(), z.number()]))]))
        .optional()
        .describe('For a report that asks for parameters: prompt label to its value (choice text, "Category > choice", date, number, text, true/false, or an array of choices)'),
      search: z.string().optional().describe('For a search page (Find Course Sections): the search text, e.g. "CPSC_V 310"'),
      filters: z
        .record(z.string(), z.union([z.string(), z.array(z.string())]))
        .optional()
        .describe('For a search page: filter name to a value or an array of values, e.g. {"Section Status": "Open", "Instructional Format": ["Lecture", "Seminar"]}'),
      offset: z.number().int().min(0).optional().describe(`For a search page: the first result to show; Workday sends ${PAGE_SIZE} at a time and long pages show fewer`),
    }),
    async run({ page, prompts, search, filters, offset }) {
      let p = await wd.page(page);
      if (prompts && Object.keys(prompts).length) p = await runReport(wd, p, prompts);
      if (search != null || filters || offset) await facetedSearch(wd, p, { search, filters, offset });
      return [text(render(p) + (await promptList(wd, p)))];
    },
  });
}

/**
 * Fills a report's prompts and runs it.
 *
 * Pressing OK on a Workday form is also how a drop or a withdrawal is submitted, so this first checks with Workday's
 * own search what the page is. It goes ahead only for a report, or a task named "View ...", whose name has no word
 * like "create" or "edit": Workday files Create Saved Schedule as a report, too.
 */
async function runReport(wd: Workday, p: Page, prompts: Record<string, FieldValue>): Promise<Page> {
  const title = titleOf(p);
  const listed = (title ? await wd.search(title) : []).find((r) => r.path.endsWith(`/task/${p.taskId}`));
  if (!listed || !(listed.type === 'Report' || /^View\b/i.test(listed.name)) || WRITES.test(listed.name))
    throw new Error(`${title ?? 'This page'} isn't a report, so prompts won't be sent: this server only reads.`);
  const fields = promptFields(p);
  for (const [name, wanted] of Object.entries(prompts)) {
    const field = fields.find((f) => sameLabel(f.label, name));
    if (!field) throw new Error(`No prompt "${name}". Prompts here: ${fields.map((f) => f.label).join(', ')}.`);
    await fill(wd, p, field, wanted);
  }
  return wd.submitReport(p);
}

/** Sets one prompt the way the web app does when you leave the field. */
async function fill(wd: Workday, p: Page, field: Page, wanted: FieldValue): Promise<void> {
  const id: string = field.id;
  if (field.widget === 'monikerListInput') {
    for (const one of [wanted].flat()) {
      const pick = await choose(wd, p, field, String(one));
      await wd.step(p, { _eventId_add: id, [id]: pick.instanceId, [`${pick.instanceId}_DID`]: pick.text, [`${pick.instanceId}_IID`]: pick.instanceId });
    }
    return;
  }
  let form: Record<string, string>;
  if (field.widget === 'checkBoxInput') {
    form = { [id]: /^(true|yes|y|1|on)$/i.test(String(wanted)) ? '1' : '0' };
  } else if (field.widget === 'dateInput') {
    const m = String(wanted).match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?$/);
    if (!m) throw new Error(`${field.label} takes a date like 2026-09-01 (optionally "2026-09-01 13:30").`);
    const [, Y, M, D, H = '0', min = '00'] = m;
    form = { [`${id}_Y`]: Y, [`${id}_M`]: M.padStart(2, '0'), [`${id}_D`]: D.padStart(2, '0') };
    if (field.dateTimePrecision && field.dateTimePrecision !== 'DAY') Object.assign(form, { [`${id}_H`]: H.padStart(2, '0'), [`${id}_m`]: min, [`${id}_s`]: '00', [`${id}_f`]: '00' });
  } else {
    form = { [id]: String(wanted) };
  }
  await wd.step(p, { ...form, _eventId_validate: id });
}

/**
 * Finds a prompt's choice by its text, or by a path through categories and sub-lists:
 * "Future Periods > 2026-27 UBC-V Academic Year > 2026-27 Winter Term 2". A miss lists the choices where it failed,
 * which is how the model looks inside a level.
 */
async function choose(wd: Workday, p: Page, field: Page, wanted: string): Promise<Choice> {
  const path = wanted.split('>').map((s) => s.trim()).filter(Boolean);
  let level = await wd.choices(p, field);
  for (const [i, part] of path.entries()) {
    const last = i === path.length - 1;
    const pool = !last || !level.items.length ? [...level.categories, ...level.items] : level.items;
    const found = pickChoice(pool, part, `the choices for ${field.label}${i ? ` under ${path.slice(0, i).join(' > ')}` : ''}`);
    if (last) return found;
    if (level.items.includes(found)) {
      if (!level.next) throw new Error(`"${found.text}" has nothing inside it; name it alone.`);
      level = await wd.choices(p, field, { choice: found, next: level.next });
    } else {
      level = await wd.choices(p, field, { choice: found });
    }
  }
  throw new Error(`Give a value for ${field.label}.`);
}

async function promptList(wd: Workday, p: Page): Promise<string> {
  let out = '';
  for (const field of promptFields(p)) {
    const kind = PROMPT_TYPES[field.widget];
    out += `\n\nPrompt "${field.label}"${field.required ? ' (required)' : ''}${kind ? `, ${kind}` : ''}`;
    if (kind || field.instances?.length) {
      const now = kind ? field.text || field.value : field.instances.map((i: Page) => i.text).join('; ');
      out += now !== undefined && now !== '' && typeof now !== 'object' ? `: ${now}` : '';
      continue;
    }
    const level = await wd.choices(p, field).catch((): Choices => ({ items: [], categories: [] }));
    // Long lists come in categories, and some choices open into sub-lists; the model names one with "A > B".
    const list = level.items.length ? level.items.map((c) => c.text + (level.next ? ' > ...' : '')) : level.categories.map((c) => `${c.text} > ...`);
    out += ', choices:';
    for (const c of list.slice(0, MAX_CHOICES)) out += `\n- ${c}`;
    if (list.length > MAX_CHOICES) out += `\n[${list.length - MAX_CHOICES} more]`;
  }
  return out && `${out}\n\nTo run the report, open the page again with prompts. A choice ending in "> ..." opens into more: name one inside as "A > B".`;
}
