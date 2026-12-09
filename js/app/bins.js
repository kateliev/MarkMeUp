// The bottom bar: eight sorting bins, one for each key from F2 to F9.
// A bin is a shortcut to a folder. Drop bookmarks on it, or select them and press its key.
import { store, prefs } from './store.js';
import { h, menu, confirm, pickFolder, snackbar, nameOf } from './ui.js';
import * as actions from './actions.js';
import { canDrop, dragOver, markDrop, dropInto } from './browser.js';
import { resolveBins } from '../core/bins.js';
import { isFixed, pathText } from '../core/model.js';

export const KEYS = ['F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9'];
const COLORS = KEYS.map((_, i) => `--bin-${i + 1}`);

let bar = null;
let hooks = {};
let list = KEYS.map(() => null); // [{ id, path, missing? } or null]

/** Bins belong to one collection: a browser profile or a file. */
function storageKey() {
  const doc = store.info.doc || {};
  return `bins:${doc.kind === 'file' ? `file:${doc.name}` : `${doc.browser || doc.browserName}:${doc.profile || ''}`}`;
}
const save = () => prefs.set(storageKey(), list.map((b) => b && { id: b.id, path: b.path }));
function load() {
  const saved = prefs.get(storageKey(), []);
  const { bins, changed } = resolveBins(store.nodes, KEYS.map((_, i) => saved[i] || null));
  list = bins;
  if (changed) save();
}

const folderOf = (i) => (list[i] && !list[i].missing ? list[i].id : null);
const describe = (i) => ({ index: i, key: KEYS[i], color: COLORS[i], id: list[i].id, path: pathText(store.nodes, list[i].id) });

/** Bins that have a folder, for the color row of the context menu. */
export const ready = () => KEYS.map((_, i) => i).filter(folderOf).map(describe);
/** The bin that sends to this folder, if any. */
export function of(id) {
  const i = list.findIndex((b, n) => folderOf(n) === id);
  return i < 0 ? null : describe(i);
}

/** Step one for an empty bin: choose a folder, or make one. */
async function link(i) {
  const parent = hooks.here();
  const choice = await pickFolder(`Folder for bin ${KEYS[i]}`, '', { create: `in ${pathText(store.nodes, parent)}` });
  if (!choice) return;
  const id = choice.create ? actions.act(`Created the folder “${choice.create}”`, (d) => d.insert(parent, undefined, { title: choice.create })) : choice;
  list[i] = { id, path: '' };
  save();
  render();
  hooks.changed();
  snackbar(`${KEYS[i]} now sends to ${nameOf(store.nodes[id])}`);
}

async function clear(i) {
  const where = list[i].missing ? 'a folder that is gone' : `“${pathText(store.nodes, list[i].id)}”`;
  if (!await confirm(`Clear bin ${KEYS[i]}?`, `${KEYS[i]} will no longer send bookmarks to ${where}. The folder and its bookmarks stay where they are.`, 'Clear')) return;
  list[i] = null;
  save();
  render();
  hooks.changed();
}

/** Moves the selection into the bin's folder. */
export function send(i, ids) {
  const target = folderOf(i);
  const moving = ids.filter((id) => store.nodes[id] && !isFixed(store.nodes, id));
  if (!moving.length) { snackbar(ids.length ? 'The top folders cannot be moved.' : `Select bookmarks first, or drag them onto ${KEYS[i]}.`); return; }
  if (moving.every((id) => store.nodes[id].parent === target)) { snackbar(`Already in ${nameOf(store.nodes[target])}.`); return; }
  actions.move(moving, target);
}

/** The key or a click: an empty bin asks for its folder, a full one takes the selection, or opens its folder when nothing is selected. */
export async function press(i, ids) {
  if (!folderOf(i)) await link(i);
  else if (!ids.length) hooks.open(folderOf(i));
  else send(i, ids);
}

function binMenu(i, x, y) {
  const id = folderOf(i);
  menu(x, y, [
    id && { label: 'Open folder', run: () => hooks.open(id) },
    { label: list[i] ? 'Change folder…' : 'Choose folder…', key: KEYS[i], run: () => link(i) },
    list[i] && '-',
    list[i] && { label: 'Clear this bin…', run: () => clear(i) },
  ]);
}

function draw(i) {
  const id = folderOf(i);
  const missing = list[i]?.missing;
  const path = id && pathText(store.nodes, id);
  const title = id ? `${KEYS[i]}: ${path}\nDrop bookmarks here, or select them and press ${KEYS[i]}. Right-click for options.`
    : missing ? `${KEYS[i]}: the folder “${list[i].path.split('\n').pop()}” is gone. Click to choose another one.`
      : `${KEYS[i]}: empty bin. Click it or press ${KEYS[i]} to choose its folder.`;
  const el = h('button', {
    type: 'button',
    class: `key bin${id ? ' is-linked' : ''}${missing ? ' is-missing' : ''}`,
    style: id && { '--bin': `var(${COLORS[i]})` },
    title,
    'aria-label': title.split('\n')[0],
    onclick: () => press(i, hooks.selection()).catch((e) => snackbar(e.message)),
    oncontextmenu: (e) => {
      e.preventDefault();
      const box = el.getBoundingClientRect();
      binMenu(i, e.clientX || box.left, e.clientY || box.top);
    },
    ondragover: (e) => { if (id && canDrop(e)) { dragOver(e); markDrop(el, 'into'); } },
    ondragleave: () => markDrop(null),
    ondrop: (e) => { if (id) dropInto(e, id); },
  }, h('kbd', {}, KEYS[i]),
  id && h('span', { class: 'md-truncate' }, nameOf(store.nodes[id])),
  missing && h('span', { class: 'md-truncate' }, 'Folder is gone'));
  return el;
}

/** Redraws the bar. Called after every change, because folders can be renamed, moved or deleted. */
export function render() {
  if (!bar || !store.nodes) return;
  load();
  bar.replaceChildren(...KEYS.map((_, i) => draw(i)));
}

/** hooks: changed(), open(folderId), selection() -> ids, here() -> folder for a new folder */
export function setup(element, given) {
  bar = element;
  bar.setAttribute('aria-label', 'Sorting bins');
  hooks = given;
}
