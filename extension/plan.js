// Works out how to turn Edge's live favorites into the working copy, then does it.
// Edge may have changed since the copy was taken, so this is a three-way merge:
//   baseline = the copy taken from Edge, work = your edits, live = Edge right now.
// No DOM and no chrome.* here, so the tests can run the same code.

const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/** chrome.bookmarks.getTree() -> flat map, limited to the given top-level folders. */
export function fromChrome(tree, rootIds) {
  const nodes = { 0: { id: '0', parent: null, title: 'Favorites', children: [] } };
  const add = (n, parent) => {
    const node = { id: n.id, parent, title: n.title, added: n.dateAdded || 0, used: n.dateLastUsed || 0 };
    nodes[n.id] = node;
    if (n.url === undefined) node.children = (n.children || []).map((c) => add(c, n.id));
    else node.url = n.url;
    return n.id;
  };
  for (const r of tree[0].children) if (rootIds.includes(r.id)) nodes[0].children.push(add(r, '0'));
  return nodes;
}

/** Returns a reason to stop when the live tree is clearly not the one that was copied. */
export function mismatch(baseline, live) {
  if (baseline['0'].children.some((id) => !live[id])) return 'The top-level folders do not match.';
  const isOther = (b, l) => {
    if (!b.children !== !l.children) return true;
    if (b.title === l.title) return false;
    return b.children ? b.children.length > 0 && !b.children.some((c) => l.children.includes(c)) : b.url !== l.url;
  };
  let total = 0;
  let wrong = 0;
  let missing = 0;
  for (const id in baseline) {
    if (id === '0' || baseline[id].parent === '0') continue;
    total++;
    if (!live[id]) missing++;
    else if (isOther(baseline[id], live[id])) wrong++;
  }
  if (wrong > Math.max(3, total * 0.02)) return `${wrong} favorites do not match the copy.`;
  if (missing > Math.max(20, total * 0.2) || (missing + wrong) * 2 > total) return `${missing} favorites from the copy are not in this Edge profile.`;
  return null;
}

export function buildTarget(baseline, work, live, respectMoves = true) {
  const B = baseline;
  const W = work;
  const L = live;
  const notes = [];
  const label = (n) => n.title || n.url || '(no name)';
  // Without this, a working copy from elsewhere would look like "delete everything".
  if (!same(B['0'].children, W['0'].children)) throw new Error('The working copy belongs to another collection.');

  // Deleted in the app. Anything edited in Edge meanwhile is kept.
  const remove = new Set(Object.keys(B).filter((id) => !W[id] && L[id]));
  for (const id of remove) {
    if (B[id].title !== L[id].title || B[id].url !== L[id].url) {
      remove.delete(id);
      notes.push(`Kept “${label(L[id])}”: it was edited in Edge after the copy.`);
    }
  }

  // Nodes whose place is decided by Edge, not by the working copy.
  const movedInEdge = (id) => respectMoves && B[id] && W[id] && L[id] && B[id].parent === W[id].parent && L[id].parent !== B[id].parent;
  const extra = new Set();
  for (const id in L) {
    if (id === '0' || L[id].parent === '0') continue;
    if (!B[id] || movedInEdge(id) || (!W[id] && !remove.has(id))) extra.add(id);
  }
  // A deleted folder that still holds such a node must survive.
  for (const id of [...extra]) {
    for (let p = L[id].parent; p !== '0'; p = L[p].parent) {
      if (remove.delete(p)) {
        extra.add(p);
        notes.push(`Kept the folder “${label(L[p])}”: Edge has something new in it.`);
      }
    }
  }

  const T = {};
  const place = (id) => {
    const w = W[id];
    const b = B[id];
    const l = L[id];
    const children = w.children?.filter((c) => !movedInEdge(c)).map(place).filter(Boolean);
    if (b && !l && !children?.length) return null; // deleted in Edge meanwhile
    T[id] = { id, isNew: !l, title: l && b && w.title === b.title ? l.title : w.title };
    if (children) T[id].children = children;
    else T[id].url = l && b && w.url === b.url ? l.url : w.url;
    return id;
  };
  T['0'] = { id: '0', title: '', children: W['0'].children.map(place) };

  for (const id of extra) {
    if (T[id]) continue;
    if (W[id]) place(id); // a folder moved in Edge keeps the contents chosen in the app
    else T[id] = { id, title: L[id].title, ...(L[id].children ? { children: [] } : { url: L[id].url }) };
  }

  // Folders you did not touch follow Edge's current order.
  for (const id in T) {
    if (id !== '0' && T[id].children && W[id]?.children && B[id] && L[id] && same(W[id].children, B[id].children)) {
      const order = new Map(L[id].children.map((c, i) => [c, i]));
      T[id].children.sort((a, b) => (order.get(a) ?? 1e9) - (order.get(b) ?? 1e9));
    }
  }
  // Slot the extras in next to the neighbor they have in Edge.
  for (const id in L) {
    const kids = L[id].children;
    if (!kids || !T[id]?.children) continue;
    kids.forEach((c, i) => {
      if (!extra.has(c)) return;
      const list = T[id].children;
      let at = i === kids.length - 1 ? list.length : 0;
      for (let k = i - 1; k >= 0 && !at; k--) at = list.indexOf(kids[k]) + 1;
      list.splice(at, 0, c);
    });
  }

  // Opposite folder moves on the two sides can form a loop. Then the working copy wins.
  const seen = new Set(['0']);
  for (const id of seen) for (const c of T[id].children || []) seen.add(c);
  if (respectMoves && Object.keys(T).some((id) => !seen.has(id))) return buildTarget(B, W, L, false);

  // An interrupted run may have created some of the new nodes already: reuse them.
  for (const id of seen) {
    const t = T[id];
    for (const c of [...(t?.children || [])]) {
      const n = T[c];
      if (!n.isNew) continue;
      const twin = t.children.find((x) => !B[x] && L[x] && T[x].title === n.title && T[x].url === n.url && !T[x].children === !n.children);
      if (!twin) continue;
      T[twin] = { ...n, id: twin, isNew: false, ...(n.children && { children: [...n.children, ...T[twin].children] }) };
      t.children = t.children.filter((x) => x !== twin).map((x) => (x === c ? twin : x));
      delete T[c];
    }
  }
  return { target: T, remove: [...remove], notes };
}

/** Positions of the longest run that is already in order: those items need no move. */
function settled(list) {
  const tails = [];
  const prev = [];
  list.forEach((v, i) => {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[tails[mid]] < v) lo = mid + 1;
      else hi = mid;
    }
    prev[i] = tails[lo - 1];
    tails[lo] = i;
  });
  const keep = new Set();
  for (let i = tails.at(-1); i !== undefined; i = prev[i]) keep.add(i);
  return keep;
}

/** `api` is chrome.bookmarks, or fakeApi() for a dry run. */
export async function execute({ target, remove }, live, api, onStep = () => {}) {
  const kids = {};
  const parentOf = {};
  for (const n of Object.values(live)) {
    parentOf[n.id] = n.parent;
    if (n.children) kids[n.id] = [...n.children];
  }
  const ids = {}; // new id -> id given by Edge
  const report = { created: 0, moved: 0, updated: 0, removed: 0, errors: [], ids };
  const attempt = async (kind, node, fn) => {
    try {
      const result = await fn();
      report[kind]++;
      onStep(report);
      return result || true;
    } catch (e) {
      report.errors.push(`${node.title || node.url || '(no name)'}: ${e.message}`);
      return null;
    }
  };

  // Parents before children: every destination is already in its final place.
  const queue = [...target['0'].children];
  for (const folderId of queue) {
    const folder = target[folderId];
    const pid = ids[folderId] || folderId;
    if (!kids[pid]) continue; // this folder could not be created
    const position = new Map(kids[pid].map((c, i) => [c, i]));
    const here = folder.children.filter((c) => position.has(c));
    const keep = settled(here.map((c) => position.get(c)));
    const stay = new Set(here.filter((_, i) => keep.has(i)));
    let last = null;
    for (const c of folder.children) {
      const t = target[c];
      const index = last === null ? 0 : kids[pid].indexOf(last) + 1;
      if (t.isNew) {
        const made = await attempt('created', t, () => api.create({ parentId: pid, index, title: t.title, ...(t.children ? {} : { url: t.url }) }));
        if (!made) continue;
        ids[c] = made.id;
        parentOf[made.id] = pid;
        kids[pid].splice(index, 0, made.id);
        if (t.children) kids[made.id] = [];
      } else {
        if (!stay.has(c)) {
          if (await attempt('moved', t, () => api.move(c, { parentId: pid, index }))) {
            const from = kids[parentOf[c]];
            const old = from.indexOf(c);
            from.splice(old, 1);
            kids[pid].splice(parentOf[c] === pid && old < index ? index - 1 : index, 0, c);
            parentOf[c] = pid;
          } else continue;
        }
        const change = {};
        if (t.title !== live[c].title) change.title = t.title;
        if (t.url !== live[c].url) change.url = t.url;
        if (Object.keys(change).length) await attempt('updated', t, () => api.update(c, change));
      }
      last = ids[c] || c;
      if (t.children) queue.push(c);
    }
  }

  // Deepest first, one by one. Edge refuses to remove a folder that is not empty, which is what we want.
  const depth = (id) => (live[id].parent === null ? 0 : 1 + depth(live[id].parent));
  for (const id of [...remove].sort((a, b) => depth(b) - depth(a))) await attempt('removed', live[id], () => api.remove(id));
  return report;
}

/** In-memory stand-in with the same index rules as Edge. */
export function fakeApi(live) {
  const nodes = structuredClone(live);
  let next = 1e9;
  const get = (id) => {
    if (!nodes[id]) throw new Error(`No favorite with id ${id}`);
    return nodes[id];
  };
  return {
    nodes,
    async create({ parentId, index, title, url }) {
      const id = String(next++);
      get(parentId).children.splice(index, 0, id);
      nodes[id] = { id, parent: parentId, title, ...(url === undefined ? { children: [] } : { url }) };
      return { id };
    },
    async move(id, { parentId, index }) {
      const n = get(id);
      for (let p = parentId; p; p = nodes[p].parent) if (p === id) throw new Error('Cannot move a folder into itself');
      if (index > get(parentId).children.length) throw new Error('Index out of bounds');
      const from = get(n.parent).children;
      const old = from.indexOf(id);
      from.splice(old, 1);
      get(parentId).children.splice(n.parent === parentId && old < index ? index - 1 : index, 0, id);
      n.parent = parentId;
      return { id };
    },
    async update(id, change) { return Object.assign(get(id), change); },
    async remove(id) {
      const n = get(id);
      if (n.children?.length) throw new Error('The folder is not empty');
      const list = nodes[n.parent].children;
      list.splice(list.indexOf(id), 1);
      delete nodes[id];
    },
  };
}

/** The target as a working copy with Edge's ids: what is still pending after errors. */
export function targetAsWork(target, ids, live) {
  const out = {};
  const add = (id, parent) => {
    const t = target[id];
    const real = ids[id] || id;
    out[real] = { id: real, parent, title: t.title, added: live[real]?.added || 0, used: live[real]?.used || 0 };
    if (t.children) out[real].children = t.children.map((c) => add(c, real));
    else out[real].url = t.url;
    return real;
  };
  add('0', null);
  out['0'].title = 'Favorites';
  return out;
}
