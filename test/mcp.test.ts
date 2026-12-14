import { afterAll, beforeAll, expect, test } from 'bun:test';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { MAX_CHARS, text } from '../src/mcp';

// Starts the real server the way a client does, over stdio. Nothing here signs in or reaches Canvas or Workday.
const client = new Client({ name: 'smoke-test', version: '0' });
beforeAll(() => client.connect(new StdioClientTransport({ command: process.execPath, args: ['src/cli.ts'] })));
afterAll(() => client.close());

test('lists every tool as read-only', async () => {
  const { tools } = await client.listTools();
  expect(tools.map((t) => t.name).sort()).toEqual(['canvas_get', 'canvas_read_file', 'ubc_exam_schedule', 'workday_get', 'workday_read_file', 'workday_search']);
  for (const t of tools) expect(t.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
});

test('turns bad arguments into an error the model can read', async () => {
  const r = await client.callTool({ name: 'canvas_get', arguments: { path: '' } });
  expect(r.isError).toBe(true);
  expect(JSON.stringify(r.content)).toContain('path');
});

test('cuts long text at a line break and says how much is left', () => {
  const long = Array.from({ length: 5000 }, (_, i) => `row ${i} ${'x'.repeat(20)}`).join('\n');
  const { text: t } = text(long) as { text: string };
  expect(t.length).toBeLessThan(MAX_CHARS + 200);
  expect(t).toMatch(/\n\[\d+ more lines not shown/);
});

test('checks arguments of every tool, not just the first', async () => {
  const r = await client.callTool({ name: 'ubc_exam_schedule', arguments: { courses: [] } });
  expect(r.isError).toBe(true);
  expect(JSON.stringify(r.content)).toContain('courses');
});
