import { decodeEntities } from './entities';
import { type FacetResult, type Page, titleOf, widgets } from './workday-page';

/** Room for search results in one answer, leaving the rest of the 25,000 for the filters. */
const RESULTS_CHARS = 20_000;

/** Widgets that are buttons, menus, settings or ids: nothing to read. */
const SKIP = new Set([
  'commandButton', 'buttonGroup', 'multiParmButton', 'link', 'saveLink', 'header', 'requestParameter',
  'gridPreferences', 'columnPreferences', 'applicationExceptions', 'additionPageContextLayout', 'reportParameters',
  'stylizedHeaderRightJustifiedButton', 'activityStreamList', 'extensionActions', 'viewDefinition', 'sortAction',
  'inboxFilter', 'inboxTab', 'itemIcon',
]);
/**
 * Keys whose widgets aren't content of their own: titles (shown as headings), column definitions and sample rows
 * (tables read their rows), search state, and the label text the inbox keeps for its buttons.
 */
const NOT_KIDS = new Set(['title', 'columns', 'cellShell', 'maxLengthValueRow', 'facetContainer', 'promptInstance', 'fields', 'button']);
const kids = (n: Page): Page[] =>
  Object.entries(n)
    .filter(([k]) => !NOT_KIDS.has(k))
    .flatMap(([, v]) => [v].flat())
    .filter((v): v is Page => !!v && typeof v === 'object' && typeof v.widget === 'string');

/**
 * Turns a Workday page, the JSON widget tree its web app draws, into text: headings, `label: value` lines, one JSON
 * line per table row or search result, and `- label (path)` lines for pages it links to. A page is mostly layout,
 * buttons and ids; this keeps what a person would read on it.
 */
export function render(p: Page): string {
  const out: string[] = [];
  const title = titleOf(p);
  if (title) out.push(`# ${title}`);
  walk(p.body, out);
  return out.filter((line, i) => line !== out[i - 1]).join('\n');
}

function walk(n: Page, out: string[]): void {
  if (!n || typeof n !== 'object' || SKIP.has(n.widget)) return;
  switch (n.widget) {
    case 'grid':
    case 'listDetail':
      return table(n, out);
    case 'facetSearchResult':
      return results(n, out);
    case 'titleStaticText':
      return void (n.text && out.push(`## ${n.text}`));
    case 'inbox': {
      // My Tasks: the counts sit among the inbox's label fields.
      const f = n.fields ?? {};
      return void out.push(`Action items: ${f.allActionsCount?.text ?? 0}${f.allActionsCount?.value ? '' : ` (${f.emptyInboxMsgLabel?.value ?? 'none'})`}`, `Notifications: ${f.notificationsCount?.text ?? 0} (see /ubc/unifiedinbox/initialinbox/2998$23221)`);
    }
    case 'inboxItem':
      return void out.push(`- ${[n.title, n.subTitle].filter(Boolean).join(': ')}${n.moment ? ` (${String(n.moment).slice(0, 10)})` : ''}`);
    case 'monikerListInput':
      if (!n.instances?.length) return; // an empty prompt; listed with its choices instead
  }
  const to = target(n);
  if (to) return void out.push(`- ${to.label} (${to.path})`);
  if (n.widget === 'landingPageGroup' && n.tabUriTemplate) {
    for (const tab of n.children ?? []) {
      out.push(`- ${tab.label} (${n.tabUriTemplate.replace('[IID]', tab.instanceId).replace('[TaskID]', tab.taskIid)})`);
    }
    return;
  }
  const v = value(n);
  if (v !== undefined) return void (v && out.push(n.label ? `${label(n.label)}: ${v}` : v));
  const heading = n.title?.text ?? n.label;
  const children = kids(n);
  if (heading && children.length) out.push(`## ${heading}`);
  for (const child of children) walk(child, out);
}

/** The page a navigation widget opens: a course page's sections, a landing page's menu, a home tile. */
function target(n: Page): { label: string; path: string } | undefined {
  if (n.widget === 'compositeViewTask' && n.uri) return { label: n.label, path: n.uri };
  if (n.widget === 'homeApplet' && n.desktopWorklet?.uri) return { label: n.label, path: n.desktopWorklet.uri };
  const b = n.widget === 'landingPageMenuItem' ? n.button : undefined;
  if (b?.taskId) return { label: b.label, path: b.httpMethod === 'GET' ? b.uri : `/${String(b.uri).split('/')[1]}/task/${b.taskId}` };
  return undefined;
}

function table(n: Page, out: string[]): void {
  const rows: Page[] = n.rows ?? [];
  out.push(`## ${n.label ?? 'Table'} (${n.rowCount ?? rows.length} rows)`);
  // Columns can sit inside column groups; an unlabelled column is a row's own id, which the other cells repeat.
  const columns = widgets(n.columns, 'column').filter((c) => c.label);
  for (const row of rows) {
    const cells = row.cellsMap ?? {};
    const obj: Record<string, string> = {};
    for (const c of columns) {
      const t = cells[c.columnId] && flat(cells[c.columnId]);
      if (t) obj[c.label] = t;
    }
    if (Object.keys(obj).length) out.push(JSON.stringify(obj));
  }
  if (rows.length < (n.deepRowCount ?? n.rowCount ?? 0)) out.push(`[only the first ${rows.length} rows]`);
}

/**
 * A faceted search (Find Course Sections, Find Courses): how many matched, one JSON line per result, then the
 * filters with their values and counts. `n.items`/`n.from` are set when the tool fetched a later page.
 */
function results(n: FacetResult, out: string[]): void {
  // The result list is drawn below, one JSON line per result; walking it here would print every result twice.
  for (const k of n.children ?? []) if (k.widget !== 'facetSearchResultList') walk(k, out);
  const box = n.facetContainer ?? {};
  const total = box.paginationCount?.value ?? 0;
  const items: Page[] = n.items ?? widgets(n, 'templatedListItem');
  const from = n.from ?? 0;
  const search = box.searchText?.value ? ` for "${box.searchText.value}"` : '';
  const lines: string[] = [];
  for (const item of items) {
    const obj: Record<string, string> = {};
    for (const f of [item.title, ...(item.subtitles ?? []), ...(item.detailResultFields ?? [])]) {
      const t = f && flat(f);
      if (t && f.label) obj[label(f.label)] = t;
    }
    const line = JSON.stringify(obj);
    // Fewer results rather than a cut-off page: the offset below picks up where this stops.
    if (lines.length && lines.join('\n').length + line.length > RESULTS_CHARS) break;
    lines.push(line);
  }
  const shown = lines.length ? `, showing ${from + 1}-${from + lines.length}` : '';
  const more = from + lines.length < total ? `; pass offset ${from + lines.length} for more` : '';
  out.push(`## ${box.paginationCount?.text ?? total} results${search}${shown}${more}`, ...lines);
  const facets = box.facets ?? [];
  if (facets.length) out.push('## Filters (pass filters, e.g. {"Section Status": "Open", "Meeting Days": "Tue Thu"})');
  for (const f of facets) {
    const values: Page[] = f.facetValues ?? [];
    const listed = values.map((v) => `${v.label} (${v.count})${v.selectedState && v.selectedState !== 'none' ? ' [selected]' : ''}`);
    out.push(`${f.label}: ${listed.length ? listed.join('; ') : 'values not loaded; name one to filter by it'}`);
  }
}

function flat(n: Page): string {
  if (!n || typeof n !== 'object' || SKIP.has(n.widget)) return '';
  return value(n) ?? kids(n).map(flat).filter(Boolean).join('; ');
}

function value(n: Page): string | undefined {
  if (Array.isArray(n.instances)) return n.instances.map((i: Page) => decodeEntities(String(i.text)) + link(n, i)).join('; ');
  if (typeof n.text === 'string') return decodeEntities(n.currencyCode ? `${n.text} ${n.currencyCode}` : n.text);
  if (typeof n.value === 'string') return /<[a-z]/i.test(n.value) ? htmlToText(n.value) : decodeEntities(n.value);
  return undefined;
}

/** Workday prefixes some custom field labels with codes: "zCF - CT - Maximum Credits". */
const label = (s: string) => s.replace(/^zCF - [A-Z]+ - /, '');

/**
 * The path a value opens: a file's download path, or the page of a linked value (`v` marks the ones Workday lets
 * you open), for the model to open next.
 */
function link(n: Page, i: Page): string {
  if (n.attachmentUriTemplate && i.target) return ` (${n.attachmentUriTemplate.replace('[Target]', i.target)})`;
  if (!i.v || !n.selfUriTemplate || i.action === 'URL') return '';
  return ` (${String(n.selfUriTemplate).replace(/[^/]+$/, i.instanceId)})`;
}

/** ponytail: regex, not a parser; enough for the short rich-text notes Workday shows on student pages. */
function htmlToText(html: string): string {
  const stripped = html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<a\b[^>]*?\bhref="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, '$2 ($1)')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<(br|\/p|\/div|\/h[1-6])\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, '');
  return decodeEntities(stripped).replace(/[ \t ]+/g, ' ').replace(/ *\n[\s]*/g, '\n').trim();
}
