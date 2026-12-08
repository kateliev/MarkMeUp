// MarkMeUp local server. No dependencies, Node 22.13 or newer.
// It only READS browser profiles. Everything it writes goes to DATA, outside git.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { fromEdgeFile, fromItems } from './js/core/model.js';
import { checkLink, pageMeta } from './server-links.mjs';

const APP = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.BM_PORT || 8777);
const HOME = os.homedir();
const WIN = process.platform === 'win32';
const MAC = process.platform === 'darwin';
const LOCAL = process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local');

// Where each browser keeps its profiles: Windows, macOS, Linux.
const at = (win, mac, linux) => path.join(...(WIN ? [LOCAL, win] : MAC ? [HOME, 'Library/Application Support', mac] : [HOME, '.config', linux]));
const BROWSERS = {
  edge: { name: 'Edge', dir: process.env.BM_EDGE || at('Microsoft/Edge/User Data', 'Microsoft Edge', 'microsoft-edge') },
  chrome: { name: 'Chrome', dir: at('Google/Chrome/User Data', 'Google/Chrome', 'google-chrome') },
  brave: { name: 'Brave', dir: at('BraveSoftware/Brave-Browser/User Data', 'BraveSoftware/Brave-Browser', 'BraveSoftware/Brave-Browser') },
  vivaldi: { name: 'Vivaldi', dir: at('Vivaldi/User Data', 'Vivaldi', 'vivaldi') },
};
const DATA = path.resolve(process.env.BM_DATA || (WIN ? path.join(LOCAL, 'BookmarkManager')
  : MAC ? path.join(HOME, 'Library', 'Application Support', 'BookmarkManager')
  : path.join(HOME, '.local', 'share', 'bookmark-manager')));
const BACKUPS = path.join(DATA, 'backups');
const STATE = path.join(DATA, 'state.json');
const ICONS = path.join(DATA, 'favicons.sqlite');
const KEEP_BACKUPS = 60;

// Bookmarks are private: never keep them where a commit could pick them up.
for (let dir = DATA; ; dir = path.dirname(dir)) {
  if (fs.existsSync(path.join(dir, '.git'))) {
    console.error(`Refusing to start: the data folder ${DATA} is inside the git repository ${dir}.`);
    process.exit(1);
  }
  if (dir === path.dirname(dir)) break;
}
fs.mkdirSync(BACKUPS, { recursive: true });

// ---------- state ----------
let state = null; // { rev, doc, takenAt, baseline, work }. doc says what is open: a browser or a file

function writeJson(file, value) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value));
  fs.renameSync(tmp, file);
}
const saveState = () => writeJson(STATE, state);
const backupFiles = () => fs.readdirSync(BACKUPS).filter((f) => f.endsWith('.json')).sort();

function backup(kind, nodes) {
  const name = `${new Date().toISOString().replace(/[:.]/g, '-')}--${kind}.json`;
  writeJson(path.join(BACKUPS, name), { kind, at: Date.now(), nodes });
  for (const old of backupFiles().slice(0, -KEEP_BACKUPS)) fs.rmSync(path.join(BACKUPS, old));
  return name;
}

/** Browser profiles whose bookmarks can be read from disk. */
function sources() {
  return Object.entries(BROWSERS).flatMap(([browser, { name: browserName, dir }]) => {
    if (!fs.existsSync(dir)) return [];
    let names = {};
    try { names = JSON.parse(fs.readFileSync(path.join(dir, 'Local State'), 'utf8')).profile.info_cache; } catch { /* optional */ }
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => {
      if (!d.isDirectory() || d.name === 'Guest Profile' || !fs.existsSync(path.join(dir, d.name, 'Bookmarks'))) return false;
      // Account bookmarks live in other files, so this one is incomplete: only the extension sees them all.
      return !fs.readdirSync(path.join(dir, d.name)).some((f) => /^(Encrypted)?AccountBookmarks/.test(f));
    }).map((d) => ({ browser, browserName, profile: d.name, name: names[d.name]?.name || d.name }));
  });
}

/** Replaces what is open. The old working copy goes to the backups. */
function open(doc, nodes, kind) {
  if (state) backup('before-refresh', state.work);
  backup(kind, nodes);
  state = { rev: (state?.rev || 0) + 1, doc, takenAt: Date.now(), baseline: nodes, work: nodes };
  saveState();
  return { rev: state.rev };
}

function snapshot(wanted) {
  const list = sources();
  const source = wanted ? list.find((s) => s.browser === wanted.browser && s.profile === wanted.profile) : list.find((s) => s.profile === 'Default') || list[0];
  if (!source) throw new HttpError(404, 'That browser profile has no readable bookmarks file');
  const dir = path.join(BROWSERS[source.browser].dir, source.profile);
  const result = open({ kind: 'browser', ...source }, fromEdgeFile(JSON.parse(fs.readFileSync(path.join(dir, 'Bookmarks'), 'utf8'))), 'browser-copy');
  copyIcons(dir);
  return result;
}

// ---------- site icons, from a private copy of Edge's own cache ----------
let iconDb = null;
let iconHosts = new Map();
let iconsReady = Promise.resolve();

function closeIcons() {
  iconDb?.close();
  iconDb = null;
  iconHosts = new Map();
}
async function openIcons() {
  closeIcons();
  if (!fs.existsSync(ICONS)) return;
  const { DatabaseSync } = await import('node:sqlite');
  iconDb = new DatabaseSync(ICONS, { readOnly: true });
  for (const row of iconDb.prepare('SELECT page_url, icon_id FROM icon_mapping').all()) {
    const host = URL.canParse(row.page_url) && new URL(row.page_url).host;
    if (host && !iconHosts.has(host)) iconHosts.set(host, row.icon_id);
  }
}
const iconTrouble = (e) => console.warn('Site icons are unavailable:', e.message);

function copyIcons(profileDir) {
  iconsReady = iconsReady.then(async () => {
    closeIcons();
    fs.copyFileSync(path.join(profileDir, 'Favicons'), ICONS);
    await openIcons();
  }).catch(iconTrouble);
}
function iconFor(host) {
  const id = iconHosts.get(host);
  if (!iconDb || id === undefined) return null;
  const row = iconDb.prepare(
    'SELECT image_data FROM favicon_bitmaps WHERE icon_id = ? AND length(image_data) > 0 ORDER BY abs(width - 32) LIMIT 1').get(id);
  return row ? Buffer.from(row.image_data) : null;
}

// ---------- HTTP ----------
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
const CSP = "default-src 'self'; img-src 'self' data: http: https:; frame-src http: https:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
const PUBLIC = /^\/(index\.html|css\/[\w-]+\.css|js\/(core|app)\/[\w-]+\.js|icons\/[\w-]+\.svg)$/;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function send(res, status, body, type = 'application/json; charset=utf-8', extra = {}) {
  res.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    ...extra,
  });
  res.end(body);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 64e6) throw new HttpError(413, 'Request is too large');
    chunks.push(c);
  }
  try { return chunks.length ? JSON.parse(Buffer.concat(chunks)) : {}; } catch { throw new HttpError(400, 'Invalid JSON'); }
}

function requireNodes(nodes) {
  if (!nodes || typeof nodes !== 'object' || !Array.isArray(nodes['0']?.children)) throw new HttpError(400, 'Not a bookmark tree');
  return nodes;
}
const fileDoc = ({ name, format, lost }) => ({ kind: 'file', name: String(name || 'Untitled'), format: String(format || 'html'), lost: Number(lost) || 0 });
function requireRev(rev) {
  if (rev !== state.rev) throw new HttpError(409, 'The working copy changed somewhere else');
}

const routes = {
  'GET /api/state': () => ({ ...state, sources: sources(), dataDir: DATA, extensionDir: path.join(APP, 'extension') }),
  'GET /api/rev': () => ({ rev: state.rev }),
  'GET /api/icons': async () => { await iconsReady; return [...iconHosts.keys()]; },
  'POST /api/snapshot': ({ browser, profile }) => snapshot({ browser, profile }),
  'POST /api/open': ({ doc, nodes }) => {
    requireNodes(nodes);
    return doc?.kind === 'file' ? open(fileDoc(doc), nodes, 'opened-file')
      : open({ kind: 'browser', browserName: String(doc?.browserName || 'Browser').slice(0, 40) }, nodes, 'browser-copy');
  },
  // The app wrote `nodes` to its file: from here on that is the starting point.
  'POST /api/saved': ({ rev, doc, nodes }) => {
    requireRev(rev);
    requireNodes(nodes);
    state = { ...state, rev: state.rev + 1, doc: fileDoc(doc), takenAt: Date.now(), baseline: nodes };
    saveState();
    return { rev: state.rev };
  },
  'PUT /api/work': ({ rev, nodes }) => {
    requireRev(rev);
    state.work = requireNodes(nodes);
    state.rev += 1;
    saveState();
    return { rev: state.rev };
  },
  'GET /api/backups': () => backupFiles().reverse()
    .map((name) => ({ name, kind: name.split('--')[1].replace('.json', ''), at: fs.statSync(path.join(BACKUPS, name)).mtimeMs })),
  'POST /api/backups/read': ({ name }) => {
    if (!backupFiles().includes(name)) throw new HttpError(404, 'That backup no longer exists');
    return JSON.parse(fs.readFileSync(path.join(BACKUPS, name), 'utf8'));
  },
  'POST /api/check': ({ url }) => checkLink(url),
  'POST /api/meta': ({ url }) => pageMeta(url),
  // Used by the Edge extension:
  'GET /api/plan': () => {
    if (state.doc.kind !== 'browser') throw new HttpError(400, `MarkMeUp has the file “${state.doc.name}” open, so there is nothing to apply here.`);
    return { rev: state.rev, baseline: state.baseline, work: state.work, browserName: state.doc.browserName };
  },
  'POST /api/before-apply': ({ rev, live }) => {
    requireRev(rev);
    return { name: backup('before-apply', requireNodes(live)) };
  },
  'POST /api/applied': ({ rev, live, work }) => {
    if (state.doc.kind !== 'browser') throw new HttpError(409, 'Another collection was opened meanwhile');
    requireNodes(live);
    requireNodes(work);
    if (rev !== state.rev) backup('edited-during-apply', state.work);
    state = { ...state, rev: state.rev + 1, takenAt: Date.now(), baseline: live, work };
    saveState();
    return { rev: state.rev };
  },
};

const server = http.createServer(async (req, res) => {
  try {
    // Loopback host names only, so a hostile site cannot reach us by DNS rebinding.
    if (![`127.0.0.1:${PORT}`, `localhost:${PORT}`].includes(req.headers.host)) throw new HttpError(403, 'Wrong host');
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);

    if (url.pathname === '/api/icon') {
      // An <img> cannot send our header, so check where the request came from.
      if (req.headers['sec-fetch-site'] !== 'same-origin') throw new HttpError(403, 'Forbidden');
      const icon = iconFor(url.searchParams.get('host'));
      if (!icon) throw new HttpError(404, 'No icon');
      return send(res, 200, icon, 'image/png', { 'Cache-Control': 'private, max-age=86400' });
    }
    if (url.pathname.startsWith('/api/')) {
      // Other sites cannot add this header: we never answer a CORS preflight.
      if (req.headers['x-bookmark-manager'] !== '1') throw new HttpError(403, 'Forbidden');
      const route = routes[`${req.method} ${url.pathname}`];
      if (!route) throw new HttpError(404, 'Unknown request');
      return send(res, 200, JSON.stringify(await route(req.method === 'GET' ? {} : await readBody(req))));
    }

    const file = url.pathname === '/' ? '/index.html' : url.pathname;
    const full = path.join(APP, file);
    if (req.method !== 'GET' || !PUBLIC.test(file) || !fs.existsSync(full)) throw new HttpError(404, 'Not found');
    return send(res, 200, fs.readFileSync(full), `${TYPES[path.extname(full)]}; charset=utf-8`, { 'Content-Security-Policy': CSP });
  } catch (e) {
    if (!e.status) console.error(e);
    return send(res, e.status || 500, JSON.stringify({ error: e.message }));
  }
});

const wantsOpen = process.argv.includes('--open');
function openBrowser() {
  const url = `http://127.0.0.1:${PORT}/`;
  if (WIN) spawn('cmd', ['/c', 'start', '', `microsoft-edge:${url}`], { detached: true, stdio: 'ignore' }).unref();
  else if (MAC) spawn('open', ['-a', 'Microsoft Edge', url], { detached: true, stdio: 'ignore' }).unref();
}

server.on('error', (e) => {
  if (e.code !== 'EADDRINUSE') throw e;
  console.error(`Port ${PORT} is busy. MarkMeUp is probably running already.`);
  if (wantsOpen) openBrowser();
  process.exitCode = 1;
});
server.listen(PORT, '127.0.0.1', () => {
  if (fs.existsSync(STATE)) {
    state = JSON.parse(fs.readFileSync(STATE, 'utf8'));
    state.doc ??= { kind: 'browser', browser: 'edge', browserName: 'Edge', profile: state.profile.id, name: state.profile.name };
    iconsReady = openIcons().catch(iconTrouble);
  } else if (sources().length) snapshot();
  else open(fileDoc({ name: 'New collection' }), fromItems([], 'New collection'), 'opened-file');
  console.log(`MarkMeUp: http://127.0.0.1:${PORT}/\nPrivate data:     ${DATA}\nPress Ctrl+C to stop.`);
  if (wantsOpen) openBrowser();
});
