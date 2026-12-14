import { expect, test } from 'bun:test';
import type { Tool } from '../src/mcp';
import { render } from '../src/render';
import { createWorkday, pagePath } from '../src/workday';
import { workdayGet } from '../src/workday-get';
import { workdayReadFile } from '../src/workday-read-file';
import { workdaySearch } from '../src/workday-search';

// A fake Workday tenant. A signed-out cookie gets the HTML redirect page Workday sends, never JSON.
const prompts = [
  { widget: 'monikerListInput', id: '5', label: 'Academic Period', contextId: 'c1', required: true },
  { widget: 'textInput', id: '7/wd:Text', label: 'Section Numbers' },
  { widget: 'numberInput', id: '7/wd:Number', label: 'Percentile', text: '75' },
  { widget: 'dateInput', id: '7/wd:Date', label: 'From Date', dateTimePrecision: 'DAY' },
  { widget: 'checkBoxInput', id: '7/wd:Check', label: 'Waitlist Only', value: false },
];
const report = (title: string, taskId: string) => ({ title: { text: title }, taskId, flowExecutionKey: 'e0s1', body: { widget: 'vbox', id: '9', children: prompts } });
const facetPage = (fs: number, count: number, q = '') => ({
  widget: 'facetSearchResult',
  facetContainer: { searchText: { value: q }, paginationCount: { value: count, text: String(count) }, facets: [{ widget: 'facet', iid: 'F1', label: 'Section Status', facetValues: null }] },
  children: [{ widget: 'facetSearchResultList', children: [{ widget: 'templatedListItem', title: { widget: 'monikerList', label: 'Course Section', instances: [{ text: `CPSC_V 310-20${fs}` }] } }] }],
  endPoints: ['Search', 'Replace', 'Pagination'].map((type) => ({ type, uri: `/ubc/faceted-search2/c1/fs${fs}/${type.toLowerCase()}` })).concat({ type: 'Configure_Expand', uri: `/ubc/faceted-search2/c1/fs${fs}/configure/expand` }),
});
function fakeWorkday(initialCookie = 'JSESSIONID=new') {
  const posts: Record<string, string>[] = [];
  const renewals: string[] = [];
  const requests: Request[] = [];
  const base = new URL('https://workday.test/ubc/');
  let current = initialCookie;
  const wd = createWorkday(base, async (stale) => {
    if (stale === current) {
      renewals.push(stale);
      current = 'JSESSIONID=new';
    }
    return current;
  }, async (target, init) => {
    const req = new Request(target, init);
    requests.push(req);
    const url = new URL(req.url);
    const json = (body: unknown) => Response.json(body);
    if (req.headers.get('cookie') !== 'JSESSIONID=new') return new Response('<script>window.location = "/wday/authgwy/ubc/login.htmld"</script>', { headers: { 'content-type': 'text/html' } });
    if (url.pathname === '/ubc/app-root') return json({ sessionSecureToken: 'tok' });
    if (req.headers.get('session-secure-token') !== 'tok') return new Response('no token', { status: 403 });
    if (req.method === 'POST') {
      const form = Object.fromEntries(new URLSearchParams(await req.text()));
      posts.push({ path: url.pathname, ...form });
      if (url.pathname === '/ubc/prompt/c1/5.htmld') {
        if (form.prompt === 'all') return json({ items: [{ instanceId: 'p9', text: '2026-27 UBC-V Academic Year' }], nextLevelPrompt: { instanceId: 'nlp', propertyName: 'wd:Year' } });
        if (form.prompt === 'nlp' && form['nlp_wd:Year'] === 'p9') return json({ items: [{ instanceId: 'p10', text: '2026-27 Winter Term 2 (UBC-V)' }] });
        return json({ instances: [{ instanceId: 'all', text: 'All' }], items: [{ instanceId: 'p1', text: '2025-26 Winter Session (UBC-V)' }, { instanceId: 'p2', text: '2025 Summer Session (UBC-V)' }] });
      }
      const fs = Number(url.pathname.match(/\/fs(\d+)\//)?.[1]);
      if (url.pathname.endsWith('/search.htmld')) return json(facetPage(fs + 1, 2, form.q));
      if (url.pathname.endsWith('/configure/expand.htmld'))
        return json({ facetValues: [{ iid: 'V1', label: 'Open', count: 1 }, { iid: 'V2', label: 'Closed', count: 1 }], endPoints: facetPage(fs + 1, 0).endPoints });
      if (url.pathname.endsWith('/replace.htmld')) return json(facetPage(fs + 1, 1));
      if (form['7/wd:Number'] === 'abc') return json({ widget: 'changeSummary', unassociatedErrorNodes: [{ widget: 'error', message: 'Percentile abc is invalid.', type: 'ERROR' }] });
      if (form._eventId_submit) return json({
        title: { text: 'My Report' },
        body: { widget: 'deferredLoader', callbackUri: '/ubc/deferredloader/context/c1/report' },
      });
      return json({ widget: 'changeSummary' });
    }
    switch (url.pathname) {
      case '/ubc/task/1$1.htmld':
        return json({ title: { text: 'Courses' }, body: { widget: 'grid', label: 'Enrolled', rowCount: 3, chunkingUrl: '/ubc/chunkablegrid/c1/g', columns: [{ widget: 'column', columnId: 'a', label: 'N' }], rows: [{ cellsMap: { a: { widget: 'number', text: '1' } } }] } });
      case '/ubc/chunkablegrid/c1/g.htmld': {
        const start = Number(url.searchParams.get('startRow'));
        return json({ widget: 'chunkedRows', rows: [start, start + 1].filter((n) => n <= 3).map((n) => ({ cellsMap: { a: { widget: 'number', text: String(n) } } })) });
      }
      case '/ubc/task/2$2.htmld':
        return json(report('My Report', '2$2'));
      case '/ubc/task/3$3.htmld':
        return json(report('Withdraw From Course', '3$3'));
      case '/ubc/task/4$4.htmld':
        return json(report('Create Saved Schedule', '4$4'));
      case '/ubc/task/5$5.htmld':
        return json({ title: { text: 'Find Course Sections' }, body: facetPage(0, 120) });
      case '/ubc/faceted-search2/c1/fs3/pagination/50.htmld':
        return json({ body: { widget: 'vbox', children: [{ widget: 'templatedListItem', title: { widget: 'monikerList', label: 'Course Section', instances: [{ text: 'CPSC_V 310-L2A' }] } }] } });
      case '/ubc/task/6$6.htmld':
        return json({
          title: { text: 'Later' },
          body: { widget: 'vbox', children: [{ widget: 'deferredLoader', label: 'Past', callbackUri: '/ubc/deferredloader/context/c1/1' }, { widget: 'unifiedInbox', loadContentUri: '/ubc/unifiedinbox/items/1' }] },
        });
      case '/ubc/deferredloader/context/c1/report.htmld':
        return json({ widget: 'text', label: 'Ran', value: 'yes' });
      case '/ubc/deferredloader/context/c1/1.htmld':
        return json({ widget: 'deferredLoaderContents', children: [{ widget: 'text', label: 'Past schedule', value: '2025 w2' }] });
      case '/ubc/unifiedinbox/items/1.htmld':
        return json({ body: { items: [{ widget: 'inboxItem', title: 'Document Available', subTitle: 'Statement is in My Reports', moment: '2026-12-08T13:55:57.445-07:00' }] } });
      case '/ubc/repository-doc/1$1/abc':
        return new Response('%PDF-1.5 bytes', { headers: { 'content-type': 'application/pdf;charset=UTF-8', 'content-disposition': 'inline; filename="Statement.pdf"' } });
      case '/wday/pex/fs/ubc/fs/v2/init': {
        const results = [
          { description: 'My Report', link: '/ubc/d/task/2$2.htmld', extraInformation: 'Report', resultId: 'a' },
          { description: 'Withdraw From Course', link: '/ubc/d/task/3$3.htmld', extraInformation: 'Task', resultId: 'b' },
          { description: 'Create Saved Schedule', link: '/ubc/d/task/4$4.htmld', extraInformation: 'Report', resultId: 'c' },
        ].filter((r) => r.description.toLowerCase().includes(String(url.searchParams.get('q')).toLowerCase()));
        const events = [{ type: 'SearchInit' }, { type: 'TasksAndReports', results }, { type: 'SearchResultSet', results }];
        return new Response(events.map((e) => `event:${e.type}\ndata:${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream;charset=UTF-8' } });
      }
    }
    return new Response('<html>Not found</html>', { status: 404, headers: { 'content-type': 'text/html' } });
  });
  return { wd, get: workdayGet(wd), posts, renewals, requests };
}

async function runText(tool: Tool, args: Record<string, unknown>): Promise<string> {
  const [result] = await tool.run(args);
  if (result.type !== 'text') throw new Error(`Expected text, received ${result.type}`);
  return result.text;
}

test('turns task ids, app paths and URLs into JSON page paths, only on the tenant', () => {
  const b = new URL('https://wd10.myworkday.com/ubc/');
  expect(pagePath('2998$28771', b)).toBe('/ubc/task/2998$28771.htmld');
  expect(pagePath('/ubc/d/task/2997$11934.htmld', b)).toBe('/ubc/task/2997$11934.htmld');
  expect(pagePath('https://wd10.myworkday.com/ubc/inst/15$1/14847$2', b)).toBe('/ubc/inst/15$1/14847$2.htmld');
  expect(() => pagePath('https://evil.example/ubc/task/1$1', b)).toThrow();
  expect(() => pagePath('/other/task/1$1', b)).toThrow();
});

test('signs in again when the session is dead, and fetches every chunk of a grid', async () => {
  const { wd, renewals } = fakeWorkday('JSESSIONID=old');
  const p = await wd.page('1$1');
  expect(renewals).toEqual(['JSESSIONID=old']);
  expect(render(p)).toBe('# Courses\n## Enrolled (3 rows)\n{"N":"1"}\n{"N":"2"}\n{"N":"3"}');
});

test('reports an error page as an error instead of signing in again', async () => {
  const { wd, renewals } = fakeWorkday();
  await expect(wd.page('9$9')).rejects.toThrow('404');
  expect(renewals).toEqual([]);
});

test('never sends a form anywhere but a page form, a prompt or a search', async () => {
  const { wd, requests } = fakeWorkday();
  await expect(wd.json('/ubc/button/c1/196/333', { go: '1' })).rejects.toThrow('refusing to send a form');
  await expect(wd.json('/ubc/unifiedinbox/markread/2997$3339/9193$1', {})).rejects.toThrow('refusing to send a form');
  expect(requests).toEqual([]);
});

test('search reads the event stream into results with paths', async () => {
  const { wd, requests } = fakeWorkday();
  const text = await runText(workdaySearch(wd), { query: 'my report' });
  const [tokenRequest, searchRequest] = requests;
  expect(tokenRequest.url).toBe('https://workday.test/ubc/app-root');
  expect(tokenRequest.headers.get('accept')).toBe('application/json');
  expect(searchRequest.url).toBe('https://workday.test/wday/pex/fs/ubc/fs/v2/init?q=my%20report');
  expect(searchRequest.method).toBe('GET');
  expect(searchRequest.redirect).toBe('manual');
  expect(searchRequest.headers.get('accept')).toBe('text/event-stream');
  expect(searchRequest.headers.get('x_wd_client_id')).toBe('SEARCH_CLIENT');
  expect(searchRequest.headers.get('x-wd-pex-search-correlation-id')).toMatch(/^pex-search\|/);
  expect(text).toBe('{"name":"My Report","path":"/ubc/task/2$2","type":"Report"}');
});

test('lists every prompt with its type, current value and choices', async () => {
  const { get } = fakeWorkday();
  const text = await runText(get, { page: '2$2' });
  expect(text).toContain('Prompt "Academic Period" (required), choices:\n- 2025-26 Winter Session (UBC-V)\n- 2025 Summer Session (UBC-V)');
  expect(text).toContain('Prompt "Percentile", number: 75');
  expect(text).toContain('Prompt "From Date", date YYYY-MM-DD');
  expect(text).toContain('Prompt "Waitlist Only", true/false');
});

test('fills pick-list prompts by partial name and runs the report', async () => {
  const { get, posts } = fakeWorkday();
  expect(await runText(get, { page: '2$2', prompts: { 'academic period': '2025-26 winter' } })).toBe('# My Report\nRan: yes');
  expect(posts).toEqual([
    { path: '/ubc/prompt/c1/5.htmld', _flowExecutionKey: 'e0s1', _eventId_prompt: '5', sessionSecureToken: 'tok' },
    { path: '/ubc/flowController.htmld', _flowExecutionKey: 'e0s1', _eventId_add: '5', 5: 'p1', p1_DID: '2025-26 Winter Session (UBC-V)', p1_IID: 'p1', sessionSecureToken: 'tok' },
    { path: '/ubc/flowController.htmld', _flowExecutionKey: 'e0s1', _eventId_submit: '9', sessionSecureToken: 'tok' },
  ]);
});

test('opens category and nested prompt choices before running a report', async () => {
  const { get, posts } = fakeWorkday();
  expect(await runText(get, { page: '2$2', prompts: { 'Academic Period': 'All > 2026-27 UBC-V Academic Year > Winter Term 2' } })).toBe('# My Report\nRan: yes');
  expect(posts[1]).toMatchObject({ prompt: 'all' });
  expect(posts[2]).toMatchObject({ prompt: 'nlp', 'nlp_wd:Year': 'p9' });
  expect(posts[3]).toMatchObject({ _eventId_add: '5', 5: 'p10' });
});

test('fills text, number, date and checkbox prompts the way the web app does', async () => {
  const { get, posts } = fakeWorkday();
  await runText(get, { page: '2$2', prompts: { 'Section Numbers': '101, 102', Percentile: 50, 'From Date': '2026-9-1', 'Waitlist Only': true } });
  expect(posts.slice(0, 4)).toEqual([
    { path: '/ubc/flowController.htmld', _flowExecutionKey: 'e0s1', '7/wd:Text': '101, 102', _eventId_validate: '7/wd:Text', sessionSecureToken: 'tok' },
    { path: '/ubc/flowController.htmld', _flowExecutionKey: 'e0s1', '7/wd:Number': '50', _eventId_validate: '7/wd:Number', sessionSecureToken: 'tok' },
    { path: '/ubc/flowController.htmld', _flowExecutionKey: 'e0s1', '7/wd:Date_Y': '2026', '7/wd:Date_M': '09', '7/wd:Date_D': '01', _eventId_validate: '7/wd:Date', sessionSecureToken: 'tok' },
    { path: '/ubc/flowController.htmld', _flowExecutionKey: 'e0s1', '7/wd:Check': '1', _eventId_validate: '7/wd:Check', sessionSecureToken: 'tok' },
  ]);
  await expect(get.run({ page: '2$2', prompts: { 'From Date': 'next week' } })).rejects.toThrow('takes a date like 2026-09-01');
});

test("passes on Workday's message when it rejects a value", async () => {
  const { get } = fakeWorkday();
  await expect(get.run({ page: '2$2', prompts: { Percentile: 'abc' } })).rejects.toThrow('Workday: Percentile abc is invalid.');
});

test('says which choices exist when a prompt value matches none or several', async () => {
  const { get } = fakeWorkday();
  await expect(get.run({ page: '2$2', prompts: { 'Academic Period': '2025' } })).rejects.toThrow('matches several');
  await expect(get.run({ page: '2$2', prompts: { 'Academic Period': 'Fall' } })).rejects.toThrow('is not one of the choices for Academic Period: 2025-26 Winter Session (UBC-V); 2025 Summer');
});

test('never submits a task, nor a "report" whose name says it changes something', async () => {
  const { get, posts } = fakeWorkday();
  await expect(get.run({ page: '3$3', prompts: { 'Academic Period': '2025-26 Winter' } })).rejects.toThrow("Withdraw From Course isn't a report, so prompts won't be sent: this server only reads.");
  await expect(get.run({ page: '4$4', prompts: { 'Academic Period': '2025-26 Winter' } })).rejects.toThrow("Create Saved Schedule isn't a report, so prompts won't be sent: this server only reads.");
  expect(posts).toEqual([]);
});

test('searches, filters (loading a collapsed filter first) and pages a faceted search, following its endpoints', async () => {
  const { get, posts } = fakeWorkday();
  const text = await runText(get, { page: '5$5', search: 'CPSC_V 310', filters: { 'Section Status': 'open' }, offset: 50 });
  expect(posts.map((p) => p.path)).toEqual([
    '/ubc/faceted-search2/c1/fs0/search.htmld',
    '/ubc/faceted-search2/c1/fs1/configure/expand.htmld',
    '/ubc/faceted-search2/c1/fs2/replace.htmld',
  ]);
  expect(posts[0]).toMatchObject({ q: 'CPSC_V 310' });
  expect(posts[1]).toEqual({
    path: '/ubc/faceted-search2/c1/fs1/configure/expand.htmld',
    expand: 'full',
    iid: 'F1',
    state: '<wml:Faceted_Search_State xmlns:wml="http://www.workday.com/ns/model/1.0"><wml:Facet_Configuration><wml:Facet_Expand_State><wml:Facet Expand="full" IID="F1"/></wml:Facet_Expand_State></wml:Facet_Configuration></wml:Faceted_Search_State>',
    'lazy-load': 'true',
    sessionSecureToken: 'tok',
  });
  expect(posts[2]).toMatchObject({ facets: 'F1', F1: 'V1' });
  expect(text).toContain('## 1 results, showing 51-51\n{"Course Section":"CPSC_V 310-L2A"}');
  await expect(get.run({ page: '5$5', filters: { Room: 'x' } })).rejects.toThrow('No filter "Room". Filters: Section Status.');
  await expect(get.run({ page: '1$1', search: 'x' })).rejects.toThrow("isn't a search page");
});

test('loads sections that come later and inbox items', async () => {
  const { get } = fakeWorkday();
  expect(await runText(get, { page: '6$6' })).toBe('# Later\n## Past\nPast schedule: 2025 w2\n- Document Available: Statement is in My Reports (2026-12-08)');
});

test('downloads files only from the document store and hands PDFs over as PDFs', async () => {
  const { wd, requests } = fakeWorkday();
  const readFile = workdayReadFile(wd);
  await expect(readFile.run({ file: '/ubc/task/1$1' })).rejects.toThrow('repository-doc');
  expect(requests).toEqual([]);
  expect(await readFile.run({ file: '/ubc/repository-doc/1$1/abc?download=true' })).toEqual([
    { type: 'text', text: 'Statement.pdf (application/pdf, 14 bytes)' },
    { type: 'resource', resource: {
      uri: 'https://workday.test/ubc/repository-doc/1$1/abc?download=true',
      mimeType: 'application/pdf',
      blob: 'JVBERi0xLjUgYnl0ZXM=',
    } },
  ]);
});

test('renders values, links, grouped columns, nested cells, files and navigation; skips buttons and empty prompts', () => {
  const page = {
    title: { text: 'View My Courses' },
    body: {
      widget: 'vbox',
      children: [
        { widget: 'monikerList', label: 'Student', iid: '15$1', selfUriTemplate: '/ubc/inst/15$1/[IID]', instances: [{ instanceId: '10$2', text: 'Ada', v: true }] },
        { widget: 'currency', label: 'Balance', text: '3,585.02', currencyCode: 'CAD' },
        { widget: 'text', label: 'Note', value: '<p>Pay&nbsp;by <a href="https://x.ubc.ca">Sept</a></p>' },
        { widget: 'text', label: 'zCF - EE - Deadlines', value: 'Drop: 2027/01/18&#xa;Withdrawal: 2027/03/05' },
        { widget: 'attachmentList', label: 'File', attachmentUriTemplate: '/ubc/repository-doc/3$1/[Target]', instances: [{ text: 'a.pdf', target: 'x/y?download=true' }] },
        { widget: 'commandButton', label: 'Drop' },
        { widget: 'monikerListInput', label: 'Empty prompt' },
        { widget: 'landingPageMenuItem', button: { label: 'View Statement', taskId: '2997$11318', httpMethod: 'GET', uri: '/ubc/task/2997$11318' } },
        { widget: 'compositeView', sectionNodes: [{ widget: 'compositeViewSection', taskNodes: [{ widget: 'compositeViewTask', label: 'Past Sections', uri: '/ubc/inst/1$2/rel-task/3$4' }] }] },
        {
          widget: 'panel',
          title: { widget: 'titleStaticText', text: 'Term 1' },
          children: [
            {
              widget: 'grid',
              label: 'Enrolled',
              rowCount: 1,
              columns: [
                { widget: 'column', columnId: 'id' },
                { widget: 'columnGroup', columns: [{ widget: 'column', columnId: 's', label: 'Section' }, { widget: 'column', columnId: 'i', label: 'Instructor' }] },
              ],
              rows: [{ cellsMap: {
                id: { widget: 'monikerList', instances: [{ text: 'row id noise' }] },
                s: { widget: 'monikerList', selfUriTemplate: '/ubc/inst/15$3/15194$4', instances: [{ instanceId: '15194$4', text: 'MATH_V 300-101', v: true }] },
                i: { widget: 'panel', title: { text: 'Instructor' }, children: [{ widget: 'monikerList', instances: [{ text: 'A' }, { text: 'B' }] }] },
              } }],
            },
          ],
        },
      ],
    },
  };
  expect(render(page)).toBe(
    [
      '# View My Courses',
      'Student: Ada (/ubc/inst/15$1/10$2)',
      'Balance: 3,585.02 CAD',
      'Note: Pay by Sept (https://x.ubc.ca)',
      'Deadlines: Drop: 2027/01/18\nWithdrawal: 2027/03/05',
      'File: a.pdf (/ubc/repository-doc/3$1/x/y?download=true)',
      '- View Statement (/ubc/task/2997$11318)',
      '- Past Sections (/ubc/inst/1$2/rel-task/3$4)',
      '## Term 1',
      '## Enrolled (1 rows)',
      '{"Section":"MATH_V 300-101 (/ubc/inst/15$3/15194$4)","Instructor":"A; B"}',
    ].join('\n'),
  );
});

test('gives up on a request Workday never answers, with a message saying what happened', async () => {
  const wd = createWorkday(new URL('https://workday.test/ubc/'), async () => 'c', async () => {
    throw new DOMException('The operation timed out.', 'TimeoutError');
  });
  await expect(wd.page('2998$1')).rejects.toThrow("Workday didn't answer /ubc/app-root within 60 seconds");
});

test('prints each search result once, as a JSON line', () => {
  const page = facetPage(1, 1);
  const item = page.children[0].children[0] as Record<string, unknown>;
  item.subtitles = [{ widget: 'monikerList', label: 'Section Status', instances: [{ text: 'Open' }] }];
  const text = render({ widget: 'root', body: page } as any);
  expect(text).not.toContain('Section Status: Open'); // the result list walked as plain fields
  expect(text).toContain('{"Course Section":"CPSC_V 310-201","Section Status":"Open"}');
});
