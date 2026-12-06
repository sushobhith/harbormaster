// TP-48 (D-039): live check of the analytics loader against the REAL PostHog array.js.
// Run by hand, NOT part of `npm test`: it needs the network. Usage: node test/test_analytics_live.mjs <repoDir>
// The page is served from 127.0.0.1 with the test override window.__hmAnalytics = { key: "phc_livecheck" }.
// array.js loads from us-assets.i.posthog.com for real; every request to us.i.posthog.com is recorded and
// then ABORTED, so nothing is ever ingested.
import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const dir = path.resolve(process.argv[2] || '.');
let pass = 0, fail = 0;
const check = (name, ok, extra = '') => {
  if (ok) { pass++; console.log(`ok   ${name}`); } else { fail++; console.log(`FAIL: ${name} ${extra}`); }
};

// 1. static server on an ephemeral port
const TYPES = { '.html': 'text/html; charset=utf-8', '.woff2': 'font/woff2', '.png': 'image/png',
  '.js': 'application/javascript', '.json': 'application/json', '.txt': 'text/plain', '.xml': 'application/xml' };
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = path.join(dir, rel === '/' ? '/index.html' : rel);
  if (!file.startsWith(dir + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(buf);
  });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

// 5a. the page source carries no PostHog stub snippet
const src = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
check('index.html has no PostHog stub snippet (__SV, _i=[], _i.push)', !/__SV|_i\s*=\s*\[\]|_i\.push/.test(src));

const browser = await chromium.launch();
// PostHog drops every event from a browser that looks like a bot: it matches "headlesschrome" in the
// user agent and in navigator.userAgentData.brands, and treats navigator.webdriver === true as a bot.
// Headless Playwright trips all three. Make the TEST browser look like a visitor's Chrome; the page
// config is not touched for this (no opt_out_useragent_filter).
const probe = await browser.newPage();
const ua = (await probe.evaluate(() => navigator.userAgent)).replace('HeadlessChrome', 'Chrome');
await probe.close();
const ctx = await browser.newContext({ userAgent: ua, permissions: ['clipboard-read', 'clipboard-write'] });
// D-055: the tip link's new tab must never fetch buymeacoffee.com; every request to it is recorded and aborted
const tipRequests = [];
await ctx.route(/buymeacoffee\.com/, r => { tipRequests.push(r.request().url()); return r.abort(); });
await ctx.addInitScript(() => {
  window.__hmAnalytics = { key: 'phc_livecheck' };
  Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false });
  const d = navigator.userAgentData;
  if (d) {
    const brands = d.brands.map(b => ({ ...b, brand: b.brand.replace('HeadlessChrome', 'Google Chrome') }));
    Object.defineProperty(Navigator.prototype, 'userAgentData', { get: () => ({
      brands, mobile: d.mobile, platform: d.platform,
      getHighEntropyValues: h => d.getHighEntropyValues(h), toJSON: () => d.toJSON() }) });
  }
});
const phUrls = [];
ctx.on('request', r => { try { if (new URL(r.url()).hostname.endsWith('posthog.com')) phUrls.push(`${r.method()} ${r.url()}`); } catch (_) {} });
const ingest = [];
await ctx.route('https://us.i.posthog.com/**', r => {
  const q = r.request();
  let pg = null; try { pg = q.frame().page(); } catch (_) {}
  ingest.push({ method: q.method(), url: q.url(), body: q.postDataBuffer(), headers: q.headers(), pg });
  return r.abort();
});
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', e => errors.push(String(e)));

let loaded = false;
try {
  await page.goto(`${base}/index.html#s=hashseedzq&p=4`); // a shared link: the hash must never be sent
  await page.waitForFunction(() => document.querySelectorAll('#board polygon').length > 0, null, { timeout: 10000 });
  loaded = await page.waitForFunction(() => window.posthog && window.posthog.__loaded === true, null, { timeout: 15000 })
    .then(() => true, () => false);
} catch (e) { console.log('page load error:', String(e)); }
const lib = await page.evaluate(() => ({ init: typeof (window.posthog && window.posthog.init), loaded: !!(window.posthog && window.posthog.__loaded) }));
check('window.posthog.init is a function (real library installed itself)', lib.init === 'function', JSON.stringify(lib));
check('window.posthog.__loaded is true', loaded && lib.loaded, JSON.stringify(lib));

// decode the batch bodies (gzip-js, base64 form, or plain JSON)
const decode = x => {
  if (!x.body) return null;
  const comp = new URL(x.url).searchParams.get('compression');
  const tries = [];
  const gz = x.body[0] === 0x1f && x.body[1] === 0x8b; // gzip magic: the library may compress without the query param
  if (gz || comp === 'gzip-js' || comp === 'gzip') tries.push(() => zlib.gunzipSync(x.body).toString('utf8'));
  tries.push(() => x.body.toString('utf8'));
  for (const t of tries) {
    try {
      let s = t();
      if (s.startsWith('data=')) s = Buffer.from(decodeURIComponent(s.slice(5)), 'base64').toString('utf8');
      const j = JSON.parse(s);
      return Array.isArray(j) ? j : Array.isArray(j.batch) ? j.batch : [j];
    } catch (_) {}
  }
  return null;
};
// 4. a few controls, then wait for the batched capture
await page.click('#newBoard');
await page.click('#players button[data-n="5"]');
await page.click('#theme');
// TP-58 (D-054): scroll to the bottom so section_seen fires for the sections not yet in view
await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
// TP-59 (D-055): a successful copy shows the tip line; one click on #tipLink sends tip_click (its tab is aborted)
await page.click('#copy');
await page.waitForFunction(() => !document.getElementById('tipLine').hidden, null, { timeout: 5000 }).catch(() => {});
const tipTab = ctx.waitForEvent('page', { timeout: 5000 }).catch(() => null);
await page.click('#tipLink');
const tab = await tipTab;
if (tab) { await tab.waitForTimeout(300); await tab.close().catch(() => {}); }
check('TP-59 live: #tipLink opened one new tab', !!tab);
const isCapture = x => x.method === 'POST' && /\/(e|i\/v0\/e|batch)\/?$/.test(new URL(x.url).pathname);
const sent = n => ingest.filter(isCapture).some(c => (decode(c) || []).some(e => e.event === n));
for (let t = 0; t < 30 && !(sent('section_seen') && sent('tip_click')); t++) await page.waitForTimeout(500);
check('TP-59 live: the tip tab\'s request(s) to buymeacoffee.com were aborted, nothing fetched', tipRequests.length > 0 && tipRequests.every(u => /buymeacoffee\.com/.test(u)), JSON.stringify(tipRequests));
const captures = ingest.filter(isCapture);
check('at least one capture request reached us.i.posthog.com (then aborted)', captures.length > 0,
  JSON.stringify(ingest.map(x => `${x.method} ${x.url}`)));

const store = await page.evaluate(() => ({ cookie: document.cookie, ls: Object.keys(localStorage), ss: Object.keys(sessionStorage) }));
check('document.cookie is empty', store.cookie === '', JSON.stringify(store.cookie));
check('localStorage keys are a subset of ["hm-theme"]', store.ls.every(k => k === 'hm-theme'), JSON.stringify(store.ls));
check('sessionStorage has no keys', store.ss.length === 0, JSON.stringify(store.ss));
const ctxCookies = await ctx.cookies();
check('browser context holds no cookies for any host', ctxCookies.length === 0, JSON.stringify(ctxCookies.map(c => `${c.domain}:${c.name}`)));

const events = [];
let undecoded = 0;
for (const c of captures) {
  const d = decode(c);
  if (d) events.push(...d);
  else { undecoded++; console.log('undecodable body:', c.url, c.body ? `${c.body.length}B head=${c.body.subarray(0, 16).toString('hex')}` : 'null'); }
}
console.log(`decoded ${events.length} event(s) from ${captures.length} capture request(s); undecodable bodies: ${undecoded}`);
if (events.length) {
  const names = events.map(e => e.event);
  console.log('events in batch:', JSON.stringify(names));
  for (const n of ['page_open', 'board_new', 'players_set', 'theme_toggle', 'section_seen' /* TP-58 */, 'link_copy', 'tip_click' /* TP-59 */]) check(`batch contains ${n}`, names.includes(n));
  const tc = events.find(e => e.event === 'tip_click');
  if (tc) check('TP-59 live: tip_click place is "action"', tc.properties.place === 'action', JSON.stringify(tc.properties.place));
  for (const n of ['$pageview', '$autocapture', '$pageleave']) check(`batch contains no ${n}`, !names.includes(n));
  const D038 = ['page_open', 'board_new', 'board_today', 'board_reroll', 'players_set', 'map_toggle', 'mode_toggle',
    'option_toggle', 'link_copy', 'save_image', 'print', 'theme_toggle', 'feedback_click' /* D-045 */, 'section_seen' /* D-054 */, 'tip_click' /* D-055 */];
  const foreign = names.filter(n => !D038.includes(n));
  check('every event in the batch is one of the fifteen D-038/D-045/D-054/D-055 names (no $set, no $-anything)', foreign.length === 0, JSON.stringify(foreign));
  const urls = [];
  const walk = (o, k = '') => {
    if (o && typeof o === 'object') for (const [kk, v] of Object.entries(o)) walk(v, kk);
    else if (/current_url$/.test(k)) urls.push(`${k}=${o}`);
  };
  walk(events);
  check('the batch carries *current_url values (so the next check is not vacuous)', urls.length > 0, JSON.stringify(urls));
  check('no *current_url value contains "#"', urls.every(u => !u.includes('#')), JSON.stringify(urls));
  console.log('current_url values:', JSON.stringify([...new Set(urls)]));
  const seedLeak = JSON.stringify(events).includes('#s=');
  check('no "#s=" and no seed anywhere in the batch', !seedLeak && !JSON.stringify(events).includes('hashseedzq'));
  const leaks = [];
  const find = (o, at) => { if (o && typeof o === 'object') { for (const [k, v] of Object.entries(o)) find(v, `${at}.${k}`); }
    else if (typeof o === 'string' && (o.includes('#s=') || o.includes('hashseedzq'))) leaks.push(`${at}=${o}`); };
  events.forEach((e, i) => find(e, `[${i}]${e.event}`));
  if (leaks.length) console.log('seed/hash found at:', JSON.stringify(leaks));
  const setEv = events.find(e => e.event === '$set');
  if (setEv) console.log('library-generated $set event, $set keys:', JSON.stringify(Object.keys(setEv.$set || {})), '$set_once keys:', JSON.stringify(Object.keys(setEv.$set_once || {})));
  const ev = events.find(e => e.event === 'players_set');
  if (ev) console.log('players_set properties (own):', JSON.stringify({ players: ev.properties.players, mode: ev.properties.mode, map: ev.properties.map }));
} else {
  console.log('NOTE: could not decode any capture body; batch-content assertions skipped');
}
check('zero page errors', errors.length === 0, errors.join(' | '));

// TP-50 (D-043): a tagged link from a post, /?utm_source=x#s=abc&p=4. Does the real library, with our
// init config, put utm_source on page_open? And no URL-valued property may carry the hash.
{
  const n0 = ingest.length;
  const tp = await ctx.newPage();
  const tpErrors = [];
  tp.on('pageerror', e => tpErrors.push(String(e)));
  await tp.goto(`${base}/?utm_source=x#s=abc&p=4`);
  await tp.waitForFunction(() => document.querySelectorAll('#board polygon').length > 0, null, { timeout: 10000 }).catch(() => {});
  const tpLoaded = await tp.waitForFunction(() => window.posthog && window.posthog.__loaded === true, null, { timeout: 15000 })
    .then(() => true, () => false);
  check('TP-50 live: real library loads on the tagged link', tpLoaded);
  // only requests sent by THIS page (the first page may still be retrying its own batch)
  const tpEvents = () => ingest.slice(n0).filter(x => isCapture(x) && x.pg === tp).flatMap(c => decode(c) || []);
  for (let t = 0; t < 30 && !tpEvents().some(e => e.event === 'page_open'); t++) await tp.waitForTimeout(500);
  const evs = tpEvents();
  const po = evs.filter(e => e.event === 'page_open');
  check('TP-50 live: exactly one page_open captured from the tagged link', po.length === 1, JSON.stringify(evs.map(e => e.event)));
  if (po[0]) {
    const props = po[0].properties || {};
    console.log('TP-50 live: page_open property keys:', JSON.stringify(Object.keys(props).sort()));
    console.log('TP-50 live: page_open utm_source =', JSON.stringify(props.utm_source), '| $current_url =', JSON.stringify(props.$current_url));
    console.log('TP-50 live: page_open top-level keys:', JSON.stringify(Object.keys(po[0]).sort()));
    check('TP-50 live: page_open carries utm_source "x"', props.utm_source === 'x', JSON.stringify(props.utm_source));
    check('TP-50 live: page_open shared true', props.shared === true, JSON.stringify(props.shared));
    const urlVals = [];
    const walk = (o, at) => {
      if (o && typeof o === 'object') { for (const [k, v] of Object.entries(o)) walk(v, `${at}.${k}`); }
      else if (typeof o === 'string' && (/^[a-z][a-z0-9+.-]*:\/\//i.test(o) || /url|referr|href|pathname/i.test(at))) urlVals.push(`${at}=${o}`);
    };
    walk(po[0], 'page_open');
    console.log('TP-50 live: URL-valued properties:', JSON.stringify(urlVals));
    check('TP-50 live: page_open has URL-valued properties (so the next check is not vacuous)', urlVals.length > 0);
    check('TP-50 live: no URL-valued property of page_open contains "#"', urlVals.every(u => !u.split('=').slice(1).join('=').includes('#')), JSON.stringify(urlVals));
  }
  check('TP-50 live: zero page errors on the tagged link', tpErrors.length === 0, tpErrors.join(' | '));
  await tp.close();
}

// 6. every posthog-host URL requested, without hiding anything
const unexpected = phUrls.filter(u => !/us-assets\.i\.posthog\.com\/static\/array\.js/.test(u) && !captures.some(c => u.endsWith(c.url)));
console.log(`\nposthog-host requests (${phUrls.length}):`);
for (const u of phUrls) console.log('  ' + u);
console.log(unexpected.length ? `\nBEYOND array.js + capture (${unexpected.length}):\n  ${unexpected.join('\n  ')}` : '\nnothing beyond array.js and the capture endpoint');

await browser.close();
server.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
