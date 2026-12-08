// The bookmark tree as a flat map: { id: { id, parent, title, url?, children?, added, used } }.
// Node "0" is the invisible root. Node objects are never mutated, only replaced, so
// old versions stay valid and undo is just "keep the previous map".

const EPOCH = 11644473600000; // Edge counts microseconds from the year 1601
const fromEdgeTime = (t) => (Number(t) ? Math.round(Number(t) / 1000 - EPOCH) : 0);

export const newId = () => `n-${crypto.randomUUID()}`;

/** Reads the parsed contents of Edge's Bookmarks file. */
export function fromEdgeFile(file) {
  const nodes = { 0: { id: '0', parent: null, title: 'Favorites', children: [] } };
  const add = (n, parent) => {
    if (nodes[n.id]) throw new Error(`Duplicate id ${n.id} in the Bookmarks file`);
    const node = { id: n.id, parent, title: n.name, added: fromEdgeTime(n.date_added), used: fromEdgeTime(n.date_last_used) };
    nodes[n.id] = node;
    if (n.type === 'folder') node.children = (n.children || []).map((c) => add(c, n.id));
    else node.url = n.url;
    return n.id;
  };
  for (const key of ['bookmark_bar', 'other', 'synced']) {
    if (file.roots[key]) nodes[0].children.push(add(file.roots[key], '0'));
  }
  return nodes;
}

/** The root and Edge's own top folders cannot be moved, renamed or deleted. */
export const isFixed = (nodes, id) => id === '0' || nodes[id]?.parent === '0';

export function pathOf(nodes, id) {
  const out = [];
  for (let n = nodes[id]; n && n.id !== '0'; n = nodes[n.parent]) out.unshift(n);
  return out;
}
export const pathText = (nodes, id) => pathOf(nodes, id).map((n) => n.title || '(no name)').join(' › ') || 'Favorites';

export function* walk(nodes, id = '0') {
  for (const c of nodes[id]?.children || []) {
    yield nodes[c];
    if (nodes[c].children) yield* walk(nodes, c);
  }
}
export function isInside(nodes, id, ancestor) {
  for (let n = nodes[id]; n; n = nodes[n.parent]) if (n.id === ancestor) return true;
  return false;
}
export function countLinks(nodes, id) {
  let total = 0;
  for (const n of walk(nodes, id)) if (!n.children) total++;
  return total;
}
/** Drops ids that already travel inside another selected folder. */
export function topmost(nodes, ids) {
  const set = new Set(ids);
  return ids.filter((id) => {
    for (let p = nodes[id]?.parent; p; p = nodes[p].parent) if (set.has(p)) return false;
    return !!nodes[id];
  });
}

/** Collects edits on a copy of the map. Read the result from `.nodes`. */
export class Draft {
  constructor(nodes) { this.nodes = { ...nodes }; }

  patch(id, change) { this.nodes[id] = { ...this.nodes[id], ...change }; }

  /** Without a url the new node is a folder. tags, note, keyword and role come from bookmark files. */
  insert(parent, index, { title, url, children, added = Date.now(), used = 0, tags, note, keyword, role }) {
    const id = newId();
    this.nodes[id] = { id, parent, title, added, used, ...(url === undefined ? { children: [] } : { url }), ...(tags && { tags }), ...(note && { note }), ...(keyword && { keyword }), ...(role && { role }) };
    const list = [...this.nodes[parent].children];
    list.splice(index ?? list.length, 0, id);
    this.patch(parent, { children: list });
    for (const child of children || []) this.insert(id, undefined, child);
    return id;
  }

  /** Moves nodes, in the given order, in front of the child now at `index`. Returns how many moved. */
  move(ids, parent, index) {
    const moving = topmost(this.nodes, ids).filter((id) => !isFixed(this.nodes, id) && !isInside(this.nodes, parent, id));
    if (parent === '0' || !moving.length) return 0;
    const set = new Set(moving);
    const before = this.nodes[parent].children;
    const at = before.slice(0, index ?? before.length).filter((id) => !set.has(id)).length;
    for (const p of new Set(moving.map((id) => this.nodes[id].parent))) {
      this.patch(p, { children: this.nodes[p].children.filter((id) => !set.has(id)) });
    }
    const list = [...this.nodes[parent].children];
    list.splice(at, 0, ...moving);
    this.patch(parent, { children: list });
    for (const id of moving) if (this.nodes[id].parent !== parent) this.patch(id, { parent });
    return moving.length;
  }

  copy(ids, parent, index) {
    if (parent === '0') return [];
    const tree = (id) => {
      const { title, url, children, tags, note } = this.nodes[id];
      return { title, url, tags, note, children: children?.map(tree) };
    };
    const trees = topmost(this.nodes, ids).map(tree);
    let at = index ?? this.nodes[parent].children.length;
    return trees.map((t) => this.insert(parent, at++, t));
  }

  /** Removes nodes with everything inside them. Returns how many of the given nodes went. */
  remove(ids) {
    let count = 0;
    for (const id of topmost(this.nodes, ids)) {
      if (isFixed(this.nodes, id)) continue;
      const { parent } = this.nodes[id];
      this.patch(parent, { children: this.nodes[parent].children.filter((c) => c !== id) });
      for (const n of [...walk(this.nodes, id)]) delete this.nodes[n.id];
      delete this.nodes[id];
      count++;
    }
    return count;
  }
}

/** Items read from a file -> working copy. One fixed top folder stands for the file itself. */
export function fromItems(items, title) {
  const draft = new Draft({ 0: { id: '0', parent: null, title: 'Collection', children: [] } });
  const dated = (list) => list.map((n) => ({ ...n, added: n.added || 0, ...(n.children && { children: dated(n.children) }) }));
  draft.insert('0', 0, { title, added: 0, children: dated(items) });
  return draft.nodes;
}

const details = (n) => [n.title, n.url, n.note || '', (n.tags || []).join()].join('\n');

/** What changed between the copy taken from Edge and the working copy. */
export function diff(before, after) {
  const out = { added: [], removed: [], edited: [], moved: [], reordered: [] };
  for (const id in after) {
    const a = after[id];
    const b = before[id];
    if (id === '0' || a === b) continue;
    if (!b) { out.added.push(a); continue; }
    if (details(a) !== details(b)) out.edited.push({ node: a, was: b });
    if (a.parent !== b.parent) out.moved.push({ node: a, was: b });
    if (a.children) {
      const stayed = (list) => list.filter((c) => before[c]?.parent === id && after[c]?.parent === id).join();
      if (stayed(a.children) !== stayed(b.children)) out.reordered.push(a);
    }
  }
  for (const id in before) if (!after[id]) out.removed.push(before[id]);
  out.total = out.added.length + out.removed.length + out.edited.length + out.moved.length + out.reordered.length;
  return out;
}

/** Turns an old tree into a working copy: nodes that Edge no longer has get new ids. */
export function adopt(old, baseline) {
  const matches = (id) => {
    const o = old[id];
    const b = baseline[id];
    if (!b || !o.children !== !b.children) return false;
    if (isFixed(old, id)) return isFixed(baseline, id);
    return o.children ? o.title === b.title : o.url === b.url;
  };
  const map = {};
  for (const id in old) map[id] = matches(id) ? id : newId();
  const out = {};
  for (const id in old) {
    const n = { ...old[id], id: map[id], parent: old[id].parent === null ? null : map[old[id].parent] };
    if (n.children) n.children = n.children.map((c) => map[c]);
    out[n.id] = n;
  }
  return out;
}
