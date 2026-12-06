// UI interaction suite: exercises every toolbar control, hash round-trips, and
// map/mode/player combinations through the real DOM. Complements test_balance
// (generation invariants) and test_page (render audit).
// Usage: node test/test_ui.mjs <repoDir>
import { chromium } from 'playwright';

const dir = process.argv[2];
const browser = await chromium.launch();
const ctx = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
const page = await ctx.newPage();
let pass = 0, fail = 0;
const check = (name, ok, extra = '') => {
  if (ok) { pass++; } else { fail++; console.log(`FAIL: ${name} ${extra}`); }
};
page.on('pageerror', e => check('no page errors', false, String(e)));

const load = async (hash = '') => {
  await page.goto('about:blank');
  await page.goto(`file://${dir}/index.html${hash}`);
  await page.waitForFunction(() => document.querySelectorAll('#board polygon').length > 0);
};
const snap = () => page.evaluate(() => ({
  hash: location.hash,
  allResPressed: document.getElementById('allRes').getAttribute('aria-pressed'),
  seed: document.getElementById('seedLabel').textContent,
  board: document.getElementById('board').innerHTML,
  houses: document.querySelectorAll('#board g path[d^="M -8 8"]').length,
  hexes: document.querySelectorAll('#board polygon').length,
  pressed: [...document.querySelectorAll('.seg button[aria-pressed="true"]')].map(b => b.textContent.trim()),
  rerollVisible: document.getElementById('reroll').style.display !== 'none',
  methodVisible: document.getElementById('methodCard').style.display !== 'none',
  bodyMap: document.body.dataset.map,
  seaLegendVisible: getComputedStyle(document.querySelector('.legend .sea-only')).display !== 'none',
  pirate: [...document.querySelectorAll('#board text')].some(t => t.textContent === 'PIRATE'),
  robber: [...document.querySelectorAll('#board text')].some(t => t.textContent === 'ROBBER'),
  sparkles: [...document.querySelectorAll('#board text')].filter(t => t.textContent === '✦').length,
}));

// --- 1. defaults ---
await load();
let s = await snap();
check('default: 4p classic fair', s.pressed.includes('4') && s.pressed.includes('Classic') && s.pressed.includes('Fair settlements'));
check('default: 19 hexes, 8 houses', s.hexes === 19 && s.houses === 8);
check('default: no pirate, robber shown', !s.pirate && s.robber);
check('default: sea legend hidden', !s.seaLegendVisible);

// --- 2. every map × mode × players combination via clicks ---
for (const map of ['classic', 'sea']) {
  for (const mode of ['fair', 'board']) {
    for (const n of [3, 4, 5, 6]) {
      await page.click(`#map button[data-map="${map}"]`);
      await page.click(`#mode button[data-mode="${mode}"]`);
      await page.click(`#players button[data-n="${n}"]`);
      s = await snap();
      const label = `${map}/${mode}/${n}p`;
      const expHex = map === 'classic' ? (n >= 5 ? 30 : 19) : (n >= 5 ? 68 : n === 4 ? 44 : 37);
      check(`${label}: hex count ${expHex}`, s.hexes === expHex, `got ${s.hexes}`);
      check(`${label}: houses`, s.houses === (mode === 'fair' ? n * 2 : 0), `got ${s.houses}`);
      check(`${label}: reroll+method visibility`, s.rerollVisible === (mode === 'fair') && s.methodVisible === (mode === 'fair'));
      check(`${label}: body[data-map]`, s.bodyMap === map);
      check(`${label}: sea legend`, s.seaLegendVisible === (map === 'sea'));
      check(`${label}: hash`, s.hash.includes(`p=${n}`)
        && s.hash.includes('m=board') === (mode === 'board')
        && s.hash.includes('map=sea') === (map === 'sea'), s.hash);
      if (map === 'sea') {
        check(`${label}: pirate marker`, s.pirate === (n <= 4));
        check(`${label}: robber`, s.robber === (n !== 3)); // 3p New Shores has no desert
        check(`${label}: gold sparkles`, s.sparkles === (n >= 5 ? 6 : 4), `got ${s.sparkles}`); // 2 per gold hex
      }
    }
  }
}

// --- 3. reroll keeps board, redeals settlements ---
await load('#s=uitest&p=4');
const before = await snap();
await page.click('#reroll');
s = await snap();
const hexSig = h => h.match(/<polygon[^>]*>/g).join('');
check('reroll: same board tiles', hexSig(s.board) === hexSig(before.board));
check('reroll: same seed', s.seed === before.seed);

// --- 4. new board changes seed ---
await page.click('#newBoard');
s = await snap();
check('new board: seed changed', s.seed !== before.seed);

// --- 5. copy link round-trip reproduces the exact board ---
await load('#s=roundtrip&p=5&map=sea');
const orig = await snap();
await page.click('#copy');
// clipboard may be unavailable on file:// — the app then shows the link in #copyFallback (D-057)
const link = await page.evaluate(async () => {
  try { const t = await navigator.clipboard.readText(); if (t.includes('#s=')) return t; } catch (_) {}
  const b = document.getElementById('copyFallback').textContent;
  return b.includes('#s=') ? b : location.href;
});
check('copy link: contains seed+players+map', link.includes('s=roundtrip') && link.includes('p=5') && link.includes('map=sea'), link);
const page2 = await ctx.newPage();
await page2.goto(link);
await page2.waitForFunction(() => document.querySelectorAll('#board polygon').length > 0);
const board2 = await page2.evaluate(() => document.getElementById('board').innerHTML);
check('copy link: identical board on reopen', board2 === orig.board);
await page2.close();

// --- 5b. copy link round-trip: np=1 (fair / no-port mode) ---
await load('#s=nplink&p=4&np=1');
const origNp = await snap();
await page.click('#copy');
const linkNp = await page.evaluate(async () => {
  try { const t = await navigator.clipboard.readText(); if (t.includes('#s=')) return t; } catch (_) {}
  const b = document.getElementById('copyFallback').textContent;
  return b.includes('#s=') ? b : location.href;
});
check('copy link np=1: contains np=1', linkNp.includes('np=1'), linkNp);
check('copy link np=1: does not contain m=board', !linkNp.includes('m=board'), linkNp);
const pageNp = await ctx.newPage();
await pageNp.goto(linkNp);
await pageNp.waitForFunction(() => document.querySelectorAll('#board polygon').length > 0);
const boardNp = await pageNp.evaluate(() => document.getElementById('board').innerHTML);
const housesNp = await pageNp.evaluate(() => document.querySelectorAll('#board g path[d^="M -8 8"]').length);
check('copy link np=1: identical board on reopen', boardNp === origNp.board);
check('copy link np=1: same house count on reopen', housesNp === origNp.houses);
check('copy link np=1: noPorts button aria-pressed', await pageNp.evaluate(() =>
  document.getElementById('noPorts').getAttribute('aria-pressed') === 'true'));
await pageNp.close();

// --- 5c. copy link round-trip: m=board mode ---
await load('#s=boardlink&p=4&m=board');
const origBoard = await snap();
await page.click('#copy');
const linkBoard = await page.evaluate(async () => {
  try { const t = await navigator.clipboard.readText(); if (t.includes('#s=')) return t; } catch (_) {}
  const b = document.getElementById('copyFallback').textContent;
  return b.includes('#s=') ? b : location.href;
});
check('copy link m=board: contains m=board', linkBoard.includes('m=board'), linkBoard);
check('copy link m=board: does not contain np=1', !linkBoard.includes('np=1'), linkBoard);
const pageBoard = await ctx.newPage();
await pageBoard.goto(linkBoard);
await pageBoard.waitForFunction(() => document.querySelectorAll('#board polygon').length > 0);
const boardBoard = await pageBoard.evaluate(() => document.getElementById('board').innerHTML);
const housesBoard = await pageBoard.evaluate(() => document.querySelectorAll('#board g path[d^="M -8 8"]').length);
const pressedBoard = await pageBoard.evaluate(() =>
  [...document.querySelectorAll('.seg button[aria-pressed="true"]')].map(b => b.textContent.trim()));
check('copy link m=board: identical board on reopen', boardBoard === origBoard.board);
check('copy link m=board: zero houses on reopen', housesBoard === 0);
check('copy link m=board: Board only pressed on reopen', pressedBoard.includes('Board only'));
await pageBoard.close();

// --- 5d. copy link round-trip: plain link has neither np=1 nor m=board ---
await load('#s=cleanlink&p=4');
await page.click('#copy');
const linkClean = await page.evaluate(async () => {
  try { const t = await navigator.clipboard.readText(); if (t.includes('#s=')) return t; } catch (_) {}
  const b = document.getElementById('copyFallback').textContent;
  return b.includes('#s=') ? b : location.href;
});
check('copy link plain: no np=1', !linkClean.includes('np=1'), linkClean);
check('copy link plain: no m=board', !linkClean.includes('m=board'), linkClean);

// --- 5e. TP-49 (D-042): a tagged link's query string is not copied ---
await load('?utm_source=x#s=abc&p=4');
const origTagged = await snap();
await page.click('#copy');
const linkTagged = await page.evaluate(async () => {
  try { const t = await navigator.clipboard.readText(); if (t.includes('#s=abc')) return t; } catch (_) {}
  const b = document.getElementById('copyFallback').textContent;
  return b.includes('#s=') ? b : location.href;
});
check('TP-49 copied link has no "?"', !linkTagged.includes('?'), linkTagged);
check('TP-49 copied link is the page URL without query + #s=abc&p=4',
  linkTagged === `file://${dir}/index.html#s=abc&p=4`, linkTagged);
check('TP-49 address bar keeps the query', await page.evaluate(() => location.search === '?utm_source=x'));
{
  const p3 = await ctx.newPage();
  await p3.goto(linkTagged);
  await p3.waitForFunction(() => document.querySelectorAll('#board polygon').length > 0, null, { timeout: 5000 }).catch(() => {});
  const b3 = await p3.evaluate(() => document.getElementById('board').innerHTML);
  check('TP-49 copied link draws the identical board', b3 === origTagged.board);
  await p3.close();
}

// --- 6. hash round-trip: board-only sea link restores all toggles ---
await load('#s=abc&p=6&m=board&map=sea');
s = await snap();
check('hash restore: toggles', s.pressed.includes('6') && s.pressed.includes('Seafarers') && s.pressed.includes('Board only'));
check('hash restore: no houses in board mode', s.houses === 0);

// --- 7. invalid hash values fall back to sane defaults ---
await load('#s=xyz&p=9&m=junk&map=junk');
s = await snap();
check('invalid hash: defaults (4p classic fair)', s.pressed.includes('4') && s.pressed.includes('Classic') && s.pressed.includes('Fair settlements'));

// --- 8. no-port-starts toggle ---
await load('#s=nptest&p=4');
const withPorts = await snap();
await page.click('#noPorts');
s = await snap();
check('noPorts: hash gains np=1', s.hash.includes('np=1'), s.hash);
check('noPorts: board unchanged, placement re-dealt', hexSig(s.board) === hexSig(withPorts.board));
const portFree = await page.evaluate(() => {
  // every house must sit on a vertex with no port piers attached: recompute via test hook
  const d = window.__hm.run('nptest', 4, 'classic', true);
  const portVids = new Set(d.ports.flatMap(p => [p.a, p.b]));
  return d.pairs.flat().every(sp => !portVids.has(sp.vid));
});
check('noPorts: no starting settlement touches a port', portFree);
const npSeaFree = await page.evaluate(() => {
  const d = window.__hm.run('nptest', 6, 'sea', true);
  const portVids = new Set(d.ports.flatMap(p => [p.a, p.b]));
  return d.pairs.flat().every(sp => !portVids.has(sp.vid));
});
check('noPorts: holds on 6p Seafarers too', npSeaFree);
await load('#s=nptest&p=4&np=1');
s = await snap();
check('noPorts: hash restore presses button', await page.evaluate(() =>
  document.getElementById('noPorts').getAttribute('aria-pressed') === 'true'));
await page.click('#mode button[data-mode="board"]');
check('noPorts: hidden in board mode', await page.evaluate(() =>
  document.getElementById('noPorts').style.display === 'none'));

// --- 8b. all-5-resources toggle ---
await load('#s=a5test&p=4');
const before5 = await snap();
await page.click('#allRes');
s = await snap();
check('allRes: hash gains a5=1', s.hash.includes('a5=1'), s.hash);
check('allRes: board unchanged, placement re-dealt', hexSig(s.board) === hexSig(before5.board));
check('allRes: pill shown on the fair card', await page.evaluate(() =>
  /All 5 resources each|roads fill the gaps/.test(document.getElementById('fairCard').textContent)));
const cov = await page.evaluate(() => {
  const BASE = ['wood', 'brick', 'wheat', 'sheep', 'ore'];
  const out = [];
  for (const [seed, n, map] of [['a5test', 4, 'classic'], ['a5test', 6, 'classic'], ['a5test', 5, 'sea']]) {
    const d = window.__hm.run(seed, n, map, false, true);
    const vids = d.pairs.flat().map(sp => sp.vid);
    const legal = vids.every((v, i) => vids.every((w, j) =>
      i === j || (v !== w && !d.verts[v].adj.includes(w))));
    const resAt = v => d.verts[v].hexes.map(h => d.hexes[h])
      .filter(h => h.num != null).map(h => h.res);
    const per = d.pairs.map(pr => {
      const u = new Set(pr.flatMap(sp => resAt(sp.vid)));
      const viaRoad = new Set(pr.flatMap(sp =>
        sp.road && sp.road.target != null ? resAt(sp.road.target) : []));
      return { cov: BASE.filter(r => u.has(r)).length,
               withRoads: BASE.filter(r => u.has(r) || viaRoad.has(r)).length };
    });
    out.push({ min: Math.min(...per.map(x => x.cov)),
               minWithRoads: Math.min(...per.map(x => x.withRoads)), legal });
  }
  return out;
});
// contract: all five from the two settlements, or the road points at what's missing
check('allRes: every player reaches all 5 resources', cov.every(c => c.minWithRoads === 5),
  JSON.stringify(cov));
check('allRes: settlements alone cover 5 on most boards', cov.filter(c => c.min === 5).length >= 2,
  JSON.stringify(cov));
check('allRes: distance rule still respected', cov.every(c => c.legal));
await load('#s=a5test&p=4&a5=1');
check('allRes: hash restore presses button', await page.evaluate(() =>
  document.getElementById('allRes').getAttribute('aria-pressed') === 'true'));
await page.click('#mode button[data-mode="board"]');
check('allRes: hidden in board mode', await page.evaluate(() =>
  document.getElementById('allRes').style.display === 'none'));

// --- 9. board-only shows the snake-draft stat; print button + print CSS ---
await load('#s=abc&p=4&m=board');
check('board mode: snake-draft stat shown', await page.evaluate(() =>
  /snake draft.*±\d/s.test(document.getElementById('fairCard').textContent)));
check('print button exists', await page.evaluate(() => !!document.getElementById('print')));
await page.emulateMedia({ media: 'print' });
check('print: toolbar hidden', await page.evaluate(() =>
  getComputedStyle(document.querySelector('.toolbar')).display === 'none'));
check('print: footer hidden', await page.evaluate(() =>
  getComputedStyle(document.querySelector('footer')).display === 'none'));
await page.emulateMedia({ media: 'screen' });

// --- 10. mobile viewport: no horizontal overflow ---
const mob = await ctx.newPage();
await mob.setViewportSize({ width: 390, height: 844 });
await mob.goto(`file://${dir}/index.html#s=mobile&p=4&map=sea`);
await mob.waitForFunction(() => document.querySelectorAll('#board polygon').length > 0);
const overflow = await mob.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
check('mobile 390px: no horizontal overflow', overflow <= 0, `overflow ${overflow}px`);
await mob.close();

// --- 11. browser history: New board pushes; other edits replace; Back/Forward restores exact state ---
await load('#s=historybase&p=4&a5=1');
const historyOriginal = await snap();
const historyStartLen = await page.evaluate(() => history.length);
let historyRedrawn = historyOriginal;
for (let i = 0; i < 12 && historyRedrawn.board === historyOriginal.board; i++) {
  await page.click('#reroll');
  historyRedrawn = await snap();
}
check('history: reroll changes the settlement draw', historyRedrawn.board !== historyOriginal.board);
check('history: reroll replaces current entry', await page.evaluate(() => history.length) === historyStartLen);

await page.click('#newBoard');
check('history: New board pushes one entry', await page.evaluate(() => history.length) === historyStartLen + 1);
await page.click('#players button[data-n="5"]');
await page.click('#map button[data-map="sea"]');
await page.click('#noPorts');
await page.click('#allRes');
await page.click('#mode button[data-mode="board"]');
const historyModified = await snap();
check('history: toggles replace the pushed entry', await page.evaluate(() => history.length) === historyStartLen + 1);

await page.goBack();
await page.waitForFunction(seed => document.getElementById('seedLabel').textContent === seed, historyRedrawn.seed);
check('history: Back restores exact previous board', (await snap()).board === historyRedrawn.board);
check('history: Back restores All 5 resources enabled', (await snap()).allResPressed === 'true');
check('history: Back restores previous hash and controls', JSON.stringify((await snap()).pressed) === JSON.stringify(historyRedrawn.pressed) && (await snap()).hash === historyRedrawn.hash);

await page.goForward();
await page.waitForFunction(seed => document.getElementById('seedLabel').textContent === seed, historyModified.seed);
const historyForward = await snap();
check('history: Forward restores exact modified board', historyForward.board === historyModified.board);
check('history: Forward resets All 5 resources when absent from hash', historyForward.allResPressed === 'false');
check('history: Forward restores defaults/options exactly', JSON.stringify(historyForward.pressed) === JSON.stringify(historyModified.pressed) && historyForward.hash === historyModified.hash);

await page.goBack();
await page.waitForFunction(seed => document.getElementById('seedLabel').textContent === seed, historyRedrawn.seed);
await page.reload();
await page.waitForFunction(() => document.querySelectorAll('#board polygon').length > 0);
check('history: reload preserves the restored reroll', (await snap()).board === historyRedrawn.board);
check('history: reload preserves All 5 resources enabled', (await snap()).allResPressed === 'true');

await page.click('#newBoard');
const historyBranch = await snap();
await page.goForward();
check('history: creating a new board after Back discards forward history', (await snap()).board === historyBranch.board);

// --- 12. Today's board (TP-41..44, D-031) ---
// The clock is frozen on every page this section opens, so today's seed is a literal.
const FROZEN = new Date('2026-10-27T12:00:00Z');
const TODAY = 'today-2026-10-27';
const hasBoard = () => document.querySelectorAll('#board polygon').length > 0;
const tapToday = async p => {
  if (!(await p.$('#today'))) return false;
  await p.click('#today');
  await p.waitForFunction(() => document.getElementById('seedLabel').textContent.startsWith('today-'), null, { timeout: 5000 }).catch(() => {});
  return true;
};
const todayState = p => p.evaluate(() => {
  const t = document.getElementById('today');
  return {
    hash: location.hash,
    seed: document.getElementById('seedLabel').textContent,
    board: document.getElementById('board').innerHTML,
    pressed: t ? t.getAttribute('aria-pressed') : null,
  };
});
const openPage = async (hash, date = FROZEN) => {
  const p = await ctx.newPage();
  p.on('pageerror', e => check('no page errors (today)', false, String(e)));
  if (date) await p.clock.setFixedTime(date);
  await p.goto(`file://${dir}/index.html${hash}`);
  await p.waitForFunction(hasBoard);
  return p;
};
const readCopied = p => p.evaluate(async () => {
  try { const t = await navigator.clipboard.readText(); if (t.includes('#s=')) return t; } catch (_) {}
  const b = document.getElementById('copyFallback').textContent;
  return b.includes('#s=') ? b : location.href;
});

// TP-41: the button, its place, the seed it sets, and aria-pressed derived from the seed
await page.clock.setFixedTime(FROZEN);
await load('#s=abc&p=4');
const todayBtn = await page.evaluate(() => {
  const t = document.getElementById('today');
  return {
    exists: !!t,
    isBtn: !!t && t.classList.contains('btn'),
    text: t ? t.textContent.trim() : null,
    order: [...document.querySelector('.row-sec').children].map(c => c.id),
  };
});
check('TP-41 #today exists', todayBtn.exists);
check('TP-41 #today has class btn', todayBtn.isBtn);
check("TP-41 #today label is Today's board", todayBtn.text === "Today's board", `got ${todayBtn.text}`);
check('TP-41 .row-sec order reroll,today,copy,saveImg,print', JSON.stringify(todayBtn.order) === JSON.stringify(['reroll', 'today', 'copy', 'saveImg', 'print']), JSON.stringify(todayBtn.order));
await tapToday(page);
let td = await todayState(page);
check('TP-41 click sets hash', td.hash === `#s=${TODAY}&p=4`, td.hash);
check('TP-41 click sets seed label', td.seed === TODAY, td.seed);
check('TP-41 aria-pressed true after click', td.pressed === 'true', String(td.pressed));
await page.click('#newBoard');
td = await todayState(page);
check('TP-41 aria-pressed false after New board', td.pressed === 'false', String(td.pressed));
check('TP-41 New board leaves today seed', td.seed !== TODAY, td.seed);
await page.goBack();
await page.waitForFunction(seed => document.getElementById('seedLabel').textContent === seed, TODAY, { timeout: 5000 }).catch(() => {});
td = await todayState(page);
check('TP-41 aria-pressed true again after Back', td.pressed === 'true' && td.seed === TODAY, `${td.pressed} ${td.seed}`);
await load('#s=abc&p=4&m=board');
const todayBoardMode = await page.evaluate(() => {
  const t = document.getElementById('today');
  return {
    visible: !!t && getComputedStyle(t).display !== 'none',
    tops: [...document.querySelectorAll('.row-sec .btn')].filter(b => getComputedStyle(b).display !== 'none')
      .map(b => Math.round(b.getBoundingClientRect().top)),
  };
});
check('TP-41 #today visible in Board only', todayBoardMode.visible);
check('TP-41/TP-54 .row-sec is one row of four in Board only',
  todayBoardMode.tops.length === 4 && new Set(todayBoardMode.tops).size === 1, JSON.stringify(todayBoardMode.tops));

// TP-42: same date + players + map => same board on two fresh pages; other players/map differ
const openToday = async (hash, date = FROZEN) => {
  const p = await openPage(hash, date);
  await tapToday(p);
  return { p, ...(await todayState(p)) };
};
const t4a = await openToday('#s=x&p=4');
const t4b = await openToday('#s=x&p=4');
check('TP-42 both pages on today seed', t4a.seed === TODAY && t4b.seed === TODAY, `${t4a.seed} ${t4b.seed}`);
check('TP-42 two pages, 4p classic: identical board', t4a.board === t4b.board);
const t6a = await openToday('#s=x&p=6');
const t6b = await openToday('#s=x&p=6');
check('TP-42 6p differs from 4p', t6a.board !== t4a.board);
check('TP-42 two pages, 6p: identical board', t6a.seed === TODAY && t6a.board === t6b.board);
const tsa = await openToday('#s=x&p=4&map=sea');
const tsb = await openToday('#s=x&p=4&map=sea');
check('TP-42 sea 4p differs from classic 4p', tsa.board !== t4a.board);
check('TP-42 two pages, sea 4p: identical board', tsa.seed === TODAY && tsa.board === tsb.board);
for (const x of [t4b, t6a, t6b, tsa, tsb]) await x.p.close();

// TP-44: Copy link on today's board reopens it; an old link still draws, not pressed
await t4a.p.click('#copy');
const todayLink = await readCopied(t4a.p);
check('TP-44 link carries today seed and players', todayLink.includes(`s=${TODAY}`) && todayLink.includes('p=4'), todayLink);
const reopened = await openPage(todayLink.includes('#s=') ? todayLink.slice(todayLink.indexOf('#')) : '#s=none&p=4');
const reopenedState = await todayState(reopened);
check('TP-44 reopened link: identical board', reopenedState.board === t4a.board);
check('TP-44 reopened link: #today pressed', reopenedState.pressed === 'true', String(reopenedState.pressed));
await reopened.close();
const oldLink = await openPage('#s=abc&p=4');
const oldState = await todayState(oldLink);
check('TP-44 old link: board drawn', await oldLink.evaluate(hasBoard));
check('TP-44 old link: #today not pressed', oldState.pressed === 'false', String(oldState.pressed));
check('TP-44 old link: seed label abc', oldState.seed === 'abc', oldState.seed);
await oldLink.close();

// TP-28: saveImg button presence
await load('#s=savetest&p=4');
const saveImgInfo = await page.evaluate(() => {
  const b = document.getElementById('saveImg');
  return {
    exists: !!b,
    hasClass: !!b && b.classList.contains('btn'),
    text: b ? b.textContent.trim() : null,
    order: [...document.querySelector('.row-sec').children].map(c => c.id),
  };
});
check('TP-28 #saveImg exists with class btn and label Save image',
  saveImgInfo.exists && saveImgInfo.hasClass && saveImgInfo.text === 'Save image',
  `exists=${saveImgInfo.exists} hasClass=${saveImgInfo.hasClass} text=${saveImgInfo.text}`);
check('TP-28 .row-sec child order is reroll,today,copy,saveImg,print',
  JSON.stringify(saveImgInfo.order) === JSON.stringify(['reroll', 'today', 'copy', 'saveImg', 'print']),
  JSON.stringify(saveImgInfo.order));

// TP-28: PNG output via Web Share stub
await load('#s=savetest&p=4');
const pngShareResult = await page.evaluate(async () => {
  let capturedFiles = null;
  navigator.canShare = () => true;
  navigator.share = async ({ files }) => { capturedFiles = files; };
  const origFetch = window.fetch;
  window.fetch = async (url) => {
    if (String(url).includes('woff2')) return { ok: false };
    return origFetch(url);
  };
  document.getElementById('saveImg').click();
  await new Promise(res => {
    const iv = setInterval(() => {
      if (document.getElementById('saveImg').textContent === 'Save image') { clearInterval(iv); res(); }
    }, 50);
    setTimeout(() => { clearInterval(iv); res(); }, 12000);
  });
  window.fetch = origFetch;
  if (!capturedFiles || !capturedFiles[0]) return { ok: false, reason: 'no files captured' };
  const f = capturedFiles[0];
  const ab = await f.arrayBuffer();
  const bytes = new Uint8Array(ab);
  const isPng = bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71;
  return { ok: true, size: f.size, name: f.name, isPng };
});
check('TP-28 PNG file is non-empty with .png name and PNG magic bytes',
  pngShareResult.ok && pngShareResult.size > 0 &&
  (pngShareResult.name || '').endsWith('.png') && pngShareResult.isPng,
  JSON.stringify(pngShareResult));

// TP-28: PNG dimensions >= 2x SVG viewBox
await load('#s=savetest&p=4');
const pngDimResult = await page.evaluate(async () => {
  let capturedFiles = null;
  navigator.canShare = () => true;
  navigator.share = async ({ files }) => { capturedFiles = files; };
  const origFetch = window.fetch;
  window.fetch = async (url) => {
    if (String(url).includes('woff2')) return { ok: false };
    return origFetch(url);
  };
  const svg = document.getElementById('board');
  const vb = svg.getAttribute('viewBox').split(' ').map(Number);
  const svgW = vb[2], svgH = vb[3];
  document.getElementById('saveImg').click();
  await new Promise(res => {
    const iv = setInterval(() => {
      if (document.getElementById('saveImg').textContent === 'Save image') { clearInterval(iv); res(); }
    }, 50);
    setTimeout(() => { clearInterval(iv); res(); }, 12000);
  });
  window.fetch = origFetch;
  if (!capturedFiles || !capturedFiles[0]) return { ok: false, svgW, svgH, pngW: 0, pngH: 0 };
  const f = capturedFiles[0];
  const ab = await f.arrayBuffer();
  const dv = new DataView(ab);
  const pngW = dv.getUint32(16);
  const pngH = dv.getUint32(20);
  return { ok: true, pngW, pngH, svgW, svgH };
});
check('TP-28 PNG dimensions are at least 2x SVG viewBox width and height',
  pngDimResult.ok && pngDimResult.pngW >= pngDimResult.svgW * 2 && pngDimResult.pngH >= pngDimResult.svgH * 2,
  `pngW=${pngDimResult.pngW} svgW=${pngDimResult.svgW} pngH=${pngDimResult.pngH} svgH=${pngDimResult.svgH}`);

// TP-29: clicking #saveImg does not mutate live #board SVG innerHTML
await load('#s=immtest&p=4');
const immResult = await page.evaluate(async () => {
  navigator.canShare = () => true;
  navigator.share = async () => {};
  const origFetch = window.fetch;
  window.fetch = async (url) => {
    if (String(url).includes('woff2')) return { ok: false };
    return origFetch(url);
  };
  const observable = () => JSON.stringify({ hash: location.hash, seed: document.getElementById('seedLabel').textContent,
    mode: document.body.dataset.mode, map: document.body.dataset.map, cards: document.getElementById('playerCards').innerHTML,
    pressed: [...document.querySelectorAll('[aria-pressed="true"]')].map(b => b.id || b.textContent.trim()) });
  const liveRun = JSON.stringify(window.__hm.run('immtest', 4)); // regenerates the same seed; re-render is identical
  const liveBoard = document.getElementById('board').innerHTML;
  const liveState = observable();
  document.getElementById('saveImg').click();
  await new Promise(res => {
    const iv = setInterval(() => {
      if (document.getElementById('saveImg').textContent === 'Save image') { clearInterval(iv); res(); }
    }, 50);
    setTimeout(() => { clearInterval(iv); res(); }, 12000);
  });
  window.fetch = origFetch;
  const afterBoard = document.getElementById('board').innerHTML;
  const afterState = observable();
  const afterRun = JSON.stringify(window.__hm.run('immtest', 4));
  return { boardUnchanged: liveBoard === afterBoard, stateUnchanged: liveState === afterState, runUnchanged: liveRun === afterRun, hasState: true };
});
check('TP-29 live #board SVG innerHTML unchanged after saveImg', immResult.boardUnchanged);
check('TP-29 observable state unchanged after saveImg (hash, seed, mode, map, cards, pressed)', immResult.stateUnchanged);
check('TP-29 __hm.run(seed, players) identical before and after saveImg', immResult.runUnchanged);

// T4/T5: one row of tiles in fair and board mode (D-050 replaced the 2-column grid)
await load('#s=gridtest&p=4');
const rowTops = () => page.evaluate(() => [...document.querySelectorAll('.row-sec .btn')]
  .filter(b => getComputedStyle(b).display !== 'none').map(b => Math.round(b.getBoundingClientRect().top)));
const gridFair = await rowTops();
check('T4 .row-sec is one row of five in fair mode', gridFair.length === 5 && new Set(gridFair).size === 1, JSON.stringify(gridFair));
const printW = await page.evaluate(() => ['copy', 'print'].map(id => Math.round(document.getElementById(id).getBoundingClientRect().width)));
check('T4 #print is one tile wide in fair mode, not a full row', printW[0] === printW[1], JSON.stringify(printW));
await page.click('#mode button[data-mode="board"]');
const gridBoardTops = await rowTops();
const gridBoard = await page.evaluate(() => ({
  rerollHidden: document.getElementById('reroll').style.display === 'none',
  saveImgVisible: getComputedStyle(document.getElementById('saveImg')).display !== 'none',
  todayVisible: getComputedStyle(document.getElementById('today')).display !== 'none',
  copyVisible: getComputedStyle(document.getElementById('copy')).display !== 'none',
  printVisible: getComputedStyle(document.getElementById('print')).display !== 'none',
}));
check('T5 .row-sec is one row of four in board mode', gridBoardTops.length === 4 && new Set(gridBoardTops).size === 1, JSON.stringify(gridBoardTops));
check('T5 #reroll hidden in board mode', gridBoard.rerollHidden);
check('T5 #saveImg visible in board mode', gridBoard.saveImgVisible);
check('T5 #today visible in board mode', gridBoard.todayVisible);
check('T5 #copy visible in board mode', gridBoard.copyVisible);
check('T5 #print visible in board mode', gridBoard.printVisible);
const rowBoard = await page.evaluate(() => {
  const r = id => { const b = document.getElementById(id).getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width) }; };
  return { today: r('today'), copy: r('copy'), saveImg: r('saveImg'), print: r('print') };
});
check('T5 Board only: Save image and Print share the row',
  rowBoard.saveImg.y === rowBoard.print.y && rowBoard.print.x > rowBoard.saveImg.x,
  JSON.stringify(rowBoard));
check('T5 Board only: Print is one tile wide, not a full row',
  rowBoard.print.w === rowBoard.copy.w, JSON.stringify(rowBoard));

// TP-28: the PNG is in the current theme, and the file name carries seed, players and map
const exportPng = async () => page.evaluate(async () => {
  let files = null;
  navigator.canShare = () => true;
  navigator.share = async ({ files: f }) => { files = f; };
  document.getElementById('saveImg').click();
  await new Promise(res => {
    const iv = setInterval(() => {
      if (document.getElementById('saveImg').textContent === 'Save image') { clearInterval(iv); res(); }
    }, 50);
    setTimeout(() => { clearInterval(iv); res(); }, 12000);
  });
  if (!files || !files[0]) return { ok: false };
  const bmp = await createImageBitmap(files[0]);
  const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
  const ctx = c.getContext('2d'); ctx.drawImage(bmp, 0, 0);
  const d = ctx.getImageData(2, 2, 1, 1).data;
  const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
  return { ok: true, name: files[0].name, corner: [d[0], d[1], d[2]], bg };
});
const hexToRgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 2);
for (const scheme of ['dark', 'light']) {
  await page.emulateMedia({ colorScheme: scheme });
  await load('#s=themetest&p=4');
  const r = await exportPng();
  check(`TP-28 ${scheme}: PNG corner pixel is the page --bg (${r.bg})`,
    r.ok && near(r.corner, hexToRgb(r.bg)), JSON.stringify(r));
  check(`TP-28 ${scheme}: file name is harbormaster-themetest-4p.png`, r.ok && r.name === 'harbormaster-themetest-4p.png', r.name);
}
await page.emulateMedia({ colorScheme: 'light' });
await load('#s=themetest&p=5&map=sea');
const seaName = await exportPng();
check('TP-28 Seafarers file name carries -sea: harbormaster-themetest-5p-sea.png', seaName.ok && seaName.name === 'harbormaster-themetest-5p-sea.png', seaName.name);

// TP-43: the seed, not the clock, drives the board
const unfrozen = await openPage(`#s=${TODAY}&p=4`, null);
const unfrozenBoard = await unfrozen.evaluate(() => document.getElementById('board').innerHTML);
check('TP-43 opening the today link without a frozen clock draws the clicked board', unfrozenBoard === t4a.board);
const runLink = await unfrozen.evaluate(s => JSON.stringify(window.__hm.run(s, 4)), TODAY);
const runClicked = await t4a.p.evaluate(() => JSON.stringify(window.__hm.run(document.getElementById('seedLabel').textContent, 4)));
check('TP-43 __hm.run(today seed) equals __hm.run(clicked seed)', runLink === runClicked);
await unfrozen.close();
await t4a.p.close();

// --- 13. analytics (TP-23..25, D-036..D-039) ---
// Everything above runs with analytics OFF (file://, no override). Here a second context sets the
// test override and serves a stub array.js, so no request ever reaches PostHog.
const PH_STUB = `window.__ph = { init: [], events: [] };
window.posthog = {
  init(k, c) { window.__ph.init.push({ k, c }); },
  capture(n, p) { window.__ph.events.push({ n, p: JSON.parse(JSON.stringify(p)) }); },
};`;
// route: 'stub' | 'abort' | a Promise (fulfil the stub once it resolves)
const anaContext = async (override, route = 'stub') => {
  const c = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
  const requests = [];
  c.on('request', r => { try { if (new URL(r.url()).hostname.includes('posthog.com')) requests.push(r.url()); } catch (_) {} });
  await c.addInitScript(o => {
    if (o !== undefined) window.__hmAnalytics = o;
    window.print = () => {};
    navigator.canShare = () => true;
    navigator.share = async () => {};
  }, override);
  // registered first so the array.js route below (registered last) takes precedence over it
  await c.route(/posthog\.com/, r => r.abort()); // anything else on a posthog host never leaves
  await c.route(/buymeacoffee\.com/, r => r.abort()); // a tip link's new tab never fetches the page (D-055)
  await c.route('**/static/array.js', async r => {
    if (route === 'abort') return r.abort();
    if (route !== 'stub') await route;
    return r.fulfill({ status: 200, contentType: 'application/javascript', body: PH_STUB });
  });
  const errors = [];
  const p = await c.newPage();
  p.on('pageerror', e => errors.push(String(e)));
  return { c, p, requests, errors };
};
const phReady = p => p.waitForFunction(() => window.__ph && window.__ph.init.length > 0, null, { timeout: 5000 }).then(() => true, () => false);
const canon = o => JSON.stringify(Object.fromEntries(Object.entries(o || {}).sort(([x], [y]) => (x < y ? -1 : 1))));
// section_seen (D-054) fires on scroll and at load, so the per-click and per-load counts below leave it out;
// TP-58 reads it with phAll.
const phAll = p => p.evaluate(() => (window.__ph ? window.__ph.events : []));
const phEvents = async p => (await phAll(p)).filter(e => e.n !== 'section_seen');
const phOpen = async (p, hash) => {
  await p.goto(`file://${dir}/index.html${hash}`);
  await p.waitForFunction(hasBoard, null, { timeout: 5000 }).catch(() => {});
  return phReady(p);
};

// TP-23: page_open once per load; shared / today
{
  const a = await anaContext({ key: 'phc_test' });
  const loaded = await phOpen(a.p, '#s=abc&p=4');
  check('TP-23 board draws with analytics on', await a.p.evaluate(hasBoard));
  check('TP-23 stub array.js loads when the override has a key', loaded);
  let ev = await phEvents(a.p);
  check('TP-23 page_open fires once on a shared link', ev.length === 1 && ev[0].n === 'page_open', JSON.stringify(ev));
  check('TP-23 page_open on #s=abc&p=4: shared true, today false, state props',
    ev[0] && canon(ev[0].p) === canon({ players: 4, mode: 'fair', map: 'classic', shared: true, today: false }), JSON.stringify(ev[0]));
  await a.p.reload();
  await a.p.waitForFunction(hasBoard, null, { timeout: 5000 }).catch(() => {});
  await phReady(a.p);
  ev = await phEvents(a.p);
  check('TP-23 page_open after reload of the link: shared false', ev.length === 1 && ev[0].n === 'page_open' && ev[0].p.shared === false, JSON.stringify(ev));
  await a.p.goto('about:blank');
  await phOpen(a.p, '');
  ev = await phEvents(a.p);
  check('TP-23 page_open with no hash: shared false, exactly one event', ev.length === 1 && ev[0].n === 'page_open' && ev[0].p.shared === false && ev[0].p.today === false, JSON.stringify(ev));
  const t = await a.c.newPage();
  await t.clock.setFixedTime(FROZEN);
  await phOpen(t, `#s=${TODAY}&p=5&map=sea`);
  ev = await phEvents(t);
  check('TP-23 page_open on a today-seed link (frozen clock): today true, shared true',
    ev.length === 1 && canon(ev[0].p) === canon({ players: 5, mode: 'fair', map: 'sea', shared: true, today: true }), JSON.stringify(ev));
  await t.close();

  // every control, one event per click, props = state after the click
  const p = a.p;
  await phOpen(p, '#s=evtest&p=4');
  const step = async (label, act, exp) => {
    const n0 = (await phEvents(p)).length;
    await act();
    await p.waitForTimeout(exp ? 30 : 150);
    const ev = await phEvents(p);
    const added = ev.slice(n0);
    if (!exp) { check(`TP-23 ${label} sends nothing`, added.length === 0, JSON.stringify(added)); return; }
    check(`TP-23 ${label} sends exactly one ${exp.n}`, added.length === 1 && added[0].n === exp.n, JSON.stringify(added));
    check(`TP-23 ${label} props`, added.length >= 1 && canon(added[0].p) === canon(exp.p), JSON.stringify(added[0]?.p));
  };
  const st = (players, mode, map, own = {}) => ({ players, mode, map, ...own });
  await step('#newBoard', () => p.click('#newBoard'), { n: 'board_new', p: st(4, 'fair', 'classic') });
  await step('Back', async () => { await p.goBack(); await p.waitForFunction(() => document.getElementById('seedLabel').textContent === 'evtest', null, { timeout: 5000 }).catch(() => {}); }, null);
  await step('#today', () => p.click('#today'), { n: 'board_today', p: st(4, 'fair', 'classic') });
  await step('#reroll', () => p.click('#reroll'), { n: 'board_reroll', p: st(4, 'fair', 'classic') });
  await step('#noPorts on', () => p.click('#noPorts'), { n: 'option_toggle', p: st(4, 'fair', 'classic', { option: 'no_ports', on: true }) });
  await step('#noPorts off', () => p.click('#noPorts'), { n: 'option_toggle', p: st(4, 'fair', 'classic', { option: 'no_ports', on: false }) });
  await step('#allRes on', () => p.click('#allRes'), { n: 'option_toggle', p: st(4, 'fair', 'classic', { option: 'all_res', on: true }) });
  await step('#players 6', () => p.click('#players button[data-n="6"]'), { n: 'players_set', p: st(6, 'fair', 'classic') });
  await step('#players 6 again (already pressed)', () => p.click('#players button[data-n="6"]'), null);
  await step('#map sea', () => p.click('#map button[data-map="sea"]'), { n: 'map_toggle', p: st(6, 'fair', 'sea') });
  await step('#map sea again (already pressed)', () => p.click('#map button[data-map="sea"]'), null);
  await step('#mode board', () => p.click('#mode button[data-mode="board"]'), { n: 'mode_toggle', p: st(6, 'board', 'sea') });
  await step('#mode board again (already pressed)', () => p.click('#mode button[data-mode="board"]'), null);
  await step('#copy', () => p.click('#copy'), { n: 'link_copy', p: st(6, 'board', 'sea') });
  await step('#saveImg', () => p.click('#saveImg'), { n: 'save_image', p: st(6, 'board', 'sea') });
  await step('#print', () => p.click('#print'), { n: 'print', p: st(6, 'board', 'sea') });
  const nextTheme = await p.evaluate(() => (document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));
  await step('#theme', () => p.click('#theme'), { n: 'theme_toggle', p: st(6, 'board', 'sea', { theme: nextTheme }) });
  await step('#mode fair', () => p.click('#mode button[data-mode="fair"]'), { n: 'mode_toggle', p: st(6, 'fair', 'sea') });
  // D-055: the #copy step above showed the tip line; each tip link sends one tip_click, the tab it opens is closed
  const tabs = [];
  a.c.on('page', pg => tabs.push(pg));
  await step('#tipLink', () => p.click('#tipLink'), { n: 'tip_click', p: st(6, 'fair', 'sea', { place: 'action' }) });
  await step('#tipLinkFoot', () => p.click('#tipLinkFoot'), { n: 'tip_click', p: st(6, 'fair', 'sea', { place: 'footer' }) });
  await step('#tipLinkTop', () => p.click('#tipLinkTop'), { n: 'tip_click', p: st(6, 'fair', 'sea', { place: 'top' }) });
  for (const t of tabs) await t.close().catch(() => {});
  const all = await phEvents(p);
  check('TP-23 no event carries the seed', all.every(e => !JSON.stringify(e.p).includes('evtest') && !('seed' in e.p)), JSON.stringify(all));
  check('TP-23 tip_click only from the three tip-link clicks', all.filter(e => e.n === 'tip_click').length === 3, JSON.stringify(all.map(e => e.n)));

  // TP-24: storage and init config after a session that pressed every control
  const store = await p.evaluate(() => ({ cookie: document.cookie, ls: Object.keys(localStorage), ss: Object.keys(sessionStorage) }));
  check('TP-24 document.cookie is empty (cannot go red on file://; TP-48 carries it live)', store.cookie === '', store.cookie);
  check('TP-24 localStorage keys are a subset of ["hm-theme"]', store.ls.every(k => k === 'hm-theme'), JSON.stringify(store.ls));
  check('TP-24 sessionStorage is empty', store.ss.length === 0, JSON.stringify(store.ss));
  const cfg = await p.evaluate(() => {
    const i = window.__ph ? window.__ph.init : [];
    const { k, c } = i[0] || {};
    const plain = {};
    for (const key of Object.keys(c || {})) if (key !== 'before_send') plain[key] = c[key];
    let bs = null;
    if (c && typeof c.before_send === 'function') {
      const e = { event: 'x', properties: { $current_url: 'https://harbormaster.fyi/#s=abc&p=4', title: 'a#b' },
        $set_once: { $initial_current_url: 'https://harbormaster.fyi/#s=abc&p=4' } };
      const r = c.before_send(e);
      bs = { same: r === e, url: r && r.properties.$current_url, title: r && r.properties.title,
        initial: r && r.$set_once.$initial_current_url };
      const lib = c.before_send({ event: '$set', properties: { $current_url: 'https://harbormaster.fyi/#s=abc' }, $set_once: { $initial_host: 'harbormaster.fyi' } });
      const own = { event: 'page_open', properties: { players: 4, $current_url: 'https://harbormaster.fyi/#s=abc&p=4' } };
      const ownR = c.before_send(own);
      bs.libraryEvent = lib === null ? 'null' : JSON.stringify(lib);
      bs.ownSame = ownR === own;
      bs.ownUrl = ownR && ownR.properties && ownR.properties.$current_url;
    }
    return { inits: i.length, k, keys: Object.keys(c || {}).sort(), plain, bsType: typeof (c && c.before_send), bs };
  });
  const D036 = {
    api_host: 'https://us.i.posthog.com', defaults: '2026-08-30', cookieless_mode: 'always',
    persistence: 'memory', autocapture: false, capture_pageview: false, capture_pageleave: false,
    disable_session_recording: true, disable_surveys: true, advanced_disable_flags: true,
    capture_dead_clicks: false, rageclick: false, capture_exceptions: false, capture_heatmaps: false,
    capture_performance: false, disable_external_dependency_loading: true,
  };
  check('TP-24 init called once with key phc_test', cfg.inits === 1 && cfg.k === 'phc_test', JSON.stringify({ inits: cfg.inits, k: cfg.k }));
  check('TP-24 init config has exactly the D-036 keys', JSON.stringify(cfg.keys) === JSON.stringify([...Object.keys(D036), 'before_send'].sort()), JSON.stringify(cfg.keys));
  for (const [key, val] of Object.entries(D036)) {
    check(`TP-24 config ${key} === ${JSON.stringify(val)}`, cfg.plain[key] === val, `got ${JSON.stringify(cfg.plain[key])}`);
  }
  check('TP-24 before_send is a function', cfg.bsType === 'function');
  check('TP-24 before_send strips the hash from $current_url and returns the event',
    cfg.bs && cfg.bs.same && cfg.bs.url === 'https://harbormaster.fyi/' && cfg.bs.title === 'a#b', JSON.stringify(cfg.bs));
  check('TP-24 before_send returns null for a library $-event ($set)', cfg.bs && cfg.bs.libraryEvent === 'null', JSON.stringify(cfg.bs));
  check('TP-24 before_send keeps page_open, hash stripped', cfg.bs && cfg.bs.ownSame && cfg.bs.ownUrl === 'https://harbormaster.fyi/', JSON.stringify(cfg.bs));
  check('TP-24 before_send also strips the hash from $set_once.$initial_current_url',
    cfg.bs && cfg.bs.initial === 'https://harbormaster.fyi/', JSON.stringify(cfg.bs));
  check('TP-23/24 stub context: no page errors', a.errors.length === 0, a.errors.join(' | '));
  await a.c.close();
}

// TP-23: events sent before array.js arrives are flushed exactly once, in order, after it loads
{
  let release;
  const gate = new Promise(r => { release = r; });
  const a = await anaContext({ key: 'phc_test' }, gate);
  await a.p.goto(`file://${dir}/index.html#s=queue&p=4`, { waitUntil: 'domcontentloaded' });
  await a.p.waitForFunction(hasBoard, null, { timeout: 5000 }).catch(() => {});
  await a.p.click('#newBoard');
  await a.p.click('#players button[data-n="5"]');
  const early = await a.p.evaluate(() => !!window.__ph);
  release();
  const loaded = await phReady(a.p);
  await a.p.waitForTimeout(200);
  const ev = await phEvents(a.p);
  check('TP-23 queue: stub had not loaded when the clicks happened', early === false);
  check('TP-23 queue: page_open, board_new, players_set each arrive once, in order, after load',
    loaded && JSON.stringify(ev.map(e => e.n)) === JSON.stringify(['page_open', 'board_new', 'players_set']), JSON.stringify(ev.map(e => e.n)));
  check('TP-23 queue: queued players_set carries players 5', ev[2] && ev[2].p.players === 5, JSON.stringify(ev[2]));
  await a.c.close();
}

// TP-25(a): array.js fails to load; the page still works and nothing throws
{
  const a = await anaContext({ key: 'phc_test' }, 'abort');
  await a.p.goto(`file://${dir}/index.html#s=abortcase&p=4`);
  const drew = await a.p.waitForFunction(hasBoard, null, { timeout: 5000 }).then(() => true, () => false);
  check('TP-25a board draws when array.js is aborted', drew);
  const q = () => a.p.evaluate(() => ({ seed: document.getElementById('seedLabel').textContent,
    hexes: document.querySelectorAll('#board polygon').length, theme: document.documentElement.dataset.theme }));
  const b0 = await q();
  await a.p.click('#newBoard').catch(() => {});
  const b1 = await q();
  check('TP-25a new board changes the seed', b1.seed !== b0.seed, JSON.stringify([b0.seed, b1.seed]));
  await a.p.click('#players button[data-n="6"]').catch(() => {});
  check('TP-25a players 6 changes hex count to 30', (await q()).hexes === 30, `got ${(await q()).hexes}`);
  await a.p.click('#theme').catch(() => {});
  check('TP-25a theme toggles', (await q()).theme !== b1.theme);
  for (const sel of ['#reroll', '#noPorts', '#allRes', '#copy', '#saveImg', '#print', '#map button[data-map="sea"]', '#mode button[data-mode="board"]', '#today']) {
    await a.p.click(sel).catch(() => {});
  }
  await a.p.waitForTimeout(300);
  check('TP-25a zero page errors with array.js aborted', a.errors.length === 0, a.errors.join(' | '));
  await a.c.close();
}

// TP-25(b)/(c): no override, or an override with an empty key: nothing loads, nothing is requested
for (const [label, override] of [['(b) no override', undefined], ['(c) empty key', { key: '' }]]) {
  const a = await anaContext(override);
  await a.p.goto(`file://${dir}/index.html#s=offcase&p=4`);
  await a.p.waitForFunction(hasBoard, null, { timeout: 5000 }).catch(() => {});
  await a.p.click('#newBoard');
  await a.p.click('#players button[data-n="5"]');
  await a.p.click('#theme');
  await a.p.waitForTimeout(300);
  const el = await a.p.evaluate(() => document.querySelectorAll('script[src*="posthog"]').length);
  check(`TP-25${label}: zero requests to any posthog.com host`, a.requests.length === 0, JSON.stringify(a.requests));
  check(`TP-25${label}: no script[src*="posthog"] element`, el === 0, `got ${el}`);
  check(`TP-25${label}: zero page errors`, a.errors.length === 0, a.errors.join(' | '));
  await a.c.close();
}

// TP-50 (stub half, D-043): a tagged link from a post draws, keeps the canonical, sends one page_open.
// The live half (does the real library put utm_source on page_open?) is test/test_analytics_live.mjs.
{
  const a = await anaContext({ key: 'phc_test' });
  const loaded = await phOpen(a.p, '?utm_source=x#s=abc&p=4');
  check('TP-50 tagged link draws a board', await a.p.evaluate(hasBoard));
  check('TP-50 canonical stays https://harbormaster.fyi/',
    await a.p.evaluate(() => document.querySelector('link[rel=canonical]').href) === 'https://harbormaster.fyi/');
  const ev = await phEvents(a.p);
  check('TP-50 exactly one page_open on the tagged link, shared true',
    loaded && ev.length === 1 && ev[0].n === 'page_open' && ev[0].p.shared === true, JSON.stringify(ev));
  check('TP-50 page_open props on the tagged link',
    ev[0] && canon(ev[0].p) === canon({ players: 4, mode: 'fair', map: 'classic', shared: true, today: false }), JSON.stringify(ev[0]));
  check('TP-50 zero page errors on the tagged link', a.errors.length === 0, a.errors.join(' | '));
  await a.c.close();
}

// --- 14. footer: tracking FAQ and the feedback link (TP-51, TP-52; D-044, D-045) ---
const TRACK_Q = 'Any tracking?';
const TRACK_A = 'No cookies, no accounts, no ads. Just anonymous counts so I know what gets used.';
await load('#s=footer&p=4');
// TP-51: the sixth FAQ entry, on the page and in the FAQPage JSON-LD, word for word
{
  const f = await page.evaluate(() => {
    const ps = [...document.querySelectorAll('footer details.fold > p')];
    const last = ps[ps.length - 1];
    const b = last && last.querySelector('b');
    const rest = last && b ? last.textContent.slice(last.textContent.indexOf(b.textContent) + b.textContent.length) : null;
    let ld = null, err = null;
    for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
      try { const j = JSON.parse(s.textContent); if (j['@type'] === 'FAQPage') ld = j; } catch (e) { err = String(e); }
    }
    const me = ld ? ld.mainEntity : [];
    const lastQ = me[me.length - 1];
    return { pCount: ps.length, b: b && b.textContent, rest: rest && rest.replace(/\s+/g, ' ').trim(), err,
      ldCount: me.length, ldName: lastQ && lastQ.name, ldText: lastQ && lastQ.acceptedAnswer && lastQ.acceptedAnswer.text,
      ldTypes: lastQ && [lastQ['@type'], lastQ.acceptedAnswer && lastQ.acceptedAnswer['@type']] };
  });
  check('TP-51 footer FAQ has exactly six <p> entries', f.pCount === 6, `got ${f.pCount}`);
  check('TP-51 every ld+json block parses', f.err === null, f.err);
  check('TP-51 FAQPage JSON-LD has six mainEntity items', f.ldCount === 6, `got ${f.ldCount}`);
  check('TP-51 last FAQ <p> question is the D-044 text', f.b === TRACK_Q, JSON.stringify(f.b));
  check('TP-51 last FAQ <p> answer is the D-044 text', f.rest === TRACK_A, JSON.stringify(f.rest));
  check('TP-51 last JSON-LD item name matches the <b> text', f.ldName === TRACK_Q && f.ldName === f.b, JSON.stringify(f.ldName));
  check('TP-51 last JSON-LD item answer matches the <p> answer', f.ldText === TRACK_A && f.ldText === f.rest, JSON.stringify(f.ldText));
  check('TP-51 last JSON-LD item is Question/Answer', JSON.stringify(f.ldTypes) === '["Question","Answer"]', JSON.stringify(f.ldTypes));
}
// TP-52: the feedback link: place, text, attributes, visibility in both schemes, hidden in print
{
  const fb = await page.evaluate(() => {
    const a = document.getElementById('feedback');
    if (!a) return null;
    const prev = a.previousSibling;
    return { tag: a.tagName, inFooter: !!a.closest('footer'), inDetails: !!a.closest('details'),
      text: a.textContent, prev: prev && prev.nodeType === 3 ? prev.textContent.replace(/\s+/g, ' ') : null,
      target: a.target, rel: a.getAttribute('rel') || '', href: a.href };
  });
  check('TP-52 #feedback exists', fb !== null);
  if (fb) {
    check('TP-52 #feedback is an <a>', fb.tag === 'A', fb.tag);
    check('TP-52 #feedback is inside <footer>', fb.inFooter);
    check('TP-52 #feedback is outside the FAQ <details>', !fb.inDetails);
    check('TP-52 #feedback text is "Tell me."', fb.text === 'Tell me.', JSON.stringify(fb.text));
    check('TP-52 text before #feedback ends with "What\'s missing? "', !!fb.prev && fb.prev.endsWith("What's missing? "), JSON.stringify(fb.prev));
    check('TP-52 #feedback target _blank', fb.target === '_blank', fb.target);
    check('TP-52 #feedback rel contains noopener', fb.rel.split(/\s+/).includes('noopener'), fb.rel);
    check('TP-52 #feedback href is https', fb.href.startsWith('https://'), fb.href);
    // expected RED until the real form URL replaces the placeholder at landing (D-045)
    check('TP-52 #feedback href is the real form (no PENDING / example placeholder)',
      !fb.href.includes('PENDING') && !fb.href.includes('example'), fb.href);
  }
  const vis = () => page.evaluate(() => {
    const a = document.getElementById('feedback');
    if (!a) return { ok: false };
    const r = a.getBoundingClientRect();
    let chainShown = true;
    for (let n = a; n; n = n.parentElement) if (getComputedStyle(n).display === 'none') chainShown = false;
    return { ok: r.width > 0 && r.height > 0 && chainShown, w: r.width, h: r.height, chainShown, theme: document.documentElement.dataset.theme };
  });
  for (const scheme of ['dark', 'light']) {
    await page.emulateMedia({ colorScheme: scheme });
    const v = await vis();
    check(`TP-52 #feedback visible under colorScheme ${scheme}`, v.ok, JSON.stringify(v));
  }
  await page.emulateMedia({ media: 'print' });
  const pr = await page.evaluate(() => {
    const a = document.getElementById('feedback');
    return { offsetParent: a ? a.offsetParent : 'missing', footer: getComputedStyle(document.querySelector('footer')).display };
  });
  check('TP-52 #feedback hidden in print (offsetParent null, footer display none)', pr.offsetParent === null && pr.footer === 'none', JSON.stringify(pr));
  await page.emulateMedia({ media: null, colorScheme: null });
}
// TP-52: one click sends exactly one feedback_click; nothing leaves the machine; the page stays put
{
  const a = await anaContext({ key: 'phc_test' });
  const outbound = [];
  // registered last, so it wins over anaContext's routes for every non-file URL except the array.js stub
  await a.c.route(u => u.protocol !== 'file:' && !/\/static\/array\.js$/.test(u.pathname), r => { outbound.push(r.request().url()); return r.abort(); });
  const popups = [];
  a.c.on('page', pg => { popups.push(pg); });
  await phOpen(a.p, '#s=fbtest&p=5&map=sea');
  const url0 = a.p.url();
  const n0 = (await phEvents(a.p)).length;
  const hasLink = await a.p.evaluate(() => !!document.getElementById('feedback'));
  if (hasLink) await a.p.click('#feedback');
  await a.p.waitForTimeout(400);
  for (const pg of popups) await pg.close().catch(() => {});
  const added = (await phEvents(a.p)).slice(n0);
  check('TP-52 one click sends exactly one feedback_click', added.length === 1 && added[0].n === 'feedback_click', JSON.stringify(added));
  check('TP-52 feedback_click props are exactly {players, mode, map}',
    added[0] && canon(added[0].p) === canon({ players: 5, mode: 'fair', map: 'sea' }), JSON.stringify(added[0]));
  check('TP-52 feedback_click carries no seed', added.every(e => !JSON.stringify(e.p).includes('fbtest')), JSON.stringify(added));
  check('TP-52 page URL unchanged after the click', a.p.url() === url0, `${url0} -> ${a.p.url()}`);
  check('TP-52 the click opened a new tab (target _blank)', popups.length === 1, `got ${popups.length}`);
  // the new tab's navigation to the form host was intercepted by the abort route above, so it never left
  check('TP-52 the new tab\'s request to the form host was intercepted and aborted',
    popups.length === 0 || outbound.some(u => /forms\.gle|docs\.google\.com|tally\.so|example/.test(u)), JSON.stringify(outbound));
  check('TP-52 click context: zero page errors', a.errors.length === 0, a.errors.join(' | '));
  await a.c.close();
}

// --- 15. Step 3c tidy pass (TP-54, TP-55, TP-57, TP-60, TP-61; D-050..D-053, D-056, D-057) ---
const shown = (p, sel) => p.evaluate(s => { const e = document.querySelector(s); return !!e && e.checkVisibility(); }, sel);
const phone = async (hash, init) => {
  const c = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ['clipboard-read', 'clipboard-write'] });
  if (init) await c.addInitScript(init);
  const p = await c.newPage();
  p.on('pageerror', e => check('no page errors (3c)', false, String(e)));
  await p.goto(`file://${dir}/index.html${hash}`);
  await p.waitForFunction(hasBoard);
  return { c, p };
};
const waitLabel = (p, id, label) => p.waitForFunction(([i, l]) =>
  document.getElementById(i).textContent === l, [id, label], { timeout: 12000 }).then(() => true, () => false);

// TP-54 (D-050): one row of icon tiles
{
  const { c, p } = await phone('#s=tiles&p=4', () => { navigator.canShare = () => true; navigator.share = async () => {}; });
  const tiles = () => p.evaluate(() => [...document.querySelectorAll('.row-sec .btn')]
    .filter(b => getComputedStyle(b).display !== 'none').map(b => {
      const r = b.getBoundingClientRect();
      return { id: b.id, top: Math.round(r.top), w: r.width, h: r.height,
        svgs: b.querySelectorAll(':scope > svg[aria-hidden="true"]').length, tl: b.querySelectorAll(':scope > .tl').length };
    }));
  let t = await tiles();
  check('TP-54 fair: five tiles, order reroll,today,copy,saveImg,print',
    JSON.stringify(t.map(x => x.id)) === JSON.stringify(['reroll', 'today', 'copy', 'saveImg', 'print']), JSON.stringify(t.map(x => x.id)));
  check('TP-54 fair: the tiles share one top edge at 390px', new Set(t.map(x => x.top)).size === 1, JSON.stringify(t.map(x => x.top)));
  check('TP-54 every tile is at least 44x44', t.every(x => x.w >= 44 && x.h >= 44), JSON.stringify(t.map(x => [x.w, x.h])));
  check('TP-54 every tile holds one svg[aria-hidden] and one .tl', t.every(x => x.svgs === 1 && x.tl === 1), JSON.stringify(t));
  check('TP-54 390px: no horizontal scroll', await p.evaluate(() => document.documentElement.scrollWidth <= 390));
  await p.click('#copy .tl');
  check('TP-54 #copy shows its feedback in the label', await waitLabel(p, 'copy', 'Copied ✓'));
  check('TP-54 #copy: back to "Copy link" after the feedback', await waitLabel(p, 'copy', 'Copy link'));
  check('TP-54 #copy: icon still there', await p.evaluate(() => !!document.querySelector('#copy > svg')));
  await p.click('#saveImg svg');
  check('TP-54 #saveImg: back to "Save image" after the export', await waitLabel(p, 'saveImg', 'Save image'));
  check('TP-54 #saveImg: icon still there', await p.evaluate(() => !!document.querySelector('#saveImg > svg')));
  await p.click('#mode button[data-mode="board"]');
  t = await tiles();
  check('TP-54 Board only: four tiles on one top edge',
    t.length === 4 && new Set(t.map(x => x.top)).size === 1 && !t.some(x => x.id === 'reroll'), JSON.stringify(t.map(x => [x.id, x.top])));
  await c.close();
}

// TP-55 (D-051): the fairness note is a closed <details>, headline as summary
{
  const { c, p } = await phone('#s=note&p=4');
  const note = () => p.evaluate(() => {
    const d = document.querySelector('#fairCard > details');
    const s = d && d.querySelector(':scope > summary');
    return { d: !!d, open: d ? d.open : null, fl: !!s && s.classList.contains('fl'),
      h: s ? s.getBoundingClientRect().height : 0, detail: !!d && d.querySelector('small').checkVisibility() };
  });
  let n = await note();
  check('TP-55 #fairCard holds a closed <details> whose summary is the .fl headline', n.d && n.open === false && n.fl, JSON.stringify(n));
  check('TP-55 summary at least 44px tall', n.h >= 44, `got ${n.h}`);
  check('TP-55 detail not rendered while closed', n.detail === false);
  await p.click('#fairCard summary');
  n = await note();
  check('TP-55 a click opens it and renders the detail', n.open === true && n.detail === true, JSON.stringify(n));
  await p.click('#reroll');
  check('TP-55 still open after #reroll', (await note()).open === true);
  await p.click('#newBoard');
  check('TP-55 still open after #newBoard', (await note()).open === true);
  await p.goto('about:blank');
  await p.goto(`file://${dir}/index.html#s=note&p=4&a5=1`);
  await p.waitForFunction(hasBoard);
  check('TP-55 closed note: textContent still carries "All 5 resources each" / "roads fill the gaps"',
    await p.evaluate(() => !document.querySelector('#fairCard details').open
      && /All 5 resources each|roads fill the gaps/.test(document.getElementById('fairCard').textContent)));
  await p.click('#mode button[data-mode="board"]');
  check('TP-55 closed note in Board only: textContent still carries "snake draft … ±N"',
    await p.evaluate(() => !document.querySelector('#fairCard details').open
      && /snake draft.*±\d/s.test(document.getElementById('fairCard').textContent)));
  await c.close();
}

// TP-57 (D-053): footer is the FAQ fold plus one line of links; setup text lives in the cheat sheet
{
  const norm = x => x.replace(/\s+/g, ' ').trim();
  const SETUP_CLASSIC = 'Physical setup: lay tiles row by row as shown, tokens on top, robber on the desert. Ports are fixed to match the printed frame (photo-verified, both 4-player and 5-6 player) — rotate your frame so the port sequence lines up with the drawn board, then everything matches.';
  const SETUP_SEA = 'Physical setup: assemble the Seafarers frame per the "Heading for New Shores" scenario diagram, then copy this board — the drawn shape, harbor positions, tile pools, and the two number-token sets all follow the official scenario; only the placement is balanced-random.';
  const REDRAW = 'Re-draw spots keeps the board and only re-deals the starting settlements and roads.';
  const { c, p } = await phone('#s=foot&p=4');
  const f = await p.evaluate(() => {
    const ft = document.querySelector('footer');
    // D-059: the tip link has its own line between the fold and the link line
    const outside = [...ft.childNodes].filter(n => !(n.nodeType === 1 && n.matches('details.fold, p.tip'))).map(n => n.textContent).join('');
    const line = ft.querySelector(':scope > p.links');
    const lis = [...document.querySelectorAll('#methodCard > ul:first-of-type > li')];
    return { kids: [...ft.children].map(e => e.tagName.toLowerCase() + (e.className ? '.' + e.className : '')),
      outside, line: line ? line.textContent : null,
      gh: !!(line && line.querySelector('a[href="https://github.com/sushobhith/harbormaster"]')),
      ghText: line && line.querySelector('a[href="https://github.com/sushobhith/harbormaster"]')?.textContent,
      fb: !!(line && line.querySelector('#feedback')),
      last3: lis.slice(-3).map(l => ({ cls: l.className, t: l.textContent })) };
  });
  check('TP-57 footer children are the FAQ fold, the tip line, then the link line (D-059)', JSON.stringify(f.kids) === JSON.stringify(['details.fold', 'p.tip', 'p.links']), JSON.stringify(f.kids));
  check('TP-57 footer text outside the fold and the tip line is only the link line', norm(f.outside) === norm(f.line || 'x'), JSON.stringify(f.outside));
  check('TP-57 link line holds the GitHub link and #feedback', f.gh && f.fb);
  check('TP-57 (D-058) p.links text is exactly "GitHub · What\'s missing? Tell me."',
    norm(f.line || '') === "GitHub · What's missing? Tell me." && norm(f.outside) === norm(f.line || ''), JSON.stringify(norm(f.line || '')));
  check('TP-57 (D-058) the GitHub link text is "GitHub"', f.ghText === 'GitHub', JSON.stringify(f.ghText));
  check('TP-57 cheat sheet ends with the classic setup paragraph, word for word',
    f.last3[0] && f.last3[0].cls === 'classic-only' && norm(f.last3[0].t) === SETUP_CLASSIC, JSON.stringify(f.last3[0]));
  check('TP-57 then the Seafarers setup paragraph, word for word',
    f.last3[1] && f.last3[1].cls === 'sea-only' && norm(f.last3[1].t) === SETUP_SEA, JSON.stringify(f.last3[1]));
  check('TP-57 then the Re-draw sentence, word for word', f.last3[2] && norm(f.last3[2].t) === REDRAW, JSON.stringify(f.last3[2]));
  await p.click('#methodCard > summary');
  const vis = () => p.evaluate(() => [...document.querySelectorAll('#methodCard > ul:first-of-type > li')].slice(-3).map(l => l.checkVisibility()));
  check('TP-57 classic: classic setup shown, Seafarers setup hidden, Re-draw shown', JSON.stringify(await vis()) === '[true,false,true]', JSON.stringify(await vis()));
  await p.click('#map button[data-map="sea"]');
  check('TP-57 Seafarers: classic setup hidden, Seafarers setup shown, Re-draw shown', JSON.stringify(await vis()) === '[false,true,true]', JSON.stringify(await vis()));
  await c.close();
}

// TP-60 (D-056): options above the players; player rows collapse on phones
{
  const { c, p } = await phone('#s=rows&p=4');
  const rows = () => p.evaluate(() => [...document.querySelectorAll('#playerCards > .player')].map(d => ({
    tag: d.tagName.toLowerCase(), pi: d.dataset.pi, open: d.open,
    h: d.querySelector(':scope > summary')?.getBoundingClientRect().height ?? 0,
    turn: d.querySelector(':scope > summary .turn')?.textContent ?? null,
    name: !!d.querySelector(':scope > summary .head b'), pips: !!d.querySelector(':scope > summary .pips'),
    spots: d.querySelector('.spots').checkVisibility() })));
  const pos = await p.evaluate(() => ['.row-sec', '#options', '#playerCards'].map(s => document.querySelector(s).getBoundingClientRect().top));
  check('TP-60 390px: .row-sec, then #options, then #playerCards', pos[0] < pos[1] && pos[1] < pos[2], JSON.stringify(pos));
  let r = await rows();
  check('TP-60 every .player is a closed <details> at 390px', r.length === 4 && r.every(x => x.tag === 'details' && x.open === false), JSON.stringify(r));
  check('TP-60 summary at least 44px with turn numeral, name and .pips',
    r.every((x, i) => x.h >= 44 && x.turn === String(i + 1) && x.name && x.pips), JSON.stringify(r));
  check('TP-60 .spots not rendered while closed', r.every(x => !x.spots));
  const pi = r[1].pi;
  await p.click('#playerCards > .player:nth-child(2) > summary');
  r = await rows();
  check('TP-60 a click opens that row and renders its .spots', r[1].open && r[1].spots && !r[0].open, JSON.stringify(r));
  const openByPi = async () => (await rows()).filter(x => x.open).map(x => x.pi);
  await p.click('#reroll');
  check('TP-60 the opened row (by player) stays open after #reroll', JSON.stringify(await openByPi()) === JSON.stringify([pi]), JSON.stringify(await openByPi()));
  await p.click('#newBoard');
  check('TP-60 ... and after #newBoard', JSON.stringify(await openByPi()) === JSON.stringify([pi]), JSON.stringify(await openByPi()));
  await p.evaluate(() => dispatchEvent(new Event('beforeprint')));
  check('TP-60 after beforeprint every row is open', (await rows()).every(x => x.open));
  await p.evaluate(() => dispatchEvent(new Event('afterprint')));
  await p.waitForTimeout(50);
  check('TP-60 after afterprint each row is back', JSON.stringify(await openByPi()) === JSON.stringify([pi]), JSON.stringify(await openByPi()));
  await p.click('#reroll');
  check('TP-60 print did not record its opening as the visitor\'s choice', JSON.stringify(await openByPi()) === JSON.stringify([pi]), JSON.stringify(await openByPi()));
  await p.click('#mode button[data-mode="board"]');
  check('TP-60 Board only: .boardnote is not a <details>', await p.evaluate(() => {
    const b = document.querySelector('#playerCards .boardnote'); return !!b && b.tagName !== 'DETAILS' && !b.closest('details'); }));
  await c.close();
  const d = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const q = await d.newPage();
  await q.goto(`file://${dir}/index.html#s=rows&p=6`);
  await q.waitForFunction(hasBoard);
  const wide = await q.evaluate(() => [...document.querySelectorAll('#playerCards > .player')].map(x => x.open));
  check('TP-60 1280px: all six rows open', wide.length === 6 && wide.every(Boolean), JSON.stringify(wide));
  await q.click('#playerCards > .player:nth-child(1) > summary');
  await q.click('#newBoard');
  const wide2 = await q.evaluate(() => [...document.querySelectorAll('#playerCards > .player')].filter(x => !x.open).length);
  check('TP-60 1280px: a row the visitor closed stays closed after #newBoard', wide2 === 1, `closed ${wide2}`);
  await d.close();
}

// TP-61 (D-057): a failed clipboard write shows the link under the tiles; the classic cheat sheet has no Seafarers list
{
  const { c, p } = await phone('#s=fallback&p=5&map=sea', () => {
    navigator.clipboard.writeText = () => Promise.reject(new Error('denied'));
  });
  const orig = await p.evaluate(() => document.getElementById('board').innerHTML);
  check('TP-61 #copyFallback hidden at load', !(await shown(p, '#copyFallback')));
  await p.click('#copy');
  await p.waitForTimeout(100);
  const st = await p.evaluate(() => ({ label: document.getElementById('copy').textContent,
    fb: document.getElementById('copyFallback').textContent }));
  check('TP-61 #copy still reads "Copy link" when the write fails', st.label === 'Copy link', st.label);
  check('TP-61 #copyFallback visible', await shown(p, '#copyFallback'));
  check('TP-61 #copyFallback text is the link', st.fb === `file://${dir}/index.html#s=fallback&p=5&map=sea`, st.fb);
  const r = await c.newPage();
  await r.goto(st.fb);
  await r.waitForFunction(hasBoard);
  check('TP-61 the fallback link reopens the identical board', await r.evaluate(() => document.getElementById('board').innerHTML) === orig);
  await r.close();
  await p.click('#reroll');
  check('TP-61 #reroll keeps the fallback line', await shown(p, '#copyFallback'));
  await p.click('#newBoard');
  check('TP-61 hidden after #newBoard', !(await shown(p, '#copyFallback')));
  await p.click('#copy');
  await p.waitForTimeout(100);
  await p.emulateMedia({ media: 'print' });
  check('TP-61 hidden in print', await p.evaluate(() => getComputedStyle(document.getElementById('copyFallback')).display === 'none'));
  await p.emulateMedia({ media: 'screen' });
  await p.evaluate(() => { navigator.clipboard.writeText = async () => {}; });
  await p.click('#copy');
  await p.waitForTimeout(100);
  check('TP-61 hidden again after a successful copy', !(await shown(p, '#copyFallback')));
  await p.click('#map button[data-map="classic"]');
  await p.click('#methodCard > summary');
  check('TP-61 classic: the opened cheat sheet renders no .sea-only list',
    await p.evaluate(() => [...document.querySelectorAll('#methodCard ul.sea-only')].every(u => !u.checkVisibility())));
  await p.click('#map button[data-map="sea"]');
  check('TP-61 Seafarers: the .sea-only list renders', await p.evaluate(() => [...document.querySelectorAll('#methodCard ul.sea-only')].some(u => u.checkVisibility())));
  await c.close();
}

// TP-58 (D-054): section_seen, once per section per page load, analytics on only
{
  const a = await anaContext({ key: 'phc_test' });
  await a.p.setViewportSize({ width: 390, height: 844 });
  await phOpen(a.p, '#s=seen&p=4');
  await a.p.waitForTimeout(300);
  const seen = async () => (await phAll(a.p)).filter(e => e.n === 'section_seen');
  let s0 = await seen();
  check('TP-58 390px: no footer section_seen before scrolling', !s0.some(e => e.p.section === 'footer'), JSON.stringify(s0));
  await a.p.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await a.p.waitForTimeout(400);
  let s1 = await seen();
  for (const sec of ['cards', 'options', 'footer']) {
    const ev = s1.filter(e => e.p.section === sec);
    check(`TP-58 after scrolling to the bottom: section_seen ${sec} sent exactly once`, ev.length === 1, JSON.stringify(s1));
    check(`TP-58 section_seen ${sec} props are {section, players, mode, map}`,
      ev[0] && canon(ev[0].p) === canon({ section: sec, players: 4, mode: 'fair', map: 'classic' }), JSON.stringify(ev[0]));
  }
  for (let i = 0; i < 2; i++) {
    await a.p.evaluate(() => window.scrollTo(0, 0)); await a.p.waitForTimeout(200);
    await a.p.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)); await a.p.waitForTimeout(200);
  }
  await a.p.click('#newBoard');
  await a.p.waitForTimeout(200);
  check('TP-58 scrolling up and down again (and a new board) sends nothing more', (await seen()).length === s1.length, JSON.stringify(await seen()));
  check('TP-58 stub context: no page errors', a.errors.length === 0, a.errors.join(' | '));
  await a.c.close();
  const countIO = () => {
    window.__ioCount = 0;
    const Orig = window.IntersectionObserver;
    window.IntersectionObserver = function (...args) { window.__ioCount++; return new Orig(...args); };
  };
  const off = await browser.newContext();
  await off.addInitScript(countIO);
  const op = await off.newPage();
  await op.goto(`file://${dir}/index.html#s=seen&p=4`);
  await op.waitForFunction(hasBoard);
  check('TP-58 analytics off: no IntersectionObserver is created', await op.evaluate(() => window.__ioCount) === 0, String(await op.evaluate(() => window.__ioCount)));
  await off.close();
  const on = await anaContext({ key: 'phc_test' });
  await on.c.addInitScript(countIO);
  await phOpen(on.p, '#s=seen&p=4');
  check('TP-58 analytics on: exactly one IntersectionObserver', await on.p.evaluate(() => window.__ioCount) === 1, String(await on.p.evaluate(() => window.__ioCount)));
  await on.c.close();
}

// --- 16. Tip link (TP-27, TP-59; D-055, D-059) ---
const TIP_URL = 'https://buymeacoffee.com/harbormaster';
// every context here blocks the network: nothing is fetched from the tip host or anywhere else
const tipCtx = async (init, opts = {}) => {
  const c = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ['clipboard-read', 'clipboard-write'], ...opts });
  const outbound = [];
  await c.route(u => u.protocol !== 'file:', r => { outbound.push(r.request().url()); return r.abort(); });
  await c.addInitScript(() => { window.print = () => {}; });
  if (init) await c.addInitScript(init);
  const errors = [];
  const p = await c.newPage();
  p.on('pageerror', e => errors.push(String(e)));
  return { c, p, outbound, errors };
};
const tipOpen = async (p, hash = '#s=tip&p=4') => { await p.goto(`file://${dir}/index.html${hash}`); await p.waitForFunction(hasBoard); };
const tipShown = p => p.evaluate(() => { const t = document.getElementById('tipLine'); return !t.hidden && t.checkVisibility(); });
const saveDone = p => p.waitForFunction(() => document.getElementById('saveImg').textContent === 'Save image', null, { timeout: 15000 }).catch(() => {});

// TP-27: both links, both themes; hidden under print media
for (const scheme of ['light', 'dark']) {
  const t = await tipCtx(null, { colorScheme: scheme });
  await tipOpen(t.p);
  await t.p.click('#copy');
  await t.p.waitForTimeout(150);
  const links = await t.p.evaluate(() => ['tipLink', 'tipLinkFoot', 'tipLinkTop'].map(id => {
    const a = document.getElementById(id);
    return a && { id, vis: a.checkVisibility(), text: a.textContent.trim(), href: a.getAttribute('href'), target: a.target,
      rel: (a.getAttribute('rel') || '').split(/\s+/), svgs: a.querySelectorAll('svg[aria-hidden="true"]').length,
      label: a.getAttribute('aria-label'), title: a.getAttribute('title'),
      theme: document.documentElement.dataset.theme };
  }));
  for (const l of links) {
    check(`TP-27 ${scheme}: #${l?.id} visible`, !!l && l.vis, JSON.stringify(l));
    if (l?.id === 'tipLinkTop') // D-060: an icon link, named by aria-label and title
      check(`TP-27 ${scheme}: #tipLinkTop aria-label and title "Buy me a coffee", no visible text`,
        l.label === 'Buy me a coffee' && l.title === 'Buy me a coffee' && l.text === '', JSON.stringify(l));
    else check(`TP-27 ${scheme}: #${l?.id} text "Buy me a coffee"`, !!l && l.text === 'Buy me a coffee', JSON.stringify(l?.text));
    check(`TP-27 ${scheme}: #${l?.id} href ${TIP_URL}`, !!l && l.href === TIP_URL, l?.href);
    check(`TP-27 ${scheme}: #${l?.id} target _blank, rel noopener`, !!l && l.target === '_blank' && l.rel.includes('noopener'), JSON.stringify(l));
    check(`TP-27 ${scheme}: #${l?.id} holds one svg[aria-hidden] (the cup)`, !!l && l.svgs === 1, `got ${l?.svgs}`);
  }
  check(`TP-27 ${scheme}: three links have the accessible name "Buy me a coffee"`,
    await t.p.getByRole('link', { name: 'Buy me a coffee', exact: true }).count() === 3);
  const g = await t.p.evaluate(() => {
    const rgb = c => c.match(/[\d.]+/g).slice(0, 3).map(Number);
    const lum = ([r, g, b]) => { const f = x => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
    const a = lum(rgb(getComputedStyle(document.querySelector('#tipLinkTop svg')).stroke)); // stroke="currentColor", resolved
    const b = lum(rgb(getComputedStyle(document.body).backgroundColor));
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
  check(`TP-27 ${scheme}: #tipLinkTop icon stroke vs ground >= 3:1 as a graphic (${g.toFixed(2)})`, g >= 3);
  check(`TP-27 ${scheme}: theme is ${scheme === 'dark' ? 'dark' : 'light'}`, links[0] && links[0].theme === (scheme === 'dark' ? 'dark' : 'light'), links[0]?.theme);
  await t.p.emulateMedia({ media: 'print' });
  check(`TP-27 ${scheme}: all three links hidden under print media`, await t.p.evaluate(() =>
    ['tipLink', 'tipLinkFoot', 'tipLinkTop'].every(id => !document.getElementById(id).checkVisibility())));
  check(`TP-27 ${scheme}: no request left the machine`, t.outbound.length === 0, JSON.stringify(t.outbound));
  await t.c.close();
}

// TP-59: when the line shows, and when it does not
{
  const t = await tipCtx();
  await tipOpen(t.p);
  check('TP-59 #tipLine hidden at load', !(await tipShown(t.p)));
  await t.p.evaluate(() => dispatchEvent(new Event('afterprint')));
  check('TP-59 afterprint without a #print click does not show it', !(await tipShown(t.p)));
  await t.p.click('#copy');
  await t.p.waitForTimeout(150);
  check('TP-59 shown after a successful #copy', await tipShown(t.p));
  await t.p.click('#reroll');
  check('TP-59 kept by #reroll', await tipShown(t.p));
  await t.p.click('#noPorts');
  check('TP-59 kept by an option toggle (#noPorts)', await tipShown(t.p));
  await t.p.click('#newBoard');
  check('TP-59 hidden after #newBoard', !(await tipShown(t.p)));
  await t.p.click('#copy');
  await t.p.waitForTimeout(150);
  check('TP-59 not shown again by a second #copy in the same page load', !(await tipShown(t.p)));
  await t.p.goto('about:blank');
  await tipOpen(t.p, '#s=tip&p=4&map=sea');
  await t.p.click('#players button[data-n="5"]');
  check('TP-59 still hidden after a player change on a fresh load', !(await tipShown(t.p)));
  check('TP-59 no request left the machine', t.outbound.length === 0, JSON.stringify(t.outbound));
  check('TP-59 zero page errors', t.errors.length === 0, t.errors.join(' | '));
  await t.c.close();
}
{
  // clipboard write fails: the fallback line, not the tip line
  const t = await tipCtx(() => { navigator.clipboard.writeText = () => Promise.reject(new Error('denied')); });
  await tipOpen(t.p);
  await t.p.click('#copy');
  await t.p.waitForTimeout(150);
  check('TP-59 not shown when the clipboard write fails', !(await tipShown(t.p)) && await t.p.evaluate(() => document.getElementById('copyFallback').checkVisibility()));
  await t.c.close();
}
for (const [label, share, want] of [['share resolved', 'ok', true], ['share sheet cancelled (AbortError)', 'abort', false], ['export error', 'error', false]]) {
  const c2 = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await c2.route(u => u.protocol !== 'file:', r => r.abort());
  await c2.addInitScript(mode => {
    navigator.canShare = () => true;
    navigator.share = async () => {
      if (mode === 'abort') throw new DOMException('cancelled', 'AbortError');
      if (mode === 'error') throw new Error('export failed');
    };
  }, share);
  const p = await c2.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push(String(e)));
  await tipOpen(p);
  await p.click('#saveImg');
  await saveDone(p);
  await p.waitForTimeout(100);
  check(`TP-59 #saveImg, ${label}: tip line ${want ? 'shown' : 'not shown'}`, (await tipShown(p)) === want);
  check(`TP-59 #saveImg, ${label}: zero page errors`, errs.length === 0, errs.join(' | '));
  await c2.close();
}
{
  // download path (no file sharing): the download starting counts as success
  const t = await tipCtx(() => { navigator.canShare = () => false; });
  await tipOpen(t.p);
  const dl = t.p.waitForEvent('download', { timeout: 15000 }).catch(() => null);
  await t.p.click('#saveImg');
  const d = await dl;
  await saveDone(t.p);
  check('TP-59 #saveImg download path: a download started', !!d);
  check('TP-59 #saveImg download path: tip line shown', await tipShown(t.p));
  await t.c.close();
}
{
  // print: shown after afterprint that follows a #print click
  const t = await tipCtx();
  await tipOpen(t.p);
  await t.p.click('#print');
  check('TP-59 #print alone (before afterprint) does not show it', !(await tipShown(t.p)));
  await t.p.evaluate(() => dispatchEvent(new Event('afterprint')));
  check('TP-59 shown after afterprint following a #print click', await tipShown(t.p));
  await t.p.emulateMedia({ media: 'print' });
  check('TP-59 #tipLine hidden in the print layout', await t.p.evaluate(() => getComputedStyle(document.getElementById('tipLine')).display === 'none'));
  await t.c.close();
}
{
  // the export contains neither link: capture the SVG the PNG is drawn from
  const t = await tipCtx(() => {
    navigator.canShare = () => true; navigator.share = async () => {};
    const orig = XMLSerializer.prototype.serializeToString;
    window.__svgs = [];
    XMLSerializer.prototype.serializeToString = function (n) { const s = orig.call(this, n); window.__svgs.push(s); return s; };
  });
  await tipOpen(t.p);
  await t.p.click('#copy');
  await t.p.waitForTimeout(150);
  await t.p.click('#saveImg');
  await saveDone(t.p);
  const svgs = await t.p.evaluate(() => window.__svgs);
  check('TP-59 the export SVG was captured', svgs.length >= 1 && svgs.some(x => x.includes('<svg')), `got ${svgs.length}`);
  check('TP-59 the export SVG contains neither tip link', svgs.every(x => !x.includes('buymeacoffee') && !x.includes('Buy me a coffee') && !x.includes('tipLink')));
  await t.c.close();
}
{
  // clicks with analytics on (stub): one tip_click each with place and state props, one new tab, page stays put
  const a = await anaContext({ key: 'phc_test' });
  const outbound = [];
  await a.c.route(u => u.protocol !== 'file:' && !/\/static\/array\.js$/.test(u.pathname), r => { outbound.push(r.request().url()); return r.abort(); });
  const tabs = [];
  a.c.on('page', pg => tabs.push(pg));
  await phOpen(a.p, '#s=tipclick&p=5&map=sea');
  await a.p.click('#copy');
  await a.p.waitForFunction(() => !document.getElementById('tipLine').hidden, null, { timeout: 5000 }).catch(() => {});
  const url0 = a.p.url();
  for (const [id, place] of [['tipLink', 'action'], ['tipLinkFoot', 'footer'], ['tipLinkTop', 'top']]) {
    const n0 = (await phEvents(a.p)).length, t0 = tabs.length;
    await a.p.click(`#${id}`);
    await a.p.waitForTimeout(400);
    const added = (await phEvents(a.p)).slice(n0);
    check(`TP-59 #${id}: exactly one tip_click`, added.length === 1 && added[0].n === 'tip_click', JSON.stringify(added));
    check(`TP-59 #${id}: props are exactly {place: ${place}, players, mode, map}`,
      added[0] && canon(added[0].p) === canon({ place, players: 5, mode: 'fair', map: 'sea' }), JSON.stringify(added[0]));
    check(`TP-59 #${id}: opened one new tab`, tabs.length === t0 + 1, `tabs ${t0} -> ${tabs.length}`);
    check(`TP-59 #${id}: the page did not navigate`, a.p.url() === url0, `${url0} -> ${a.p.url()}`);
  }
  for (const pg of tabs) await pg.close().catch(() => {});
  check('TP-59 the new tabs\' requests to the tip host were intercepted and aborted',
    outbound.length > 0 && outbound.every(u => /buymeacoffee\.com/.test(u)), JSON.stringify(outbound));
  check('TP-59 click context: zero page errors', a.errors.length === 0, a.errors.join(' | '));
  await a.c.close();
}
{
  // analytics off: a tip click throws nothing and still opens the tab
  const t = await tipCtx();
  const tabs = [];
  t.c.on('page', pg => tabs.push(pg));
  await tipOpen(t.p);
  await t.p.click('#tipLinkFoot');
  await t.p.waitForTimeout(300);
  check('TP-59 analytics off: a tip click opens one tab and throws nothing', tabs.length === 1 && t.errors.length === 0, `${tabs.length} ${t.errors.join(' | ')}`);
  await t.p.click('#tipLinkTop');
  await t.p.waitForTimeout(300);
  check('TP-59 analytics off: a #tipLinkTop click opens one more tab and throws nothing (D-060)', tabs.length === 2 && t.errors.length === 0, `${tabs.length} ${t.errors.join(' | ')}`);
  await t.c.close();
}

console.log(`\n${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
