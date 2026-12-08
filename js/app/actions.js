// Everything the user can do to favorites. Each action is one undo step.
import { store, prefs } from './store.js';
import { h, dialog, pickFolder, snackbar, segmented, count, nameOf } from './ui.js';
import { isFixed, isInside, pathText } from '../core/model.js';
import { cleanInput, siteOf } from '../core/urls.js';
import { SORTS, sortFolder, sortSelection, groupByDomain } from '../core/sort.js';

export function undo() {
  const label = store.undo();
  if (label) snackbar(`Undone: ${label}`, 'Redo', redo);
}
export function redo() {
  const label = store.redo();
  if (label) snackbar(`Redone: ${label}`);
}
/** Runs a change and offers Undo. */
export function act(label, edit) {
  const result = store.change(label, edit);
  if (result !== false) snackbar(label, 'Undo', undo);
  return result;
}
const what = (ids) => (ids.length === 1 ? `“${nameOf(store.nodes[ids[0]])}”` : count(ids.length, 'item'));

export function move(ids, parent, index) {
  if (!ids.length) return;
  const { nodes } = store;
  if (ids.some((id) => isInside(nodes, parent, id))) { snackbar('A folder cannot go inside itself.'); return; }
  if (ids.every((id) => nodes[id].parent === parent)) {
    // Same folder: a quiet reorder. Skip it when nothing changes.
    const before = nodes[parent].children.join();
    store.change(`Reordered ${what(ids)}`, (d) => { d.move(ids, parent, index); return d.nodes[parent].children.join() !== before; });
    return;
  }
  act(`Moved ${what(ids)} to ${nameOf(nodes[parent])}`, (d) => d.move(ids, parent, index) > 0);
}
export function copy(ids, parent, index) {
  if (ids.length && parent !== '0') act(`Copied ${what(ids)} to ${nameOf(store.nodes[parent])}`, (d) => d.copy(ids, parent, index));
}
export function remove(ids) {
  const list = ids.filter((id) => store.nodes[id] && !isFixed(store.nodes, id));
  if (list.length) act(`Deleted ${what(list)}`, (d) => d.remove(list) > 0);
  else if (ids.length) snackbar('The top folders cannot be deleted.');
}

const pathField = (label, value) => h('label', { class: 'md-field' }, label, h('input', { type: 'text', class: 'md-input', value }));

async function askName(title, value, ok) {
  const field = pathField('Name', value);
  return dialog({ title, ok, build: () => field, submit: () => field.lastChild.value.trim() || undefined });
}

const realFolder = (parent) => (parent === '0' ? store.nodes['0'].children[0] : parent);

/** With `ids`, the new folder takes those items in. */
export async function newFolder(parent, index, ids = []) {
  const target = realFolder(parent);
  const title = await askName(ids.length ? `New folder with ${what(ids)}` : 'New folder', '', 'Create');
  if (!title) return null;
  return act(`Created the folder “${title}”`, (d) => {
    const id = d.insert(target, index, { title });
    d.move(ids, id);
    return id;
  });
}

export async function newBookmark(parent, index, start = '') {
  const target = realFolder(parent);
  const address = pathField('Address', start);
  const name = pathField('Name', '');
  const error = h('p', { class: 'md-error-text', role: 'alert' });
  const made = await dialog({
    title: 'New bookmark',
    ok: 'Create',
    build: () => h('div', { class: 'stack' }, address, name, h('p', { class: 'md-body-small md-muted' }, `In ${pathText(store.nodes, target)}`), error),
    submit: () => {
      const url = cleanInput(address.lastChild.value);
      if (url) return { url, title: name.lastChild.value.trim() || siteOf(url) };
      error.textContent = 'Enter a web address, for example example.com.';
      return undefined;
    },
  });
  return made && act(`Created “${made.title}”`, (d) => d.insert(target, index, made));
}
export function addLinks(links, parent, index) {
  let at = index;
  if (links.length) act(`Added ${count(links.length, 'bookmark')}`, (d) => links.map((l) => d.insert(realFolder(parent), at === undefined ? undefined : at++, l)));
}

export async function rename(id) {
  if (!store.nodes[id]) return;
  if (isFixed(store.nodes, id)) { snackbar('The top folders cannot be renamed.'); return; }
  const title = await askName('Rename', store.nodes[id].title, 'Rename');
  if (title && title !== store.nodes[id].title) act(`Renamed to “${title}”`, (d) => d.patch(id, { title }));
}

export async function moveTo(ids, suggested) {
  const target = suggested || (ids.length && await pickFolder(`Move ${what(ids)} to`));
  if (target) move(ids, target);
}
export async function copyTo(ids, suggested) {
  const target = suggested || (ids.length && await pickFolder(`Copy ${what(ids)} to`));
  if (target) copy(ids, target);
}

export async function sortDialog(folder, selected) {
  const options = { by: 'name', desc: false, folders: 'first', deep: false, ...prefs.get('sort', {}) };
  const { nodes } = store;
  const inFolder = selected.filter((id) => nodes[id].parent === folder);
  let only = folder !== '0' && inFolder.length > 1 ? 'selection' : 'folder';
  if (folder === '0') options.deep = true;
  const check = (key, label, disabled) => h('label', { class: 'md-check' }, h('input', { type: 'checkbox', checked: options[key], disabled, onchange: (e) => { options[key] = e.target.checked; } }), label);
  const ok = await dialog({
    title: `Sort ${folder === '0' ? 'all favorites' : nameOf(nodes[folder])}`,
    ok: 'Sort',
    build: () => h('div', { class: 'stack' },
      only === 'selection' && segmented('What to sort', { selection: `${count(inFolder.length, 'selected item')}`, folder: 'Whole folder' }, only, (v) => { only = v; }),
      h('label', { class: 'md-field' }, 'Sort by', h('select', { class: 'md-input', onchange: (e) => { options.by = e.target.value; } },
        Object.entries(SORTS).map(([key, s]) => h('option', { value: key, selected: key === options.by }, s.label)))),
      h('label', { class: 'md-field' }, 'Folders', h('select', { class: 'md-input', onchange: (e) => { options.folders = e.target.value; } },
        Object.entries({ first: 'First, sorted too', keep: 'First, in their current order', mixed: 'Mixed with bookmarks' }).map(([key, label]) => h('option', { value: key, selected: key === options.folders }, label)))),
      check('desc', 'Reverse order (Z to A, newest first)'),
      check('deep', 'Sort everything inside subfolders too', folder === '0')),
  });
  if (!ok) return;
  if (folder !== '0') prefs.set('sort', options);
  const by = SORTS[options.by].label.toLowerCase();
  if (only === 'selection') act(`Sorted ${count(inFolder.length, 'item')} by ${by}`, (d) => sortSelection(d, folder, inFolder, options));
  else act(`Sorted by ${by}`, (d) => sortFolder(d, folder, options));
}

export async function groupDialog(folder) {
  if (folder === '0') { snackbar('Open a folder first.'); return; }
  const field = h('input', { type: 'number', class: 'md-input', min: 2, max: 99, value: 3 });
  const min = await dialog({
    title: 'Group into folders by domain',
    ok: 'Group',
    build: () => h('div', { class: 'stack' },
      h('p', { class: 'md-muted' }, `Loose bookmarks in ${nameOf(store.nodes[folder])} move into one folder per site, such as github.com.`),
      h('label', { class: 'md-field' }, 'Make a folder for sites with at least this many bookmarks', field)),
    submit: () => Math.max(2, Number(field.value) || 3),
  });
  if (!min) return;
  if (act('Grouped bookmarks by domain', (d) => groupByDomain(d, folder, min) > 0) === false) snackbar(`No site has ${min} or more loose bookmarks here.`);
}
