import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import type * as z from 'zod/v4';
import pkg from '../package.json';

export type Content =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }
  | { type: 'resource'; resource: { uri: string; mimeType: string; blob: string } };

/** An MCP tool. The SDK checks arguments against `inputSchema` before `run` sees them. */
export type Tool<S extends z.ZodObject = z.ZodObject> = {
  name: string;
  title: string;
  description: string;
  inputSchema: S;
  run(args: z.infer<S>): Promise<Content[]>;
};

/** Declares a tool with `run`'s arguments typed from its schema. */
export const tool = <S extends z.ZodObject>(t: Tool<S>): Tool => t as unknown as Tool;

/** Every tool only reads, and asking twice changes nothing. */
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };

/** Clients cap tool results near 25,000 tokens; Claude Code saves anything bigger to a file instead of showing it. */
export const MAX_CHARS = 25_000;

/** A text result, cut at a line break when it's too long, with a note saying how much was left out. */
export function text(s: string): Content {
  if (s.length <= MAX_CHARS) return { type: 'text', text: s };
  const kept = s.slice(0, s.lastIndexOf('\n', MAX_CHARS) + 1 || MAX_CHARS);
  const lines = s.slice(kept.length).split('\n').length;
  return { type: 'text', text: `${kept}[${lines} more lines not shown. Ask for less: params that narrow the list, such as a date range, search_term or a later page.]` };
}

export function createServer(tools: Tool[]): McpServer {
  const server = new McpServer({ name: 'ubc-canvas', version: pkg.version });
  for (const t of tools)
    server.registerTool(t.name, { title: t.title, description: t.description, inputSchema: t.inputSchema, annotations: READ_ONLY }, async (args) => ({
      content: await t.run(args),
    }));
  return server;
}

/** Serves the tools over stdio until the client closes stdin. */
export function serve(tools: Tool[]): void {
  serveStdio(() => createServer(tools));
}
