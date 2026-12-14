export type Choice = { instanceId: string; text: string };
export type FieldValue = string | number | boolean | (string | number)[];
export type NextPrompt = { instanceId: string; propertyName: string };

export const sameLabel = (a: unknown, b: unknown) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

export function pickChoice(pool: Choice[], wanted: string, what: string): Choice {
  const exact = pool.filter((c) => sameLabel(c.text, wanted));
  const found = exact.length ? exact : pool.filter((c) => c.text.toLowerCase().includes(wanted.toLowerCase()));
  if (found.length === 1) return found[0];
  throw new Error(`"${wanted}" ${found.length ? 'matches several' : 'is not one'} of ${what}: ${pool.map((c) => c.text).join('; ')}`);
}
