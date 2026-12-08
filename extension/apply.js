import { fromChrome, mismatch, buildTarget, execute, fakeApi, targetAsWork } from './plan.js';

const $ = (id) => document.getElementById(id);

// "Microsoft Edge" -> "Edge". Browsers list a fake brand too, so look for known names.
const brands = navigator.userAgentData?.brands.map((b) => b.brand) || [];
const BROWSER = ['Edge', 'Brave', 'Vivaldi', 'Opera', 'Chrome'].find((name) => brands.some((b) => b.includes(name))) || 'this browser';
$('title').textContent = `Apply changes to ${BROWSER}`;
const say = (text) => { $('status').textContent = text; };

async function api(method, path, body) {
  let res;
  try {
    res = await fetch(`http://127.0.0.1:8777/api/${path}`, {
      method,
      headers: { 'X-Bookmark-Manager': '1', 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
  } catch {
    throw new Error('MarkMeUp is not running. Start it with start.cmd, then reload this page.');
  }
  const data = await res.json();
  if (!res.ok) throw new Error(res.status === 409 ? 'You edited something in MarkMeUp meanwhile. Reload this page to review again.' : data.error);
  return data;
}

function showCounts(report) {
  const rows = [['New', report.created], ['Moved', report.moved], ['Edited', report.updated], ['Deleted', report.removed]];
  $('counts').replaceChildren(...rows.flatMap(([name, value]) => {
    const group = document.createElement('div');
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = name;
    dd.textContent = value;
    group.append(dd, dt);
    return group;
  }));
  $('counts').hidden = false;
}

function showDetails(title, lines) {
  $('details').hidden = !lines.length;
  $('details-title').textContent = title;
  $('details-list').replaceChildren(...lines.slice(0, 200).map((line) => {
    const li = document.createElement('li');
    li.textContent = line;
    return li;
  }));
}

const steps = (r) => r.created + r.moved + r.updated + r.removed;

async function readLive(baseline) {
  return fromChrome(await chrome.bookmarks.getTree(), baseline['0'].children);
}

async function prepare() {
  const { rev, baseline, work } = await api('GET', 'plan');
  const live = await readLive(baseline);
  const problem = mismatch(baseline, live);
  if (problem) throw new Error(`${problem} Nothing was changed. Check that this is the right browser and profile, or take a fresh copy.`);
  const plan = buildTarget(baseline, work, live);
  const dry = await execute(plan, live, fakeApi(live));
  return { rev, baseline, live, plan, dry };
}

async function review() {
  const { plan, dry } = await prepare();
  if (!steps(dry) && !dry.errors.length) {
    say(`${BROWSER} already matches your working copy. There is nothing to apply.`);
    return;
  }
  showCounts(dry);
  showDetails('Good to know', [...plan.notes, ...dry.errors]);
  say('Review the totals. A backup of your current favorites is saved first.');
  $('apply').hidden = false;
  $('apply').focus();
}

async function apply() {
  $('apply').hidden = true;
  $('copy').hidden = true;
  // Compare again: Edge or the working copy may have changed while this page was open.
  const { rev, baseline, live, plan, dry } = await prepare();
  await api('POST', 'before-apply', { rev, live });

  const warn = (e) => e.preventDefault();
  window.addEventListener('beforeunload', warn);
  $('progress').hidden = false;
  $('progress').max = steps(dry) || 1;
  say('Applying. Keep this tab open.');
  const report = await execute(plan, live, chrome.bookmarks, (r) => { $('progress').value = steps(r); });
  const after = await readLive(baseline);
  await api('POST', 'applied', { rev, live: after, work: report.errors.length ? targetAsWork(plan.target, report.ids, after) : after });
  window.removeEventListener('beforeunload', warn);

  $('progress').hidden = true;
  showCounts(report);
  showDetails(report.errors.length ? 'Not applied' : 'Good to know', report.errors.length ? report.errors : plan.notes);
  say(report.errors.length ? `Done, but ${report.errors.length} changes did not go through. They are still pending in MarkMeUp.` : `Done. ${BROWSER} now matches your working copy.`);
  document.body.dataset.done = 'true';
}

/** Sends this browser's bookmarks to the app. Works even when the browser keeps its file encrypted. */
async function copy() {
  const tree = await chrome.bookmarks.getTree();
  const { doc } = await api('GET', 'state');
  if ($('copy').dataset.sure !== 'true') {
    $('copy').dataset.sure = 'true';
    $('copy').textContent = 'Yes, take a fresh copy';
    say(`This replaces ${doc.kind === 'file' ? `“${doc.name}”` : 'the working copy'} in MarkMeUp. The old one stays in Backups.`);
    return;
  }
  // Edge's hidden Workspaces folder belongs to Edge, not to you.
  const roots = tree[0].children.filter((r) => r.title !== 'Workspaces').map((r) => r.id);
  await api('POST', 'open', { doc: { kind: 'browser', browserName: BROWSER }, nodes: fromChrome(tree, roots) });
  for (const id of ['apply', 'copy', 'counts', 'details']) $(id).hidden = true;
  say(`Done. MarkMeUp now shows the bookmarks from ${BROWSER}.`);
  document.body.dataset.copied = 'true';
}

const guard = (fn) => () => fn().catch((e) => {
  $('progress').hidden = true;
  say(e.message);
  document.body.dataset.failed = 'true';
});
$('apply').addEventListener('click', guard(apply));
$('copy').addEventListener('click', guard(copy));
guard(review)();
