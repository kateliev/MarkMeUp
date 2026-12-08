// URL helpers. No DOM, so the app, the server and the tests can all use them.
const TRACKING = /^(utm_\w+|fbclid|gclid|dclid|msclkid|yclid|igshid|mc_cid|mc_eid|_hsenc|_hsmi|ref_src|ref_url|wt_mc|mkt_tok)$/i;
const SECOND_LEVEL = new Set(['co', 'com', 'net', 'org', 'ac', 'gov', 'edu', 'or', 'ne', 'go']);

export function parse(url) {
  try { return new URL(url); } catch { return null; }
}
export const isWeb = (url) => /^https?:\/\//i.test(url || '');

/** Accepts what people type ("example.com") and returns a full address, or null. */
export function cleanInput(text) {
  const t = (text || '').trim();
  if (!t) return null;
  const hasScheme = /^[a-z][a-z\d+.-]*:/i.test(t) && !/^[\w.-]+:\d+(\/|$)/.test(t);
  if (hasScheme) return parse(t)?.href || null;
  return /\s/.test(t) ? null : parse(`https://${t}`)?.href || null;
}
export const hostOf = (url) => parse(url)?.host || '';

/** Site name without www, for display. */
export function siteOf(url) {
  const u = parse(url);
  return u ? u.hostname.replace(/^www\./, '') || u.protocol.replace(':', '') : '';
}
/** docs.example.co.uk -> example.co.uk. A short rule, not the full public suffix list. */
export function domainOf(url) {
  const site = siteOf(url);
  if (/^[\d.]+$/.test(site) || site.startsWith('[')) return site;
  const parts = site.split('.');
  if (parts.length <= 2) return site;
  const n = parts.at(-1).length === 2 && SECOND_LEVEL.has(parts.at(-2)) ? 3 : 2;
  return parts.slice(-n).join('.');
}
export function stripTracking(url) {
  const u = isWeb(url) && parse(url);
  if (!u || ![...u.searchParams.keys()].some((k) => TRACKING.test(k))) return url;
  // Edit the raw query so that the other parameters keep their exact spelling.
  u.search = u.search.slice(1).split('&').filter((p) => !TRACKING.test(p.split('=')[0])).join('&');
  return u.href;
}
/** Two addresses with the same key lead to the same page in practice. */
export function looseKey(url) {
  const u = isWeb(url) && parse(stripTracking(url));
  if (!u) return url;
  // Keep #/routes and #!routes: single-page apps use them as real addresses.
  const hash = /^#(\/|!)/.test(u.hash) ? u.hash : '';
  const query = u.search.slice(1).split('&').filter(Boolean).sort().join('&');
  return `${u.host.replace(/^www\./, '')}${u.pathname.replace(/\/+$/, '')}?${query}${hash}`;
}
