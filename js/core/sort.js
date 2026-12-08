import { siteOf, domainOf } from './urls.js';

const { compare: text } = new Intl.Collator(['en', 'bg'], { numeric: true, sensitivity: 'base' });
const byName = (a, b) => text(a.title, b.title);
// A folder has no address, so its name stands in for one.
const domain = (n) => (n.url ? domainOf(n.url) : n.title);
const site = (n) => (n.url ? siteOf(n.url) : n.title);

export const SORTS = {
  name: { label: 'Name', compare: byName },
  domain: { label: 'Domain', compare: (a, b) => text(domain(a), domain(b)) || text(site(a), site(b)) || byName(a, b) },
  url: { label: 'Full address', compare: (a, b) => text(a.url || a.title, b.url || b.title) || byName(a, b) },
  added: { label: 'Date added', compare: (a, b) => a.added - b.added || byName(a, b) },
  used: { label: 'Last opened', compare: (a, b) => a.used - b.used || byName(a, b) },
};

/** folders: "first" sorts them on top, "keep" leaves them on top in their own order, "mixed" sorts all together. */
export function sortIds(nodes, ids, { by = 'name', desc = false, folders = 'first' } = {}) {
  const items = ids.map((id) => nodes[id]);
  const compare = (a, b) => (desc ? -1 : 1) * SORTS[by].compare(a, b);
  if (folders === 'mixed') return items.sort(compare).map((n) => n.id);
  const dirs = items.filter((n) => n.children);
  if (folders === 'first') dirs.sort(compare);
  return [...dirs, ...items.filter((n) => !n.children).sort(compare)].map((n) => n.id);
}

/** Sorts one folder, and with `deep` everything below it too. */
export function sortFolder(draft, id, options) {
  const todo = [id];
  while (todo.length) {
    const folder = draft.nodes[todo.pop()];
    if (folder.id !== '0') {
      const sorted = sortIds(draft.nodes, folder.children, options);
      if (sorted.join() !== folder.children.join()) draft.patch(folder.id, { children: sorted });
    }
    if (options.deep) todo.push(...folder.children.filter((c) => draft.nodes[c].children));
  }
}

/** Sorts only the selected items, inside the slots they already occupy. */
export function sortSelection(draft, parent, ids, options) {
  const set = new Set(ids);
  const list = draft.nodes[parent].children;
  const sorted = sortIds(draft.nodes, list.filter((c) => set.has(c)), options);
  draft.patch(parent, { children: list.map((c) => (set.has(c) ? sorted.shift() : c)) });
}

/** Moves loose links into one folder per domain. Reuses a folder that already has that name. */
export function groupByDomain(draft, parent, min) {
  const groups = new Map();
  for (const id of draft.nodes[parent].children) {
    const { url } = draft.nodes[id];
    if (url === undefined) continue;
    const key = domainOf(url);
    groups.set(key, [...(groups.get(key) || []), id]);
  }
  let made = 0;
  for (const [key, ids] of [...groups].sort((a, b) => text(a[0], b[0]))) {
    if (!key || ids.length < min) continue;
    const existing = draft.nodes[parent].children.find((c) => draft.nodes[c].children && draft.nodes[c].title.toLowerCase() === key);
    draft.move(ids, existing || draft.insert(parent, made, { title: key }));
    made++;
  }
  return made;
}
