import test from 'node:test';
import assert from 'node:assert/strict';
import { Draft, diff, adopt, walk, fromItems } from '../js/core/model.js';
import { domainOf, looseKey, stripTracking, cleanInput } from '../js/core/urls.js';
import { sortFolder, sortSelection, groupByDomain } from '../js/core/sort.js';
import { findDuplicates, emptyFolders, sameNameFolders, defaultWeights } from '../js/core/dupes.js';
import { FORMATS, readBookmarks, toItems, countItems } from '../js/core/formats.js';
import { buildTarget, execute, fakeApi, mismatch, targetAsWork } from '../extension/plan.js';
import { resolveBins } from '../js/core/bins.js';

/** tree(['a', ['F', 'b', 'c']]) -> nodes under the favorites bar; ids are the names. */
function tree(bar, other = []) {
  const nodes = { 0: { id: '0', parent: null, title: '', children: ['1', '2'] } };
  const fill = (id, parent, list) => {
    nodes[id] = { id, parent, title: id, added: 0, used: 0, children: list.map((x) => (Array.isArray(x) ? x[0] : x)) };
    for (const x of list) {
      if (Array.isArray(x)) fill(x[0], id, x.slice(1));
      else nodes[x] = { id: x, parent: id, title: x, url: `https://${x}.com/`, added: 0, used: 0 };
    }
  };
  fill('1', '0', bar);
  fill('2', '0', other);
  return nodes;
}
const shape = (nodes, id = '0') => nodes[id].children.map((c) => (nodes[c].children ? [nodes[c].title, ...shape(nodes, c)] : nodes[c].title));
const edit = (nodes, fn) => { const d = new Draft(nodes); fn(d); return d.nodes; };

async function apply(base, work, live = base) {
  const plan = buildTarget(base, work, live);
  const api = fakeApi(live);
  const report = await execute(plan, live, api);
  return { report, plan, nodes: api.nodes };
}

test('draft moves keep order and refuse loops', () => {
  const t = tree(['a', 'b', 'c', 'd', ['F', ['G']]]);
  assert.deepEqual(shape(edit(t, (d) => d.move(['a', 'b'], '1', 4)))[0].slice(1, 5), ['c', 'd', 'a', 'b']);
  assert.deepEqual(shape(edit(t, (d) => d.move(['d'], '1', 0)))[0].slice(1, 5), ['d', 'a', 'b', 'c']);
  assert.equal(new Draft(t).move(['F'], 'G'), 0);
  assert.equal(new Draft(t).move(['1'], 'F'), 0);
  assert.equal(new Draft(t).remove(['1']), 0);
  assert.deepEqual(shape(t)[0], ['1', 'a', 'b', 'c', 'd', ['F', ['G']]], 'the original is untouched');
});

test('copying a folder into itself does not recurse forever', () => {
  const t = edit(tree([['F', 'a']]), (d) => d.copy(['F'], 'F'));
  assert.deepEqual(shape(t)[0], ['1', ['F', 'a', ['F', 'a']]]);
});

test('urls', () => {
  assert.equal(domainOf('https://docs.example.co.uk/x'), 'example.co.uk');
  assert.equal(domainOf('https://www.example.com/'), 'example.com');
  assert.equal(domainOf('http://192.168.1.1/'), '192.168.1.1');
  assert.equal(looseKey('http://www.a.com/x/'), looseKey('https://a.com/x?utm_source=z#top'));
  assert.notEqual(looseKey('https://a.com/#/one'), looseKey('https://a.com/#/two'));
  assert.notEqual(looseKey('https://a.com/?id=1'), looseKey('https://a.com/?id=2'));
  assert.equal(stripTracking('https://a.com/?q=a%20b&utm_medium=x'), 'https://a.com/?q=a%20b');
  assert.equal(cleanInput('example.com/a'), 'https://example.com/a');
  assert.equal(cleanInput('localhost:8080'), 'https://localhost:8080/');
  assert.equal(cleanInput('two words'), null);
});

test('sorting: natural, Cyrillic, folders first, slots, groups', () => {
  const t = tree(['b10', 'b2', ['Z'], 'a', 'Яна', 'Борис', ['A']]);
  const sorted = edit(t, (d) => sortFolder(d, '1', { by: 'name', folders: 'first' }));
  assert.deepEqual(shape(sorted)[0], ['1', ['A'], ['Z'], 'a', 'b2', 'b10', 'Борис', 'Яна']);
  const kept = edit(t, (d) => sortFolder(d, '1', { by: 'name', folders: 'keep' }));
  assert.deepEqual(shape(kept)[0].slice(1, 3), [['Z'], ['A']]);
  const slots = edit(tree(['d', 'x', 'a']), (d) => sortSelection(d, '1', ['d', 'a'], {}));
  assert.deepEqual(shape(slots)[0], ['1', 'a', 'x', 'd']);
  let g = tree(['a', 'b', 'c']);
  g = edit(g, (d) => { d.patch('a', { url: 'https://x.s.com/1' }); d.patch('c', { url: 'https://s.com/2' }); groupByDomain(d, '1', 2); });
  assert.deepEqual(shape(g)[0], ['1', ['s.com', 'a', 'c'], 'b']);
});

test('duplicates follow the weights', () => {
  let t = tree(['a', ['F', 'b']]);
  t = edit(t, (d) => { d.patch('a', { url: 'http://s.com/', added: 5 }); d.patch('b', { url: 'https://www.s.com', added: 9 }); });
  const best = (options) => findDuplicates(t, options)[0].items[0].node.id;
  assert.equal(best({}), 'b');
  assert.equal(best({ weights: { ...defaultWeights(), depth: -5, https: 0, age: 0 } }), 'a');
  assert.equal(best({ folderWeights: { F: -5 } }), 'a');
  assert.equal(findDuplicates(t, { match: 'exact' }).length, 0);
});

test('tidy finders', () => {
  const t = tree([['E', ['E2']], ['F', 'a', ['E3']]]);
  assert.deepEqual(emptyFolders(t).map((n) => n.id).sort(), ['E', 'E3']);
  const s = edit(t, (d) => d.patch('E', { title: 'f' }));
  assert.equal(sameNameFolders(s).length, 1);
});

test('diff and adopt', () => {
  const t = tree(['a', 'b', ['F', 'c']]);
  const w = edit(t, (d) => { d.move(['b'], '1', 0); d.patch('c', { title: 'C' }); d.remove(['a']); d.insert('F', 0, { title: 'n', url: 'https://n.com/' }); });
  const c = diff(t, w);
  assert.deepEqual([c.added.length, c.removed.length, c.edited.length, c.moved.length, c.reordered.length], [1, 1, 1, 0, 0]);
  const back = adopt(t, w);
  assert.deepEqual(shape(back), shape(t));
  assert.equal(back.b.id, 'b');
  assert.ok(!back.a, 'a deleted favorite comes back under a new id');
});

test('apply: create, move, swap nesting, edit, delete', async () => {
  const t = tree(['a', 'b', 'c', ['F', 'd', ['G', 'e']]], ['o']);
  const w = edit(t, (d) => {
    d.move(['G'], '1', 0);
    d.move(['F'], 'G', 0);
    d.move(['a'], '2');
    d.remove(['b']);
    d.patch('c', { title: 'C!', url: 'https://new.com/' });
    const f = d.insert('1', 1, { title: 'New' });
    d.insert(f, 0, { title: 'n', url: 'https://n.com/' });
    d.move(['o'], f, 0);
  });
  const r = await apply(t, w);
  assert.deepEqual(r.report.errors, []);
  assert.deepEqual(shape(r.nodes), shape(w));
});

test('apply: moving one item in a long folder is one move', async () => {
  const t = tree(Array.from({ length: 50 }, (_, i) => `x${i}`));
  const r = await apply(t, edit(t, (d) => d.move(['x0'], '1')));
  assert.equal(r.report.moved, 1);
});

test('apply: newer changes in Edge survive', async () => {
  const t = tree(['a', 'b', 'c', ['F', 'd'], ['K', 'k1', 'k2']]);
  const live = structuredClone(edit(t, (d) => {
    d.patch('a', { title: 'renamed in Edge' });
    d.patch('F', { children: ['d', 'fresh'] });
    d.nodes.fresh = { id: 'fresh', parent: 'F', title: 'fresh', url: 'https://fresh.com/' };
    d.move(['k2'], 'K', 0);
    d.move(['c'], 'K');
  }));
  const w = edit(t, (d) => { d.remove(['F', 'a']); d.move(['b'], '1', 0); });
  const r = await apply(t, w, live);
  assert.deepEqual(r.report.errors, []);
  assert.deepEqual(shape(r.nodes)[0].flat(9).sort(), ['1', 'F', 'K', 'b', 'c', 'fresh', 'k1', 'k2', 'renamed in Edge'].sort());
  assert.deepEqual(shape(r.nodes, 'K'), ['k2', 'k1', 'c']);
  assert.equal(r.plan.notes.length, 2);
});

test('apply: opposite folder moves do not lose anything', async () => {
  const t = tree([['F', 'a'], ['G', 'b']]);
  const r = await apply(t, edit(t, (d) => d.move(['G'], 'F')), structuredClone(edit(t, (d) => d.move(['F'], 'G'))));
  assert.deepEqual(r.report.errors, []);
  assert.deepEqual(shape(r.nodes), [['1', ['F', 'a', ['G', 'b']]], ['2']]);
});

test('apply: an interrupted run does not create things twice', async () => {
  const t = tree(['a', 'b']);
  const w = edit(t, (d) => { const f = d.insert('1', 0, { title: 'New' }); d.insert(f, 0, { title: 'n', url: 'https://n.com/' }); d.move(['a'], f); });
  const api = fakeApi(t);
  let left = 2;
  const stop = { ...api, create: (x) => { if (!left--) throw new Error('stop'); return api.create(x); }, move: async () => { throw new Error('stop'); } };
  await execute(buildTarget(t, w, t), t, stop);
  const r = await apply(t, w, structuredClone(api.nodes));
  assert.deepEqual(shape(r.nodes), shape(w));
  assert.equal(r.report.created, 0);
});

test('apply: wrong profile is refused, errors stay pending', async () => {
  const t = tree(Array.from({ length: 60 }, (_, i) => `x${i}`));
  assert.match(mismatch(t, tree([])), /not in this Edge profile/);
  assert.equal(mismatch(t, t), null);
  const w = edit(t, (d) => d.insert('1', 0, { title: 'n', url: 'https://n.com/' }));
  const plan = buildTarget(t, w, t);
  const report = await execute(plan, t, { ...fakeApi(t), create: async () => { throw new Error('no'); } });
  assert.equal(report.errors.length, 1);
  assert.deepEqual(shape(targetAsWork(plan.target, report.ids, t)), shape(w));
});

test('apply: random edits on both sides never lose a favorite', async () => {
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  const base = tree([['A', 'a1', 'a2', ['B', 'b1', 'b2', ['C', 'c1']]], 'r1', 'r2', ['D', 'd1', 'd2']], ['o1', ['E', 'e1']]);
  const mess = (d, removed) => {
    for (let i = 0; i < 5; i++) {
      const all = [...walk(d.nodes)].filter((n) => n.parent !== '0');
      const dirs = [...walk(d.nodes)].filter((n) => n.children);
      const n = all[rnd(all.length)];
      const f = dirs[rnd(dirs.length)].id;
      const what = rnd(4);
      if (what < 2) d.move([n.id], f, rnd(d.nodes[f].children.length + 1));
      else if (what === 2) d.insert(f, 0, { title: `new${rnd(1e6)}`, url: 'https://n.com/' });
      else { for (const x of [n, ...walk(d.nodes, n.id)]) removed.add(x.id); d.remove([n.id]); }
    }
  };
  for (let round = 0; round < 3000; round++) {
    const removed = new Set();
    const work = edit(base, (d) => mess(d, removed));
    const live = round % 3 ? structuredClone(edit(base, (d) => mess(d, removed))) : base;
    const r = await apply(base, work, live);
    assert.deepEqual(r.report.errors, [], `round ${round}`);
    if (live === base) assert.deepEqual(shape(r.nodes), shape(work), `round ${round}`);
    const titles = new Set([...walk(r.nodes)].map((n) => n.title));
    for (const n of [...walk(work), ...walk(live)]) if (!removed.has(n.id)) assert.ok(titles.has(n.title), `round ${round}: lost ${n.title}`);
  }
});

const bytes = (text) => new TextEncoder().encode(text);
const SAMPLE = [
  { title: 'Bar & <b>"x"', role: 'toolbar', added: 1500000000000, used: 0, children: [
    { title: 'Пример', url: 'https://example.com/?a=1&b=2', added: 1500000000000, used: 1600000000000, tags: ['one', 'two'], note: 'A "note" & more', keyword: 'ex' },
    { title: 'Empty', added: 0, used: 0, children: [] },
  ] },
  { title: '=SUM(1)', url: 'https://s.com/(x)', added: 0, used: 0 },
];

test('formats: HTML and own JSON keep everything', () => {
  for (const format of ['html', 'json']) {
    const r = readBookmarks(bytes(FORMATS[format].write(SAMPLE)));
    assert.equal(r.format, format);
    assert.deepEqual(r.items, SAMPLE);
  }
});

test('formats: Firefox keeps folders, tags and keywords', () => {
  const r = readBookmarks(bytes(FORMATS.firefox.write(SAMPLE)));
  assert.equal(r.format, 'firefox');
  const bar = r.items.find((i) => i.role === 'toolbar');
  assert.deepEqual([bar.children[0].title, bar.children[0].tags, bar.children[0].keyword, bar.children[1].title], ['Пример', ['one', 'two'], 'ex', 'Empty']);
  assert.equal(r.items.find((i) => i.role === 'menu').children[0].url, 'https://s.com/(x)');
  // A second round trip changes nothing.
  assert.equal(countItems(readBookmarks(bytes(FORMATS.firefox.write(r.items))).items), 2);
});

test('formats: compressed Firefox backup', () => {
  const json = '{"type":"text/x-moz-place-container","children":[{"type":"text/x-moz-place","title":"abcabcabcabc","uri":"https://a.com/"},{"type":"text/x-moz-place-separator"}]}';
  const at = json.indexOf('abcabc') + 3;
  const ext = (n) => { const out = []; let left = n - 15; while (left >= 255) { out.push(255); left -= 255; } return [...out, left]; };
  const tail = bytes(json.slice(at + 9));
  const block = [0xf0 | 5, ...ext(at), ...bytes(json.slice(0, at)), 3, 0, 0xf0, ...ext(tail.length), ...tail];
  const size = new Uint8Array(new Uint32Array([json.length]).buffer);
  const r = readBookmarks(new Uint8Array([...bytes('mozLz40\0'), ...size, ...block]));
  assert.deepEqual([r.format, r.items[0].title, r.lost], ['firefox-lz4', 'abcabcabcabc', 1]);
  assert.throws(() => readBookmarks(new Uint8Array([...bytes('mozLz40\0'), ...size, 0x10, 65, 9, 0])), /damaged/);
});

test('formats: CSV, Markdown, browser file, loose HTML', () => {
  const csv = readBookmarks(bytes(FORMATS.csv.write([{ title: 'A/B', children: SAMPLE }])));
  assert.equal(csv.items[0].title, 'A/B');
  assert.deepEqual([csv.items[0].children[0].children[0].note, csv.items[0].children[1].title], ['A "note" & more', '=SUM(1)']);
  assert.match(FORMATS.csv.write(SAMPLE), /"'=SUM/);
  assert.deepEqual(readBookmarks(bytes('url;title\nhttps://a.com/;"x;y"')).items[0].title, 'x;y');
  const md = readBookmarks(bytes(FORMATS.markdown.write(SAMPLE)));
  assert.deepEqual(md.items.map((i) => i.url), ['https://example.com/?a=1&b=2', 'https://s.com/(x)']);
  const chromium = readBookmarks(bytes(JSON.stringify({ roots: { bookmark_bar: { type: 'folder', name: 'Bar', children: [{ type: 'url', name: 'x', url: 'https://x.com/', date_added: '13219951427918487' }] }, other: { type: 'folder', name: 'Other', children: [] } } })));
  assert.deepEqual([chromium.items.length, chromium.items[0].role, new Date(chromium.items[0].children[0].added).getFullYear()], [1, 'toolbar', 2019]);
  const loose = readBookmarks(bytes('<DL><DT><H3>F</H3><DL><DT><A HREF="https://a.com">a</A><HR></DL><DT><A HREF="https://b.com">b</A><DT><A HREF="bad">c</A></DL>'));
  assert.deepEqual([loose.items.map((i) => i.title), loose.items[0].children.length, loose.lost], [['F', 'b'], 1, 1]);
  assert.throws(() => readBookmarks(bytes('{"x":1}')), /does not contain/);
});

test('an opened file round-trips through the working copy', () => {
  const nodes = fromItems(SAMPLE, 'My file');
  assert.deepEqual(toItems(nodes)[0].children, SAMPLE);
});

test('apply refuses a working copy from another collection', () => {
  const t = tree(['a']);
  assert.throws(() => buildTarget(t, fromItems(SAMPLE, 'x'), t), /another collection/);
});

test('bins find their folder again after an id change, a rename or an undo', () => {
  const start = tree([['F', 'a'], ['G', ['H', 'b']]]);
  const saved = [{ id: 'H', path: '' }, null, { id: 'gone', path: 'Old' }];
  let r = resolveBins(start, saved);
  assert.equal(r.changed, true);
  assert.deepEqual(r.bins.slice(0, 2), [{ id: 'H', path: '1\nG\nH' }, null]);
  assert.equal(r.bins[2].missing, true);

  // Applied to the browser: same folder, new id.
  const applied = edit(start, (d) => { const id = d.insert('G', 0, { title: 'H' }); d.move(d.nodes.H.children, id); d.remove(['H']); });
  r = resolveBins(applied, r.bins);
  assert.notEqual(r.bins[0].id, 'H');
  assert.equal(applied[r.bins[0].id].title, 'H');

  const renamed = edit(applied, (d) => d.patch(r.bins[0].id, { title: 'Hats' }));
  const after = resolveBins(renamed, r.bins);
  assert.deepEqual(after.bins[0], { id: r.bins[0].id, path: '1\nG\nHats' });

  const deleted = edit(renamed, (d) => d.remove([r.bins[0].id]));
  const lost = resolveBins(deleted, after.bins);
  assert.equal(lost.bins[0].missing, true);
  assert.equal(lost.changed, false);
  assert.deepEqual(resolveBins(renamed, lost.bins).bins[0], after.bins[0]); // Undo brings it back
  assert.equal(resolveBins(start, [{ id: '0', path: '' }]).bins[0].missing, true); // never the invisible root
});
