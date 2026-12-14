/** A Workday page: the JSON widget tree its web app renders. */
export type Page = Record<string, any>;

// Pagination responses carry the items separately from the original result widget.
export type FacetResult = Page & { items?: Page[]; from?: number };

export const titleOf = (p: Page): string | undefined => p.title?.text ?? p.title?.instances?.[0]?.text;

export function widgets(node: unknown, kind: string): Page[] {
  if (!node || typeof node !== 'object') return [];
  const here = (node as Page).widget === kind ? [node as Page] : [];
  return here.concat(Object.values(node).flatMap((v) => widgets(v, kind)));
}
