// Holds the working copy, undo history and autosave.
import { Draft } from '../core/model.js';

export async function api(method, path, body) {
  let res;
  try {
    res = await fetch(`/api/${path}`, {
      method,
      headers: { 'X-Bookmark-Manager': '1', 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
  } catch {
    throw new Error('The MarkMeUp server is not running. Start it with start.cmd.');
  }
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status });
  return data;
}

/** Small settings that live in this browser. */
export const prefs = {
  get(key, fallback) {
    try { return JSON.parse(localStorage.getItem(`bm:${key}`)) ?? fallback; } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(`bm:${key}`, JSON.stringify(value)); } catch { /* storage is full: the setting lasts for this visit only */ }
  },
};

const listeners = new Set();
let past = [];
let future = [];
let saveTimer = 0;
let saving = null;
let dirty = false;

export const store = {
  nodes: null,
  baseline: null,
  info: {},
  saveError: null,

  subscribe(fn) { listeners.add(fn); },
  emit() { for (const fn of listeners) fn(); },

  get isFile() { return this.info.doc?.kind === 'file'; },
  get docName() { return this.isFile ? this.info.doc.name : this.info.doc?.browserName; },

  async load() {
    const { baseline, work, rev, ...info } = await api('GET', 'state');
    // Share unchanged node objects, so that comparing the two trees is cheap.
    for (const id in work) if (baseline[id] && JSON.stringify(work[id]) === JSON.stringify(baseline[id])) work[id] = baseline[id];
    Object.assign(this, { baseline, nodes: work, rev, info, saveError: null });
    past = [];
    future = [];
    dirty = false;
    this.emit();
  },

  /** Runs `edit(draft)` as one undoable step. Return false from it to cancel. */
  change(label, edit) {
    const draft = new Draft(this.nodes);
    const result = edit(draft);
    if (result === false) return false;
    past.push({ label, nodes: this.nodes });
    if (past.length > 200) past.shift();
    future = [];
    this.set(draft.nodes);
    return result;
  },
  get canUndo() { return past.length > 0; },
  get canRedo() { return future.length > 0; },
  undo() { return this.step(past, future); },
  redo() { return this.step(future, past); },
  step(from, to) {
    const entry = from.pop();
    if (!entry) return null;
    to.push({ label: entry.label, nodes: this.nodes });
    this.set(entry.nodes);
    return entry.label;
  },

  set(nodes) {
    this.nodes = nodes;
    dirty = true;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => this.save(), 400);
    this.emit();
  },
  /** Writes pending edits to the server. One request at a time, so revisions stay in step. */
  async save() {
    clearTimeout(saveTimer);
    while (saving) await saving;
    if (!dirty || this.saveError?.status === 409) return;
    dirty = false;
    saving = api('PUT', 'work', { rev: this.rev, nodes: this.nodes })
      .then(({ rev }) => { this.rev = rev; this.saveError = null; }, (e) => { dirty = true; this.saveError = e; })
      .finally(() => { saving = null; });
    await saving;
    this.emit();
  },
  /** The open file now holds exactly `written`. Later edits stay pending. */
  async markSaved(doc, written) {
    await this.save();
    while (saving) await saving;
    saving = api('POST', 'saved', { rev: this.rev, doc, nodes: written }).finally(() => { saving = null; });
    const { rev } = await saving;
    Object.assign(this, { rev, baseline: written, info: { ...this.info, doc } });
    this.emit();
  },
  get hasUnsaved() { return dirty || !!saving; },

  /** Picks up changes made by the extension or another tab. */
  async sync() {
    if (this.hasUnsaved) return;
    const { rev } = await api('GET', 'rev');
    if (rev !== this.rev && !this.hasUnsaved) await this.load();
  },
};
