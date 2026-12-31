// One-off (re-runnable) collection of SB League Women player profiles from swiss.basketball (Node 18+, no dependencies).
// Reads the season's player list, then each player's profile, and writes players_info.csv (one row per player).
// Env: SBL_LEAGUE (default 6 = SB League Women), SBL_SEASON (default 31 = 2026/2027; 30 = 2025/2026, 29 = 2024/2025).
// For a past season, later seasons are left out of the history and of the counts (seasons in the league, years in the club).

import { writeFileSync, readFileSync, existsSync } from 'node:fs';

const BASE = 'https://swiss.basketball/basketplan/';
const LEAGUE = process.env.SBL_LEAGUE || '6', SEASON = process.env.SBL_SEASON || '31', SEASON_NAME = `${1995 + +SEASON}/${1996 + +SEASON}`;
const UA = { 'user-agent': 'Mozilla/5.0 (player list refresh; sboue-digital-science)' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function get(url) {
  for (let i = 0; i < 3; i++) {
    try { const r = await fetch(url, { headers: UA }); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.text(); }
    catch (e) { if (i === 2) throw e; await sleep(2000 * (i + 1)); }
  }
}
const ent = s => (s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const attrs = tag => Object.fromEntries([...tag.matchAll(/(\w+)="([^"]*)"/g)].map(m => [m[1], ent(m[2])]));
const POS = { 1: 'PG', 2: 'SG', 3: 'SF', 4: 'PF', 5: 'C' };
// basketplan uses a few non-standard country codes; map them to the FIBA ones (MOT = Montenegro)
const CODE_FIX = { MOT: 'MNE' }, fixc = c => CODE_FIX[c] || c || '';

const list = await get(`${BASE}showPersonsPlayingInLeagueXML.do?lang=fr&xmlView=rss&leagueId=${LEAGUE}&seasonId=${SEASON}`);
const roster = [...list.matchAll(/<PlayerTeam ([^>]*)>([\s\S]*?)<\/PlayerTeam>/g)].map(m => {
  const a = attrs(m[1]), id = (m[2].match(/<playerId id="(\d+)"/) || [])[1];
  const teams = [...m[2].matchAll(/<TeamAndClub ([^>]*)>[\s\S]*?<teamId id="(\d+)"/g)].map(t => ({ ...attrs(t[1]), teamId: t[2] }));
  return { id, ...a, teams };
}).filter(p => p.id);
if (!roster.length) throw new Error('Player list is empty — the feed may have changed.');
// Players missing from the site's list but playing in SBL (profile id from their swiss.basketball page, ?pid=…)
const EXTRA_IDS = [...({ 31: ['112234' /* Louise Forsyth, Hélios VS Basket */, '130561' /* Alexis Whitfield, BCF Elfic Fribourg (from Dec 2026) */], 30: ['112234'] }[SEASON] || []), ...(process.env.SBL_EXTRA_IDS || '').split(',').map(s => s.trim()).filter(Boolean)];
for (const id of EXTRA_IDS) if (!roster.some(p => p.id === id)) roster.push({ id, teams: [], extra: true });
console.log(`Player list: ${roster.length} players`);

// "trained in Switzerland" (formé en Suisse): from each team's roster on swiss.basketball (only this flag is read)
const TRAINED = new Map();   // "personId|teamId" -> true / false
for (const tid of [...new Set(roster.flatMap(p => p.teams.map(t => t.teamId)).filter(Boolean))]) {
  try {
    const x = await get(`${BASE}findTeamById.do?lang=fr&xmlView=rss&teamId=${tid}&resultType=big`);
    const members = (x.match(/<teamMembers>([\s\S]*?)<\/teamMembers>/) || ['', ''])[1];
    for (const m of members.matchAll(/<TeamPersonRSS ([^>]*)>/g)) {
      const pid = (m[1].match(/\bpersonId="(\d+)"/) || [])[1], tr = (m[1].match(/\btrainedInSwiss="(true|false)"/) || [])[1];
      if (pid && tr) TRAINED.set(`${pid}|${tid}`, tr === 'true');
    }
    await sleep(200);
  } catch (e) { console.log(`  ! team roster ${tid}: ${e.message}`); }
}
console.log(`Team rosters: ${TRAINED.size} players with "trained in Switzerland"`);
// a past season: today's rosters miss the players who left, so also take what another season's file already says about the same person
const KNOWN = new Map();
for (const f of (process.env.SBL_KNOWN || '').split(',').filter(x => x && existsSync(x))) { const L = readFileSync(f, 'utf8').split('\n'), k = L[0].split(',').indexOf('trained_in_switzerland'), H = L[0].split(',').length;
  if (k >= 0) for (const l of L.slice(1)) { const c = [...l.matchAll(/("(?:[^"]|"")*"|[^,]*)(,|$)/g)].map(m => m[1]).slice(0, H); if (/^(true|false)$/.test(c[k] || '')) KNOWN.set(c[0], c[k] === 'true'); } }
const trainedOf = p => { if (KNOWN.has(p.id)) return String(KNOWN.get(p.id)); const v = p.teams.map(t => TRAINED.get(`${p.id}|${t.teamId}`)).find(v => v != null); return v == null ? '' : String(v); };

// "years in the club": the profile lists team names, so each SBL team's club is matched by these patterns
// (youth, reserve and sponsor names included; Ravens de Genève LPLO = Lancy PLO, whose senior team was Genève Elite Basket / Genève LPLO)
const CLUBS = [
  [/^Baden Basket 54/, /^Baden Basket 54/],
  [/^BC Alte Kanti Aarau/, /^BC Alte Kanti Aarau/],
  [/Elfic/, /Elfic/],
  [/Esp[ée]rance (Sportive )?Pully/, /Esp[ée]rance (Sportive )?Pully/],
  [/^GC Z[üu]rich/, /^GC[Z -]|^GC Z[üu]rich|^GC-Divac/],
  [/^H[ée]lios/, /^H[ée]lios/],
  [/^Nyon Basket F[ée]minin/, /^Nyon Basket F[ée]minin/],
  [/^Riva Basket/, /^Riva/],
  [/Troistorrents/, /Troistorrents|^Monthey-Chablais/],
  [/Ravens|LPLO|Lancy/, /Lancy|LPLO|^Ravens|^Gen[eè]ve Elite Basket/i],
];
const seasonBefore = s => { const y = +s.slice(0, 4) - 1; return `${y}/${y + 1}`; };
// consecutive seasons at the club up to this one (this season counts as 1): stops at the first season without any of its teams
function yearsInClub(teamName, H) {
  const c = CLUBS.find(([cur]) => cur.test(teamName)); if (!c) return '';
  const at = new Set(H.filter(h => c[1].test(h.team)).map(h => h.season));
  let n = 1, s = seasonBefore(SEASON_NAME);
  while (at.has(s)) { n++; s = seasonBefore(s); }
  return n;
}
const rows = [], failed = [];
for (const p of roster) {
  try {
    const x = await get(`${BASE}showPersonStatisticOverView.do?lang=fr&xmlView=rss&personId=${p.id}&personStatisticOverViewMode=seasonLeagueLeagueHolding`);
    const o = attrs((x.match(/<PersonOverView ([^>]*)>/) || ['', ''])[1]);
    const pic = (x.match(/<personPicturePath>\s*<String>([^<]*)<\/String>/) || [])[1];
    // every season / competition / team the player appears in, with games played
    const hist = new Map();
    for (const s of x.matchAll(/<PersonOverViewSeason ([^>]*)>([\s\S]*?)<\/PersonOverViewSeason>/g)) {
      const season = attrs(s[1]).seasonName;
      for (const h of s[2].matchAll(/<PersonOverViewLeagueHolding ([^>]*)>/g)) {
        const a = attrs(h[1]), k = `${season}|${a.leagueName}|${a.teamName}`;
        hist.set(k, (hist.get(k) || 0) + (+a.gameCount || 0));
      }
    }
    const H = [...hist].map(([k, g]) => { const [season, league, team] = k.split('|'); return { season, league, team, g }; });
    const cur = H.filter(h => h.season === SEASON_NAME), past = H.filter(h => h.season < SEASON_NAME);
    const sbl = cur.filter(h => h.league === 'SB League Women').reduce((s, h) => s + h.g, 0);
    if (p.extra) {   // team and club from the profile itself
      const lg = [...x.matchAll(/<LLHSTLeague leagueName="([^"]*)"[^>]*>([\s\S]*?)<\/LLHSTLeague>/g)].find(m => m[1] === 'SB League Women' && m[2].includes(`seasonId id="${SEASON}"`));
      const v = lg && lg[2].match(/<value ([^>]*)>/);
      if (v) { const a = attrs(v[1]); p.teams = [{ teamName: a.teamName, clubName: a.clubName }]; }
      p.pseudonym = o.pseudonym || `${o.playerFamilyName} ${(o.playerFirstName || '').split(' ')[0]}`;
    }
    const pos = (o.positionsStr || '').split(',').map(s => s.trim()).filter(Boolean);
    rows.push({
      player_id: p.id,
      name: p.pseudonym || p.name,
      family_name: o.playerFamilyName || p.familyName,
      first_names: o.playerFirstName || p.firstName,
      team: p.teams.map(t => t.teamName).join(' / '),
      club: p.teams.map(t => t.clubName).join(' / '),
      birth_year: o.birthYear || '',
      height_cm: o.size || '',
      positions: pos.join(','),
      positions_label: pos.map(n => POS[n] || n).join('/'),
      nationality_1: fixc(o.nationality_1),
      nationality_2: fixc(o.nationality_2),
      nationality_1_iso2: o.nat1Iso2 || '',
      nationality_2_iso2: o.nat2Iso2 || '',
      [`sbl_games_${1995 + +SEASON}_${(1996 + +SEASON) % 100}`]: sbl,
      [`other_competitions_${1995 + +SEASON}_${(1996 + +SEASON) % 100}`]: cur.filter(h => h.league !== 'SB League Women').map(h => `${h.league} – ${h.team} (${h.g})`).join('; '),
      seasons_in_sbl: new Set(H.filter(h => h.league === 'SB League Women' && h.season <= SEASON_NAME).map(h => h.season)).size,
      history: past.sort((a, b) => b.season.localeCompare(a.season)).map(h => `${h.season} ${h.league} – ${h.team} (${h.g})`).join('; '),
      photo_url: pic ? 'https://www.basketplan.ch/' + pic : '',
      profile_url: `https://swiss.basketball/national-competitions/sbl/women/players?pid=${p.id}&league=LNAF`,
      trained_in_switzerland: trainedOf(p),   // true / false from the team roster; empty when the player is on no SBL roster
      years_in_club: p.teams.length ? yearsInClub(p.teams[0].teamName, H) : '',   // consecutive seasons at her (first) SBL team's club, this one included
    });
    await sleep(300);
  } catch (e) { failed.push(p.id); console.log(`  ! ${p.id} ${p.name}: ${e.message}`); }
}
// manual corrections (corrections.json) win over the federation's data
const FIX = existsSync('corrections.json') ? JSON.parse(readFileSync('corrections.json', 'utf8')).players || {} : {};
for (const r of rows) for (const [k, v] of Object.entries(FIX[r.player_id] || {})) if (k !== 'player' && k in r) r[k] = v;
rows.sort((a, b) => a.team.localeCompare(b.team) || a.name.localeCompare(b.name));
const q = v => v == null ? '' : /[",\n;]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
const h = Object.keys(rows[0]);
writeFileSync('players_info.csv', '﻿' + [h.join(','), ...rows.map(r => h.map(k => q(r[k])).join(','))].join('\n') + '\n');
console.log(`players_info.csv: ${rows.length} players${failed.length ? `, ${failed.length} failed: ${failed.join(', ')}` : ''}.`);
if (failed.length) process.exitCode = 1;
