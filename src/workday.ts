import type { Cookie } from './auth';
import type { Choice, NextPrompt } from './workday-choices';
import { type Page, widgets } from './workday-page';

/** One level of a prompt's choices. `next` is set when each item opens into a further list (a year into its terms). */
export type Choices = { items: Choice[]; categories: Choice[]; next?: NextPrompt };

export type SearchResult = { name: string; path: string; type?: string; about?: string };

/** A downloaded file. `url` is its Workday path, for the user to open. */
export type WorkdayFile = { url: string; name: string; type: string; bytes: Uint8Array };

/** Extra grid chunks fetched per page; Workday sends 30 rows a chunk. */
const MAX_CHUNKS = 10;
export const MAX_GRID_ROWS = (MAX_CHUNKS + 1) * 30;
const MAX_BYTES = 50e6;
/** Slow reports take 10–20 s; past this, Workday isn't coming back. */
const TIMEOUT = 60_000;

/**
 * The only POST targets: a page's form (picking prompt values, pressing OK on a report), a prompt's list of choices,
 * and a faceted search's search, filter and expand calls. Buttons (`/button/`), inbox actions and everything else
 * can't be reached, whatever a caller passes.
 */
const POSTABLE = /^\/[^/]+\/(flowController\.htmld|prompt\/[^/]+\/[^/]+\.htmld|faceted-search2\/[^/]+\/fs\d+\/(search|replace|configure\/expand)\.htmld)$/;

/**
 * The path of a Workday page from what a user or model has: a task id (`2997$11934`), a path (`/ubc/task/2997$11934`,
 * `/ubc/d/task/2997$11934.htmld`, `task/2997$11934`) or a full URL. Always `/<tenant>/....htmld`, which answers JSON.
 */
export function pagePath(ref: string, base: URL): string {
  const s = ref.trim();
  if (/^\d+\$\d+$/.test(s)) return `${base.pathname}task/${s}.htmld`;
  const url = new URL(s, base);
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) throw new Error(`${s} isn't a page on ${base.href}`);
  const path = url.pathname.replace(`${base.pathname}d/`, base.pathname).replace(/(\.htmld)?$/, '.htmld');
  return path + url.search;
}

export type Workday = ReturnType<typeof createWorkday>;

/**
 * Workday client for one tenant, `base` being its root (`https://wd10.myworkday.com/ubc/`).
 *
 * It speaks the web app's own JSON protocol with the browser session's cookies. Every request carries the session
 * secure token from `app-root`, as the web app does. A signed-out session gets an HTML redirect page instead of JSON,
 * so an unexpected answer is checked against `app-root` to tell a dead session (renew) from an error (throw).
 */
export function createWorkday(base: URL, cookie: Cookie, fetchRequest: (url: URL, init: RequestInit) => Promise<Response> = fetch) {
  let token: { cookie: string; value: string } | null = null;

  /** `fetchRequest` that gives up after {@link TIMEOUT}, with a message the model can act on. */
  async function timed(url: URL, init: RequestInit): Promise<Response> {
    try {
      return await fetchRequest(url, { ...init, signal: AbortSignal.timeout(TIMEOUT) });
    } catch (e) {
      if ((e as Error).name !== 'TimeoutError') throw e;
      throw new Error(`Workday didn't answer ${url.pathname} within ${TIMEOUT / 1000} seconds. Try again; if it keeps happening, Workday may be down.`);
    }
  }

  /** The session secure token, or `null` if the cookie no longer signs in. */
  async function secureToken(c: string): Promise<string | null> {
    if (token?.cookie === c) return token.value;
    const r = await timed(new URL(`${base.pathname}app-root`, base), { headers: { Cookie: c, Accept: 'application/json' }, redirect: 'manual' });
    let value: unknown;
    try {
      value = JSON.parse(await r.text()).sessionSecureToken;
    } catch {}
    token = typeof value === 'string' ? { cookie: c, value } : null;
    return token?.value ?? null;
  }

  /**
   * One request at a time: the web app never overlaps them, and a burst of parallel calls on one session got an
   * answer that looked signed out. ponytail: one queue per server; fine for one person's questions.
   */
  let queue: Promise<unknown> = Promise.resolve();
  function request(...args: Parameters<typeof send>): Promise<Response> {
    const turn = queue.then(() => send(...args));
    queue = turn.catch(() => {});
    return turn;
  }

  async function send(
    path: string,
    { form, accept = 'application/json', expect = (type: string) => type.includes(accept), headers = {} }: {
      form?: Record<string, string>;
      accept?: string;
      expect?: (contentType: string) => boolean;
      headers?: Record<string, string>;
    } = {},
  ): Promise<Response> {
    const url = new URL(path, base);
    if (url.origin !== base.origin) throw new Error(`refusing to request ${url.href}`);
    if (form && !POSTABLE.test(url.pathname)) throw new Error(`refusing to send a form to ${url.pathname}`);
    let c = await cookie();
    for (let renewed = false; ; renewed = true) {
      const t = await secureToken(c);
      if (t) {
        const r = await timed(url, {
          method: form ? 'POST' : 'GET',
          redirect: 'manual',
          headers: { Cookie: c, Accept: accept, 'Session-Secure-Token': t, ...headers },
          body: form && new URLSearchParams({ ...form, sessionSecureToken: t }),
        });
        if (r.ok && expect(r.headers.get('content-type') ?? '')) return r;
        const text = await r.text();
        token = null;
        if (await secureToken(c)) throw new Error(`${r.status} from ${url.pathname}: ${errorMessage(text)}`);
      }
      if (renewed) throw new Error('Workday rejected the session right after signing in again.');
      c = await cookie(c);
    }
  }

  async function json(path: string, form?: Record<string, string>): Promise<Page> {
    return (await request(path, { form })).json();
  }

  /**
   * GETs a page (see {@link pagePath}) with what it loads after the first paint: every row of its grids (up to
   * {@link MAX_CHUNKS} chunks each), sections that load later and inbox items.
   */
  async function page(ref: string): Promise<Page> {
    return complete(await json(pagePath(ref, base)));
  }

  /** Fetches the parts of a page the web app loads in later requests, in place. */
  async function complete(p: Page): Promise<Page> {
    for (const grid of widgets(p, 'grid')) {
      grid.rows ??= [];
      for (let i = 0; i < MAX_CHUNKS && grid.chunkingUrl && grid.rows.length < (grid.deepRowCount ?? grid.rowCount); i++) {
        const chunk = await json(`${grid.chunkingUrl}.htmld?startRow=${grid.rows.length + 1}`);
        if (!chunk.rows?.length) break;
        grid.rows.push(...chunk.rows);
      }
    }
    for (const later of widgets(p, 'deferredLoader')) {
      if (later.callbackUri) later.children = [await complete(await json(`${later.callbackUri}.htmld`))];
    }
    for (const inbox of widgets(p, 'unifiedInbox')) {
      if (!inbox.loadContentUri || inbox.items) continue;
      const loaded = await json(`${inbox.loadContentUri}.htmld`);
      inbox.items = (loaded.body ?? loaded).items ?? [];
    }
    return p;
  }

  async function search(query: string): Promise<SearchResult[]> {
    const r = await request(`/wday/pex/fs${base.pathname}fs/v2/init?q=${encodeURIComponent(query)}`, {
      accept: 'text/event-stream',
      headers: { x_wd_client_id: 'SEARCH_CLIENT', 'x-wd-pex-search-correlation-id': `pex-search|${crypto.randomUUID()}` },
    });
    const found = new Map<string, SearchResult>();
    for (const line of (await r.text()).split('\n')) {
      if (!line.startsWith('data:')) continue;
      for (const r of JSON.parse(line.slice(5)).results ?? []) {
        if (!r.link) continue;
        found.set(r.link, { name: r.description, path: pagePath(r.link, base).replace(/\.htmld$/, ''), type: r.extraInformation ?? undefined, about: r.excerpt ?? undefined });
      }
    }
    return [...found.values()];
  }

  async function choices(p: Page, field: Page, open?: { choice: Choice; next?: NextPrompt }): Promise<Choices> {
    const selection = open?.next
      ? { prompt: open.next.instanceId, [`nlp_${open.next.propertyName}`]: open.choice.instanceId }
      : open ? { prompt: open.choice.instanceId } : undefined;
    const answer = await json(`${base.pathname}prompt/${field.contextId ?? p.pageContextId}/${field.id}.htmld`, {
      _flowExecutionKey: p.flowExecutionKey,
      _eventId_prompt: field.id,
      ...selection,
    });
    return { items: answer.items ?? [], categories: answer.instances ?? [], next: answer.nextLevelPrompt };
  }

  /** Sends one step of a page's form: setting a prompt or pressing OK. Callers decide which steps are safe. */
  async function step(p: Page, form: Record<string, string>): Promise<Page> {
    const answer = await json(`${base.pathname}flowController.htmld`, { _flowExecutionKey: p.flowExecutionKey, ...form });
    // A rejected value or a failed OK comes back as a change summary carrying error widgets.
    const errors = widgets(answer, 'error').filter((e) => e.type !== 'WARNING' && e.message);
    if (errors.length) throw new Error(`Workday: ${errors.map((e) => e.message).join(' ')}`);
    return answer;
  }

  async function submitReport(p: Page): Promise<Page> {
    return complete(await step(p, { _eventId_submit: p.body.id }));
  }

  /** Downloads a file shown on a page: a `/repository-doc/` link, such as a statement in My Reports. */
  async function download(ref: string): Promise<WorkdayFile> {
    const url = new URL(ref.trim(), base);
    if (url.origin !== base.origin || !url.pathname.startsWith(`${base.pathname}repository-doc/`))
      throw new Error('Pass a file path from a Workday page, like /ubc/repository-doc/3239$1/....');
    const r = await request(url.pathname + url.search, { accept: '*/*', expect: (type) => !type.startsWith('text/html') });
    if (Number(r.headers.get('content-length')) > MAX_BYTES) throw new Error(`The file is over ${MAX_BYTES / 1e6} MB.`);
    const name = r.headers.get('content-disposition')?.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i)?.[1];
    return {
      url: url.href,
      name: name ? decodeURIComponent(name) : (url.pathname.split('/').pop() ?? 'file'),
      type: r.headers.get('content-type')?.split(';')[0] || 'application/octet-stream',
      bytes: new Uint8Array(await r.arrayBuffer()),
    };
  }

  return { json, page, search, choices, step, submitReport, download };
}

function errorMessage(text: string): string {
  const m = text.match(/<wml:Message>([\s\S]*?)<\/wml:Message>/)?.[1] ?? text.match(/"message"\s*:\s*"([^"]+)"/)?.[1];
  return (m ?? text.slice(0, 300)).trim();
}
