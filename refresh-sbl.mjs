// Weekly refresh of SB League Women 2026-27 box scores (Node 18+, no dependencies).
//
// 1. Reads the season schedule on basketplan.ch: every phase listed in the page's competition menu
//    (preliminary phase now; the play-offs page is picked up automatically as soon as basketplan lists it).
// 2. For every game that has a final score and a FIBA LiveStats link, downloads the box score
//    ONCE and saves it as games/<game number>.json. Games already saved are never fetched again.
// 3. Rebuilds the season tables from the saved games: data.json, games.csv, teams.csv,
//    players.csv, player_games.csv.
//
// A failed download is skipped and retried at the next run; saved games are never deleted.
// 4. Cups (SBL Cup, Patrick Baumann Swiss Cup main phase): every game and round, read from the cup schedules (and other
//    parts of the same cup in their menus, never friendly games or the Swiss Cup's preliminary phase), box scores saved once
//    in cupgames/. They go only into dash.json's "cups" (brackets, next games, meetings so far, game details) and never into
//    the season tables. A cup failure never stops the refresh.
// Env: SBL_SCHEDULE (schedule URLs, comma-separated), SBL_REFETCH=26-00909,… (force re-download of listed games).
// Games saved before shot positions were kept (no "shots" field) are downloaded once more automatically.

import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync, unlinkSync } from 'node:fs';

// Season schedule: the default page shows the first phase only; the other phases (e.g. "SB League Women Playoffs for the title",
// as in 2025-26) are listed in its leagueHoldingId menu and fetched one by one. SBL_SCHEDULE=url1,url2 overrides this.
const SCHED_URL = h => `https://basketplan.ch/showLeagueSchedule.do?federationId=12&seasonId=31&cateCode=L1&sex=F&leagueHoldingId=${h}&runde=&matchDays=`;
const SCHEDULE = process.env.SBL_SCHEDULE ? process.env.SBL_SCHEDULE.split(',') : null, USED = SCHEDULE ? [...SCHEDULE] : [];
// A past season (SBL_PAST=2024-25, run inside seasons/2024-25/, see build-season.yml): its own phases on basketplan, ages at that
// season, its two cups (the women's SBL Cup is not in basketplan's menus: number found on a finalist's team page), only the dashboard files. Finished seasons do not change: the evening refresh never touches them.
const PASTS = { '2025-26': { id: 30, year: 2025, phases: [10576, 11135], cups: { sbl: 10852, pbsc: 10840 } }, '2024-25': { id: 29, year: 2024, phases: [9836, 10299, 10300, 10383], cups: { sbl: 10166, pbsc: 10071 } } };
const PAST = process.env.SBL_PAST ? PASTS[process.env.SBL_PAST] : null;
if (process.env.SBL_PAST && !PAST) throw new Error('Unknown season ' + process.env.SBL_PAST);
// one club, one name in every season: Genève LPLO (until 2025-26) is today's Ravens de Genève LPLO
const RENAME = { 'Genève LPLO': 'Ravens de Genève LPLO' }, tname = n => RENAME[n] || n;
const LS = 'https://fibalivestats.dcd.shared.geniussports.com/data/';
// SBL_PART=pre|po: rebuild dash-pre.json / dash-po.json from the saved games of one season part only
// (preliminary phase or play-offs), with the same team order as dash.json; no downloads, no CSV files.
// 2024-25 also had an intermediate phase (SBL_PART=im → dash-im.json), in two groups: places 1 to 5, and 6 to 9.
const PART = process.env.SBL_PART || '', partOf = g => /play-?off/i.test(g.phase || '') ? 'po' : /intermediate/i.test(g.phase || '') ? 'im' : 'pre';
const imGroup = g => partOf(g) !== 'im' ? 0 : /places 1\b/i.test(g.phase) ? 1 : 2;
const REFETCH = new Set((process.env.SBL_REFETCH || '').split(',').map(s => s.trim()).filter(Boolean));
const UA = { 'user-agent': 'Mozilla/5.0 (weekly stats refresh; sboue-digital-science)' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
mkdirSync('games', { recursive: true });

// ---------- schedule ----------
const txt = s => s.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
function parseSchedule(html) {
  const phases = {};
  for (const m of html.matchAll(/class="titleBar"[\s\S]*?<td[^>]*>([\s\S]*?)<\/td>[\s\S]*?leagueHoldingId=(\d+)/g))
    phases[m[2]] = txt(m[1]).replace(/^Aper\S* du match\s*/i, '').replace(/^Spiel\S*bersicht\s*/i, '').replace(/\s*\([^)]*\)\s*$/, '');
  const rows = html.split(/<tr onmouseover="highlightThisRowColor/).slice(1).map(r => r.slice(0, r.indexOf('</tr>')));
  const games = [];
  for (const r of rows) {
    const no = (r.match(/showGameOverview\.do\?gameId=(\d+)"[^>]*>\s*([\w-]+)\s*</) || []);
    if (!no[2]) continue;
    const day = r.match(/findMatchdaysById\.do\?leagueHoldingId=(\d+)[^>]*>([\s\S]*?)<\/a>/);
    const teams = [...r.matchAll(/findTeamById\.do\?teamId=(\d+)"[^>]*>([\s\S]*?)<\/a>/g)].map(m => ({ id: +m[1], name: txt(m[2]) }));
    const sc = r.match(/>\s*(\d+)\s*<\/td>\s*<td[^>]*>\s*:\s*<\/td>\s*<td[^>]*>\s*(\d+)\s*</);
    const dt = txt(r).match(/(\d\d)\.(\d\d)\.(\d\d)(?:\s+(\d\d:\d\d))?/);
    const ls = r.match(/geniussports\.com\/u\/[A-Z]+\/(\d+)/);
    const yt = r.match(/youtube\.com\/watch\?v=([A-Za-z0-9_-]{11})/);   // the game's video (code only)
    games.push({
      no: no[2], bpId: +no[1],
      date: dt ? `20${dt[3]}-${dt[2]}-${dt[1]}${dt[4] ? ' ' + dt[4] : ''}` : '',
      day: day ? txt(day[2]) : '', phase: day ? (phases[day[1]] || day[1]) : '',
      home: tname(teams[0]?.name || ''), away: tname(teams[1]?.name || ''),
      hs: sc ? +sc[1] : null, as: sc ? +sc[2] : null,
      status: sc ? 'played' : txt(r).includes('pas jou') ? 'not played' : 'other',
      ls: ls ? +ls[1] : null, yt: yt ? yt[1] : null,
    });
  }
  return games;
}

async function get(url, json) {
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { headers: UA, cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return json ? await r.json() : await r.text();
    } catch (e) { if (i === 2) throw e; await sleep(2000 * (i + 1)); }
  }
}

// ---------- one box score, kept compact ----------
function compact(g, d) {
  return {
    ...g, fetched: new Date().toISOString().slice(0, 10), attendance: d.attendance ?? null,
    tm: [1, 2].map(k => {
      const t = d.tm[k], o = { name: t.name, shortName: t.shortName, code: t.code, coach: t.coach, score: t.score,
        // shots: [x, y (0–100 across the full court), made, 2 or 3, period, shirt number]
        shots: (t.shot || []).map(z => [Math.round(+z.x * 10) / 10, Math.round(+z.y * 10) / 10, +z.r ? 1 : 0, z.actionType === '3pt' ? 3 : 2, +z.per || 0, String(z.shirtNumber ?? '')]),
        q: Object.keys(t).filter(x => /^p\d+_score$/.test(x)).sort((a, b) => parseInt(a.slice(1)) - parseInt(b.slice(1))).map(x => t[x]) };
      for (const x in t) if (x.startsWith('tot_')) o[x] = t[x];
      o.pl = Object.values(t.pl || {}).map(p => {
        const q = { firstName: p.firstName, familyName: p.familyName, name: p.name, no: p.shirtNumber, pos: p.playingPosition, starter: p.starter };
        for (const x in p) if (/^s[A-Z]/.test(x)) q[x] = p[x];
        return q;
      });
      return o;
    }),
  };
}

// ---------- main ----------
const sched = [];
if (PART) {   // season part: the schedule as saved in dash.json by the full run (no network needed)
  const B = JSON.parse(readFileSync('dash.json', 'utf8'));
  for (const f of B.fixtures) sched.push({ no: '', date: f.date, day: f.day, phase: f.po ? 'Playoffs' : f.im ? (f.im === 1 ? 'Intermediate phase places 1' : 'Intermediate phase places 6') : 'Preliminary phase', home: B.teams[f.h], away: B.teams[f.a],
    hs: f.hs, as: f.as, status: f.hs != null ? 'played' : 'other', ls: f.ls, yt: f.yt });
  if (PART === 'im' && !B.fixtures.some(f => f.im)) { console.log('SBL_PART=im: no intermediate phase this season.'); process.exit(0); }
  // play-offs not under way yet: no part files (the dashboard then hides the season-part filter)
  if (!B.fixtures.some(f => f.po && f.hs != null)) {
    for (const f of ['dash-pre.json', 'dash-im.json', 'dash-po.json']) if (existsSync(f)) unlinkSync(f);
    console.log(`SBL_PART=${PART}: no play-off game played yet, nothing to build.`); process.exit(0);
  }
} else if (PAST) { for (const h of PAST.phases) { const u = SCHED_URL(h).replace('seasonId=31', 'seasonId=' + PAST.id); sched.push(...parseSchedule(await get(u))); USED.push(u); } }
else if (SCHEDULE) { for (const u of SCHEDULE) sched.push(...parseSchedule(await get(u))); }
else {
  const first = await get(SCHED_URL(0));USED.push(SCHED_URL(0));
  sched.push(...parseSchedule(first));
  const menu = ((first.match(/<select[^>]*name="leagueHoldingId"[\s\S]*?<\/select>/) || [''])[0]).matchAll(/<option value="(\d+)"(\s+selected)?[^>]*>([^<]*)</g);
  for (const [, id, sel, name] of menu) if (!sel) { console.log(`Phase: ${txt(name)} (${id})`); sched.push(...parseSchedule(await get(SCHED_URL(id)))); USED.push(SCHED_URL(id)); }
}
if (!sched.length) throw new Error('No games found on the schedule page — its layout may have changed.');
console.log(`Schedule: ${sched.length} games, ${sched.filter(g => g.status === 'played').length} played, ${sched.filter(g => g.ls).length} with LiveStats link`);

let added = 0, failed = [];
for (const g of PART ? [] : sched) {
  if (g.status !== 'played' || !g.ls) continue;
  const f = `games/${g.no}.json`;
  // games saved before shots were kept are downloaded once more
  if (existsSync(f) && !REFETCH.has(g.no) && 'shots' in (JSON.parse(readFileSync(f, 'utf8')).tm?.[0] || {})) continue;
  try {
    const d = await get(`${LS}${g.ls}/data.json`, true);
    const s = [d.tm?.[1]?.score, d.tm?.[2]?.score];
    if (!d.tm?.[1]?.pl || !Object.keys(d.tm[1].pl).length) throw new Error('box score empty');
    if (!(s[0] === g.hs && s[1] === g.as) && !(s[0] === g.as && s[1] === g.hs)) console.log(`  note ${g.no}: LiveStats ${s.join(':')} vs schedule ${g.hs}:${g.as}`);
    writeFileSync(f, JSON.stringify(compact(g, d)));
    added++; console.log(`  + ${g.no} ${g.home} ${g.hs}:${g.as} ${g.away}`);
    await sleep(400);
  } catch (e) { failed.push(g.no); console.log(`  ! ${g.no}: ${e.message} (will retry next run)`); }
}
const missing = sched.filter(g => g.status === 'played' && !g.ls).map(g => g.no);
if (missing.length) console.log(`Played but no LiveStats link yet: ${missing.join(', ')}`);

// ---------- rebuild season tables from all saved games ----------
// intermediate-phase game days start again at 1: "Int. day 1"
for (const g of sched) if (imGroup(g) && /^day/i.test(g.day)) g.day = 'Int. ' + g.day.toLowerCase();
// a past season's box score that stopped before the end (LiveStats 43:29 of an 81:71 game) can no longer be completed: the result
// counts, the player and team statistics leave the game out, and it has no scores by quarter
const whole = g => !PAST || !g.tm?.[1] || Math.min(g.tm[0].score, g.tm[1].score) === Math.min(g.hs, g.as) && Math.max(g.tm[0].score, g.tm[1].score) === Math.max(g.hs, g.as);
const saved = readdirSync('games').filter(f => f.endsWith('.json')).map(f => JSON.parse(readFileSync('games/' + f, 'utf8'))).filter(whole)
  .map(g => ({ ...g, home: tname(g.home), away: tname(g.away) }))
  .filter(g => !PART || PART === partOf(g))
  .sort((a, b) => a.date.localeCompare(b.date) || a.no.localeCompare(b.no));
// quarter scores of each saved game, by LiveStats id: [home Q1–Q4, away Q1–Q4] (all saved games, whatever the season part; the box score lists the home team first; checked against the final score)
const QSC = new Map(readdirSync('games').filter(f => f.endsWith('.json')).map(f => JSON.parse(readFileSync('games/' + f, 'utf8'))).filter(whole).filter(g => g.ls && g.tm?.[0]?.q?.length >= 4 && g.tm?.[1]?.q?.length >= 4).map(g => {
  const [x, y] = g.tm[0].score === g.hs && g.tm[1].score === g.as ? [g.tm[0], g.tm[1]] : [g.tm[1], g.tm[0]];
  return [String(g.ls), [x.q.slice(0, 4), y.q.slice(0, 4)]]; }));
const secs = m => { if (!m) return 0; const [a, b] = String(m).split(':').map(Number); return (a || 0) * 60 + (b || 0); };
const norm = s => (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const eff = p => p.pts + p.reb + p.ast + p.stl + p.blk - (p.fga - p.fgm) - (p.fta - p.ftm) - p.to;
const r1 = x => Math.round(x * 10) / 10, pct = (m, a) => a ? Math.round(1000 * m / a) / 10 : null;

const PF = { min: 'sMinutes', pts: 'sPoints', fgm: 'sFieldGoalsMade', fga: 'sFieldGoalsAttempted', tpm: 'sThreePointersMade', tpa: 'sThreePointersAttempted',
  ftm: 'sFreeThrowsMade', fta: 'sFreeThrowsAttempted', oreb: 'sReboundsOffensive', dreb: 'sReboundsDefensive', reb: 'sReboundsTotal',
  ast: 'sAssists', stl: 'sSteals', blk: 'sBlocks', to: 'sTurnovers', pf: 'sFoulsPersonal', pm: 'sPlusMinusPoints' };
const STAT = Object.keys(PF).filter(k => k !== 'min');

// Box score names that LiveStats got wrong, per team: 'Team|name in box score' → correct name
const NAME_FIX = { 'Baden Basket 54|Brunner Nora': 'Nora Brunner' };
// ---------- shot zones (FIBA court, metres; basket 1.575 m from the baseline, court 15 m wide) ----------
// 7 zones: the paint (whole key); mid-range (inside the 3-point line, outside the paint) left / centre / right;
// 3-pointers left / centre / right (corners belong to left and right). Centre = within 25° of straight out from the basket.
// Left/right as seen with the basket at the top of the drawing (left = the side with small y).
const ZONES = ['paint', 'm2L', 'm2C', 'm2R', 't3L', 't3C', 't3R'];
function zoneOf(x, y, pts) {
  if (x > 50) { x = 100 - x; y = 100 - y; }          // teams change baskets at half-time: fold onto one half
  const X = x / 100 * 28, Y = y / 100 * 15, dx = X - 1.575, dy = Y - 7.5;
  const a = Math.atan2(Math.abs(dy), dx) * 180 / Math.PI, side = dy < 0 ? 'L' : 'R';   // a: 0° straight out, 90° along the baseline
  if (pts === 3) return a < 25 ? 't3C' : 't3' + side;
  if (Math.abs(dy) < 2.45 && X < 5.8) return 'paint';
  return a < 25 ? 'm2C' : 'm2' + side;
}
const SZ = { t: new Map(), o: new Map(), p: new Map(), po: new Map() }, zadd = (m, k, z, r) => { if (!m.has(k)) m.set(k, ZONES.map(() => [0, 0])); const c = m.get(k)[ZONES.indexOf(z)]; c[1]++; c[0] += r; };
const logs = [], P = new Map(), T = new Map(), LAST = new Map(), TG = [], FD = new Map();   // FD: fouls drawn per player (dashboard only)   // TG: each team's stats game by game (dashboard "Evolution over time")   // LAST: date of each player's last game with minutes (dashboard popup)
for (const g of saved) {
  // LiveStats lists the home team first; swap if the scores say otherwise
  if (g.tm[0].score === g.as && g.tm[1].score === g.hs && g.hs !== g.as) g.tm.reverse();
  g.tm.forEach((t, i) => {
    const opp = g.tm[1 - i], team = i === 0 ? g.home : g.away, oppName = i === 0 ? g.away : g.home, win = t.score > opp.score;
    const tk = norm(team);
    if (!T.has(tk)) T.set(tk, { team, code: t.code, gp: 0, w: 0, l: 0, pts: 0, opp: 0, fgm: 0, fga: 0, tpm: 0, tpa: 0, ftm: 0, fta: 0, oreb: 0, dreb: 0, reb: 0, ast: 0, stl: 0, blk: 0, to: 0, pf: 0, paint: 0, second: 0, fast: 0, bench: 0, fromTo: 0 });
    const tt = T.get(tk);
    tt.gp++; win ? tt.w++ : tt.l++; tt.pts += t.score; tt.opp += opp.score;
    const tm = { fgm: 'tot_sFieldGoalsMade', fga: 'tot_sFieldGoalsAttempted', tpm: 'tot_sThreePointersMade', tpa: 'tot_sThreePointersAttempted', ftm: 'tot_sFreeThrowsMade', fta: 'tot_sFreeThrowsAttempted',
      oreb: 'tot_sReboundsOffensive', dreb: 'tot_sReboundsDefensive', reb: 'tot_sReboundsTotal', ast: 'tot_sAssists', stl: 'tot_sSteals', blk: 'tot_sBlocks', to: 'tot_sTurnovers', pf: 'tot_sFoulsPersonal',
      paint: 'tot_sPointsInThePaint', second: 'tot_sPointsSecondChance', fast: 'tot_sPointsFastBreak', bench: 'tot_sBenchPoints', fromTo: 'tot_sPointsFromTurnovers' };
    for (const k in tm) tt[k] += +t[tm[k]] || 0;
    const gt = { no: g.no, date: g.date.slice(0, 10), team, oppName, home: i === 0, pts: t.score, opp: opp.score };
    for (const k in tm) gt[k] = +t[tm[k]] || 0;
    gt.lead = +t.tot_sTimeLeading || 0;   // minutes spent in the lead (dashboard only)
    TG.push(gt);
    // shots by zone: the team's, the opponent's (conceded), each shooter's (matched by shirt number)
    const byNo = new Map(t.pl.map(p => [String(p.no ?? ''), p]));
    for (const [x, y, r, pts, , no] of t.shots || []) {
      const z = zoneOf(x, y, pts); zadd(SZ.t, team, z, r); zadd(SZ.o, oppName, z, r);
      const p = byNo.get(no); if (p) { const n0 = ([p.firstName, p.familyName].filter(Boolean).join(' ') || p.name || '').replace(/\s+/g, ' ').trim(); const pk = team + '|' + (NAME_FIX[team + '|' + n0] || n0); zadd(SZ.p, pk, z, r); zadd(SZ.po, pk + '|' + oppName, z, r); }
    }
    for (const p of t.pl) {
      const s = { sec: secs(p.sMinutes) }; for (const k of STAT) s[k] = +p[PF[k]] || 0;
      const name0 = ([p.firstName, p.familyName].filter(Boolean).join(' ') || p.name || '').replace(/\s+/g, ' ').trim();
      const name = NAME_FIX[team + '|' + name0] || name0;
      logs.push({ game: g.no, date: g.date.slice(0, 10), phase: g.phase, team, opponent: oppName, home: i === 0 ? 'H' : 'A', result: `${win ? 'W' : 'L'} ${t.score}-${opp.score}`,
        player: name, no: p.no, starter: p.starter ? 1 : 0, min: r1(s.sec / 60), ...Object.fromEntries(STAT.map(k => [k, s[k]])), eff: eff(s) });
      const pk = tk + '|' + norm(name);
      if (!P.has(pk)) P.set(pk, { team, player: name, no: p.no, pos: p.pos || '', gp: 0, gl: 0, gs: 0, sec: 0, ...Object.fromEntries(STAT.map(k => [k, 0])) });
      const pp = P.get(pk); pp.no = p.no || pp.no; pp.pos = p.pos || pp.pos;
      pp.gl++;   // on the game sheet (the box score lists every player on it, 0:00 for those who did not play)
      if (s.sec > 0) { pp.gp++; if (p.starter) pp.gs++; const lk = team + '|' + name, d = g.date.slice(0, 10); if (!(LAST.get(lk) >= d)) LAST.set(lk, d); }
      pp.sec += s.sec; for (const k of STAT) pp[k] += s[k];
      FD.set(team + '|' + name, (FD.get(team + '|' + name) || 0) + (+p.sFoulsOn || 0));
    }
  });
}
const players = [...P.values()].map(p => ({ team: p.team, player: p.player, no: p.no, pos: p.pos, gp: p.gp, gl: p.gl, gs: p.gs, min: r1(p.sec / 60),
  ...Object.fromEntries(STAT.map(k => [k, p[k]])), eff: eff(p),
  min_pg: p.gp ? r1(p.sec / 60 / p.gp) : 0, pts_pg: p.gp ? r1(p.pts / p.gp) : 0, reb_pg: p.gp ? r1(p.reb / p.gp) : 0, ast_pg: p.gp ? r1(p.ast / p.gp) : 0, eff_pg: p.gp ? r1(eff(p) / p.gp) : 0,
  fg_pct: pct(p.fgm, p.fga), tp_pct: pct(p.tpm, p.tpa), ft_pct: pct(p.ftm, p.fta) }))
  .sort((a, b) => a.team.localeCompare(b.team) || b.min - a.min);
const teams = [...T.values()].map(t => ({ ...t, pts_pg: r1(t.pts / t.gp), opp_pg: r1(t.opp / t.gp), diff_pg: r1((t.pts - t.opp) / t.gp),
  fg_pct: pct(t.fgm, t.fga), tp_pct: pct(t.tpm, t.tpa), ft_pct: pct(t.ftm, t.fta) }))
  .sort((a, b) => b.w / b.gp - a.w / a.gp || b.diff_pg - a.diff_pg);
const gamesOut = sched.map(g => ({ no: g.no, date: g.date, phase: g.phase, day: g.day, home: g.home, away: g.away, hs: g.hs, as: g.as, status: g.status,
  boxscore: existsSync(`games/${g.no}.json`) ? 'yes' : 'no', livestats: g.ls ? `https://fibalivestats.dcd.shared.geniussports.com/u/SUI/${g.ls}/` : '' }));

const csv = rows => { if (!rows.length) return ''; const h = Object.keys(rows[0]);
  const q = v => v == null ? '' : /[",\n;]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
  return '\ufeff' + [h.join(','), ...rows.map(r => h.map(k => q(r[k])).join(','))].join('\n') + '\n'; };
if (!PART && !PAST) {
writeFileSync('games.csv', csv(gamesOut));
writeFileSync('teams.csv', csv(teams));
writeFileSync('players.csv', csv(players));
writeFileSync('player_games.csv', csv(logs));
writeFileSync('data.json', JSON.stringify({ asof: new Date().toISOString().slice(0, 10), schedule: USED, games: gamesOut, teams, players }, null, 0));
}
console.log(`Saved games: ${saved.length} (${added} new this run${failed.length ? `, ${failed.length} failed: ${failed.join(', ')}` : ''}). Teams: ${teams.length}, players: ${players.length}.`);

// ---------- dashboard data (dash.json): box score totals + player profiles (players_info.csv) ----------
// Home towns from each team's home hall on basketplan.ch
const TEAM_CITY = {
  'Baden Basket 54': ['Baden', 47.476, 8.306], 'BCF Elfic Fribourg': ['Fribourg', 46.806, 7.162], 'Nyon Basket Féminin': ['Nyon', 46.383, 6.239],
  'Genève LPLO': ['Geneva', 46.204, 6.143], 'Ravens de Genève LPLO': ['Geneva', 46.204, 6.143], 'GC Zürich': ['Zürich', 47.377, 8.540], 'Hélios VS Basket': ['Vétroz', 46.222, 7.279],
  'BBC Troistorrents-Chablais': ['Monthey', 46.255, 6.954], 'BC Alte Kanti Aarau': ['Aarau', 47.392, 8.044], 'Riva Basket': ['Riva San Vitale', 45.906, 8.972], 'Espérance Sportive Pully': ['Pully', 46.510, 6.662],
};
// codes of the past seasons' teams, the same as today's (LiveStats changed some over the years: HELIOS, HELIO…)
const PCODE = { 'Baden Basket 54': 'BAD', 'BCF Elfic Fribourg': 'ELF', 'Nyon Basket Féminin': 'NBF', 'Ravens de Genève LPLO': 'GEN', 'Hélios VS Basket': 'HEL',
  'BBC Troistorrents-Chablais': 'TTT', 'BC Alte Kanti Aarau': 'AKA', 'Espérance Sportive Pully': 'ESP', 'Riva Basket': 'RIV' };
const CN = { ISL: 'Iceland', SUI: 'Switzerland', USA: 'United States', FRA: 'France', CAN: 'Canada', ESP: 'Spain', POL: 'Poland', CRO: 'Croatia', GER: 'Germany', IRL: 'Ireland',
  GRE: 'Greece', ITA: 'Italy', SWE: 'Sweden', SLO: 'Slovenia', CUB: 'Cuba', HUN: 'Hungary', RUS: 'Russia', POR: 'Portugal', GBR: 'Great Britain', NED: 'Netherlands',
  ANG: 'Angola', UKR: 'Ukraine', BEL: 'Belgium', TAN: 'Tanzania', SRB: 'Serbia', MNE: 'Montenegro', BIH: 'Bosnia and Herzegovina', AUT: 'Austria', CZE: 'Czechia',
  ENG: 'England', ISR: 'Israel', LAT: 'Latvia', LTU: 'Lithuania', NGR: 'Nigeria', SEN: 'Senegal', MLI: 'Mali', CMR: 'Cameroon', BRA: 'Brazil', ARG: 'Argentina',
  AUS: 'Australia', NZL: 'New Zealand', DEN: 'Denmark', FIN: 'Finland', NOR: 'Norway', LUX: 'Luxembourg', TUR: 'Türkiye', ROU: 'Romania', BUL: 'Bulgaria',
  SVK: 'Slovakia', MKD: 'North Macedonia', ALB: 'Albania', KOS: 'Kosovo', MAR: 'Morocco', COD: 'DR Congo', CGO: 'Congo', CIV: "Côte d'Ivoire", JPN: 'Japan', MEX: 'Mexico', DOM: 'Dominican Republic' };
// basketplan uses a few non-FIBA codes; map them by their two-letter country code
const ISO2_FIBA = { ME: 'MNE', RS: 'SRB', MO: 'MAC' }, CODE_FIX = { MOT: 'MNE' };   // MOT = basketplan's code for Montenegro
function readCsv(f) {
  if (!existsSync(f)) return [];
  const t = readFileSync(f, 'utf8').replace(/^﻿/, ''), rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < t.length; i++) { const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(cur); cur = ''; } else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; } else if (c !== '\r') cur += c; }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  const h = rows.shift(); return rows.filter(r => r.length > 1).map(r => Object.fromEntries(h.map((k, i) => [k, r[i] ?? ''])));
}
{
  const prof = readCsv('players_info.csv');
  // manual corrections (corrections.json), applied again here in case players_info.csv predates them
  const FIX = existsSync('corrections.json') ? JSON.parse(readFileSync('corrections.json', 'utf8')).players || {} : {};
  for (const r of prof) for (const [k, v] of Object.entries(FIX[r.player_id] || {})) if (k !== 'player') r[k] = v;
  const tok = s => norm(s).replace(/-/g, ' ').split(' ').filter(Boolean);
  const findProf = (name, team) => {
    const w = new Set(tok(name)), ok = r => tok(r.family_name).every(x => w.has(x)) && tok(r.first_names).some(x => w.has(x));
    return prof.find(r => r.team.split(' / ').some(t => norm(tname(t)) === norm(team)) && ok(r)) || prof.find(ok);
  };
  const code = (c, iso2) => ISO2_FIBA[iso2] || CODE_FIX[c] || c;
  const BASE = PART ? JSON.parse(readFileSync('dash.json', 'utf8')) : null;   // part files keep the whole season's team order and codes
  const TEAMS = BASE ? BASE.teams : teams.map(t => t.team).sort((a, b) => a.localeCompare(b)), ti = new Map(TEAMS.map((t, i) => [norm(t), i]));
  const year = PAST ? PAST.year : +new Date().toISOString().slice(0, 4);   // a past season: ages in the year it began
  const posOf = (r, boxPos) => { const n = r && +String(r.positions || '').split(',')[0];
    if (n) return n <= 2 ? 'G' : n <= 4 ? 'F' : 'C';
    const b = norm(boxPos); return /guard|^g$/.test(b) ? 'G' : /forward|^f$/.test(b) ? 'F' : /center|centre|^c$/.test(b) ? 'C' : 'U'; };
  let matched = 0;
  // ---------- cups (SBL Cup, Swiss Cup main phase) ----------
  let cups = existsSync('dash.json') ? (JSON.parse(readFileSync('dash.json', 'utf8')).cups || []) : [];   // kept as is if the cup pages can't be read
  if (!PART) try { const c = await cupGames(TEAMS); if (c.length) cups = c; } catch (e) { console.log(`Cups: ${e.message} (previous cups kept)`); }
  const dp = players.map(p => {
    const r = findProf(p.player, p.team); if (r) matched++;
    const c = r ? [code(r.nationality_1, r.nationality_1_iso2), code(r.nationality_2, r.nationality_2_iso2)].filter(Boolean) : [];
    return { t: ti.get(norm(p.team)), n: p.player, gone: false, no: p.no || null, p: posOf(r, p.pos), pos: r ? r.positions_label : (p.pos || ''),
      by: r && +r.birth_year || null, age: r && +r.birth_year ? year - +r.birth_year : null, h: r && +r.height_cm || null, c: [...new Set(c)],
      gp: p.gp, gl: p.gl, min: p.min, pts: p.pts, oreb: p.oreb, dreb: p.dreb, reb: p.reb, ast: p.ast, stl: p.stl, blk: p.blk, to: p.to, eff: p.eff,
      fgm: p.fgm, fga: p.fga, tpm: p.tpm, tpa: p.tpa, ftm: p.ftm, fta: p.fta, sbl: r && r.seasons_in_sbl !== '' ? +r.seasons_in_sbl : null,
      fam: r && r.family_name ? r.family_name : p.player.split(' ').slice(-1)[0], pid: r ? r.player_id : null, pm: p.pm, pf: p.pf, fd: FD.get(p.team + '|' + p.player) || 0, last: LAST.get(p.team + '|' + p.player) || null,
      ch: r && r.trained_in_switzerland === 'true' ? true : r && r.trained_in_switzerland === 'false' ? false : null,
      yc: r && +r.years_in_club > 0 ? +r.years_in_club : null,
      lp: r && r.history?.match(/(\d{4}\/\d{4}) SB League Women/)?.[1].replace('/', '-') || undefined };   // lp: her last season in the league before this one (history: newest first)   // consecutive seasons at the club, this one included   // trained in Switzerland (team roster)
  });
  const dg = sched.filter(g => g.status === 'played').map(g => ({ date: g.date.slice(0, 10), day: g.day, phase: g.phase, h: ti.get(norm(g.home)), a: ti.get(norm(g.away)), hs: g.hs, as: g.as }))
    .filter(g => g.h != null && g.a != null);
  writeFileSync(PART ? `dash-${PART}.json` : 'dash.json', JSON.stringify({ asof: PAST ? dg.map(g => g.date).sort().pop() : new Date().toISOString().slice(0, 10), teams: TEAMS, tc: TEAMS.map(() => 'SUI'),
    cn: CN, city: TEAMS.map(t => TEAM_CITY[t] || null),
    // official team totals (rebounds include team rebounds)
    ts: TEAMS.map(n => { const t = teams.find(x => norm(x.team) === norm(n)); if (!t) return null;
      // rotation: bench (non-starter) minutes and points from the game logs; players averaging 10+ min over the team's games
      const L = logs.filter(r => norm(r.team) === norm(n)), min = L.reduce((s, r) => s + r.min, 0), bmin = L.filter(r => !r.starter).reduce((s, r) => s + r.min, 0);
      const pm = {}; for (const r of L) pm[r.player] = (pm[r.player] || 0) + r.min;
      return { gp: t.gp, oreb: t.oreb, dreb: t.dreb, reb: t.reb, blk: t.blk, stl: t.stl, ast: t.ast, to: t.to,
        bench: t.bench, fast: t.fast, paint: t.paint, second: t.second, fromTo: t.fromTo, lead: r1(TG.filter(x => norm(x.team) === norm(n)).reduce((s, x) => s + x.lead, 0)), bminp: min ? Math.round(1000 * bmin / min) / 10 : 0, rot: Object.values(pm).filter(m => m / t.gp >= 10).length }; }), stage: TEAMS.map(() => 2), po: false, players: dp, games: dg,
    total: sched.length,
    // short team codes (from LiveStats) and the full schedule, for the results grid
    tcode: BASE ? BASE.tcode : PAST ? TEAMS.map(n => PCODE[n] || n.slice(0, 3).toUpperCase()) : TEAMS.map(n => (((teams.find(x => norm(x.team) === norm(n)) || {}).code || n.slice(0, 3)) + '').trim().toUpperCase()),
    // each team's stats game by game, oldest first: same definitions as the season figures in ts
    tg: TG.map(x => { const L = logs.filter(r => r.game === x.no && r.team === x.team), min = L.reduce((s, r) => s + r.min, 0);
      return { d: x.date, t: ti.get(norm(x.team)), o: ti.get(norm(x.oppName)), h: x.home ? 1 : 0, pts: x.pts, opp: x.opp, fast: x.fast, ast: x.ast,
        fg: [x.fgm, x.fga], p2: [x.fgm - x.tpm, x.fga - x.tpa], p3: [x.tpm, x.tpa], ft: [x.ftm, x.fta], epg: L.reduce((s, r) => s + r.eff, 0),
        oreb: x.oreb, dreb: x.dreb, reb: x.reb, blk: x.blk, stl: x.stl, to: x.to, bench: x.bench, paint: x.paint, second: x.second, fromTo: x.fromTo, lead: r1(x.lead),
        bminp: min ? Math.round(1000 * L.filter(r => !r.starter).reduce((s, r) => s + r.min, 0) / min) / 10 : 0, rot: L.filter(r => r.min >= 10).length }; })
      .filter(x => x.t != null && x.o != null),
    // shots by zone ([made, attempted] per zone, in the order of z): teams, conceded by teams, players (by index in players)
    shz: { z: ZONES, t: TEAMS.map(n => SZ.t.get([...SZ.t.keys()].find(k => norm(k) === norm(n))) || null), o: TEAMS.map(n => SZ.o.get([...SZ.o.keys()].find(k => norm(k) === norm(n))) || null),
      p: Object.fromEntries(players.map((p, i) => [i, SZ.p.get(p.team + '|' + p.player)]).filter(e => e[1])),
      // each player's shots against each opponent (so "shots conceded" can follow the player filters): { player index: { team index: zones } }
      po: Object.fromEntries(players.map((p, i) => [i, Object.fromEntries(TEAMS.map((n, t) => [t, SZ.po.get(p.team + '|' + p.player + '|' + [...new Set([...SZ.po.keys()].map(k => k.split('|')[2]))].find(o => norm(o) === norm(n)))]).filter(e => e[1]))]).filter(e => Object.keys(e[1]).length)) },
    // each player's games (with minutes): [player index in players, date, opponent, home, min, pts, reb, ast, eff, +/−, won, turnovers, FGA, FTA, FGM]
    plog: (() => { const pi = new Map(players.map((p, i) => [p.team + '|' + p.player, i]));
      return logs.filter(r => r.min > 0 && pi.has(r.team + '|' + r.player)).map(r => [pi.get(r.team + '|' + r.player), r.date, ti.get(norm(r.opponent)), r.home === 'H' ? 1 : 0,
        r.min, r.pts, r.reb, r.ast, r.eff, r.pm, r.result[0] === 'W' ? 1 : 0, r.to, r.fga, r.fta, r.fgm]); })(),
    // games on the sheet without playing (0:00 in the box score): [player index, date, opponent, home, won]
    dnp: (() => { const pi = new Map(players.map((p, i) => [p.team + '|' + p.player, i]));
      return logs.filter(r => !(r.min > 0) && pi.has(r.team + '|' + r.player)).map(r => [pi.get(r.team + '|' + r.player), r.date, ti.get(norm(r.opponent)), r.home === 'H' ? 1 : 0, r.result[0] === 'W' ? 1 : 0]); })(),
    // cups: [{key, comp, rounds: [{rd, from, to}], games: [{rd, no, date, tm, h, a (team index, −1 for another club, then hn / an its name),
    // hs, as, ls, yt, q (quarter scores), x (both teams' statistics, as tg), tp (each team's five best players [name, pts, reb, ast, eff])}]}]
    cups,
    fixtures: sched.map(g => ({ date: g.date.slice(0, 10), ...(g.date.length > 10 ? { tm: g.date.slice(11, 16) } : {}), day: g.day, h: ti.get(norm(g.home)), a: ti.get(norm(g.away)), hs: g.hs, as: g.as, ls: g.ls || null, yt: g.yt || null, ...(partOf(g) === 'po' ? { po: 1 } : {}), ...(imGroup(g) ? { im: imGroup(g) } : {}), ...(g.status === 'played' && QSC.get(String(g.ls)) ? { q: QSC.get(String(g.ls)) } : {}) })).filter(g => g.h != null && g.a != null) }));   // tm: start time (HH:MM, when basketplan gives one), ls: LiveStats game id, yt: YouTube video code, q: quarter scores [home Q1–Q4, away Q1–Q4] from the box score (overtime not included)
  // players who played but have no Swiss Basketball profile yet: the workflow then fetches the profiles and rebuilds
  const missing = dp.filter(p => !p.pid && p.gp > 0).map(p => `${p.n} (${TEAMS[p.t]})`);
  if (!PART) writeFileSync('missing_profiles.txt', missing.join('\n') + (missing.length ? '\n' : ''));
  if (missing.length) console.log(`Players without a profile: ${missing.join(', ')}`);
  const unknown = [...new Set(dp.flatMap(p => p.c))].filter(c => !CN[c]);
  console.log(`${PART ? `dash-${PART}.json` : 'dash.json'}: ${dp.length} players (${matched} with a profile), ${dg.length} games${unknown.length ? `; country codes without a name: ${unknown.join(', ')}` : ''}.`);
}

// ---------- cups ----------
// Every game of the SBL Cup and of the Patrick Baumann Swiss Cup's main phase (the preliminary phase, before the league's
// teams enter, and the friendly games listed in the same menus are left out). A team of the league gets its index (h, a);
// any other club only its name (hn, an). The rounds come from the page's round menu, with their dates, so rounds not
// drawn yet can be shown as empty slots.
async function cupGames(TEAMS) {
  const CUPS = [
    { key: 'sbl', comp: 'SBL Cup', url: 'https://basketplan.ch/showLeagueSchedule.do?federationId=12&seasonId=31&cateCode=L14&sex=F&leagueHoldingId=11675&runde=&matchDays=', keep: t => /\bcup\b/i.test(t) && !/friendl/i.test(t),
      dates: { Final: { from: '2027-01-24', venue: 'Montreux' } } },   // rounds announced before basketplan lists them: dates and venue
    { key: 'pbsc', comp: 'PBSC', url: 'https://basketplan.ch/showLeagueSchedule.do?federationId=11&seasonId=31&cateCode=C&sex=F&leagueHoldingId=11650&runde=&matchDays=', keep: t => /swiss cup/i.test(t) && !/prelim|friendl/i.test(t),
      // the draw, when announced before basketplan lists the games: each round's games in bracket order (with their letter),
      // 'tree' = that round pairs the winners of consecutive games of the round before (here A v B, then D v C)
      draw: { 'Quarter-finals': { labels: ['A', 'B', 'D', 'C'], games: [['Ravens de Genève LPLO', 'BC Alte Kanti Aarau'], ['BBC Troistorrents-Chablais', 'Baden Basket 54'],
        ['GC Zürich', 'Hélios VS Basket'], ['Nyon Basket Féminin', 'BCF Elfic Fribourg']] }, 'Semi-finals': 'tree' },
      dates: { 'Semi-finals': { from: '2027-03-05', to: '2027-03-07' }, Final: { from: '2027-04-10' } } },
  ];
  // a past season: the cup's own page only, all rounds are listed there, nothing announced
  if (PAST) for (const c of CUPS) { c.url = c.url.replace(/seasonId=\d+/, 'seasonId=' + PAST.id).replace(/leagueHoldingId=\d+/, 'leagueHoldingId=' + PAST.cups[c.key]); c.keep = () => false; delete c.dates; delete c.draw; }
  // a cup team is one of ours when all the words of its name are in exactly one of our team names
  // ("Elfic Fribourg" → "BCF Elfic Fribourg"; "BCF Elfic Fribourg II" or "Nyon U20" match nothing)
  const tok = n => norm(n).replace(/[-.]/g, ' ').split(' ').filter(Boolean);
  const idx = name => { const exact = TEAMS.findIndex(t => norm(t) === norm(name)); if (exact >= 0) return exact;
    const w = tok(name), hit = TEAMS.map((t, i) => [i, new Set(tok(t))]).filter(([, T]) => w.length >= 2 && w.every(x => T.has(x)));
    return hit.length === 1 ? hit[0][0] : -1; };
  // round names in English, whatever language basketplan uses
  const RDN = r => /1\/16|16th|seizi/i.test(r) ? 'Round of 32' : /1\/8|8th|eighth|huiti|achtel/i.test(r) ? 'Round of 16' : /quart|viertel/i.test(r) ? 'Quarter-finals'
    : /semi|demi|halb/i.test(r) ? 'Semi-finals' : /final/i.test(r) ? 'Final' : r;
  const dmy = s => { const m = s.match(/(\d\d)\.(\d\d)\.(\d{4})/); return m ? `${m[3]}-${m[2]}-${m[1]}` : null; };
  mkdirSync('cupgames', { recursive: true });
  const out = [];
  for (const c of CUPS) {
    const seen = new Set(), games = [], rounds = new Map();
    const read = async url => {
      if (seen.has(url)) return; seen.add(url);
      const html = await get(url);
      games.push(...parseSchedule(html).map(g => ({ ...g, home: tname(g.home), away: tname(g.away) })));
      // the round menu: "Quarter of finals / 05.02.2027 - 06.02.2027"
      for (const [, v, t] of ((html.match(/<select[^>]*name="matchDays"[\s\S]*?<\/select>/) || [''])[0]).matchAll(/<option value="(\d+)"[^>]*>([^<]*)</g)) {
        const [name, dates = ''] = txt(t).split(' / '), [from, to] = dates.split(' - ').map(dmy), rd = RDN(name.trim());
        if (!rounds.has(rd)) rounds.set(rd, { rd, from, to: to || from });
      }
      // other parts of the same cup in the page's menu (e.g. a final four), never its preliminary phase or friendly games
      for (const [, id, t] of ((html.match(/<select[^>]*name="leagueHoldingId"[\s\S]*?<\/select>/) || [''])[0]).matchAll(/<option value="(\d+)"[^>]*>([^<]*)</g))
        if (c.keep(txt(t))) await read(url.replace(/leagueHoldingId=\d+/, 'leagueHoldingId=' + id));
    };
    try { await read(c.url); } catch (e) { console.log(`  ! ${c.comp}: ${e.message}`); continue; }
    for (const [rd, { from, to, venue }] of Object.entries(c.dates || {})) if (!rounds.has(rd)) rounds.set(rd, { rd, from, to: to || from, ...(venue ? { venue } : {}) });
    const gs = [], keys = new Set();
    for (const g of games) {
      const key = g.no || `${g.date}|${g.home}|${g.away}`; if (keys.has(key)) continue; keys.add(key);
      const h = idx(g.home), a = idx(g.away), rd = RDN(g.day || g.phase || '');
      if (!rounds.has(rd)) rounds.set(rd, { rd, from: g.date.slice(0, 10) || null, to: g.date.slice(0, 10) || null });
      const o = { rd, no: g.no, date: g.date.slice(0, 10), ...(g.date.length > 10 ? { tm: g.date.slice(11, 16) } : {}), h, a,
        ...(h < 0 ? { hn: g.home } : {}), ...(a < 0 ? { an: g.away } : {}), hs: g.hs, as: g.as, ls: g.ls || null, yt: g.yt || null };
      if (g.status === 'played' && g.ls) {
        const f = `cupgames/${g.no || g.ls}.json`;
        if (!existsSync(f) || REFETCH.has(g.no)) {
          try { const d = await get(`${LS}${g.ls}/data.json`, true);
            if (!d.tm?.[1]?.pl || !Object.keys(d.tm[1].pl).length) throw new Error('box score empty');
            writeFileSync(f, JSON.stringify(compact(g, d))); console.log(`  + ${c.comp} ${g.home} ${g.hs}:${g.as} ${g.away}`); await sleep(400);
          } catch (e) { console.log(`  ! ${c.comp} ${g.no}: ${e.message} (will retry next run)`); }
        }
        if (existsSync(f)) Object.assign(o, cupBox(JSON.parse(readFileSync(f, 'utf8')), g));
      }
      gs.push(o);
    }
    gs.sort((x, y) => (x.date + (x.tm || '')).localeCompare(y.date + (y.tm || '')));
    const R = [...rounds.values()].sort((x, y) => (x.from || '9').localeCompare(y.from || '9'));
    console.log(`${c.comp}: ${gs.length} games (${gs.filter(x => x.hs != null).length} played, ${gs.filter(x => x.x).length} with box score), rounds: ${R.map(r => r.rd).join(', ')}`);
    out.push({ key: c.key, comp: c.comp, rounds: R, games: gs, ...(c.draw ? { draw: c.draw } : {}) });
  }
  return out;
}

// statistics of a saved cup box score: both teams (home first) as in tg, quarter scores and each team's five best players
function cupBox(b, g) {
  if (b.tm[0].score === g.as && b.tm[1].score === g.hs && g.hs !== g.as) b.tm.reverse();
  const n = (t, k) => +t['tot_s' + k] || 0;
  const line = (t, o) => ({ pts: t.score, opp: o.score, fg: [n(t, 'FieldGoalsMade'), n(t, 'FieldGoalsAttempted')], p3: [n(t, 'ThreePointersMade'), n(t, 'ThreePointersAttempted')],
    ft: [n(t, 'FreeThrowsMade'), n(t, 'FreeThrowsAttempted')], oreb: n(t, 'ReboundsOffensive'), dreb: n(t, 'ReboundsDefensive'), reb: n(t, 'ReboundsTotal'),
    ast: n(t, 'Assists'), stl: n(t, 'Steals'), blk: n(t, 'Blocks'), to: n(t, 'Turnovers'), paint: n(t, 'PointsInThePaint'), second: n(t, 'PointsSecondChance'),
    fast: n(t, 'PointsFastBreak'), fromTo: n(t, 'PointsFromTurnovers'), bench: n(t, 'BenchPoints'), lead: r1(n(t, 'TimeLeading')) });
  const top = (t, team) => t.pl.map(p => { const s = { sec: secs(p.sMinutes) }; for (const k of STAT) s[k] = +p[PF[k]] || 0;
      const n0 = ([p.firstName, p.familyName].filter(Boolean).join(' ') || p.name || '').replace(/\s+/g, ' ').trim();
      return [NAME_FIX[team + '|' + n0] || n0, s.pts, s.reb, s.ast, eff(s), s.sec]; })
    .filter(r => r[5] > 0).sort((x, y) => y[4] - x[4] || y[1] - x[1]).slice(0, 5).map(r => r.slice(0, 5));
  // no quarters when they do not add up to the official score (Bellinzona–Nyon 2025: 62 on LiveStats, 60 officially);
  // level after four quarters: overtime (2025 Swiss Cup final, 64–64, then 78–72)
  const Q = b.tm.map(t => (t.q || []).reduce((x, y) => x + y, 0)), fits = Q[0] === g.hs && Q[1] === g.as || Q[0] === Q[1] && Q[0] <= Math.min(g.hs, g.as);
  const q = b.tm[0].q?.length >= 4 && b.tm[1].q?.length >= 4 && fits ? { q: [b.tm[0].q, b.tm[1].q] } : {};
  return { x: [line(b.tm[0], b.tm[1]), line(b.tm[1], b.tm[0])], tp: [top(b.tm[0], g.home), top(b.tm[1], g.away)], ...q };
}
