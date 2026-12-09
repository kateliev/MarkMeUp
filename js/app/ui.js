// Small DOM toolkit: elements, icons, menus, dialogs, snackbar.
import { api, store } from './store.js';
import { hostOf, siteOf } from '../core/urls.js';
import { walk, pathText } from '../core/model.js';

/** h('button', { class: 'x', onclick: fn, disabled: true, style: { '--name': 'value' } }, 'text', child) */
export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'value' || key === 'checked') el[key] = value;
    // Set through the DOM: the page's security policy blocks style attributes.
    else if (key === 'style') for (const [name, v] of Object.entries(value)) el.style.setProperty(name, v);
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false));
  return el;
}

const SVG = 'http://www.w3.org/2000/svg';
export function icon(name) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', 'md-icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG, 'use');
  use.setAttribute('href', `icons/icons.svg#${name}`);
  svg.append(use);
  return svg;
}
export const button = (label, onclick, kind = 'text', props = {}) => h('button', { type: 'button', class: `md-button md-button--${kind}`, onclick, ...props }, label);
export const iconButton = (name, label, onclick, props = {}) => h('button', { type: 'button', class: 'md-icon-button', title: label, 'aria-label': label, onclick, ...props }, icon(name));
export const count = (n, one, many = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
export const nameOf = (n) => n.title || (n.url ? siteOf(n.url) : '(no name)');

let iconHosts = new Set();
export const loadIcons = async () => { iconHosts = new Set(await api('GET', 'icons')); };

export function siteIcon(node) {
  if (node.children) return h('span', { class: 'site-icon is-folder' }, icon('folder'));
  const host = hostOf(node.url);
  const letter = (siteOf(node.url)[0] || '?').toUpperCase();
  if (!iconHosts.has(host)) return h('span', { class: 'site-icon', 'aria-hidden': 'true' }, letter);
  const box = h('span', { class: 'site-icon has-image' });
  const img = h('img', { alt: '', loading: 'lazy', draggable: 'false', src: `/api/icon?host=${encodeURIComponent(host)}` });
  img.addEventListener('error', () => { box.classList.remove('has-image'); box.replaceChildren(letter); });
  box.append(img);
  return box;
}

/** A radio group drawn as a segmented control. options: { value: label } */
export function segmented(label, options, value, onchange) {
  const name = `seg-${crypto.randomUUID()}`;
  return h('div', { class: 'md-segmented', role: 'radiogroup', 'aria-label': label },
    Object.entries(options).map(([key, text]) => h('label', {},
      h('input', { type: 'radio', name, value: key, checked: key === value, onchange: () => onchange(key) }), text)));
}

let bar = null;
let barTimer = 0;
export function snackbar(text, action, run) {
  bar?.remove();
  clearTimeout(barTimer);
  const close = () => { bar?.remove(); bar = null; };
  bar = h('div', { class: 'md-snackbar', role: 'status', popover: 'manual' }, h('span', { class: 'grow' }, text),
    action && button(action, () => { close(); run(); }));
  document.body.append(bar);
  bar.showPopover();
  barTimer = setTimeout(close, action ? 8000 : 5000);
}

/** items: [{ label, key, run, disabled }], '-' for a divider, or { label, colors: [{ label, color, text, run, disabled }] } for a row of swatches. */
export function menu(x, y, items) {
  const opener = document.activeElement;
  const pick = (i) => h('button', { type: 'button', role: 'menuitem', disabled: i.disabled, onclick: () => { el.hidePopover(); i.run(); } });
  const swatches = (i) => h('div', { class: 'md-menu-swatches', role: 'group', 'aria-label': i.label },
    h('span', { class: 'md-menu-swatches-label' }, i.label),
    i.colors.map((c) => {
      const b = pick(c);
      b.className = 'md-swatch';
      if (c.text) b.textContent = c.text;
      b.style.setProperty('--md-swatch', `var(${c.color})`);
      b.title = c.label;
      b.setAttribute('aria-label', c.label);
      return b;
    }));
  const el = h('div', { class: 'md-menu', role: 'menu', popover: 'auto' }, items.filter(Boolean).map((i) => {
    if (i === '-') return h('hr');
    if (i.colors) return swatches(i);
    const b = pick(i);
    b.append(i.label, ...(i.key ? [h('kbd', {}, i.key)] : []));
    return b;
  }));
  document.body.append(el);
  el.addEventListener('toggle', (e) => { if (e.newState === 'closed') { if (el.contains(document.activeElement)) opener?.focus(); el.remove(); } });
  el.addEventListener('keydown', (e) => {
    const list = [...el.querySelectorAll('button:enabled')];
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    list.at((list.indexOf(document.activeElement) + step) % list.length).focus();
  });
  el.showPopover();
  el.style.left = `${Math.max(8, Math.min(x, innerWidth - el.offsetWidth - 8))}px`;
  el.style.top = `${Math.max(8, Math.min(y, innerHeight - el.offsetHeight - 8))}px`;
  el.querySelector('button:enabled')?.focus({ focusVisible: false });
}

/**
 * Modal form. `build(finish)` returns the content. `submit()` returns the result, or undefined to stay open.
 * Resolves to null when cancelled.
 */
export function dialog({ title, build, ok = 'OK', cancel = 'Cancel', danger, submit = () => true }) {
  return new Promise((resolve) => {
    const finish = (value) => { el.close(); el.remove(); resolve(value); };
    const form = h('form', { method: 'dialog', novalidate: true, onsubmit: (e) => {
      e.preventDefault();
      const value = submit();
      if (value !== undefined) finish(value);
    } },
    h('h2', { class: 'md-headline-small' }, title),
    build?.(finish),
    h('div', { class: 'md-dialog-actions' },
      cancel && button(cancel, () => finish(null)),
      ok && h('button', { class: `md-button md-button--${danger ? 'outlined md-button--danger' : 'filled'}` }, ok)));
    const el = h('dialog', { class: 'md-dialog', oncancel: () => finish(null) }, form);
    document.body.append(el);
    el.showModal();
    // Enter should confirm right away: start in a text field, else on the main button.
    const first = el.querySelector('input[type="text"], input[type="number"]');
    if (first) first.select();
    else el.querySelector('.md-dialog-actions button:last-child').focus();
  });
}
export const confirm = (title, text, ok, danger = false) => dialog({ title, ok, danger, build: () => h('p', { class: 'md-body-medium md-muted' }, text) });

/**
 * Lets the user choose a folder by typing part of its path. Resolves to its id.
 * With `create` ("in Favorites bar"), it also offers a new folder named after the text: then it resolves to { create: name }.
 */
export function pickFolder(title, start = '', { create } = {}) {
  const folders = [...walk(store.nodes)].filter((n) => n.children).map((n) => ({ id: n.id, name: nameOf(n), path: pathText(store.nodes, n.id) }));
  let hits = folders;
  let typed = start.trim();
  return dialog({
    title,
    ok: 'Choose first match',
    submit: () => hits[0]?.id ?? (create && typed ? { create: typed } : undefined),
    build: (finish) => {
      const list = h('div', { class: 'picker' });
      const make = create && h('button', { type: 'button', class: 'md-button md-button--outlined', onclick: () => { if (typed) finish({ create: typed }); } });
      const show = (text) => {
        typed = text.trim();
        if (make) {
          make.disabled = !typed;
          make.textContent = typed ? `New folder “${typed}” ${create}` : 'Type a name to make a new folder';
        }
        const words = text.toLowerCase().split(/\s+/).filter(Boolean);
        hits = folders.filter((f) => words.every((w) => f.path.toLowerCase().includes(w)));
        // Names that match come before paths that match.
        if (words.length) hits.sort((a, b) => Number(words.every((w) => b.name.toLowerCase().includes(w))) - Number(words.every((w) => a.name.toLowerCase().includes(w))));
        list.replaceChildren(...hits.slice(0, 100).map((f) => h('button', { type: 'button', onclick: () => finish(f.id) },
          h('span', { class: 'md-title-small md-truncate' }, f.name), h('span', { class: 'md-body-small md-muted md-truncate' }, f.path))));
        if (!hits.length) list.append(h('p', { class: 'empty' }, 'No folder matches.'));
      };
      show(start);
      return h('div', { class: 'stack' }, h('input', { type: 'text', class: 'md-input', placeholder: 'Type a folder name', 'aria-label': 'Folder name', value: start, oninput: (e) => show(e.target.value) }), list, make);
    },
  });
}

export function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  h('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
