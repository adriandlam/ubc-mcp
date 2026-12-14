#!/usr/bin/env bun
/**
 * UBC gives students no API tokens for Canvas or Workday, so this signs in with CWL in a real browser and uses that
 * browser session's cookies: with the Canvas API, and with the Workday web app's own JSON protocol.
 */
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createAuth, type Site } from './auth';
import { createCanvas, isLoginPage } from './canvas';
import { canvasGet } from './canvas-get';
import { canvasReadFile } from './canvas-read-file';
import { examSchedule } from './exam-schedule';
import { serve } from './mcp';
import { createWorkday } from './workday';
import { workdayGet } from './workday-get';
import { workdayReadFile } from './workday-read-file';
import { workdaySearch } from './workday-search';

const env = process.env;
const canvasBase = new URL(env.CANVAS_URL || 'https://canvas.ubc.ca');
const workdayBase = new URL(env.WORKDAY_URL || 'https://wd10.myworkday.com/ubc/');
const sites: Site[] = [
  {
    name: 'Canvas',
    start: canvasBase.href,
    base: canvasBase,
    signedIn: (u) => u.origin === canvasBase.origin && !isLoginPage(u, canvasBase),
  },
  {
    name: 'Workday',
    start: env.WORKDAY_URL ? workdayBase.href : 'https://myworkday.ubc.ca',
    base: workdayBase,
    // Workday's app pages live under /<tenant>/d/; anything else is still the sign-in dance.
    signedIn: (u) => u.origin === workdayBase.origin && u.pathname.startsWith(`${workdayBase.pathname}d/`),
  },
];

const auth = createAuth(env.UBC_MCP_DIR || join(homedir(), '.ubc-mcp'));
const canvas = createCanvas(canvasBase, auth.session(sites[0]!));
const wd = createWorkday(workdayBase, auth.session(sites[1]!));

try {
  switch (process.argv[2] ?? 'serve') {
    case 'serve':
      await serve([canvasGet(canvas), canvasReadFile(canvas), workdaySearch(wd), workdayGet(wd), workdayReadFile(wd), examSchedule]);
      break;
    case 'login': {
      await auth.login(sites, process.argv.includes('--remember'));
      const me = await canvas.get<{ name: string }>('users/self');
      const home = await wd.page('home');
      console.log(`Signed in to Canvas as ${me.name} and to Workday as ${home.currentUser?.label ?? 'you'}.`);
      break;
    }
    case 'logout':
      await auth.logout(sites);
      console.log('Signed out: removed the browser profile, sessions and any saved CWL login.');
      break;
    default:
      console.error('usage: ubc-mcp [serve | login [--remember] | logout]');
      process.exit(1);
  }
} catch (e) {
  // A command-line failure is for a person: the message, not a stack trace.
  console.error((e as Error).message);
  process.exit(1);
}
