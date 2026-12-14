import type { Workday } from './workday';
import { type Choice, type FieldValue, pickChoice, sameLabel } from './workday-choices';
import { type FacetResult, type Page, titleOf, widgets } from './workday-page';

/** Results a faceted search sends per page. */
export const PAGE_SIZE = 50;

type FacetQuery = { search?: string; filters?: Record<string, FieldValue>; offset?: number };

/**
 * Searches, filters and pages a faceted search in place (Find Course Sections). Workday moves the search to a new
 * state after every call and sends the new endpoints back, so each call uses the latest ones.
 */
export async function facetedSearch(wd: Workday, p: Page, { search, filters, offset }: FacetQuery): Promise<void> {
  const box: FacetResult | undefined = widgets(p, 'facetSearchResult')[0];
  if (!box) throw new Error(`${titleOf(p) ?? 'This page'} isn't a search page, so search, filters and offset don't apply.`);
  let ends = endpoints(box);
  let current = box;
  const post = async (type: 'Search' | 'Configure_Expand' | 'Replace', form: Record<string, string>) => {
    if (!ends[type]) throw new Error(`This search can't ${type.toLowerCase()}.`);
    const x = await wd.json(`${ends[type]}.htmld`, form);
    ends = { ...ends, ...endpoints(x) };
    return x;
  };
  if (search != null) current = await post('Search', { q: search });
  if (filters && Object.keys(filters).length) {
    const facets: Page[] = current.facetContainer?.facets ?? [];
    const chosen: [string, string[]][] = [];
    for (const [name, wanted] of Object.entries(filters)) {
      const facet = facets.find((f) => sameLabel(f.label, name));
      if (!facet) throw new Error(`No filter "${name}". Filters: ${facets.map((f) => f.label).join(', ')}.`);
      let values = facetChoices(facet.facetValues);
      const all = [wanted].flat().map(String);
      if (!all.every((w) => values.some((v) => v.text.toLowerCase().includes(w.toLowerCase())))) {
        const state = `<wml:Faceted_Search_State xmlns:wml="http://www.workday.com/ns/model/1.0"><wml:Facet_Configuration><wml:Facet_Expand_State><wml:Facet Expand="full" IID="${facet.iid}"/></wml:Facet_Expand_State></wml:Facet_Configuration></wml:Faceted_Search_State>`;
        values = facetChoices((await post('Configure_Expand', { expand: 'full', iid: facet.iid, state, 'lazy-load': 'true' })).facetValues);
      }
      chosen.push([facet.iid, all.map((w) => pickChoice(values, w, `the values of ${facet.label}`).instanceId)]);
    }
    current = await post('Replace', { facets: chosen.map(([f]) => f).join(','), ...Object.fromEntries(chosen.map(([f, v]) => [f, v.join(',')])) });
  }
  Object.assign(box, widgets(current, 'facetSearchResult')[0] ?? current);
  if (offset) {
    box.items = widgets(await wd.json(`${ends.Pagination}/${Math.max(0, Math.floor(offset))}.htmld`), 'templatedListItem');
    box.from = Math.floor(offset);
  }
}

const endpoints = (x: Page): Record<string, string> =>
  Object.fromEntries((x.endPoints ?? widgets(x, 'facetSearchResult')[0]?.endPoints ?? []).map((e: Page) => [e.type, e.uri]));

const facetChoices = (values: Page[] | null | undefined): Choice[] =>
  (values ?? []).map((v) => ({ instanceId: v.iid, text: v.label }));
