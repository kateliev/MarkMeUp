// Outgoing requests: link checking and page previews. They run only when the user asks.
import dns from 'node:dns/promises';
import net from 'node:net';

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
  'Accept-Language': 'en,bg;q=0.8',
};

const privateNet = new net.BlockList();
for (const [ip, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16]]) privateNet.addSubnet(ip, bits);
for (const [ip, bits] of [['::', 127], ['fc00::', 7], ['fe80::', 10]]) privateNet.addSubnet(ip, bits, 'ipv6');

// Routers, NAS boxes and dev servers are never contacted: a plain GET can trigger something there.
async function isPrivate(hostname) {
  const list = await dns.lookup(hostname.replace(/^\[|\]$/g, ''), { all: true });
  return list.some((a) => privateNet.check(a.address, a.family === 6 ? 'ipv6' : 'ipv4'));
}

async function follow(start) {
  let url = start;
  let permanent = true;
  const signal = AbortSignal.timeout(15000);
  for (let hop = 0; hop < 8; hop++) {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return { skip: 'Not a web address' };
    if (await isPrivate(u.hostname)) return { skip: 'Address on your own network' };
    const res = await fetch(url, { redirect: 'manual', headers: HEADERS, signal });
    const next = res.headers.get('location');
    if (res.status < 300 || res.status >= 400 || !next) return { res, url, permanent };
    if (![301, 308].includes(res.status)) permanent = false;
    await res.body?.cancel();
    url = new URL(next, url).href;
  }
  throw Object.assign(new Error('Too many redirects'), { code: 'TOO_MANY_REDIRECTS' });
}

async function explain(e) {
  const code = e.cause?.code || e.code;
  if (code === 'ENOTFOUND') {
    // Without internet every site looks gone, so make sure name lookup works at all.
    const online = await dns.lookup('example.com').then(() => true, () => false);
    return online ? { state: 'dead', note: 'Site no longer exists (no DNS record)' } : { state: 'unsure', note: 'No internet connection' };
  }
  if (e.name === 'TimeoutError') return { state: 'unsure', note: 'No answer in 15 seconds' };
  return { state: 'unsure', note: `Could not connect${code ? ` (${code})` : ''}` };
}

const bare = (url) => url.replace(/#.*$/, '');

/** state: ok | moved | dead | unsure | skipped */
export async function checkLink(url) {
  try {
    const r = await follow(url);
    if (r.skip) return { state: 'skipped', note: r.skip };
    const { status } = r.res;
    await r.res.body?.cancel();
    if (status === 404 || status === 410) return { state: 'dead', note: `Page not found (${status})` };
    if (status >= 400) return { state: 'unsure', note: `The site answered ${status}` };
    if (bare(r.url) === bare(url)) return { state: 'ok', note: 'Works' };
    if (new URL(url).pathname.length > 1 && new URL(r.url).pathname === '/') return { state: 'unsure', note: 'Now redirects to a home page' };
    if (!r.permanent) return { state: 'ok', note: 'Works' };
    return { state: 'moved', note: 'Moved permanently', target: r.url + (r.url.includes('#') ? '' : new URL(url).hash) };
  } catch (e) {
    return explain(e);
  }
}

async function readSome(res, limit = 400000) {
  const chunks = [];
  let size = 0;
  for await (const c of res.body) {
    chunks.push(c);
    size += c.length;
    if (size > limit) break;
  }
  return Buffer.concat(chunks);
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', laquo: '«', raquo: '»' };
const codePoint = (n) => (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '');
const decode = (s) => s.replace(/&#x([\da-f]+);/gi, (_, n) => codePoint(parseInt(n, 16)))
  .replace(/&#(\d+);/g, (_, n) => codePoint(Number(n)))
  .replace(/&(\w+);/g, (m, n) => ENTITIES[n] ?? m)
  .replace(/\s+/g, ' ').trim();

function toText(raw, type) {
  const charset = /charset=["']?([\w-]+)/i.exec(type)?.[1]
    || /<meta[^>]+charset=["']?([\w-]+)/i.exec(raw.subarray(0, 4096).toString('latin1'))?.[1] || 'utf-8';
  try { return new TextDecoder(charset).decode(raw); } catch { return raw.toString('utf8'); }
}

export async function pageMeta(url) {
  try {
    const r = await follow(url);
    if (r.skip) return { error: r.skip };
    const { headers } = r.res;
    const type = headers.get('content-type') || '';
    const frameable = !headers.get('x-frame-options') && !/frame-ancestors/i.test(headers.get('content-security-policy') || '');
    const out = { status: r.res.status, url: r.url, frameable };
    if (!/html/.test(type)) {
      await r.res.body?.cancel();
      return out;
    }
    const html = toText(await readSome(r.res), type);
    const metas = {};
    for (const [tag] of html.matchAll(/<meta\s[^>]*>/gi)) {
      const key = /(?:name|property)=["']?([\w:.-]+)/i.exec(tag)?.[1]?.toLowerCase();
      const value = /content=(?:"([^"]*)"|'([^']*)')/i.exec(tag);
      if (key && value) metas[key] ??= decode(value[1] ?? value[2]);
    }
    out.title = metas['og:title'] || decode(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] || '');
    out.description = metas['og:description'] || metas.description || '';
    const image = metas['og:image'] && URL.canParse(metas['og:image'], r.url) && new URL(metas['og:image'], r.url);
    if (image && /^https?:$/.test(image.protocol) && !(await isPrivate(image.hostname).catch(() => true))) out.image = image.href;
    return out;
  } catch (e) {
    return { error: (await explain(e)).note };
  }
}
