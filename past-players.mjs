// Writes seasons/dash-players.json: for every player of the past seasons, her season averages and best game per statistic,
// shown next to this season's games in the player popup. Run by hand after a past season was rebuilt (build-season.yml does it).
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
export const nameKey = n => 'n:' + n.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().match(/[a-z]+/g).sort().join(' ');
const K = [['min', 4], ['pts', 5], ['reb', 6], ['ast', 7], ['eff', 8], ['pm', 9]], r = v => v == null ? null : Math.round(v * 1000) / 1000, sum = (L, i) => L.reduce((a, g) => a + (g[i] ?? 0), 0);
const out = {};
for (const s of readdirSync('seasons').filter(f => existsSync(`seasons/${f}/dash.json`)).sort()) {
  const d = JSON.parse(readFileSync(`seasons/${s}/dash.json`, 'utf8')), per = new Map();
  d.players.forEach((p, i) => { const G = d.plog.filter(g => g[0] === i && g[4] > 0); if (!G.length) return;
    const k = nameKey(p.n), e = per.get(k) || { pid: p.pid, L: [] }; e.pid ||= p.pid; e.L.push(...G.map(g => [...g, d.tcode[p.t]])); per.set(k, e); });
  for (const [k, { pid, L }] of per) {
    // two clubs in one season: all her games together, in the colour of the club she played most for
    const cl = {}; for (const g of L) cl[g.at(-1)] = (cl[g.at(-1)] || 0) + 1;
    const pts = sum(L, 5), ast = sum(L, 7), eff = sum(L, 8), to = sum(L, 11), ps = sum(L, 12) + .44 * sum(L, 13) + to;
    const e = { s, c: Object.entries(cl).sort((a, b) => b[1] - a[1])[0][0], n: L.length, a: { ppp: r(ps ? pts / ps : null), ato: r(to ? ast / to : null), ppe: r(eff > 0 ? pts / eff : null) }, x: {} };
    for (const [n, i] of K) { e.a[n] = r(sum(L, i) / L.length); const b = L.reduce((x, g) => g[i] > x[i] ? g : x); e.x[n] = [b[i], b[1], d.tcode[b[2]]]; }
    for (const key of [pid, k]) if (key) (out[key] ||= []).push(e);
  }
}
writeFileSync('seasons/dash-players.json', JSON.stringify(out));
console.log('seasons/dash-players.json:', Object.keys(out).filter(k => k.startsWith('n:')).length, 'players');
