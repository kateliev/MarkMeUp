// Second pane tools: folder tree, duplicates, tidy up, link check, changes.
import { store, prefs, api } from './store.js';
import { h, icon, iconButton, button, siteIcon, segmented, count, nameOf, confirm, pickFolder, snackbar } from './ui.js';
import * as actions from './actions.js';
import { canDrop, dragOver, dropInto, markDrop } from './browser.js';
import { pathOf, pathText, walk, countLinks, diff } from '../core/model.js';
import { MATCH, RULES, defaultWeights, findDuplicates, sameNameFolders, emptyFolders } from '../core/dupes.js';
import { domainOf, hostOf, isWeb, stripTracking, siteOf } from '../core/urls.js';

const entry = (app, node, sub, ...extra) => h('div', { class: 'entry' }, siteIcon(node),
  h('button', { type: 'button', class: 'entry-text', title: 'Show in the left pane', onclick: () => app.reveal(node.id) },
    h('span', { class: 'md-title-small md-truncate' }, nameOf(node)),
    h('span', { class: 'md-body-small md-muted md-truncate', title: sub }, sub)), ...extra);

/** Draws long lists in steps. */
function paged(items, draw, size = 50) {
  const box = h('div', {});
  let shown = 0;
  const more = () => {
    box.querySelector('.more')?.remove();
    box.append(...items.slice(shown, shown += size).map(draw));
    if (shown < items.length) box.append(button(`Show more (${(items.length - shown).toLocaleString('en')} left)`, more, 'tonal', { class: 'md-button md-button--tonal more' }));
  };
  more();
  return box;
}

// ---------- folder tree ----------
const openFolders = new Set(prefs.get('tree', ['1']));

export function treeView(app) {
  const { nodes } = store;
  const current = app.left.folder;
  for (const n of pathOf(nodes, nodes[current].parent)) openFolders.add(n.id);
  const branch = (id) => {
    const n = nodes[id];
    const dirs = n.children.filter((c) => nodes[c].children);
    const isOpen = openFolders.has(id);
    return h('li', {},
      h('div', {
        class: `tree-row${id === current ? ' is-current' : ''}`,
        ondragover: (e) => { if (canDrop(e)) { dragOver(e); markDrop(e.currentTarget, 'into'); } },
        ondragleave: (e) => { if (!e.currentTarget.contains(e.relatedTarget)) markDrop(null); },
        ondrop: (e) => dropInto(e, id),
      },
      iconButton('chevron', `Subfolders of ${nameOf(n)}`, () => {
        if (!openFolders.delete(id)) openFolders.add(id);
        prefs.set('tree', [...openFolders]);
        app.refresh();
      }, { class: `md-icon-button tree-toggle${dirs.length ? '' : ' is-leaf'}`, 'aria-expanded': String(isOpen), title: null }),
      h('button', { type: 'button', class: 'tree-name', 'aria-current': id === current ? 'true' : null, onclick: () => app.openLeft(id) },
        icon('folder'), h('span', { class: 'md-truncate' }, nameOf(n)), h('span', { class: 'tree-count' }, countLinks(nodes, id)))),
      isOpen && dirs.length > 0 && h('ul', {}, dirs.map(branch)));
  };
  return h('nav', { class: 'tree', 'aria-label': 'All folders' }, h('ul', {}, nodes['0'].children.map(branch)));
}

// ---------- duplicates ----------
const dupes = {
  match: prefs.get('match', 'loose'),
  weights: { ...defaultWeights(), ...prefs.get('weights', {}) },
  folders: prefs.get('folderWeights', {}),
  ignored: new Set(prefs.get('ignored', [])),
  scope: 'all',
  choice: new Map(), // group key -> { keep: Set, title, url }, only when the user overrides the score
};
const saveWeights = () => { prefs.set('weights', dupes.weights); prefs.set('folderWeights', dupes.folders); };

/** Applies one merge to a draft. Returns how many copies were removed. */
function mergeGroup(draft, group) {
  const choice = dupes.choice.get(group.key) || {};
  const keep = choice.keep || new Set([group.items[0].node.id]);
  const change = { ...(choice.title !== undefined && { title: choice.title }), ...(choice.url && { url: choice.url }) };
  for (const id of keep) if (Object.keys(change).length) draft.patch(id, change);
  return draft.remove(group.items.map((i) => i.node.id).filter((id) => !keep.has(id)));
}

function dupeCard(app, group, redraw) {
  const choice = dupes.choice.get(group.key) || {};
  const keep = choice.keep || new Set([group.items[0].node.id]);
  const set = (change) => { dupes.choice.set(group.key, { ...choice, keep, ...change }); redraw(); };
  const options = (label, prop) => {
    const values = [...new Set(group.items.map((i) => i.node[prop]))].filter(Boolean);
    return values.length > 1 && h('label', { class: 'md-field' }, label, h('select', { class: 'md-input', onchange: (e) => set({ [prop]: e.target.value || undefined }) },
      h('option', { value: '' }, 'From the copy you keep'), values.map((v) => h('option', { value: v, selected: v === choice[prop] }, v))));
  };
  return h('section', { class: 'md-card stack' },
    h('div', {}, group.items.map(({ node, score }) => {
      const row = entry(app, node, `${pathText(store.nodes, node.parent)}  ·  ${node.url}`, h('span', { class: 'score', title: 'Score from your weights' }, score.toFixed(1)));
      row.classList.toggle('is-dropped', !keep.has(node.id));
      row.prepend(h('input', { type: 'checkbox', checked: keep.has(node.id), 'aria-label': `Keep the copy in ${pathText(store.nodes, node.parent)}`, title: 'Keep this copy', onchange: (e) => {
        const next = new Set(keep);
        if (e.target.checked) next.add(node.id); else next.delete(node.id);
        if (!next.size) { e.target.checked = true; snackbar('Keep at least one copy.'); return; }
        set({ keep: next });
      } }));
      return row;
    })),
    options('Name after merging', 'title'),
    options('Address after merging', 'url'),
    h('div', { class: 'row' },
      button(`Keep ${keep.size}, delete ${group.items.length - keep.size}`, () => actions.act(`Merged ${nameOf(group.items[0].node)}`, (d) => { mergeGroup(d, group); }), 'tonal', { disabled: keep.size === group.items.length }),
      button('Not duplicates', () => { dupes.ignored.add(group.key); prefs.set('ignored', [...dupes.ignored]); redraw(); })));
}

const dupeResults = h('div', { class: 'stack' });
let dupeLimit = 25;

function drawDupes(app) {
  const redraw = () => drawDupes(app);
  const all = findDuplicates(store.nodes, { match: dupes.match, weights: dupes.weights, folderWeights: dupes.folders, scope: dupes.scope === 'all' ? '0' : app.left.folder });
  const groups = all.filter((g) => !dupes.ignored.has(g.key));
  // Forget overrides that mention copies which no longer exist.
  for (const g of groups) if ([...(dupes.choice.get(g.key)?.keep || [])].some((id) => !g.items.some((i) => i.node.id === id))) dupes.choice.delete(g.key);
  const extra = groups.reduce((sum, g) => sum + g.items.length - (dupes.choice.get(g.key)?.keep.size || 1), 0);
  dupeResults.replaceChildren(...[
    h('div', { class: 'row between' },
      h('p', { class: 'md-title-medium', role: 'status' }, groups.length ? `${count(groups.length, 'group')}, ${count(extra, 'extra copy', 'extra copies')}` : 'No duplicates here.'),
      h('div', { class: 'row' },
        all.length > groups.length && button(`Show ${all.length - groups.length} ignored`, () => { dupes.ignored.clear(); prefs.set('ignored', []); redraw(); }),
        extra > 0 && button('Merge all', async () => {
          if (!await confirm(`Merge ${count(groups.length, 'group')}?`, `This keeps the ticked copy in every group and deletes ${count(extra, 'other copy', 'other copies')}, including groups not shown yet. You can undo it.`, 'Merge all')) return;
          actions.act(`Merged ${count(groups.length, 'group')}`, (d) => { for (const g of groups) mergeGroup(d, g); });
        }, 'filled'))),
    ...groups.slice(0, dupeLimit).map((g) => dupeCard(app, g, redraw)),
    groups.length > dupeLimit && button(`Show more (${groups.length - dupeLimit} left)`, () => { dupeLimit += 25; redraw(); }, 'tonal'),
  ].filter(Boolean));
}

export function dupesView(app) {
  const redraw = () => drawDupes(app);
  const slider = (label, value, save) => {
    const out = h('output', {}, value);
    return [h('input', { type: 'range', class: 'md-slider', min: -5, max: 5, step: 1, value, 'aria-label': label,
      oninput: (e) => { out.textContent = e.target.value; },
      onchange: (e) => { save(Number(e.target.value)); saveWeights(); dupes.choice.clear(); redraw(); } }), out];
  };
  const ruleRow = (r) => {
    const [range, out] = slider(`${r.low} to ${r.high}`, dupes.weights[r.id], (v) => { dupes.weights[r.id] = v; });
    return h('div', { class: 'weight' }, h('span', {}, r.low), range, h('span', {}, r.high), out);
  };
  const folderRow = (id) => {
    const [range, out] = slider(`Weight of ${nameOf(store.nodes[id])}`, dupes.folders[id], (v) => { dupes.folders[id] = v; });
    return h('div', { class: 'folder-weight' }, h('span', { class: 'md-truncate', title: pathText(store.nodes, id) }, pathText(store.nodes, id)), range, out,
      iconButton('close', 'Remove this folder', () => { delete dupes.folders[id]; saveWeights(); app.refresh(); }));
  };
  redraw();
  return h('div', { class: 'tool' },
    h('div', { class: 'row' },
      segmented('How to compare', Object.fromEntries(Object.entries(MATCH).map(([k, m]) => [k, m.label])), dupes.match, (v) => { dupes.match = v; prefs.set('match', v); app.refresh(); }),
      segmented('Where to look', { all: 'Everywhere', here: 'Left folder' }, dupes.scope, (v) => { dupes.scope = v; redraw(); })),
    h('p', { class: 'md-body-small md-muted' }, `${MATCH[dupes.match].hint}.`),
    h('details', { class: 'md-card', open: prefs.get('weightsOpen', true), ontoggle: (e) => prefs.set('weightsOpen', e.target.open) },
      h('summary', {}, 'Which copy to keep'),
      h('div', { class: 'stack' },
        h('div', {}, RULES.map(ruleRow)),
        Object.keys(dupes.folders).filter((id) => store.nodes[id]).map(folderRow),
        h('div', { class: 'row' },
          button('Prefer or avoid a folder…', async () => {
            const id = await pickFolder('Weigh copies in this folder');
            if (id) { dupes.folders[id] ??= 5; saveWeights(); app.refresh(); }
          }, 'outlined'),
          button('Reset', () => { dupes.weights = defaultWeights(); dupes.folders = {}; dupes.choice.clear(); saveWeights(); app.refresh(); })))),
    dupeResults);
}

// ---------- tidy up ----------
export function tidyView(app) {
  const { nodes } = store;
  const all = [...walk(nodes)];
  const links = all.filter((n) => n.url);
  const empty = emptyFolders(nodes);
  const twins = sameNameFolders(nodes);
  const tracked = links.filter((n) => stripTracking(n.url) !== n.url);
  const unnamed = links.filter((n) => !n.title.trim());
  const domains = new Map();
  for (const n of links) domains.set(domainOf(n.url), (domains.get(domainOf(n.url)) || 0) + 1);

  const card = (title, text, list, action, run, draw) => h('section', { class: 'md-card stack' },
    h('div', { class: 'row between nowrap' }, h('div', { class: 'grow' }, h('h2', { class: 'md-title-medium' }, `${title}: ${list.length}`), h('p', { class: 'md-muted' }, text)),
      list.length > 0 && button(action, run, 'tonal')),
    list.length > 0 && h('details', {}, h('summary', {}, 'Review'), paged(list, draw)));

  return h('div', { class: 'tool' },
    card('Empty folders', 'Folders with no bookmark anywhere inside.', empty, 'Delete all',
      () => actions.act(`Deleted ${count(empty.length, 'empty folder')}`, (d) => d.remove(empty.map((n) => n.id))),
      (n) => entry(app, n, pathText(nodes, n.parent), button('Delete', () => actions.remove([n.id])))),
    card('Folders to join', 'Folders with the same name in the same place.', twins, 'Join all',
      () => actions.act(`Joined ${count(twins.length, 'folder group')}`, (d) => { for (const g of twins) joinFolders(d, g); }),
      (g) => entry(app, g[0], `${g.length} folders in ${pathText(nodes, g[0].parent)}`, button('Join', () => actions.act(`Joined ${nameOf(g[0])}`, (d) => joinFolders(d, g))))),
    card('Tracking codes', 'Addresses that carry utm_, fbclid and similar codes.', tracked, 'Clean all',
      () => actions.act(`Cleaned ${count(tracked.length, 'address', 'addresses')}`, (d) => { for (const n of tracked) d.patch(n.id, { url: stripTracking(n.url) }); }),
      (n) => entry(app, n, n.url)),
    card('Bookmarks without a name', 'They show only as an icon in the browser. Often that is on purpose.', unnamed, 'Name after site',
      () => actions.act(`Named ${count(unnamed.length, 'bookmark')}`, (d) => { for (const n of unnamed) d.patch(n.id, { title: siteOf(n.url) }); }),
      (n) => entry(app, n, pathText(nodes, n.parent))),
    h('section', { class: 'md-card stack' }, h('h2', { class: 'md-title-medium' }, 'Most saved sites'),
      h('div', { class: 'row' }, [...domains].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([name, n]) => h('button', { type: 'button', class: 'md-chip', onclick: () => app.search(name) }, name, h('span', { class: 'md-badge' }, n))))));
}
function joinFolders(draft, [first, ...rest]) {
  for (const f of rest) {
    if (!draft.nodes[f.id] || !draft.nodes[first.id]) continue;
    draft.move(draft.nodes[f.id].children, first.id);
    draft.remove([f.id]);
  }
}

// ---------- link check ----------
const links = { scope: 'here', results: new Map(Object.entries(prefs.get('links', {}))), running: false, done: 0, total: 0 };
const LINK_GROUPS = {
  dead: 'Gone',
  moved: 'Moved to a new address',
  unsure: 'Could not confirm. Open these yourself before you delete them',
};

async function runCheck(app) {
  const scope = links.scope === 'all' ? '0' : app.left.folder;
  // Take turns between sites, so that no site gets a burst of requests.
  const bySite = new Map();
  for (const url of new Set([...walk(store.nodes, scope)].map((n) => n.url).filter(isWeb))) bySite.set(hostOf(url), [...(bySite.get(hostOf(url)) || []), url]);
  const lanes = [...bySite.values()];
  Object.assign(links, { running: true, done: 0, total: lanes.reduce((sum, l) => sum + l.length, 0) });
  app.refresh();
  const worker = async () => {
    while (links.running && lanes.length) {
      const lane = lanes.shift(); // one worker at a time per site
      const url = lane.pop();
      try {
        links.results.set(url, await api('POST', 'check', { url }));
      } catch (e) {
        if (links.running) snackbar(e.message);
        links.running = false;
        return;
      }
      links.done++;
      if (lane.length) lanes.push(lane);
      const bar = document.getElementById('link-progress');
      if (bar) { bar.value = links.done; bar.nextSibling.textContent = `${links.done} of ${links.total} checked`; }
    }
  };
  await Promise.all(Array.from({ length: 12 }, worker));
  links.running = false;
  prefs.set('links', Object.fromEntries([...links.results].filter(([, r]) => r.state in LINK_GROUPS)));
  app.refresh();
}

export function linksView(app) {
  const scope = links.scope === 'all' ? '0' : app.left.folder;
  const groups = { dead: [], moved: [], unsure: [] };
  for (const n of walk(store.nodes, scope)) groups[links.results.get(n.url)?.state]?.push(n);
  const result = (n) => links.results.get(n.url);
  const fix = (list) => actions.act(`Updated ${count(list.length, 'address', 'addresses')}`, (d) => { for (const n of list) d.patch(n.id, { url: result(n).target }); });
  const sort = async (list) => { const id = await pickFolder(`Move ${count(list.length, 'bookmark')} to`); if (id) actions.move(list.map((n) => n.id), id); };
  return h('div', { class: 'tool' },
    h('div', { class: 'row between' },
      segmented('Which links', { here: 'Left folder', all: 'Everything' }, links.scope, (v) => { links.scope = v; app.refresh(); }),
      links.running ? button('Stop', () => { links.running = false; }, 'outlined') : button(`Check ${count(new Set([...walk(store.nodes, scope)].map((n) => n.url).filter(isWeb)).size, 'link')}`, () => runCheck(app), 'filled')),
    h('p', { class: 'md-body-small md-muted' }, 'Checking visits every site from this computer. Addresses on your own network are skipped.'),
    links.running && h('div', { class: 'stack tight' }, h('progress', { class: 'md-progress', id: 'link-progress', max: links.total, value: links.done }), h('span', { class: 'md-body-small md-muted' }, `${links.done} of ${links.total} checked`)),
    Object.entries(LINK_GROUPS).map(([state, title]) => groups[state].length > 0 && h('section', { class: 'md-card stack' },
      h('div', { class: 'row between' }, h('h2', { class: 'md-title-medium' }, `${title}: ${groups[state].length}`),
        h('div', { class: 'row' },
          state === 'moved' && button('Update all', () => fix(groups.moved), 'tonal'),
          state !== 'moved' && button('Move all to…', () => sort(groups[state])),
          state === 'dead' && button('Delete all', () => actions.remove(groups.dead.map((n) => n.id)), 'text md-button--danger'))),
      paged(groups[state], (n) => entry(app, n, state === 'moved' ? `${n.url} → ${result(n).target}` : `${result(n).note}  ·  ${n.url}`,
        state === 'moved' ? button('Update', () => fix([n])) : button('Delete', () => actions.remove([n.id])))))),
    !links.running && !Object.values(groups).some((g) => g.length) && h('p', { class: 'empty' }, 'No link problems on record for this selection.'));
}

// ---------- changes ----------
export const hasBridge = () => !!document.documentElement.dataset.bridge;

export function changesView(app) {
  const { nodes, baseline } = store;
  const c = diff(baseline, nodes);
  const section = (title, list, draw) => list.length > 0 && h('details', { class: 'md-card', open: list.length < 30 }, h('summary', {}, `${title}: ${list.length}`), paged(list, draw));
  const gone = (n) => h('div', { class: 'entry' }, siteIcon(n), h('div', { class: 'grow stack tight' }, h('span', { class: 'md-title-small md-truncate' }, nameOf(n)), h('span', { class: 'md-body-small md-muted md-truncate' }, pathText(baseline, n.parent))));
  return h('div', { class: 'tool' },
    !store.isFile && !hasBridge() && h('section', { class: 'md-card stack' },
      h('h2', { class: 'md-title-medium' }, `Connect to ${store.docName}, once`),
      h('p', {}, 'A small extension applies your changes through the browser itself, so sync keeps working and the browser can stay open.'),
      h('ol', {}, h('li', {}, `Open ${store.docName === 'Edge' ? 'edge' : 'chrome'}://extensions in ${store.docName} and turn on Developer mode.`), h('li', {}, 'Choose Load unpacked and select this folder:')),
      h('div', { class: 'row nowrap' }, h('input', { class: 'md-input', readonly: true, value: store.info.extensionDir, 'aria-label': 'Extension folder' }),
        button('Copy', () => navigator.clipboard.writeText(store.info.extensionDir).then(() => snackbar('Folder path copied')), 'tonal')),
      h('p', {}, `Then reload this page in ${store.docName}.`)),
    h('div', { class: 'row between' },
      h('p', { class: 'md-title-medium' }, c.total ? `${count(c.total, 'change')} not ${store.isFile ? 'saved' : `in ${store.docName}`} yet` : 'No changes yet.'),
      c.total > 0 && h('div', { class: 'row' },
        button('Discard all', () => actions.act('Discarded all changes', (d) => { d.nodes = { ...baseline }; }), 'text md-button--danger'),
        button(store.isFile ? 'Save' : `Apply to ${store.docName}`, app.commit, 'filled'))),
    section('New', c.added, (n) => entry(app, n, pathText(nodes, n.parent))),
    section('Deleted', c.removed, gone),
    section('Edited', c.edited, ({ node, was }) => entry(app, node, node.title !== was.title ? `Was “${was.title}”` : node.url !== was.url ? `Was ${was.url}` : 'Tags or note')),
    section('Moved', c.moved, ({ node, was }) => entry(app, node, `${pathText(baseline, was.parent)} → ${pathText(nodes, node.parent)}`)),
    section('New order inside', c.reordered, (n) => h('div', { class: 'entry' }, siteIcon(n), h('button', { type: 'button', class: 'entry-text', onclick: () => app.openLeft(n.id) }, h('span', { class: 'md-title-small md-truncate' }, nameOf(n)), h('span', { class: 'md-body-small md-muted md-truncate' }, pathText(nodes, n.id))))));
}
