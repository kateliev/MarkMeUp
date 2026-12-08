// Reads and writes bookmark files. No DOM, so the tests can use it.
// Between formats everything is a list of items:
//   { title, url?, children?, added?, used?, tags?: [..], note?, keyword?, role?: 'toolbar' | 'menu' | 'other' | 'mobile' }

/** `save: true` means the format keeps folders, order and details, so a file can be saved back to it. */
export const FORMATS = {
  html: { label: 'HTML bookmarks file', hint: 'Every browser can import it', ext: 'html', type: 'text/html', save: true, write: toHtml },
  firefox: { label: 'Firefox backup', hint: 'Restoring it in Firefox replaces all bookmarks there', ext: 'json', type: 'application/json', save: true, write: toFirefox },
  json: { label: 'MarkMeUp JSON', hint: 'Keeps everything this app knows', ext: 'json', type: 'application/json', save: true, write: toJson },
  csv: { label: 'CSV table', hint: 'For Excel, Raindrop.io and similar. No empty folders', ext: 'csv', type: 'text/csv', write: toCsv },
  markdown: { label: 'Markdown list', hint: 'For notes, for example Obsidian', ext: 'md', type: 'text/markdown', write: toMarkdown },
  chromium: { label: 'Browser Bookmarks file' },
  links: { label: 'List of links' },
};
export const ACCEPT = '.html,.htm,.json,.jsonlz4,.csv,.txt,.md,.bak,Bookmarks';

/** Takes the file's bytes. Returns { format, items, lost }, where lost counts separators we cannot keep. */
export function readBookmarks(bytes) {
  const packed = new TextDecoder('latin1').decode(bytes.subarray(0, 8)) === 'mozLz40\0';
  const result = readText(new TextDecoder().decode(packed ? unLz4(bytes) : bytes));
  return { ...result, items: tidy(result.items), ...(packed && { format: 'firefox-lz4' }) };
}
/** Files come from anywhere: keep only well-formed items and the fields we know. */
function tidy(items) {
  const text = (v) => (typeof v === 'string' && v ? v : undefined);
  return (Array.isArray(items) ? items : []).flatMap((n) => {
    if (!n || (!Array.isArray(n.children) && !URL.canParse(n.url))) return [];
    const tags = Array.isArray(n.tags) ? n.tags.filter(text) : [];
    const out = { title: text(n.title) || '', added: Number(n.added) || 0, used: Number(n.used) || 0 };
    if (n.children) out.children = tidy(n.children);
    else out.url = String(n.url);
    if (tags.length) out.tags = tags;
    for (const key of ['note', 'keyword', 'role']) if (text(n[key])) out[key] = n[key];
    return [out];
  });
}
function readText(text) {
  if (/^\s*\{/.test(text)) {
    let data;
    try { data = JSON.parse(text); } catch { throw new Error('This JSON file is damaged.'); }
    if (data.app === 'bookmark-manager') return { format: 'json', items: data.items, lost: 0 };
    if (data.roots) return { format: 'chromium', items: fromChromium(data), lost: 0 };
    if (data.type === 'text/x-moz-place-container') return fromFirefox(data);
    if (Array.isArray(data['0']?.children)) return { format: 'json', items: toItems(data), lost: 0 };
    throw new Error('This JSON file does not contain bookmarks.');
  }
  if (/<DL|NETSCAPE-Bookmark/i.test(text)) return fromHtml(text);
  if (/(^|[,;"])(url|link|address)("|[,;]|$)/i.test(text.replace(/^\ufeff/, '').split(/\r?\n/, 1)[0])) return { format: 'csv', items: fromCsv(text), lost: 0 };
  return { format: 'links', items: fromLinks(text), lost: 0 };
}

/** Working copy -> items. */
export function toItems(nodes, id = '0') {
  return nodes[id].children.map((c) => {
    const { id: _id, parent: _parent, children, ...rest } = nodes[c];
    return children ? { ...rest, children: toItems(nodes, c) } : rest;
  });
}
export const countItems = (items) => items.reduce((n, i) => n + (i.children ? countItems(i.children) : 1), 0);

// ---------- HTML ----------
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const point = (n) => (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '');
const unescape = (s) => s.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) => (name ? NAMED[name.toLowerCase()] ?? all : point(hex ? parseInt(hex, 16) : Number(dec))));
const escape = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ROLE_ATTR = { toolbar: 'PERSONAL_TOOLBAR_FOLDER', other: 'UNFILED_BOOKMARKS_FOLDER' };

function fromHtml(text) {
  const root = { children: [] };
  const stack = [root];
  let folder = null; // the last <H3>, waiting for its <DL>
  let last = null;
  let lost = 0;
  const token = /<h3([^>]*)>([\s\S]*?)<\/h3>|<a\s([^>]*)>([\s\S]*?)<\/a>|<dd>([^<]*)|<(hr)\b[^>]*>|<(dl)\b[^>]*>|<\/(dl)>/gi;
  const strip = (s) => unescape(s.replace(/<[^>]*>/g, '')).trim();
  for (const m of text.matchAll(token)) {
    const attrs = {};
    for (const a of (m[1] || m[3] || '').matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) attrs[a[1].toUpperCase()] = unescape(a[2] ?? a[3] ?? a[4]);
    const time = (key) => (Number(attrs[key]) ? { [key === 'ADD_DATE' ? 'added' : 'used']: Number(attrs[key]) * 1000 } : {});
    if (m[2] !== undefined) {
      const role = Object.keys(ROLE_ATTR).find((r) => attrs[ROLE_ATTR[r]] === 'true');
      last = folder = { title: strip(m[2]), children: [], ...time('ADD_DATE'), ...(role && { role }) };
      stack.at(-1).children.push(folder);
    } else if (m[4] !== undefined) {
      folder = null;
      last = null;
      if (!URL.canParse(attrs.HREF)) continue;
      const tags = (attrs.TAGS || '').split(',').map((t) => t.trim()).filter(Boolean);
      last = { title: strip(m[4]), url: attrs.HREF, ...time('ADD_DATE'), ...time('LAST_VISIT'), ...(tags.length && { tags }), ...(attrs.SHORTCUTURL && { keyword: attrs.SHORTCUTURL }) };
      stack.at(-1).children.push(last);
    } else if (m[5] !== undefined) {
      if (last && strip(m[5])) last.note = strip(m[5]);
    } else if (m[6]) lost++;
    else if (m[7]) {
      stack.push(folder || stack.at(-1));
      folder = null;
    } else if (stack.length > 1) stack.pop();
  }
  return { format: 'html', items: root.children, lost };
}

function toHtml(items) {
  const seconds = (t) => Math.round((t || 0) / 1000);
  const line = (n, pad) => {
    const note = n.note ? `${pad}<DD>${escape(n.note)}\n` : '';
    if (!n.children) {
      const attrs = [`HREF="${escape(n.url)}"`, `ADD_DATE="${seconds(n.added)}"`, n.used && `LAST_VISIT="${seconds(n.used)}"`, n.keyword && `SHORTCUTURL="${escape(n.keyword)}"`, n.tags?.length && `TAGS="${escape(n.tags.join(','))}"`];
      return `${pad}<DT><A ${attrs.filter(Boolean).join(' ')}>${escape(n.title)}</A>\n${note}`;
    }
    const role = ROLE_ATTR[n.role] ? ` ${ROLE_ATTR[n.role]}="true"` : '';
    return `${pad}<DT><H3 ADD_DATE="${seconds(n.added)}"${role}>${escape(n.title)}</H3>\n${note}${pad}<DL><p>\n${n.children.map((c) => line(c, `${pad}    `)).join('')}${pad}</DL><p>\n`;
  };
  return `<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">\n<TITLE>Bookmarks</TITLE>\n<H1>Bookmarks</H1>\n<DL><p>\n${items.map((n) => line(n, '    ')).join('')}</DL><p>\n`;
}

// ---------- Firefox ----------
const MOZ_ROOTS = [
  ['menu', 'bookmarksMenuFolder', 'menu________', 'Bookmarks Menu', 'menu'],
  ['toolbar', 'toolbarFolder', 'toolbar_____', 'Bookmarks Toolbar', 'toolbar'],
  ['other', 'unfiledBookmarksFolder', 'unfiled_____', 'Other Bookmarks', 'unfiled'],
  ['mobile', 'mobileFolder', 'mobile______', 'Mobile Bookmarks', 'mobile'],
];

function fromFirefox(data) {
  let lost = 0;
  const read = (list) => (list || []).flatMap((n) => {
    if (n.type === 'text/x-moz-place-separator') { lost++; return []; }
    const item = { title: n.title || '', ...(n.dateAdded && { added: Math.round(n.dateAdded / 1000) }) };
    if (n.type === 'text/x-moz-place-container') {
      const root = MOZ_ROOTS.find((r) => r[1] === n.root);
      return [{ ...item, ...(root && { title: root[3], role: root[0] }), children: read(n.children) }];
    }
    if (!n.uri) return [];
    return [{ ...item, url: n.uri, ...(n.tags && { tags: n.tags.split(',') }), ...(n.keyword && { keyword: n.keyword }) }];
  });
  const items = read(data.children);
  // Firefox always lists all its top folders. Show only those in use.
  return { format: 'firefox', items: items.filter((i) => !i.role || i.children.length), lost };
}

function toFirefox(items) {
  const micro = (t) => (t || Date.now()) * 1000;
  let id = 10;
  const node = (n, index) => ({
    title: n.title, index, id: id++, dateAdded: micro(n.added), lastModified: micro(n.added),
    ...(n.children
      ? { typeCode: 2, type: 'text/x-moz-place-container', children: n.children.map(node) }
      : { typeCode: 1, type: 'text/x-moz-place', uri: n.url, ...(n.tags?.length && { tags: n.tags.join(',') }), ...(n.keyword && { keyword: n.keyword }) }),
  });
  const known = new Set(MOZ_ROOTS.map((r) => r[0]));
  const roots = MOZ_ROOTS.map(([role, root, guid, , title], index) => ({
    guid, title, index, id: index + 2, typeCode: 2, type: 'text/x-moz-place-container', root, dateAdded: micro(), lastModified: micro(),
    children: [...items.filter((i) => i.children && i.role === role).flatMap((i) => i.children), ...(role === 'menu' ? items.filter((i) => !i.children || !known.has(i.role)) : [])].map(node),
  }));
  return JSON.stringify({ guid: 'root________', title: '', index: 0, id: 1, typeCode: 2, type: 'text/x-moz-place-container', root: 'placesRoot', dateAdded: micro(), lastModified: micro(), children: roots });
}

/** Firefox's automatic backups: "mozLz40\0", the size, then one raw LZ4 block. */
function unLz4(bytes) {
  const damaged = () => new Error('This Firefox backup is damaged.');
  const size = new DataView(bytes.buffer, bytes.byteOffset).getUint32(8, true);
  if (size > 512e6) throw damaged();
  const out = new Uint8Array(size);
  let i = 12;
  let o = 0;
  const length = (base) => {
    let n = base;
    if (base === 15) for (let b = 255; b === 255;) { b = bytes[i++] ?? 0; n += b; }
    return n;
  };
  while (i < bytes.length) {
    const token = bytes[i++];
    const literals = length(token >> 4);
    if (i + literals > bytes.length || o + literals > size) throw damaged();
    out.set(bytes.subarray(i, i += literals), o);
    o += literals;
    if (i >= bytes.length) break;
    const offset = bytes[i] | (bytes[i + 1] << 8);
    i += 2;
    const match = length(token & 15) + 4;
    if (!offset || offset > o || o + match > size) throw damaged();
    for (const end = o + match; o < end; o++) out[o] = out[o - offset];
  }
  if (o !== size) throw damaged();
  return out;
}

// ---------- Chrome, Edge, Brave, Vivaldi, Opera ----------
const EPOCH = 11644473600000; // these browsers count microseconds from the year 1601
const CHROMIUM_ROLE = { bookmark_bar: 'toolbar', other: 'other', synced: 'mobile' };

function fromChromium(data) {
  const time = (t) => (Number(t) ? Math.round(Number(t) / 1000 - EPOCH) : 0);
  const read = (n) => ({ title: n.name, added: time(n.date_added), used: time(n.date_last_used), ...(n.type === 'folder' ? { children: (n.children || []).map(read) } : { url: n.url }) });
  return Object.entries(data.roots).filter(([, r]) => r?.children?.length).map(([key, r]) => ({ ...read(r), ...(CHROMIUM_ROLE[key] && { role: CHROMIUM_ROLE[key] }) }));
}

// ---------- own JSON ----------
function toJson(items) {
  return JSON.stringify({ app: 'bookmark-manager', version: 1, items }, null, 1);
}

// ---------- CSV ----------
const COLUMNS = {
  title: /^(title|name)$/i, url: /^(url|link|address)$/i, folder: /^(folder|collection|path)$/i, tags: /^tags?$/i, note: /^(note|description)$/i, added: /^(added|created|time_added|date)$/i,
};

function parseCsv(text) {
  const clean = text.replace(/^\ufeff/, '');
  const first = clean.split(/\r?\n/, 1)[0];
  const sep = first.split(';').length > first.split(',').length ? ';' : ',';
  const rows = [[]];
  let cell = '';
  let quoted = false;
  const endCell = () => { rows.at(-1).push(cell); cell = ''; };
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (clean[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === sep) endCell();
    else if (c === '\n') { endCell(); rows.push([]); } else if (c !== '\r') cell += c;
  }
  endCell();
  return rows.filter((r) => r.length > 1 || r[0]);
}

function fromCsv(text) {
  const [head, ...rows] = parseCsv(text);
  const at = Object.fromEntries(Object.entries(COLUMNS).map(([key, re]) => [key, head.findIndex((h) => re.test(h.trim()))]));
  const root = [];
  for (const row of rows) {
    const get = (key) => (row[at[key]] || '').trim().replace(/^'(?=[=+\-@])/, '');
    const url = get('url');
    if (!URL.canParse(url)) continue;
    let list = root;
    // "\/" is a slash that belongs to the folder name.
    for (const part of get('folder').split(/(?<!\\)\//).map((p) => p.replaceAll('\\/', '/').trim()).filter(Boolean)) {
      let folder = list.find((n) => n.children && n.title === part);
      if (!folder) list.push(folder = { title: part, children: [] });
      list = folder.children;
    }
    const raw = get('added');
    const added = /^\d+$/.test(raw) ? Number(raw) * (raw.length > 11 ? 1 : 1000) : Date.parse(raw);
    const tags = get('tags').split(/[,|]/).map((t) => t.trim()).filter(Boolean);
    list.push({ title: get('title') || url, url, ...(added && { added }), ...(tags.length && { tags }), ...(get('note') && { note: get('note') }) });
  }
  return root;
}

function toCsv(items) {
  // A leading = + - @ would run as a formula in Excel, so it gets an apostrophe.
  const cell = (v) => `"${String(v ?? '').replace(/^(?=[=+\-@])/, "'").replaceAll('"', '""')}"`;
  const rows = [];
  const visit = (list, path) => {
    for (const n of list) {
      if (n.children) visit(n.children, [...path, n.title.replaceAll('/', '\\/')]);
      else rows.push([n.title, n.url, path.join('/'), (n.tags || []).join(', '), n.note, n.added ? new Date(n.added).toISOString() : '']);
    }
  };
  visit(items, []);
  return `\ufeff${[['title', 'url', 'folder', 'tags', 'note', 'created'], ...rows].map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
}

// ---------- Markdown and plain links ----------
function toMarkdown(items) {
  const text = (s) => s.replace(/\s+/g, ' ').replace(/([\\[\]])/g, '\\$1');
  const line = (n, pad) => (n.children
    ? `${pad}- ${text(n.title)}\n${n.children.map((c) => line(c, `${pad}  `)).join('')}`
    : `${pad}- [${text(n.title || n.url)}](<${n.url.replace(/[<>]/g, encodeURIComponent)}>)\n`);
  return items.map((n) => line(n, '')).join('');
}

function fromLinks(text) {
  // [name](<address>), [name](address) with paired brackets inside, or a bare address
  const link = /\[((?:\\.|[^\]\\])*)\]\((?:<(https?:[^<>]+)>|(https?:(?:[^\s()]|\([^\s()]*\))+))\)|(https?:\/\/[^\s<>"]+)/gi;
  return [...text.matchAll(link)].map((m) => {
    const url = m[2] || m[3] || m[4];
    return { title: (m[1] || '').replace(/\\(.)/g, '$1') || url, url };
  });
}
