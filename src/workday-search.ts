import * as z from 'zod/v4';
import { text, type Tool, tool } from './mcp';
import type { Workday } from './workday';

export function workdaySearch(wd: Workday): Tool {
  return tool({
    name: 'workday_search',
    title: 'Search Workday',
    description: `Search UBC Workday by name, as its search box does: tasks and reports such as "grades", "statement", "saved schedules", "transcript", "holds". Each result has a path to open with workday_get. "Report" results only show data; "Task" results are forms, and workday_get can open them but never submits them.`,
    inputSchema: z.object({ query: z.string().min(1).describe('What to look for, e.g. "academic record"') }),
    async run({ query }) {
      const results = await wd.search(query);
      if (!results.length) return [text(`Nothing in Workday matches "${query}".`)];
      return [text(results.map((r) => JSON.stringify(r)).join('\n'))];
    },
  });
}
