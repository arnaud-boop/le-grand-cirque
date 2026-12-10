// Check of the data format (docs/GUIDE.md, section 5), on a folder that holds a copy of the data repository:
//   node tests/donnees.mjs [data folder]
// Also run by tests/verifier.mjs. Reads only, writes nothing.
// "Error": something the site would show wrong, or a rule of the project that is broken (private data, a missing file).
// "To check": unusual, but the site copes.
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const CODE = /^[A-Z0-9]{3,4}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const CABINS = ['', 'economy', 'premium', 'business', 'first'];
const STATUS = ['visited', 'stopover', 'land'];
// Never stored (project rule): booking references, ticket, loyalty or passport numbers, prices, phones, addresses
const PRIVATE_KEY = /pnr|booking|reservation|ticket|loyalty|frequent|passport|price|prix|fare|phone|telephone|address|adresse|email/i;
const TICKET_NUMBER = /\b\d{3}[- ]?\d{10}\b/;   // 13-digit e-ticket number

const isDate = s => typeof s === 'string' && DATE.test(s) && !isNaN(Date.parse(s + 'T00:00:00Z')) && new Date(s + 'T00:00:00Z').toISOString().startsWith(s);
const isNum = (v, min = -Infinity, max = Infinity) => typeof v === 'number' && isFinite(v) && v >= min && v <= max;
const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const validTz = tz => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch (e) { return false; } };

export function verifierDonnees(dir) {
  const errors = [], warnings = [], counts = {};
  const err = (where, m) => errors.push(`${where}: ${m}`);
  const warn = (where, m) => warnings.push(`${where}: ${m}`);
  const read = f => { try { return JSON.parse(readFileSync(join(dir, f), 'utf8')); } catch (e) { err(f, existsSync(join(dir, f)) ? `unreadable JSON (${e.message})` : 'file missing'); return null; } };
  const fileThere = (where, p, prefix) => {
    if (typeof p !== 'string' || !p) return err(where, 'empty file path');
    if (prefix && !p.startsWith(prefix)) err(where, `path "${p}" is outside the folder ${prefix}`);
    if (!existsSync(join(dir, p)) && !existsSync(join(dir, p + '.json'))) err(where, `file "${p}" missing from the repository`);
  };
  // Keys that must never exist, at any depth, and e-ticket numbers in any text
  const scanPrivate = (where, v, path = '') => {
    if (Array.isArray(v)) v.forEach((x, i) => scanPrivate(where, x, `${path}[${i}]`));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) {
      if (PRIVATE_KEY.test(k)) err(where, `forbidden private field "${path}${path ? '.' : ''}${k}"`);
      scanPrivate(where, x, `${path}${path ? '.' : ''}${k}`);
    }
    else if (typeof v === 'string' && TICKET_NUMBER.test(v)) err(where, `${path} looks like a ticket number`);
  };

  // The travelers: config.json lists each logbook ({ schema, travelers: [{ id, name, file, gender, aka }] })
  const CARNETS = {};
  const conf = read('config.json');
  if (conf) {
    if (conf.schema !== 1) err('config.json', `schema = ${JSON.stringify(conf.schema)}, expected 1`);
    if (!Array.isArray(conf.travelers) || !conf.travelers.length) err('config.json', 'travelers must be a list of at least one traveler');
    for (const [i, t] of (conf.travelers || []).entries()) {
      const w = `config.json, traveler no. ${i + 1}`;
      if (!/^[a-z0-9-]{1,30}$/.test(t?.id || '')) err(w, `invalid identifier "${t?.id}" (lowercase letters, digits, hyphens)`);
      else if (CARNETS[t.id]) err(w, `duplicate identifier ${t.id}`);
      if (typeof t?.name !== 'string' || !t.name.trim()) err(w, 'first name missing');
      if (typeof t?.file !== 'string' || !/^[A-Za-z0-9_.-]+\.json$/.test(t.file) || ['config.json', 'album.json'].includes(t.file)) err(w, `invalid file "${t?.file}"`);
      if (t?.gender != null && !['f', 'm', ''].includes(t.gender)) err(w, `gender "${t.gender}": f or m expected`);
      if (t?.id && t?.file) CARNETS[t.id] = t.file;
    }
    counts.travelers = Object.keys(CARNETS).length;
  }
  const flightKeys = {};   // carnet -> Set of 'date|from|to'
  for (const [carnet, file] of Object.entries(CARNETS)) {
    const d = read(file);
    if (!d) continue;
    scanPrivate(file, d);
    if (d.schema !== 1) err(file, `schema = ${JSON.stringify(d.schema)}, expected 1`);
    // Airports
    const ap = d.airports;
    if (!ap || typeof ap !== 'object' || Array.isArray(ap)) err(file, 'airports must be an object { code: airport }');
    for (const [code, a] of Object.entries(ap || {})) {
      const w = `${file}, airport ${code}`;
      if (!CODE.test(code)) err(w, 'code is neither IATA (3) nor ICAO (4)');
      if (typeof a?.name !== 'string' || !a.name) err(w, 'name missing');
      if (typeof a?.city !== 'string') err(w, 'city missing');
      if (!/^[A-Z]{2}$/.test(a?.country || '')) err(w, `country "${a?.country}": a 2-letter ISO code is needed`);
      if (!isNum(a?.lat, -90, 90) || !isNum(a?.lon, -180, 180)) err(w, 'invalid coordinates');
      if (a?.tz != null && !validTz(a.tz)) err(w, `unknown time zone "${a.tz}"`);
      if (a?.tz == null) warn(w, 'time zone missing (times and durations less precise)');
      if (a?.elev != null && !isNum(a.elev, -500, 15000)) err(w, 'invalid elevation');
    }
    const known = code => !!ap?.[code];
    // Flights
    if (!Array.isArray(d.flights)) { err(file, 'flights must be an array'); d.flights = []; }
    const ids = new Set(); flightKeys[carnet] = new Set();
    counts[carnet] = d.flights.length;
    for (const [i, f] of d.flights.entries()) {
      const w = `${file}, flight ${f?.date || '?'} ${f?.from || '?'}-${f?.to || '?'}${f?.id ? ` (${f.id})` : ` (no. ${i + 1})`}`;
      if (typeof f?.id !== 'string' || !/^[a-z0-9]+$/i.test(f.id)) err(w, 'identifier missing or invalid');
      else if (ids.has(f.id)) err(w, 'duplicate identifier'); else ids.add(f.id);
      for (const k of ['from', 'to']) {
        if (!CODE.test(f?.[k] || '')) err(w, `${k} "${f?.[k]}" is not an airport code`);
        else if (!known(f[k])) err(w, `airport ${f[k]} missing from the airports list of the logbook`);
      }
      // from === to is allowed: a local flight (circuit, flying club)
      if (!isDate(f?.date)) err(w, `invalid date "${f?.date}" (YYYY-MM-DD)`);
      if (f?.arrivalDate != null && f.arrivalDate !== '') {
        if (!isDate(f.arrivalDate)) err(w, `invalid arrival date "${f.arrivalDate}"`);
        else if (isDate(f.date) && (f.arrivalDate < f.date || Date.parse(f.arrivalDate) - Date.parse(f.date) > 2 * 864e5)) err(w, 'arrival date does not match the departure date');
      }
      for (const k of ['departureTime', 'arrivalTime', 'schedDep', 'schedArr'])
        if (f?.[k] != null && f[k] !== '' && !TIME.test(f[k])) err(w, `invalid ${k} "${f[k]}" (HH:MM)`);
      if (f?.durationMin != null && !isNum(f.durationMin, 10, 24 * 60)) err(w, `impossible duration ${f.durationMin} min`);
      if (f?.distKm != null && !isNum(f.distKm, 1, 20100)) err(w, `impossible distance ${f.distKm} km`);
      if (f?.co2kg != null && !isNum(f.co2kg, 0, 10000)) err(w, `invalid CO₂ ${f.co2kg} kg`);
      if (!CABINS.includes(f?.cabinClass ?? '')) err(w, `unknown class "${f.cabinClass}"`);
      for (const k of ['airline', 'flightNumber', 'registration', 'aircraftType', 'seat', 'coTravelers', 'notes', 'historic'])
        if (f?.[k] != null && typeof f[k] !== 'string') err(w, `${k} must be text`);
      if (f?.photo) fileThere(w, f.photo, 'photos/');
      if (f?.real != null) {
        const r = f.real;
        if (typeof r !== 'object') err(w, 'real must be an object');
        else {
          for (const k of ['offBlock', 'takeoff', 'landing', 'onBlock']) if (r[k] != null && r[k] !== '' && isNaN(Date.parse(r[k]))) err(w, `real.${k} is not a time`);
          if (r.takeoff && r.landing && Date.parse(r.landing) <= Date.parse(r.takeoff)) err(w, 'real: landing before takeoff');
          if (r.km != null && !isNum(r.km, 1, 25000)) err(w, 'invalid real.km');
          if (r.track) fileThere(w, r.track, 'traces/');
        }
      }
      if (isDate(f?.date) && f.from && f.to) flightKeys[carnet].add(`${f.date}|${f.from}|${f.to}`);
    }
    // History, memories, homes, statuses, photos of aircraft, milestones
    for (const [i, r] of (d.routes || []).entries()) {
      const w = `${file}, history no. ${i + 1} ${r?.from}-${r?.to}`;
      if (!CODE.test(r?.from || '') || !CODE.test(r?.to || '')) err(w, 'invalid airport codes');
      else for (const c of [r.from, r.to]) if (!known(c)) err(w, `airport ${c} missing from the airports list`);
      if (!isInt(r?.count, 1, 10000)) err(w, `invalid number of flights "${r?.count}"`);
      if (r?.distKm != null && !isNum(r.distKm, 1, 20100)) err(w, 'invalid distance');
    }
    if (d.historyUntil != null && !isDate(d.historyUntil)) err(file, `invalid historyUntil "${d.historyUntil}"`);
    const thisYear = new Date().getFullYear();
    for (const [i, t] of (d.memoryTrips || []).entries()) {
      const w = `${file}, remembered trip "${t?.title || i + 1}"`;
      if (typeof t?.title !== 'string' || !t.title) err(w, 'title missing');
      if (t?.year != null && !isInt(t.year, 1900, thisYear + 1)) err(w, `invalid year ${t.year}`);
      // A trip holds remembered legs, dated flights of the logbook (dated: [{ id, at }]), or both
      const dated = Array.isArray(t?.dated) ? t.dated : [];
      if (!(t?.legs?.length || dated.length)) err(w, 'no remembered route and no dated flight');
      for (const x of dated) {
        if (!ids.has(x?.id)) err(w, `dated flight ${x?.id} not found in the logbook`);
        if (!isInt(x?.at, 0, 1000)) err(w, `dated flight ${x?.id}: invalid position "${x?.at}"`);
      }
      for (const l of t?.legs || []) {
        if (!CODE.test(l?.from || '') || !CODE.test(l?.to || '')) err(w, `route ${l?.from}-${l?.to}: invalid codes`);
        if (l?.year != null && !isInt(l.year, 1900, thisYear + 1)) err(w, `route ${l.from}-${l.to}: invalid year ${l.year}`);
        if (l?.month != null && !isInt(l.month, 1, 12)) err(w, `route ${l.from}-${l.to}: invalid month ${l.month}`);
      }
    }
    let prev = '';
    for (const h of d.homes || []) {
      const w = `${file}, home ${h?.from} ${h?.airport}`;
      if (!isDate(h?.from)) err(w, 'invalid date');
      if (!CODE.test(h?.airport || '')) err(w, 'invalid airport');
      else if (!known(h.airport)) warn(w, `airport ${h.airport} missing from the airports list`);
      if (h?.from < prev) err(w, 'homes must go from oldest to newest');
      prev = h?.from || prev;
    }
    for (const [c, s] of Object.entries(d.countryStatus || {})) {
      if (!/^[A-Z]{2}$/.test(c)) err(file, `countryStatus: "${c}" is not a country code`);
      if (!STATUS.includes(s)) err(file, `countryStatus ${c}: unknown status "${s}"`);
    }
    for (const [reg, list] of Object.entries(d.aircraftPhotos || {})) {
      if (!Array.isArray(list)) { err(file, `aircraftPhotos ${reg}: a list of paths is needed`); continue; }
      for (const p of list) fileThere(`${file}, aircraft photo ${reg}`, p, 'photos/');
    }
    for (const m of d.milestones || []) {
      if (!isInt(m?.n, 1, 100000)) err(file, `milestone: invalid number ${m?.n}`);
      if (!ids.has(m?.id)) err(file, `milestone no. ${m?.n}: flight ${m?.id} does not exist`);
    }
  }

  // Album of the recaps
  const album = existsSync(join(dir, 'album.json')) ? read('album.json') : null;
  if (album) {
    scanPrivate('album.json', album);
    if (!Array.isArray(album.items)) err('album.json', 'items must be an array');
    const ids = new Set(), roles = {};
    counts.album = (album.items || []).length;
    for (const x of album.items || []) {
      const w = `album.json, ${x?.path || x?.id}`;
      if (typeof x?.id !== 'string' || !x.id) err(w, 'identifier missing');
      else if (ids.has(x.id)) err(w, 'duplicate identifier'); else ids.add(x.id);
      if (!['photo', 'video'].includes(x?.kind)) err(w, `type "${x?.kind}": photo or video expected`);
      fileThere(w, x?.path, x?.kind === 'video' ? 'videos/' : 'photos/');
      if (!CARNETS[x?.carnet]) err(w, `unknown logbook "${x?.carnet}"`);
      if (x?.w != null && !isInt(x.w, 1, 20000) || x?.h != null && !isInt(x.h, 1, 20000)) err(w, 'invalid dimensions');
      if (x?.kind === 'video' && x.dur != null && !isNum(x.dur, 0, 600)) err(w, 'invalid video duration');
      const t = x?.trip;
      if (!t || !isDate(t.start) || !isDate(t.end) || t.end < t.start) err(w, 'invalid trip (trip.start, trip.end)');
      if (!Array.isArray(t?.keys) || !t.keys.length) err(w, 'trip.keys is empty: the photo will not be linked to any flight');
      else if (!t.keys.some(k => Object.values(flightKeys).some(s => s.has(k)))) warn(w, 'no flight in the logbooks matches this trip: the photo does not appear in any recap');
      for (const [c, v] of Object.entries(x?.pick || {})) if (!CARNETS[c] || typeof v !== 'boolean') err(w, `invalid pick.${c}`);
      for (const [c, v] of Object.entries(x?.role || {})) {
        if (!CARNETS[c] || !['intro', 'outro'].includes(v)) err(w, `invalid role.${c} "${v}"`);
        else if (roles[c + v]) err(w, `two "${v}" backgrounds for logbook ${c}`); else roles[c + v] = true;
      }
    }
    for (const [c, m] of Object.entries(album.music || {})) {
      if (!CARNETS[c]) err('album.json', `music for an unknown logbook "${c}"`);
      else if (m) fileThere(`album.json, music ${c}`, m.path, 'music/');
    }
    for (const [y, r] of Object.entries(album.ranks || {})) {
      if (!/^\d{4}$/.test(y)) err('album.json', `ranks: invalid year "${y}"`);
      for (const [c, n] of Object.entries(r || {})) if (!CARNETS[c] || !isInt(n, 0, 20)) err('album.json', `invalid ranks ${y}.${c} = ${n}`);
    }
    if (album.removed != null && !Array.isArray(album.removed)) err('album.json', 'removed must be a list');
  }

  // Frozen recaps
  const rdir = join(dir, 'recaps');
  for (const f of existsSync(rdir) ? readdirSync(rdir).filter(n => n.endsWith('.json')) : []) {
    const w = `recaps/${f}`, m = f.match(/^(\d{4})-([a-z0-9-]+)\.json$/);
    if (!m || !CARNETS[m[2]]) { err(w, 'expected name: <year>-<logbook>.json'); continue; }
    const s = read(`recaps/${f}`);
    if (!s) continue;
    scanPrivate(w, s);
    if (s.schema !== 1) err(w, `schema = ${s.schema}, expected 1`);
    if (s.Y !== +m[1] || s.carnet !== m[2]) err(w, 'the year or the logbook does not match the file name');
    if (!isDate(s.frozen)) err(w, 'invalid freeze date');
    if (!Array.isArray(s.flights) || s.n !== s.flights.length) err(w, 'number of flights does not match');
    counts.recaps = (counts.recaps || 0) + 1;
  }
  return { errors, warnings, counts };
}

// Run on its own
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = resolve(process.argv[2] || join(dirname(fileURLToPath(import.meta.url)), '..', 'demo'));
  const { errors, warnings, counts } = verifierDonnees(dir);
  console.log(`Data format (${dir})`);
  console.log(`  ${Object.entries(counts).map(([k, v]) => `${k}: ${v}`).join(', ')}`);
  for (const w of warnings) console.log('  ? ' + w);
  for (const e of errors) console.log('  ✗ ' + e);
  console.log(errors.length ? `\n${errors.length} error(s).` : `\nCorrect format${warnings.length ? ` (${warnings.length} point(s) to check)` : ''}.`);
  process.exit(errors.length ? 1 : 0);
}
