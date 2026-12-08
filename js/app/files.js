// Open, save, import, export and backups.
import { store, api } from './store.js';
import { h, button, dialog, confirm, download, snackbar, segmented, count, nameOf } from './ui.js';
import * as actions from './actions.js';
import { adopt, diff, fromItems, walk } from '../core/model.js';
import { FORMATS, ACCEPT, readBookmarks, toItems, countItems } from '../core/formats.js';
import { looseKey } from '../core/urls.js';

const today = () => new Date().toISOString().slice(0, 10);
const baseName = (name) => name.replace(/\.(html?|jsonlz4|json|csv|txt|md|bak)$/i, '');
let handle = null; // the open file, where the browser lets us write to it directly

// ---------- picking files ----------
/** Returns { file, handle } or null. */
function pickFile() {
  if (window.showOpenFilePicker) {
    return window.showOpenFilePicker().then(async ([picked]) => ({ file: await picked.getFile(), handle: picked }), (e) => {
      if (e.name === 'AbortError') return null;
      throw e;
    });
  }
  return new Promise((resolve) => {
    h('input', { type: 'file', accept: ACCEPT, onchange: (e) => resolve({ file: e.target.files[0], handle: null }), oncancel: () => resolve(null) }).click();
  });
}
async function readFile(file) {
  const result = readBookmarks(new Uint8Array(await file.arrayBuffer()));
  if (!result.items.length) throw new Error(`No bookmarks found in ${file.name}.`);
  return result;
}

// ---------- open ----------
/** Asks before the working copy is replaced. Its content always goes to Backups. */
async function mayReplace() {
  const { total } = diff(store.baseline, store.nodes);
  if (total && !await confirm('Leave these changes?', `${count(total, 'change')} in ${store.docName} ${total === 1 ? 'is' : 'are'} not ${store.isFile ? 'saved' : `in ${store.docName} yet`}. They stay in Backups.`, 'Leave')) return false;
  await store.save();
  if (store.saveError) throw store.saveError;
  return true;
}
async function openItems(items, doc) {
  await api('POST', 'open', { doc: { kind: 'file', ...doc }, nodes: fromItems(items, doc.name) });
  handle = null;
  await store.load();
}

export async function openFile() {
  const picked = await pickFile();
  if (!picked) return;
  const { format, items, lost } = await readFile(picked.file);
  if (!await mayReplace()) return;
  await openItems(items, { name: baseName(picked.file.name), format, lost });
  if (FORMATS[format]?.save) handle = picked.handle;
  snackbar(`Opened ${picked.file.name}${lost ? `. ${count(lost, 'separator line')} cannot be shown` : ''}`);
}
export async function newCollection() {
  if (await mayReplace()) await openItems([], { name: 'New collection', format: 'html' });
}
export async function openBrowser(app) {
  const { sources } = store.info;
  const choice = await dialog({
    title: 'Open from a browser',
    ok: null,
    build: (finish) => h('div', { class: 'stack' },
      h('div', { class: 'picker is-short' }, sources.map((s) => h('button', { type: 'button', onclick: () => finish(s) },
        h('span', { class: 'md-title-small' }, s.browserName), h('span', { class: 'md-body-small md-muted' }, `Profile: ${s.name}`))),
      !sources.length && h('p', { class: 'md-muted' }, 'No readable bookmarks file found on this computer.')),
      h('p', { class: 'md-muted' }, 'Browser not listed? If it is Chrome, Brave, Vivaldi or similar, install the extension there and use its Take a fresh copy button. For Firefox and Safari, export a file and open that.'),
      app.hasBridge() && button('Use the extension in this browser', () => finish('bridge'), 'outlined')),
  });
  if (!choice || !await mayReplace()) return;
  if (choice === 'bridge') { window.postMessage('bookmark-manager:open-apply', location.origin); return; }
  await api('POST', 'snapshot', { browser: choice.browser, profile: choice.profile });
  handle = null;
  await store.load();
  snackbar(`Fresh copy taken from ${choice.browserName}`);
}

// ---------- save and export ----------
/** For a file, the wrapper folder that shows its name is not part of the content. */
function contentItems() {
  const { nodes } = store;
  const roots = toItems(nodes);
  if (store.isFile) return [...roots[0].children, ...roots.slice(1)];
  const roles = ['toolbar', 'other', 'mobile'];
  return roots.map((r, i) => ({ ...r, role: roles[i] })).filter((r) => r.children.length);
}

async function writeTo(target, text) {
  const stream = await target.createWritable();
  await stream.write(text);
  await stream.close();
}
/** Returns the file handle, 'downloaded', or null when cancelled. */
async function writeAs(name, format, text) {
  const { ext, type, label } = FORMATS[format];
  if (!window.showSaveFilePicker) { download(`${name}.${ext}`, text, type); return 'downloaded'; }
  try {
    const target = await window.showSaveFilePicker({ suggestedName: `${name}.${ext}`, startIn: 'downloads', types: [{ description: label, accept: { [type]: [`.${ext}`] } }] });
    await writeTo(target, text);
    return target;
  } catch (e) {
    if (e.name === 'AbortError') return null;
    throw e;
  }
}
const formatPicker = (keys, value, onchange) => h('div', { class: 'stack' }, keys.map((key) => h('label', { class: 'md-check' },
  h('input', { type: 'radio', name: 'format', value: key, checked: key === value, onchange: () => onchange(key) }),
  h('span', { class: 'stack tight' }, h('span', { class: 'md-title-small' }, FORMATS[key].label), h('span', { class: 'md-body-small md-muted' }, FORMATS[key].hint)))));

export async function saveFile() {
  const { format, name, lost } = store.info.doc;
  if (!handle) { await saveFileAs(); return; }
  if (lost && !await confirm('Save over the original?', `${count(lost, 'separator line')} from the original file will be gone. Use Save as to keep the original.`, 'Save')) return;
  const written = store.nodes;
  await writeTo(handle, FORMATS[format].write(contentItems()));
  await store.markSaved({ kind: 'file', name, format, lost: 0 }, written);
  snackbar(`Saved ${handle.name}`);
}
export async function saveFileAs() {
  const keys = Object.keys(FORMATS).filter((k) => FORMATS[k].save);
  let format = keys.includes(store.info.doc.format) ? store.info.doc.format : 'html';
  if (!await dialog({ title: 'Save as', ok: 'Choose place', build: () => formatPicker(keys, format, (v) => { format = v; }) })) return;
  const written = store.nodes;
  const result = await writeAs(store.info.doc.name, format, FORMATS[format].write(contentItems()));
  if (!result) return;
  handle = result === 'downloaded' ? null : result;
  const name = handle ? baseName(handle.name) : store.info.doc.name;
  await store.markSaved({ kind: 'file', name, format, lost: 0 }, written);
  snackbar(`Saved ${handle?.name || `${name}.${FORMATS[format].ext} to Downloads`}`);
}

export async function exportDialog(app) {
  const keys = Object.keys(FORMATS).filter((k) => FORMATS[k].write);
  const picked = app.selection();
  const { folder } = app.left;
  let format = 'html';
  let scope = 'all';
  const ok = await dialog({
    title: 'Export',
    ok: 'Choose place',
    build: () => h('div', { class: 'stack' },
      segmented('What to export', { all: 'Everything', folder: 'Left folder', ...(picked.length && { picked: `Selected (${picked.length})` }) }, scope, (v) => { scope = v; }),
      formatPicker(keys, format, (v) => { format = v; })),
  });
  if (!ok) return;
  const items = scope === 'all' || (scope === 'folder' && folder === '0') ? contentItems()
    : scope === 'folder' ? toItems(store.nodes, folder) : toItems({ ...store.nodes, 0: { children: picked } });
  const name = scope === 'folder' && folder !== '0' ? nameOf(store.nodes[folder]).replace(/[\\/:*?"<>|]+/g, ' ').trim() : 'favorites';
  const result = await writeAs(`${name}-${today()}`, format, FORMATS[format].write(items));
  if (result) snackbar(`Exported ${count(countItems(items), 'bookmark')}`);
}

// ---------- import ----------
export async function importFile(app) {
  const picked = await pickFile();
  if (!picked) return;
  const { items } = await readFile(picked.file);
  const have = new Set([...walk(store.nodes)].filter((n) => n.url).map((n) => looseKey(n.url)));
  const without = (list) => list.map((n) => (n.children ? { ...n, children: without(n.children) } : n)).filter((n) => (n.children ? n.children.length : !have.has(looseKey(n.url))));
  const fresh = without(items);
  const total = countItems(items);
  const known = total - countItems(fresh);
  const parent = app.left.folder === '0' ? store.nodes['0'].children[0] : app.left.folder;
  let skip = known > 0;
  const ok = await dialog({
    title: `Import ${picked.file.name}`,
    ok: 'Import',
    build: () => h('div', { class: 'stack' },
      h('p', {}, `${count(total, 'bookmark')} found. They go into a new folder in ${nameOf(store.nodes[parent])}.`),
      known > 0 && h('label', { class: 'md-check' }, h('input', { type: 'checkbox', checked: true, onchange: (e) => { skip = e.target.checked; } }), `Skip ${known.toLocaleString('en')} that you already have`)),
  });
  if (!ok) return;
  const children = skip ? fresh : items;
  if (!children.length) { snackbar('You already have every bookmark in that file.'); return; }
  actions.act(`Imported ${count(countItems(children), 'bookmark')}`, (d) => { d.insert(parent, undefined, { title: `Imported ${baseName(picked.file.name)}`, children }); });
}

// ---------- backups ----------
const KINDS = {
  'edge-copy': 'Copy taken from Edge',
  'browser-copy': 'Copy taken from a browser',
  'opened-file': 'File, as it was opened',
  'before-apply': 'Browser, just before your changes were applied',
  'before-refresh': 'Working copy, before another collection replaced it',
  'edited-during-apply': 'Edits made while changes were being applied',
};
export async function backups() {
  const list = await api('GET', 'backups');
  const when = (b) => new Date(b.at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  const picked = await dialog({
    title: 'Backups',
    ok: null,
    cancel: 'Close',
    build: (finish) => h('div', { class: 'stack' },
      h('p', { class: 'md-muted' }, `To put back ${store.docName}, load a backup that came from it. Any other backup opens as its own collection. Browsers change only when you apply.`),
      h('div', { class: 'picker' }, list.map((b) => h('button', { type: 'button', onclick: () => finish(b) },
        h('span', { class: 'md-title-small' }, when(b)), h('span', { class: 'md-body-small md-muted' }, KINDS[b.kind] || b.kind))))),
  });
  if (!picked) return;
  const { nodes } = await api('POST', 'backups/read', { name: picked.name });
  // Same top folders means the same collection. Anything else must not replace a browser's tree.
  if (nodes['0'].children.join() === store.baseline['0'].children.join()) {
    if (await confirm('Load this backup?', 'It replaces the working copy. You can undo it.', 'Load')) actions.act('Loaded a backup', (d) => { d.nodes = adopt(nodes, store.baseline); });
  } else if (await mayReplace()) {
    const roots = toItems(nodes);
    await openItems(roots.length === 1 ? roots[0].children : roots, { name: `Backup ${when(picked)}`, format: 'json' });
    snackbar('Opened the backup as its own collection');
  }
}
