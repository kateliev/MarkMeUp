import { looseKey, domainOf, stripTracking } from './urls.js';
import { walk, pathOf } from './model.js';

export const MATCH = {
  loose: { label: 'Same page', hint: 'Ignores http/https, www, #anchors and tracking codes', key: (n) => looseKey(n.url) },
  exact: { label: 'Exact address', hint: 'Every character of the address matches', key: (n) => n.url },
  title: { label: 'Same name', hint: 'Same name on the same site. Check these by eye', key: (n) => (n.title.trim() ? `${domainOf(n.url)}|${n.title.trim().toLowerCase()}` : null) },
};

/** Each rule rates a copy from 0 to 1. Weights run from -5 (favor `low`) to 5 (favor `high`). */
export const RULES = [
  { id: 'age', low: 'Oldest', high: 'Newest', weight: -1, value: (n) => n.added },
  { id: 'used', low: 'Not opened lately', high: 'Opened lately', weight: 2, value: (n) => n.used },
  { id: 'depth', low: 'Near the top', high: 'Deep in folders', weight: 3, value: (n, nodes) => pathOf(nodes, n.id).length },
  { id: 'title', low: 'Short name', high: 'Long name', weight: 1, value: (n) => Math.min(n.title.length, 80) },
  { id: 'https', low: 'Plain http', high: 'Secure https', weight: 2, value: (n) => (n.url.startsWith('https:') ? 1 : 0) },
  { id: 'clean', low: 'Full address', high: 'Clean address', weight: 1, value: (n) => stripTracking(n.url).length - n.url.length },
];
export const defaultWeights = () => Object.fromEntries(RULES.map((r) => [r.id, r.weight]));

/** folderWeights: { folderId: -5..5 }. Subfolders inherit; the nearest rated folder decides. */
function folderScore(nodes, id, folderWeights) {
  for (let p = nodes[id].parent; p && p !== '0'; p = nodes[p].parent) if (folderWeights[p] !== undefined) return folderWeights[p];
  return 0;
}

export function scoreGroup(nodes, items, weights, folderWeights = {}) {
  const scores = items.map((n) => folderScore(nodes, n.id, folderWeights) * 2);
  for (const rule of RULES) {
    const w = weights[rule.id] || 0;
    const values = items.map((n) => rule.value(n, nodes));
    const min = Math.min(...values);
    const span = Math.max(...values) - min;
    if (!w || !span) continue;
    values.forEach((v, i) => {
      const part = (v - min) / span;
      scores[i] += Math.abs(w) * (w > 0 ? part : 1 - part);
    });
  }
  return scores;
}

/** Returns [{ key, items: [{ node, score }] }], best copy first in each group. */
export function findDuplicates(nodes, { match = 'loose', weights = defaultWeights(), folderWeights = {}, scope = '0' } = {}) {
  const groups = new Map();
  for (const n of walk(nodes, scope)) {
    const key = n.url && MATCH[match].key(n);
    if (!key) continue;
    if (groups.has(key)) groups.get(key).push(n);
    else groups.set(key, [n]);
  }
  const out = [];
  for (const [key, items] of groups) {
    if (items.length < 2) continue;
    const scores = scoreGroup(nodes, items, weights, folderWeights);
    out.push({ key: `${match}:${key}`, items: items.map((node, i) => ({ node, score: scores[i] })).sort((a, b) => b.score - a.score) });
  }
  return out.sort((a, b) => b.items.length - a.items.length);
}

/** Groups of folders that share a name and a parent. */
export function sameNameFolders(nodes) {
  const groups = new Map();
  for (const n of walk(nodes)) {
    if (!n.children || n.parent === '0' || !n.title.trim()) continue;
    const key = `${n.parent}|${n.title.trim().toLowerCase()}`;
    groups.set(key, [...(groups.get(key) || []), n]);
  }
  return [...groups.values()].filter((g) => g.length > 1);
}

/** Folders with no link anywhere below them. Only the topmost of each empty branch. */
export function emptyFolders(nodes) {
  const out = [];
  const isEmpty = (id) => {
    const empties = [];
    let used = false;
    for (const c of nodes[id].children) {
      if (nodes[c].children && isEmpty(c)) empties.push(nodes[c]);
      else used = true;
    }
    if (!used && id !== '0' && nodes[id].parent !== '0') return true;
    out.push(...empties);
    return false;
  };
  isEmpty('0');
  return out;
}
