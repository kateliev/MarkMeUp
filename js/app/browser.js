// One Commander-style panel: path bar, tiles or list, selection, keyboard, drag and drop.
import { store, prefs } from './store.js';
import { h, icon, iconButton, siteIcon, menu, count, nameOf, button } from './ui.js';
import * as actions from './actions.js';
import * as bins from './bins.js';
import { pathOf, pathText, walk, countLinks, isFixed, topmost } from '../core/model.js';
import { siteOf, cleanInput } from '../core/urls.js';

const PAGE = 400;
let dragged = null; // ids being dragged inside the app
let clipboard = null; // { ids, cut }

// ---------- drag and drop, also used by the folder tree ----------
let marked = null;
export function markDrop(el, where) {
  if (marked && (marked.el !== el || marked.where !== where)) marked.el.classList.remove(`drop-${marked.where}`);
  marked = el && where ? { el, where } : null;
  if (marked) el.classList.add(`drop-${where}`);
}
const linksFrom = (data) => (data.getData('text/uri-list') || data.getData('text/plain')).split(/\r?\n/)
  .filter((l) => /^https?:\/\//i.test(l.trim())).map(cleanInput).filter(Boolean).map((url) => ({ url, title: siteOf(url) }));
export const canDrop = (e) => dragged || e.dataTransfer.types.includes('text/uri-list');

export function dropInto(e, parent, index) {
  e.preventDefault();
  e.stopPropagation();
  markDrop(null);
  if (parent === '0') return;
  if (!dragged) actions.addLinks(linksFrom(e.dataTransfer), parent, index);
  else if (e.ctrlKey) actions.copy(dragged, parent, index);
  else actions.move(dragged, parent, index);
}
export const dragOver = (e) => {
  e.preventDefault();
  e.dataTransfer.dropEffect = dragged && !e.ctrlKey ? 'move' : 'copy';
};

export function openLink(url) {
  if (/^(https?|ftp):/i.test(url)) window.open(url, '_blank', 'noopener,noreferrer');
}

export class Browser {
  /** hooks: onActive(browser), onSelect(browser), onOpen(id), command(name) */
  constructor(name, hooks) {
    this.name = name;
    this.hooks = hooks;
    this.folder = prefs.get(`folder-${name}`, null);
    this.view = prefs.get(`view-${name}`, 'tiles');
    this.query = '';
    this.selected = new Set();
    this.cursor = null;
    this.anchor = null;
    this.limit = PAGE;

    this.crumbs = h('nav', { class: 'crumbs', 'aria-label': 'Folder path' });
    this.viewButton = iconButton('list', 'Switch between tiles and list', () => this.setView(this.view === 'tiles' ? 'list' : 'tiles'));
    this.upButton = iconButton('up', 'Parent folder (Backspace)', () => this.up());
    this.items = h('div', { class: 'items', role: 'listbox', 'aria-multiselectable': 'true', 'aria-label': 'Folder contents', tabindex: '0' });
    this.status = h('div', { class: 'statusline' });
    this.el = h('div', { class: 'browser' },
      h('div', { class: 'pathbar' }, this.upButton, this.crumbs,
        iconButton('new-bookmark', 'New bookmark (Ctrl+B)', () => this.hooks.command('bookmark', this)),
        iconButton('new-folder', 'New folder (Ctrl+Shift+B)', () => this.hooks.command('folder', this)),
        iconButton('sort', 'Sort', () => this.hooks.command('sort', this)),
        this.viewButton),
      this.items, this.status);
    this.listen();
  }

  // ---------- state ----------
  get ids() { return [...this.selected]; }
  /** Where new items go: after the last selected one, else at the end. */
  get insertAt() {
    const last = this.ids.map((id) => store.nodes[this.folder].children.indexOf(id)).reduce((a, b) => Math.max(a, b), -1);
    return last < 0 ? undefined : last + 1;
  }
  setView(view) {
    this.view = view;
    prefs.set(`view-${this.name}`, view);
    this.render();
  }
  open(id, select) {
    const from = this.folder;
    this.folder = id;
    this.query = '';
    this.limit = PAGE;
    prefs.set(`folder-${this.name}`, id);
    // Going up lands on the folder we came from, as in a file manager.
    const target = select || (store.nodes[from]?.parent === id ? from : null);
    this.selected = new Set(target ? [target] : []);
    this.cursor = this.anchor = target;
    if (target) this.limit = Math.max(PAGE, store.nodes[id].children.indexOf(target) + 1);
    this.render();
    this.items.scrollTop = 0;
    if (target) this.element(target)?.scrollIntoView({ block: 'center' });
    this.hooks.onOpen?.(id);
    this.hooks.onSelect(this);
  }
  /** Opens the folder that holds this item and selects it. */
  reveal(id) { if (store.nodes[id]) this.open(store.nodes[id].parent, id); }
  up() {
    if (this.query) this.hooks.command('clear-search', this);
    else if (this.folder !== '0') this.open(store.nodes[this.folder].parent);
  }
  search(query) {
    this.query = query.trim();
    this.limit = PAGE;
    this.selected.clear();
    this.render();
    this.hooks.onSelect(this);
  }
  activate(id) {
    const n = store.nodes[id];
    if (!n) return;
    if (n.children) {
      if (this.query) this.hooks.command('clear-search', this);
      this.open(id);
      this.focus();
    } else openLink(n.url);
  }
  select(ids, cursor) {
    this.selected = new Set(ids);
    this.cursor = cursor ?? this.cursor;
    this.paint();
    this.hooks.onSelect(this);
  }

  // ---------- drawing ----------
  listIds() {
    const { nodes } = store;
    if (!this.query) return nodes[this.folder].children;
    const words = this.query.toLowerCase().split(/\s+/);
    return [...walk(nodes)].filter((n) => words.every((w) => n.title.toLowerCase().includes(w) || n.url?.toLowerCase().includes(w))).map((n) => n.id);
  }
  render() {
    const { nodes } = store;
    while (this.folder && !nodes[this.folder]?.children) this.folder = store.baseline[this.folder]?.parent || null;
    this.folder ??= nodes['0'].children[0];
    const hadFocus = this.items.contains(document.activeElement);

    this.shown = this.listIds();
    // Never keep something selected that is no longer on view: Delete and the bins must not hit unseen items.
    const visible = new Set(this.shown);
    for (const id of this.selected) if (!visible.has(id)) this.selected.delete(id);
    if (!nodes[this.cursor] || !this.shown.includes(this.cursor)) this.cursor = this.ids[0] ?? null;
    this.items.className = `items is-${this.view}`;
    this.items.replaceChildren(...this.shown.slice(0, this.limit).map((id) => this.draw(nodes[id])));
    if (this.shown.length > this.limit) {
      this.items.append(button(`Show ${count(Math.min(PAGE, this.shown.length - this.limit), 'more item')}`, () => { this.limit += PAGE; this.render(); }, 'tonal', { class: 'md-button md-button--tonal more' }));
    }
    if (!this.shown.length) {
      this.items.append(h('p', { class: 'empty' }, this.query ? 'Nothing matches this search.' : 'This folder is empty. Drop bookmarks here, or paste a web address.'));
    }
    this.drawPath();
    this.viewButton.replaceChildren(icon(this.view === 'tiles' ? 'list' : 'grid'));
    this.paint();
    if (hadFocus) this.focus();
  }
  draw(n) {
    const sub = n.children ? count(countLinks(store.nodes, n.id), 'bookmark') : siteOf(n.url);
    const bin = n.children && bins.of(n.id);
    return h('div', { class: `item${n.children ? ' is-folder' : ''}${bin ? ' has-bin' : ''}`, role: 'option', tabindex: '-1', 'data-id': n.id, draggable: isFixed(store.nodes, n.id) ? 'false' : 'true', title: `${nameOf(n)}\n${n.url || ''}`, style: bin && { '--bin': `var(${bin.color})` } },
      bin && h('span', { class: 'bin-mark', title: `Bin ${bin.key}` }, bin.key),
      siteIcon(n),
      h('div', { class: 'item-text' }, h('span', { class: 'item-title' }, nameOf(n)),
        h('span', { class: 'item-sub md-truncate' }, this.query ? pathText(store.nodes, n.parent) : sub)));
  }
  drawPath() {
    this.upButton.disabled = this.folder === '0' && !this.query;
    if (this.query) {
      this.crumbs.replaceChildren(h('span', { class: 'crumb md-truncate' }, `Search: ${this.query}`));
      return;
    }
    const parts = [store.nodes['0'], ...pathOf(store.nodes, this.folder)];
    this.crumbs.replaceChildren(...parts.flatMap((n, i) => [i ? icon('chevron') : null, h('button', {
      type: 'button', class: 'crumb md-truncate', title: nameOf(n),
      onclick: () => { this.open(n.id); this.focus(); },
      ondragover: (e) => { if (canDrop(e) && n.id !== '0') { dragOver(e); markDrop(e.currentTarget, 'into'); } },
      ondragleave: () => markDrop(null),
      ondrop: (e) => dropInto(e, n.id),
    }, nameOf(n))]).filter(Boolean));
    this.crumbs.scrollLeft = this.crumbs.scrollWidth;
  }
  /** Updates selection marks without redrawing. */
  paint() {
    for (const el of this.items.querySelectorAll('.item')) {
      el.setAttribute('aria-selected', this.selected.has(el.dataset.id));
      el.tabIndex = el.dataset.id === this.cursor ? 0 : -1;
    }
    this.items.tabIndex = this.cursor ? -1 : 0;
    const folders = this.shown.filter((id) => store.nodes[id].children).length;
    this.status.replaceChildren(
      h('span', {}, `${count(folders, 'folder')}, ${count(this.shown.length - folders, 'bookmark')}`),
      h('span', {}, this.selected.size ? `${this.selected.size} selected` : ''));
  }
  element(id) { return this.items.querySelector(`[data-id="${CSS.escape(id)}"]`); }
  focus() { ((this.cursor && this.element(this.cursor)) || this.items).focus({ preventScroll: true }); }

  // ---------- input ----------
  listen() {
    const { items } = this;
    const at = (e) => e.target.closest('.item')?.dataset.id;
    this.el.addEventListener('pointerdown', () => this.hooks.onActive(this));
    this.el.addEventListener('focusin', () => this.hooks.onActive(this));

    items.addEventListener('click', (e) => {
      const id = at(e);
      if (!id) { if (e.target === items) { this.select([], null); items.focus(); } return; }
      if (e.shiftKey && this.anchor) this.select(this.range(this.anchor, id), id);
      else if (e.ctrlKey || e.metaKey) { this.anchor = id; this.toggle(id); } else { this.anchor = id; this.select([id], id); }
      this.focus();
    });
    items.addEventListener('dblclick', (e) => { if (at(e)) this.activate(at(e)); });
    items.addEventListener('auxclick', (e) => { const n = store.nodes[at(e)]; if (e.button === 1 && n?.url) openLink(n.url); });
    items.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const id = at(e);
      if (id && !this.selected.has(id)) { this.anchor = id; this.select([id], id); }
      const box = (id && this.element(id) ? this.element(id) : items).getBoundingClientRect();
      this.contextMenu(e.clientX || box.left + 24, e.clientY || box.top + 24);
    });
    items.addEventListener('keydown', (e) => this.key(e));

    items.addEventListener('dragstart', (e) => {
      const id = at(e);
      if (!id) return;
      if (!this.selected.has(id)) { this.anchor = id; this.select([id], id); }
      // Keep the visible order, whatever order the items were clicked in.
      dragged = topmost(store.nodes, this.shown.filter((x) => this.selected.has(x) && !isFixed(store.nodes, x)));
      e.dataTransfer.effectAllowed = 'copyMove';
      const urls = dragged.map((x) => store.nodes[x].url).filter(Boolean);
      e.dataTransfer.setData('text/plain', urls.join('\n') || nameOf(store.nodes[id]));
      for (const x of dragged) this.element(x)?.classList.add('is-dragging');
    });
    items.addEventListener('dragend', () => {
      dragged = null;
      markDrop(null);
      for (const el of document.querySelectorAll('.is-dragging')) el.classList.remove('is-dragging');
    });
    items.addEventListener('dragover', (e) => {
      const spot = canDrop(e) && this.spot(e);
      if (!spot) { markDrop(null); return; }
      dragOver(e);
      markDrop(spot.el, spot.where);
    });
    items.addEventListener('dragleave', (e) => { if (!items.contains(e.relatedTarget)) markDrop(null); });
    items.addEventListener('drop', (e) => {
      const spot = canDrop(e) && this.spot(e);
      if (!spot) return;
      if (spot.where === 'into') dropInto(e, spot.id || this.folder);
      else dropInto(e, this.folder, store.nodes[this.folder].children.indexOf(spot.id) + (spot.where === 'after' ? 1 : 0));
    });
  }

  /** Reads the pointer position as before, after or into. */
  spot(e) {
    const el = e.target.closest('.item');
    const orderable = !this.query && this.folder !== '0';
    if (!el) return orderable ? { el: this.items, where: 'into' } : null;
    const { id } = el.dataset;
    const box = el.getBoundingClientRect();
    const part = this.view === 'tiles' ? (e.clientX - box.left) / box.width : (e.clientY - box.top) / box.height;
    const isDir = store.nodes[id].children && !dragged?.includes(id);
    if (isDir && (!orderable || (part > 0.25 && part < 0.75))) return { el, id, where: 'into' };
    return orderable ? { el, id, where: part < 0.5 ? 'before' : 'after' } : null;
  }

  range(a, b) {
    const [from, to] = [this.shown.indexOf(a), this.shown.indexOf(b)].sort((x, y) => x - y);
    return from < 0 ? [b] : this.shown.slice(from, to + 1);
  }
  toggle(id) {
    const next = new Set(this.selected);
    if (!next.delete(id)) next.add(id);
    this.select(next, id);
  }

  key(e) {
    const visible = this.shown.slice(0, this.limit);
    const now = visible.indexOf(this.cursor);
    const columns = this.view === 'tiles' ? getComputedStyle(this.items).gridTemplateColumns.split(' ').length : 1;
    const rows = Math.max(1, Math.floor(this.items.clientHeight / (this.view === 'tiles' ? 120 : 38)));
    const steps = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns, PageDown: rows * columns, PageUp: -rows * columns, Home: -Infinity, End: Infinity };
    const ctrl = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();

    if (e.altKey && e.key === 'ArrowUp') this.up();
    else if (e.altKey) return;
    else if (e.key in steps) {
      if (!visible.length) return;
      const next = visible[now < 0 ? 0 : Math.max(0, Math.min(visible.length - 1, now + steps[e.key]))];
      if (e.shiftKey) this.select(this.range(this.anchor ??= this.cursor ?? next, next), next);
      else if (ctrl) { this.cursor = next; this.paint(); } else { this.anchor = next; this.select([next], next); }
      this.focus();
      this.element(next)?.scrollIntoView({ block: 'nearest' });
    } else if (e.target.closest('.more')) return;
    else if (e.key === 'Enter') this.activate(this.cursor);
    else if (e.key === 'Backspace') this.up();
    else if (e.key === 'Delete') actions.remove(this.ids);
    else if (e.key === 'Escape') this.select([]);
    else if (e.key === ' ') { if (this.cursor) this.toggle(this.cursor); } else if (e.key === 'Insert') {
      // Commander habit: mark this one and step to the next.
      if (!this.cursor) return;
      this.toggle(this.cursor);
      this.cursor = visible[Math.min(now + 1, visible.length - 1)];
      this.paint();
      this.focus();
      this.element(this.cursor)?.scrollIntoView({ block: 'nearest' });
    } else if (ctrl && key === 'a') this.select(this.shown);
    else if (ctrl && (key === 'c' || key === 'x') && this.selected.size) {
      clipboard = { ids: this.ids, cut: key === 'x' };
      // The addresses also go to the real clipboard, for use in other programs.
      navigator.clipboard?.writeText(this.ids.map((id) => store.nodes[id].url).filter(Boolean).join('\n') || ' ').catch(() => {});
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }

  /** Pastes items from the app, or web addresses from anywhere else. */
  paste(text) {
    if (this.query) return;
    const own = clipboard?.ids.filter((id) => store.nodes[id]);
    const sameText = own?.length && text.trim() === own.map((id) => store.nodes[id].url).filter(Boolean).join('\n');
    if (sameText) {
      if (clipboard.cut) { actions.move(own, this.folder, this.insertAt); clipboard = null; } else actions.copy(own, this.folder, this.insertAt);
      return;
    }
    actions.addLinks(text.split(/\r?\n/).filter((l) => /^https?:\/\//i.test(l.trim())).map(cleanInput).filter(Boolean).map((url) => ({ url, title: siteOf(url) })), this.folder, this.insertAt);
  }

  contextMenu(x, y) {
    const { ids } = this;
    const one = ids.length === 1 ? store.nodes[ids[0]] : null;
    const run = (name) => () => this.hooks.command(name, this);
    const fixed = ids.length > 0 && ids.every((id) => isFixed(store.nodes, id));
    const ready = bins.ready();
    menu(x, y, ids.length ? [
      // One color for each bin that has a folder. A color sends the selection there.
      ready.length > 0 && { label: 'Send to a bin', colors: ready.map((b) => ({ label: `${b.key}: ${b.path}`, color: b.color, text: b.key, run: () => bins.send(b.index, ids), disabled: fixed })) },
      ready.length > 0 && '-',
      one && { label: one.children ? 'Open folder' : 'Open in new tab', key: 'Enter', run: () => this.activate(one.id) },
      this.query && one && { label: 'Show in its folder', run: () => { this.hooks.command('clear-search', this); this.reveal(one.id); } },
      one?.url && { label: 'Copy address', run: () => navigator.clipboard.writeText(one.url) },
      one?.url && { label: 'Preview', run: run('preview') },
      one && { label: 'Edit details', key: 'Ctrl+E', run: run('edit') },
      one && { label: 'Rename', run: run('rename'), disabled: fixed },
      '-',
      { label: 'Copy to…', run: run('copy') },
      { label: 'Move to…', run: run('move'), disabled: fixed },
      !this.query && { label: 'New folder with selection', run: () => actions.newFolder(this.folder, this.insertAt, ids), disabled: fixed },
      one?.children && { label: 'Sort this folder…', run: () => actions.sortDialog(one.id, []) },
      !this.query && ids.length > 1 && { label: 'Sort the selection…', run: run('sort') },
      '-',
      { label: 'Delete', key: 'Delete', run: run('delete'), disabled: fixed },
    ] : [
      { label: 'New bookmark', key: 'Ctrl+B', run: run('bookmark') },
      { label: 'New folder', key: 'Ctrl+Shift+B', run: run('folder') },
      '-',
      { label: 'Sort…', run: run('sort'), disabled: !!this.query },
      { label: 'Group into folders by domain…', run: () => actions.groupDialog(this.folder), disabled: !!this.query },
      { label: 'Select all', key: 'Ctrl+A', run: () => this.select(this.shown) },
    ]);
  }
}
