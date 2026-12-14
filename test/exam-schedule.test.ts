import { afterEach, expect, test } from 'bun:test';
import { examSchedule } from '../src/exam-schedule';

const page = `<table><tbody>
<tr class="row-2"><td class="column-1">MATH</td><td class="column-2">MATH_V 300.101</td><td class="column-3">DEC 11 2026 12:00 PM</td><td class="column-4"><a href="https://learningspaces.ubc.ca/x">SHRM B1001</a></td><td class="column-5"></td><td class="column-6"></td></tr>
<tr class="row-3"><td class="column-1">CONS</td><td class="column-2">CONS_V 127.101</td><td class="column-3">DEC 14 2026 07:00 PM</td><td class="column-4">MIHB B1402</td><td class="column-5">ABU-PUG</td><td class="column-6"></td></tr>
<tr class="row-4"><td class="column-1">AMNE</td><td class="column-2">AMNE_V 379.001</td><td class="column-3"> </td><td class="column-4"> </td><td class="column-5"> </td><td class="column-6">Cancelled: Dec 19 2026, 3:30pm</td></tr>
</tbody></table>`;

const realFetch = globalThis.fetch;
afterEach(() => void (globalThis.fetch = realFetch));

test('finds exams by loose course code and says which courses have none', async () => {
  globalThis.fetch = (async () => new Response(page)) as unknown as typeof fetch;
  const [{ text }] = (await examSchedule.run({ courses: ['math 300', 'CONS_V 127.101', 'AMNE 379', 'PHIL 378'] })) as any;
  expect(text).toContain('| MATH_V 300.101 | DEC 11 2026 12:00 PM | SHRM B1001 |  |  |');
  expect(text).toContain('| CONS_V 127.101 | DEC 14 2026 07:00 PM | MIHB B1402 | ABU-PUG |  |');
  expect(text).toContain('Cancelled: Dec 19 2026, 3:30pm');
  expect(text).toContain('No exam listed for PHIL 378.');
});
