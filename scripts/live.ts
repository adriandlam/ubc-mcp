/**
 * Live check against the real Canvas and Workday, signed in as you: run `bun run live` before a release. It catches
 * what the unit tests can't, such as a change in UBC's sign-in, in Canvas, or in Workday's web app protocol, which
 * isn't a public API.
 */
import { strict as assert } from 'node:assert';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { MAX_CHARS } from '../src/mcp';

const client = new Client({ name: 'live-check', version: '0' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: ['src/cli.ts'], env: process.env as Record<string, string>, stderr: 'inherit' }));

async function call(name: string, args: Record<string, unknown>): Promise<string> {
  const started = Date.now();
  const r = await client.callTool({ name, arguments: args });
  const text = (r.content as { text?: string }[]).map((c) => c.text ?? '').join('\n');
  assert.ok(!r.isError, `${name} failed: ${text}`);
  assert.ok(text.length <= MAX_CHARS + 200, `${name} sent ${text.length} characters`);
  console.error(`ok ${name} (${text.length} chars, ${Date.now() - started} ms)`);
  return text;
}

assert.match(await call('canvas_get', { path: 'users/self' }), /"name"/);
const courses = JSON.parse(await call('canvas_get', { path: 'courses', params: { enrollment_state: 'active' } }));
assert.ok(Array.isArray(courses), 'courses should be a list');
await call('canvas_get', { path: 'users/self/todo' });
assert.match(await call('workday_search', { query: 'find course sections' }), /Find Course Sections/);

// Find Courses takes no term, so this keeps working as the years roll over.
const search = { page: '3005$2765', search: 'MATH_V' };
const first = await call('workday_get', search);
assert.match(first, /^## \d+ results for "MATH_V", showing 1-\d+/m);
const next = first.match(/pass offset (\d+)/)?.[1];
if (next) assert.match(await call('workday_get', { ...search, offset: Number(next) }), new RegExp(`showing ${Number(next) + 1}-`));

assert.match(await call('ubc_exam_schedule', { courses: ['MATH 100'] }), /MATH_V 100|No exam listed/);

await client.close();
console.error('Live check passed');
