// One calendar file per team (cal/<CODE>.ics), rebuilt from dash.json after each refresh, so a calendar app subscribed to it
// follows date changes. Each team's league and cup games with a known date: a timed event (2 hours) when the time is known,
// otherwise an all-day event; a cup game announced over several days ("5–7 Mar") is one all-day event over those days.
// Games without a date are left out until one is set; played games keep their score. Node 18+, no dependencies.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const d = JSON.parse(readFileSync('dash.json', 'utf8'));
const LEAGUE = process.env.CAL_LEAGUE || 'SB League Women', HOST = 'sboue-digital-science.github.io', SITE = process.env.CAL_SITE || '';
const TEAMS = d.teams, CODE = d.tcode;
const games = [];
for (const f of d.fixtures || []) games.push({ ...f, tm: f.tm || f.time || '', comp: LEAGUE, rd: f.day || '' });
// cups (SBLW): the games on basketplan, then those known before they are listed — the final once both semi-finals are won,
// and the games of an announced draw (same rules as the dashboard)
for (const c of d.cups || []) {
  const G = c.games.map(g => ({ ...g }));
  const F = c.rounds.find(r => r.rd === 'Final'), sf = G.filter(g => g.rd === 'Semi-finals');
  if (F && F.from && !G.some(g => g.rd === 'Final') && sf.length === 2 && sf.every(g => g.hs != null && g.hs !== g.as)) {
    const w = g => g.hs > g.as ? [g.h, g.hn] : [g.a, g.an], [h, hn] = w(sf[0]), [a, an] = w(sf[1]);
    G.push({ rd: 'Final', date: F.from, h, a, hn, an, hs: null, as: null, venue: F.venue || null });
  }
  for (const [rd, dr] of Object.entries(c.draw || {})) {
    if (!dr.games) continue;
    const r = c.rounds.find(x => x.rd === rd) || {};
    dr.games.forEach(([hn, an], k) => {
      const h = TEAMS.indexOf(hn), a = TEAMS.indexOf(an);
      if (G.some(g => g.rd === rd && [g.h, g.a].includes(h) && [g.h, g.a].includes(a))) return;
      G.push({ rd, date: r.from || null, d2: r.to && r.to !== r.from ? r.to : null, h, a, hn, an, hs: null, as: null, lab: dr.labels ? dr.labels[k] : null });
    });
  }
  for (const g of G) games.push({ ...g, tm: g.tm || '', comp: c.comp, rd: g.lab ? `${g.rd.replace(/s$/, '')} ${g.lab}` : g.rd.replace(/s$/, '') });
}
const name = (g, j) => { const t = j ? g.a : g.h; return t >= 0 ? TEAMS[t] : (j ? g.an : g.hn) || 'to be decided'; };
const esc = s => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
const fold = l => { const o = []; let s = l; while (Buffer.byteLength(s) > 74) { let n = 74; while (Buffer.byteLength(s.slice(0, n)) > 74) n--; o.push(s.slice(0, n)); s = ' ' + s.slice(n); } o.push(s); return o.join('\r\n'); };
const ymd = s => s.replace(/-/g, ''), next = s => { const t = new Date(s + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + 1); return t.toISOString().slice(0, 10).replace(/-/g, ''); };
const stamp = `${ymd(d.asof || new Date().toISOString().slice(0, 10))}T000000Z`;   // the data's date: the files change only when the games do
const VTZ = ['BEGIN:VTIMEZONE', 'TZID:Europe/Zurich', 'BEGIN:DAYLIGHT', 'TZOFFSETFROM:+0100', 'TZOFFSETTO:+0200', 'TZNAME:CEST', 'DTSTART:19700329T020000', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU', 'END:DAYLIGHT',
  'BEGIN:STANDARD', 'TZOFFSETFROM:+0200', 'TZOFFSETTO:+0100', 'TZNAME:CET', 'DTSTART:19701025T030000', 'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU', 'END:STANDARD', 'END:VTIMEZONE'];
mkdirSync('cal', { recursive: true });
let n = 0;
TEAMS.forEach((team, t) => {
  const mine = games.filter(g => g.date && (g.h === t || g.a === t)).sort((a, b) => (a.date + a.tm).localeCompare(b.date + b.tm));
  const ev = mine.map(g => {
    const where = g.venue || (g.h >= 0 && d.city && d.city[g.h] ? d.city[g.h][0] : ''), score = g.hs != null ? ` ${g.hs}–${g.as}` : '';
    const uid = `${CODE[t]}-${g.comp}-${g.rd}-${g.h >= 0 ? CODE[g.h] : g.hn}-${g.a >= 0 ? CODE[g.a] : g.an}`   // no date in it: a game moved keeps its event.replace(/[^A-Za-z0-9-]/g, '') + `@${HOST}`;
    const when = g.tm && !g.d2 ? [`DTSTART;TZID=Europe/Zurich:${ymd(g.date)}T${g.tm.replace(':', '')}00`, `DURATION:PT2H`]
      : [`DTSTART;VALUE=DATE:${ymd(g.date)}`, `DTEND;VALUE=DATE:${next(g.d2 || g.date)}`];
    const note = [`${g.comp}${g.rd ? ', ' + g.rd : ''}`, g.d2 ? 'Day to be confirmed within these dates.' : !g.tm && g.hs == null ? 'Time to be confirmed.' : '', SITE ? `Stats: ${SITE}?team=${encodeURIComponent(team.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''))}` : ''].filter(Boolean).join('\n');
    return ['BEGIN:VEVENT', `UID:${uid}`, `DTSTAMP:${stamp}`, ...when, `SUMMARY:${esc(`${name(g, 0)} vs ${name(g, 1)}${score} (${g.comp}${g.rd ? ', ' + g.rd : ''})`)}`, ...(where ? [`LOCATION:${esc(where)}`] : []), `DESCRIPTION:${esc(note)}`, 'END:VEVENT'];
  });
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//sboue-digital-science//basketball dashboards//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    `X-WR-CALNAME:${esc(`${team} – ${LEAGUE} 2026-27`)}`, 'X-WR-TIMEZONE:Europe/Zurich', 'REFRESH-INTERVAL;VALUE=DURATION:PT12H', 'X-PUBLISHED-TTL:PT12H', ...VTZ, ...ev.flat(), 'END:VCALENDAR'];
  writeFileSync(`cal/${CODE[t]}.ics`, lines.map(fold).join('\r\n') + '\r\n');
  n += ev.length;
});
console.log(`Calendars: ${TEAMS.length} teams, ${n} events in cal/.`);
