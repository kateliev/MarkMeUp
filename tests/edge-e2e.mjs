// End-to-end check with a real, throwaway Edge profile. Your own profile is only read.
//   node tests/edge-e2e.mjs
// Close MarkMeUp first: the test needs port 8777.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Draft, walk } from '../js/core/model.js';
import { sortFolder } from '../js/core/sort.js';
import { findDuplicates, emptyFolders } from '../js/core/dupes.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EDGE_EXE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'].find((f) => fs.existsSync(f));
const REAL = process.env.BM_EDGE || path.join(process.env.LOCALAPPDATA || '', 'Microsoft/Edge/User Data');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-e2e-'));
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

fs.mkdirSync(path.join(TMP, 'edge/Default'), { recursive: true });
const seed = JSON.parse(fs.readFileSync(path.join(REAL, 'Default/Bookmarks'), 'utf8'));
delete seed.sync_metadata; // the throwaway profile is signed out
fs.writeFileSync(path.join(TMP, 'edge/Default/Bookmarks'), JSON.stringify(seed));

const edge = spawn(EDGE_EXE, [`--user-data-dir=${path.join(TMP, 'edge')}`, '--headless=new', '--no-first-run', '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
let server;
let buffer = '';
let seq = 0;
const waiting = new Map();
edge.stdio[4].on('data', (d) => {
  buffer += d;
  const parts = buffer.split('\0');
  buffer = parts.pop();
  for (const p of parts) {
    const m = JSON.parse(p);
    if (!waiting.has(m.id)) continue;
    if (m.error) waiting.get(m.id).reject(new Error(m.error.message)); else waiting.get(m.id).resolve(m.result);
    waiting.delete(m.id);
  }
});
const cdp = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  waiting.set(++seq, { resolve, reject });
  edge.stdio[3].write(`${JSON.stringify({ id: seq, method, params, sessionId })}\0`);
});
async function openPage(url) {
  const { targetId } = await cdp('Target.createTarget', { url });
  const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
  return async (expression) => {
    const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
}
async function until(check, what, seconds = 180) {
  for (let i = 0; i < seconds * 4; i++) {
    const value = await Promise.resolve(check()).catch(() => null);
    if (value) return value;
    await sleep(250);
  }
  throw new Error(`Timed out: ${what}`);
}
const api = async (method, route, body) => {
  const r = await fetch(`http://127.0.0.1:8777/api/${route}`, { method, headers: { 'X-Bookmark-Manager': '1' }, body: body && JSON.stringify(body) });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error);
  return data;
};
const shape = (nodes, id = '0') => nodes[id].children.map((c) => (nodes[c].children ? { [`${nodes[c].title}`]: shape(nodes, c) } : [nodes[c].title, nodes[c].url]));

async function applyInEdge(id) {
  const page = await openPage(`chrome-extension://${id}/apply.html`);
  await until(() => page("!document.getElementById('apply').hidden || document.body.dataset.failed"), 'review page');
  console.log('  review:', await page("document.getElementById('status').textContent + ' | ' + document.getElementById('counts').innerText.replace(/\\s+/g, ' ')"));
  const start = Date.now();
  await page("document.getElementById('apply').click()");
  await until(() => page('document.body.dataset.done || document.body.dataset.failed'), 'apply');
  console.log('  result:', await page("document.getElementById('status').textContent"), `${((Date.now() - start) / 1000).toFixed(1)} s`);
  assert.equal(await page('document.body.dataset.done'), 'true');
  return page;
}

try {
  const { id } = await cdp('Extensions.loadUnpacked', { path: path.join(ROOT, 'extension') });
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server.mjs')], { env: { ...process.env, BM_EDGE: path.join(TMP, 'edge'), BM_DATA: path.join(TMP, 'data') }, stdio: 'inherit' });
  const state = await until(() => api('GET', 'state'), 'server', 20);
  assert.equal(path.resolve(state.dataDir), path.resolve(TMP, 'data'), 'another MarkMeUp is running on port 8777');

  console.log('1. Sort everything, merge duplicates, delete empty folders, add a folder');
  const d = new Draft(state.work);
  sortFolder(d, '0', { by: 'domain', folders: 'first', deep: true });
  for (const g of findDuplicates(d.nodes)) d.remove(g.items.slice(1).map((i) => i.node.id));
  d.remove(emptyFolders(d.nodes).map((n) => n.id));
  const folder = d.insert('1', 0, { title: 'E2E' });
  d.insert(folder, 0, { title: 'Пример', url: 'https://example.com/' });
  d.move(d.nodes['1'].children.slice(-2), folder, 0);
  await api('PUT', 'work', { rev: state.rev, nodes: d.nodes });
  await applyInEdge(id);
  let now = await api('GET', 'state');
  assert.deepEqual(shape(now.baseline), shape(d.nodes), 'Edge matches the working copy exactly');

  console.log('2. Put the original back from the backup');
  const { adopt } = await import('../js/core/model.js');
  const before = (await api('GET', 'backups')).find((b) => b.kind === 'before-apply');
  const { nodes } = await api('POST', 'backups/read', { name: before.name });
  await api('PUT', 'work', { rev: now.rev, nodes: adopt(nodes, now.baseline) });
  const page = await applyInEdge(id);
  now = await api('GET', 'state');
  assert.deepEqual(shape(now.baseline), shape(state.baseline), 'the original tree is back');

  console.log('3. The app page sees the bridge');
  const appPage = await openPage('http://127.0.0.1:8777/');
  await until(() => appPage('document.documentElement.dataset.bridge'), 'content script', 10);
  await page('1');
  console.log('4. The extension can supply the copy itself');
  const copier = await openPage(`chrome-extension://${id}/apply.html`);
  await sleep(1500);
  await copier("document.getElementById('copy').click()");
  await until(() => copier("document.getElementById('copy').dataset.sure"), 'second question', 10);
  await copier("document.getElementById('copy').click()");
  await until(() => copier('document.body.dataset.copied'), 'copy', 20);
  const copied = await api('GET', 'state');
  assert.deepEqual(shape(copied.work), shape(now.baseline));
  console.log('  top folders:', copied.work['0'].children.map((c) => copied.work[c].title).join(', '), '| browser:', copied.doc.browserName);
  console.log(`PASS with ${[...walk(now.baseline)].length} favorites and folders`);
} catch (e) {
  console.error('FAIL', e.message.slice(0, 600));
  process.exitCode = 1;
} finally {
  server?.kill();
  await Promise.race([cdp('Browser.close').catch(() => {}), sleep(3000)]);
  await sleep(1500);
  fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  process.exit();
}
