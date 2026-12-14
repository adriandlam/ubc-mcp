import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { platform } from 'node:os';
import { join } from 'node:path';

/** UBC's sign-in page. The saved password is only ever typed here, never on a site set with `CANVAS_URL` or `WORKDAY_URL`. */
const isCwl = (url: string) => url.startsWith('https://authentication.ubc.ca/');
const SECRET = { service: 'ubc-mcp', name: 'cwl' };
/** How long a person gets to sign in in the visible window; another server waits this long for them too. */
const SIGN_IN_WAIT = 5 * 60_000;

type Login = { username: string; password: string };

/** A UBC site behind CWL. */
export type Site = {
  /** Names its session file, and the site in messages. */
  name: string;
  /** Where to start; it sends you through CWL. */
  start: string;
  /** Whose cookies make up the session. */
  base: URL;
  /** True once the browser is past sign-in and on the site itself. */
  signedIn(url: URL): boolean;
};

/** Returns a session cookie header; pass the one the site rejected to get a fresh one. */
export type Cookie = (stale?: string) => Promise<string>;

/**
 * Signs in to UBC sites through CWL in a real browser and keeps each site's session cookies.
 *
 * One browser profile serves every site, so Duo's 30-day device trust covers them all. It doesn't keep the session
 * cookies of CWL or the sites, so every renewal goes through the CWL form: filled from the keychain if a login was
 * saved, otherwise by the user in a visible window.
 */
export function createAuth(dir: string) {
  const profileDir = join(dir, 'profile');
  const sessionFile = (site: Site) => join(dir, `${site.name.toLowerCase()}-cookie`);

  const savedSession = (site: Site): Promise<string | null> =>
    Bun.file(sessionFile(site)).text().then((s) => s || null, () => null);

  async function savedLogin(): Promise<Login | null> {
    const s = await Bun.secrets.get(SECRET);
    return s ? JSON.parse(s) : null;
  }

  /** The browser, or `null` while another server (Claude Code, Claude Desktop) or another site is using the profile. */
  async function launch(headless: boolean) {
    const { chromium } = await import('playwright-core'); // dynamic, so serving doesn't load Playwright
    return chromium.launchPersistentContext(profileDir, { ...browser(), headless, viewport: null }).catch((e: Error) => {
      if (/ProcessSingleton|already running/i.test(e.message)) return null;
      if (/is not found at|Executable doesn't exist/i.test(e.message))
        throw new Error(`No browser found. Install Chrome${platform() === 'win32' ? ' or Edge' : ''}, or set UBC_MCP_BROWSER to the path of another Chromium-based browser (Brave, Helium, Chromium).`);
      throw e;
    });
  }

  /**
   * Opens the browser and signs in to each site in turn, returning their cookies, `null` for any where sign-in didn't
   * finish. After the first site, CWL lets the browser straight through.
   * `headless` only gets through CWL when a saved login can fill the form. In the window, the login the person types is
   * offered for saving afterwards, the way a password manager does; `save` skips the question, for when they already
   * said yes (`login --remember`, or CWL just turned down the login they saved).
   */
  async function signIn(sites: Site[], headless: boolean, save = false): Promise<(string | null)[]> {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const before = await Promise.all(sites.map(savedSession));
    let ctx: Awaited<ReturnType<typeof launch>>;
    // While the profile is busy, wait: whoever holds it may be signing in to these same sites.
    for (let waited = 0; !(ctx = await launch(headless)); waited += 1000) {
      const now = await Promise.all(sites.map(savedSession));
      if (now.every((s, i) => s && s !== before[i])) return now;
      if (waited >= SIGN_IN_WAIT) return sites.map(() => null);
      await Bun.sleep(1000);
    }
    try {
      const page = ctx.pages()[0] ?? (await ctx.newPage());
      const saved = await savedLogin();
      let typed: Login | null = null;
      if (!headless) {
        await page.exposeFunction('cwlSubmitted', (username: string, password: string) => {
          if (isCwl(page.url()) && username && password) typed = { username, password };
        });
        // Reads the CWL form as it's submitted, and only on CWL's own pages.
        await page.addInitScript(() => {
          if (location.origin !== 'https://authentication.ubc.ca') return;
          addEventListener('submit', (e) => {
            const field = (name: string) => ((e.target as HTMLFormElement).elements.namedItem(name) as HTMLInputElement | null)?.value;
            (window as any).cwlSubmitted(field('j_username'), field('j_password'));
          }, true);
        });
      }
      const cookies: (string | null)[] = [];
      for (const site of sites) {
        const here = () => new URL(page.url());
        await page.goto(site.start, { waitUntil: 'domcontentloaded' });
        // Some sites hand off to CWL with a script redirect, so wait for wherever the chain settles.
        await page.waitForURL((u) => isCwl(u.href) || site.signedIn(u), { timeout: 30_000 }).catch(() => {});
        const login = await savedLogin();
        const autofill = !!login && isCwl(page.url());
        if (autofill) {
          await page.locator('input[name=j_username]').fill(login.username);
          await page.locator('input[name=j_password]').fill(login.password);
          const password = page.locator('input[name=j_password]');
          await page.locator('button[name=_eventId_proceed]').click();
          await password.waitFor({ state: 'detached', timeout: 15_000 }).catch(() => {});
          await page.waitForLoadState('domcontentloaded');
          if (await password.isVisible()) {
            // CWL showed its form again: the saved password is wrong. Retrying it could lock the account.
            await Bun.secrets.delete(SECRET);
            console.error('CWL turned down the saved login, so it was deleted. The login typed in the window next replaces it.');
            if (headless) return sites.map(() => null);
            save = true;
          }
        }
        // After the first site CWL already knows this browser and passes it straight through, via a few of its own
        // pages; give it a moment before telling the person to sign in again.
        if (site !== sites[0] && !autofill && !site.signedIn(here()))
          await page.waitForURL(site.signedIn, { timeout: 15_000 }).catch(() => {});
        if (!site.signedIn(here()) && (autofill || !headless)) {
          if (!headless)
            console.error(autofill ? 'Approve Duo in the browser window if it asks. It closes by itself when you are done.' : `Log in to ${site.name} with your CWL in the browser window. It closes by itself when you are done.`);
          // Duo lets a trusted browser straight through; otherwise this waits for MFA in the window.
          await page.waitForURL(site.signedIn, { timeout: headless ? 60_000 : SIGN_IN_WAIT }).catch(() => {});
        }
        if (!site.signedIn(here())) {
          cookies.push(null);
          continue;
        }
        const cookie = (await ctx.cookies(site.base.href)).map((c) => `${c.name}=${c.value}`).join('; ');
        writeFileSync(sessionFile(site), cookie, { mode: 0o600 });
        cookies.push(cookie);
      }
      // Save only a login the person typed themselves, not the saved one filled in for them.
      const isNew = typed && (typed as Login).password !== saved?.password;
      if (isNew && cookies.some(Boolean) && (save || (await askToSave(page)))) await Bun.secrets.set({ ...SECRET, value: JSON.stringify(typed) });
      return cookies;
    } finally {
      await ctx.close();
    }
  }

  async function renew(site: Site, stale?: string): Promise<string> {
    const saved = await savedSession(site);
    if (saved && saved !== stale) return saved;
    // Without a saved login only a person can get through CWL, so go straight to the window.
    const hadLogin = !!(await savedLogin());
    const [headless] = hadLogin ? await signIn([site], true) : [null];
    // signIn deletes a login CWL turns down; the person then signs in by hand, and that login replaces it.
    const cookie = headless || (await signIn([site], false, hadLogin && !(await savedLogin())))[0];
    if (!cookie) throw new Error(`Could not sign in to ${site.name}. Run \`ubc-mcp login\`.`);
    return cookie;
  }

  return {
    /** The cookie source for one site. Concurrent callers share one renewal. */
    session(site: Site): Cookie {
      let current: string | null = null;
      let renewing: Promise<string> | null = null;
      return async (stale) => {
        if (current && current !== stale) return current;
        renewing ??= renew(site, stale).finally(() => (renewing = null));
        return (current = await renewing);
      };
    },

    /** Signs in to every site in one visible window. `remember` saves the login typed there without asking. */
    async login(sites: Site[], remember: boolean): Promise<void> {
      const cookies = await signIn(sites, false, remember);
      const failed = sites.filter((_, i) => !cookies[i]).map((s) => s.name);
      if (failed.length) throw new Error(`Login did not finish for ${failed.join(' and ')}.`);
    },

    async logout(sites: Site[]): Promise<void> {
      rmSync(profileDir, { recursive: true, force: true });
      for (const site of sites) rmSync(sessionFile(site), { force: true });
      await Bun.secrets.delete(SECRET);
    },
  };
}

/** Every Windows has Edge; elsewhere Playwright finds Chrome. Other Chromium browsers need `UBC_MCP_BROWSER`. */
function browser() {
  const path = process.env.UBC_MCP_BROWSER;
  return path ? { executablePath: path } : { channel: platform() === 'win32' ? 'msedge' : 'chrome' };
}

/**
 * Asks in the browser window, once sign-in is done, whether to save the CWL login just typed. No answer in two
 * minutes, or a closed window, is a no.
 */
async function askToSave(page: import('playwright-core').Page): Promise<boolean> {
  await page.setContent(SAVE_PAGE);
  await page.waitForSelector('body[data-choice]', { timeout: 120_000 }).catch(() => {});
  return (await page.getAttribute('body', 'data-choice').catch(() => null)) === 'save';
}

const SAVE_PAGE = `<!doctype html><title>UBC MCP</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.5rem;color:#111}
button{font:inherit;padding:.5rem 1.1rem;margin-right:.5rem;border-radius:.4rem;border:1px solid #888;background:#fff;cursor:pointer}
button.yes{background:#002145;color:#fff;border-color:#002145}</style>
<body><h1 style="font-size:1.4rem">You're signed in</h1>
<p>Save your CWL login on this computer, so you're signed in automatically when a session runs out?</p>
<p style="color:#555;font-size:.9rem">It's kept in your system keychain and only ever typed into authentication.ubc.ca. Remove it any time with <code>logout</code>.</p>
<button class=yes onclick="document.body.dataset.choice='save'">Save</button><button onclick="document.body.dataset.choice='no'">Don't save</button>`;
