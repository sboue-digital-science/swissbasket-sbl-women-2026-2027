// Draws preview.png, the 1200×630 picture shown with a shared link (WhatsApp, Facebook, LinkedIn…): the league, what the
// dashboard offers, the current top 5 of the standings (in club colours, with logos) and the date of the data.
// The standings are read from the dashboard itself (its standings race, tie-breakers included), so both always agree.
// Run after each data refresh. Needs: npm i playwright && npx playwright install --with-deps chromium
// Env: PREVIEW_LEAGUE and PREVIEW_SEASON (title), PREVIEW_HOST (address shown at the bottom).
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';

const LEAGUE = process.env.PREVIEW_LEAGUE || 'SB League Women', SEASON = process.env.PREVIEW_SEASON || '2026-27';
const HOST = process.env.PREVIEW_HOST || 'sboue-digital-science.github.io';
const TYPES = { '.html': 'text/html', '.json': 'application/json', '.js': 'text/javascript', '.png': 'image/png', '.css': 'text/css', '.ics': 'text/calendar' };
const server = createServer(async (req, res) => {
  try { const p = decodeURIComponent(req.url.split('?')[0]); const f = join(process.cwd(), p === '/' ? 'index.html' : p);
    res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); }
  catch { res.writeHead(404); res.end(); }
}).listen(8791);

const browser = await chromium.launch(process.env.PREVIEW_CHROME ? { executablePath: process.env.PREVIEW_CHROME } : {});   // PREVIEW_CHROME: an already installed Chromium (optional)
// 1. the standings, from the dashboard's own standings race (light mode, so club colours are the light-mode ones)
const dash = await browser.newPage({ viewport: { width: 1400, height: 900 }, colorScheme: 'light' });
if (process.env.PREVIEW_D3) { const d3 = await readFile(process.env.PREVIEW_D3); await dash.route('https://cdnjs.cloudflare.com/**', r => r.fulfill({ body: d3, contentType: 'text/javascript' })); }   // offline test runs only
await dash.goto('http://localhost:8791/', { waitUntil: 'networkidle' });
await dash.waitForSelector('#race g.rr');
const rows = await dash.evaluate(() => {
  const d = window.d3.selectAll('#race g.rr').data().slice().sort((a, b) => a.rk - b.rk);
  const fill = i => { const g = [...document.querySelectorAll('#race g.rr')].find(e => window.d3.select(e).datum().i === i), r = g && g.querySelector('.rb'); return r ? getComputedStyle(r).fill : '#888'; };
  return d.map(t => ({ i: t.i, n: t.n, w: t.w, l: t.l, wp: t.wp, col: fill(t.i) }));
});
const data = JSON.parse(await readFile('dash.json', 'utf8'));
const asof = new Date(data.asof + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const played = (data.games || []).length, teams = data.teams.length;
const top = rows.slice(0, 5).map(t => ({ ...t, code: data.tcode[t.i] }));
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
// 2. the card
const html = `<!DOCTYPE html><html><head><meta charset="utf-8">
<link href="https://fonts.googleapis.com/css2?family=Open+Sans:wght@400;600;700;800&display=swap" rel="stylesheet">
<style>
*{box-sizing:border-box;margin:0}body{width:1200px;height:630px;background:#141519;color:#f3f1ec;font-family:"Open Sans",system-ui,sans-serif;overflow:hidden}
.wrap{display:grid;grid-template-columns:470px 1fr;gap:44px;height:100%;padding:56px 60px 48px}
.k{font-size:20px;font-weight:600;letter-spacing:.14em;text-transform:uppercase;color:#d9a95b}
h1 .sn{color:#d9a95b}h1{font-size:62px;line-height:1.02;font-weight:800;margin:18px 0 22px;letter-spacing:-.01em}
.p{font-size:27px;line-height:1.3;color:#cfd2d8}
.left{display:flex;flex-direction:column}.foot{margin-top:auto;font-size:19px;color:#a9a7a2}.foot b{color:#f3f1ec;font-weight:600}
.panel{background:#fff;color:#191919;border-radius:22px;padding:26px 30px 18px;align-self:center}
.ph{display:flex;justify-content:space-between;align-items:baseline;font-size:21px;font-weight:700;margin-bottom:10px}.ph span{font-size:17px;font-weight:400;color:#666}
.r{display:grid;grid-template-columns:30px 46px 1fr 78px;align-items:center;gap:12px;padding:9px 0;border-top:1px solid #ececec}.r:first-of-type{border-top:0}
.rk{font-size:24px;font-weight:700;color:#666;text-align:right}.lg{width:44px;height:44px;object-fit:contain;background:#fff;border-radius:8px}
.nm{font-size:23px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.bar{height:10px;border-radius:0 5px 5px 0;margin-top:6px}
.rec{font-size:24px;font-weight:700;text-align:right;font-variant-numeric:tabular-nums}
</style></head><body><div class="wrap">
<div class="left"><div class="k">Season stats · ${teams} teams</div><h1>${esc(LEAGUE)}<br><span class="sn">${esc(SEASON).replace('-', '&#8209;')}</span></h1>
<div class="p">Standings, results, next games, team and player statistics — free and interactive.</div>
<div class="foot">Updated <b>${asof}</b> · ${played} games played<br>${esc(HOST)}</div></div>
<div class="panel"><div class="ph">Standings<span>wins–losses</span></div>
${top.map((t, k) => `<div class="r"><div class="rk">${k + 1}</div><img class="lg" src="http://localhost:8791/logos/${t.code}.png"><div><div class="nm">${esc(t.n)}</div><div class="bar" style="width:${Math.max(4, Math.round(t.wp * 100))}%;background:${t.col}"></div></div><div class="rec">${t.w}–${t.l}</div></div>`).join('')}
</div></div></body></html>`;
const card = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
await card.setContent(html, { waitUntil: 'networkidle' });
await card.evaluate(() => document.fonts.ready);
await card.screenshot({ path: 'preview.png' });
await browser.close(); server.close();
console.log(`preview.png updated (top ${top.length} of ${rows.length}, data of ${asof})`);
