// Wires the two panes, the tabs, the function keys and the top bar together.
import { store, prefs } from './store.js';
import { h, menu, dialog, snackbar, loadIcons, count } from './ui.js';
import * as actions from './actions.js';
import * as files from './files.js';
import * as bins from './bins.js';
import { Browser } from './browser.js';
import { detailsView } from './details.js';
import { treeView, dupesView, tidyView, linksView, changesView, hasBridge } from './tools.js';
import { diff, countLinks } from '../core/model.js';

const $ = (id) => document.getElementById(id);

const TABS = {
  panel: { label: 'Panel' },
  folders: { label: 'Folders', view: treeView },
  details: { label: 'Details', view: detailsView },
  dupes: { label: 'Duplicates', view: dupesView },
  tidy: { label: 'Tidy up', view: tidyView },
  links: { label: 'Links', view: linksView },
  changes: { label: 'Changes', view: changesView },
};

const hooks = {
  onActive(browser) {
    if (app.active === browser) return;
    app.active = browser;
    app.markActive();
  },
  onSelect() { if (app.tab === 'details') app.refresh(); },
  command: (name, browser) => command(name, browser),
};

const app = {
  tab: prefs.get('tab', 'panel'),
  left: new Browser('left', { ...hooks, onOpen: () => { if (['folders', 'links', 'dupes'].includes(app.tab)) app.refresh(); } }),
  right: new Browser('right', hooks),
  active: null,

  selection() { return this.active.ids.filter((id) => store.nodes[id]); },
  other() { return this.tab !== 'panel' ? null : this.active === this.left ? this.right : this.left; },
  markActive() { for (const b of [this.left, this.right]) b.el.classList.toggle('is-active', b === this.active); },
  openLeft(id) {
    command('clear-search');
    this.left.open(id);
  },
  reveal(id) {
    if (!store.nodes[id]) return;
    command('clear-search');
    this.active = this.left;
    this.markActive();
    this.left.reveal(id);
  },
  search(text) {
    $('search').value = text;
    $('search-clear').hidden = !text;
    this.left.search(text);
  },

  show(tab) {
    this.tab = tab;
    prefs.set('tab', tab);
    if (tab !== 'panel' && this.active === this.right && tab !== 'details') { this.active = this.left; this.markActive(); }
    this.drawTabs();
    this.refresh(true);
  },
  drawTabs() {
    const { total } = diff(store.baseline, store.nodes);
    $('tabs').replaceChildren(...Object.entries(TABS).map(([key, t]) => h('button', {
      type: 'button', role: 'tab', class: 'md-tab', id: `tab-${key}`, 'aria-controls': 'right', 'aria-selected': String(key === this.tab), tabindex: key === this.tab ? 0 : -1, onclick: () => this.show(key),
    }, t.label, key === 'changes' && total > 0 && h('span', { class: 'md-badge' }, total.toLocaleString('en')))));
    $('right').setAttribute('aria-labelledby', `tab-${this.tab}`);
    $('apply').textContent = store.isFile ? 'Save' : `Apply to ${store.docName}`;
    $('apply').disabled = !total;
    $('undo').disabled = !store.canUndo;
    $('redo').disabled = !store.canRedo;
  },
  /** Redraws the second pane and keeps its scroll position. */
  refresh(fresh = false) {
    if (this.tab === 'panel') { this.right.render(); if ($('right').firstChild !== this.right.el) $('right').replaceChildren(this.right.el); return; }
    const top = fresh ? 0 : $('right').firstChild?.scrollTop;
    $('right').replaceChildren(TABS[this.tab].view(this));
    if (top) $('right').firstChild.scrollTop = top;
  },
  hasBridge,
  /** Sends the changes where they belong: into the open file, or to the browser. */
  commit: () => (store.isFile ? files.saveFile() : app.apply()).catch((e) => snackbar(e.message)),
  async apply() {
    if (!hasBridge()) {
      app.show('changes');
      snackbar(`Connect to ${store.docName} first. The steps are in the second pane.`);
      return;
    }
    await store.save();
    if (store.saveError) snackbar(store.saveError.message);
    else window.postMessage('bookmark-manager:open-apply', location.origin);
  },
};

async function command(name, browser = app.active) {
  const ids = browser.ids.filter((id) => store.nodes[id]);
  const folder = browser.query ? store.nodes[ids[0]]?.parent || browser.folder : browser.folder;
  const needs = ['rename', 'preview', 'edit', 'copy', 'move', 'delete'];
  if (needs.includes(name) && !ids.length) { snackbar('Select something first.'); return; }
  const other = app.other();
  const target = other && !other.query && other.folder !== '0' ? other.folder : null;
  switch (name) {
    case 'rename': await actions.rename(ids[0]); break;
    case 'preview': prefs.set('preview', true); app.active = browser; app.show('details'); break;
    case 'edit': app.active = browser; app.show('details'); $('right').querySelector('input:enabled')?.select(); break;
    case 'copy': await actions.copyTo(ids, target); break;
    case 'move': await actions.moveTo(ids, target); break;
    case 'delete': actions.remove(ids); browser.focus(); break;
    case 'folder': await actions.newFolder(folder, browser.query ? undefined : browser.insertAt); break;
    case 'bookmark': await actions.newBookmark(folder, browser.query ? undefined : browser.insertAt); break;
    case 'sort': await actions.sortDialog(folder, browser.query ? [] : ids); break;
    case 'clear-search': if (app.left.query) app.search(''); break;
    default: break;
  }
}

function help() {
  const rows = [['Tab', 'Switch between the two panels'], ['Enter', 'Open folder or bookmark'], ['Backspace', 'Parent folder'], ['Space', 'Select or unselect'], ['Insert', 'Select and go to the next one'],
    ['Ctrl+click, Shift+click', 'Select several'], ['Drag', 'Change order, or drop on a folder'], ['Ctrl+drag', 'Copy'], ['Ctrl+X, C, V', 'Cut, copy, paste. Web addresses work too'],
    ['F2 to F9', 'Send the selection to that bin. An empty bin asks for its folder first'], ['Right-click', 'All commands, and a color for each bin'], ['Delete', 'Delete the selection'],
    ['Ctrl+E', 'Edit details'], ['Ctrl+B', 'New bookmark'], ['Ctrl+Shift+B', 'New folder'], ['Ctrl+O, Ctrl+S', 'Open a file, save or apply'], ['Ctrl+F', 'Search'], ['Ctrl+Z, Ctrl+Y', 'Undo, redo']];
  dialog({ title: 'Keyboard and mouse', cancel: null, ok: 'Close', build: () => h('dl', { class: 'facts' }, rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])) });
}

const report = (fn) => () => Promise.resolve(fn()).catch((e) => snackbar(e.message));

function listen() {
  let timer = 0;
  $('search').addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => app.search($('search').value), 150);
  });
  $('search').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') app.search('');
    if (e.key === 'ArrowDown' || e.key === 'Enter') {
      e.preventDefault();
      clearTimeout(timer);
      app.search($('search').value);
      if (app.left.shown.length) app.left.select([app.left.shown[0]], app.left.shown[0]);
      app.left.focus();
    }
  });
  $('search-clear').addEventListener('click', () => { app.search(''); $('search').focus(); });
  $('undo').addEventListener('click', actions.undo);
  $('redo').addEventListener('click', actions.redo);
  $('apply').addEventListener('click', app.commit);
  $('file').addEventListener('click', (e) => {
    const box = e.currentTarget.getBoundingClientRect();
    menu(box.left, box.bottom + 4, [
      { label: 'Open file…', key: 'Ctrl+O', run: report(files.openFile) },
      { label: 'Open or refresh from a browser…', run: report(() => files.openBrowser(app)) },
      { label: 'New collection', run: report(files.newCollection) },
      '-',
      { label: store.isFile ? 'Save' : `Apply to ${store.docName}`, key: 'Ctrl+S', run: app.commit, disabled: !store.isFile && $('apply').disabled },
      store.isFile && { label: 'Save as…', run: report(files.saveFileAs) },
      '-',
      { label: 'Import into the left folder…', run: report(() => files.importFile(app)) },
      { label: 'Export…', run: report(() => files.exportDialog(app)) },
      '-',
      { label: 'Backups…', run: report(files.backups) },
    ]);
  });
  $('theme').addEventListener('click', () => {
    const dark = (prefs.get('theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')) === 'dark';
    prefs.set('theme', dark ? 'light' : 'dark');
    document.documentElement.dataset.theme = dark ? 'light' : 'dark';
  });
  $('menu').addEventListener('click', (e) => {
    const box = e.currentTarget.getBoundingClientRect();
    menu(box.left, box.bottom + 4, [
      { label: 'Sort all favorites…', run: () => actions.sortDialog('0', []) },
      { label: 'Group left folder by domain…', run: () => actions.groupDialog(app.left.folder) },
      '-',
      { label: 'Keyboard and mouse', run: help },
    ]);
  });

  $('tabs').addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    const keys = Object.keys(TABS);
    app.show(keys.at((keys.indexOf(app.tab) + step) % keys.length));
    $(`tab-${app.tab}`).focus();
  });

  const typing = (e) => e.target.closest?.('input:not([type=checkbox], [type=radio], [type=range]), textarea, select');
  const busy = () => document.querySelector('dialog[open], .md-menu');
  document.addEventListener('keydown', (e) => {
    if (busy()) { if (/^F[2-9]$/.test(e.key)) e.preventDefault(); return; }
    const bin = e.ctrlKey || e.altKey || e.shiftKey || e.metaKey ? -1 : bins.KEYS.indexOf(e.key);
    const ctrl = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (bin >= 0) bins.press(bin, app.selection()).catch((err) => snackbar(err.message));
    else if (ctrl && key === 'f') $('search').select();
    else if (ctrl && e.shiftKey && key === 'b') command('folder');
    else if (ctrl && key === 'b') command('bookmark');
    else if (ctrl && key === 'e' && !typing(e)) command('edit');
    else if (ctrl && key === 'o') report(files.openFile)();
    else if (ctrl && key === 's') { if (!$('apply').disabled) app.commit(); }
    else if (ctrl && key === 'z' && !typing(e)) (e.shiftKey ? actions.redo : actions.undo)();
    else if (ctrl && key === 'y' && !typing(e)) actions.redo();
    else if (e.key === 'Tab' && !ctrl && app.other() && e.target.closest?.('.items')) app.other().focus();
    else return;
    e.preventDefault();
  });
  document.addEventListener('paste', (e) => {
    if (!typing(e) && !busy()) app.active.paste(e.clipboardData.getData('text/plain'));
  });

  // Divider between the panes
  const split = (percent) => {
    const value = Math.max(25, Math.min(75, percent));
    $('panes').style.setProperty('--split', `${value}%`);
    prefs.set('split', value);
  };
  split(prefs.get('split', 50));
  $('splitter').addEventListener('pointerdown', (e) => e.target.setPointerCapture(e.pointerId));
  $('splitter').addEventListener('pointermove', (e) => {
    if (!e.target.hasPointerCapture(e.pointerId)) return;
    const box = $('panes').getBoundingClientRect();
    split(((e.clientX - box.left) / box.width) * 100);
  });
  $('splitter').addEventListener('dblclick', () => split(50));
  $('splitter').addEventListener('keydown', (e) => {
    const step = { ArrowLeft: -2, ArrowRight: 2 }[e.key];
    if (step) split(prefs.get('split', 50) + step);
  });

  const sync = () => { if (!document.hidden) store.sync().catch(() => {}); };
  window.addEventListener('focus', sync);
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('beforeunload', (e) => { if (store.hasUnsaved) { store.save(); e.preventDefault(); } });
}

let drawn = {};
let warned = null;
function draw() {
  const when = new Date(store.info.takenAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  $('status').textContent = store.saveError ? 'Not saved' : `${count(countLinks(store.nodes, '0'), 'bookmark')} ${store.isFile ? `in ${store.docName}` : `copied from ${store.docName}, ${when}`}`;
  if (store.saveError && warned !== store.saveError) {
    if (store.saveError.status === 409) snackbar('These bookmarks changed in another tab or in the browser. Reload to continue.', 'Reload', () => store.load());
    else snackbar(store.saveError.message, 'Try again', () => store.save());
  }
  warned = store.saveError;
  if (drawn.nodes === store.nodes && drawn.baseline === store.baseline) return; // only the save state changed
  drawn = { nodes: store.nodes, baseline: store.baseline };
  bins.render(); // first: folder tiles show the bin they belong to
  app.left.render();
  app.drawTabs();
  app.refresh();
}

const theme = prefs.get('theme');
if (theme) document.documentElement.dataset.theme = theme;
if (!TABS[app.tab]) app.tab = 'panel';
app.active = app.left;
app.markActive();
$('left').append(app.left.el);
bins.setup($('keybar'), {
  // A bin changed: folders show their bin, so redraw them.
  changed() { app.left.render(); app.refresh(); },
  open: (id) => { app.openLeft(id); app.left.focus(); },
  selection: () => app.selection(),
  here: () => (app.left.folder === '0' ? store.nodes['0'].children[0] : app.left.folder),
});

try {
  await Promise.all([store.load(), loadIcons()]);
  store.subscribe(draw);
  draw();
  listen();
  app.left.focus();
} catch (e) {
  $('status').textContent = e.message;
}
