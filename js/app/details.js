// Second pane: edit the selected item, with an optional page preview below.
import { store, prefs, api } from './store.js';
import { h, button, siteIcon, count, nameOf } from './ui.js';
import * as actions from './actions.js';
import { openLink } from './browser.js';
import { pathText, isFixed, walk, countLinks } from '../core/model.js';
import { cleanInput, isWeb, looseKey, siteOf } from '../core/urls.js';

const date = (t) => (t ? new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : 'Never');
const field = (label, value, disabled) => h('label', { class: 'md-field' }, label, h('input', { type: 'text', class: 'md-input', value, disabled }));

const metaCache = new Map();
let previewTimer = 0;

function preview(node) {
  const box = h('div', { class: 'preview', 'aria-live': 'polite' }, h('p', { class: 'md-muted' }, 'Loading the page…'));
  clearTimeout(previewTimer);
  previewTimer = setTimeout(async () => {
    if (!metaCache.has(node.url)) metaCache.set(node.url, await api('POST', 'meta', { url: node.url }).catch((e) => ({ error: e.message })));
    if (!box.isConnected) return;
    const meta = metaCache.get(node.url);
    if (meta.error) { box.replaceChildren(h('p', { class: 'md-error-text' }, `No preview. ${meta.error}.`)); return; }
    // The page runs sandboxed: it cannot navigate this tab or open windows.
    const frame = meta.frameable && h('iframe', { class: 'preview-frame', title: `Preview of ${nameOf(node)}`, sandbox: 'allow-scripts allow-same-origin', referrerpolicy: 'no-referrer', src: meta.url });
    box.replaceChildren(...[
      !frame && meta.image && h('img', { class: 'preview-image', alt: '', referrerpolicy: 'no-referrer', src: meta.image, onerror: (e) => e.target.remove() }),
      meta.title && h('p', { class: 'md-title-medium' }, meta.title),
      meta.description && h('p', { class: 'md-muted' }, meta.description),
      meta.status >= 400 && h('p', { class: 'md-error-text' }, `The site answered with error ${meta.status}.`),
      frame || h('p', { class: 'md-body-small md-muted' }, 'This site does not allow itself to be shown inside another page.'),
    ].filter(Boolean));
  }, 300);
  return box;
}

function single(node, app) {
  const fixed = isFixed(store.nodes, node.id);
  const name = field('Name', node.title, fixed);
  const address = node.url !== undefined && field('Address', node.url);
  // Browsers have no place for these, bookmark files do.
  const tags = node.url !== undefined && store.isFile && field('Tags, separated by commas', (node.tags || []).join(', '));
  const note = node.url !== undefined && store.isFile && field('Note', node.note || '');
  const error = h('p', { class: 'md-error-text', role: 'alert' });
  const save = h('button', { class: 'md-button md-button--filled', disabled: true }, 'Save');
  const key = node.url && looseKey(node.url);
  const twins = key ? [...walk(store.nodes)].filter((n) => n.id !== node.id && n.url && looseKey(n.url) === key) : [];
  const on = prefs.get('preview', false);

  const form = h('form', { class: 'stack', novalidate: true, oninput: () => { save.disabled = false; }, onsubmit: (e) => {
    e.preventDefault();
    const change = { title: name.lastChild.value.trim() };
    if (address) {
      const typed = address.lastChild.value.trim();
      change.url = typed === node.url ? node.url : cleanInput(typed);
      if (!change.url) { error.textContent = 'Enter a full web address, for example https://example.com.'; return; }
    }
    if (tags) change.tags = tags.lastChild.value.split(',').map((t) => t.trim()).filter(Boolean);
    if (note) change.note = note.lastChild.value.trim();
    actions.act(`Saved “${change.title || nameOf(node)}”`, (d) => d.patch(node.id, change));
  } }, name, address, tags, note, error,
  h('div', { class: 'row' }, save,
    node.url && button('Open in new tab', () => openLink(node.url), 'outlined'),
    !fixed && button('Move to…', () => actions.moveTo([node.id])),
    !fixed && button('Delete', () => actions.remove([node.id]), 'text md-button--danger')));

  const facts = [['Folder', pathText(store.nodes, node.parent)], ['Added', date(node.added)]];
  if (node.url) facts.push(['Last opened', date(node.used)]);
  else facts.push(['Contains', count(countLinks(store.nodes, node.id), 'bookmark')]);

  return [
    h('div', { class: 'row nowrap' }, siteIcon(node), h('h2', { class: 'md-title-large md-truncate' }, nameOf(node))),
    form,
    h('dl', { class: 'facts' }, facts.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
    twins.length > 0 && h('section', { class: 'md-card' }, h('h3', { class: 'md-title-small' }, 'Also saved in'),
      twins.map((n) => h('div', { class: 'entry' }, h('button', { type: 'button', class: 'entry-text', onclick: () => app.reveal(n.id) },
        h('span', { class: 'md-title-small md-truncate' }, pathText(store.nodes, n.parent)), h('span', { class: 'md-body-small md-muted md-truncate' }, nameOf(n)))))),
    isWeb(node.url) && h('label', { class: 'md-check' }, h('input', { type: 'checkbox', checked: on, onchange: (e) => { prefs.set('preview', e.target.checked); app.refresh(); } }), 'Preview the page'),
    isWeb(node.url) && on && preview(node),
  ];
}

function many(ids) {
  const find = field('Find in names', '');
  const replace = field('Replace with', '');
  const movable = ids.filter((id) => !isFixed(store.nodes, id));
  return [
    h('h2', { class: 'md-title-large' }, `${ids.length} items selected`),
    h('div', { class: 'row' },
      button('Move to…', () => actions.moveTo(movable), 'tonal'),
      button('Copy to…', () => actions.copyTo(ids), 'tonal'),
      button('Delete', () => actions.remove(movable), 'outlined md-button--danger')),
    h('form', { class: 'md-card stack', onsubmit: (e) => {
      e.preventDefault();
      const text = find.lastChild.value;
      const hits = movable.filter((id) => text && store.nodes[id].title.includes(text));
      if (hits.length) actions.act(`Renamed ${count(hits.length, 'item')}`, (d) => { for (const id of hits) d.patch(id, { title: d.nodes[id].title.replaceAll(text, replace.lastChild.value).trim() }); });
    } }, h('h3', { class: 'md-title-small' }, 'Rename together'), find, replace,
    h('div', { class: 'row' }, h('button', { class: 'md-button md-button--tonal' }, 'Replace in names'),
      button('Use site names', () => {
        const links = movable.filter((id) => store.nodes[id].url);
        if (links.length) actions.act(`Renamed ${count(links.length, 'item')}`, (d) => { for (const id of links) d.patch(id, { title: siteOf(d.nodes[id].url) }); });
      }))),
  ];
}

export function detailsView(app) {
  const ids = app.selection();
  const tool = h('div', { class: 'tool' });
  if (!ids.length) tool.append(h('p', { class: 'empty' }, 'Select a bookmark or folder to edit it here.'));
  else tool.append(...(ids.length === 1 ? single(store.nodes[ids[0]], app) : many(ids)).filter(Boolean));
  return tool;
}

