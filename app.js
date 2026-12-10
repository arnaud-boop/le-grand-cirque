'use strict';
// SkyLog · Flight logbook
// The page holds no flight data. Flights live in a private GitHub repository:
//   config.json           the travelers, and each one's logbook file
//   <id>.json             one logbook per traveler: the flights and the airports they use, and maybe a history as routes
//   photos/<name>.jpg     one image file per flight photo
// Each save is one commit, so GitHub keeps the full history.

// ═══════════════════════════════════════
//  STATE
// ═══════════════════════════════════════
const CFG_KEY = 'carnet_config';     // { owner, repo, branch, token } for this device
const CARNET_KEY = 'carnet_current'; // logbook last opened on this device
const GH_API = 'https://api.github.com';

// The travelers: one logbook each, listed in config.json in the data repository (no name is written in the code):
//   { schema: 1, travelers: [{ id, name, file, gender ('f' or 'm'), aka }] }
// id: short key (letters, digits, -), used in the address (#id/passeport), the album and the recaps.
// file: the traveler's logbook file. gender: optional, from the French version (feminine word forms); English words are the same for everyone.
// aka: how the others name this person in their companions (e.g. a nickname); the name by default.
let CARNETS = {};
let travelersDoc = null;   // config.json as read
const TRAVELERS_KEY = 'carnet_travelers';   // copy of config.json on this device, for an immediate and offline start
const ofName = n => (/s$/i.test(n) ? `${n}'` : `${n}'s`);   // English possessive: Marc's, James'
function setTravelers(doc) {
  const list = Array.isArray(doc?.travelers) ? doc.travelers.filter(t => t && /^[a-z0-9-]{1,30}$/.test(t.id) && t.name && t.file) : [];
  if (list.length) travelersDoc = doc;
  CARNETS = Object.fromEntries(list.map(t => [t.id, {
    label: String(t.name), of: ofName(String(t.name)), file: String(t.file), cache: `carnet_cache_${t.id}`,
    inOther: String(t.aka || t.name), fem: t.gender === 'f'
  }]));
  return list.length;
}
const travelerIds = () => Object.keys(CARNETS);
let carnet = '';

// ─── Demo mode (index.html?demo=1): the example logbooks of demo/, two invented travelers.
// Nothing is saved: GitHub is never called (ghFetch reads demo/ and keeps changes in this page only), and the
// browser's own memory is replaced by this page's for the site's keys, so the real logbooks of the device are never
// read or touched. The mystery achievements stay hidden. ───
const DEMO = /[?&]demo=1(&|$)/.test(location.search);
if (DEMO) {
  const mem = new Map(), S = Storage.prototype, get = S.getItem, set = S.setItem, rem = S.removeItem;
  const ours = (st, k) => st === window.localStorage && /^carnet_/.test(k) && k !== 'carnet_theme';
  S.getItem = function (k) { return ours(this, k) ? (mem.has(k) ? mem.get(k) : null) : get.call(this, k); };
  S.setItem = function (k, v) { if (ours(this, k)) mem.set(k, String(v)); else set.call(this, k, v); };
  S.removeItem = function (k) { if (ours(this, k)) mem.delete(k); else rem.call(this, k); };
}
const dataFile = () => CARNETS[carnet].file;
const otherCarnets = () => travelerIds().filter(id => id !== carnet);

let cfg = null;
let flights = [];
let routes = [];                      // history without dates: { from, to, count, distKm, ab, abEst, airline, airlineEst } (when the logbook has one)
                                      // ab: flights from -> to (the others go to -> from); abEst: that split is an estimate
                                      // airline: deduced from the airlines per airport; airlineMix: { airline: flights } when
                                      // several airlines share the flights of a route; airlineEst: only probable
                                      // known: [{ airline, year, n }] flights the traveler remembers (they win over the deduction)
let airlinesList = [];                // airlines of the history, without counts
let airportAirlines = {};             // history: airport code -> airlines taken there
let homes = [];                       // where the person lived: [{ from: 'YYYY-MM-DD', airport: 'CDG' }], oldest first (optional)
let memoryTrips = [];                 // history: trips the traveler remembers, flight by flight, without dates (Journal only)
let historyUntil = '';                // last day covered by the history (YYYY-MM-DD)
let countryStatus = {};               // passport: country code -> 'visited' | 'stopover' | 'land'
let aircraftPhotos = {};              // the person's own photos of an aircraft: registration -> ['photos/<name>.jpg', ...]
let milestones = [];                  // flights the person counted themself: [{ n: 100, id: '<flight id>' }]
let dataSha = null;                  // version of the data file this device last saw
let saving = false;
const hasHistory = () => routes.length > 0;

const $ = id => document.getElementById(id);

// ═══════════════════════════════════════
//  UTILITIES
// ═══════════════════════════════════════
const D2R = Math.PI / 180, R2D = 180 / Math.PI;

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
}
// Numbers and dates follow the settings of the device (1,250 or 1 250 or 1.250; 12/10/2026 or 10/12/2026)
function fmtInt(n) { return Math.round(n || 0).toLocaleString(undefined); }
const ordinal = n => { const t = n % 100, u = n % 10; return `${n}${t >= 11 && t <= 13 ? 'th' : u === 1 ? 'st' : u === 2 ? 'nd' : u === 3 ? 'rd' : 'th'}`; };
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2); }
// Search key: upper case, no accents, so "Bodo" finds "Bodø" and "Gdansk" finds "Gdańsk"
const SPECIAL = { 'Ø': 'O', 'Æ': 'AE', 'Œ': 'OE', 'Ł': 'L', 'Đ': 'D', 'ẞ': 'SS', 'Þ': 'TH' };
function norm(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[ØÆŒŁĐẞÞ]/g, c => SPECIAL[c]);
}

function haversine(lat1, lon1, lat2, lon2) {
  const R = 6371, dLat = (lat2 - lat1) * D2R, dLon = (lon2 - lon1) * D2R;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * D2R) * Math.cos(lat2 * D2R) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
function getDistance(from, to) {
  const a = AIRPORTS[from], b = AIRPORTS[to];
  return (a && b) ? Math.round(haversine(a.lat, a.lon, b.lat, b.lon)) : 0;
}

// CO2 estimate: emission factor per km, cabin multiplier, radiative forcing index
function calcCO2(distKm, cabinClass) {
  if (!distKm) return 0;
  const baseKgPerKm = distKm < 1500 ? 0.158 : 0.141;
  const mult = { economy: 1.0, premium: 1.5, business: 2.0, first: 4.0 };
  return Math.round(distKm * baseKgPerKm * (mult[cabinClass] || 1.0) * 2.0);
}
function co2Of(f) { return f.co2kg || calcCO2(f.distKm, f.cabinClass); }
function formatCO2(kg) {
  if (!kg) return '–';
  return kg >= 1000 ? `${(kg / 1000).toFixed(2)} t` : `${fmtInt(kg)} kg`;
}
function kmToMiles(km) { return km * 0.621371; }
function formatDist(km) { return km ? `${fmtInt(km)} km` : '–'; }

// Dates are stored as YYYY-MM-DD and shown in the device's own order (12/10/2026 in the US, 10/12/2026 in the UK)
function formatDate(d) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d || '');
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 12)).toLocaleDateString(undefined, { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' }) : '–';
}
function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function addDays(iso, n) {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const CABIN_LABEL = { economy: 'Economy', premium: 'Premium Economy', business: 'Business', first: 'First' };
function classBadge(c) {
  const map = { economy: 'badge-eco', premium: 'badge-prem', business: 'badge-biz', first: 'badge-first' };
  return `<span class="badge ${map[c] || 'badge-eco'}">${esc(CABIN_LABEL[c] || c)}</span>`;
}

let toastTimer = null;
function showToast(msg, err = false) {
  const t = $('toast');
  t.textContent = msg;
  t.className = err ? 'show error' : 'show';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = ''; }, err ? 6500 : 2800);
}

// Duration: stored in minutes, shown as "2h 05m"
function fmtDur(mins) {
  if (mins == null || mins === '' || !(mins > 0)) return '';
  return `${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, '0')}m`;
}
function fmtMins(mins) {
  if (!mins) return '–';
  const h = Math.floor(mins / 60), m = mins % 60;
  return m ? `${h}h ${String(m).padStart(2, '0')}m` : `${h}h`;
}
// Accepts "2h 05m", "2h05", "2h", "2:05", "125" (minutes). Returns minutes or null.
function parseDuration(v) {
  const s = String(v ?? '').trim().toLowerCase();
  if (!s) return null;
  let m;
  if ((m = s.match(/^(\d{1,2})\s*h\s*(\d{1,2})?\s*(?:m|min)?$/))) return +m[1] * 60 + +(m[2] || 0);
  if ((m = s.match(/^(\d{1,2}):(\d{2})$/))) return +m[1] * 60 + +m[2];
  if ((m = s.match(/^(\d{1,4})\s*(?:m|min)?$/))) return +m[1];
  return null;
}

// Convert a local time in an IANA time zone to a UTC Date. Correct across daylight saving changes.
function localToUTCDate(dateStr, timeStr, ianaZone) {
  const localAsUTC = new Date(`${dateStr}T${timeStr}:00Z`);
  const tzStr = localAsUTC.toLocaleString('en-US', {
    timeZone: ianaZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
  });
  const m = tzStr.match(/(\d+)\/(\d+)\/(\d+),\s*(\d+):(\d+):(\d+)/);
  if (!m) return localAsUTC;
  let [, mo, da, yr, hr, mn, sc] = m.map(Number);
  if (hr === 24) hr = 0;
  const tzAsUTC = new Date(Date.UTC(yr, mo - 1, da, hr, mn, sc));
  return new Date(localAsUTC.getTime() + (localAsUTC.getTime() - tzAsUTC.getTime()));
}

function utf8ToB64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function b64ToUtf8(b64) {
  const bin = atob(String(b64).replace(/\s/g, ''));
  return new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0)));
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src; s.onload = resolve; s.onerror = () => reject(new Error('script'));
    document.head.appendChild(s);
  });
}
async function needXLSX() {
  if (typeof XLSX !== 'undefined') return true;
  try { await loadScript('lib/xlsx.full.min.js'); return typeof XLSX !== 'undefined'; }
  catch (e) { showToast('The Excel module does not load. Check your internet connection.', true); return false; }
}

// ═══════════════════════════════════════
//  DATA FORMAT
// ═══════════════════════════════════════
// Reads one flight in the current format or in the old export format
// (duration as text, photo as embedded image) and returns the current format.
function normalizeFlight(f) {
  if (!f || typeof f !== 'object') return null;
  const s = v => (v == null ? '' : String(v).trim());
  // IATA codes have 3 characters; the history also uses LCCT (the old low-cost terminal of Kuala Lumpur)
  const code = v => { const c = s(v).toUpperCase(); return /^[A-Z0-9]{3,4}$/.test(c) ? c : ''; };
  const date = v => (/^\d{4}-\d{2}-\d{2}$/.test(s(v)) ? s(v) : '');
  const time = v => (/^\d{2}:\d{2}$/.test(s(v)) ? s(v) : '');
  const num = v => (Number.isFinite(+v) && +v > 0 ? Math.round(+v) : null);
  const cabin = ['economy', 'premium', 'business', 'first'].includes(f.cabinClass) ? f.cabinClass : 'economy';
  let photo = null;
  if (typeof f.photo === 'string') {
    if (/^photos\/[A-Za-z0-9_.-]+$/.test(f.photo) || /^data:image\/jpeg;base64,/.test(f.photo)) photo = f.photo;
  }
  return {
    id: /^[A-Za-z0-9_-]{1,40}$/.test(s(f.id)) ? s(f.id) : uid(),
    from: code(f.from), to: code(f.to),
    date: date(f.date),
    departureTime: time(f.departureTime),
    arrivalDate: date(f.arrivalDate) || null,
    arrivalTime: time(f.arrivalTime),
    durationMin: Number.isFinite(f.durationMin) && f.durationMin > 0 ? Math.round(f.durationMin) : parseDuration(f.duration),
    airline: s(f.airline), flightNumber: s(f.flightNumber), cabinClass: cabin,
    registration: s(f.registration).toUpperCase(), aircraftType: aircraftName(s(f.aircraftType)),
    seat: s(f.seat), coTravelers: s(f.coTravelers), notes: s(f.notes),
    distKm: num(f.distKm), co2kg: num(f.co2kg), photo,
    // Planned times (local, from the boarding pass or the airline) and real data (Flightradar24 track)
    schedDep: time(f.schedDep), schedArr: time(f.schedArr),
    real: normalizeReal(f.real),
    // A flight that made history (first A380 on a route…), written by hand in the data; kept when the flight is edited
    ...(s(f.historic) ? { historic: s(f.historic).slice(0, 200) } : {})
  };
}
// Real data of a flight, from a Flightradar24 track: UTC times, distance flown, highest altitude, track file
function normalizeReal(r) {
  if (!r || typeof r !== 'object') return null;
  const iso = v => (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(String(v || '')) ? String(v) : null);
  const x = {
    offBlock: iso(r.offBlock), takeoff: iso(r.takeoff), landing: iso(r.landing), onBlock: iso(r.onBlock),
    km: Number.isFinite(+r.km) && +r.km > 0 ? Math.round(+r.km) : null,
    maxAltFt: Number.isFinite(+r.maxAltFt) && +r.maxAltFt > 0 ? Math.round(+r.maxAltFt) : null,
    fr24: /^[a-z0-9]{6,12}$/i.test(String(r.fr24 || '')) ? String(r.fr24) : null,
    track: /^traces\/[A-Za-z0-9_.-]+\.json$/.test(String(r.track || '')) ? String(r.track) : null
  };
  return x.takeoff && x.landing ? x : null;
}

// City names: the airport lists are in English and shown as they are
function frenchCity(a) { return a; }
Object.values(AIRPORTS).forEach(frenchCity);

// Codes are IATA (3 letters). A field without one keeps its ICAO code (4 letters, e.g. LFPX).
function addAirports(map) {
  if (!map || typeof map !== 'object') return;
  for (const [code, a] of Object.entries(map)) {
    if (!/^[A-Z0-9]{3,4}$/.test(code) || !a || !Number.isFinite(a.lat) || !Number.isFinite(a.lon)) continue;
    AIRPORTS[code] = frenchCity({
      name: String(a.name || code), city: String(a.city || a.name || code), country: String(a.country || ''),
      lat: a.lat, lon: a.lon, tz: a.tz || AIRPORTS[code]?.tz || null,
      ...(Number.isFinite(a.elev) ? { elev: Math.round(a.elev) } : Number.isFinite(AIRPORTS[code]?.elev) ? { elev: AIRPORTS[code].elev } : {})
    });
  }
}

function applyDoc(doc) {
  const list = Array.isArray(doc) ? doc : doc?.flights;
  if (!Array.isArray(list)) throw new StoreError('The data file has an unexpected format.', -1);
  addAirports(doc.airports);
  flights = list.map(normalizeFlight).filter(Boolean);
  const obj = Array.isArray(doc) ? {} : doc;
  routes = (Array.isArray(obj.routes) ? obj.routes : []).map(r => {
    const x = {
      from: String(r?.from || '').toUpperCase(), to: String(r?.to || '').toUpperCase(),
      count: Math.max(0, Math.round(+r?.count || 0)), distKm: Math.max(0, Math.round(+r?.distKm || 0))
    };
    if (Number.isInteger(r?.ab) && r.ab >= 0 && r.ab <= x.count) { x.ab = r.ab; if (r.abEst) x.abEst = true; }
    const al = String(r?.airline || '').trim();
    const mix = {};
    if (r?.airlineMix && typeof r.airlineMix === 'object') {
      for (const [name, n] of Object.entries(r.airlineMix)) if (String(name).trim() && Number.isInteger(n) && n > 0) mix[String(name).trim()] = n;
    }
    const mixTotal = Object.values(mix).reduce((t, n) => t + n, 0);
    if (al) x.airline = al;
    else if (mixTotal && mixTotal <= x.count) x.airlineMix = mix;
    if ((x.airline || x.airlineMix) && r.airlineEst) x.airlineEst = true;
    if (Array.isArray(r?.known)) {
      let left = x.count;
      const known = r.known.map(k => ({
        airline: String(k?.airline || '').trim(),
        year: Number.isInteger(k?.year) && k.year > 1900 && k.year < 2100 ? k.year : null,
        n: Number.isInteger(k?.n) && k.n > 0 ? k.n : 1
      })).filter(k => (k.airline || k.year) && (left -= k.n) >= 0);
      if (known.length) x.known = known.map(k => ({ ...(k.airline ? { airline: k.airline } : {}), ...(k.year ? { year: k.year } : {}), n: k.n }));
    }
    return x;
  }).filter(r => /^[A-Z0-9]{3,4}$/.test(r.from) && /^[A-Z0-9]{3,4}$/.test(r.to) && r.count > 0);
  airlinesList = (Array.isArray(obj.airlines) ? obj.airlines : []).map(s => String(s || '').trim()).filter(Boolean);
  homes = (Array.isArray(obj.homes) ? obj.homes : []).filter(h => /^\d{4}-\d{2}-\d{2}$/.test(h?.from || '') && /^[A-Z0-9]{3,4}$/.test(h?.airport || ''))
    .map(h => ({ from: h.from, airport: h.airport, ...(h.note ? { note: String(h.note) } : {}) })).sort((a, b) => a.from.localeCompare(b.from));
  memoryTrips = (Array.isArray(obj.memoryTrips) ? obj.memoryTrips : []).map(t => ({
    title: String(t?.title || '').trim(), when: String(t?.when || '').trim(), note: String(t?.note || '').trim(),
    year: Number.isInteger(t?.year) ? t.year : null, sort: /^\d{4}(-\d{2})?$/.test(t?.sort || '') ? t.sort : '',
    legs: (Array.isArray(t?.legs) ? t.legs : []).map(l => ({
      from: String(l?.from || '').toUpperCase(), to: String(l?.to || '').toUpperCase(), airline: String(l?.airline || '').trim(),
      year: Number.isInteger(l?.year) ? l.year : null, month: Number.isInteger(l?.month) && l.month >= 1 && l.month <= 12 ? l.month : null,
      date: /^\d{4}-\d{2}-\d{2}$/.test(l?.date || '') ? l.date : null,   // exact day, when a source gives it
      registration: /^[A-Z0-9-]{2,10}$/.test(String(l?.registration || '').toUpperCase()) ? String(l.registration).toUpperCase() : '',
      aircraftType: String(l?.aircraftType || '').trim().slice(0, 60),
      historic: String(l?.historic || '').trim().slice(0, 200),
      connection: !!l?.connection
    })).filter(l => /^[A-Z0-9]{3,4}$/.test(l.from) && /^[A-Z0-9]{3,4}$/.test(l.to)),
    // Dated flights of the same trip, by id, with their place among the remembered ones
    ...((d => d.length ? { dated: d } : {})((Array.isArray(t?.dated) ? t.dated : [])
      .filter(d => typeof d?.id === 'string' && Number.isInteger(d?.at) && d.at >= 0).map(d => ({ id: d.id, at: d.at }))))
  })).filter(t => t.year && (t.legs.length || t.dated?.length));   // a titled trip can hold only dated flights
  airportAirlines = {};
  const aa = obj.airportAirlines;
  if (aa && typeof aa === 'object') {
    for (const [c, list] of Object.entries(aa)) {
      const names = Array.isArray(list) ? list.map(s => String(s || '').trim()).filter(Boolean) : [];
      if (/^[A-Z0-9]{3,4}$/.test(c) && names.length) airportAirlines[c] = names;
    }
  }
  historyUntil = /^\d{4}-\d{2}-\d{2}$/.test(obj.historyUntil || '') ? obj.historyUntil : '';
  countryStatus = {};
  const cs = obj.countryStatus;
  if (cs && typeof cs === 'object') {
    for (const [cc, st] of Object.entries(cs)) if (/^[A-Z]{2}$/.test(cc) && ['visited', 'stopover', 'land'].includes(st)) countryStatus[cc] = st;
  }
  aircraftPhotos = {};
  const ap = obj.aircraftPhotos;
  if (ap && typeof ap === 'object') {
    for (const [reg, list] of Object.entries(ap)) {
      const paths = (Array.isArray(list) ? list : []).filter(p => typeof p === 'string' && /^photos\/[A-Za-z0-9_.-]+\.jpg$/.test(p));
      if (/^[A-Z0-9-]{2,10}$/.test(reg) && paths.length) aircraftPhotos[reg] = paths;
    }
  }
  milestones = (Array.isArray(obj.milestones) ? obj.milestones : [])
    .filter(m => Number.isInteger(m?.n) && m.n > 0 && typeof m?.id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(m.id)).map(m => ({ n: m.n, id: m.id }));
}

// The file content: flights sorted by date, plus every airport they use.
// Airports are saved with the flights so the map, the countries and the
// durations never depend on a download. The history (routes) is kept as it is.
function buildDoc() {
  const sorted = [...flights].sort((a, b) => (a.date + a.departureTime).localeCompare(b.date + b.departureTime));
  const airports = {};
  [...new Set([...sorted, ...routes].flatMap(f => [f.from, f.to]).filter(Boolean))].sort().forEach(c => {
    const a = AIRPORTS[c];
    if (a) airports[c] = { name: a.name, city: a.cityEn || a.city, country: a.country, lat: a.lat, lon: a.lon, tz: a.tz || null, ...(Number.isFinite(a.elev) ? { elev: a.elev } : {}) };
  });
  const doc = { schema: 1, airports, flights: sorted };
  if (routes.length) {
    doc.routes = routes;
    if (airlinesList.length) doc.airlines = airlinesList;
    if (Object.keys(airportAirlines).length) doc.airportAirlines = airportAirlines;
    if (memoryTrips.length) doc.memoryTrips = memoryTrips.map(t => ({ ...t, legs: t.legs.map(l => {
      const x = { from: l.from, to: l.to, airline: l.airline, year: l.year };
      if (l.month) x.month = l.month;
      if (l.date) x.date = l.date;
      if (l.registration) x.registration = l.registration;
      if (l.aircraftType) x.aircraftType = l.aircraftType;
      if (l.historic) x.historic = l.historic;
      if (l.connection) x.connection = true;
      return x;
    }) }));
    if (historyUntil) doc.historyUntil = historyUntil;
  }
  if (homes.length) doc.homes = homes;
  const cs = Object.keys(countryStatus).sort();
  if (cs.length) doc.countryStatus = Object.fromEntries(cs.map(cc => [cc, countryStatus[cc]]));
  if (Object.keys(aircraftPhotos).length) doc.aircraftPhotos = aircraftPhotos;
  if (milestones.length) doc.milestones = milestones;
  return doc;
}

// Every pair of airports flown, both directions together: { key: { a, b, n, km } }.
// km is the distance of one flight. The history counts when withHistory is true.
// ab / ba: flights from a to b / from b to a; unk: flights whose direction is not known; est: the split is an estimate.
function legMap(list, withHistory) {
  const m = {};
  const add = (a, b, n, km, nab, est) => {   // nab: flights from a to b among the n
    if (!a || !b) return;
    if (a === b) nab = n;   // local flights: they leave and come back
    const k = routeKey(a, b);
    const x = m[k] = m[k] || { key: k, a: k.split('-')[0], b: k.split('-')[1], n: 0, km: 0, flights: 0, ab: 0, ba: 0, unk: 0, est: false, al: {}, years: {} };
    x.n += n;
    if (nab == null) x.unk += n;
    else if (a === x.a) { x.ab += nab; x.ba += n - nab; } else { x.ba += nab; x.ab += n - nab; }
    if (est) x.est = true;
    if (km && !x.km) x.km = km;
  };
  // al: airline -> { n, est, ded } (ded: deduced from the Excel lists; est: and only probable). years: year -> flights (when known)
  const addAl = (x, name, n, est, ded) => { const y = x.al[name] = x.al[name] || { n: 0, est: false, ded: false }; y.n += n; if (est) y.est = true; if (ded) y.ded = true; };
  if (withHistory) routes.forEach(r => {
    add(r.from, r.to, r.count, r.distKm, r.ab ?? null, r.abEst);
    const x = m[routeKey(r.from, r.to)];
    // Remembered flights first; the deduced airline only covers the other flights of the route
    const known = r.known || [];
    known.forEach(k => { if (k.airline) addAl(x, k.airline, k.n, false, false); if (k.year) x.years[k.year] = (x.years[k.year] || 0) + k.n; });
    const rest = r.count - known.filter(k => k.airline).reduce((s, k) => s + k.n, 0);
    if (rest > 0 && r.airline) addAl(x, r.airline, rest, r.airlineEst, true);
    else if (rest === r.count && r.airlineMix) Object.entries(r.airlineMix).forEach(([name, n]) => addAl(x, name, n, r.airlineEst, true));
  });
  list.forEach(f => {
    add(f.from, f.to, 1, f.distKm || getDistance(f.from, f.to), 1);
    const x = m[routeKey(f.from, f.to)];
    if (x) x.flights++;   // detailed flights on this route
    if (x && f.airline) addAl(x, f.airline, 1, false, false);
    if (x && f.date) x.years[f.date.slice(0, 4)] = (x.years[f.date.slice(0, 4)] || 0) + 1;
  });
  return m;
}
const allLegs = () => Object.values(legMap(flights, true));
// Direction of a pair of airports: 'ab' or 'ba' when every flight went the same way, '' otherwise
const legDir = l => l.a === l.b || l.unk ? '' : !l.ba ? 'ab' : !l.ab ? 'ba' : '';
// Flight time (take-off to landing, in minutes) estimated from the distance. Calibrated on 60 real flights timed
// on Flightradar24: cruise at 820 km/h, plus up to 17.5 min for the climb and the descent (less on very short flights).
const estFlightMin = km => km > 0 ? km / 820 * 60 + 17.5 * (1 - Math.exp(-km / 150)) : 0;
const EST_RULE = 'distance ÷ 820 km/h, plus up to 17 min 30 s for the climb and the descent (less on very short flights)';

// Totals of the whole logbook. Hours: the real duration when known, else estimated from the distance (history only).
function logTotals() {
  const legs = allLegs();
  const n = legs.reduce((s, l) => s + l.n, 0);
  const km = routes.reduce((s, r) => s + r.count * r.distKm, 0) + flights.reduce((s, f) => s + (f.distKm || 0), 0);
  const estMin = routes.reduce((s, r) => s + r.count * estFlightMin(r.distKm), 0)
    + flights.reduce((s, f) => s + (f.durationMin || (hasHistory() ? estFlightMin(f.distKm || 0) : 0)), 0);
  const co2 = routes.reduce((s, r) => s + r.count * calcCO2(r.distKm, 'economy'), 0) + flights.reduce((s, f) => s + co2Of(f), 0);
  return { legs, n, km, mins: estMin, co2 };
}

// ═══════════════════════════════════════
//  GITHUB STORE
// ═══════════════════════════════════════
class StoreError extends Error {
  constructor(msg, status) { super(msg); this.status = status; }
}

function ghUrl(path) {
  return `${GH_API}/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/contents/${path.split('/').map(encodeURIComponent).join('/')}`;
}
const refQuery = () => `?ref=${encodeURIComponent(cfg.branch)}`;

async function ghFetch(url, opts = {}, raw = false) {
  if (DEMO) return demoFetch(url, opts, raw);
  const headers = {
    'Authorization': `Bearer ${cfg.token}`,
    'Accept': raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28'
  };
  if (opts.body) headers['Content-Type'] = 'application/json';
  let r;
  try { r = await fetch(url, { cache: 'no-store', ...opts, headers }); }
  catch (e) { throw new StoreError('No connection to GitHub. Check your internet connection.', 0); }
  if (r.ok) return r;
  const msg = {
    401: 'The access key was refused or has expired.',
    403: 'GitHub refuses access. The key needs the "Contents: Read and write" permission on the data repository.',
    404: 'Repository or file not found, or the key has no access to this repository.',
    409: 'The data changed on another device.',
    422: 'The data changed on another device.'
  }[r.status] || `GitHub answered with an error (${r.status}).`;
  throw new StoreError(msg, r.status);
}

// The demo's GitHub: reads the files of demo/ on the site; a change (PUT, DELETE) stays in this page only
const demoFiles = new Map();   // path -> base64 content, or null once deleted
async function demoFetch(url, opts, raw) {
  const m = url.match(/\/contents\/([^?]*)/), path = m ? decodeURIComponent(m[1]) : '';
  const method = (opts.method || 'GET').toUpperCase();
  const json = o => new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } });
  const missing = () => new StoreError('Repository or file not found, or the key has no access to this repository.', 404);
  if (!m) return json({});   // the repository itself
  if (method === 'PUT') { demoFiles.set(path, JSON.parse(opts.body).content); return json({ content: { sha: 'demo-' + Date.now(), path } }); }
  if (method === 'DELETE') { demoFiles.set(path, null); return json({}); }
  if (demoFiles.has(path)) {
    const b64 = demoFiles.get(path);
    if (b64 == null) throw missing();
    if (raw) return new Response(Uint8Array.from(atob(b64), c => c.charCodeAt(0)));
    return json({ content: b64, encoding: 'base64', sha: 'demo', path });
  }
  const r = await fetch('demo/' + path, { cache: 'no-cache' }).catch(() => null);
  if (!r || !r.ok) {
    if (/^(photos|traces|videos|music|recaps)(\/|$)/.test(path) && !/\.[a-z0-9]+$/i.test(path)) return json([]);   // an empty folder
    throw missing();
  }
  if (raw) return r;
  const bytes = new Uint8Array(await r.arrayBuffer());
  let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return json({ content: btoa(bin), encoding: 'base64', sha: 'demo', path });
}

// GitHub rejects parallel writes to one branch, so every read of the data
// file and every write goes through this single queue.
let chain = Promise.resolve();
function queue(fn) {
  const p = chain.then(fn);
  chain = p.catch(() => {});
  return p;
}

// Reads one data file. Returns { doc, sha }, or { doc: null, sha: null } when the file does not exist yet.
async function readDataFile(file) {
  let r;
  try { r = await ghFetch(ghUrl(file) + refQuery()); }
  catch (e) {
    if (e.status !== 404) throw e;
    // No data file yet: check that the repository itself answers
    await ghFetch(`${GH_API}/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}`);
    return { doc: null, sha: null };
  }
  const j = await r.json();
  const text = (j.content && j.encoding === 'base64')
    ? b64ToUtf8(j.content)
    : await (await ghFetch(ghUrl(file) + refQuery(), {}, true)).text();   // files over 1 MB
  try { return { doc: JSON.parse(text), sha: j.sha }; }
  catch (e) { throw new StoreError('The data file cannot be read.', -1); }
}

async function loadRemote() {
  const which = carnet;
  const { doc, sha } = await readDataFile(CARNETS[which].file);
  if (which !== carnet) return;   // the other logbook was opened meanwhile
  if (doc) applyDoc(doc);
  else applyDoc({ flights: [] });
  dataSha = sha;
  writeCache();
}

async function putFile(path, b64, message, sha) {
  const body = { message, content: b64, branch: cfg.branch };
  if (sha) body.sha = sha;
  const r = await ghFetch(ghUrl(path), { method: 'PUT', body: JSON.stringify(body) });
  return (await r.json()).content.sha;
}

function persist(message) {
  const which = carnet, body = utf8ToB64(JSON.stringify(buildDoc(), null, 2) + '\n');
  return queue(async () => {
    if (which !== carnet) throw new StoreError('The logbook changed during the save.', -1);
    dataSha = await putFile(CARNETS[which].file, body, `${CARNETS[which].label}: ${message}`, dataSha);
    writeCache();
  });
}

// Adds a copy of a flight to another traveler's logbook (a flight taken together).
// The seat and the photo stay in this logbook only; companions are swapped.
function copyToOtherCarnet(f, to) {
  const from = carnet;
  const people = (f.coTravelers || '').split(',').map(p => p.trim()).filter(p => p && norm(p) !== norm(CARNETS[to].inOther));
  if (!people.some(p => norm(p) === norm(CARNETS[from].inOther))) people.unshift(CARNETS[from].inOther);
  // The track file stays with the original flight; the real times and figures are copied
  const copy = { ...f, id: uid(), seat: '', photo: null, coTravelers: people.join(', '), real: f.real ? { ...f.real, track: null } : null };
  return queue(async () => {
    const { doc, sha } = await readDataFile(CARNETS[to].file);
    const d = doc && !Array.isArray(doc) ? doc : { schema: 1, airports: {}, flights: Array.isArray(doc) ? doc : [] };
    d.flights = Array.isArray(d.flights) ? d.flights : [];
    if (d.flights.some(x => x.date === f.date && x.from === f.from && x.to === f.to)) return 'exists';
    d.flights.push(copy);
    d.flights.sort((a, b) => ((a.date || '') + (a.departureTime || '')).localeCompare((b.date || '') + (b.departureTime || '')));
    d.airports = d.airports && typeof d.airports === 'object' ? d.airports : {};
    [f.from, f.to].forEach(c => {
      const a = AIRPORTS[c];
      if (a && !d.airports[c]) d.airports[c] = { name: a.name, city: a.city, country: a.country, lat: a.lat, lon: a.lon, tz: a.tz || null };
    });
    await putFile(CARNETS[to].file, utf8ToB64(JSON.stringify(d, null, 2) + '\n'), `${CARNETS[to].label}: add flight ${f.from}-${f.to} on ${formatDate(f.date)} (copied from ${CARNETS[from].of} logbook)`, sha);
    try { localStorage.removeItem(CARNETS[to].cache); } catch (e) {}
    return 'added';
  });
}

// Applies a change in memory, then saves it. If the save fails the change is undone.
async function commitChange(mutate, message) {
  const before = flights.slice(), beforeCountries = { ...countryStatus }, which = carnet;
  mutate();
  setStatus('busy', 'Saving…');
  try {
    await persist(message);
    setStatus('ok');
    return true;
  } catch (e) {
    if (which !== carnet) { showToast('Not saved: the logbook changed during the save.', true); return false; }
    flights = before; countryStatus = beforeCountries;
    if (e.status === 409 || e.status === 422) {
      await reloadData(true);
      showToast('The data changed on another device. It has been reloaded. Please make your change again.', true);
    } else {
      setStatus('error', e.message);
      showToast(`Not saved. ${e.message}`, true);
    }
    return false;
  }
}

// ─── Photos: one image file per photo ───
const photoCache = new Map();   // path -> URL the browser can show

async function photoURL(path) {
  if (path.startsWith('data:')) return path;
  if (photoCache.has(path)) return photoCache.get(path);
  const r = await ghFetch(ghUrl(path) + refQuery(), {}, true);
  const url = URL.createObjectURL(new Blob([await r.arrayBuffer()], { type: 'image/jpeg' }));
  photoCache.set(path, url);
  return url;
}
function uploadPhoto(path, dataUrl, message) {
  return queue(async () => {
    await putFile(path, dataUrl.split(',')[1], message);
    photoCache.set(path, dataUrl);
  });
}
// Best effort: a photo file left behind does no harm
function deletePhoto(path, message) {
  if (!path || !/^(photos|traces|videos|music)\//.test(path)) return Promise.resolve();
  return queue(async () => {
    const meta = await (await ghFetch(ghUrl(path) + refQuery())).json();
    await ghFetch(ghUrl(path), { method: 'DELETE', body: JSON.stringify({ message, sha: meta.sha, branch: cfg.branch }) });
    photoCache.delete(path);
  }).catch(() => {});
}

// ─── Local copy and device settings ───
function writeCache() {
  try { localStorage.setItem(CARNETS[carnet].cache, JSON.stringify({ doc: buildDoc(), sha: dataSha, at: Date.now() })); } catch (e) {}
}
function readCache() {
  try { return JSON.parse(localStorage.getItem(CARNETS[carnet].cache) || 'null'); } catch (e) { return null; }
}
function readCfg() {
  if (DEMO) return { owner: 'demo', repo: 'demo', token: 'demo', branch: 'main' };
  try {
    const c = JSON.parse(localStorage.getItem(CFG_KEY) || 'null');
    return (c && c.owner && c.repo && c.token) ? { branch: 'main', ...c } : null;
  } catch (e) { return null; }
}

function setStatus(kind, text) {
  const el = $('sync-status');
  el.className = kind;
  const label = text || { ok: DEMO ? 'Demo, nothing is saved' : 'Synced', busy: 'Working…', error: 'Error' }[kind] || '';
  el.querySelector('span').textContent = kind === 'error' ? 'Not synced' : label;
  el.title = label;
}
function showBanner(text) { $('banner-text').textContent = text; $('banner').hidden = false; }

async function reloadData(silent) {
  setStatus('busy', 'Loading…');
  try {
    await queue(loadRemote);
    $('banner').hidden = true;
    setStatus('ok');
    renderAll();
    setTimeout(() => recapFreezeDue(), 1500);
    if (silent !== true) showToast('Data is up to date.');
    return true;
  } catch (e) {
    setStatus('error', e.message);
    const c = readCache();
    const when = c?.at ? new Date(c.at).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' }) : null;
    let text = e.message;
    if (e.status === 401) text += ' Create a new key on GitHub, then use "Disconnect this device" in the menu to enter it.';
    if (when) text += ` Showing the copy from ${when}.`;
    showBanner(text);
    return false;
  }
}

// ─── First use on a device ───
function showSetup(message) {
  $('app').hidden = true; $('header-actions').hidden = true; $('banner').hidden = true; $('nav').hidden = true; $('who').hidden = true;
  $('setup').hidden = false;
  $('setup-error').textContent = message || '';
  if (!$('cfg-repo').value) {
    const m = /^([a-z0-9-]+)\.github\.io$/i.exec(location.hostname);
  }
}
function showApp() {
  $('setup').hidden = true; $('app').hidden = false; $('header-actions').hidden = false; $('nav').hidden = false; $('who').hidden = travelerIds().length < 2;
}

async function connect(e) {
  e.preventDefault();
  const m = /^(?:https?:\/\/github\.com\/)?([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec($('cfg-repo').value.trim());
  const token = $('cfg-token').value.trim();
  if (!m) { $('setup-error').textContent = 'Write the repository as account/repository-name.'; return; }
  if (!token) return;
  const btn = $('cfg-submit');
  btn.disabled = true; btn.textContent = 'Connecting…';
  $('setup-error').textContent = '';
  cfg = { owner: m[1], repo: m[2], branch: 'main', token };
  try {
    if (!(await loadTravelers())) {
      // A new, empty data repository: keep the key, then ask who travels
      localStorage.setItem(CFG_KEY, JSON.stringify(cfg));
      $('cfg-token').value = '';
      firstLaunch();
      return;
    }
    renderWho(); pickCarnet();
    await queue(loadRemote);
    localStorage.setItem(CFG_KEY, JSON.stringify(cfg));
    $('cfg-token').value = '';
    showApp(); setStatus('ok'); renderAll();
    showToast('Device connected.');
    if (!storedCarnet() && travelerIds().length > 1) openWhoModal();
  } catch (err) {
    cfg = null;
    $('setup-error').textContent = err.message || 'Cannot connect.';
  } finally {
    btn.disabled = false; btn.textContent = 'Connect';
  }
}

function disconnect() {
  if (!confirm('Remove the access key and the local copy from this device?\n\nThe flights stay saved on GitHub.')) return;
  try {
    localStorage.removeItem(CFG_KEY); localStorage.removeItem(CARNET_KEY);
    Object.values(CARNETS).forEach(c => localStorage.removeItem(c.cache)); localStorage.removeItem(TRAVELERS_KEY);
  } catch (e) {}
  cfg = null; flights = []; routes = []; dataSha = null;
  photoCache.forEach(u => { if (u.startsWith('blob:')) URL.revokeObjectURL(u); });
  photoCache.clear();
  showSetup();
}

// ─── Which logbook. Each device remembers the last one; the logbook in the address (#id/…) wins. ───
function storedCarnet() {
  try { const v = localStorage.getItem(CARNET_KEY); return CARNETS[v] ? v : null; } catch (e) { return null; }
}
function hashCarnet() { return hashRoute().carnet; }
// The switcher at the top and the first "which logbook" question, from the travelers' list (hidden for one traveler)
function renderWho() {
  const ids = travelerIds();
  $('who').innerHTML = ids.map(id => `<button type="button" data-carnet="${esc(id)}">${esc(CARNETS[id].label)}</button>`).join('');
  document.querySelector('#who-modal .who-cards').innerHTML = ids.map(id => `<button type="button" class="who-card" data-carnet="${esc(id)}"><span class="who-initial">${esc(CARNETS[id].label.slice(0, 1).toUpperCase())}</span><b>${esc(CARNETS[id].label)}</b><span>${esc(CARNETS[id].of)} logbook</span></button>`).join('');
  $('who').classList.toggle('who-many', ids.length > 2);
}
function updateCarnetUI() {
  document.querySelectorAll('[data-carnet]').forEach(b => {
    const on = b.dataset.carnet === carnet;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  });
  const tab = document.querySelector('.nav-tab[data-view="flights"]');
  tab.querySelector('.lg').textContent = 'My flights';
  tab.querySelector('.sh').textContent = 'Flights';
  document.title = `Le Grand Cirque · ${CARNETS[carnet].label}`;
}
function openWhoModal() { $('who-modal').classList.add('open'); }

async function switchCarnet(name, push = true) {
  if (!CARNETS[name]) return;
  closeModal('who-modal');
  try { localStorage.setItem(CARNET_KEY, name); } catch (e) {}
  if (name === carnet) { updateCarnetUI(); setRoute(false); return; }
  carnet = name;
  setRoute(push);
  flights = []; routes = []; airlinesList = []; airportAirlines = {}; memoryTrips = []; homes = []; historyUntil = ''; countryStatus = {}; aircraftPhotos = {}; milestones = []; dataSha = null;
  mapYear = ''; journalYear = ''; fittedFor = '';
  closeMapPanel();
  $('search-input').value = ''; $('filter-year').value = ''; $('filter-class').value = '';
  const cached = readCache();
  if (cached?.doc) { try { applyDoc(cached.doc); dataSha = cached.sha || null; } catch (e) {} }
  renderAll();
  window.scrollTo(0, 0);
  await reloadData(true);
}

// ─── The travelers' form: at the first launch (empty data repository), and from the menu (add or rename) ───
let tvFirst = false, tvKnown = 0;
const TV_MAX = 12;
function tvRowHTML(t = {}) {
  return `<div class="tv-row" data-id="${esc(t.id || '')}">
    <div class="form-group"><input type="text" class="tv-name" placeholder="First name" maxlength="30" autocomplete="off" value="${esc(t.name || '')}"></div>
    <div class="form-group"><select class="tv-gender" aria-label="He or she (optional)"><option value="m"${t.gender === 'f' ? '' : ' selected'}>He</option><option value="f"${t.gender === 'f' ? ' selected' : ''}>She</option></select></div>
    <div class="form-group tv-aka"><input type="text" class="tv-aka-in" placeholder="Name in the other logbooks, e.g. a nickname (optional)" maxlength="30" autocomplete="off" value="${esc(t.aka && t.aka !== t.name ? t.aka : '')}"></div>
  </div>`;
}
const tvRead = () => [...document.querySelectorAll('#tv-rows .tv-row')].map(r => ({ id: r.dataset.id, name: r.querySelector('.tv-name').value.trim(), gender: r.querySelector('.tv-gender').value, aka: r.querySelector('.tv-aka-in').value.trim() }));
function tvRender(rows) { $('tv-rows').innerHTML = rows.map(tvRowHTML).join(''); $('tv-n').textContent = rows.length; }
function tvCount(d) {
  const rows = tvRead();
  if (d > 0 && rows.length < TV_MAX) rows.push({});
  if (d < 0 && rows.length > Math.max(1, tvKnown)) rows.pop();
  tvRender(rows);
  if (d > 0) [...document.querySelectorAll('#tv-rows .tv-name')].pop()?.focus();
}
function openTravelers(first) {
  tvFirst = first;
  const known = first ? [] : (travelersDoc?.travelers || []).filter(t => CARNETS[t.id]);
  tvKnown = known.length;
  $('tv-title').textContent = first ? 'Who\'s traveling?' : 'Travelers';
  $('tv-intro').textContent = first
    ? 'How many people will have a logbook? Give each one a first name: each person gets a logbook, a passport and a recap. "He" or "she" is optional: the English words are the same for everyone. You can add more people later, in the ☰ menu.'
    : 'Change a first name, or add a traveler. The site never deletes a logbook: to remove someone, edit config.json in the data repository.';
  $('tv-count').hidden = !first; $('tv-add').hidden = first; $('tv-close').hidden = first;
  $('tv-error').textContent = '';
  tvRender(first ? [{}] : known);
  $('travelers-modal').classList.add('open');
  if (first) document.querySelector('#tv-rows .tv-name')?.focus();
}
// A short key from a first name (Élodie -> elodie), not taken yet
function tvId(name, taken) {
  const base = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 20) || 'traveler';
  let id = base, k = 2;
  while (taken.has(id) || ['config', 'album'].includes(id)) id = `${base}-${k++}`;
  taken.add(id);
  return id;
}
async function tvSave() {
  const rows = tvRead().filter(r => r.name || r.id);
  if (!rows.length || rows.some(r => !r.name)) { $('tv-error').textContent = 'A first name is missing.'; return; }
  const btn = $('tv-save');
  btn.disabled = true; btn.textContent = 'Saving…';
  $('tv-error').textContent = '';
  try {
    const { doc, sha } = await queue(() => readDataFile('config.json'));
    const old = Array.isArray(doc?.travelers) ? doc.travelers : [];
    const taken = new Set(old.map(t => t.id)), files = new Set(old.map(t => t.file));
    const list = [];
    for (const r of rows) {
      const was = old.find(t => t.id === r.id);
      const aka = r.aka && r.aka !== r.name ? r.aka : undefined;
      if (was) { list.push({ ...was, name: r.name, gender: r.gender, ...(aka ? { aka } : { aka: undefined }) }); continue; }
      // A new traveler: a key, and an empty logbook file (never one that already exists)
      let id = tvId(r.name, taken), file = `${id}.json`;
      while (files.has(file) || (await queue(() => readDataFile(file))).doc) { id = tvId(r.name, taken); file = `${id}.json`; }
      files.add(file);
      await queue(() => putFile(file, utf8ToB64(JSON.stringify({ schema: 1, airports: {}, flights: [] }, null, 2) + '\n'), `New logbook: ${r.name}`));
      list.push({ id, name: r.name, file, gender: r.gender, ...(aka ? { aka } : {}) });
    }
    // Travelers left out of the form (none today) keep their place
    old.filter(t => !list.some(x => x.id === t.id)).forEach(t => list.push(t));
    const next = { ...(doc || {}), schema: 1, travelers: JSON.parse(JSON.stringify(list)) };
    await queue(() => putFile('config.json', utf8ToB64(JSON.stringify(next, null, 2) + '\n'), old.length ? 'Travelers changed' : 'Logbook travelers', sha));
    setTravelers(next);
    try { localStorage.setItem(TRAVELERS_KEY, JSON.stringify(next)); } catch (e) {}
    const first = tvFirst;
    tvFirst = false; closeModal('travelers-modal');
    renderWho();
    if (first) {
      pickCarnet();
      await queue(loadRemote);
      showApp(); setStatus('ok'); showView('passport'); renderAll();
      showToast(list.length > 1 ? `✅ ${list.length} logbooks created. Add your first flight!` : '✅ Logbook created. Add your first flight!');
    } else {
      showApp(); updateCarnetUI(); renderAll();
      showToast('✅ Travelers saved.');
    }
  } catch (e) {
    $('tv-error').textContent = `Not saved. ${e.message || ''}`;
  } finally {
    btn.disabled = false; btn.textContent = 'Save';
  }
}
// The first launch: the connection works but the data repository has no travelers yet
function firstLaunch() {
  $('setup').hidden = true; $('app').hidden = true; $('banner').hidden = true; $('nav').hidden = true; $('who').hidden = true; $('header-actions').hidden = true;
  openTravelers(true);
}

// ─── Menu ───
function toggleMenu(e) { e.stopPropagation(); $('menu').hidden = !$('menu').hidden; }
function menuDo(fn) { $('menu').hidden = true; fn(); }
function pickImport() { $('import-file').click(); }

// ═══════════════════════════════════════
//  VIEWS
// ═══════════════════════════════════════
let charts = [];

function showView(name, push = true) {
  // A new tab starts at the top of the page, not at the scroll position of the previous tab
  if (!$('view-' + name)?.classList.contains('active')) window.scrollTo(0, 0);
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + name));
  document.querySelectorAll('.nav-tab').forEach(t => t.classList.toggle('active', t.dataset.view === name));
  // On a phone the tab bar scrolls sideways: bring the active tab into view
  const tabEl = document.querySelector(`.nav-tab[data-view="${name}"]`), nav = tabEl?.parentElement;
  if (tabEl) {
    tabEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (!tabEl.nextElementSibling) nav.scrollLeft = nav.scrollWidth;      // the last tab: all the way, so no fade covers it
    if (!tabEl.previousElementSibling) nav.scrollLeft = 0;
  }
  if (name !== 'map') closeMapPanel();   // the map panel belongs to the map: leaving the tab closes it
  setRoute(push);
  renderAll();
  setTimeout(updateNavFade, 300);
}

// ─── Address and Back button ───
// The address names the logbook and the tab (#id/fun): a reload stays there. Each tab is one entry of the
// browser history, so Back returns to the previous tab. An open window (flight sheet, list, map panel) adds one
// more entry: Back closes it first.
const VIEW_SLUG = { passport: 'passport', journal: 'journal', map: 'map', flights: 'flights', analytics: 'stats', fun: 'fun', achievements: 'achievements' };
const SLUG_VIEW = Object.fromEntries(Object.entries(VIEW_SLUG).map(([v, sl]) => [sl, v]));
function hashRoute() {
  const [c, v] = decodeURIComponent(location.hash.slice(1)).toLowerCase().split('/');
  return { carnet: CARNETS[c] ? c : null, view: SLUG_VIEW[v] || null };
}
const currentView = () => (document.querySelector('.view.active')?.id || 'view-passport').slice(5);
function setRoute(push) {
  const h = `#${carnet}/${VIEW_SLUG[currentView()]}`;
  if (location.hash === h && !history.state?.layer) return;
  const url = location.pathname + location.search + h;
  try {
    // From an open window (a list row that opens a tab): the window's entry becomes the tab, so Back skips it
    if (push && !history.state?.layer) history.pushState({ view: 1 }, '', url);
    else history.replaceState({ view: 1 }, '', url);
  } catch (e) {}
}
// Windows that Back closes: the modals (not the first "who are you" question) and the map panel
const openLayers = () => [...document.querySelectorAll('.modal-overlay.open')].filter(m => m.id !== 'who-modal');
const layerOpen = () => openLayers().length > 0 || !$('map-panel').hidden;
let layerBack = false;   // a history.back() of our own, after a window closed by its button
function syncLayer() {
  const open = layerOpen();
  try {
    if (open && !history.state?.layer) history.pushState({ layer: 1 }, '', location.href);
    else if (!open && history.state?.layer) { layerBack = true; history.back(); }
  } catch (e) {}
}
// Watched after the change: a window closed and another opened in the same click count as one window
const layerWatch = new MutationObserver(syncLayer);
[...document.querySelectorAll('.modal-overlay'), $('map-panel')].forEach(el => layerWatch.observe(el, { attributes: true, attributeFilter: ['class', 'hidden'] }));
function applyRoute() {
  if (!cfg) return;
  const r = hashRoute();
  if (r.carnet && r.carnet !== carnet) switchCarnet(r.carnet, false);
  const v = r.view || 'passport';
  if (v !== currentView()) showView(v, false);
}
window.addEventListener('popstate', () => {
  if (layerBack) {
    layerBack = false;
    if (layerOpen() && !history.state?.layer) syncLayer();   // a new window opened meanwhile
    return;
  }
  if (history.state?.layer && !layerOpen()) { try { history.replaceState({ view: 1 }, '', location.href); } catch (e) {} }
  if (layerOpen() && !history.state?.layer) {
    openLayers().forEach(m => closeModal(m.id));
    closeMapPanel();
  }
  applyRoute();
});
// A fade on the side of the tab bar where more tabs are hidden
function scrollFade(el) {
  if (!el) return;
  el.classList.toggle('more-right', el.scrollLeft + el.clientWidth < el.scrollWidth - 2);
  el.classList.toggle('more-left', el.scrollLeft > 2);
}
// A row of pills that scrolls (phone): show the selected one, then the fades
function pillsInView(row) {
  if (!row) return;
  requestAnimationFrame(() => {
    const on = row.querySelector('.pill.on');
    if (on && row.scrollWidth > row.clientWidth) row.scrollLeft = on.offsetLeft - row.offsetLeft - 16;
    scrollFade(row);
  });
}
function updateNavFade() { [document.querySelector('nav'), ...document.querySelectorAll('.pills')].forEach(scrollFade); }
// 'scroll' does not bubble: listened to on the way down, for the tab bar and every row of pills
document.addEventListener('scroll', e => { if (e.target.matches?.('nav, .pills')) scrollFade(e.target); }, { capture: true, passive: true });
window.addEventListener('resize', updateNavFade);
setTimeout(updateNavFade, 0);
function renderAll() {
  updateCarnetUI();
  if ($('app').hidden) return;
  const active = document.querySelector('.view.active')?.id;
  if (active === 'view-passport') renderPassport();
  else if (active === 'view-map') renderMap();
  else if (active === 'view-flights') renderFlightsTable();
  else if (active === 'view-journal') renderJournal();
  else if (active === 'view-analytics') renderAnalytics();
  else if (active === 'view-fun') renderFun();
  else if (active === 'view-achievements') renderAchievements();
}
const city = code => AIRPORTS[code]?.city || code || '';

// ═══════════════════════════════════════
//  PASSPORT
// ═══════════════════════════════════════
// Country status. Countries reached by plane get an automatic status:
// "visited" when at least one stay was there, "stopover" when every visit
// was a connection left the same day. countryStatus (saved in the data file)
// can override it, and adds countries visited without flying ("land").
const STATUS_LABEL = { visited: 'visited by plane', land: 'visited without flying', stopover: 'stopover only' };

function countryInfo() {
  const trips = buildTrips();
  const auto = {};   // cc -> { stay: bool, first, trips:Set, n }
  const touch = (cc, date, tripIdx, isStay, n = 1) => {
    if (!cc) return;
    const c = auto[cc] = auto[cc] || { stay: false, first: date, trips: new Set(), n: 0 };
    if (date < c.first) c.first = date;
    c.n += n;
    if (isStay) { c.stay = true; if (tripIdx >= 0) c.trips.add(tripIdx); }
  };
  const home = homeAirport();
  if (home && AIRPORTS[home]) touch(AIRPORTS[home].country, hasHistory() ? '' : flights.reduce((m, f) => f.date < m ? f.date : m, '9999'), -1, true, 0);
  // A logbook with a history counts the flights that leave or reach each country: a flight inside one country counts once.
  const hist = hasHistory();
  const countries = f => [...new Set([f.from, f.to].map(c => AIRPORTS[c]?.country).filter(Boolean))];
  // The history has no dates: every country it reaches counts as visited ('' = before the detailed flights)
  routes.forEach(r => countries(r).forEach(cc => touch(cc, '', -1, true, r.count)));
  if (hist) flights.forEach(f => countries(f).forEach(cc => touch(cc, f.date, -1, false)));
  trips.forEach((t, ti) => t.flights.forEach((f, i) => {
    const next = t.flights[i + 1];
    const transit = isConnection(f, next);
    touch(AIRPORTS[f.to]?.country, arrivalDay(f), ti, !transit, hist ? 0 : 1);
    if (i === 0 && f.from !== home) touch(AIRPORTS[f.from]?.country, f.date, ti, true, hist ? 0 : 1);
  }));
  // Dated flights kept in a titled trip of the Journal are not in the automatic trips: their countries count here.
  // A connection is not a stay. Their remembered flights are already in the history (routes).
  memoryJournalTrips().filter(t => t.flights.some(f => !f.memory)).forEach(t => {
    const items = t.flights, conn = connectionsOf(items);
    items.forEach((f, i) => {
      if (f.memory) return;
      touch(AIRPORTS[f.to]?.country, arrivalDay(f), -1, !conn[i], hist ? 0 : 1);
      if (i === 0 && f.from !== home) touch(AIRPORTS[f.from]?.country, f.date, -1, true, hist ? 0 : 1);
    });
  });
  const visited = [], stopover = [];
  for (const [cc, c] of Object.entries(auto)) {
    const autoStatus = c.stay ? 'visited' : 'stopover';
    const status = countryStatus[cc] === 'stopover' || countryStatus[cc] === 'visited' ? countryStatus[cc] : autoStatus;
    const row = { cc, first: c.first, trips: c.trips.size, n: c.n, status, auto: autoStatus, overridden: status !== autoStatus };
    (status === 'stopover' ? stopover : visited).push(row);
  }
  for (const [cc, st] of Object.entries(countryStatus)) {
    if (st === 'land' && !auto[cc]) visited.push({ cc, first: '', trips: 0, n: 0, status: 'land', auto: null, overridden: true });
  }
  // Order: history (most flights first), then by first visit; countries without flights last
  const sortKey = r => r.status === 'land' ? 'z' : r.first ? 'b' + r.first : 'a';
  const order = (a, b) => sortKey(a).localeCompare(sortKey(b)) || (b.n - a.n) || a.cc.localeCompare(b.cc);
  visited.sort(order);
  stopover.sort(order);
  return { visited, stopover, trips };
}

function homeAirport() {
  const counts = {};
  allLegs().forEach(l => [l.a, l.b].forEach(c => { counts[c] = (counts[c] || 0) + l.n; }));
  return Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
}
// Passages per airport (departures and arrivals together), history included
function airportPassages() {
  const counts = {};
  allLegs().forEach(l => {
    counts[l.a] = (counts[l.a] || 0) + l.n;
    if (l.b !== l.a) counts[l.b] = (counts[l.b] || 0) + l.n;
  });
  return counts;
}

const STAMP_COLORS = ['#B23A2E', '#1E7864', '#2E6DAE', '#7A4FB0', '#B5651D', '#A33A6B', '#3E7D2A', '#9A6A12', '#2B6E8F', '#8C2A37'];
function stampHTML(row, i) {
  const cls = row.status === 'land' ? 'land' : row.status === 'stopover' ? 'stop' : '';
  const color = row.status === 'stopover' ? '' : `color:${STAMP_COLORS[i % STAMP_COLORS.length]};`;
  const rot = ((row.cc.charCodeAt(0) * 7 + row.cc.charCodeAt(1) * 3) % 15) - 7;
  const sub = row.status === 'land' ? 'no flight'
    : row.status === 'stopover' ? 'stopover'
    : row.first ? `${row.first.slice(0, 4)}${row.trips > 1 ? ' · ' + row.trips + '×' : ''}`
    : plural(row.n, 'flight', 'flights');
  return `<button type="button" class="stamp ${cls}" style="${color}transform:rotate(${rot}deg)" data-country="${esc(row.cc)}" title="${esc(countryName(row.cc))}: ${esc(STATUS_LABEL[row.status])}. Click to change.">
    <span class="flag">${countryFlag(row.cc)}</span><span class="cn">${esc(countryName(row.cc))}</span><span class="yr">${esc(sub)}</span></button>`;
}

// Small world map for the passport cover, drawn once from world.js (simplified for its size)
let miniWorld = null;   // [{ cc, d }] SVG paths, equirectangular, 2 units per degree
const MINI = { x0: -180, x1: 192, y0: 84, y1: -57, k: 2 };
function miniWorldPaths() {
  if (miniWorld || typeof WORLD === 'undefined') return miniWorld || [];
  const X = lon => ((lon - MINI.x0) * MINI.k).toFixed(1), Y = lat => ((MINI.y0 - lat) * MINI.k).toFixed(1);
  miniWorld = WORLD.countries.map(c => {
    let d = '';
    let biggest = null;   // largest ring of the country, kept even when simplification removes everything
    c.r.forEach(r => {
      let x = 0, y = 0, lx = null, ly = null, ring = '', n = 0, minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
      for (let i = 0; i < r.length; i += 2) {
        x += r[i]; y += r[i + 1];
        const lon = x / 100, lat = y / 100;
        minX = Math.min(minX, lon); maxX = Math.max(maxX, lon); minY = Math.min(minY, lat); maxY = Math.max(maxY, lat);
        // keep a point only when it moved at least 0.7 degree: plenty for a 360 px wide map
        if (lx === null || Math.abs(lon - lx) + Math.abs(lat - ly) >= 0.7) { ring += (n ? 'L' : 'M') + X(lon) + ' ' + Y(lat); lx = lon; ly = lat; n++; }
      }
      if (n >= 3) d += ring + 'Z';
      const size = (maxX - minX) + (maxY - minY);
      if (!biggest || size > biggest.size) biggest = { size, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
    });
    // A country too small to survive (Singapore, Malta…) becomes a small diamond so it can still be colored
    if (!d && biggest) {
      const r = 0.9;
      d = `M${X(biggest.cx)} ${Y(biggest.cy + r)}L${X(biggest.cx + r)} ${Y(biggest.cy)}L${X(biggest.cx)} ${Y(biggest.cy - r)}L${X(biggest.cx - r)} ${Y(biggest.cy)}Z`;
    }
    return { cc: c.c || '', d };
  }).filter(p => p.d);
  return miniWorld;
}
function miniWorldSVG(info) {
  const st = {};
  info.visited.forEach(r => { st[r.cc] = 'v'; });
  info.stopover.forEach(r => { st[r.cc] = 's'; });
  const w = (MINI.x1 - MINI.x0) * MINI.k, h = (MINI.y0 - MINI.y1) * MINI.k;
  const dots = usedAirportsAll().map(c => `<circle cx="${((AIRPORTS[c].lon - MINI.x0) * MINI.k).toFixed(1)}" cy="${((MINI.y0 - AIRPORTS[c].lat) * MINI.k).toFixed(1)}" r="2.6"/>`).join('');
  return `<svg class="mini-world" viewBox="0 0 ${w} ${h}" role="img" aria-label="Map of the countries visited">
    ${miniWorldPaths().map(p => `<path class="${st[p.cc] === 'v' ? 'v' : st[p.cc] === 's' ? 's' : ''}" d="${p.d}"/>`).join('')}
    <g class="dots">${dots}</g></svg>`;
}
function usedAirportsAll() { return [...new Set([...flights, ...routes].flatMap(f => [f.from, f.to]))].filter(c => AIRPORTS[c]); }

// Departure board: each value written in split-flap tiles
function flapTiles(text) {
  return `<span class="tiles">${[...String(text).toUpperCase()].map(ch => ch === ' ' ? '<i class="gap"></i>' : `<i>${esc(ch)}</i>`).join('')}</span>`;
}
function shortType(t) { return String(t || '').replace(/^(Boeing|Airbus|Embraer|Bombardier|De Havilland|ATR)\s+/i, '').trim(); }

function renderPassport() {
  const el = $('passport');
  if (!flights.length && !hasHistory()) {
    el.innerHTML = '<div class="empty-state"><div class="emoji">🛂</div><p>The passport fills up with your flights.</p><button class="btn btn-primary" onclick="openModal()">+ Add the first flight</button></div>';
    return;
  }
  const H = hasHistory();
  const info = countryInfo();
  const T = logTotals();
  const km = T.km;
  const mins = H ? T.mins : flights.reduce((s, f) => s + (f.durationMin || 0), 0);
  const airports = usedAirportsAll().length;
  const first = flights.reduce((m, f) => f.date < m ? f.date : m, '9999');
  const last = flights.reduce((m, f) => f.date > m ? f.date : m, '0000');
  const hours = Math.floor(mins / 60);
  const nCountries = info.visited.length;
  const totalCO2 = T.co2;
  const home = homeAirport();
  const label = CARNETS[carnet].label;
  if (H) { renderPassportHistory(el, { info, T, hours, airports, nCountries, home, first, last, label }); return; }
  const longest = [...flights].filter(f => f.durationMin > 0).sort((a, b) => b.durationMin - a.durationMin)[0];
  const count = key => { const o = {}; flights.forEach(f => { if (f[key]) o[f[key]] = (o[f[key]] || 0) + 1; }); return Object.entries(o).sort((a, b) => b[1] - a[1]); };
  const types = count('aircraftType'), airlines = count('airline');
  const tiedAirline = airlines[1] && airlines[1][1] === airlines[0][1] ? airlines[1][0] : '';
  const seats = { window: 0, middle: 0, aisle: 0 };
  flights.forEach(f => { const p = seatPosition(f)?.pos; if (p) seats[p]++; });
  const seatTotal = seats.window + seats.middle + seats.aisle;
  const [favPos, favN] = Object.entries(seats).sort((a, b) => b[1] - a[1])[0];
  const POS = { window: 'Window', middle: 'Middle', aisle: 'Aisle' };
  const pad = s => (s + '<'.repeat(44)).slice(0, 44);
  const flags = info.visited.map(r => countryFlag(r.cc)).join(' ');

  const row = (label, value, sub, onclick) => `<button type="button" class="board-row" onclick="${onclick}">
      <span class="board-label">${label}</span>${flapTiles(value)}<span class="board-sub">${sub}</span></button>`;

  el.innerHTML = `${recapBanner()}
    <div class="cover">
      <div class="cover-top">
        <div><div class="cover-kicker">${esc(CARNETS[carnet].of)} logbook · ${esc(home || '')}</div><h1>Travel<br>passport</h1></div>
        ${rankEmblemButton()}
      </div>
      <div class="cover-map">${miniWorldSVG(info)}</div>
      <div class="cover-flags" title="Countries visited">${flags}</div>
      <div class="kpis">
        <button class="kpi" onclick="showView('flights')"><b>${flights.length}</b><span>flights</span></button>
        <button class="kpi" onclick="showDistancePopup()"><b>${fmtInt(km)}</b><span>km · ${(km / 40075).toFixed(1)}× around Earth</span></button>
        <button class="kpi" onclick="showDurationPopup()"><b>${hours} h</b><span>in the air</span></button>
        <button class="kpi" onclick="document.getElementById('stamps').scrollIntoView({behavior:'smooth',block:'start'})"><b>${nCountries}</b><span>countries visited</span></button>
        <button class="kpi" onclick="showAirportsPopup()"><b>${airports}</b><span>airports</span></button>
        <button class="kpi" onclick="showView('journal')"><b>${info.trips.length}</b><span>trips</span></button>
      </div>
      <div class="cover-fields">
        <div><span>First flight</span><b>${formatDate(first)}</b></div>
        <div><span>Last flight</span><b>${formatDate(last)}</b></div>
        <div><span>Home airport</span><b>${esc(home || '–')} · ${esc(city(home))}</b></div>
      </div>
      <div class="mrz" aria-hidden="true">${esc(pad(`P<UTO<<${label.toUpperCase()}<<FLIGHT<LOGBOOK`))}<br>${esc(pad(`${flights.length}FLT<${Math.round(km)}KM<${nCountries}CTRY<${first.slice(0, 4)}`))}</div>
    </div>

    <h2 class="sec-title" id="stamps">Stamps</h2>
    <div class="legend">
      <span><i class="dot"></i>visited by plane</span>
      <span><i class="dot d"></i>visited without flying</span>
      <span><i class="dot g"></i>stopover only</span>
      <span class="muted">Click a stamp to change its status.</span>
    </div>
    <div class="stamps" id="stamps-visited">
      ${info.visited.map(stampHTML).join('')}
      <button type="button" class="stamp add" onclick="openAddCountry()" title="Add a country visited without flying"><span class="flag">+</span><span class="cn">Add a country</span><span class="yr">no flight</span></button>
    </div>
    ${info.stopover.length ? `<h2 class="sec-title" style="font-size:19px;margin-top:26px">Stopover only</h2>
    <div class="stamps" id="stamps-stopover">${info.stopover.map(stampHTML).join('')}</div>` : ''}

    <h2 class="sec-title">Record board</h2>
    <div class="board">
      <div class="board-head"><span>Records</span><span>Value</span><span>Detail</span></div>
      ${row('Hours in the air', hours, `or ${(mins / 60 / 24).toFixed(1)} days`, 'showDurationPopup()')}
      ${longest ? row('Longest flight', `${longest.from}-${longest.to}`, `${fmtDur(longest.durationMin)} · ${fmtInt(longest.distKm)} km · ${formatDate(longest.date)}`, `openFlightDetail('${longest.id}')`) : ''}
      ${row('Trips around Earth', (km / 40075).toFixed(1) + 'X', `${fmtInt(km)} km traveled`, 'showDistancePopup()')}
      ${types.length ? row('Favorite aircraft', shortType(types[0][0]).slice(0, 10), `${esc(types[0][0])} · ${plural(types[0][1], 'flight', 'flights')}`, "showView('analytics')") : ''}
      ${airlines.length ? row('Favorite airline', airlines[0][0].slice(0, 10), `${plural(airlines[0][1], 'flight', 'flights')}${tiedAirline ? ` · tied with ${esc(tiedAirline)}` : ''}`, "showView('analytics')") : ''}
      ${seatTotal ? row('Favorite seat', POS[favPos], `${favN} of ${seatTotal} known seats`, "showView('analytics')") : ''}
      ${row('Estimated CO₂e', (totalCO2 / 1000).toFixed(1) + 'T', 'radiative forcing included', 'showCO2Popup()')}
    </div>`;
  addShowMore('stamps-visited', 8);
  addShowMore('stamps-stopover', 8);
}

// Passport of a logbook with a history: the history has routes and counts, no dates.
// Hours are estimated from the distance (see estFlightMin).
function renderPassportHistory(el, { info, T, hours, airports, nCountries, home, last, label }) {
  const km = T.km;
  const legs = T.legs.filter(l => l.a !== l.b);   // loops (local flights) have no route on the map
  const longest = [...legs].sort((a, b) => b.km - a.km)[0];
  const frequent = [...legs].sort((a, b) => b.n - a.n || b.km - a.km)[0];
  const passages = airportPassages();
  const airlines = new Set([...airlinesList, ...flights.map(f => f.airline).filter(Boolean)]);
  const pad = s => (s + '<'.repeat(44)).slice(0, 44);
  const flags = info.visited.map(r => countryFlag(r.cc)).join(' ');
  const row = (lbl, value, sub, onclick) => `<button type="button" class="board-row" onclick="${onclick}">
      <span class="board-label">${lbl}</span>${flapTiles(value)}<span class="board-sub">${sub}</span></button>`;

  el.innerHTML = `${recapBanner()}
    <div class="cover">
      <div class="cover-top">
        <div><div class="cover-kicker">${esc(CARNETS[carnet].of)} logbook · ${esc(home || '')}</div><h1>Travel<br>passport</h1></div>
        ${rankEmblemButton()}
      </div>
      <div class="cover-map">${miniWorldSVG(info)}</div>
      <div class="cover-flags" title="Countries visited">${flags}</div>
      <div class="kpis">
        <button class="kpi" onclick="showView('flights')"><b>${fmtInt(T.n)}</b><span>flights</span></button>
        <button class="kpi" onclick="showDistancePopup()"><b>${fmtInt(km)}</b><span>km · ${(km / 40075).toFixed(1)}× around Earth</span></button>
        <button class="kpi" onclick="showDurationPopup()"><b>${fmtInt(hours)} h</b><span>in the air (estimated)</span></button>
        <button class="kpi" onclick="document.getElementById('stamps').scrollIntoView({behavior:'smooth',block:'start'})"><b>${nCountries}</b><span>countries visited</span></button>
        <button class="kpi" onclick="showAirportsPopup()"><b>${airports}</b><span>airports</span></button>
        <button class="kpi" onclick="showView('flights')"><b>${T.legs.length}</b><span>different routes</span></button>
      </div>
      <div class="cover-fields">
        <div><span>History</span><b>${historyUntil ? 'until ' + formatDate(historyUntil) : '–'}</b></div>
        <div><span>Last flight entered</span><b>${flights.length ? formatDate(last) : 'none yet'}</b></div>
        <div><span>Home airport</span><b>${esc(home || '–')} · ${esc(city(home))}</b></div>
      </div>
      <div class="mrz" aria-hidden="true">${esc(pad(`P<<<<<${label.toUpperCase()}<<FLIGHT<LOGBOOK`))}<br>${esc(pad(`${T.n}FLT<${Math.round(km)}KM<${nCountries}CTRY<${T.legs.length}RTE`))}</div>
    </div>

    <h2 class="sec-title" id="stamps">Stamps</h2>
    <div class="legend">
      <span><i class="dot"></i>visited by plane</span>
      <span><i class="dot d"></i>visited without flying</span>
      <span><i class="dot g"></i>stopover only</span>
      <span class="muted">The history has no dates: every country counts as visited. Click a stamp to change its status.</span>
    </div>
    <div class="stamps" id="stamps-visited">
      ${info.visited.map(stampHTML).join('')}
      <button type="button" class="stamp add" onclick="openAddCountry()" title="Add a country visited without flying"><span class="flag">+</span><span class="cn">Add a country</span><span class="yr">no flight</span></button>
    </div>
    ${info.stopover.length ? `<h2 class="sec-title" style="font-size:19px;margin-top:26px">Stopover only</h2>
    <div class="stamps" id="stamps-stopover">${info.stopover.map(stampHTML).join('')}</div>` : ''}

    <h2 class="sec-title">Record board</h2>
    <div class="board">
      <div class="board-head"><span>Records</span><span>Value</span><span>Detail</span></div>
      ${row('Hours in the air', fmtInt(hours), `estimated from the distance, or ${(mins2days(T.mins))} days`, 'showDurationPopup()')}
      ${longest ? row('Longest route', `${longest.a}-${longest.b}`, `${fmtInt(longest.km)} km · ${esc(city(longest.a))} ↔ ${esc(city(longest.b))} · ${plural(longest.n, 'flight', 'flights')}`, `openRouteOnMap('${longest.key}')`) : ''}
      ${frequent ? row('Favorite route', `${frequent.a}-${frequent.b}`, `${plural(frequent.n, 'flight', 'flights')} · ${esc(city(frequent.a))} ↔ ${esc(city(frequent.b))}`, `openRouteOnMap('${frequent.key}')`) : ''}
      ${home ? row('Main airport', home, `${fmtInt(passages[home])} visits · ${esc(city(home))}`, `openAirportOnMap('${home}')`) : ''}
      ${row('Trips around Earth', (km / 40075).toFixed(1) + 'X', `${fmtInt(km)} km traveled`, 'showDistancePopup()')}
      ${airlines.size ? row('Airlines', String(airlines.size), 'different airlines', "showView('analytics')") : ''}
      ${row('Estimated CO₂e', (T.co2 / 1000).toFixed(0) + 'T', 'in economy class, radiative forcing included', 'showCO2Popup()')}
    </div>`;
  addShowMore('stamps-visited', 8);
  addShowMore('stamps-stopover', 8);
}
const mins2days = mins => (mins / 60 / 24).toFixed(1);

// From another tab: open the map on one route or one airport
// The panel opens at once; the map frames the route or the airport as soon as it is built (first visit)
function whenMapExists(fn, tries = 50) { if (mapgl) fn(); else if (tries > 0) setTimeout(() => whenMapExists(fn, tries - 1), 100); }
function openRouteOnMap(key) {
  mapYear = '';
  mapSelection = { type: 'route', key };
  showView('map');
  showRoutePanel(key);
  whenMapExists(() => focusRoute(key));
}
function openAirportOnMap(code) {
  mapYear = '';
  mapSelection = { type: 'airport', code };
  showView('map');
  showAirportPanel(code);
  whenMapExists(() => focusAirport(code));
}

// ─── Country sheet: change the status of one country ───
function openCountrySheet(cc) {
  const info = countryInfo();
  const row = [...info.visited, ...info.stopover].find(r => r.cc === cc);
  if (!row) return;
  const list = flights.filter(f => AIRPORTS[f.from]?.country === cc || AIRPORTS[f.to]?.country === cc).sort(byDateDesc);
  const hist = routes.filter(r => AIRPORTS[r.from]?.country === cc || AIRPORTS[r.to]?.country === cc).sort((a, b) => b.count - a.count);
  const opt = (status, label, help) => `<button type="button" class="${row.status === status ? 'on' : ''}" data-set-status="${status}">
      <span>${status === 'stopover' ? '◌' : status === 'land' ? '◍' : '●'}</span><span>${label}<small>${help}</small></span></button>`;
  const body = row.status === 'land'
    ? `<p class="muted" style="margin-bottom:12px">Country added by hand, visited without flying.</p>
       <div class="choice"><button type="button" data-set-status="remove"><span>✕</span><span>Remove this country<small>It disappears from the passport.</small></span></button></div>`
    : `<div class="choice">
        ${opt('visited', 'Visited', 'Counts as a country visited.')}
        ${opt('stopover', 'Stopover only', 'A connection without a stay. Does not count.')}
       </div>
       ${row.overridden ? `<p class="muted" style="margin:-4px 0 12px">Set by hand. The automatic status was "${esc(STATUS_LABEL[row.auto])}". <button type="button" class="mp-link" data-set-status="auto">Back to the automatic status</button></p>` : `<p class="muted" style="margin:-4px 0 12px">Status calculated automatically from the flights.</p>`}
       ${hist.length ? `<div class="section-label">History: ${plural(hist.reduce((s, r) => s + r.count, 0), 'flight', 'flights')}</div>
       <ul class="stat-popup-list">${hist.map((r, i) => routeLi(r.from, r.to, i, `${r.count}×`, `${fmtInt(r.distKm)} km`)).join('')}</ul>` : ''}
       ${list.length ? `<div class="section-label">${hist.length ? plural(list.length, 'dated flight', 'dated flights') : plural(list.length, 'flight', 'flights')}</div>
       <ul class="stat-popup-list">${list.map((f, i) => flightLi(f, i, esc(f.airline || ''))).join('')}</ul>` : ''}
       ${(m => m.length ? `<div class="section-label" style="margin-top:12px">${plural(m.length, 'remembered flight', 'remembered flights')}</div>
       <ul class="stat-popup-list">${m.map((x, i) => memLi(x, i, esc(x.l.airline || ''))).join('')}</ul>` : '')(memoryLegs(l => AIRPORTS[l.from]?.country === cc || AIRPORTS[l.to]?.country === cc, ''))}`;
  showStatPopup(`${countryFlag(cc)} ${countryName(cc)}`, body);
  $('stat-popup-body').dataset.country = cc;
}

async function setCountryStatus(cc, status) {
  const name = countryName(cc);
  const label = { visited: 'visited', stopover: 'stopover only', land: 'visited without flying', auto: 'automatic status', remove: 'removed' }[status];
  closeModal('stat-popup-modal');
  const ok = await commitChange(() => {
    if (status === 'auto' || status === 'remove') delete countryStatus[cc];
    else countryStatus[cc] = status;
  }, `Passport: ${name}, ${label}`);
  if (ok) { showToast(`${name}: ${label}.`); renderAll(); }
}

// Every country with an ISO code from the map outlines, in the device language, sorted
function allCountries() {
  // Antarctica is not on the world map, but it can be reached (by ship): it is offered too
  const codes = typeof WORLD !== 'undefined' ? [...new Set([...WORLD.countries.map(c => c.c).filter(Boolean), 'AQ'])] : ['AQ'];
  return codes.map(cc => [cc, countryName(cc)]).sort((a, b) => a[1].localeCompare(b[1]));
}

function openAddCountry() {
  const known = new Set([...countryInfo().visited, ...countryInfo().stopover].map(r => r.cc));
  const options = allCountries().filter(([cc]) => !known.has(cc))
    .map(([cc, name]) => `<option value="${esc(cc)}">${countryFlag(cc)} ${esc(name)}</option>`).join('');
  showStatPopup('Add a country visited without flying', `
    <p class="muted" style="margin-bottom:8px">For example a country visited by train, car or boat.</p>
    <select class="country-select" id="add-country-select"><option value="">Choose a country…</option>${options}</select>
    <div class="form-actions"><button type="button" class="btn btn-ghost" onclick="closeModal('stat-popup-modal')">Cancel</button>
    <button type="button" class="btn btn-primary" onclick="const v=$('add-country-select').value; if(v) setCountryStatus(v,'land')">Add</button></div>`);
}

// ─── Theme (per device) ───
const THEMES = ['light', 'dark', 'auto'];
const THEME_LABEL = { light: 'light', dark: 'dark', auto: 'automatic' };
function currentTheme() { return document.documentElement.dataset.theme || 'light'; }
function updateThemeButton() { if ($('theme-btn')) $('theme-btn').textContent = `Theme: ${THEME_LABEL[currentTheme()]}`; }
function cycleTheme() {
  const next = THEMES[(THEMES.indexOf(currentTheme()) + 1) % THEMES.length];
  document.documentElement.dataset.theme = next;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', next === 'dark' ? '#17130F' : '#F6EFE2');
  try { localStorage.setItem('carnet_theme', next); } catch (e) {}
  updateThemeButton();
  renderAll();
  showToast(`Theme: ${THEME_LABEL[next]}.`);
}

// ═══════════════════════════════════════
//  STAT POPUPS
// ═══════════════════════════════════════
function countryFlag(code) {
  if (!/^[A-Za-z]{2}$/.test(code || '')) return '';
  return String.fromCodePoint(...[...code.toUpperCase()].map(c => 0x1F1E6 - 65 + c.charCodeAt(0)));
}
function countryName(cc) {
  try { return new Intl.DisplayNames([navigator.language || 'en'], { type: 'region' }).of(cc) || cc; } catch (e) { return cc; }
}
function showStatPopup(title, html) {
  delete $('stat-popup-body').dataset.country;
  $('stat-popup-title').textContent = title;
  $('stat-popup-body').innerHTML = html;
  $('stat-popup-modal').querySelector('.modal').classList.remove('al-wide');
  $('stat-popup-modal').classList.add('open');
}
// Rows of a popup list: a click opens the flight sheet, the route or the airport on the map, or a remembered flight
const goAttrs = (attr, val) => ` class="pl-go" ${attr}="${esc(val)}" tabindex="0" role="button"`;
function flightLi(f, i, value, valueStyle = '') {
  return `<li${goAttrs('data-flight', f.id)}>
    <span class="stat-popup-rank">${i + 1}</span>
    <span class="stat-popup-label" style="color:var(--accent2)">${esc(f.from || '?')} → ${esc(f.to || '?')}</span>
    <span class="stat-popup-sub">${esc(city(f.from))} → ${esc(city(f.to))}, ${formatDate(f.date)}</span>
    <span class="stat-popup-value" style="${valueStyle}">${value}</span>
  </li>`;
}

// One route of the history in a popup list
function routeLi(a, b, i, value, sub) {
  return `<li${goAttrs('data-route', routeKey(a, b))}>
    <span class="stat-popup-rank">${i + 1}</span>
    <span class="stat-popup-label" style="color:var(--accent2)">${esc(a)} ${a === b ? '↺' : '↔ ' + esc(b)}</span>
    <span class="stat-popup-sub">${a === b ? esc(city(a)) + ', local flights' : esc(city(a)) + ' ↔ ' + esc(city(b))}${sub ? ', ' + sub : ''}</span>
    <span class="stat-popup-value">${value}</span>
  </li>`;
}
// Routes of a logbook with a history, sorted by a value; used by the passport figures
function showLegsPopup(title, val, fmt, note) {
  const legs = allLegs().filter(l => val(l) > 0).sort((a, b) => val(b) - val(a));
  showStatPopup(title, `${note ? `<p class="muted" style="margin-bottom:8px">${note}</p>` : ''}
    <ul class="stat-popup-list">${legs.map((l, i) => routeLi(l.a, l.b, i, fmt(l), plural(l.n, 'flight', 'flights'))).join('')}</ul>`);
}

function showAirportsPopup() {
  if (hasHistory()) {
    const p = airportPassages();
    const rows = Object.keys(p).filter(c => AIRPORTS[c]).sort((a, b) => p[b] - p[a]).map((c, i) => `<li${goAttrs('data-airport', c)}>
        <span class="stat-popup-rank">${i + 1}</span>
        <span class="stat-popup-label" style="color:var(--accent2);font-weight:700">${esc(c)}</span>
        <span class="stat-popup-sub">${esc(`${AIRPORTS[c].city}, ${countryName(AIRPORTS[c].country)}`)}</span>
        <span class="stat-popup-value" title="departures and arrivals">${fmtInt(p[c])}</span>
      </li>`).join('');
    showStatPopup('🏢 Airports, by number of visits', `<ul class="stat-popup-list">${rows}</ul>`);
    return;
  }
  if (!flights.length) return;
  const dep = {}, arr = {};
  flights.forEach(f => {
    if (f.from) dep[f.from] = (dep[f.from] || 0) + 1;
    if (f.to) arr[f.to] = (arr[f.to] || 0) + 1;
  });
  const rows = [...new Set([...Object.keys(dep), ...Object.keys(arr)])]
    .map(c => ({ c, dep: dep[c] || 0, arr: arr[c] || 0 }))
    .sort((a, b) => (b.dep + b.arr) - (a.dep + a.arr))
    .map((x, i) => {
      const ap = AIRPORTS[x.c];
      return `<li${goAttrs('data-airport', x.c)}>
        <span class="stat-popup-rank">${i + 1}</span>
        <span class="stat-popup-label" style="color:var(--accent2);font-weight:700">${esc(x.c)}</span>
        <span class="stat-popup-sub">${ap ? esc(`${ap.city}, ${countryName(ap.country)}`) : ''}</span>
        <span class="stat-popup-value" title="departures and arrivals">↑${x.dep} ↓${x.arr}</span>
      </li>`;
    }).join('');
  showStatPopup('🏢 Airports', `<ul class="stat-popup-list">${rows}</ul>`);
}

function showCO2Popup() {
  if (hasHistory()) {
    showLegsPopup('🌱 Routes by CO₂e (total)', l => l.n * calcCO2(l.km, 'economy'), l => formatCO2(l.n * calcCO2(l.km, 'economy')), 'Estimated in economy class, radiative forcing included.');
    return;
  }
  if (!flights.length) return;
  const rows = [...flights].sort((a, b) => co2Of(b) - co2Of(a))
    .map((f, i) => flightLi(f, i, formatCO2(co2Of(f)), 'color:var(--green)')).join('');
  showStatPopup('🌱 Flights by CO₂e (highest first)', `<ul class="stat-popup-list">${rows}</ul>`);
}

function showDurationPopup() {
  if (hasHistory()) {
    showLegsPopup('⏱️ Routes by hours in the air (total)', l => l.n * estFlightMin(l.km), l => `${fmtInt(l.n * estFlightMin(l.km) / 60)} h`,
      `Hours from takeoff to landing, estimated from the distance: ${EST_RULE}. Rule based on 60 real flights timed on Flightradar24.`);
    return;
  }
  if (!flights.length) return;
  const list = flights.filter(f => f.durationMin > 0).sort((a, b) => b.durationMin - a.durationMin);
  if (!list.length) {
    showStatPopup('⏱️ Time in the air', '<p style="color:var(--text3);padding:8px 0">No duration saved. Add the departure and arrival times of a flight.</p>');
    return;
  }
  showStatPopup('⏱️ Flights by duration (longest first)',
    `<ul class="stat-popup-list">${list.map((f, i) => flightLi(f, i, fmtDur(f.durationMin))).join('')}</ul>`);
}

function showDistancePopup() {
  if (hasHistory()) {
    showLegsPopup('🌍 Routes by distance (longest first)', l => l.km, l => `${fmtInt(l.km)} km`);
    return;
  }
  if (!flights.length) return;
  const rows = flights.filter(f => f.distKm > 0).sort((a, b) => b.distKm - a.distKm)
    .map((f, i) => flightLi(f, i, `${fmtInt(f.distKm)} km`)).join('');
  showStatPopup('🌍 Flights by distance (longest first)', `<ul class="stat-popup-list">${rows}</ul>`);
}

// ═══════════════════════════════════════
//  FLIGHTS TABLE
// ═══════════════════════════════════════
// "My flights": every flight as a compact ticket, grouped by year when sorted by date.
const SORTS = {
  'date-desc': { label: 'Newest first', val: f => (f.sortDate || f.date) + f.departureTime, dir: -1, byYear: true },
  'date-asc': { label: 'Oldest first', val: f => (f.sortDate || f.date) + f.departureTime, dir: 1, byYear: true },
  'dist-desc': { label: 'Longest distance', val: f => f.distKm || 0, dir: -1 },
  'dur-desc': { label: 'Longest duration', val: f => durMinutes(f), dir: -1 },
  'airline-asc': { label: 'Airline (A → Z)', val: f => norm(f.airline) + (f.sortDate || f.date), dir: 1 },
  'co2-desc': { label: 'Most CO₂e', val: f => co2Of(f), dir: -1 }
};
let sortMode = 'date-desc';
// Short month name from MONTHS_SHORT (English)
function monthShort(iso) { return MONTHS_SHORT[+iso.slice(5, 7) - 1] || ''; }

function flightTicket(f, showYear) {
  const meta = [f.aircraftType, f.registration].filter(Boolean).join(' · ');
  // A remembered flight without its day: the month (or a dash) and the year
  const day = f.date ? `<b>${esc(f.date.slice(8, 10))}</b><span>${esc(monthShort(f.date))}${showYear ? ' ' + esc(f.date.slice(0, 4)) : ''}</span>`
    : `<b>${f.month ? esc(monthShort(`${f.year}-${String(f.month).padStart(2, '0')}-15`)) : '–'}</b><span>${esc(f.yearShort || f.year)}</span>`;
  return `<li class="fl" ${f.memory ? `data-mem="${f.ti}:${f.li}"` : `data-flight="${esc(f.id)}"`} tabindex="0" role="button" aria-label="View flight ${esc(f.from)} to ${esc(f.to)}, ${esc(flightWhen(f))}">
    <div class="fl-date">${day}</div>
    <div class="fl-route">
      <div class="fl-codes">${esc(f.from)}<i aria-hidden="true">✈</i>${esc(f.to)}</div>
      <div class="fl-sub">${esc(city(f.from))} → ${esc(city(f.to))}</div>
    </div>
    <div class="fl-air">
      <div>${esc(f.airline || '–')}${f.flightNumber ? ` <span class="fl-mono">${esc(f.flightNumber)}</span>` : ''}</div>
      <div class="fl-sub">${esc(meta || ' ')}</div>
    </div>
    <div class="fl-num">
      <div>${formatDist(f.distKm)}</div>
      <div class="fl-sub">${durShown(f) || '–'}</div>
    </div>
    <div class="fl-tags">${f.memory ? '<span class="memo-tag">from memory</span>' : f.cabinClass !== 'economy' ? classBadge(f.cabinClass) : ''}<span class="fl-ph">${pgCache?.badges.has(flightKey(f)) ? '<span class="has-badge" title="This flight unlocked an achievement" aria-label="with achievement">🏅</span>' : ''}${f.photo ? '<span class="has-photo" title="Photo in the flight details" aria-label="with photo">📷</span>' : ''}</span><span class="fl-seat-slot">${f.seat ? `<span class="fl-seat" title="Seat">${esc(f.seat)}</span>` : ''}</span></div>
  </li>`;
}

// "Routes" (logbook with a history): one line per pair of airports, history and detailed flights together
const ROUTE_SORTS = {
  count: { label: 'Most frequent', val: l => l.n },
  dist: { label: 'Longest', val: l => l.km },
  total: { label: 'Total distance', val: l => l.n * l.km },
  code: { label: 'A → Z', val: null }
};
let routeSort = 'count';
let flightsView = 'flights';   // logbook with a history: 'flights' (dated flights only) or 'routes' (every route, history included)
let airlineSort = 'flights';   // statistics of a logbook with a history: airlines ranked by 'flights' or by 'airports'

// Airlines of a route, most flights first (taken, remembered or deduced): "Air France, Lufthansa"
const routeAirlines = l => Object.entries(l.al).sort((a, b) => b[1].n - a[1].n).map(([a]) => a).join(', ');
function routeRow(l) {
  const loop = l.a === l.b;
  const A = AIRPORTS[l.a] || {}, B = AIRPORTS[l.b] || {};
  const countries = loop || A.country === B.country ? `${countryFlag(A.country)} ${esc(countryName(A.country || ''))}`
    : `${countryFlag(A.country)} ${esc(countryName(A.country || ''))} ↔ ${countryFlag(B.country)} ${esc(countryName(B.country || ''))}`;
  return `<li class="fl rt${loop ? ' loop' : ''}" ${loop ? '' : `data-route="${esc(l.key)}" tabindex="0" role="button" aria-label="View route ${esc(l.a)} ${esc(l.b)} on the map"`}>
    <div class="fl-date"><b>${l.n}</b><span>${l.n > 1 ? 'flights' : 'flight'}</span></div>
    <div class="fl-route">
      <div class="fl-codes">${esc(l.a)}<i aria-hidden="true">${loop ? '↺' : '↔'}</i>${loop ? '' : esc(l.b)}</div>
      <div class="fl-sub">${loop ? `${esc(city(l.a))}, nonstop loop` : `${esc(city(l.a))} ↔ ${esc(city(l.b))}`}</div>
    </div>
    <div class="fl-air">
      <div>${countries}</div>
      <div class="fl-sub">${esc([routeAirlines(l), l.flights ? `including ${plural(l.flights, 'dated flight', 'dated flights')}` : ''].filter(Boolean).join(' · ')) || ' '}</div>
    </div>
    <div class="fl-num">
      <div>${formatDist(l.km)}</div>
      <div class="fl-sub">${l.n > 1 ? `${fmtInt(l.n * l.km)} km in total` : ' '}</div>
    </div>
    <div class="fl-tags"></div>
  </li>`;
}

function renderRoutesTable() {
  const search = norm($('search-input').value);
  const all = allLegs();
  const legs = all.filter(l => {
    if (!search) return true;
    const A = AIRPORTS[l.a] || {}, B = AIRPORTS[l.b] || {};
    return norm([l.a, l.b, A.city, B.city, A.name, B.name, countryName(A.country || ''), countryName(B.country || ''), ...Object.keys(l.al)].join(' ')).includes(search);
  });
  const s = ROUTE_SORTS[routeSort];
  legs.sort((a, b) => s.val ? (s.val(b) - s.val(a)) || a.key.localeCompare(b.key) : a.key.localeCompare(b.key));
  const n = legs.reduce((t, l) => t + l.n, 0), km = legs.reduce((t, l) => t + l.n * l.km, 0);
  $('flights-count').textContent = `${plural(legs.length, 'route', 'routes')} · ${fmtInt(n)} flights · ${fmtInt(km)} km${legs.length !== all.length ? ` (of ${all.length} routes)` : ''}`;
  $('flights-table').innerHTML = legs.length ? `<ol class="fl-list">${legs.map(routeRow).join('')}</ol>`
    : '<div class="empty-state"><div class="emoji">🔍</div><p>No route matches this search.</p></div>';
}

let flightSortOptions = null;   // the sort menu of the flights, kept while the routes use it
let pgCache = null;   // progression of the open logbook, for the 🏅 of My flights
function renderFlightsTable() {
  pgCache = progression();
  const H = hasHistory(), routesView = H && flightsView === 'routes';
  const sw = $('flights-switch');
  sw.hidden = !H;
  if (H) {
    const nDated = flights.length + memoryTrips.reduce((s, t) => s + t.legs.length, 0), nRoutes = allLegs().length;
    sw.innerHTML = [['flights', `Flights (${nDated})`], ['routes', `All routes (${nRoutes})`]].map(([k, l]) =>
      `<button type="button" role="tab" data-flights-view="${k}" aria-selected="${flightsView === k}" class="${flightsView === k ? 'on' : ''}">${l}</button>`).join('');
    // What "Flights" holds, and which flights of the history are left out of it, and why
    const one = {};
    [...flights, ...allMemFlights()].forEach(f => { const k = routeKey(f.from, f.to); one[k] = (one[k] || 0) + 1; });
    const loose = allLegs().map(l => ({ l, n: l.n - (one[l.key] || 0) })).filter(x => x.n > 0).sort((a, b) => b.n - a.n);
    const nLoose = loose.reduce((t, x) => t + x.n, 0);
    const ex = loose.slice(0, 3).map(x => `${x.n} ${esc(x.l.a)} ↔ ${esc(x.l.b)}`).join(', ');
    $('flights-switch-note').innerHTML = `<b>Flights</b>: the ${fmtInt(nDated)} flights known one by one, with their date or their remembered trip.`
      + (nLoose > 0 ? ` ${fmtInt(nLoose)} of the ${fmtInt(nDated + nLoose)} flights in the logbook are missing here. They come from the Excel file, which gives only the number of flights per route, with no date and no trip (${ex}${loose.length > 3 ? '…' : ''}). So they cannot be shown one by one. They are counted in <b>All routes</b>, which groups the flights by pair of airports.` : '');
  }
  $('flights-switch-note').hidden = !H;
  const sel = $('sort-select');
  flightSortOptions = flightSortOptions || sel.innerHTML;
  $('search-input').placeholder = routesView ? 'Airport, city, country, airline…' : 'Airport, city, airline, aircraft, companion…';
  $('filter-year').hidden = routesView;
  if (routesView) {
    $('filter-class').hidden = true;
    if (sel.dataset.mode !== 'routes') {
      sel.innerHTML = Object.entries(ROUTE_SORTS).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join('');
      sel.dataset.mode = 'routes';
      sel.value = routeSort;
    }
    routeSort = ROUTE_SORTS[sel.value] ? sel.value : routeSort;
    renderRoutesTable();
    return;
  }
  if (sel.dataset.mode === 'routes') { sel.innerHTML = flightSortOptions; sel.dataset.mode = ''; sel.value = sortMode; }
  updateYearFilter();
  // The class filter appears only when the logbook has more than one class
  const multiClass = new Set(flights.map(f => f.cabinClass)).size > 1;
  $('filter-class').hidden = !multiClass;
  if (!multiClass) $('filter-class').value = '';
  if (!SORTS[$('sort-select').value]) $('sort-select').value = sortMode;
  sortMode = $('sort-select').value;
  const search = norm($('search-input').value);
  const year = $('filter-year').value, cls = $('filter-class').value;

  // Dated flights and remembered ones (logbook with a history), in one list
  const all = [...flights, ...allMemFlights()];
  const filtered = all.filter(f => {
    const a = AIRPORTS[f.from] || {}, b = AIRPORTS[f.to] || {};
    const str = norm([f.from, f.to, f.airline, f.flightNumber, f.registration, f.aircraftType, a.city, b.city, a.name, b.name, f.coTravelers,
      f.memory ? memoryTrips[f.ti].title + ' from memory' : ''].join(' '));
    if (search && !str.includes(search)) return false;
    if (year && flightYear(f) !== year) return false;
    if (cls && f.cabinClass !== cls) return false;
    return true;
  });
  const sort = SORTS[sortMode];
  filtered.sort((a, b) => { const va = sort.val(a), vb = sort.val(b); return va < vb ? -sort.dir : va > vb ? sort.dir : 0; });

  const km = filtered.reduce((s, f) => s + (f.distKm || 0), 0);
  const nMem = filtered.filter(f => f.memory).length;
  $('flights-count').textContent = all.length
    ? `${plural(filtered.length, 'flight', 'flights')}${filtered.length !== all.length ? ` of ${all.length}` : ''}${nMem ? `, including ${nMem} from memory` : ''} · ${fmtInt(km)} km`
    : '';

  const box = $('flights-table');
  if (!all.length) {
    box.innerHTML = '<div class="empty-state"><div class="emoji">✈️</div><p>No flights yet.</p><button class="btn btn-primary" onclick="openModal()">+ Add the first flight</button></div>';
    return;
  }
  if (!filtered.length) {
    box.innerHTML = '<div class="empty-state"><div class="emoji">🔍</div><p>No flight matches these filters.</p></div>';
    return;
  }
  if (sort.byYear) {
    const groups = [];
    filtered.forEach(f => {
      const y = flightYear(f);
      if (!groups.length || groups[groups.length - 1].year !== y) groups.push({ year: y, list: [] });
      groups[groups.length - 1].list.push(f);
    });
    box.innerHTML = groups.map(g => `<section class="fl-year">
        <div class="fl-year-head"><h2>${esc(g.year)}</h2><span>${plural(g.list.length, 'flight', 'flights')} · ${fmtInt(g.list.reduce((s, f) => s + (f.distKm || 0), 0))} km</span></div>
        <ol class="fl-list">${g.list.map(f => flightTicket(f, false)).join('')}</ol>
      </section>`).join('');
  } else {
    box.innerHTML = `<ol class="fl-list">${filtered.map(f => flightTicket(f, true)).join('')}</ol>`;
  }
}

function updateYearFilter() {
  const sel = $('filter-year');
  const years = [...new Set([...flights, ...allMemFlights()].map(flightYear).filter(Boolean))].sort().reverse();
  const cur = sel.value;
  sel.innerHTML = '<option value="">All years</option>' + years.map(y => `<option value="${esc(y)}" ${cur === y ? 'selected' : ''}>${esc(y)}</option>`).join('');
}

// ═══════════════════════════════════════
//  FLIGHT DETAIL
// ═══════════════════════════════════════
let detailId = null;

async function openFlightDetail(flightId) {
  const f = flights.find(x => x.id === flightId);
  if (f) flightSheet(f);
}
// The sheet of a remembered flight: the same sheet as a dated one, with what is known of it
function openMemoryFlight(ti, li) {
  const f = memFlight(ti, li);
  if (f) flightSheet(f);
}
// The sheet of a flight, dated or remembered: the same blocks in the same order, "–" where nothing is known
async function flightSheet(f) {
  const mem = !!f.memory;
  const myBadges = flightBadges(f);
  detailId = mem ? `m${f.ti}:${f.li}` : f.id;
  const myId = detailId;
  const fromA = AIRPORTS[f.from] || {}, toA = AIRPORTS[f.to] || {};
  const co2 = co2Of(f);
  const place = a => a.name ? `${esc(a.name)}<br>${esc(a.city)}, ${esc(countryName(a.country))}` : '';
  const arrDay = f.arrivalDate && f.arrivalDate !== f.date ? ` <span style="font-size:11px;color:var(--text3)">(${formatDate(f.arrivalDate)})</span>` : '';
  const trip = journalTripOf(f);
  const [ts, te] = trip?.allDated ? [trip.dStart, trip.dEnd] : [trip?.start, trip?.end];
  const tripWhen = !trip ? '' : trip.memory && !trip.allDated ? trip.when : ts === te ? formatDate(ts) : `${formatDate(ts)} → ${formatDate(te)}`;
  const connection = mem ? f.connection : datedConnection(f);
  const item = (label, value, sub = '', wide = false) => `<div class="detail-item"${wide ? ' style="grid-column:1/-1"' : ''}>
        <div class="detail-item-label">${label}</div>
        <div class="detail-item-value"${wide ? ' style="font-size:15px"' : ''}>${value}</div>
        ${sub ? `<div class="detail-item-sub">${sub}</div>` : ''}
      </div>`;

  $('detail-modal-body').innerHTML = `
    <button class="modal-close" onclick="closeModal('detail-modal')" aria-label="Close">✕</button>
    <div class="detail-route">${esc(f.from || '?')} <span style="color:var(--text3)">→</span> ${esc(f.to || '?')}</div>
    <div class="detail-sub">${[esc([f.airline, f.flightNumber].filter(Boolean).join(' · ')), esc(flightWhen(f)), mem ? '<span class="memo-badge">from memory</span>' : '', connection ? 'connection' : ''].filter(Boolean).join(' · ')}</div>
    ${badgeChipsHTML(myBadges)}

    <div class="detail-photo" id="detail-photo">
      ${f.registration
        ? '<div class="detail-photo-msg" style="padding-top:12px">🔍 Looking for a photo of the aircraft…</div>'
        : '<div class="detail-photo-placeholder">✈️</div><div class="detail-photo-msg">No registration saved</div>'}
    </div>

    ${co2 ? `<div class="detail-co2">
      <div class="detail-co2-icon">🌱</div>
      <div>
        <div class="detail-co2-val">${formatCO2(co2)} CO₂e</div>
        <div class="detail-co2-label">Estimated carbon footprint${f.cabinClass ? '' : ', in economy class'}, radiative forcing included</div>
      </div>
    </div>` : ''}

    <div class="detail-grid">
      ${item('✈ Departure', `${esc(f.from || '–')} ${depShown(f) ? '· ' + depShown(f) : ''}`, place(fromA))}
      ${item('🛬 Arrival', `${esc(f.to || '–')} ${arrShown(f) ? '· ' + arrShown(f) : ''}${arrDay}`, place(toA))}
      ${item('⏱ Duration', durShown(f) || '–', f.distKm ? formatDist(f.distKm) : '')}
      ${item('🎫 Class', esc(CABIN_LABEL[f.cabinClass] || '–'), f.seat ? 'Seat ' + esc(f.seat) : 'Seat not saved')}
      ${item('🛩 Aircraft', esc(f.aircraftType || '–'), esc(f.registration))}
      ${item('🏢 Airline', esc(f.airline || '–'), esc(f.flightNumber))}
      ${item('👥 Traveled with', esc(f.coTravelers || '–'), '', true)}
      ${trip ? item('🧳 Trip', esc(trip.places.join(' · ')), esc([tripWhen, trip.memory ? trip.note : ''].filter(Boolean).join(' · ')), true) : ''}
    </div>

    ${f.notes ? `<div class="detail-notes">📝 ${esc(f.notes)}</div>` : ''}

    ${planVsRealHTML(f)}
    <div style="margin-top:20px">
      <div class="section-label">🗺️ Route</div>
      <div class="pr-track" id="pr-track"><div class="detail-photo-msg" style="padding:16px">Loading the map…</div></div>
      <div class="pr-legend">${f.real?.track ? 'Solid line: real path (Flightradar24). Dotted line: shortest line between the two airports.' : 'Dotted line: theoretical path, the shortest line between the two airports.'}</div>
    </div>
    ${lineHTML(f.from, f.to, f.id)}

    ${f.photo ? `<div style="margin-top:20px">
      <div class="section-label">📷 Flight photo</div>
      <div id="user-photo" class="detail-photo-msg" style="text-align:left;padding:0">Loading the photo…</div>
    </div>` : ''}

    <div class="detail-actions">
      <button class="btn btn-ghost" onclick="closeModal('detail-modal')">Close</button>
      ${trip ? `<button class="btn btn-secondary" data-sheet-trip>View the trip in the Journal</button>` : ''}
      <button class="btn btn-secondary" onclick="closeModal('detail-modal');openRouteOnMap('${esc(routeKey(f.from, f.to))}')">View on the map</button>
      ${mem ? '' : `<button class="btn btn-secondary" onclick="closeModal('detail-modal');openModal('${f.id}')">Edit</button>
      <button class="btn btn-primary" onclick="closeModal('detail-modal');openReturnFlight('${f.id}')" title="New flight ${esc(f.to)} → ${esc(f.from)}, prefilled">↩ Return flight</button>
      <button class="btn btn-danger" style="margin-left:auto" onclick="deleteFlight('${f.id}')">Delete</button>`}
    </div>`;
  const tb = $('detail-modal-body').querySelector('[data-sheet-trip]');
  if (tb) tb.onclick = () => { closeModal('detail-modal'); openJournalTripOf(f); };
  $('detail-modal-body').querySelectorAll('[data-pg-replay]').forEach(b => {
    const withLadder = x => (x.kind === 'level' ? [x, ladderItem(x.fam)] : [x]);
    b.onclick = () => celebrate(b.dataset.pgReplay === 'all' ? myBadges.map(pgReplayItem) : withLadder(pgReplayItem(myBadges[+b.dataset.pgReplay])));
  });
  $('detail-modal').classList.add('open');
  const stillOpen = () => detailId === myId && $('detail-modal').classList.contains('open');
  drawTrackMap(f, stillOpen);

  if (f.photo) {
    photoURL(f.photo).then(url => {
      if (!stillOpen() || !$('user-photo')) return;
      const img = new Image();
      img.className = 'user-photo'; img.alt = 'Flight photo'; img.src = url;
      $('user-photo').replaceChildren(img);
    }).catch(e => { if (stillOpen() && $('user-photo')) $('user-photo').textContent = `Photo unavailable. ${e.message || ''}`; });
  }

  if (f.registration) {
    const box = () => (stillOpen() ? $('detail-photo') : null);
    const none = msg => { const el = box(); if (el) el.innerHTML = `<div class="detail-photo-placeholder">✈️</div><div class="detail-photo-msg">${esc(msg)}</div>`; };
    // The person's own photos of this aircraft come first (stored in the data repository)
    const own = aircraftPhotos[f.registration];
    if (own) {
      try {
        const urls = await Promise.all(own.map(photoURL));
        const el = box();
        if (!el) return;
        el.innerHTML = `<div class="detail-photo-own">${urls.map(u => `<img alt="${esc(f.registration)}" src="${esc(u)}">`).join('')}</div>
          <div class="detail-photo-credit">📸 ${plural(urls.length, 'personal photo', 'personal photos')} of ${esc(f.registration)}</div>`;
        return;
      } catch (e) { /* no own photo reachable: try Planespotters */ }
    }
    try {
      const resp = await fetch(`https://api.planespotters.net/pub/photos/reg/${encodeURIComponent(f.registration)}`);
      const p = (await resp.json()).photos?.[0];
      const src = p?.thumbnail_large?.src || p?.thumbnail?.src;
      const el = box();
      if (!el) return;
      if (!src || !/^https:\/\//.test(src)) { none(`No photo found for ${f.registration}`); return; }
      const link = /^https:\/\//.test(p.link || '') ? p.link : 'https://www.planespotters.net';
      el.innerHTML = `<img alt="${esc(f.registration)}" src="${esc(src)}">
        <div class="detail-photo-credit">📸 ${esc(p.photographer || 'Unknown photographer')} · <a href="${esc(link)}" target="_blank" rel="noopener">Planespotters.net</a></div>`;
      el.querySelector('img').onerror = () => none('Photo unavailable');
    } catch (e) { none('Photo service unavailable'); }
  }
}

// ═══════════════════════════════════════
//  MAP
// ═══════════════════════════════════════
// Initial bearing from one [lat, lon] point to another, in degrees clockwise from north
function bearingDeg([la1, lo1], [la2, lo2]) {
  const p1 = la1 * D2R, p2 = la2 * D2R, dl = (lo2 - lo1) * D2R;
  return (Math.atan2(Math.sin(dl) * Math.cos(p2), Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl)) * R2D + 360) % 360;
}
function greatCirclePoints(lat1, lon1, lat2, lon2, n = 80) {
  const p1lat = lat1 * D2R, p1lon = lon1 * D2R, p2lat = lat2 * D2R, p2lon = lon2 * D2R;
  const d = 2 * Math.asin(Math.sqrt(Math.sin((p2lat - p1lat) / 2) ** 2 + Math.cos(p1lat) * Math.cos(p2lat) * Math.sin((p2lon - p1lon) / 2) ** 2));
  if (d < 0.001) return [[lat1, lon1], [lat2, lon2]];
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const f = i / n;
    const A = Math.sin((1 - f) * d) / Math.sin(d), B = Math.sin(f * d) / Math.sin(d);
    const x = A * Math.cos(p1lat) * Math.cos(p1lon) + B * Math.cos(p2lat) * Math.cos(p2lon);
    const y = A * Math.cos(p1lat) * Math.sin(p1lon) + B * Math.cos(p2lat) * Math.sin(p2lon);
    const z = A * Math.sin(p1lat) + B * Math.sin(p2lat);
    pts.push([Math.atan2(z, Math.sqrt(x * x + y * y)) * R2D, Math.atan2(y, x) * R2D]);
  }
  for (let i = 1; i < pts.length; i++) {   // keep the line continuous across the 180° meridian
    while (pts[i][1] - pts[i - 1][1] > 180) pts[i][1] -= 360;
    while (pts[i][1] - pts[i - 1][1] < -180) pts[i][1] += 360;
  }
  return pts;
}

// The map is drawn by MapLibre (WebGL) from the country outlines shipped with
// the site (world.js): no map provider, no key, smooth zoom, and a globe view.
let mapgl = null, mapReady = false, mapReadyQueue = [];
let routeKeys = new Set(), airportCodes = new Set(), arrowKeys = new Set();
let fittedFor = '';            // airports the map was last framed on
let mapSelection = null;       // { type: 'airport', code } or { type: 'route', key }
let hoverPopup = null;

const cssVar = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const routeKey = (a, b) => [a, b].sort().join('-');
const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;
const coarsePointer = () => window.matchMedia('(pointer: coarse)').matches;

function decodeRings(rings) {
  return rings.map(r => {
    const pts = [];
    let x = 0, y = 0;
    for (let i = 0; i < r.length; i += 2) { x += r[i]; y += r[i + 1]; pts.push([x / 100, y / 100]); }
    return pts;
  });
}
// Each ring becomes its own polygon: holes are rare and too small to matter here
let worldFeatures = null;
function worldGeoJSON(status) {
  if (!worldFeatures && typeof WORLD !== 'undefined') {
    worldFeatures = WORLD.countries.map(c => ({
      type: 'Feature', properties: { cc: c.c || '' },
      geometry: { type: 'MultiPolygon', coordinates: decodeRings(c.r).map(ring => [ring]) }
    }));
  }
  return {
    type: 'FeatureCollection',
    features: (worldFeatures || []).map(f => ({ ...f, properties: { cc: f.properties.cc, status: status[f.properties.cc] || 'other' } }))
  };
}

function mapPaint() {
  return {
    ocean: cssVar('--ocean'), land: cssVar('--land'), landLine: cssVar('--land-line'),
    visited: cssVar('--visited'), visitedLine: cssVar('--visited-line'),
    stopover: cssVar('--stopover'), stopoverLine: cssVar('--stopover-line'),
    route: cssVar('--route'), routeOn: cssVar('--route-on'),
    marker: cssVar('--marker'), markerLine: cssVar('--marker-line'), markerOn: cssVar('--marker-on')
  };
}

function initMap() {
  if (typeof maplibregl === 'undefined') return false;
  const p = mapPaint();
  try {
    mapgl = new maplibregl.Map({
      container: 'map',
      style: {
        version: 8,
        projection: { type: 'globe' },
        sources: {
          countries: { type: 'geojson', data: worldGeoJSON({}) },
          routes: { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, promoteId: 'key' },
          arrows: { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, promoteId: 'key' },
          airports: { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, promoteId: 'code' }
        },
        layers: [
          { id: 'ocean', type: 'background', paint: { 'background-color': p.ocean } },
          { id: 'countries-fill', type: 'fill', source: 'countries', paint: { 'fill-color': p.land } },
          { id: 'countries-line', type: 'line', source: 'countries', filter: ['!=', ['get', 'status'], 'stopover'], paint: { 'line-color': p.landLine, 'line-width': 0.6 } },
          { id: 'stopover-line', type: 'line', source: 'countries', filter: ['==', ['get', 'status'], 'stopover'], paint: { 'line-color': p.stopoverLine, 'line-width': 1, 'line-dasharray': [2, 2] } },
          { id: 'routes', type: 'line', source: 'routes', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': p.route, 'line-width': ['interpolate', ['linear'], ['zoom'], 0.5, ['*', 0.55, ['min', 6, ['+', 1.5, ['*', 0.5, ['get', 'n']]]]], 3.5, ['min', 6, ['+', 1.5, ['*', 0.5, ['get', 'n']]]]], 'line-opacity': 0.8 } },
          { id: 'routes-hit', type: 'line', source: 'routes', paint: { 'line-color': '#000', 'line-width': 14, 'line-opacity': 0 } },
          // An arrow in the middle of the routes flown in one direction only
          { id: 'route-arrows', type: 'symbol', source: 'arrows',
            layout: { 'icon-image': 'route-arrow', 'icon-rotate': ['get', 'bearing'], 'icon-rotation-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true,
              'icon-size': ['interpolate', ['linear'], ['zoom'], 0.5, 0.35, 3.5, 0.6, 7, 0.8] },
            paint: { 'icon-color': p.route } },
          { id: 'airports', type: 'circle', source: 'airports', paint: { 'circle-color': p.marker, 'circle-stroke-color': p.markerLine, 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 0.5, 1.5, 3.5, 2.5], 'circle-radius': ['interpolate', ['linear'], ['zoom'], 0.5, ['*', 0.5, ['min', 15, ['+', 5, ['*', 1.6, ['sqrt', ['get', 'n']]]]]], 3.5, ['min', 15, ['+', 5, ['*', 1.6, ['sqrt', ['get', 'n']]]]]] } }
        ]
      },
      center: [15, 45], zoom: 2.5, minZoom: 0.6, maxZoom: 9,
      dragRotate: false, pitchWithRotate: false, touchPitch: false, maxPitch: 0,
      renderWorldCopies: true,
      cooperativeGestures: false,   // one finger moves the map; on a phone the map is shorter so the page stays easy to scroll
      attributionControl: { compact: true, customAttribution: 'Base map: <a href="https://www.naturalearthdata.com" target="_blank" rel="noopener">Natural Earth</a>' },
      locale: {
        'NavigationControl.ZoomIn': 'Zoom in', 'NavigationControl.ZoomOut': 'Zoom out',
        'GlobeControl.Enable': 'Show the globe', 'GlobeControl.Disable': 'Show the flat map',
        'CooperativeGesturesHandler.MobileHelpText': 'Use two fingers to move the map',
        'CooperativeGesturesHandler.WindowsHelpText': 'Ctrl + scroll to zoom',
        'CooperativeGesturesHandler.MacHelpText': '⌘ + scroll to zoom',
        'AttributionControl.ToggleAttribution': 'Sources'
      }
    });
  } catch (e) {
    mapgl = null;
    return false;
  }
  mapgl.on('styleimagemissing', e => {
    if (e.id !== 'route-arrow' || mapgl.hasImage('route-arrow')) return;
    // A white arrowhead pointing north; the layer colors it (SDF image)
    const size = 32, c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.beginPath(); g.moveTo(16, 4); g.lineTo(28, 27); g.lineTo(16, 21); g.lineTo(4, 27); g.closePath(); g.fill();
    mapgl.addImage('route-arrow', { width: size, height: size, data: new Uint8Array(g.getImageData(0, 0, size, size).data.buffer) }, { sdf: true });
  });
  mapgl.touchZoomRotate.disableRotation();   // pinch zooms, without turning the map
  mapgl.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-left');
  mapgl.addControl(new maplibregl.GlobeControl(), 'top-left');
  mapgl.addControl({
    onAdd() {
      const box = document.createElement('div');
      box.className = 'maplibregl-ctrl maplibregl-ctrl-group';
      box.innerHTML = '<button type="button" class="map-fit" title="Show all flights" aria-label="Show all flights">⤢</button>';
      box.querySelector('button').onclick = () => fitMap(true);
      return box;
    },
    onRemove() {}
  }, 'top-left');


  hoverPopup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, className: 'map-tip', offset: 10 });
  const hover = (layer, html) => {
    mapgl.on('mousemove', layer, e => {
      mapgl.getCanvas().style.cursor = 'pointer';
      if (!coarsePointer()) hoverPopup.setLngLat(e.lngLat).setHTML(html(e.features[0].properties)).addTo(mapgl);
    });
    mapgl.on('mouseleave', layer, () => { mapgl.getCanvas().style.cursor = ''; hoverPopup.remove(); });
  };
  hover('airports', p => `<b>${esc(p.code)}</b> ${esc(city(p.code))}`);
  hover('routes-hit', p => `${p.dir === 'ba' ? `${esc(p.b)} → ${esc(p.a)}` : `${esc(p.a)} ${p.dir === 'ab' ? '→' : '↔'} ${esc(p.b)}`} · ${plural(p.n, 'flight', 'flights')}`);

  // One click handler: the airport wins over the route under it, empty sea or land closes the panel
  mapgl.on('click', e => {
    const hit = mapgl.queryRenderedFeatures(e.point, { layers: ['airports', 'routes-hit'] });
    const ap = hit.find(f => f.layer.id === 'airports'), rt = hit.find(f => f.layer.id === 'routes-hit');
    hoverPopup.remove();
    if (ap) showAirportPanel(ap.properties.code);
    else if (rt) showRoutePanel(rt.properties.key);
    else closeMapPanel();
  });

  // The style is inline, so "load" can come very early: also accept "styledata" and "idle"
  const ready = () => {
    if (mapReady || !mapgl.isStyleLoaded()) return;
    mapReady = true;
    const q = mapReadyQueue; mapReadyQueue = [];
    q.forEach(fn => fn());
  };
  ['load', 'styledata', 'idle'].forEach(ev => mapgl.on(ev, ready));
  // Events can be missed when the page is in the background: check a few times as well
  let tries = 0;
  const poll = setInterval(() => { ready(); if (mapReady || ++tries > 100) clearInterval(poll); }, 100);
  return true;
}
function whenMapReady(fn) {
  if (mapReady || (mapgl && mapgl.isStyleLoaded())) { mapReady = true; fn(); }
  else mapReadyQueue.push(fn);
}

let mapYear = '';   // '' = every year
function mapFlights() { return mapYear ? flights.filter(f => f.date.startsWith(mapYear)) : flights; }
// Pairs of airports on the map; the history (no dates) shows only when every year is on the map
function mapLegsAll() { return Object.values(legMap(mapFlights(), !mapYear)).filter(l => AIRPORTS[l.a] && AIRPORTS[l.b]); }
function usedAirports() {
  return [...new Set(mapLegsAll().flatMap(l => [l.a, l.b]))];
}

function fitMap(force) {
  if (!mapgl) return;
  const codes = usedAirports();
  const key = [...codes].sort().join(',');
  if (!force && key === fittedFor) return;
  fittedFor = key;
  if (!codes.length) { mapgl.jumpTo({ center: [15, 45], zoom: 2.5 }); return; }
  if (codes.length === 1) { const a = AIRPORTS[codes[0]]; mapgl.easeTo({ center: [a.lon, a.lat], zoom: 5 }); return; }
  const lons = codes.map(c => AIRPORTS[c].lon), lats = codes.map(c => AIRPORTS[c].lat);
  const wide = window.innerWidth > 768 && !$('map-panel').hidden;
  mapgl.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], {
    padding: window.innerWidth <= 560 ? 24 : { top: 50, left: 50, bottom: 50, right: wide ? 380 : 50 }, maxZoom: 5, duration: force ? 800 : 0
  });
}

function renderMap() {
  renderMapHeader();
  if (!mapgl && !initMap()) {
    $('map').innerHTML = '<div class="empty-state"><p>The map cannot be shown on this device (WebGL unavailable or no internet connection).</p></div>';
    return;
  }
  mapgl.resize();
  whenMapReady(() => {
    const p = mapPaint();
    // Colors follow the theme
    mapgl.setPaintProperty('ocean', 'background-color', p.ocean);
    mapgl.setPaintProperty('countries-fill', 'fill-color', ['match', ['get', 'status'], 'visited', p.visited, 'stopover', p.stopover, p.land]);
    mapgl.setPaintProperty('countries-line', 'line-color', ['match', ['get', 'status'], 'visited', p.visitedLine, p.landLine]);
    mapgl.setPaintProperty('stopover-line', 'line-color', p.stopoverLine);
    mapgl.setPaintProperty('airports', 'circle-color', ['case', ['boolean', ['feature-state', 'main'], false], p.markerOn, p.marker]);
    mapgl.setPaintProperty('airports', 'circle-stroke-color', p.markerLine);
    mapgl.setPaintProperty('airports', 'circle-opacity', ['case', ['boolean', ['feature-state', 'dim'], false], 0.3, 1]);
    mapgl.setPaintProperty('airports', 'circle-stroke-opacity', ['case', ['boolean', ['feature-state', 'dim'], false], 0.3, 1]);
    mapgl.setPaintProperty('routes', 'line-color', ['case', ['boolean', ['feature-state', 'on'], false], p.routeOn, p.route]);
    mapgl.setPaintProperty('routes', 'line-opacity', ['case', ['boolean', ['feature-state', 'dim'], false], 0.12, ['boolean', ['feature-state', 'on'], false], 1, 0.8]);
    mapgl.setPaintProperty('route-arrows', 'icon-color', ['case', ['boolean', ['feature-state', 'on'], false], p.routeOn, p.route]);
    mapgl.setPaintProperty('route-arrows', 'icon-opacity', ['case', ['boolean', ['feature-state', 'dim'], false], 0.15, 1]);

    // Countries with the passport rules
    const info = countryInfo(), status = {};
    info.visited.forEach(r => { status[r.cc] = 'visited'; });
    info.stopover.forEach(r => { status[r.cc] = 'stopover'; });
    mapgl.getSource('countries').setData(worldGeoJSON(status));

    // One line per pair of airports, both directions together. A loop (local flights) has no line.
    const legs = mapLegsAll();
    const lines = legs.filter(l => l.a !== l.b);
    routeKeys = new Set(lines.map(l => l.key));
    mapgl.getSource('routes').setData({
      type: 'FeatureCollection',
      features: lines.map(r => {
        const A = AIRPORTS[r.a], B = AIRPORTS[r.b];
        return { type: 'Feature', properties: { key: r.key, a: r.a, b: r.b, n: r.n, dir: legDir(r) },
          geometry: { type: 'LineString', coordinates: greatCirclePoints(A.lat, A.lon, B.lat, B.lon, 64).map(([la, lo]) => [lo, la]) } };
      })
    });
    const oneWay = lines.filter(l => legDir(l));
    arrowKeys = new Set(oneWay.map(l => l.key));
    mapgl.getSource('arrows').setData({
      type: 'FeatureCollection',
      features: oneWay.map(l => {
        const [A, B] = legDir(l) === 'ab' ? [AIRPORTS[l.a], AIRPORTS[l.b]] : [AIRPORTS[l.b], AIRPORTS[l.a]];
        const pts = greatCirclePoints(A.lat, A.lon, B.lat, B.lon, 64);
        return { type: 'Feature', properties: { key: l.key, bearing: bearingDeg(pts[31], pts[33]) },
          geometry: { type: 'Point', coordinates: [pts[32][1], pts[32][0]] } };
      })
    });

    const counts = {};
    legs.forEach(l => { counts[l.a] = (counts[l.a] || 0) + l.n; if (l.b !== l.a) counts[l.b] = (counts[l.b] || 0) + l.n; });
    airportCodes = new Set(usedAirports());
    mapgl.getSource('airports').setData({
      type: 'FeatureCollection',
      features: [...airportCodes].sort((a, b) => counts[a] - counts[b]).map(code => ({
        type: 'Feature', properties: { code, n: counts[code] },
        geometry: { type: 'Point', coordinates: [AIRPORTS[code].lon, AIRPORTS[code].lat] }
      }))
    });

    fitMap(false);
    if (mapSelection) reopenMapPanel(); else applyHighlight();
  });
}

// ─── Map tab: header, year filter and the four extreme airports ───
const EXT_LABEL = { n: 'Farthest north', s: 'Farthest south', e: 'Farthest east', w: 'Farthest west' };
// The farthest airports in each direction that have an IATA code and scheduled flights (OurAirports, November 2026)
const EXT_MAX = {
  n: { code: 'LYR', city: 'Longyearbyen', lat: 78.2461, lon: 15.4656 },
  s: { code: 'USH', city: 'Ushuaia', lat: -54.8433, lon: -68.2958 },
  e: { code: 'MFJ', city: 'Moala, Fiji', lat: -18.5667, lon: 179.951 },
  w: { code: 'TVU', city: 'Taveuni, Fiji', lat: -16.6906, lon: -179.877 }
};
// How far the record of one direction is from the farthest possible airport
function extRecordNote(k, a) {
  const m = EXT_MAX[k];
  const gap = { n: m.lat - a.lat, s: a.lat - m.lat, e: m.lon - a.lon, w: a.lon - m.lon }[k];
  const deg = v => { const t = Math.abs(v).toFixed(1); return t === '180.0' ? '179.9' : t; };   // 179.95 shows as 179.9, not 180.0
  const where = k === 'n' || k === 's' ? `${deg(m.lat)}°&nbsp;${m.lat >= 0 ? 'N' : 'S'}` : `${deg(m.lon)}°&nbsp;${m.lon >= 0 ? 'E' : 'W'}`;
  const left = gap <= 0.05 ? 'record reached!'
    : k === 'n' || k === 's' ? `${gap.toFixed(1)}° to go, about ${fmtInt(Math.round(gap * 111.2 / 10) * 10)}&nbsp;km`
    : `${gap.toFixed(1)}° of longitude to go`;
  // Share of the way from the equator (north, south) or the Greenwich meridian (east, west) to the possible record
  const done = { n: a.lat / m.lat, s: a.lat / m.lat, e: a.lon / m.lon, w: a.lon / m.lon }[k];
  const pct = Math.max(0, Math.min(100, Math.round(done * 100)));
  const from = k === 'n' || k === 's' ? 'the equator' : 'Greenwich';
  return `<span class="ext-max">
      <span class="ext-pct"><b>${pct}%</b> of the way from ${from}</span>
      <span class="ext-bar" aria-hidden="true"><i style="width:${pct}%"></i></span>
      Possible record: ${esc(m.code)}, ${esc(m.city)}<span class="ext-left">${where} · ${left}</span></span>`;
}
function renderMapHeader() {
  const aps = usedAirports();
  const nRoutes = mapLegsAll().length;
  const info = countryInfo();
  // The country count is for the whole logbook, so it is shown only when every year is on the map
  $('map-summary').textContent = `${plural(aps.length, 'airport', 'airports')} · ${plural(nRoutes, 'route', 'routes')}${mapYear ? ' in ' + mapYear : ' · ' + plural(info.visited.length, 'country visited', 'countries visited')}`;
  const years = [...new Set(flights.map(f => f.date.slice(0, 4)))].sort().reverse();
  if (mapYear && !years.includes(mapYear)) mapYear = '';
  $('map-years').hidden = !years.length;
  $('map-years').innerHTML = ['', ...years].map(y => `<button type="button" class="pill${y === mapYear ? ' on' : ''}" data-map-year="${esc(y)}" aria-pressed="${y === mapYear}">${y ? esc(y) : hasHistory() ? 'All, history included' : 'All years'}</button>`).join('');
  pillsInView($('map-years'));

}

function focusAirport(code) {
  const ap = AIRPORTS[code];
  if (!ap || !mapgl) return;
  showAirportPanel(code);
  const wide = window.innerWidth > 768;
  whenMapReady(() => mapgl.easeTo({ center: [ap.lon, ap.lat], zoom: Math.max(mapgl.getZoom(), 4), offset: wide ? [-180, 0] : [0, -Math.round(window.innerHeight * 0.2)], duration: 900 }));   // offset: keep the airport visible beside the panel
  if (!wide) $('map-container').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// Frames one route, with room for the side panel (or the bottom sheet on a phone)
function focusRoute(key) {
  const [a, b] = key.split('-').map(c => AIRPORTS[c]);
  if (!a || !b || !mapgl) return;
  whenMapReady(() => {
    const wide = window.innerWidth > 768;
    let pad;
    if (wide) pad = { top: 60, left: 60, bottom: 60, right: $('map-panel').offsetWidth + 60 };
    else {
      // The map is brought under the header; the bottom sheet covers its lower part
      const mapTop = document.querySelector('header').offsetHeight + 8;
      const covered = mapTop + $('map').offsetHeight - (window.innerHeight - $('map-panel').offsetHeight);
      pad = { top: 40, left: 30, right: 30, bottom: Math.max(30, covered + 30) };
    }
    if (a === b) { mapgl.easeTo({ center: [a.lon, a.lat], zoom: 7, offset: [(pad.left - pad.right) / 2, (pad.top - pad.bottom) / 2], duration: 900 }); return; }
    // A route across the 180° meridian is framed the short way round
    let lonB = b.lon;
    if (lonB - a.lon > 180) lonB -= 360; else if (a.lon - lonB > 180) lonB += 360;
    mapgl.fitBounds([[Math.min(a.lon, lonB), Math.min(a.lat, b.lat)], [Math.max(a.lon, lonB), Math.max(a.lat, b.lat)]],
      { padding: pad, maxZoom: 7, duration: 900 });
  });
}

// Dims everything not linked to the selected airport or route
function applyHighlight() {
  if (!mapgl || !mapReady) return;
  const sel = mapSelection;
  const linked = new Set();
  if (sel?.type === 'airport') {
    linked.add(sel.code);
    routeKeys.forEach(k => { const [a, b] = k.split('-'); if (a === sel.code) linked.add(b); if (b === sel.code) linked.add(a); });
  } else if (sel?.type === 'route') sel.key.split('-').forEach(c => linked.add(c));
  routeKeys.forEach(k => {
    const on = !!sel && (sel.type === 'airport' ? k.split('-').includes(sel.code) : k === sel.key);
    mapgl.setFeatureState({ source: 'routes', id: k }, { on, dim: !!sel && !on });
    if (arrowKeys.has(k)) mapgl.setFeatureState({ source: 'arrows', id: k }, { on, dim: !!sel && !on });
  });
  airportCodes.forEach(code => {
    const on = !sel || linked.has(code);
    const main = !!sel && (sel.type === 'airport' ? code === sel.code : linked.has(code));
    mapgl.setFeatureState({ source: 'airports', id: code }, { dim: !on, main });
  });
}

// ─── Side panel (bottom sheet on a phone) ───
function flightRows(list, here) {
  return `<ul class="mp-flights">${list.map(f => {
    const code = c => `<span class="${c === here ? 'mp-here' : ''}">${esc(c)}</span>`;
    return `<li><button type="button" data-flight="${esc(f.id)}">
      <span class="mp-date">${formatDate(f.date)}</span>
      <span class="mp-route">${code(f.from)} → ${code(f.to)}</span>
      <span class="mp-meta">${esc([f.airline, f.flightNumber].filter(Boolean).join(' · '))}</span>
    </button></li>`;
  }).join('')}</ul>`;
}
const byDateDesc = (a, b) => (b.date + b.departureTime).localeCompare(a.date + a.departureTime);

// ─── Remembered flights shaped like dated ones ───
// Dated and remembered flights share the same displays (Journal, My flights, flight sheet): what is not known stays empty.
// A remembered flight can carry its aircraft (type and registration) when the traveler remembers it.
// A remembered trip whose year is a range ("between 1995 and 2000") and whose flights have no year of their own:
// those flights get their own section, "1995-2000", placed right after its first year (between 1995 and 1996).
// The Journal does the same for the trip, unless some of its flights are dated: it then stays in its year.
function tripPeriod(t) {
  if (!t || t.legs.some(l => l.year || l.date)) return null;
  const r = /(\d{4})\D+(\d{4})/.exec(t.when || '');
  return r && r[1] < r[2] ? { label: `${r[1]}-${r[2]}`, start: r[1], end: r[2] } : null;
}
const routeKm = (a, b) => routes.find(r => routeKey(r.from, r.to) === routeKey(a, b))?.distKm || getDistance(a, b) || 0;
function memFlight(ti, li) {
  const t = memoryTrips[ti], l = t?.legs[li];
  if (!l) return null;
  const P = !l.date && !l.year ? tripPeriod(t) : null;
  const year = P ? P.label : String(l.date ? l.date.slice(0, 4) : l.year || t.year);
  return {
    memory: true, ti, li, id: '', from: l.from, to: l.to, airline: l.airline || '', flightNumber: '',
    date: l.date || '', year, month: l.date ? +l.date.slice(5, 7) : l.month || null,
    // A leg without its own year shows the trip's words ("between 1995 and 2000")
    when: l.date ? formatDate(l.date) : !l.year && t.when ? t.when : `${l.month ? MONTHS[l.month - 1] + ' ' : ''}${year}`,
    yearShort: (r => r ? `${r[1]}-${r[2]}` : year)(!l.date && !l.year && /(\d{4})\D+(\d{4})/.exec(t.when || '')),
    // Sort key only (never shown): a period (2014-2019) sorts after every flight of its first year (2014), before the next year
    sortDate: l.date || (P ? `${P.start}-12-99` : `${year}-${String(l.month || 6).padStart(2, '0')}-15`),
    connection: !!l.connection, departureTime: '', arrivalTime: '', schedDep: '', schedArr: '', arrivalDate: null, durationMin: null,
    seat: '', aircraftType: l.aircraftType || '', registration: l.registration || '', cabinClass: '', historic: l.historic || '', coTravelers: '', notes: '', photo: null, real: null,
    distKm: routeKm(l.from, l.to)
  };
}
const allMemFlights = () => memoryTrips.flatMap((t, ti) => t.legs.map((_, li) => memFlight(ti, li)));
const flightYear = f => f.year || f.date.slice(0, 4);
const flightWhen = f => f.memory ? f.when : formatDate(f.date);
// The trip a flight belongs to, as the Journal shows it (dated trips, remembered trips, mixed trips)
function journalTripOf(f) {
  const all = [...buildTrips(), ...memoryJournalTrips()];
  return all.find(t => t.flights.some(x => f.memory ? x.memory && x.ti === f.ti && x.li === f.li : !x.memory && x.id === f.id)) || null;
}
function openJournalTripOf(f) {
  const t = journalTripOf(f);
  if (!t) return;
  const key = tripKey(t);
  openTrips.add(key);
  journalYear = t.year || t.start.slice(0, 4);
  showView('journal');
  requestAnimationFrame(() => document.querySelector(`#journal .j-trip[data-trip="${CSS.escape(key)}"]`)?.scrollIntoView({ block: 'start' }));
}
// A dated flight followed by a connection (the next dated flight, as in the Journal)
function datedConnection(f) {
  const sorted = [...flights].sort((a, b) => (a.date + a.departureTime).localeCompare(b.date + b.departureTime));
  return isConnection(f, sorted[sorted.indexOf(f) + 1]);
}
// Remembered flights (history) on a route or at an airport, most recent first; a click opens the trip in the Journal
function memoryLegs(test, year = mapYear) {
  const out = [];
  memoryTrips.forEach((t, ti) => t.legs.forEach((l, li) => {
    const y = !l.date && !l.year && tripPeriod(t) ? tripPeriod(t).label : String(l.date ? l.date.slice(0, 4) : l.year || t.year);
    if (test(l) && (!year || year === y)) out.push({ t, l, ti, li, sort: l.date || `${y}-${String(l.month || 0).padStart(2, '0')}` });
  }));
  return out.sort((a, b) => b.sort.localeCompare(a.sort));
}
function memoryRows(items, here) {
  return `<ul class="mp-flights">${items.map(({ t, l, ti, li }) => {
    const code = c => `<span class="${c === here ? 'mp-here' : ''}">${esc(c)}</span>`;
    const when = l.date ? formatDate(l.date) : !l.year && t.when ? t.when : `${l.month ? MONTHS[l.month - 1] + ' ' : ''}${l.year || t.year}`;
    return `<li><button type="button" data-mem="${ti}:${li}">
      <span class="mp-date">${esc(when)}</span>
      <span class="mp-route">${code(l.from)} → ${code(l.to)}</span>
      <span class="mp-meta">${esc(l.airline || '')}${l.airline ? ' · ' : ''}<span class="memo-tag">from memory</span></span>
    </button></li>`;
  }).join('')}</ul>`;
}
// Opens a remembered trip in the Journal, unfolded
function openMemoryTrip(key, year) {
  openTrips.add(key);
  journalYear = year || '';
  showView('journal');
  requestAnimationFrame(() => document.querySelector(`#journal .j-trip[data-trip="${CSS.escape(key)}"]`)?.scrollIntoView({ block: 'start' }));
}

function openMapPanel(html, sel) {
  mapSelection = sel;
  const p = $('map-panel');
  $('map-panel-body').innerHTML = html;
  const wasHidden = p.hidden;
  p.hidden = false;
  document.body.classList.add('sheet-open');
  $('map-panel-body').scrollTop = 0;
  applyHighlight();
  // On a phone the panel covers the bottom of the screen: bring the map to the top so the highlight stays visible
  if (wasHidden && window.innerWidth <= 768) {
    const top = $('map-container').getBoundingClientRect().top - document.querySelector('header').offsetHeight - 8;
    if (Math.abs(top) > 40) window.scrollBy({ top, behavior: 'smooth' });
  }
}
function closeMapPanel() {
  if ($('map-panel').hidden && !mapSelection) return;
  $('map-panel').hidden = true;
  document.body.classList.remove('sheet-open');
  mapSelection = null;
  applyHighlight();
}
function reopenMapPanel() {
  const s = mapSelection;
  if (s.type === 'airport' && airportCodes.has(s.code)) showAirportPanel(s.code);
  else if (s.type === 'route' && routeKeys.has(s.key)) showRoutePanel(s.key);
  else closeMapPanel();
}

function showAirportPanel(code) {
  const ap = AIRPORTS[code];
  if (!ap) return;
  const list = flights.filter(f => f.from === code || f.to === code).sort(byDateDesc);
  showAirportPanelHistory(code, ap, list);
}

// Airport panel (both logbooks): passages and links, history included; dated and remembered flights below
function showAirportPanelHistory(code, ap, list) {
  const legs = Object.values(legMap(mapYear ? mapFlights() : flights, !mapYear)).filter(l => l.a === code || l.b === code);
  const passages = legs.reduce((s, l) => s + l.n, 0);
  const hist = legs.reduce((s, l) => s + (l.n - l.flights), 0);
  const links = legs.map(l => {
    const here = l.a === code, loop = l.a === l.b;
    return { o: here ? l.b : l.a, n: l.n, key: l.key, loop, unk: l.unk,
      out: loop ? l.n : here ? l.ab : l.ba, inn: loop ? l.n : here ? l.ba : l.ab };
  }).sort((a, b) => b.n - a.n);
  const known = links.every(x => !x.unk);
  const deps = links.reduce((s, x) => s + x.out, 0), arrs = links.reduce((s, x) => s + x.inn, 0);
  // Airlines: the Excel list for this airport, plus the detailed flights (with their count)
  const alCount = {};
  list.forEach(f => { if (f.airline) alCount[f.airline] = (alCount[f.airline] || 0) + 1; });
  const als = [...new Set([...(airportAirlines[code] || []), ...Object.keys(alCount)])];
  const arrow = x => x.loop || !x.out === !x.inn ? '' : x.out ? '→ ' : '← ';
  openMapPanel(`
    <div class="mp-photo" data-airport-photo="${esc(code)}"></div>
    <div class="mp-head">
      <div class="mp-code">${esc(code)}</div>
      <div>
        <div class="mp-title">${esc(ap.name)}</div>
        <div class="mp-sub">${countryFlag(ap.country)} ${esc(ap.city)}, ${esc(countryName(ap.country))}</div>
      </div>
    </div>
    <div class="mp-stats">
      <div><b>${fmtInt(passages)}</b><span>${passages > 1 ? 'visits' : 'visit'}</span></div>
      ${known ? `<div><b>${fmtInt(deps)}</b><span>${deps > 1 ? 'departures' : 'departure'}</span></div>
      <div><b>${fmtInt(arrs)}</b><span>${arrs > 1 ? 'arrivals' : 'arrival'}</span></div>`
      : `<div><b>${links.length}</b><span>${links.length > 1 ? 'routes' : 'route'}</span></div>
      <div><b>${list.length}</b><span>${list.length > 1 ? 'flights entered' : 'flight entered'}</span></div>`}
    </div>
    ${hist ? `<div class="mp-note">Including ${plural(hist, 'flight', 'flights')} from the history, with no date${historyUntil ? ` (until ${formatDate(historyUntil)})` : ''}.</div>`
      : list.length ? `<div class="mp-note">${list.length > 1 ? `First visit on ${formatDate(list[list.length - 1].date)}, last on ${formatDate(list[0].date)}.` : `Visit on ${formatDate(list[0].date)}.`}</div>` : ''}
    <div class="mp-label">${plural(links.length, 'route', 'routes')}${links.some(x => arrow(x)) ? ' · → departures only, ← arrivals only' : ''}</div>
    <div class="mp-chips">${links.map(x => x.loop
      ? `<span class="mp-chip"><b>${esc(code)}</b> local flights <span>×${x.n}</span></span>`
      : `<button type="button" class="mp-chip" data-route="${esc(x.key)}"><b>${arrow(x)}${esc(x.o)}</b> ${esc(city(x.o))} <span>×${x.n}</span></button>`).join('')}</div>
    ${als.length ? `<div class="mp-label">${plural(als.length, 'airline', 'airlines')}</div>
    <div class="mp-chips">${als.map(a => `<span class="mp-chip mp-chip-static">${esc(a)}${alCount[a] ? ` <span>×${alCount[a]}</span>` : ''}</span>`).join('')}</div>` : ''}
    ${list.length ? `<div class="mp-label">${hasHistory() ? 'Dated flights' : 'Flights'}</div>${flightRows(list, code)}` : ''}
    ${(m => m.length ? `<div class="mp-label">Remembered flights</div>${memoryRows(m, code)}` : '')(memoryLegs(l => l.from === code || l.to === code))}`, { type: 'airport', code });
  loadAirportPhoto(code);
}

// Airlines of a pair of airports, history included: known, deduced, or unknown
function routeAirlinesNote(leg) {
  if (!leg) return '';
  const list = Object.entries(leg.al).sort((p, q) => q[1].n - p[1].n);
  if (!list.length) return '';
  const known = list.reduce((s, [, v]) => s + v.n, 0);
  const est = list.some(([, v]) => v.est);
  const names = list.map(([name, v]) => list.length > 1 || known < leg.n ? `${esc(name)} ×${v.n}` : esc(name)).join(', ');
  const hr = routes.find(r => routeKey(r.from, r.to) === leg.key && (r.airline || r.airlineMix));
  const common = hr && (AA => { const a = AA[hr.from] || [], b = AA[hr.to] || []; return a.filter(x => b.includes(x)).length === 1; })(airportAirlines);
  const deduced = list.some(([, v]) => v.ded);
  const remembered = routes.some(r => routeKey(r.from, r.to) === leg.key && (r.known || []).some(k => k.airline));
  const why = !deduced ? (remembered ? ' (from memory)' : '') : !hr ? '' : !est ? ' (deduced from the Excel file: the only one possible)'
    : common ? ' (likely: the only airline shared by both airports in the Excel file)'
    : ' (likely, by elimination: in the Excel file, no other route from these airports can explain it)';
  return `<div class="mp-note">${list.length > 1 ? 'Airlines' : 'Airline'}: ${names}${why}.${known < leg.n ? ` Unknown for ${plural(leg.n - known, 'flight', 'flights')}.` : ''}</div>`;
}
// Years of a pair of airports, when known (remembered or detailed flights)
function routeYearsNote(leg) {
  const ys = Object.entries(leg?.years || {}).sort();
  if (!ys.length) return '';
  const n = ys.reduce((s, [, v]) => s + v, 0);
  return `<div class="mp-note">${ys.length > 1 ? 'Years' : 'Year'}: ${ys.map(([y, v]) => v > 1 ? `${y} ×${v}` : y).join(', ')}${n < leg.n ? ` (known for ${n} of ${plural(leg.n, 'flight', 'flights')})` : ''}.</div>`;
}

// ─── Airport photo: the main image of the airport on Wikidata, served by Wikimedia Commons ───
const airportPhotoCache = new Map();   // IATA code -> Promise of { src, page, credit } or null

function plainText(html) {
  return (new DOMParser().parseFromString(String(html || ''), 'text/html').body.textContent || '').replace(/\s+/g, ' ').trim();
}

function fetchAirportPhoto(code) {
  if (airportPhotoCache.has(code)) return airportPhotoCache.get(code);
  const job = (async () => {
    if (!/^[A-Z0-9]{3}$/.test(code)) return null;
    const query = `SELECT ?img WHERE { ?a wdt:P238 "${code}" ; wdt:P18 ?img . } LIMIT 1`;
    const r = await fetch(`https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(query)}`, { headers: { Accept: 'application/sparql-results+json' } });
    if (!r.ok) return null;
    const url = (await r.json())?.results?.bindings?.[0]?.img?.value;
    if (!url) return null;
    const file = decodeURIComponent(url.split('/').pop());
    const api = 'https://commons.wikimedia.org/w/api.php?action=query&format=json&origin=*&prop=imageinfo&iiprop=url%7Cextmetadata'
      + '&iiurlwidth=800&iiextmetadatafilter=Artist%7CLicenseShortName&titles=' + encodeURIComponent('File:' + file);
    const m = await fetch(api);
    if (!m.ok) return null;
    const info = Object.values((await m.json())?.query?.pages || {})[0]?.imageinfo?.[0];
    const src = info?.thumburl || info?.url;
    if (!src || !/^https:\/\/[a-z.]*wikimedia\.org\//.test(src)) return null;
    const page = /^https:\/\/commons\.wikimedia\.org\//.test(info.descriptionurl || '') ? info.descriptionurl : 'https://commons.wikimedia.org';
    const artist = plainText(info.extmetadata?.Artist?.value), license = plainText(info.extmetadata?.LicenseShortName?.value);
    return { src, page, credit: [artist, license].filter(Boolean).join(' · ') };
  })().catch(() => null);
  airportPhotoCache.set(code, job);
  // A failed lookup may be retried later (for example after a network error)
  job.then(res => { if (!res) setTimeout(() => airportPhotoCache.delete(code), 60000); });
  return job;
}

async function loadAirportPhoto(code) {
  const box = () => document.querySelector(`#map-panel-body [data-airport-photo="${code}"]`);
  if (!box()) return;
  const res = await fetchAirportPhoto(code);
  const el = box();
  if (!el) return;
  if (!res) { el.remove(); return; }
  const img = new Image();
  img.alt = `Photo of ${code} airport`;
  img.onload = () => el.classList.add('loaded');
  img.onerror = () => el.remove();
  img.src = res.src;
  const credit = document.createElement('a');
  credit.className = 'credit';
  credit.href = res.page; credit.target = '_blank'; credit.rel = 'noopener';
  credit.textContent = `Photo: ${res.credit || 'unknown author'} · Wikimedia Commons`;
  el.replaceChildren(img, credit);
}

// Route panel: aircraft seen and punctuality, both directions together
function routePunctNote(list) {
  const types = [...new Set(list.map(f => f.aircraftType).filter(Boolean))];
  const S = punctStats(list);
  return (types.length ? `<div class="mp-note">${types.length > 1 ? 'Aircraft' : 'Aircraft'}: ${esc(types.join(', '))}.</div>` : '')
    + (S.nArr ? `<div class="mp-note">Punctuality (${plural(S.nArr, 'flight', 'flights')} with real path): arrival ${signMin(S.arr)} on average, ${S.onTime} of ${S.nArr} on time.</div>` : '');
}
function showRoutePanel(key) {
  const [a, b] = key.split('-');
  const list = flights.filter(f => routeKey(f.from, f.to) === key).sort(byDateDesc);
  const hist = mapYear ? 0 : routes.filter(r => routeKey(r.from, r.to) === key).reduce((s, r) => s + r.count, 0);
  if (!list.length && !hist) return closeMapPanel();
  const total = list.length + hist;
  const km = routes.find(r => routeKey(r.from, r.to) === key)?.distKm || getDistance(a, b) || 0;
  const leg = legMap(mapYear ? mapFlights() : flights, !mapYear)[key];
  const dir = leg ? legDir(leg) : '';
  const [x, y] = dir === 'ba' ? [b, a] : [a, b], sign = dir ? '→' : '↔';
  const split = !leg || dir || leg.unk || a === b ? ''
    : `<div class="mp-note">By direction: ${esc(a)} → ${esc(b)} ${leg.ab} · ${esc(b)} → ${esc(a)} ${leg.ba}${leg.est ? ' (estimated split)' : ''}.</div>`;
  // Duration: the mean of the dated flights (real, else planned); without them, estimated from the distance
  const exact = list.map(f => f.durationMin || plannedMin(f)).filter(m => m > 0);
  const dur = exact.length ? fmtDur(Math.round(exact.reduce((s2, m) => s2 + m, 0) / exact.length)) : km ? '≈ ' + fmtDur(Math.round(estFlightMin(km))) : '–';
  openMapPanel(`
    <div class="mp-head"><div class="mp-code mp-code-route">${esc(x)}<span>${sign}</span>${esc(y)}</div></div>
    <div class="mp-sub" style="margin:-4px 0 12px">
      <button type="button" class="mp-link" data-airport="${esc(x)}">${esc(city(x))}</button> ${sign}
      <button type="button" class="mp-link" data-airport="${esc(y)}">${esc(city(y))}</button>
    </div>
    <div class="mp-stats">
      <div><b>${total}</b><span>${total > 1 ? 'flights' : 'flight'}</span></div>
      <div><b>${fmtInt(km)}</b><span>km per flight</span></div>
      <div><b>${dur}</b><span>${exact.length ? (exact.length > 1 ? 'average duration' : 'duration') : 'estimated duration'}</span></div>
    </div>
    ${hist || total > 1 ? `<div class="mp-note">${hist ? `${plural(hist, 'flight', 'flights')} in the history. ` : ''}${total > 1 ? `${fmtInt(km * total)} km in total.` : ''}</div>` : ''}
    ${dir && a !== b ? `<div class="mp-note">${leg.n > 1 ? 'Always flown' : 'Flown'} ${esc(x)} → ${esc(y)}.</div>` : split}
    ${routeAirlinesNote(leg)}
    ${routeYearsNote(leg)}
    ${routePunctNote(list)}
    ${list.length ? `<div class="mp-label">${hasHistory() ? 'Dated flights' : 'Flights'}</div>${flightRows(list)}` : ''}
    ${(m => m.length ? `<div class="mp-label">Remembered flights</div>${memoryRows(m)}` : '')(memoryLegs(l => routeKey(l.from, l.to) === key))}`, { type: 'route', key });
}

// ═══════════════════════════════════════
//  JOURNAL
// ═══════════════════════════════════════
// Flights are grouped into trips: a trip starts when leaving home (the most
// used airport) and ends when coming back. A stop left the same day it was
// reached is a connection ("via"), not a destination.
function daysBetween(a, b) { return Math.round((new Date(b + 'T12:00:00Z') - new Date(a + 'T12:00:00Z')) / 86400000); }
function arrivalDay(f) { return f.arrivalDate || f.date; }
// A connection: the next flight leaves the same airport the same day, or less than 12 hours after landing
// (a connection over midnight, as in Doha from 23:30 to 02:20). Times are local; without them, the same day only.
function isConnection(f, next) {
  if (!next || next.from !== f.to) return false;
  if (next.date === arrivalDay(f)) return true;
  const arr = f.arrivalTime || f.schedArr, dep = next.departureTime || next.schedDep;
  if (!arr || !dep) return false;
  const h = (Date.parse(`${next.date}T${dep}:00Z`) - Date.parse(`${arrivalDay(f)}T${arr}:00Z`)) / 3600000;
  return h >= 0 && h < 12;
}

// Home is a city, and it can change over the years (for example one city, then another): the city most used by the dated
// flights within a year around a given day. Its airports (CDG and ORY for Paris) all count as home.
function homeCityAt(date, sorted) {
  // The homes written in the logbook come first: the last one that started before this day
  if (homes.length) {
    const h = [...homes].reverse().find(x => x.from <= date) || homes[0];
    return city(h.airport);
  }
  const t = Date.parse(date + 'T12:00:00Z'), counts = {};
  sorted.forEach(f => {
    if (Math.abs(Date.parse(f.date + 'T12:00:00Z') - t) > 365 * 864e5) return;
    [f.from, f.to].forEach(c => { const k = city(c); counts[k] = (counts[k] || 0) + 1; });
  });
  return Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0] || '';
}
function buildTrips() {
  const inMemory = flightsInMemoryTrips();
  const sorted = flights.filter(f => !inMemory.has(f.id)).sort((a, b) => (a.date + a.departureTime).localeCompare(b.date + b.departureTime));
  const homeOf = new Map(sorted.map(f => [f, homeCityAt(f.date, sorted)]));
  const isHome = (code, f) => city(code) === homeOf.get(f);
  const trips = [];
  let cur = null;
  sorted.forEach(f => {
    const last = cur && cur[cur.length - 1];
    if (!last || isHome(last.to, last) || isHome(f.from, f) || daysBetween(arrivalDay(last), f.date) > 45) { cur = []; trips.push(cur); }
    cur.push(f);
  });
  return trips.map(list => {
    const homeCity = homeOf.get(list[0]);
    const places = [], via = [], stops = [];
    list.forEach((f, i) => {
      if (city(f.to) === homeCity) return;
      const next = list[i + 1];
      const transit = isConnection(f, next);
      const name = city(f.to);
      if (transit) { if (!via.includes(name)) via.push(name); }
      else if (!places.includes(name)) { places.push(name); stops.push(f.to); }
    });
    if (!places.length) list.forEach(f => { if (city(f.from) !== homeCity && !places.includes(city(f.from))) { places.push(city(f.from)); stops.push(f.from); } });
    const finalVia = via.filter(v => !places.includes(v));
    const countries = [...new Set(stops.map(c => AIRPORTS[c]?.country).filter(Boolean))];
    const people = [...new Set(list.flatMap(f => (f.coTravelers || '').split(',').map(p => p.trim()).filter(Boolean)))];
    return {
      flights: list, places, via: finalVia, countries, people,
      start: list[0].date, end: arrivalDay(list[list.length - 1]),
      km: list.reduce((s, f) => s + (f.distKm || 0), 0)
    };
  });
}

let journalYear = '';   // '' = every year

// The trip as a chain of airport codes: OSL → FRA → SIN … ; a connection (left the same day) is shown lighter
function itineraryHTML(list) {
  const parts = [];
  list.forEach((f, i) => {
    if (i === 0) parts.push(`<span>${esc(f.from)}</span>`);
    else if (list[i - 1].to !== f.from) parts.push('<em>…</em>', `<span>${esc(f.from)}</span>`);
    const next = list[i + 1];
    const transit = isConnection(f, next);
    parts.push(`<span class="${transit ? 'via' : ''}"${transit ? ' title="Connection"' : ''}>${esc(f.to)}</span>`);
  });
  return parts.join('<i aria-hidden="true">→</i>');
}

// One flight of the Journal, dated or remembered: the same card, with "–" where nothing is known
function passHTML(f, connection) {
  const attrs = f.memory ? `data-mem="${f.ti}:${f.li}"` : `data-flight="${esc(f.id)}"`;
  const top = [esc(flightWhen(f)), depShown(f), connection ? 'connection' : ''].filter(Boolean).join(' · ');
  return `<li class="pass j-flight" ${attrs} tabindex="0" role="button" aria-label="View the flight ${esc(f.from)} to ${esc(f.to)}, ${esc(flightWhen(f))}">
    <div class="pass-main">
      <div class="pass-top"><span>${top}${f.photo ? ' <span class="has-photo" title="Photo in the flight details" aria-label="with photo">📷</span>' : ''}</span><span>${esc([f.airline, f.flightNumber].filter(Boolean).join(' '))}</span></div>
      <div class="pass-route"><b>${esc(f.from)}</b><span class="line"></span><b>${esc(f.to)}</b></div>
      <div class="pass-cities"><span>${esc(city(f.from))}</span><span>${esc(city(f.to))}</span></div>
      ${f.notes ? `<p class="j-notes">${esc(f.notes)}</p>` : ''}
    </div>
    <div class="stub">
      <div><div class="k">seat</div><div class="v">${esc(f.seat || '–')}</div></div>
      <div><div class="k">duration</div><div class="v sm">${durShown(f) || '–'}</div></div>
      <div><div class="k">aircraft</div><div class="t">${esc(f.aircraftType || '–')}</div></div>
    </div>
  </li>`;
}
// Connections inside a list of flights: remembered ones say so, dated ones follow the rule of the trips
const connectionsOf = list => list.map((f, i) => f.memory ? f.connection : isConnection(f, list[i + 1]));

// Remembered trips shaped like the trips of the Journal (no dates: a year, a text, an order).
// A remembered trip can also hold dated flights (t.dated: [{ id, at }]), shown in their place.
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function memoryJournalTrips() {
  return memoryTrips.map((t, idx) => {
    const items = t.legs.map((_, li) => memFlight(idx, li));
    (t.dated || []).slice().sort((a, b) => a.at - b.at).forEach(d => {
      const f = flights.find(x => x.id === d.id);
      if (f) items.splice(Math.min(d.at, items.length), 0, f);
    });
    const conn = connectionsOf(items);
    const origin = items[0].from, stops = [];
    items.forEach((f, i) => { if (!conn[i] && city(f.to) !== city(origin) && !stops.includes(f.to)) stops.push(f.to); });   // home is a city (LCCT and KUL)
    const km = items.reduce((s, f) => s + (f.distKm || 0), 0);
    const people = [...new Set(items.flatMap(f => (f.coTravelers || '').split(',').map(p => p.trim()).filter(p => p && !/^(seule?|alone)$/i.test(p))))];
    // Every flight dated: the trip shows its dates like the other dated trips
    const allDated = !t.legs.length;
    const first = items[0], last = items[items.length - 1];
    return {
      memory: true, allDated, idx, title: t.title, when: t.when, note: t.note, legs: t.legs, flights: items, conn,
      ...(allDated ? { dStart: first.date, dEnd: arrivalDay(last) } : {}),
      places: t.title ? [t.title] : stops.map(city), countries: [...new Set(stops.map(c => AIRPORTS[c]?.country).filter(Boolean))],
      people, km, ...((P => P
        ? { start: `${P.start}-12-99`, year: P.label }
        : { start: allDated ? first.date : (t.sort || String(t.year)).padEnd(7, '-06') + '-15', year: String(t.year) })(!(t.dated || []).length && tripPeriod(t)))
    };
  }).filter(t => t.flights.length);
}
// Dated flights that belong to a remembered trip (they leave the automatic trips of the Journal)
const flightsInMemoryTrips = () => new Set(memoryTrips.flatMap(t => (t.dated || []).map(d => d.id)));
// A connection is drawn lighter: the next flight gets the same pretend day, any other one a new day
function memoryItinerary(items, conn) {
  let day = 0;
  return items.map((f, i) => { const x = { from: f.from, to: f.to, date: 'j' + day, arrivalDate: null }; if (!conn[i]) day++; return x; });   // only for drawing connections
}
function memoryTripHTML(t) {
  const key = tripKey(t);
  const legs = t.legs;
  const days = t.allDated ? daysBetween(t.dStart, t.dEnd) + 1 : 0;
  const when = t.allDated ? (t.dStart === t.dEnd ? formatDate(t.dStart) : `${formatDate(t.dStart)} → ${formatDate(t.dEnd)}`) : t.when;
  return `<details class="j-trip${t.allDated ? '' : ' j-memory'}" data-trip="${esc(key)}"${openTrips.has(key) ? ' open' : ''}>
    <summary class="j-trip-head">
      <div class="j-trip-title">${t.countries.length ? `<span class="j-trip-flags">${t.countries.map(countryFlag).join(' ')}</span>` : ''}${esc(t.places.join(' · '))}</div>
      <div class="j-itin">${itineraryHTML(memoryItinerary(t.flights, t.conn))}</div>
      <div class="j-chips">
        <span>${esc(when)}</span>
        ${days > 1 ? `<span>${days} days</span>` : ''}
        ${t.allDated ? '' : `<span class="memo">${legs.every(l => l.date) ? 'from memory' : legs.some(l => l.date) || t.flights.length > legs.length ? 'from memory · some dates known' : 'from memory · dates unknown'}</span>`}
        <span>${plural(t.flights.length, 'flight', 'flights')}</span>
        <span>${fmtInt(t.km)} km</span>
        ${t.people.map(p => `<span class="person">${esc(p)}</span>`).join('')}
      </div>
      ${t.note ? `<p class="j-notes" style="margin-top:8px">${esc(t.note)}</p>` : ''}
      ${tripToggleHTML(t.flights.length)}
    </summary>
    <ol class="j-flights">${t.flights.map((f, i) => passHTML(f, t.conn[i])).join('')}</ol>
  </details>`;
}
// Journal: each trip shows its head only; its flights open with a click. Open trips stay open while the page is open.
const openTrips = new Set();
const tripKey = t => t.memory ? `m${t.year}-${t.title}` : `d${t.flights[0].id}`;
const tripToggleHTML = n => `<span class="j-toggle" aria-hidden="true"><span class="j-show">Show ${n > 1 ? `all ${n} flights` : 'the flight'} ▾</span><span class="j-hide">Hide ${n > 1 ? 'the flights' : 'the flight'} ▴</span></span>`;
function updateJournalAllButton() {
  const b = $('journal-all'), all = [...document.querySelectorAll('#journal .j-trip')];
  if (!b) return;
  b.hidden = !all.length;
  const allOpen = all.length && all.every(d => d.open);
  b.textContent = allOpen ? 'Collapse all' : 'Expand all';
  b.setAttribute('aria-pressed', String(!!allOpen));
}

function renderJournal() {
  const el = $('journal');
  if (!flights.length && !memoryTrips.length) {
    $('journal-summary').textContent = '';
    $('journal-years').innerHTML = '';
    el.innerHTML = hasHistory()
      ? `<div class="empty-state"><div class="emoji">📔</div><p>The journal tells your trips flight by flight, with dates.<br>The history (${fmtInt(logTotals().n)} flights, without dates) is in the Routes and Map tabs.</p><button class="btn btn-primary" onclick="openModal()">+ Add a flight</button></div>`
      : '<div class="empty-state"><div class="emoji">📔</div><p>No flights yet.</p><button class="btn btn-primary" onclick="openModal()">+ Add your first flight</button></div>';
    return;
  }
  // Most recent trip first; flights inside a trip stay in order. Remembered trips take their place by year.
  const all = [...buildTrips(), ...memoryJournalTrips()].sort((a, b) => a.start.localeCompare(b.start)).reverse();
  const years = [...new Set(all.map(t => t.year || t.start.slice(0, 4)))].sort().reverse();
  if (journalYear && !years.includes(journalYear)) journalYear = '';
  const trips = journalYear ? all.filter(t => (t.year || t.start.slice(0, 4)) === journalYear) : all;
  const nFlights = trips.reduce((s, t) => s + t.flights.length, 0);
  $('journal-summary').textContent = `${plural(trips.length, 'trip', 'trips')} · ${plural(nFlights, 'flight', 'flights')}${journalYear ? ' in ' + journalYear : ''}`;
  $('journal-years').innerHTML = ['', ...years].map(y => `<button type="button" class="pill${y === journalYear ? ' on' : ''}" data-journal-year="${esc(y)}" aria-pressed="${y === journalYear}">${y ? esc(y) : 'All years'}</button>`).join('');
  pillsInView($('journal-years'));

  const byYear = {};
  trips.forEach(t => { const y = t.year || t.start.slice(0, 4); (byYear[y] = byYear[y] || []).push(t); });

  el.innerHTML = '<div class="j-tools"><button type="button" class="pill" id="journal-all">Expand all</button></div>'
    + Object.keys(byYear).sort().reverse().map(year => {
    const list = byYear[year];
    const n = list.reduce((s, t) => s + t.flights.length, 0);
    const km = list.reduce((s, t) => s + t.km, 0);
    return `<div class="j-year"><h2>${esc(year)}</h2><span>${plural(list.length, 'trip', 'trips')} · ${plural(n, 'flight', 'flights')} · ${fmtInt(km)} km</span></div>
      ${list.map(t => {
        if (t.memory) return memoryTripHTML(t);
        const days = daysBetween(t.start, t.end) + 1;
        const dates = t.start === t.end ? formatDate(t.start) : `${formatDate(t.start)} → ${formatDate(t.end)}`;
        const key = tripKey(t);
        return `<details class="j-trip" data-trip="${esc(key)}"${openTrips.has(key) ? ' open' : ''}>
          <summary class="j-trip-head">
            <div class="j-trip-title">${t.countries.length ? `<span class="j-trip-flags">${t.countries.map(countryFlag).join(' ')}</span>` : ''}${esc(t.places.join(' · '))}</div>
            <div class="j-itin">${itineraryHTML(t.flights)}</div>
            <div class="j-chips">
              <span>${dates}</span>
              ${days > 1 ? `<span>${days} days</span>` : ''}
              <span>${plural(t.flights.length, 'flight', 'flights')}</span>
              <span>${fmtInt(t.km)} km</span>
              ${t.people.map(p => `<span class="person">${esc(p)}</span>`).join('')}
            </div>
            ${tripToggleHTML(t.flights.length)}
          </summary>
          <ol class="j-flights">${t.flights.map((f, i) => passHTML(f, isConnection(f, t.flights[i + 1]))).join('')}</ol>
        </details>`;
      }).join('')}`;
  }).join('');
  updateJournalAllButton();
}

// ═══════════════════════════════════════
//  FUN FACTS: curious facts, from the whole logbook (history included when it counts)
// ═══════════════════════════════════════
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MOON_KM = 384400;

// The four extreme airports, with how far each is from the farthest possible one (also used for the whole logbook)
function extremesHTML(aps) {
  const pick = better => aps.reduce((best, c) => (!best || better(AIRPORTS[c], AIRPORTS[best])) ? c : best, null);
  const lat = a => `${Math.abs(a.lat).toFixed(1)}° ${a.lat >= 0 ? 'N' : 'S'}`;
  const lon = a => `${Math.abs(a.lon).toFixed(1)}° ${a.lon >= 0 ? 'E' : 'W'}`;
  const ext = [
    ['n', '↑', pick((a, b) => a.lat > b.lat), lat],
    ['s', '↓', pick((a, b) => a.lat < b.lat), lat],
    ['e', '→', pick((a, b) => a.lon > b.lon), lon],
    ['w', '←', pick((a, b) => a.lon < b.lon), lon]
  ];
  return ext.map(([k, arrow, code, coord]) => `<button type="button" class="ext" onclick="openAirportOnMap('${esc(code)}')">
      <span class="ext-dir"><i aria-hidden="true">${arrow}</i>${EXT_LABEL[k]}</span>
      <b>${esc(code)}</b><span class="ext-city">${esc(city(code))}, ${esc(countryName(AIRPORTS[code].country))}</span>
      <span class="ext-coord">${coord(AIRPORTS[code])}</span>
      ${extRecordNote(k, AIRPORTS[code])}
    </button>`).join('');
}

// ─── Fun facts: the list behind each card ───
// renderFun fills funPopups with one function per card; a click on the card calls it
let funPopups = {};
function showFunPopup(key) { if (funPopups[key]) funPopups[key](); }
// A remembered flight of the history in a popup list
function memLi({ t, l, ti, li }, i, value = '') {
  const when = l.date ? formatDate(l.date) : !l.year && t.when ? t.when : `${l.month ? MONTHS[l.month - 1] + ' ' : ''}${l.year || t.year}`;
  return `<li${goAttrs('data-mem', `${ti}:${li}`)}>
    <span class="stat-popup-rank">${i + 1}</span>
    <span class="stat-popup-label" style="color:var(--accent2)">${esc(l.from)} → ${esc(l.to)}</span>
    <span class="stat-popup-sub">${esc(city(l.from))} → ${esc(city(l.to))}, ${esc(when)}</span>
    <span class="stat-popup-value">${value}</span>
  </li>`;
}
// Flights with a known day: dated ones, and remembered ones whose exact day is known
const flightsWithDay = () => [...flights, ...allMemFlights().filter(f => f.date)];
const goOf = f => f.memory ? goAttrs('data-mem', `${f.ti}:${f.li}`) : goAttrs('data-flight', f.id);
// A popup row for any flight, dated or remembered
const anyLi = (f, i, value) => f.memory ? memLi({ t: memoryTrips[f.ti], l: memoryTrips[f.ti].legs[f.li], ti: f.ti, li: f.li }, i, value) : flightLi(f, i, value);
// A titled list in a popup with several lists (the popup scrolls as a whole)
const popupSection = (label, rows) => rows.length ? `<div class="section-label pl-label">${label}</div><ul class="stat-popup-list pl-free">${rows.join('')}</ul>` : '';
// "My flights", filtered by a search (a travel companion)
function openFlightsSearch(q) {
  flightsView = 'flights';
  $('search-input').value = q; $('filter-year').value = ''; $('filter-class').value = '';
  showView('flights');
}
// Every flight with one airline or one aircraft type: dated flights, then remembered flights
function showUsePopup(kind, key) {
  const dated = flights.filter(f => (kind === 'airline' ? f.airline : f.aircraftType) === key).sort(byDateDesc);
  const mem = kind === 'airline' ? memoryLegs(l => l.airline === key, '') : [];
  const deduced = kind === 'airline' && routes.some(r => (r.airline === key || r.airlineMix?.[key]) && r.count > (r.known || []).reduce((s, k) => s + k.n, 0));
  showStatPopup(`${kind === 'airline' ? '🛫' : '✈️'} ${key}`, `
    ${popupSection(plural(dated.length, 'dated flight', 'dated flights'), dated.map((f, i) => flightLi(f, i, esc(kind === 'airline' ? f.aircraftType || '' : f.airline || ''))))}
    ${popupSection(plural(mem.length, 'remembered flight', 'remembered flights'), mem.map((x, i) => memLi(x, i, esc(x.t.title || ''))))}
    ${deduced ? '<p class="muted pl-note">The Excel history also has flights without a date, probably with this airline.</p>' : ''}`);
}
// Favorite day: the 7 days in a chart; a click on a day lists its flights
function showWeekdayPopup(day) {
  const wd = Array.from({ length: 7 }, () => []);
  flightsWithDay().forEach(f => wd[new Date(f.date + 'T12:00:00Z').getUTCDay()].push(f));
  const max = Math.max(...wd.map(l => l.length));
  if (day == null) day = wd.findIndex(l => l.length === max);
  const list = wd[day].sort(byDateDesc);
  showStatPopup('📅 Flights by day of the week', `
    <div class="wd-chart">${[1, 2, 3, 4, 5, 6, 0].map(i => `<button type="button" data-weekday="${i}" class="${i === day ? 'on' : ''}" aria-pressed="${i === day}">
      <b>${wd[i].length}</b><i style="height:${max ? Math.max(wd[i].length ? 6 : 2, Math.round(wd[i].length / max * 100)) : 2}%"></i><small>${WEEKDAYS[i].slice(0, 3)}</small></button>`).join('')}</div>
    ${popupSection(`${plural(list.length, 'flight', 'flights')} on ${WEEKDAYS[day]}s`, list.map((f, i) => anyLi(f, i, esc(f.departureTime || f.schedDep || (f.memory ? f.airline : '')))))}`);
}

function renderFun() {
  const box = $('fun-container');
  if (!flights.length && !hasHistory()) {
    box.innerHTML = '<div class="empty-state"><div class="emoji">🧭</div><p>Add flights to discover the fun facts of your logbook.</p></div>';
    return;
  }
  const T = logTotals(), legs = T.legs, hist = hasHistory();
  const dated = [...flights].sort((a, b) => (a.date + (a.departureTime || '')).localeCompare(b.date + (b.departureTime || '')));
  const card = (icon, title, value, text, action, extra = '') => `<${action ? 'button type="button"' : 'div'} class="fun-card"${action ? ` onclick="${action}"` : ''}>
      <span class="fun-title"><i aria-hidden="true">${icon}</i>${title}</span>
      <b class="fun-value">${value}</b>
      <span class="fun-text">${text}</span>${extra}
    </${action ? 'button' : 'div'}>`;
  const flightLabel = f => `${esc(f.from)} → ${esc(f.to)}, ${formatDate(f.date)}`;
  const cards = [];
  funPopups = {};
  // A card with a list behind it: the click opens the popup built by pop()
  const popCard = (key, pop, ...args) => { funPopups[key] = pop; cards.push(card(...args.slice(0, 4), `showFunPopup('${key}')`, args[4] || '')); };

  // 1. To the Moon
  const moon = T.km / MOON_KM;
  cards.push(card('🌙', 'To the Moon', moon >= 1 ? `${moon.toFixed(1)}×` : `${Math.round(moon * 100)}%`,
    moon >= 1 ? `the distance to the Moon (${fmtInt(MOON_KM)} km), with ${fmtInt(T.km)} km flown` : `of the way to the Moon (${fmtInt(MOON_KM)} km): ${fmtInt(T.km)} km flown`,
    "showDistancePopup()"));

  // 2. The equator
  const crosses = (a, b) => AIRPORTS[a] && AIRPORTS[b] && AIRPORTS[a].lat * AIRPORTS[b].lat < 0;
  const cross = legs.filter(l => crosses(l.a, l.b)).sort((a, b) => b.n - a.n);
  const nCross = cross.reduce((s, l) => s + l.n, 0);
  if (nCross) {
    popCard('equator', () => {
      const d = flights.filter(f => crosses(f.from, f.to)).sort(byDateDesc);
      const m = memoryLegs(l => crosses(l.from, l.to), '');
      showStatPopup('🌐 Equator crossed', `
        ${hist ? popupSection(`${plural(cross.length, 'route', 'routes')}, ${plural(nCross, 'crossing', 'crossings')}`, cross.map((l, i) => routeLi(l.a, l.b, i, `${l.n}×`, `${fmtInt(l.km)} km`))) : ''}
        ${popupSection(plural(d.length, 'dated flight', 'dated flights'), d.map((f, i) => flightLi(f, i, `${fmtInt(f.distKm || getDistance(f.from, f.to))} km`)))}
        ${popupSection(plural(m.length, 'remembered flight', 'remembered flights'), m.map((x, i) => memLi(x, i, esc(x.l.airline || ''))))}
        ${hist && nCross > d.length + m.length ? `<p class="muted pl-note">The other crossings come from the Excel history, without dates: they show in the routes.</p>` : ''}`);
    }, '🌐', 'Equator crossed', fmtInt(nCross), `${nCross > 1 ? 'times' : 'time'}, on ${plural(cross.length, 'route', 'routes')}: ${cross.slice(0, 3).map(l => `${esc(city(l.a))} ↔ ${esc(city(l.b))}`).join(', ')}${cross.length > 3 ? '…' : ''}`);
  } else {
    const codes = Object.keys(airportPassages()).filter(c => AIRPORTS[c]);
    const near = codes.reduce((b, c) => !b || Math.abs(AIRPORTS[c].lat) < Math.abs(AIRPORTS[b].lat) ? c : b, null);
    if (near) cards.push(card('🌐', 'Equator crossed', 'not yet', `Closest: ${esc(near)}, ${esc(city(near))}, at ${Math.abs(AIRPORTS[near].lat).toFixed(1)}° ${AIRPORTS[near].lat >= 0 ? 'N' : 'S'}`, `openAirportOnMap('${esc(near)}')`));
  }

  // 3. The alphabet of airport codes
  const codes = Object.keys(airportPassages()).filter(c => AIRPORTS[c]);
  const letters = new Set(codes.map(c => c[0]));
  const missing = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].filter(x => !letters.has(x));
  popCard('abc', () => {
    const p = airportPassages();
    showStatPopup('🔤 Airport alphabet', `<ul class="stat-popup-list abc-list">${[...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map(x => {
      const aps = codes.filter(c => c[0] === x).sort((a, b) => p[b] - p[a] || a.localeCompare(b));
      return `<li class="${aps.length ? '' : 'abc-none'}"><span class="abc-l">${x}</span><span class="abc-aps">${aps.length ? aps.map(c =>
        `<button type="button" class="abc-ap" data-airport="${esc(c)}"><b>${esc(c)}</b> ${esc(city(c))} <small>${fmtInt(p[c])}</small></button>`).join('') : '<span class="muted">not yet</span>'}</span></li>`;
    }).join('')}</ul><p class="muted pl-note">The number: departures and arrivals.</p>`);
  }, '🔤', 'Airport alphabet', `${letters.size}/26`,
    missing.length ? `first letters of codes collected so far. Missing: ${missing.join(', ')}` : 'every letter: the alphabet is complete!',
    `<span class="fun-abc" aria-hidden="true">${[...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map(x => `<i class="${letters.has(x) ? 'on' : ''}">${x}</i>`).join('')}</span>`);

  // 4. The same aircraft more than once
  const byReg = {};
  dated.forEach(f => { if (f.registration) (byReg[f.registration] = byReg[f.registration] || []).push(f); });
  const again = Object.entries(byReg).filter(([, l]) => l.length > 1).sort((a, b) => b[1].length - a[1].length || b[1][b[1].length - 1].date.localeCompare(a[1][a[1].length - 1].date));
  if (again.length) {
    const [reg, list] = again[0];
    popCard('again', () => showStatPopup('🔁 The same aircraft, more than once', again.map(([r, l]) =>
      popupSection(`${esc(r)}${l[0].aircraftType ? ' · ' + esc(l[0].aircraftType) : ''} · ${l.length} flights`, [...l].sort(byDateDesc).map((f, i) => flightLi(f, i, esc(f.airline || ''))))).join('')),
      '🔁', 'The same aircraft, more than once', fmtInt(again.length), `${again.length > 1 ? 'aircraft flown more than once' : 'aircraft flown more than once'}: ${again.slice(0, 3).map(([r, l]) => `${esc(r)} (${l.length}×${l[0].airline ? ', ' + esc(l[0].airline) : ''})`).join(', ')}. For example ${esc(reg)} on ${list.map(f => formatDate(f.date)).join(' and ')}`);
  }

  // 5. Favorite day of the week (dated flights, and remembered ones with an exact day)
  const withDay = flightsWithDay().sort((a, b) => (a.date + a.departureTime).localeCompare(b.date + b.departureTime) || (a.li || 0) - (b.li || 0));
  if (withDay.length) {
    const wd = Array(7).fill(0);
    withDay.forEach(f => wd[new Date(f.date + 'T12:00:00Z').getUTCDay()]++);
    const max = Math.max(...wd), top = wd.indexOf(max);
    const order = [1, 2, 3, 4, 5, 6, 0];
    popCard('weekday', () => showWeekdayPopup(), '📅', 'Favorite day to fly', WEEKDAYS[top], `${plural(max, 'flight', 'flights')} on ${WEEKDAYS[top]}s, out of ${plural(withDay.length, 'flight with a date', 'flights with a date')}`,
      `<span class="fun-week" aria-hidden="true">${order.map(i => `<span><i style="height:${max ? Math.max(wd[i] ? 8 : 2, Math.round(wd[i] / max * 100)) : 2}%"${i === top ? ' class="on"' : ''}></i><small>${WEEKDAYS[i].slice(0, 2)}</small></span>`).join('')}</span>`);
  }

  // 6. Night flights (take-off between 22:00 and 04:59, local time)
  const night = dated.filter(f => { const t = f.departureTime || f.schedDep; if (!t) return false; const h = +t.slice(0, 2); return h >= 22 || h < 5; });
  if (night.length) {
    const last = night[night.length - 1];
    popCard('night', () => showStatPopup('🌃 Night flights', `<p class="muted pl-note" style="margin:0 0 4px">Take-off between 22:00 and 05:00, local time.</p>
      <ul class="stat-popup-list">${[...night].sort(byDateDesc).map((f, i) => flightLi(f, i, esc(f.departureTime || f.schedDep))).join('')}</ul>`),
      '🌃', 'Night flights', fmtInt(night.length), `${night.length > 1 ? 'take-offs' : 'take-off'} between 22:00 and 05:00. The latest: ${flightLabel(last)}, at ${esc(last.departureTime || last.schedDep)}`);
  }

  // 7. Most flights in one day (remembered flights with an exact day count too)
  if (withDay.length) {
    const byDay = {};
    withDay.forEach(f => (byDay[f.date] = byDay[f.date] || []).push(f));
    const days = Object.entries(byDay).filter(([, l]) => l.length > 1).sort((a, b) => b[1].length - a[1].length || b[0].localeCompare(a[0]));
    if (days.length) {
      const [day, list] = days[0];
      popCard('day', () => showStatPopup('⚡ Days with several flights', `<ul class="stat-popup-list">${days.map(([d, l], i) => `<li${goOf(l[0])}>
          <span class="stat-popup-rank">${i + 1}</span>
          <span class="stat-popup-label" style="color:var(--accent2)">${[l[0].from, ...l.map(f => f.to)].map(esc).join(' → ')}</span>
          <span class="stat-popup-sub">${formatDate(d)}</span>
          <span class="stat-popup-value">${l.length} flights</span></li>`).join('')}</ul>`),
        '⚡', 'Most flights in one day', fmtInt(list.length), `on ${formatDate(day)}: ${[list[0].from, ...list.map(f => f.to)].map(esc).join(' → ')}`);
    }
  }

  // 8. Longest time without flying (only when every flight is dated: the history has no dates)
  if (!hist && dated.length > 1) {
    const gaps = [];
    for (let i = 1; i < dated.length; i++) gaps.push({ d: daysBetween(dated[i - 1].arrivalDate || dated[i - 1].date, dated[i].date), a: dated[i - 1], b: dated[i] });
    gaps.sort((x, y) => y.d - x.d);
    const best = gaps[0];
    if (best && best.d > 0) popCard('pause', () => showStatPopup('🏡 The longest breaks', `<ul class="stat-popup-list">${gaps.slice(0, 10).filter(g => g.d > 0).map((g, i) => `<li${goAttrs('data-flight', g.b.id)}>
        <span class="stat-popup-rank">${i + 1}</span>
        <span class="stat-popup-label">${fmtInt(g.d)} days</span>
        <span class="stat-popup-sub">from ${formatDate(g.a.arrivalDate || g.a.date)} to ${formatDate(g.b.date)}, back in the air ${esc(g.b.from)} → ${esc(g.b.to)}</span>
        <span class="stat-popup-value"></span></li>`).join('')}</ul>`),
      '🏡', 'The longest break', `${fmtInt(best.d)} days`, `without flying, from ${formatDate(best.a.arrivalDate || best.a.date)} to ${formatDate(best.b.date)}`);
  }

  // 9. Travel companions
  const comp = {};
  dated.forEach(f => (f.coTravelers || '').split(',').map(s => s.trim()).filter(s => s && !/^(seule?|alone)$/i.test(s)).forEach(p => {
    const c = comp[p] = comp[p] || { n: 0, km: 0 }; c.n++; c.km += f.distKm || 0;
  }));
  const comps = Object.entries(comp).sort((a, b) => b[1].n - a[1].n);
  if (comps.length) {
    const [name, c] = comps[0];
    popCard('comp', () => showStatPopup('👨‍👧 In good company', `<ul class="stat-popup-list">${comps.map(([p, x], i) => `<li${goAttrs('data-person', p)}>
        <span class="stat-popup-rank">${i + 1}</span>
        <span class="stat-popup-label" style="color:var(--accent2)">${esc(p)}</span>
        <span class="stat-popup-sub">${fmtInt(x.km)} km</span>
        <span class="stat-popup-value">${plural(x.n, 'flight', 'flights')}</span></li>`).join('')}</ul>
      <p class="muted pl-note">Dated flights only. Click a name to open "My flights", filtered on this person.</p>`),
      '👨‍👧', 'In good company', esc(name), `${plural(c.n, 'flight', 'flights')} together out of ${fmtInt(dated.length)}, that is ${fmtInt(c.km)} km${comps.length > 1 ? `. Then ${comps.slice(1, 3).map(([p, x]) => `${esc(p)} (${x.n})`).join(', ')}` : ''}`);
  }

  // 10 to 13. Records from the Flightradar24 tracks
  const tracked = dated.filter(f => f.real);
  const recCard = (icon, title, list, val, fmt, text) => {
    const ok = list.filter(f => Number.isFinite(val(f))).sort((a, b) => val(b) - val(a));
    if (!ok.length) return;
    const f = ok[0];
    popCard('rec' + Object.keys(funPopups).length, () => showStatPopup(`${icon} ${title}: top 10`, `<ul class="stat-popup-list">${ok.slice(0, 10).map((x, i) => flightLi(x, i, fmt(val(x)))).join('')}</ul>
      <p class="muted pl-note">Out of ${plural(ok.length, 'flight', 'flights')} with a real track (Flightradar24).</p>`),
      icon, title, fmt(val(f)), `${text(f)} · based on ${plural(ok.length, 'flight', 'flights')} with a real track`);
  };
  const mins = (a, b) => (Date.parse(b) - Date.parse(a)) / 60000;
  recCard('🐢', 'The longest taxi', tracked.filter(f => f.real.offBlock), f => mins(f.real.offBlock, f.real.takeoff), v => `${Math.round(v)} min`,
    f => `between the gate and take-off, at ${esc(city(f.from))}: ${flightLabel(f)}`);
  recCard('↪️', 'The biggest detour', tracked, f => f.real.km / (getDistance(f.from, f.to) || f.real.km) - 1, v => `+${Math.round(v * 100)}%`,
    f => `more distance than a straight line (${fmtInt(f.real.km)} km instead of ${fmtInt(getDistance(f.from, f.to))}): ${flightLabel(f)}`);
  recCard('🏔️', 'The highest', tracked, f => f.real.maxAltFt, v => `${fmtInt(v)} ft`,
    f => `that is ${fmtInt(Math.round(f.real.maxAltFt * 0.3048 / 10) * 10)} m of altitude: ${flightLabel(f)}${f.aircraftType ? ', ' + esc(f.aircraftType) : ''}`);
  recCard('💨', 'The fastest', tracked, f => f.real.km / (mins(f.real.takeoff, f.real.landing) / 60), v => `${fmtInt(v)} km/h`,
    f => `average between take-off and landing: ${flightLabel(f)}`);

  // Firsts, year by year: countries, airports, routes, airlines and aircraft seen for the first time.
  // Dated flights, and remembered flights of the history when their year is known. Recomputed from the data:
  // flights added later (dated or remembered) move these years by themselves.
  const KINDS = [['country', 'Country', 'Countries'], ['airport', 'Airport', 'Airports'], ['route', 'Route', 'Routes'], ['airline', 'Airline', 'Airlines'], ['aircraft', 'Aircraft', 'Aircraft']];
  const firstSeen = Object.fromEntries(KINDS.map(([k]) => [k, {}]));
  const see = (k, key, y) => { if (key && y && (!firstSeen[k][key] || y < firstSeen[k][key])) firstSeen[k][key] = y; };
  const seePlaces = (a, b, y) => {
    see('route', routeKey(a, b), y);
    [a, b].forEach(c => see('airport', c, y));
  };
  // Countries: the year of the first stay (as in the Passport, a connection left the same day is not a stay)
  const info = countryInfo(), stopCC = new Set(info.stopover.map(r => r.cc)), homeCC = AIRPORTS[homeAirport()]?.country;
  info.trips.forEach(t => t.flights.forEach((f, i) => {
    const next = t.flights[i + 1];
    if (!(isConnection(f, next))) see('country', AIRPORTS[f.to]?.country, arrivalDay(f).slice(0, 4));
    if (i === 0) see('country', AIRPORTS[f.from]?.country, f.date.slice(0, 4));
  }));
  memoryTrips.forEach(t => t.legs.forEach((l, i) => {
    if (!l.date && !l.year) return;   // a flight whose year is a range ("between 1995 and 2000") sets no first
    const y = String(l.date ? l.date.slice(0, 4) : l.year);
    if (!l.connection) see('country', AIRPORTS[l.to]?.country, y);
    if (i === 0) see('country', AIRPORTS[l.from]?.country, y);
  }));
  dated.forEach(f => { const y = f.date.slice(0, 4); seePlaces(f.from, f.to, y); see('airline', f.airline, y); see('aircraft', f.aircraftType, y); });
  routes.forEach(r => (r.known || []).forEach(k => { if (k.year) { seePlaces(r.from, r.to, String(k.year)); see('airline', k.airline, String(k.year)); } }));
  // The home country counts from the first flight; countries only seen in a connection are left out
  if (homeCC) see('country', homeCC, [...Object.values(firstSeen.airport)].sort()[0]);
  Object.keys(firstSeen.country).forEach(cc => { if (stopCC.has(cc)) delete firstSeen.country[cc]; });
  // With a history: flights without a year could be older, so their places and airlines may have come earlier
  const maybe = Object.fromEntries(KINDS.map(([k]) => [k, new Set()]));
  routes.forEach(r => {
    const undated = r.count - (r.known || []).filter(k => k.year).reduce((t, k) => t + k.n, 0);
    if (undated <= 0) return;
    maybe.route.add(routeKey(r.from, r.to));
    [r.from, r.to].forEach(c => { maybe.airport.add(c); if (AIRPORTS[c]?.country) maybe.country.add(AIRPORTS[c].country); });
    // Airlines: only those that could have flown this route. If the route names none, the airlines
    // already seen on it (dated or remembered flights) that the Excel also lists at both airports.
    // Failing that, the airlines seen on it, then the airlines the Excel lists at both airports.
    const key = routeKey(r.from, r.to);
    const named = [r.airline, ...Object.keys(r.airlineMix || {})].filter(Boolean);
    const seen = [...new Set([...dated.filter(f => routeKey(f.from, f.to) === key).map(f => f.airline),
      ...(r.known || []).map(k => k.airline)].filter(Boolean))];
    const both = (airportAirlines[r.from] || []).filter(a => (airportAirlines[r.to] || []).includes(a));
    const seenBoth = seen.filter(a => both.includes(a));
    [named, seenBoth, seen, both].find(l => l.length)?.forEach(a => maybe.airline.add(a));
  });
  const tag = (k, key) => {
    const m = maybe[k].has(key);
    if (m) nMaybe++;
    const text = k === 'country' ? `${countryFlag(key)} ${esc(countryName(key))}`
      : k === 'route' ? (([a, b]) => a === b ? `${esc(a)} ↺ loop` : `${esc(a)} ↔ ${esc(b)}`)(key.split('-'))
      : k === 'airport' ? `<b>${esc(key)}</b> ${esc(city(key))}` : esc(key);
    return `<button type="button" class="nt-tag nt-${k}${m ? ' fun-maybe' : ''}" data-kind="${k}" data-key="${esc(key)}"${m ? ' title="Maybe earlier: the history also has flights without a year"' : ''}>${text}</button>`;
  };
  const newYears = [...new Set(KINDS.flatMap(([k]) => Object.values(firstSeen[k])))].sort().reverse();
  const first = newYears[newYears.length - 1];
  let nMaybe = 0;
  const news = newYears.map(y => `<div class="nt-row" role="row">
      <div class="nt-year" role="rowheader">${esc(y)}${y === first ? '<small>the very first</small>' : ''}</div>
      ${KINDS.map(([k, one, many]) => {
        const items = Object.keys(firstSeen[k]).filter(x => firstSeen[k][x] === y)
          .sort((a, b) => (k === 'country' ? countryName(a).localeCompare(countryName(b)) : a.localeCompare(b)));
        return `<div class="nt-cell${items.length ? '' : ' nt-empty'}" role="cell" data-label="${items.length > 1 ? many : one}">${items.length ? items.map(x => tag(k, x)).join('') : '–'}</div>`;
      }).join('')}
    </div>`).join('');
  const unknownYear = KINDS.slice(0, 3).map(([k, , many]) => {
    const all = k === 'route' ? routes.map(r => routeKey(r.from, r.to)) : k === 'airport' ? routes.flatMap(r => [r.from, r.to]) : routes.flatMap(r => [r.from, r.to]).map(c => AIRPORTS[c]?.country).filter(Boolean);
    const n = new Set(all.filter(x => !firstSeen[k][x])).size;
    return n ? `${n} ${many.toLowerCase()}` : '';
  }).filter(Boolean);

  const aps = usedAirportsAll();
  box.innerHTML = `
    <div class="st-head">
      <h1 class="fl-title">Fun facts</h1>
      <span class="muted">${hist ? `${fmtInt(T.n)} flights, history included · ${plural(flights.length, 'dated flight', 'dated flights')}` : `${plural(flights.length, 'flight', 'flights')}`}</span>
    </div>
    <div class="fun-grid">${cards.join('')}</div>
    ${aps.length ? `<section class="st-card st-wide">
      <div class="st-card-head"><h2>To the four corners of the world</h2><span>every airport in the logbook</span></div>
      <div class="extremes">${extremesHTML(aps)}</div>
      <p class="muted ext-note">Possible record: the farthest airport in this direction among those with an IATA code and scheduled flights (OurAirports list). The percentage shows how much of the way you have already gone, from the equator for north and south, from the Greenwich meridian for east and west. To the east and the west, both records are in Fiji, on each side of the date line: so longitude does not measure the distance traveled.</p>
    </section>` : ''}
    ${news ? `<section class="st-card st-wide">
      <div class="st-card-head"><h2>New each year</h2><span>for the first time</span></div>
      <div class="nt" role="table" aria-label="New each year">
        <div class="nt-row nt-head" role="row"><div role="columnheader">Year</div>${KINDS.map(([, , many]) => `<div role="columnheader">${many}</div>`).join('')}</div>
        ${news}
      </div>
      ${hist ? `<p class="muted st-cov">Dated flights, and remembered flights whose year is known. Countries: the year of the first stay (countries seen only in a connection do not count). Aircraft: dated flights only.${nMaybe ? ' <span class="nt-tag fun-maybe">Dotted</span>: maybe earlier, because the Excel history also has flights without a year to this country or airport, on this route or with this airline.' : ''}${unknownYear.length ? ` Still without a year: ${unknownYear.join(', ')}.` : ''} These years update by themselves when dated flights or dated memories are added.</p>` : ''}
    </section>` : ''}`;
}

// ═══════════════════════════════════════
//  PROGRESSION: levels, rank and trophies
// ═══════════════════════════════════════
// Everything is computed from the logbook; only the counted milestones (milestones) and the historic flights
// (flight.historic) are written in the data. Levels were set on 08/12/2026 from a frequent traveler's pace over ten years (0.8 x):
// Silver is about today, Gold in 7 to 10 years, Platinum in about 20 years, Diamond a little above that pace in 35 years.
const MEDALS = [
  { k: 'bronze', name: 'Bronze', icon: '🥉' }, { k: 'silver', name: 'Silver', icon: '🥈' }, { k: 'gold', name: 'Gold', icon: '🥇' },
  { k: 'platinum', name: 'Platinum', icon: '🏆' }, { k: 'diamond', name: 'Diamond', icon: '💎' }
];
const PG_FAMILIES = [
  { k: 'flights', icon: '✈️', name: 'Flights', steps: [100, 250, 500, 650, 800], fmt: v => fmtInt(v), unit: ['flight', 'flights'] },
  { k: 'km', icon: '🌍', name: 'Distance', steps: [100000, 500000, 1000000, 1400000, 1750000], fmt: v => `${fmtInt(v)} km`, unit: ['km', 'km'] },
  { k: 'hours', icon: '⏱', name: 'Hours in the air', steps: [250, 1000, 1400, 1900, 2400], fmt: v => `${fmtInt(v)} h`, unit: ['h', 'h'] },
  { k: 'long', icon: '🌙', name: 'Long-haul flights', steps: [10, 50, 85, 115, 145], fmt: v => fmtInt(v), unit: ['long-haul flight', 'long-haul flights'] },
  { k: 'airports', icon: '🛬', name: 'Airports', steps: [25, 75, 120, 145, 165], fmt: v => fmtInt(v), unit: ['airport', 'airports'] },
  { k: 'countries', icon: '🛂', name: 'Countries', steps: [10, 30, 50, 58, 65], fmt: v => fmtInt(v), unit: ['country', 'countries'] },
  // Six inhabited continents: Antarctica has no scheduled flight, it belongs to the Compass Rose challenge
  { k: 'continents', icon: '🗺', name: 'Continents', steps: [2, 3, 4, 5, 6], fmt: v => `${v} of 6`, fmtLeft: v => plural(v, 'continent', 'continents'), unit: ['continent', 'continents'] }
];
const PG_RANKS = [[0, 'Passenger'], [7, 'Traveler'], [14, 'Globetrotter'], [21, 'Great traveler'], [28, 'Legend']];
const PG_ULTIMATE = 'Compass Rose';
const LONG_HAUL_KM = 4000;
// Country -> continent (ISO codes). The Canary Islands are Spain, so Europe; Turkey and Cyprus, Asia.
const CONTINENT_OF = (() => {
  const m = {};
  [['Europe', 'AD AL AT AX BA BE BG BY CH CZ DE DK EE ES FI FO FR GB GG GI GR HR HU IE IM IS IT JE LI LT LU LV MC MD ME MK MT NL NO PL PT RO RS RU SE SI SJ SK SM UA VA XK'],
   ['Asia', 'AE AF AM AZ BD BH BN BT CN CY GE HK ID IL IN IO IQ IR JO JP KG KH KP KR KW KZ LA LB LK MM MN MO MV MY NP OM PH PK PS QA SA SG SY TH TJ TL TM TR TW UZ VN YE'],
   ['Africa', 'AO BF BI BJ BW CD CF CG CI CM CV DJ DZ EG EH ER ET GA GH GM GN GQ GW KE KM LR LS LY MA MG ML MR MU MW MZ NA NE NG RE RW SC SD SH SL SN SO SS ST SZ TD TG TN TZ UG YT ZA ZM ZW'],
   ['North America', 'AG AI AW BB BL BM BQ BS BZ CA CR CU CW DM DO GD GL GP GT HN HT JM KN KY LC MF MQ MS MX NI PA PM PR SV SX TC TT US VC VG VI'],
   ['South America', 'AR BO BR CL CO EC FK GF GY PE PY SR UY VE'],
   ['Oceania', 'AS AU CK FJ FM GU KI MH MP NC NF NR NU NZ PF PG PN PW SB TK TO TV VU WF WS'],
   ['Antarctica', 'AQ BV GS HM TF']].forEach(([c, list]) => list.split(' ').forEach(cc => { m[cc] = c; }));
  return m;
})();
// Airlines: home country and alliance. Membership by date when it changed (to = last day, from = first day).
const AIRLINE_INFO = {
  'Aer Lingus': ['IE', [['oneworld', '', '2007-03-31']]], 'Aigle Azur': ['FR'], 'Air Algerie': ['DZ'], 'Air Asia': ['MY'], 'Air Asia X': ['MY'],
  'Air Canada': ['CA', 'Star Alliance'], 'Air Canada Rouge': ['CA', 'Star Alliance'], 'Air Europa': ['ES', 'SkyTeam'], 'Air France': ['FR', 'SkyTeam'],
  'Air New Zealand': ['NZ', 'Star Alliance'], 'Alitalia': ['IT', [['SkyTeam', '', '2021-10-14']]], 'Avianca': ['CO', 'Star Alliance'],
  'BMI': ['GB', [['Star Alliance', '', '2012-04-19']]], 'Bangkok Airways': ['TH'], 'Berjaya Air': ['MY'], 'CityJet': ['IE'], 'Copa Airlines': ['PA', 'Star Alliance'],
  'DAT': ['DK'], 'Delta': ['US', 'SkyTeam'], 'Easy Jet': ['GB'], 'Egypt Air': ['EG', 'Star Alliance'], 'Emirates': ['AE'], 'Finnair': ['FI', 'oneworld'],
  'Firefly': ['MY'], 'Flyr': ['NO'], 'Garuda Indonesia': ['ID', [['SkyTeam', '2014-03-05', '']]], 'Iberia': ['ES', 'oneworld'], 'Joon': ['FR'],
  'KLM': ['NL', 'SkyTeam'], 'LATAM': ['CL', [['oneworld', '', '2020-04-30']]], 'LOT': ['PL', 'Star Alliance'], 'La Compagnie': ['FR'],
  'Lufthansa': ['DE', 'Star Alliance'], 'Malaysian Airlines': ['MY', [['oneworld', '2013-02-01', '']]], 'Milford Flights': ['NZ'], 'Norwegian': ['NO'],
  'Pegasus': ['TR'], 'Pegasus (SunExpress)': ['TR'], 'Qatar Airways': ['QA', 'oneworld'], 'Rossiya': ['RU'], 'Ryanair': ['IE'],
  'SAS': ['SE', [['Star Alliance', '', '2024-08-31'], ['SkyTeam', '2024-09-01', '']]], 'Satena': ['CO'], 'Searca': ['CO'], 'Scoot': ['SG'],
  'Singapore Airlines': ['SG', 'Star Alliance'], 'SriLankan Airlines': ['LK', 'oneworld'], 'Swiss': ['CH', 'Star Alliance'], 'TAP': ['PT', 'Star Alliance'],
  'Thai Airways': ['TH', 'Star Alliance'], 'Titan Airways': ['GB'], 'Transavia': ['NL'], 'United Airlines': ['US', 'Star Alliance'],
  'Vietnam Airlines': ['VN', 'SkyTeam'], 'Viva Colombia': ['CO'], 'ITA Airways': ['IT', [['SkyTeam', '', '2025-04-30'], ['Star Alliance', '2026-04-01', '']]], 'Vueling': ['ES'], 'Cercle Aérien Peugeot': ['FR'], 'Scandinavian Airlines': ['SE', 'SkyTeam']
};
function allianceOf(airline, day) {
  const a = AIRLINE_INFO[airline]?.[1];
  if (!a) return '';
  if (typeof a === 'string') return a;
  const hit = a.find(([, from, to]) => (!from || day >= from) && (!to || day <= to));
  return hit ? hit[0] : '';
}
// Highest and lowest airports with scheduled flights and an IATA code (OurAirports list, September 2025)
const EXT_ELEV = { high: { code: 'DCY', city: 'Daocheng Yading, China', m: 4411 }, low: { code: 'GUW', city: 'Atyrau, Kazakhstan', m: -22 } };
// Flag carriers: the national airline of one or more countries (SAS for Denmark, Norway and Sweden)
const FLAG_CARRIER = {
  'Aer Lingus': ['IE'], 'Air Algerie': ['DZ'], 'Air Canada': ['CA'], 'Air France': ['FR'], 'Air New Zealand': ['NZ'], 'Alitalia': ['IT'], 'ITA Airways': ['IT'],
  'Avianca': ['CO'], 'Copa Airlines': ['PA'], 'Egypt Air': ['EG'], 'Emirates': ['AE'], 'Finnair': ['FI'], 'Garuda Indonesia': ['ID'], 'Iberia': ['ES'],
  'KLM': ['NL'], 'LATAM': ['CL'], 'LOT': ['PL'], 'Lufthansa': ['DE'], 'Malaysian Airlines': ['MY'], 'Qatar Airways': ['QA'], 'SAS': ['DK', 'NO', 'SE'],
  'Singapore Airlines': ['SG'], 'SriLankan Airlines': ['LK'], 'Swiss': ['CH'], 'TAP': ['PT'], 'Thai Airways': ['TH'], 'Vietnam Airlines': ['VN'],
  'Royal Air Maroc': ['MA'], 'Tunisair': ['TN'], 'Turkish Airlines': ['TR'], 'British Airways': ['GB'], 'Aeroflot': ['RU'], 'Icelandair': ['IS'],
  'Air India': ['IN'], 'Japan Airlines': ['JP'], 'Korean Air': ['KR'], 'Qantas': ['AU'], 'Air China': ['CN'], 'Ethiopian Airlines': ['ET'],
  'Kenya Airways': ['KE'], 'South African Airways': ['ZA'], 'Aeromexico': ['MX'], 'Aerolíneas Argentinas': ['AR'], 'Air Seychelles': ['SC'],
  'Air Mauritius': ['MU'], 'Fiji Airways': ['FJ'], 'Philippine Airlines': ['PH'], 'Saudia': ['SA'], 'Oman Air': ['OM'], 'Gulf Air': ['BH'],
  'Royal Jordanian': ['JO'], 'Middle East Airlines': ['LB'], 'El Al': ['IL'], 'Air Serbia': ['RS'], 'Croatia Airlines': ['HR'], 'airBaltic': ['LV'],
  'Luxair': ['LU'], 'Austrian Airlines': ['AT'], 'Brussels Airlines': ['BE'], 'Aegean Airlines': ['GR'], 'Air Malta': ['MT'], 'TAROM': ['RO'],
  'Air Tahiti Nui': ['PF'], 'Air Senegal': ['SN'], 'Air Côte d\'Ivoire': ['CI'], 'Cathay Pacific': ['HK'], 'Lao Airlines': ['LA'], 'Cambodia Angkor Air': ['KH']
};
// The 10 busiest airports in the world by passengers, ACI World 2024 ranking (published in 2025)
const GIANT_AIRPORTS = [['ATL', 'Atlanta'], ['DXB', 'Dubai'], ['DFW', 'Dallas-Fort Worth'], ['HND', 'Tokyo Haneda'], ['LHR', 'London Heathrow'],
  ['DEN', 'Denver'], ['IST', 'Istanbul'], ['ORD', 'Chicago O\'Hare'], ['DEL', 'New Delhi'], ['PVG', 'Shanghai Pudong']];
// Capital city of each country (English names, as in the airport list); several when a country has more than one
const CAPITAL_OF = Object.fromEntries(('AD:Andorra|AE:Abu Dhabi|AF:Kabul|AG:Saint John|AL:Tirana|AM:Yerevan|AO:Luanda|AR:Buenos Aires|AT:Vienna|AU:Canberra|AZ:Baku|'
  + 'BA:Sarajevo|BB:Bridgetown|BD:Dhaka|BE:Brussels|BF:Ouagadougou|BG:Sofia|BH:Manama|BI:Gitega;Bujumbura|BJ:Porto-Novo;Cotonou|BN:Bandar Seri Begawan|BO:La Paz;Sucre|'
  + 'BR:Brasília;Brasilia|BS:Nassau|BT:Thimphu;Paro|BW:Gaborone|BY:Minsk|BZ:Belmopan;Belize City|CA:Ottawa|CD:Kinshasa|CF:Bangui|CG:Brazzaville|CH:Bern|CI:Yamoussoukro|'
  + 'CL:Santiago|CM:Yaoundé;Yaounde|CN:Beijing|CO:Bogotá;Bogota|CR:San José;San Jose|CU:Havana|CV:Praia|CY:Nicosia;Larnaca|CZ:Prague|DE:Berlin|DJ:Djibouti|DK:Copenhagen|'
  + 'DM:Roseau|DO:Santo Domingo|DZ:Algiers|EC:Quito|EE:Tallinn|EG:Cairo|ER:Asmara|ES:Madrid|ET:Addis Ababa|FI:Helsinki|FJ:Suva;Nadi|FM:Palikir|FR:Paris|GA:Libreville|'
  + 'GB:London|GD:St. George\'s;Saint George\'s|GE:Tbilisi|GH:Accra|GM:Banjul|GN:Conakry|GQ:Malabo|GR:Athens|GT:Guatemala City|GW:Bissau|GY:Georgetown|HN:Tegucigalpa|'
  + 'HR:Zagreb|HT:Port-au-Prince|HU:Budapest|ID:Jakarta|IE:Dublin|IL:Jerusalem;Tel Aviv|IN:New Delhi;Delhi|IQ:Baghdad|IR:Tehran|IS:Reykjavík;Reykjavik|IT:Rome|JM:Kingston|'
  + 'JO:Amman|JP:Tokyo|KE:Nairobi|KG:Bishkek|KH:Phnom Penh|KI:Tarawa|KM:Moroni|KN:Basseterre|KP:Pyongyang|KR:Seoul|KW:Kuwait City|KZ:Astana|LA:Vientiane|LB:Beirut|'
  + 'LC:Castries|LI:Vaduz|LK:Sri Jayawardenepura Kotte;Colombo|LR:Monrovia|LS:Maseru|LT:Vilnius|LU:Luxembourg|LV:Riga|LY:Tripoli|MA:Rabat|MC:Monaco|MD:Chișinău;Chisinau|'
  + 'ME:Podgorica|MG:Antananarivo|MH:Majuro|MK:Skopje|ML:Bamako|MM:Naypyidaw;Nay Pyi Taw|MN:Ulaanbaatar;Ulan Bator|MR:Nouakchott|MT:Valletta;Luqa|MU:Port Louis|'
  + 'MV:Malé;Male|MW:Lilongwe|MX:Mexico City|MY:Kuala Lumpur|MZ:Maputo|NA:Windhoek|NE:Niamey|NG:Abuja|NI:Managua|NL:Amsterdam|NO:Oslo|NP:Kathmandu|NR:Yaren|NZ:Wellington|'
  + 'OM:Muscat|PA:Panama City|PE:Lima|PG:Port Moresby|PH:Manila|PK:Islamabad|PL:Warsaw|PT:Lisbon|PW:Ngerulmud;Koror|PY:Asunción;Asuncion|QA:Doha|RO:Bucharest|'
  + 'RS:Belgrade|RU:Moscow|RW:Kigali|SA:Riyadh|SB:Honiara|SC:Victoria;Mahé|SD:Khartoum|SE:Stockholm|SG:Singapore|SI:Ljubljana|SK:Bratislava|SL:Freetown|SM:San Marino|'
  + 'SN:Dakar|SO:Mogadishu|SR:Paramaribo|SS:Juba|ST:São Tomé;Sao Tome|SV:San Salvador|SY:Damascus|SZ:Mbabane;Lobamba;Manzini|TD:N\'Djamena|TG:Lomé;Lome|TH:Bangkok|'
  + 'TJ:Dushanbe|TL:Dili|TM:Ashgabat|TN:Tunis|TO:Nuku\'alofa|TR:Ankara|TT:Port of Spain|TV:Funafuti|TW:Taipei|TZ:Dodoma;Dar es Salaam|UA:Kyiv;Kiev|UG:Kampala;Entebbe|'
  + 'US:Washington|UY:Montevideo|UZ:Tashkent|VA:Vatican City|VC:Kingstown|VE:Caracas|VN:Hanoi|VU:Port Vila|WS:Apia|YE:Sana\'a;Sanaa|ZA:Pretoria;Cape Town;Bloemfontein|'
  + 'ZM:Lusaka|ZW:Harare').split('|').map(x => { const [cc, names] = x.split(':'); return [cc, names.replace(/;/g, '|')]; }));
// Aircraft collections: the current ranges of the big makers, four-engine jets, types near retirement, propellers, light aircraft
const AC_RANGES = [
  { k: 'airbus', name: 'Airbus range', items: [['A220', /A220|BCS[13]|CS[13]00/], ['A320 family', /A31[89]|A32[01]/], ['A330', /A33\d/], ['A340', /A34\d/], ['A350', /A35\d/], ['A380', /A38\d/]] },
  { k: 'boeing', name: 'Boeing range', items: [['737', /\b737/], ['747', /\b747/], ['757', /\b757/], ['767', /\b767/], ['777', /\b777/], ['787', /\b787/]] },
  { k: 'ejet', name: 'Embraer E-Jet range', items: [['E170', /E-?170/], ['E175', /E-?175(?!-?E2)/], ['E190', /E-?190(?!-?E2)/], ['E195', /E-?195(?!-?E2)/], ['E2', /E-?1[79]5?-?E2|E-?190-?E2/]] }
];
const AC_FOUR = [['A340', /A34\d/], ['A380', /A38\d/], ['747', /\b747/]];
const AC_RETIRING = [['A318', /A318/], ['A340', /A34\d/], ['757', /\b757/], ['A380', /A38\d/], ['747', /\b747/], ['A300/A310', /A30\d|A310/],
  ['MD-80', /MD-?8\d/], ['737 Classic', /737-[345]00/], ['Fokker', /Fokker/i], ['Avro RJ', /Avro|RJ[0-9]{2,3}|BAe 146/i], ['CRJ', /CRJ/]];
const AC_PROP = /ATR|Dash|DHC|Q[234]00|Saab 340|Saab 2000|Fokker 50|Twin Otter|Jetstream|Islander|Beech|Caravan|GA8|Airvan|Dornier 228|Let 410|L-?410|Twin Otter|Dash ?8/i;
const AC_LIGHT = /DA-?20|DA-?40|Cessna 1\d\d|Robin|DR ?400|Piper|Katana|Tecnam|Cirrus SR|Diamond Aircraft/i;

const flightKey = f => f.memory ? `m${f.ti}.${f.li}` : f.id;
const pgLabel = f => `${f.from} → ${f.to}`;
// Flights one by one in time order (dated and remembered); remembered ones keep their trip order
function orderedFlights() {
  const when = f => (f.sortDate || f.date) + (f.departureTime || f.schedDep || '');
  return [...flights, ...allMemFlights()].sort((a, b) => when(a).localeCompare(when(b)));
}

function progression() {
  const hist = hasHistory();
  const T = logTotals(), legs = T.legs;
  const ordered = orderedFlights();
  const until = historyUntil || '9999-12-31';
  // Excel flights without a date: unknown place in time. They count first in the running totals (most are old),
  // and any milestone that depends on them is marked approximate (≈).
  const one = {};
  ordered.forEach(f => { const k = routeKey(f.from, f.to); one[k] = (one[k] || 0) + 1; });
  const loose = hist ? legs.map(l => ({ l, n: Math.max(0, l.n - (one[l.key] || 0)) })).filter(x => x.n > 0) : [];
  const nLoose = loose.reduce((s, x) => s + x.n, 0);
  const approxOf = f => !!(f && hist && (f.memory || (nLoose > 0 && (f.sortDate || f.date) <= until)));
  const minOf = f => f.durationMin || estFlightMin(f.distKm || 0);
  const visitedCC = new Set(countryInfo().visited.map(r => r.cc));
  const contOf = cc => CONTINENT_OF[cc] || '';

  // ── Current values ──
  const minutes = routes.reduce((s, r) => s + r.count * estFlightMin(r.distKm), 0) + flights.reduce((s, f) => s + minOf(f), 0);
  const aps = usedAirportsAll();
  const inhabited = ct => !!ct && ct !== 'Antarctica';
  const conts = new Set([...visitedCC].map(contOf).filter(inhabited));
  const value = {
    flights: T.n, km: Math.round(T.km), hours: Math.round(minutes / 60),
    long: legs.reduce((s, l) => s + (l.km >= LONG_HAUL_KM ? l.n : 0), 0),
    airports: aps.length, countries: visitedCC.size, continents: conts.size
  };

  // ── Running totals, to find the flight that crossed each step ──
  const badges = new Map();   // flight key -> [{ icon, title, sub, approx, medal }]
  const addBadge = (f, b) => { if (!f) return; const k = flightKey(f); (badges.get(k) || badges.set(k, []).get(k)).push(b); };
  const run = { flights: 0, km: 0, hours: 0, long: 0, airports: new Set(), countries: new Set(), continents: new Set() };
  loose.forEach(({ l, n }) => {
    run.flights += n; run.km += n * l.km; run.hours += n * estFlightMin(l.km) / 60; if (l.km >= LONG_HAUL_KM) run.long += n;
    [l.a, l.b].forEach(c => { if (AIRPORTS[c]) run.airports.add(c); const cc = AIRPORTS[c]?.country; if (visitedCC.has(cc)) { run.countries.add(cc); if (inhabited(contOf(cc))) run.continents.add(contOf(cc)); } });
  });
  const crossed = {};   // family -> [flight crossing step i]
  const DIST_MARKS = [[40075, '🌍', 'Once around the Earth', '1 lap'], [200375, '🌍', 'Five times around the Earth', '5 laps'], [384400, '🌕', 'Earth to Moon distance', 'Moon'],
    [400750, '🌍', 'Ten times around the Earth', '10 laps'], [768800, '🌕', 'Round trip to the Moon', 'Moon R/T'], [1000000, '💫', 'One million km', '1 M km'],
    [2 * 384400 * 1.5, '🌕', 'Three times the distance to the Moon', '3 × Moon'], [2000000, '💫', 'Two million km', '2 M km']];
  const distHit = [];
  const val = () => ({ flights: run.flights, km: run.km, hours: run.hours, long: run.long, airports: run.airports.size, countries: run.countries.size, continents: run.continents.size });
  PG_FAMILIES.forEach(F => { crossed[F.k] = F.steps.map(s => (val()[F.k] >= s ? null : undefined)); });   // null: already reached by undated flights
  ordered.forEach(f => {
    const before = run.km;
    run.flights++; run.km += f.distKm || 0; run.hours += minOf(f) / 60; if ((f.distKm || 0) >= LONG_HAUL_KM) run.long++;
    [f.from, f.to].forEach(c => { if (AIRPORTS[c]) run.airports.add(c); const cc = AIRPORTS[c]?.country; if (visitedCC.has(cc)) { run.countries.add(cc); if (inhabited(contOf(cc))) run.continents.add(contOf(cc)); } });
    const v = val();
    PG_FAMILIES.forEach(F => F.steps.forEach((s, i) => { if (crossed[F.k][i] === undefined && v[F.k] >= s) crossed[F.k][i] = f; }));
    DIST_MARKS.forEach(([m, icon, title]) => { if (before < m && run.km >= m) distHit.push({ m, icon, title, f }); });
  });

  // ── Levels ──
  const fams = PG_FAMILIES.map(F => {
    const v = value[F.k];
    const level = F.steps.filter(s => v >= s).length;   // 0 to 5
    const next = F.steps[level];
    const prev = level ? F.steps[level - 1] : 0;
    F.steps.forEach((s, i) => {
      const f = crossed[F.k][i];
      if (i < level && f) addBadge(f, { icon: MEDALS[i].icon, title: `${F.name}: ${MEDALS[i].name}`, sub: `${F.fmt(s)} reached with this flight`, approx: approxOf(f), medal: MEDALS[i].k, fam: F.k });
    });
    return { ...F, v, level, next, prev, pct: next ? Math.max(0, Math.min(1, (v - prev) / (next - prev))) : 1, left: next ? next - v : 0, crossed: crossed[F.k] };
  });
  const points = fams.reduce((s, F) => s + F.level, 0);
  // With the way already made toward each next level: moves a little with every flight
  const fracPoints = fams.reduce((s, F) => s + F.level + (F.next ? F.pct : 0), 0);
  const rankIdx = PG_RANKS.filter(([p]) => points >= p).length - 1;

  // ── Legend of the four corners: the four extreme airports of the world, and an airport for every letter ──
  const apSet = new Set(aps);
  const coins = ['n', 's', 'e', 'w'].map(k => ({ k, code: EXT_MAX[k].code, city: EXT_MAX[k].city, done: apSet.has(EXT_MAX[k].code) }));
  const letters = new Set(aps.filter(c => /^[A-Z]{3}$/.test(c)).map(c => c[0]));
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map(L => ({ L, done: letters.has(L) }));
  // Its own card, five levels in order (the alphabet first, then the corners); not counted in the 35 points of the rank
  const coinN = coins.filter(c => c.done).length, nL = letters.size;
  // Antarctica: by plane or by sea (a country marked "without a plane" in the passport counts)
  const antarctica = [...visitedCC].some(cc => contOf(cc) === 'Antarctica') || aps.some(c => contOf(AIRPORTS[c]?.country) === 'Antarctica');
  const roseOk = [nL >= 20, nL >= 26, coinN >= 2, coinN >= 4, antarctica];
  let roseLevel = 0;
  while (roseLevel < 5 && roseOk[roseLevel]) roseLevel++;
  const rose = {
    k: 'rose', icon: '🧭', name: PG_ULTIMATE, steps: ['20 letters', '26 letters', '2 corners of the world', 'all 4 corners of the world', 'Antarctica'], fmt: x => x,
    level: roseLevel, letters: nL, coinN, coins, alphabet, antarctica,
    pct: [nL / 20, (nL - 20) / 6, coinN / 2, (coinN - 2) / 2, antarctica ? 1 : 0, 1].map(v => Math.max(0, Math.min(1, v)))[roseLevel]
  };
  const ultimate = rankIdx === PG_RANKS.length - 1 && roseLevel === 5;

  // ── Achievements ──
  // Most of them come in series ("tracks"): tiers of one count (flights, airports, a shuttle…) or the items of a collection
  // (a range of aircraft, the alliances…). The others are single cards (firsts, remarkable flights, records).
  const trophies = [], locked = [], tracks = [];
  const T_n = T.n, T_km = T.km;
  // Undated imported flights are short ones: they cannot change a first or a record. Only a remembered
  // flight (its day unknown) makes those approximate; milestones, counts and shuttles pass approxOf explicitly.
  const trophy = (group, icon, title, sub, f, approx = !!(hist && f?.memory)) => {
    const t = { group, icon, title, sub, f, approx };
    trophies.push(t);
    if (f) addBadge(f, { icon, title, sub, approx });
    return t;
  };
  const when = f => (f ? f.date || f.sortDate || '' : '');
  // A track: tiers in order; each reached tier is also an achievement (title), with the flight that reached it
  const newTrack = (group, icon, name, desc) => { const T = { group, icon, name, desc, tiers: [], value: '' }; tracks.push(T); return T; };
  const reached = (T, label, title, sub, f, approx, n) => { const t = trophy(T.group, T.icon, title, sub, f, approx); t.track = T; T.tiers.push({ label, done: true, t, n }); };
  const ahead = (T, label, sub, n) => T.tiers.push({ label, done: false, sub, n });
  // A count reached step by step over the flights (in time order, the undated Excel flights first)
  const countTrack = (T, steps, value, crossings, titleOf, subOf, approxFn = approxOf) => {
    T.value = value;
    steps.forEach((n, i) => {
      if (value >= n) reached(T, fmtInt(n), titleOf(n), subOf(n), crossings[i] || null, approxFn(crossings[i]), n);
      else ahead(T, fmtInt(n), `${fmtInt(n - value)} to go`, n);
    });
  };
  const crossingsOf = (steps, start, list, inc) => {   // the flight where a running count reaches each step
    const out = steps.map(() => null);
    let v = start;
    list.forEach(f => { const before = v; v += inc(f); steps.forEach((n, i) => { if (!out[i] && before < n && v >= n) out[i] = f; }); });
    return out;
  };
  const lat = c => AIRPORTS[c]?.lat ?? 0, lon = c => AIRPORTS[c]?.lon ?? 0;

  // ── Milestones: the big numbers ──
  {
    const T = newTrack('Milestones', '✈️', 'Number of flights', 'the 1st, then every 50 flights');
    const anchors = Object.fromEntries((milestones || []).map(m => [m.n, flights.find(f => f.id === m.id)]).filter(([, f]) => f));
    const NS = [1, 50, 100, 150, 200, 250, 300, 350, 400, 450, 500, 600, 700, 800, 900, 1000];
    NS.filter((n, i) => n <= T_n || NS[i - 1] <= T_n || i === 0).forEach(n => {
      if (n > T_n) { ahead(T, n === 1 ? '1st' : ordinal(n), `${plural(n - T_n, 'flight', 'flights')} to go`, n); return; }
      if (n === 1) { if (ordered[0]) reached(T, '1st', 'First flight', 'the very first in the logbook', ordered[0], false); return; }
      if (anchors[n]) { reached(T, ordinal(n), `${ordinal(n)} flight`, 'counted by hand', anchors[n], false); return; }
      const f = ordered[n - 1 - nLoose];
      reached(T, ordinal(n), `${ordinal(n)} flight`, nLoose && approxOf(f) ? `give or take a few flights (${plural(nLoose, 'flight', 'flights')} without a date)` : 'in logbook order', f || null, approxOf(f));
    });
    T.value = `${fmtInt(T_n)} flights`;
  }
  {
    const T = newTrack('Milestones', '🌍', 'Distance', 'from the Earth to the Moon');
    DIST_MARKS.forEach(([m, icon, title, short]) => {
      const hit = distHit.find(x => x.m === m);
      if (T_km >= m) reached(T, short, title, `${fmtInt(m)} km in total`, hit?.f || null, approxOf(hit?.f), m);
      else ahead(T, short, `${fmtInt(m - T_km)} km to go`, m);
    });
    T.value = `${fmtInt(T_km)} km`;
  }
  {
    const T = newTrack('Milestones', '🛬', 'Airports', 'each new airport in the logbook');
    const steps = [25, 50, 75, 100, 150, 200, 250];
    const seen = new Set(), looseAps = new Set();
    loose.forEach(({ l }) => [l.a, l.b].forEach(c => { if (AIRPORTS[c]) looseAps.add(c); }));
    looseAps.forEach(c => seen.add(c));
    const cross = crossingsOf(steps, seen.size, ordered, f => [f.from, f.to].filter(c => AIRPORTS[c] && !seen.has(c) && seen.add(c)).length);
    countTrack(T, steps, aps.length, cross, n => `${ordinal(n)} airport`, () => 'an airport never seen before');
    T.value = `${fmtInt(aps.length)} airports`;
  }

  // ── Geography: where the wheels touched ──
  {
    const T = newTrack('Geography', '🏙', 'The giants', 'the 10 busiest airports in the world (ACI, 2024)');
    T.items = true;
    GIANT_AIRPORTS.forEach(([code, name]) => {
      const f = ordered.find(x => x.from === code || x.to === code);
      if (f) reached(T, code, `Giant: ${name}`, `${code}, one of the 10 busiest airports in the world`, f); else ahead(T, code, name);
    });
    T.value = `${T.tiers.filter(x => x.done).length} of ${GIANT_AIRPORTS.length}`;
  }
  {
    const T = newTrack('Geography', '🏛', 'Capitals', 'the airports of a capital city');
    const isCap = c => { const cc = AIRPORTS[c]?.country, cap = CAPITAL_OF[cc]; return !!cap && cap.split('|').some(x => norm(city(c)).startsWith(norm(x))); };
    const caps = new Set();
    const cross = crossingsOf([10, 25, 50, 75], 0, ordered, f => [f.from, f.to].filter(c => isCap(c) && !caps.has(city(c)) && caps.add(city(c))).length);
    aps.filter(isCap).forEach(c => caps.add(city(c)));
    countTrack(T, [10, 25, 50, 75], caps.size, cross, n => `${n} capitals`, n => `${n} different capitals`);
    T.value = `${caps.size} capitals`;
  }
  {
    const T = newTrack('Geography', '🏠', 'My airport', 'flights through the airport of the city where you live');
    const homeCity = d => { const h = [...homes].reverse().find(x => x.from <= d) || homes[0]; return h ? city(h.airport) : city(homeAirport()); };
    const isHome = f => { const hc = homeCity(when(f).replace(/-99$/, '-15')); return city(f.from) === hc || city(f.to) === hc; };
    const steps = [50, 100, 250, 500];
    const cross = crossingsOf(steps, 0, ordered, f => (isHome(f) ? 1 : 0));
    const v = ordered.filter(isHome).length;
    countTrack(T, steps, v, cross, n => `${n} flights through home`, n => `${n} flights leaving from or arriving at your home`);
    T.value = `${fmtInt(v)} flights`;
  }
  {
    // Altitude: the highest airport reached, toward the highest airport with scheduled flights in the world
    const T = newTrack('Geography', '⛰', 'Altitude', `the highest airport where you landed or took off; world record: ${EXT_ELEV.high.city}, ${fmtInt(EXT_ELEV.high.m)} m`);
    const el = c => AIRPORTS[c]?.elev;
    const top = f => Math.max(...[f.from, f.to].map(c => el(c) ?? -1e9));
    const steps = [500, 1000, 1500, 2000, 2500, 3000, 3500, 4000];
    let best = -1e9; const cross = steps.map(() => null);
    ordered.forEach(f => { const h = top(f); steps.forEach((n, i) => { if (!cross[i] && best < n && h >= n) cross[i] = f; }); best = Math.max(best, h); });
    const v = Math.max(...aps.map(c => el(c) ?? -1e9));
    if (Number.isFinite(v) && v > -1e8) {
      steps.forEach((n, i) => { if (v >= n) reached(T, `${fmtInt(n)} m`, `Above ${fmtInt(n)} m altitude`, 'an airport at least this high', cross[i], !!cross[i]?.memory); else ahead(T, `${fmtInt(n)} m`, `${fmtInt(n - v)} m to go`); });
      T.value = `${fmtInt(v)} m, ${Math.round(v / EXT_ELEV.high.m * 100)}% of the record`;
    }
  }
  {
    const T = newTrack('Geography', '🧭', 'Hemispheres and great lines', 'the four hemispheres, the equator, the tropics and the date line');
    T.items = true;
    const cross = (a, b, v) => (lat(a) - v) * (lat(b) - v) < 0;
    [['North', f => lat(f.from) > 0 || lat(f.to) > 0], ['South', f => lat(f.from) < 0 || lat(f.to) < 0], ['East', f => lon(f.from) > 0 || lon(f.to) > 0],
     ['West', f => lon(f.from) < 0 || lon(f.to) < 0], ['Equator', f => cross(f.from, f.to, 0)], ['Tropic of Cancer', f => cross(f.from, f.to, 23.44)],
     ['Tropic of Capricorn', f => cross(f.from, f.to, -23.44)], ['Date line', f => Math.abs(lon(f.from) - lon(f.to)) > 180]]
      .forEach(([label, test]) => { const f = ordered.find(test); if (f) reached(T, label, label === 'Equator' ? 'Crossing the equator' : label === 'Date line' ? 'International date line' : `Hemisphere or line: ${label}`, 'the first time', f); else ahead(T, label, 'not yet'); });
    T.value = `${T.tiers.filter(x => x.done).length} of 8`;
  }
  {
    const T = newTrack('Geography', '🗺', 'Continents', 'the first flight on each continent');
    T.items = true;
    const firstC = {};
    ordered.forEach(f => [f.from, f.to].forEach(c => { const ct = contOf(AIRPORTS[c]?.country); if (ct && !firstC[ct]) firstC[ct] = f; }));
    ['Europe', 'Asia', 'Africa', 'North America', 'South America', 'Oceania'].forEach(ct => {
      if (firstC[ct]) reached(T, ct, `First flight: ${ct}`, 'the first flight on this continent', firstC[ct]); else ahead(T, ct, 'not yet');
    });
    T.value = `${Object.keys(firstC).filter(inhabited).length} of 6`;
  }

  // ── Firsts ──
  const firstOf = (test, icon, title, sub) => { const f = ordered.find(test); if (f) trophy('Firsts', icon, title, sub, f); else locked.push({ group: 'Firsts', icon, title, sub, pct: 0 }); };
  firstOf(f => (f.distKm || 0) >= LONG_HAUL_KM, '🌙', 'First long-haul flight', `${fmtInt(LONG_HAUL_KM)} km or more`);
  firstOf(f => (f.distKm || 0) >= 10000, '🚀', 'Over 10,000 km', 'the first flight this long');
  firstOf(f => (f.distKm || 0) >= 12000, '🛰', 'Ultra long-haul', '12,000 km or more in one go');
  firstOf(f => /A34\d|A38\d|\b747/.test(f.aircraftType || ''), '✈️', 'First four-engine jet', 'an aircraft with four engines');
  firstOf(f => AC_LIGHT.test(f.aircraftType || ''), '🛩', 'Small plane', 'a light aircraft');
  firstOf(f => AC_PROP.test(f.aircraftType || ''), '🌀', 'Propellers', 'a propeller airliner');
  {
    const T = newTrack('Firsts', '🛫', 'Aircraft firsts', 'the first flight on each major airliner type');
    T.items = true;
    [['747', /\b747/], ['A380', /A38\d/], ['A350', /A35\d/], ['787', /\b787/], ['777', /\b777/], ['A340', /A34\d/], ['A330', /A33\d/], ['767', /\b767/],
     ['757', /\b757/], ['737', /\b737/], ['727', /\b727/], ['A320', /A31[89]|A32[01]/], ['A220', /A220|BCS[13]|CS[13]00/], ['MD-80', /MD-?8\d|MD-?90|\bMD-?8\b/],
     ['DC-9', /DC-?9/], ['E-Jet', /E-?1[79]\d/], ['ATR', /ATR/]].forEach(([label, re]) => {
      const f = ordered.find(x => re.test(x.aircraftType || ''));
      if (f) reached(T, label, `First ${label}`, 'the first time on this aircraft type', f); else ahead(T, label, 'not yet');
    });
    T.value = `${T.tiers.filter(x => x.done).length} of ${T.tiers.length}`;
  }

  // ── Remarkable flights (written in the data): one card per story, even when it took two flights ──
  const seenStory = new Set();
  ordered.filter(f => f.historic).forEach(f => { if (!seenStory.has(f.historic)) { seenStory.add(f.historic); trophy('Remarkable flights', '⭐', f.historic, 'a flight like no other', f, false); } });

  // ── Records ──
  const real = ordered.filter(f => f.from !== f.to && (f.distKm || 0) > 0);
  if (real.length) {
    const far = real.reduce((a, b) => (b.distKm > a.distKm ? b : a)), near = real.reduce((a, b) => (b.distKm < a.distKm ? b : a));
    trophy('Records', '📏', 'Longest', `${fmtInt(far.distKm)} km`, far);
    trophy('Records', '🤏', 'Shortest', `${fmtInt(near.distKm)} km`, near);
    const north = ordered.reduce((a, b) => (Math.max(lat(b.from), lat(b.to)) > Math.max(lat(a.from), lat(a.to)) ? b : a));
    const south = ordered.reduce((a, b) => (Math.min(lat(b.from), lat(b.to)) < Math.min(lat(a.from), lat(a.to)) ? b : a));
    const nc = lat(north.from) > lat(north.to) ? north.from : north.to, sc = lat(south.from) < lat(south.to) ? south.from : south.to;
    trophy('Records', '⬆️', 'Furthest north', `${city(nc)}, ${Math.abs(lat(nc)).toFixed(1)}° N`, north);
    trophy('Records', '⬇️', 'Furthest south', `${city(sc)}, ${Math.abs(lat(sc)).toFixed(1)}° ${lat(sc) < 0 ? 'S' : 'N'}`, south);
    // Highest and lowest airports, compared with the world records
    const el = c => AIRPORTS[c]?.elev;
    const withEl = ordered.filter(f => Number.isFinite(el(f.from)) || Number.isFinite(el(f.to)));
    if (withEl.length) {
      const hiOf = f => Math.max(...[f.from, f.to].map(c => el(c) ?? -1e9)), loOf = f => Math.min(...[f.from, f.to].map(c => el(c) ?? 1e9));
      const hf = withEl.reduce((a, b) => (hiOf(b) > hiOf(a) ? b : a)), lf = withEl.reduce((a, b) => (loOf(b) < loOf(a) ? b : a));
      const hc = el(hf.from) >= (el(hf.to) ?? -1e9) ? hf.from : hf.to, lc = (el(lf.from) ?? 1e9) <= (el(lf.to) ?? 1e9) ? lf.from : lf.to;
      trophy('Records', '🏔', 'Highest', `${city(hc)}, ${fmtInt(el(hc))} m · world record: ${EXT_ELEV.high.city} (${EXT_ELEV.high.code}), ${fmtInt(EXT_ELEV.high.m)} m`, hf);
      trophy('Records', '🏖', 'Lowest', `${city(lc)}, ${el(lc) < 0 ? '' : ''}${fmtInt(el(lc))} m${el(lc) < 0 ? ', below sea level' : ''} · world record: ${EXT_ELEV.low.city} (${EXT_ELEV.low.code}), ${EXT_ELEV.low.m} m`, lf);
    }
  }
  firstOf(f => [f.from, f.to].some(c => AIRPORTS[c]?.elev < 0), '🌊', 'Below sea level', 'an airport lower than the sea');

  // ── Aircraft: collections ──
  const types = ordered.filter(f => f.aircraftType);
  const firstType = re => types.find(f => re.test(f.aircraftType));
  const collections = [];
  const latest = list => list.slice().sort((a, b) => when(a).localeCompare(when(b))).pop();
  const collect = (group, icon, name, items, needed, sub) => {
    const T = newTrack(group, icon, name, sub);
    T.items = true;
    const got = items.map(([label, x]) => ({ label, f: x instanceof RegExp ? firstType(x) : x }));
    got.forEach(g => (g.f ? T.tiers.push({ label: g.label, done: true, f: g.f }) : ahead(T, g.label, 'not yet')));
    const have = got.filter(g => g.f);
    const done = have.length >= needed;
    collections.push({ group, icon, name, sub, have: have.length, needed, total: items.length, missing: got.filter(g => !g.f).map(g => g.label), done });
    if (done) { const t = trophy(group, icon, name, sub, have.map(g => g.f).sort((a, b) => when(a).localeCompare(when(b)))[needed - 1]); t.track = T; T.complete = t; }
    T.value = needed < items.length ? `${have.length} of ${items.length}, goal ${needed}` : `${have.length} of ${needed}`;
  };
  AC_RANGES.forEach(R => collect('Aircraft', '🧩', R.name, R.items, R.items.length, 'the whole current range'));
  collect('Aircraft', '✈️', 'Four engines', AC_FOUR, AC_FOUR.length, 'A340, A380 and 747');
  collect('Aircraft', '🕰', 'Before they disappear', AC_RETIRING, 3, 'three types near retirement');
  // The maker: the first word of the type, or two words for the makers whose name has two (McDonnell Douglas, De Havilland)
  const makerOf = t => (t.match(/^(McDonnell Douglas|De Havilland|British Aerospace|Diamond Aircraft)/i)?.[1] || t.split(' ')[0]).replace(/ Aircraft$/i, '');
  const makers = [...new Set(types.map(f => makerOf(f.aircraftType)))];
  {
    const T = newTrack('Aircraft', '🏭', 'Manufacturers', 'aircraft from different manufacturers');
    const seenM = new Set();
    const cross = crossingsOf([3, 5, 7, 9], 0, types, f => { const m = makerOf(f.aircraftType); return seenM.has(m) ? 0 : (seenM.add(m), 1); });
    countTrack(T, [3, 5, 7, 9], makers.length, cross, n => `${n} manufacturers`, () => makers.join(', '), () => false);
    T.value = makers.join(', ');
  }
  {
    const T = newTrack('Aircraft', '🔁', 'Reunions', 'flying the same aircraft again (same registration)');
    const byReg = {};
    types.concat(ordered.filter(f => f.registration && !f.aircraftType)).forEach(f => {
      if (!f.registration || AC_LIGHT.test(f.aircraftType || '')) return;
      (byReg[f.registration] = byReg[f.registration] || []).push(f);
    });
    [[2, 'Reunions', 'twice'], [3, 'Old friends', 'three times'], [5, 'Cabin regular', 'five times']].forEach(([k, title, word]) => {
      const list = Object.values(byReg).filter(l => l.length >= k).map(l => l[k - 1]).sort((a, b) => a.date.localeCompare(b.date));
      if (list.length) reached(T, `${k}×`, title, `the same aircraft ${word} (${list[0].registration})`, list[0]); else ahead(T, `${k}×`, `the same aircraft ${word}`);
    });
    T.value = `${plural(Object.values(byReg).filter(l => l.length >= 2).length, 'aircraft flown again', 'aircraft flown again')}`;
  }

  // ── Airlines ──
  const ally = {}, airCont = {};
  ordered.forEach(f => {
    const a = allianceOf(f.airline, f.date || f.sortDate || '');
    if (a && !ally[a]) ally[a] = f;
    const ct = contOf(AIRLINE_INFO[f.airline]?.[0]);
    if (ct && ct !== 'Antarctica' && !airCont[ct]) airCont[ct] = f;
  });
  collect('Airlines', '🤝', 'Three alliances', ['SkyTeam', 'Star Alliance', 'oneworld'].map(a => [a, ally[a] || null]), 3, 'SkyTeam, Star Alliance and oneworld');
  // Alliances in depth: how many member airlines of each alliance (a member at the time of the flight)
  ['SkyTeam', 'Star Alliance', 'oneworld'].forEach(al => {
    const T = newTrack('Airlines', al === 'SkyTeam' ? '🔵' : al === 'Star Alliance' ? '⭐' : '🟣', al, 'member airlines flown (members at the time of the flight)');
    const seenA = new Set();
    const steps = [3, 5, 10, 15, 20];
    // A brand of the same airline (Air Canada Rouge) counts with its parent
    const own = a => ({ 'Air Canada Rouge': 'Air Canada' })[a] || a;
    const cross = crossingsOf(steps, 0, ordered, f => (allianceOf(f.airline, f.date || f.sortDate || '') === al && !seenA.has(own(f.airline)) ? (seenA.add(own(f.airline)), 1) : 0));
    countTrack(T, steps, seenA.size, cross, n => `${al}: ${n} airlines`, () => [...seenA].join(', '), () => false);
    T.value = seenA.size ? `${seenA.size}: ${[...seenA].join(', ')}` : 'none';
  });
  {
    // Flag carriers: one country counts once, whatever the number of its national airlines
    const T = newTrack('Airlines', '🏳️', 'Flag carriers', 'the flag carrier of a country (SAS counts for three)');
    const seenC = new Set();
    const steps = [5, 10, 20, 30, 40, 50];
    const cross = crossingsOf(steps, 0, ordered, f => (FLAG_CARRIER[f.airline] || []).filter(cc => !seenC.has(cc) && seenC.add(cc)).length);
    countTrack(T, steps, seenC.size, cross, n => `${n} flag carriers`, n => `${n} countries by their flag carrier`, () => false);
    T.value = `${seenC.size} countries`;
  }
  collect('Airlines', '🌐', 'One airline per continent', ['Europe', 'Asia', 'Africa', 'North America', 'South America', 'Oceania'].map(c => [c, airCont[c] || null]), 6, 'six continents, six airlines');

  // ── Shuttles: two cities linked again and again (all their airports together: Paris CDG and Orly) ──
  const SHUTTLE = [10, 25, 50, 100];
  const shuttles = [];
  const cityKey = (a, b) => [city(a), city(b)].sort().join(' ↔ ');
  const pairs = {};
  legs.forEach(l => {
    if (l.a === l.b || city(l.a) === city(l.b)) return;
    const k = cityKey(l.a, l.b);
    const p = pairs[k] = pairs[k] || { k, n: 0, lo: 0 };
    p.n += l.n; p.lo += loose.find(x => x.l.key === l.key)?.n || 0;
  });
  Object.values(pairs).filter(p => p.n >= 5).sort((a, b) => b.n - a.n).forEach(p => {
    const T = newTrack('Shuttles', '🔁', p.k, 'both directions counted together');
    const mine = ordered.filter(f => f.from !== f.to && cityKey(f.from, f.to) === p.k);
    SHUTTLE.forEach(t => {
      if (p.n >= t) { const f = mine[t - 1 - p.lo] || null; reached(T, String(t), `${p.k}: ${t} flights`, p.lo ? `give or take a few flights (${plural(p.lo, 'flight', 'flights')} without a date)` : 'both directions counted together', f, p.lo > 0 || approxOf(f)); }
      else ahead(T, String(t), `${p.n < t ? t - p.n : 0} to go`);
    });
    T.value = `${p.n} flights`;
    const next = SHUTTLE.find(t => t > p.n);
    if (next) shuttles.push({ k: p.k, n: p.n, next });
  });

  // ── Series: the time that passes ──
  const yearOf = f => Number(String(f.date || f.year || '').slice(0, 4)) || 0;
  const thisYear = Number(todayISO().slice(0, 4));
  {
    // Years in a row with at least one flight, up to this year (or last year, if this one has none yet)
    const T = newTrack('Series', '📅', 'Years in a row', 'at least one flight every year, without a break');
    const years = new Set(ordered.map(yearOf).filter(Boolean));
    let end = years.has(thisYear) ? thisYear : thisYear - 1, start = end;
    while (years.has(start - 1)) start--;
    const run = years.has(end) ? end - start + 1 : 0;
    [5, 10, 15, 20, 25, 30, 40].forEach(n => {
      if (run >= n) { const y = start + n - 1; const f = ordered.find(x => yearOf(x) === y); reached(T, `${n} years`, `${n} years in a row`, `from ${start} to ${y}`, f, !!f?.memory); }
      else ahead(T, `${n} years`, `in ${start + n - 1}`);
    });
    T.value = run ? `${run} years, since ${start}` : 'not this year';
  }
  {
    const T = newTrack('Series', '🏆', 'Big year', 'the most flights in a single year');
    // Flights per year. A flight with a day or a year counts in its year. The others are spread over the years they can
    // belong to: a remembered flight over its period ("between 1995 and 2000"), an undated Excel flight over the years when
    // one of its two cities was home (month by month, from the homes). The years get fractions: an estimate.
    const byY = {}, sure = {};
    const addY = (y, w) => { byY[y] = (byY[y] || 0) + w; };
    ordered.forEach(f => {
      if (f.date || /^\d{4}$/.test(String(f.year))) { const y = yearOf(f); addY(y, 1); (sure[y] = sure[y] || []).push(f); return; }
      const r = /(\d{4})\D+(\d{4})/.exec(String(f.year || f.when || ''));
      if (r) { const a = +r[1], b = +r[2]; for (let y = a; y <= b; y++) addY(y, 1 / (b - a + 1)); }
    });
    if (loose.length) {
      const firstY = Math.min(...Object.keys(byY).map(Number)), lastY = Math.min(thisYear, Number((historyUntil || todayISO()).slice(0, 4)));
      const homeAt = d => { const h = [...homes].reverse().find(x => x.from <= d) || homes[0]; return h ? city(h.airport) : city(homeAirport()); };
      loose.forEach(({ l, n }) => {
        const months = {};
        let total = 0;
        for (let y = firstY; y <= lastY; y++) for (let m = 1; m <= 12; m++) {
          const hc = homeAt(`${y}-${String(m).padStart(2, '0')}-15`);
          if (hc === city(l.a) || hc === city(l.b)) { months[y] = (months[y] || 0) + 1; total++; }
        }
        if (total) Object.entries(months).forEach(([y, k]) => addY(+y, n * k / total));
      });
    }
    const years = Object.keys(byY).map(Number).sort((a, b) => a - b);
    const best = years.reduce((m, y) => (byY[y] > (byY[m] || 0) ? y : m), years[0]);
    const est = y => (sure[y]?.length || 0) !== byY[y];
    [10, 20, 30, 40, 50].forEach(n => {
      const y = years.find(x => byY[x] >= n - 0.5);
      // The flight of the tier: the n-th flight of that year when the year's own flights are enough, else only the year
      const f = y && (sure[y] || []).length >= n ? sure[y][n - 1] : null;
      if (y) reached(T, String(n), `${n} flights in a year`, `in ${y}${est(y) ? ', estimate' : ''}`, f, !f || est(y)); else ahead(T, String(n), `your record: ${Math.round(byY[best] || 0)}`);
    });
    T.value = best ? `record: ${est(best) ? '≈ ' : ''}${Math.round(byY[best])} flights in ${best}${byY[thisYear] ? ` · ${thisYear}: ${Math.round(byY[thisYear])}` : ''}` : '';
    T.byYear = byY;
  }
  {
    const T = newTrack('Series', '🗓', 'Twelve months', 'having flown in every month of the year, all years together');
    T.items = true;
    const MO = MONTHS_SHORT;
    const dated2 = ordered.filter(f => f.date);
    MO.forEach((m, i) => { const f = dated2.find(x => +x.date.slice(5, 7) === i + 1); if (f) T.tiers.push({ label: m, done: true, f }); else ahead(T, m, 'not yet'); });
    const doneM = T.tiers.filter(x => x.done);
    if (doneM.length === 12) { const t = trophy('Series', '🗓', 'Twelve months', 'a flight in each of the twelve months', latest(doneM.map(x => x.f))); t.track = T; T.complete = t; }
    T.value = `${doneM.length} of 12`;
  }
  {
    const T = newTrack('Series', '📆', 'Seven days', 'having flown on every day of the week');
    T.items = true;
    const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const dated2 = ordered.filter(f => f.date);
    DAYS.forEach((d, i) => { const f = dated2.find(x => (new Date(x.date + 'T12:00:00Z').getUTCDay() + 6) % 7 === i); if (f) T.tiers.push({ label: d, done: true, f }); else ahead(T, d, 'not yet'); });
    const doneD = T.tiers.filter(x => x.done);
    if (doneD.length === 7) { const t = trophy('Series', '📆', 'Seven days', 'a flight on every day of the week', latest(doneD.map(x => x.f))); t.track = T; T.complete = t; }
    T.value = `${doneD.length} of 7`;
  }
  {
    const T = newTrack('Series', '🌃', 'Night flights', 'takeoff between 22:00 and 05:00, local time');
    const isNight = f => { const t = f.departureTime || f.schedDep; if (!t) return false; const h = +t.slice(0, 2); return h >= 22 || h < 5; };
    const night = ordered.filter(f => f.date && isNight(f));
    const steps = [5, 10, 25, 50, 100];
    countTrack(T, steps, night.length, steps.map(n => night[n - 1] || null), n => `${n} night flights`, () => 'takeoff between 22:00 and 05:00', () => false);
    T.value = `${night.length} night flights`;
  }
  {
    const T = newTrack('Series', '🕰', 'Decades', 'having flown in every decade');
    T.items = true;
    const byD = {};
    ordered.forEach(f => { const y = yearOf(f); if (y && !byD[Math.floor(y / 10) * 10]) byD[Math.floor(y / 10) * 10] = f; });
    const first = Math.min(...Object.keys(byD).map(Number));
    for (let d = first; d <= Math.floor(thisYear / 10) * 10 + 10; d += 10) {
      if (byD[d]) reached(T, `${String(d).slice(2)}s`, `The ${d}s`, `a flight in the ${d}s`, byD[d], !!byD[d].memory); else ahead(T, `${String(d).slice(2)}s`, d > thisYear ? `from ${d}` : 'no flight');
    }
    T.value = `${Object.keys(byD).length} decades`;
  }
  {
    const T = newTrack('Series', '🔀', 'Big trip', 'the most flights in a single trip');
    const trips = [...buildTrips().map(t => t.flights), ...memoryJournalTrips().map(t => t.flights)];
    const best = trips.reduce((m, t) => Math.max(m, t.length), 0);
    [4, 6, 8, 10, 12].forEach(n => {
      const t = trips.filter(x => x.length >= n).sort((a, b) => when(a[n - 1]).localeCompare(when(b[n - 1])))[0];
      if (t) reached(T, String(n), `${n} flights in one trip`, 'in a single trip of the Journal', t[n - 1]); else ahead(T, String(n), `your record: ${best}`);
    });
    T.value = `record: ${plural(best, 'flight', 'flights')}`;
  }

  // How each series is counted, shown when it is opened
  const HOW = {
    'Number of flights': 'Every flight in the logbook counts: dated flights, remembered flights and Excel flights still without a date. One tier at the first flight, then every 50 flights. The flight of a tier is the flight at that position in logbook order; "≈" when flights without a date could move it. The flights you counted yourself (100th, 250th) come before the calculation.',
    'Distance': 'The sum of the distances of all your flights, in a straight line from one airport to the other (the real route is a little longer). The tiers go from once around the Earth (40,075 km) to two million km, passing the distance from the Earth to the Moon (384,400 km).',
    'Airports': 'Each airport where you took off or landed counts once, stopovers included. The flight of a tier is the one that made you discover that airport.',
    'The giants': 'The 10 busiest airports in the world in 2024, according to the ACI World ranking (published in 2025). A stopover is enough.',
    'Capitals': 'An airport that serves the capital of a country. A capital counts once, even with several airports (Paris CDG and Orly). For countries with several capitals (South Africa, Bolivia…), each one counts.',
    'My airport': 'Flights that leave from or arrive at the city where you lived at the time, based on your homes. All the airports of a city count (CDG and Orly).',
    'Altitude': `The altitude of the highest airport where you took off or landed (OurAirports). The world record among airports with scheduled flights: ${EXT_ELEV.high.city} (${EXT_ELEV.high.code}), ${fmtInt(EXT_ELEV.high.m)} m.`,
    'Hemispheres and great lines': 'An airport in each hemisphere (north, south, east, west), and a flight that crosses the equator, each of the two tropics (23.44° north and south) and the international date line (the 180° meridian).',
    'Continents': 'The first flight that touches an airport on each continent. The Canary Islands count for Europe (Spain), Turkey for Asia. Antarctica, with no scheduled flight, is part of the Compass Rose challenge.',
    'Aircraft firsts': 'The first flight on each major airliner type, based on the type noted on the flight. All versions of a type count together (737-800 and 737 MAX for the 737, MD-87 and MD-88 for the MD-80). The types of remembered flights are sometimes only likely.',
    'Airbus range': 'Every Airbus type still built or in common service: A220, A320 family (A318 to A321), A330, A340, A350 and A380.',
    'Boeing range': 'Every common Boeing airliner type: 737, 747, 757, 767, 777 and 787.',
    'Embraer E-Jet range': 'The Embraer E-Jet family: E170, E175, E190, E195, and an E2 version.',
    'Four engines': 'The three four-engine jets still in service: A340, A380 and 747.',
    'Before they disappear': 'Aircraft types near retirement, seen less and less: A318, A340, 757, A380, 747, A300 and A310, MD-80, 737 Classic, Fokker, Avro RJ, CRJ. The achievement needs three of them.',
    'Manufacturers': 'The number of different manufacturers among the aircraft noted on your flights (Airbus, Boeing, Embraer, ATR, Let, Diamond…).',
    'Reunions': 'Flying the same aircraft again, based on its registration, two, three, then five times. Light aircraft from flying lessons do not count.',
    'Three alliances': 'Having flown with at least one airline from each of the three alliances: SkyTeam, Star Alliance and oneworld.',
    'One airline per continent': 'An airline based on each of the six inhabited continents.',
    'Flag carriers': 'The flag carrier of a country (Air France, KLM, Thai…). A country counts once; SAS counts for Denmark, Norway and Sweden.',
    'Years in a row': 'The number of years in a row with at least one flight, up to this year (or last year, if you have not flown yet this year).',
    'Big year': 'The most flights in one calendar year. A dated or remembered flight with its year counts in its year. The others are spread out: a remembered flight over its period ("between 1995 and 2000"), an Excel flight without a date over the years when one of its two cities was your home, month by month, based on your homes. So these years are estimates (≈).',
    'Twelve months': 'Having flown at least once in each of the twelve months, all years together (dated flights).',
    'Seven days': 'Having flown at least once on each day of the week (dated flights).',
    'Night flights': 'A flight that takes off between 22:00 and 05:00, local time, based on the real or scheduled time of the flight.',
    'Decades': 'At least one flight in each decade, from the 1990s onward.',
    'Big trip': 'The number of flights in a single trip of the Journal, from departure to the return home.'
  };
  tracks.forEach(T => {
    T.how = HOW[T.name] || (T.group === 'Shuttles' ? 'All flights between these two cities, in both directions, all airports together (Paris CDG and Orly together). "≈" when Excel flights do not have a date yet.'
      : ['SkyTeam', 'Star Alliance', 'oneworld'].includes(T.name) ? `The different ${T.name} airlines you have flown with, when they were members at the time of the flight (SAS counts for Star Alliance before September 2024, for SkyTeam after). A brand of the same airline counts with it (Air Canada Rouge with Air Canada).` : T.desc);
    T.key = `${T.group}|${T.name}`;
    T.pace = { 'Number of flights': 'flights', 'Distance': 'km', 'Airports': 'airports' }[T.name] || null;
  });

  // ── Next steps, nearest first ──
  const steps = [];
  fams.filter(F => F.next).forEach(F => steps.push({ kind: 'fam', icon: MEDALS[F.level].icon, title: `${F.name}: ${MEDALS[F.level].name}`, text: `${F.fmt(F.v)}, ${MEDALS[F.level].name} at ${F.fmt(F.next)}: ${(F.fmtLeft || F.fmt)(F.left)} to go`, pct: F.pct }));
  collections.filter(c => !c.done).forEach(c => steps.push({ kind: 'col', icon: c.icon, title: c.name, text: `${c.have} of ${c.needed}${c.missing.length && c.missing.length <= 3 ? `, missing: ${c.missing.join(', ')}` : ''}`, pct: c.have / c.needed }));
  shuttles.sort((a, b) => b.n / b.next - a.n / a.next).slice(0, 2).forEach(s => steps.push({ kind: 'nav', icon: '🔁', title: `${s.k}: ${s.next} flights`, text: `${s.n} of ${s.next}, ${s.next - s.n} to go`, pct: s.n / s.next }));
  steps.push({ kind: 'abc', icon: '🔤', title: 'Alphabet', text: `${letters.size} of 26 letters${letters.size >= 20 && letters.size < 26 ? `, missing: ${alphabet.filter(a => !a.done).map(a => a.L).join(', ')}` : ''}`, pct: letters.size / 26 });
  steps.sort((a, b) => b.pct - a.pct);

  const mysteries = DEMO ? [] : pgMysteries(ordered);   // never shown in the demo, which anyone can open
  mysteries.filter(m => m.done).forEach(m => addBadge(m.f, { icon: m.icon, title: m.name, sub: m.rule, kind: 'mystery' }));
  return { tracks, locked, hist, value, fams, rose, points, fracPoints, rankIdx, coins, alphabet, letters: letters.size, ultimate, trophies, collections, steps, badges, nLoose, mysteries, ordered };
}

// Badges a flight earned, for its sheet and for the 🏅 in My flights
function flightBadges(f, P = progression()) { return P.badges.get(flightKey(f)) || []; }
function badgeChipsHTML(list) {
  if (!list.length) return '';
  return `<div class="pg-chips" aria-label="Achievements of this flight">${list.map((b, i) => `<button type="button" class="pg-chip${b.medal ? ' pg-' + b.medal : ''}${b.approx ? ' pg-approx' : ''}" data-pg-replay="${i}" title="${esc(b.sub || '')}${b.approx ? ' · give or take a few flights' : ''} · replay the animation">${b.icon} ${b.approx ? '≈ ' : ''}${esc(b.title)}</button>`).join('')}
    <button type="button" class="pg-chip pg-replay" data-pg-replay="all" title="Replay the animation of all the achievements of this flight">▶ Replay</button></div>`;
}

// The Progression section of Fun facts
function progressionHTML(P) {
  const O = rankOutlook(P);
  const rank = RANK_NAMES()[P.ultimate ? 5 : P.rankIdx];
  const nextRank = PG_RANKS[P.rankIdx + 1];
  const maxPts = PG_FAMILIES.length * 5;
  const famCards = P.fams.map(F => {
    const m = F.level ? MEDALS[F.level - 1] : null;
    return `<div class="pg-fam${m ? ' pg-' + m.k : ''}" data-pg-fam="${F.k}" role="button" tabindex="0" title="${m ? `Replay the ${m.name} level animation, then see the next levels` : 'See the levels and their dates'}">
      <div class="pg-fam-head"><span class="pg-fam-icon" aria-hidden="true">${F.icon}</span><b>${esc(F.name)}</b><span class="pg-medal" title="${m ? m.name : 'No level yet'}">${m ? m.icon + ' ' + m.name : '–'}</span></div>
      <div class="pg-fam-val">${esc(F.fmt(F.v))}</div>
      <div class="pg-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(F.pct * 100)}"><i style="width:${(F.pct * 100).toFixed(1)}%"></i></div>
      <div class="pg-fam-next">${F.next ? `${MEDALS[F.level].icon} ${MEDALS[F.level].name} at ${esc(F.fmt(F.next))} · ${esc((F.fmtLeft || F.fmt)(F.left))} to go · <b>${esc(aboutYear(O.future.find(x => x.F.k === F.k && x.i === F.level)?.eta))}</b>${(e => e != null && e - O.now <= 1)(O.future.find(x => x.F.k === F.k && x.i === F.level)?.eta) ? ' <span class="pg-soon">soon!</span>' : ''}` : 'Top level reached'}</div>
      <div class="pg-steps" aria-hidden="true">${F.steps.map((s, i) => `<span class="${i < F.level ? 'on' : ''}" title="${MEDALS[i].name}: ${esc(F.fmt(s))}">${MEDALS[i].icon}</span>`).join('')}</div>
    </div>`;
  }).join('');
  // The challenge card: the alphabet, then the four corners of the world
  const R = P.rose, rm = R.level ? MEDALS[R.level - 1] : null;
  const roseNext = R.level >= 5 ? 'Top level reached'
    : R.level < 2 ? `${MEDALS[R.level].icon} ${MEDALS[R.level].name} at ${R.level ? 26 : 20} letters · ${R.level ? `missing: ${R.alphabet.filter(a => !a.done).map(a => a.L).join(', ')}` : `${20 - R.letters} to go`}`
    : R.level < 4 ? `${MEDALS[R.level].icon} ${MEDALS[R.level].name}: ${R.steps[R.level]} (${R.coins.filter(c => !c.done).map(c => c.code).join(', ')})`
    : `${MEDALS[R.level].icon} ${MEDALS[R.level].name}: Antarctica, by plane or by boat`;
  const roseCard = `<div class="pg-fam pg-rose${rm ? ' pg-' + rm.k : ''}" data-pg-fam="rose" role="button" tabindex="0" title="The ultimate challenge: see its levels">
      <div class="pg-fam-head"><span class="pg-rose-emb" aria-hidden="true">${rankEmblemSVG(5)}</span><b>${esc(PG_ULTIMATE)}</b><span class="pg-medal">${rm ? rm.icon + ' ' + rm.name : '–'}</span></div>
      <div class="pg-fam-val">${R.letters}<small> letters</small> · ${R.coinN}<small> corner${R.coinN !== 1 ? 's' : ''} of 4</small></div>
      <div class="pg-bar"><i style="width:${(R.pct * 100).toFixed(1)}%"></i></div>
      <div class="pg-fam-next">${esc(roseNext)}</div>
      <div class="pg-steps" aria-hidden="true">${R.steps.map((st, i) => `<span class="${i < R.level ? 'on' : ''}" title="${MEDALS[i].name}: ${esc(st)}">${MEDALS[i].icon}</span>`).join('')}</div>
    </div>`;
  // Achievements by group: first the series (one line each, its tiers lit or not), then the single cards by date
  const GROUPS = [['Milestones', 'the big numbers of the logbook'], ['Geography', 'where your wheels touched down'], ['Firsts', 'the beginnings that count'],
    ['Remarkable flights', 'flights like no other'], ['Records', 'the extremes of the logbook'], ['Aircraft', 'aircraft collections'],
    ['Airlines', 'airlines and their alliances'], ['Shuttles', 'routes flown again and again'], ['Series', 'the passing of time']];
  pgRefs = [];
  const ref = f => { pgRefs.push(f); return pgRefs.length - 1; };
  const byWhen = (a, b) => ((a.f?.date || a.f?.sortDate || '') > (b.f?.date || b.f?.sortDate || '') ? 1 : -1);
  const trackHTML = T => {
    const done = T.tiers.filter(x => x.done).length, todo = T.tiers.length - done;
    const next = T.tiers.find(x => !x.done);
    return `<div class="pg-track${T.items ? ' pg-items' : ''}" data-done="${done ? 1 : 0}" data-todo="${todo ? 1 : 0}" data-pg-track="${esc(T.key)}" role="button" tabindex="0" title="See the details and the explanation">
      <div class="pg-track-head"><span class="pg-t-icon" aria-hidden="true">${T.icon}</span><span class="pg-t-text"><b>${esc(T.name)}</b>
        <small>${esc(T.value || '')}${next ? ` · <span class="pg-next-lbl">next: ${esc(next.label)}${next.sub && next.sub !== 'not yet' ? `, ${esc(next.sub)}` : ''}</span>` : ' · <span class="pg-full">complete ✓</span>'}</small></span></div>
      <div class="pg-tiers">${T.tiers.map(x => {
        const f = x.t?.f || x.f, ap = x.t?.approx;
        return x.done ? `<button type="button" class="pg-tier on${ap ? ' approx' : ''}"${f ? ` data-pg-ref="${ref(f)}"` : ' disabled'} title="${esc((x.t?.title || x.label) + (f ? ` · ${pgLabel(f)} · ${flightWhen(f)}` : ''))}">${ap ? '≈' : ''}${esc(x.label)}</button>`
          : `<span class="pg-tier" title="${esc(x.sub || '')}">${esc(x.label)}</span>`;
      }).join('')}</div>
    </div>`;
  };
  const cardHTML = t => `<button type="button" class="pg-trophy${t.approx ? ' pg-approx' : ''}"${t.f ? ` data-pg-ref="${ref(t.f)}"` : ' disabled'}>
      <span class="pg-t-icon" aria-hidden="true">${t.icon}</span>
      <span class="pg-t-text"><b>${t.approx ? '≈ ' : ''}${esc(t.title)}</b><small>${esc(t.sub)}</small>${t.f ? `<small class="pg-t-when">${esc(pgLabel(t.f))} · ${esc(flightWhen(t.f))}</small>` : ''}</span>
    </button>`;
  const lockHTML = t => `<div class="pg-trophy pg-lock"><span class="pg-t-icon" aria-hidden="true">${t.icon}<i class="pg-lock-ic">🔒</i></span><span class="pg-t-text"><b>${esc(t.title)}</b><small>${esc(t.sub)}</small></span></div>`;
  const trophyList = GROUPS.map(([g, desc]) => {
    const tr = P.tracks.filter(T => T.group === g);
    const cards = P.trophies.filter(t => t.group === g && !t.track).sort(byWhen), locks = P.locked.filter(t => t.group === g);
    if (!tr.length && !cards.length && !locks.length) return '';
    const nDone = tr.reduce((s, T) => s + T.tiers.filter(x => x.done).length, 0) + cards.length;
    const nAll = tr.reduce((s, T) => s + T.tiers.length, 0) + cards.length + locks.length;
    return `<div class="pg-group"><h3>${esc(g)} <span>${nDone} of ${nAll}</span></h3><p class="pg-gdesc">${esc(desc)}</p>
      ${tr.length ? (g === 'Shuttles' && tr.length > 3
        ? `<div class="pg-tracks">${tr.slice(0, 3).map(trackHTML).join('')}</div>
           <div class="pg-tracks pg-more" hidden>${tr.slice(3).map(trackHTML).join('')}</div>
           <button type="button" class="pg-more-btn" data-pg-more data-n="${tr.length - 3}">See ${tr.length - 3} more shuttles ▾</button>`
        : `<div class="pg-tracks">${tr.map(trackHTML).join('')}</div>`) : ''}
      ${cards.length || locks.length ? `<div class="pg-trophies">${cards.map(cardHTML).join('')}${locks.map(lockHTML).join('')}</div>` : ''}</div>`;
  }).join('');
  return `<section class="st-card st-wide pg" id="progression">
    <div class="st-card-head"><h2>Progression</h2><span>levels, rank and next steps</span></div>
    <button type="button" class="pg-rank${P.ultimate ? ' pg-ultimate' : ''}" id="pg-rank" title="See the rank details">
      <span class="pg-rank-emb">${rankEmblemSVG(P.ultimate ? 5 : P.rankIdx)}</span>
      <span class="pg-rank-name"><small>Rank</small><b>${esc(rank)}</b></span>
      <span class="pg-rank-bar">${nextRank ? ((O, pr) => `<span class="pg-bar"><i style="width:${((pr || 0) * 100).toFixed(1)}%"></i></span>
        <span>Toward ${esc(RANK_NAMES()[P.rankIdx + 1])}: ${Math.round((pr || 0) * 100)}% · ${plural(nextRank[0] - P.points, 'level', 'levels')} to earn · ${esc(aboutYear(O.ranks[P.rankIdx + 1].eta))}</span>`)(rankOutlook(P), rankProgress(P, rankOutlook(P)))
        : `<span class="pg-bar"><i style="width:${P.ultimate ? 100 : (([...P.coins.filter(c => c.done), ...P.alphabet.filter(a => a.done)].length / 30) * 100).toFixed(1)}%"></i></span>
        <span>${P.ultimate ? 'The highest rank' : `${esc(PG_ULTIMATE)}: ${P.coins.filter(c => c.done).length} of 4 corners, ${P.letters} of 26 letters`}</span>`}
        <span class="pg-rank-more">How it works, and how to move up ›</span></span>
    </button>
    <div class="pg-fams">${famCards}${roseCard}</div>
    ${P.mysteries.length ? `<h3 class="pg-trophies-head">Mystery achievements <span>${P.mysteries.filter(m => m.done).length} of ${P.mysteries.length} unlocked</span></h3>
    <p class="muted pg-note">Some may unlock one day, others may not. To learn more about an achievement: "A hint?", then "Reveal the condition".</p>
    <div class="pg-mysteries">${P.mysteries.map(m => mysteryCardHTML(m)).join('')}</div>` : ''}
    <div class="pg-succ-head"><h3 class="pg-trophies-head">Achievements <span>${P.trophies.length} unlocked · ${P.tracks.filter(T => T.tiers.some(x => !x.done)).length + P.locked.length} in progress</span></h3>
      <div class="pills pg-filter" role="group" aria-label="Filter achievements">${[['all', 'All'], ['done', 'Unlocked'], ['todo', 'In progress']].map(([k, l]) => `<button type="button" class="pill${pgFilter === k ? ' on' : ''}" data-pg-filter="${k}" aria-pressed="${pgFilter === k}">${l}</button>`).join('')}</div></div>
    <div class="pg-succ pg-show-${pgFilter}">${trophyList}</div>
    <p class="muted st-cov">Computed from the logbook. ≈: give or take a few flights, because ${P.nLoose ? `${plural(P.nLoose, 'Excel flight has', 'Excel flights have')} no date yet, or because ` : ''}the date of a remembered flight is not exact. Hours: estimated when the real duration is missing. Click an achievement to open its flight, click a level card to replay its animation.</p>
  </section>`;
}

// ─── Achievements tab: levels, rank, next steps, mystery achievements and achievements ───
function renderAchievements() {
  const box = $('ach-container');
  if (!box) return;
  const hist = hasHistory();
  if (!flights.length && !hist) {
    box.innerHTML = '<div class="empty-state"><div class="emoji">🏆</div><p>Add flights to unlock achievements.</p></div>';
    return;
  }
  const P = progression();
  const got = P.trophies.length + P.mysteries.filter(m => m.done).length;
  box.innerHTML = `<div class="st-head">
      <h1 class="fl-title">Achievements</h1>
      <span class="muted">${esc(RANK_NAMES()[P.ultimate ? 5 : P.rankIdx])} · ${plural(got, 'achievement unlocked', 'achievements unlocked')}</span>
    </div>
    ${progressionHTML(P)}`;
  box.querySelectorAll('[data-pg-ref]').forEach(b => { b.onclick = e => { e.stopPropagation(); const f = pgRefs[+b.dataset.pgRef]; if (f) flightSheet(f); }; });
  box.querySelectorAll('[data-pg-more]').forEach(b => {
    b.onclick = () => {
      const more = b.previousElementSibling, open = more.hidden;
      more.hidden = !open;
      b.textContent = open ? 'See less ▴' : `See ${b.dataset.n} more shuttles ▾`;
    };
  });
  box.querySelectorAll('[data-pg-track]').forEach(row => {
    const open = () => celebrate([{ kind: 'track', key: row.dataset.pgTrack }]);
    row.onclick = e => { if (!e.target.closest('[data-pg-ref]')) open(); };
    row.onkeydown = e => { if ((e.key === 'Enter' || e.key === ' ') && e.target === row) { e.preventDefault(); open(); } };
  });
  wireMysteries(box, P);
  box.querySelectorAll('[data-pg-filter]').forEach(b => {
    b.onclick = () => {
      pgFilter = b.dataset.pgFilter;
      box.querySelectorAll('[data-pg-filter]').forEach(x => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on); });
      const wrap = box.querySelector('.pg-succ');
      wrap.className = `pg-succ pg-show-${pgFilter}`;
    };
  });
  const rk = box.querySelector('#pg-rank');
  if (rk) rk.onclick = openRankPanel;
  if (!pgQuiet) {
    // Mystery badges already earned but never celebrated on this device: their discovery, now
    const seen = mysterySeen(), fresh = P.mysteries.filter(m => m.done && !seen.has(m.id));
    if (fresh.length) { markMysterySeen(fresh.map(m => m.id)); setTimeout(() => celebrate(fresh.map(mysteryItem)), 500); }
  }
  box.querySelectorAll('[data-pg-fam]').forEach(c => {
    const play = () => { const F = c.dataset.pgFam === 'rose' ? P.rose : P.fams.find(x => x.k === c.dataset.pgFam); if (F) celebrate([...(F.level ? [pgLevelItem(F, F.level - 1)] : []), ladderItem(F.k)]); };
    c.onclick = play;
    c.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); play(); } };
  });
}

// ─── Rank: emblems, history, pace and the next rank ───
// The passport cover shows the emblem of the rank; a click opens the rank panel
function rankEmblemButton() {
  const P = progression(), i = P.ultimate ? 5 : P.rankIdx;
  // The emblem with the rank's name under it: alone, the emblem said nothing
  return `<button type="button" class="rk-btn" onclick="openRankPanel()" title="Rank: ${esc(RANK_NAMES()[i])}, see what you need for the next one" aria-label="Rank: ${esc(RANK_NAMES()[i])}"><span class="emblem">${rankEmblemSVG(i)}</span><span class="rk-btn-name"><small>Rank</small>${esc(RANK_NAMES()[i])}</span></button>`;
}
// Six emblems, gold line art like the passport cover; they grow with the rank
function rankEmblemSVG(i, cls = 'rk-emb') {
  const plane = 'M32 17c1.3 0 2 1.4 2 3v6.5l9 5.2v2.6l-9-2.6v6.1l3 2.2v2l-5-1.4-5 1.4v-2l3-2.2v-6.1l-9 2.6v-2.6l9-5.2V20c0-1.6.7-3 2-3z';
  const zoom = (k, body, cy = 32) => `<g transform="translate(32 ${cy}) scale(${k}) translate(-32 -32)">${body}</g>`;
  const planeF = `<path d="${plane}" fill="currentColor" stroke="none"/>`;
  const wing = sx => `<g transform="${sx}"><path d="M3 31c6-6 14-7 21-3.5-4.5.7-8 2.6-10 5.1 3.3-.7 6.2-.4 8.5.9-4.5.5-8 2.1-10.3 4.6C8 35.5 5 33.5 3 31z" fill="currentColor" stroke="none"/></g>`;
  const globe = r => `<circle cx="32" cy="32" r="${r}"/><ellipse cx="32" cy="32" rx="${r * 0.42}" ry="${r}"/><path d="M${32 - r} 32h${2 * r}M${32 - r * 0.86} ${32 - r * 0.5}h${r * 1.72}M${32 - r * 0.86} ${32 + r * 0.5}h${r * 1.72}"/>`;
  const laurel = sx => `<g transform="${sx}"><path d="M21 56C10 50 6 38 10 24" fill="none" stroke-width="1.8"/>${[[13, 50, -45], [9.6, 43.5, -28], [8, 36.5, -10], [8.4, 29.5, 8], [10.4, 23, 25]].map(([x, y, r]) => `<ellipse cx="${x}" cy="${y}" rx="2.3" ry="4.8" transform="rotate(${r} ${x} ${y})" fill="currentColor" stroke="none"/>`).join('')}</g>`;
  const star = (x, y, r) => `<path d="M${x} ${y - r}l${r * .29} ${r * .6} ${r * .66} .1-${r * .48} ${r * .46} .11 ${r * .66}L${x} ${y + r * .5}l-${r * .59} ${r * .32} .11-${r * .66}-${r * .48}-${r * .46} ${r * .66}-.1z" fill="currentColor" stroke="none"/>`;
  const crown = '<path d="M21 13.5l4.4 5.6 6.6-8.4 6.6 8.4 4.4-5.6v9.6H21z" fill="currentColor" stroke="none"/>';
  const ring = '<circle cx="32" cy="32" r="29" stroke-width="1" stroke-dasharray="1.5 2.6"/>';
  const rose = `<circle cx="32" cy="32" r="21" stroke-width="1.2"/><circle cx="32" cy="32" r="25.5" stroke-width=".8" stroke-dasharray="1.2 2.2"/>
    <path d="M32 3l4.2 24.8L61 32l-24.8 4.2L32 61l-4.2-24.8L3 32l24.8-4.2z" fill="currentColor" stroke="none"/>
    <path d="M32 13l3 16 16 3-16 3-3 16-3-16-16-3 16-3z" transform="rotate(45 32 32)" fill="none" stroke-width="1.4"/>
    <circle cx="32" cy="32" r="3" fill="var(--passport, #74202C)" stroke="currentColor"/>`;
  const parts = [
    zoom(1.45, planeF, 31),
    zoom(1.12, planeF + wing('') + wing('translate(64 0) scale(-1 1)'), 31),
    `${globe(15)}<path d="M9 22c9-11 37-13 46 3" fill="none" stroke-dasharray="2.2 2.6"/>${zoom(0.42, planeF.replace('<path', '<path transform="rotate(68 32 32)"'), 0).replace('translate(32 0)', 'translate(53 24)')}`,
    `${globe(13)}${laurel('')}${laurel('translate(64 0) scale(-1 1)')}${star(32, 8, 4)}`,
    `${ring}${zoom(0.92, globe(13) + laurel('') + laurel('translate(64 0) scale(-1 1)'), 35)}${crown.replace(/13\.5|10\.7|23\.1/g, m => m)}${star(16, 11, 3)}${star(48, 11, 3)}`,
    rose
  ];
  return `<svg class="${cls}" viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${parts[i] || parts[0]}</svg>`;
}
// The rank names; a traveler marked 'f' in config.json took the feminine in French (the same words in English)
const RANK_NAMES = () => (CARNETS[carnet]?.fem ? ['Passenger', 'Traveler', 'Globetrotter', 'Great traveler', 'Legend', PG_ULTIMATE]
  : [...PG_RANKS.map(([, n]) => n), PG_ULTIMATE]);
const yearFrac = d => { const t = Date.parse(d + 'T12:00:00Z'); return 1970 + t / (365.25 * 864e5); };
const aboutYear = y => (y == null ? 'not at the current pace' : y <= new Date().getFullYear() + 0.5 ? 'this year'
  : y > new Date().getFullYear() + 40 ? 'in more than 40 years' : `around ${Math.round(y)}`);

// The rank story and its future, from progression(): history of the ranks reached, the pace of the last five complete
// years, and when the next levels and ranks come at that pace
// override (optional, the "What if..." simulator): { flights, long } per year instead of the measured pace
function rankOutlook(P, override = null) {
  const today = todayISO(), now = yearFrac(today);
  // History: each level reached by a flight, in time order; levels without a flight (undated history, land) count first
  const ups = [];
  let base = 0;
  P.fams.forEach(F => F.steps.forEach((s, i) => {
    if (i >= F.level) return;
    const f = F.crossed[i];
    if (f) ups.push({ F, i, f, d: f.date || f.sortDate || '' }); else base++;
  }));
  ups.sort((a, b) => a.d.localeCompare(b.d));
  const history = [];
  let pts = base;
  const rankAt = p => PG_RANKS.filter(([q]) => p >= q).length - 1;
  ups.forEach(u => { const before = rankAt(pts); pts++; const r = rankAt(pts); if (r > before) history[r] = u; });
  // Pace: average of the last five complete years (dated flights, and remembered ones with a year).
  // Each family has its own measured pace; yearly values of the last ten years feed the small charts.
  const y1 = Number(today.slice(0, 4)) - 1, y0 = y1 - 4;
  const yearly = {};   // family -> { year: value of that year }
  const add = (k, y, v) => { const m = yearly[k] = yearly[k] || {}; m[y] = (m[y] || 0) + v; };
  let kmLong = 0;
  const seenA = new Set(), seenC = new Set(), seenK = new Set();
  const visited = new Set(countryInfo().visited.map(r => r.cc));
  P.ordered.forEach(f => {
    const y = Number(String(f.date || f.year || '').slice(0, 4)) || 0;
    const km = f.distKm || 0;
    if (y) { add('flights', y, 1); add('km', y, km); add('hours', y, (f.durationMin || estFlightMin(km)) / 60); if (km >= LONG_HAUL_KM) add('long', y, 1); }
    if (y >= y0 && y <= y1 && km >= LONG_HAUL_KM) kmLong += km;
    [f.from, f.to].forEach(c => {
      if (!seenA.has(c)) { seenA.add(c); if (y) add('airports', y, 1); }
      const cc = AIRPORTS[c]?.country;
      if (cc && visited.has(cc) && !seenC.has(cc)) { seenC.add(cc); if (y) add('countries', y, 1); const ct = CONTINENT_OF[cc]; if (ct && ct !== 'Antarctique' && !seenK.has(ct)) { seenK.add(ct); if (y) add('continents', y, 1); } }
    });
  });
  const inWin = k => { let t = 0; for (let y = y0; y <= y1; y++) t += yearly[k]?.[y] || 0; return t; };
  const measured = Object.fromEntries(PG_FAMILIES.map(F => [F.k, inWin(F.k) / 5]));
  let pace = measured;
  if (override) {
    // The simulator: flights and long-haul flights per year; distance and hours follow your average flights,
    // new airports, countries and continents follow the number of flights
    const nLong = inWin('long'), nShort = inWin('flights') - nLong;
    const kmShortAvg = nShort > 0 ? (inWin('km') - kmLong) / nShort : 1200, kmLongAvg = nLong > 0 ? kmLong / nLong : 9000;
    const fl = Math.max(0, override.flights), lo = Math.min(fl, Math.max(0, override.long)), sh = fl - lo;
    const ratio = measured.flights > 0 ? fl / measured.flights : 0;
    pace = {
      flights: fl, long: lo, km: sh * kmShortAvg + lo * kmLongAvg, hours: (sh * estFlightMin(kmShortAvg) + lo * estFlightMin(kmLongAvg)) / 60,
      airports: measured.airports * ratio, countries: measured.countries * ratio, continents: measured.continents * ratio
    };
  }
  // Every future level with its estimated date
  const future = [];
  P.fams.forEach(F => F.steps.forEach((s, i) => {
    if (i < F.level) return;
    const left = s - F.v, r = pace[F.k];
    future.push({ F, i, s, left, eta: r > 0 ? now + left / r : null });
  }));
  future.sort((a, b) => (a.eta ?? 1e9) - (b.eta ?? 1e9));
  // For each next rank: the levels it needs (the soonest ones) and the date the last of them comes
  const ranks = PG_RANKS.map(([p], r) => {
    if (r <= P.rankIdx) return { r, reached: true, at: history[r] || null };
    const need = p - P.points, path = future.slice(0, need);
    const eta = path.length === need && path.every(x => x.eta != null) ? path[path.length - 1].eta : null;
    return { r, need, path, eta };
  });
  return { history, pace, measured, yearly, y0, y1, now, future, ranks, fracPoints: P.fracPoints };
}
// Way made toward the next rank: the mean progress of the levels it needs (a second level of a family not started yet)
function rankProgress(P, O) {
  const next = O.ranks.find(r => !r.reached);
  if (!next?.path?.length) return null;
  return next.path.reduce((s, x) => s + (x.i === x.F.level ? x.F.pct : 0), 0) / next.need;
}
// What a step means in real life
function stepInWords(x) {
  const F = x.F, left = x.left;
  if (F.k === 'km') return `${fmtInt(left)} km to go, about ${plural(Math.max(1, Math.round(left / 11700)), 'round trip', 'round trips')} Paris – New York`;
  if (F.k === 'hours') return `${fmtInt(left)} more hours in the air`;
  if (F.k === 'flights') return `${plural(left, 'more flight', 'more flights')}`;
  if (F.k === 'long') return `${plural(left, 'more flight of 4,000 km or more', 'more flights of 4,000 km or more')}`;
  if (F.k === 'airports') return `${plural(left, 'more airport never visited', 'more airports never visited')}`;
  if (F.k === 'countries') return `${plural(left, 'more new country', 'more new countries')}`;
  if (F.k === 'continents') return `${plural(left, 'more continent', 'more continents')}`;
  return `${fmtInt(left)} to go`;
}

// The panel behind the rank bar and the passport emblem
// The part that moves with the "What if..." simulator: the way to the next rank and the ladder of ranks
function rankDynHTML(P, O) {
  const names = RANK_NAMES();
  const cur = P.ultimate ? 5 : P.rankIdx;
  const next = O.ranks.find(r => !r.reached);
  const soon = eta => eta != null && eta - O.now <= 1;
  const ladder = names.map((n, r) => {
    const R = O.ranks[r];
    let status;
    if (r === 5) status = P.ultimate ? 'reached' : `Legend, and Diamond on the ${esc(PG_ULTIMATE)} card (today: ${P.rose.level ? MEDALS[P.rose.level - 1].icon + ' ' + MEDALS[P.rose.level - 1].name : 'no level'})`;
    else if (R.reached) status = r === 0 ? 'the starting point' : R.at ? `since ${formatDate(R.at.f.date) || flightWhen(R.at.f)}, with ${esc(pgLabel(R.at.f))}` : 'reached';
    else status = `${PG_RANKS[r][0]} points · <b>${aboutYear(R.eta)}</b>${soon(R.eta) ? ' <span class="pg-soon">soon!</span>' : ''}`;
    return `<li class="rk-row${r === cur ? ' on' : ''}${r > cur ? ' later' : ''}"><span class="rk-mini">${rankEmblemSVG(r)}</span><span><b>${esc(n)}</b><small>${status}</small></span></li>`;
  }).join('');
  const nextHTML = next && !P.ultimate ? `<h3>To become ${esc(names[next.r])}</h3>
      <p>You need <b>${plural(next.need, 'more level', 'more levels')}</b>, in any family. The shortest path${O.sim ? ', at this pace' : ', at the pace of your last five years'}:</p>
      <ol class="rk-path">${next.path.map(x => `<li><span class="rk-medal">${MEDALS[x.i].icon}</span><span><b>${esc(x.F.name)}: ${MEDALS[x.i].name}</b> at ${esc(x.F.fmt(x.s))}<small>${esc(stepInWords(x))} · ${aboutYear(x.eta)}${soon(x.eta) ? ' <span class="pg-soon">soon!</span>' : ''}</small></span></li>`).join('')}</ol>
      <p class="rk-eta">Estimated date: <b>${aboutYear(next.eta)}</b>.${O.sim ? '' : ' It is computed again with every saved flight.'}</p>`
    : P.rankIdx === PG_RANKS.length - 1 && !P.ultimate ? `<h3>To become ${esc(PG_ULTIMATE)}</h3>
      <p>The four extreme airports of the world (${P.coins.filter(c => !c.done).map(c => `${c.code} ${c.city}`).join(', ') || 'done'}) and the missing letters (${P.alphabet.filter(a => !a.done).map(a => a.L).join(', ') || 'none'}).</p>` : '';
  return `${nextHTML}<h3>The ranks</h3><ol class="rk-ladder">${ladder}</ol>`;
}
function openRankPanel() {
  const P = progression(), O = rankOutlook(P);
  const names = RANK_NAMES();
  const cur = P.ultimate ? 5 : P.rankIdx;
  const next = O.ranks.find(r => !r.reached);
  const fl0 = Math.round(O.measured.flights), lo0 = Math.round(O.measured.long);
  const paceTxt = `${fmtInt(O.pace.flights)} flights, ${fmtInt(O.pace.km)} km and ${plural(Math.round(O.pace.airports), 'new airport', 'new airports')} per year on average (${O.y0}-${O.y1})`;
  const famRows = P.fams.map(F => `<tr><td>${F.icon} ${esc(F.name)}</td><td>${F.level ? MEDALS[F.level - 1].icon + ' ' + MEDALS[F.level - 1].name : '–'}</td><td>${esc(F.fmt(F.v))}</td><td>${F.next ? `${MEDALS[F.level].icon} ${esc(F.fmt(F.next))}` : 'max'}</td></tr>`).join('');
  showStatPopup('Your rank', `<div class="rk">
    <div class="rk-head"><span class="rk-big">${rankEmblemSVG(cur)}</span><div><small>Current rank</small><b>${esc(names[cur])}</b>
      <span>${P.points} of 35 points${next && !P.ultimate ? ` · toward ${esc(names[next.r])}: ${Math.round((rankProgress(P, O) || 0) * 100)}%` : ''}</span></div></div>
    <div class="rk-sim">
      <h3>What if...?</h3>
      <p>Change your pace to see the dates move. Your measured pace: ${fl0} flights per year, including ${lo0} long-haul.</p>
      <label class="rk-sl"><span>Flights per year <b id="rk-fl-v">${fl0}</b></span><input type="range" id="rk-fl" min="0" max="60" step="1" value="${fl0}"></label>
      <label class="rk-sl"><span>of which long-haul <b id="rk-lo-v">${lo0}</b></span><input type="range" id="rk-lo" min="0" max="20" step="1" value="${lo0}"></label>
      <button type="button" class="rk-reset" id="rk-reset" hidden>Back to my pace</button>
    </div>
    <div id="rk-dyn">${rankDynHTML(P, O)}</div>
    <h3>How it is calculated</h3>
    <p>Seven families (flights, distance, hours, long-haul flights, airports, countries, continents) each have five levels, from Bronze to Diamond. Each level gives one point, so 35 points at most. Ranks are earned at 7, 14, 21 and 28 points. ${esc(PG_ULTIMATE)} also needs the four extreme airports of the world and one letter of the alphabet per airport.</p>
    <table class="rk-table"><thead><tr><th>Family</th><th>Level</th><th>Today</th><th>Next</th></tr></thead><tbody>${famRows}</tbody></table>
    <p class="muted rk-note">Dates estimated at the pace of your last five complete years, measured family by family: ${esc(paceTxt)}. A big year brings them closer, a quiet year pushes them back. In "What if...", distance and hours follow your usual flights, new airports and countries follow the number of flights.</p>
  </div>`);
  // The simulator: redraws the moving part only
  const body = $('stat-popup-body'), fl = body.querySelector('#rk-fl'), lo = body.querySelector('#rk-lo'), reset = body.querySelector('#rk-reset');
  const redraw = () => {
    if (+lo.value > +fl.value) lo.value = fl.value;
    body.querySelector('#rk-fl-v').textContent = fl.value;
    body.querySelector('#rk-lo-v').textContent = lo.value;
    const same = +fl.value === fl0 && +lo.value === lo0;
    reset.hidden = same;
    const O2 = same ? O : { ...rankOutlook(P, { flights: +fl.value, long: +lo.value }), sim: true };
    body.querySelector('#rk-dyn').innerHTML = rankDynHTML(P, O2);
  };
  fl.oninput = redraw; lo.oninput = redraw;
  reset.onclick = () => { fl.value = fl0; lo.value = lo0; redraw(); };
}

// ─── Mystery badges ───
// Their conditions stay a surprise: stored encoded (base64, reversed), decoded only to run. Each device remembers what was
// revealed (hint, then condition) and which discoveries were already celebrated.
const PG_MYSTERY = '==gC70lC9BSfgsDbsVnbg4mc1RXZyBSfg0HI7YGIuJXd0VmcgkCM2MDI94DIpMHKzJWYugGdh1EKgYWagsDZg0zKgMHI7AjNzASPrACZgkCM4ETLgwDIkhCImlGI7AjNzASPtACZgkCM4EDI+ACZoAiZpByOp02byZmLmhibvxGItASKvRnLmhibvxGI9ACZgQXZsByegkCcpJHdgY2bgYGI0NnbvNGKgI3bmByOwASPgMHI0VGbgsHIpkCKzBXayRnL4R3YgY2bgAXayRHI0NnbvNGKgI3bmByegkCK0NXZ0BCIgAiCsciLkJXY3R3cldHIy9GIkJXY3R3chVGIsAXayRHIl52bg4WaggGdyFWRgUGa0BCZuV3byFGI5F2dgUGa0BCbsFGIvd0JgoTZsVncgACIgoALn4ibvlGdjVmcpRGIl1WYzBSZoRHIulGIzlXY3xWQnAiO05WaoBCLnQGby92dgUGa0BCZuV3byF0JgoTZtFmbgwyJQy4nwfCI642bjlGIscCZsJ3b3dCI6QWagsHIgoAL9BSfgsDbsVnbgwHfgkiN14iN2ASP+ASKp8GduYGK0FGboMnYh5Ca0FWTg4TPgYGKk5Wam5CTg4mc1RXZyByegkCK0NXZ0BCIgAiCsciLpMFIwKsNuYjNgI3bg4EIwKsNuYjNoASZsNmcpNGIyFGbvBHIhBCZu9WelJGIk5WYMdCI6UGb1JHIgACIKwyJugGd192cgI3bg4iLugGdy9mbgIXZoRnc1ZGIzlXY3xWQnAiO05WaoBCLnUGbjJXaDBichx2bQdCI6UWbh5GIsciin+J8nAiOu92YpBCLnMWa0NmchdCI6QWagsHIgoAL9BSfgsDbsVnbg4mc1RXZyBSfgsjZg4mc1RXZyBSK0ASP+ASZ6l2cuMHKgYWagsTKncCKlRXZsVGZuMHI7kSKvRnLmhyYjhCZkFmLzByOpkSbvJnZuYGKjNGKkRWYuMHI7kCK0V2UgcXZuBCf8BSXlRXYk5iZblXYkBSPg0VZ0FGZuY2W5FGZg0DIzBCdz52bjByegkCZlRXYkBiZvBiZgQ3cu92YoAicvZGI703eg0DI5FGZgQ3cu92YgsHIpgCdzVGdgACIgoALn4SZuFGbwBSeiBCL5FGZgUWbhNHIlhGdg42bgMXZpJHduV3bjBCduVmclZmZpRGIyV3bmBCajV3bUdCI6UGb1JHIgACIKwyJukXYkBCbsVnZgknclZHIsknclZHIBdCI6QnbphGIscSehRGIl52bg4WagMXZpJHduV3bjBic19mRnAiOl1WYuBCLnM7pfC/JgojbvNWagwyJyV3bmdCI6QWagsHIgoAL9BSfgsDbsVnbgwHfgkSKlRXYk5iZoQ3clRnLvQSKxATLxADfxMTLyEDKt8CI+0DImhCZulmZuQWZ0FGZg4mc1RXZyByegkCK0NXZ0BCIgAiCsciLxASeyFWduFmSgI3bgEzMgIXZi1WZjVGRg42bgkHbGdCI6UGb1JHIgACIKwyJuMXZ0FmciVGblNGIl52b5JXZ2VGIlRXYkBSQnAiO05WaoBCLnMnchVWeg82d0BiblV2d0VmQnAiOl1WYuBCLnYojfC/JgojbvNWagwyJllnbnAiOklGI7BCIKwSfg0HI7wGb15GI8xHIp0HI7UWbpRnLhByKgUGdhRmLhBCPgUWbpRnLiByKgUGdhRmLiBibyVHdlJHI7kiY0BCLpcmbpRmbhxmLyhSZ0FGRgcXZuhyc0JXYQxWYj9GbugHdjBSPgIGIskSY0BCLpYmZvV2ahRnLyhSZ0FGRgcXZuhyc0JXYQxWYj9GbugHdjBSPgEGI0NnbvNGIgACIgAiC7U2csFmZg4mc1RXZyBSKiRXIgwHfgEGdhACf8ByZulGZuFGbu8jchACf8BiZm9WZrFGdu8jchgCImlGI7oHdu8TXvRnLmtVQg0DIiRHIsoHdu8TXt9mcm5iZbFEI9ASY0BCLsFWZy5iZg0DIyBCdz52bjByeg4TPgYGKk5Wam5CZlRXYkBibyVHdlJHI7BSKoQ3clRHIgACIKwyJukCNyIXYkFmc0h2ZpxmRoAycl1Wa0BCdodWasZGIsFWZyBSZoRHIn5WazVHIsYmZvByav9GdgQXag4WYoRHIyVWasJXYlBCLl1Wa0BCbhN2bsBibpBCLzRmbhxGI0FGa0BCdodWasZGIBdCI6UGb1JHIgACIKwyJuQnZlxGI19WegUmcvZWZiBSZ2lmcyF0JgoDdulGagwyJlJXd0VnRgUGa0Byb0ByajFmQnAiOl1WYuBCLno6jifCI642bjlGIscSZyVHd1Z2JgoDZpByegAiCs0HI9ByOsxWduBCf8BSK9ByOpcyJo4WavpmLpgSZzJXZ2Vmcu0FZu4iLbBSP90DIkBiJmACNg0jPggGdn5WZs5CZg4mc1RXZyByOpcyJgwyZvQEXvgSZjFGbwVmcukyJnACf8BiclJWb15EdodWasZmLmhyZulmc0NFI9ACZgQ3cu92YgsHI+0DImhCZulmZuQWZ0FGZg4mc1RXZyByegkCK0NXZ0BCIgAiCsciLxIjMxASZrlGbgwyc5F2dggGdvJGIl1WYzBSZoRHIzRWYlJHIk5WYgMHdpdWakBic19mZgQ3chVGbgQXYgMXYoBiclJWb15GIlN3bodHI0h2ZpxmZgEGIltWYUdCI6UGb1JHIgACIKwyJuMXehdHIoR3biBSZtF2cgUGa0ByckFWZyBCdhhGdgIXZi1WduBSQnAiO05WaoBCLnUWbvJHZulGbhB1JgoTZtFmbgwyJeq6nwfCI642bjlGIscCbhB3JgoDZpByegAiCs0HI9ByOsxWduBiOg0lMblSKokXYElnYoQncvNnLdtGZgwiTNNkLkVWZuBCLTxEVuQWZl52Wg8DIrRGImYCIO10QuQWZl5GImYCITxEVuQWZl5GIuJXd0VmcgszUTRkLkVWZuBCf8BiULRkLkVWZuBSPgsGZgQ3cu92YgACIgACIKsjZg0DId9GduY2WkVWZuBSKd9GduY2WkVWZuFCImYCIkVWZuBibpByb05iZoAiZpBSKMBiZvBiZgQ3cu92YoAicvZGI70HIsxWduBiOTNFRgwCbsVnbgojULREIswGb15GI64UTDBCLsxWduBiOTxEVgsHI9ACZlVmbgQ3cu92YgsHIpgCdzVGdgACIgoALn4SZ0V3byBSZsFGdz9GcvJXqDHEIlhGdgY2bgMnclZ3bw9GdzBSZlJHa0BCLyF2ahREIk5WYgE2YuFGbiF2chNEIsU2c19Gb19GVg4WagQmbhx0JgoTZsVncgACIgoALn4ycyVGdpJ3dg82csFGIlJXZ3BybodHIzR3bslGcgknYg42dvxmZgwSZ0V3byBSeyFGZuV2ZlxGIBdCI6QnbphGIscSZsFGdz9GcvJXqDH0JgoTZtFmbgwyJuO5nwfCI642bjlGIscybyVWYnAiOklGI7BCIKwSfg0HI7wGb15GIuJXd0Vmcg0HI9ByOmBibyVHdlJHIpMDI94DIlpXaz5iblV2coAiZpByOpUmbpxmcpFmLmhCZkFmLuVWZzByegkSKl5WasJXah5iZoMXYo5iblV2chAiJmASKl5WasJXah5iZoMXZkVHbj5WauQUQFREKgYWagsHIpwEIm9GImBCdz52bjhCIy9mZgsTKoQXZTBydl5GI9AiblV2cgQ3cu92YgsHIpgCdzVGdgACIgoALn4SKulGbyVmQgIXaBBCLylHbGBCLhlGbhRXasFEIskUTCBCLu92bKBCLyVneBBSZsdWaBBSZsBXbhhXZgI3bmhCI0NXa4VGIyV2Zu9Gbg8mbgQXYoRHIzVmbpxmcpFGIlVmcoRHIoRXa3BSesZ0JgoTZsVncgACIgoALn4SehR2b0BSesZGIyV2Zu9Gbg8mbgMXZulGbylWYgUWbvN1JgoDdulGagwyJ0NXan9GbvVWYoNmcBdCI6UWbh5GIsciuP+J8nAiOu92YpBCLn8WZoNmchdCI6QWagsHIgowWg4mc1RXZypwOddyc5F2dylWQgwEWnACLnIXZ05WSgIXaBdCIscSQXR1JgwyJtFEIuFGUnACLnEmblJWYTdCIscicpF2czl2dTdCIscCbhJ3b0RXaMBicpF0JgwyJilGTgIXaBdCIscyZulGbyVGdTBiclJWbpN0JgwyJylWYuFGcTdCIscidpOMbh10JgwyJhNWayVWbBBibpdmcpZ1JgAiCscyc5F2dylWQgQXZKdCIscyav92QgMXYt9GaUdCIscycn5Wa35WYtJXZHdCIscicpFGIX90VnACLng2YyFmbv10JgwyJulGbyVmQgIXaBdCIscic5xmRnACLnEWasFGdpxWQnACLnkUTCdCIscibv9mSnACLnIXd6FEIlx2ZpF0JbBSPgQUQFREI0NnbvNmC7kSMtAiOgEDI/ASKlRXYk5iYgwHfgUGdhREdy92cuIGKg4DIpUGdhRmLhBCf8BSZ0FGR0J3bz5SYogCI+0DIpIGIsEGKg4TPgkCKg0DI5FGR5JGI0NnbvNmC7kSZ0FGZuYGI+0DImhiclRHbpZmLMBSPgQWZ0FGZgQ3cu92YKszJnACf8BSeyRnb192Yu8TXjtVQg4TPgMGI9AyYjBCLwAyP/AibvxmL/01YbFEI+0DIjBSPg42bsBCLwAyP/ACdhxmL/01YbFEI+0DIjBSPgQXYsBCdz52bjpwOkVmclRmcv5Ce0NGI9ACTgwyc0J3bwJXah5Ce0NGI9ASQgQ3cu92Y';
let pgMysteryFn = null;
function pgMysteries(ordered) {
  if (!pgMysteryFn) {
    try { pgMysteryFn = new Function('ctx', new TextDecoder().decode(Uint8Array.from(atob([...PG_MYSTERY].reverse().join('')), c => c.charCodeAt(0)))); }
    catch (e) { pgMysteryFn = () => []; }
  }
  const ctx = { ordered, airports: AIRPORTS, localParts, trips: () => [...buildTrips().map(t => t.flights), ...memoryJournalTrips().map(t => t.flights)] };
  try {
    return pgMysteryFn(ctx).map((m, i) => { let f = null; try { f = m.test() || null; } catch (e) { f = null; } return { id: m.id, icon: m.icon, name: m.name, hint: m.hint, rule: m.rule, n: i + 1, f, done: !!f }; });
  } catch (e) { return []; }
}
const pgStore = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback; } catch (e) { return fallback; } };
const pgSave = (key, v) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* private window: not kept */ } };
const mysteryReveal = id => pgStore('carnet_mystery_reveal', {})[carnet]?.[id] || 0;
function setMysteryReveal(id, level) { const st = pgStore('carnet_mystery_reveal', {}); (st[carnet] = st[carnet] || {})[id] = level; pgSave('carnet_mystery_reveal', st); }
const mysterySeen = () => new Set(pgStore('carnet_mystery_seen', {})[carnet] || []);
function markMysterySeen(ids) { const st = pgStore('carnet_mystery_seen', {}); st[carnet] = [...new Set([...(st[carnet] || []), ...ids])]; pgSave('carnet_mystery_seen', st); }
const mysteryItem = m => ({ kind: 'mystery', mid: m.id, icon: m.icon, title: m.name, sub: m.rule });
// One card; step: '' (resting), 'c1' (confirm the hint), 'c2' (confirm the condition)
function mysteryCardHTML(m, step = '') {
  if (m.done) {
    return `<div class="pg-mq pg-mq-done" data-mq="${m.id}">
      <span class="pg-t-icon" aria-hidden="true">${m.icon}</span>
      <span class="pg-t-text"><b>${esc(m.name)}</b><small>${esc(m.rule)}</small>
        <small class="pg-t-when">${esc(pgLabel(m.f))} · ${esc(flightWhen(m.f))}</small>
        <span class="pg-mq-actions"><button type="button" data-mq-act="open">See the flight</button><button type="button" data-mq-act="play" aria-label="Replay the animation">▶ Replay</button></span></span>
    </div>`;
  }
  const lvl = mysteryReveal(m.id);
  const body = step === 'c1' ? `<small>Sure? It will not be quite a surprise anymore.</small>
        <span class="pg-mq-actions"><button type="button" data-mq-act="yes1">Yes, a hint</button><button type="button" data-mq-act="no">No</button></span>`
    : step === 'c2' ? `<small>${esc(m.hint)}</small><small>Really? You will know exactly what to do.</small>
        <span class="pg-mq-actions"><button type="button" data-mq-act="yes2">Yes, the condition</button><button type="button" data-mq-act="no">No</button></span>`
    : lvl >= 2 ? `<b>${esc(m.name)}</b><small>${esc(m.rule)}</small>`
    : lvl === 1 ? `<small>Hint: ${esc(m.hint)}</small><span class="pg-mq-actions"><button type="button" data-mq-act="rule">Reveal the condition</button></span>`
    : `<small>Not unlocked yet.</small><span class="pg-mq-actions"><button type="button" data-mq-act="hint">A hint?</button></span>`;
  return `<div class="pg-mq${lvl >= 2 ? ' pg-mq-known' : ''}" data-mq="${m.id}">
      <span class="pg-t-icon pg-mq-q" aria-hidden="true">${lvl >= 2 ? m.icon : '?'}</span>
      <span class="pg-t-text">${lvl >= 2 && !step ? '' : `<b>Mystery achievement #${m.n}</b>`}${body}</span>
    </div>`;
}
function wireMysteries(box, P) {
  const wrap = box.querySelector('.pg-mysteries');
  if (!wrap) return;
  wrap.onclick = e => {
    const btn = e.target.closest('[data-mq-act]'), card = e.target.closest('[data-mq]');
    if (!btn || !card) return;
    const m = P.mysteries.find(x => x.id === card.dataset.mq);
    if (!m) return;
    const act = btn.dataset.mqAct;
    let step = '';
    if (act === 'open') { flightSheet(m.f); return; }
    if (act === 'play') { celebrate([mysteryItem(m)]); return; }
    if (act === 'hint') step = 'c1';
    if (act === 'rule') step = 'c2';
    if (act === 'yes1') setMysteryReveal(m.id, 1);
    if (act === 'yes2') setMysteryReveal(m.id, 2);
    card.outerHTML = mysteryCardHTML(m, step);
  };
}
let pgQuiet = false;
let pgRefs = [];   // flights behind the tiers and cards of the Achievements page (data-pg-ref)
let pgFilter = 'all';   // achievements shown: all, unlocked (done) or in progress (todo)   // true while a save re-renders: the save celebrates by itself

// ─── Celebration: the animation shown when a saved flight unlocks a badge (and on replay) ───
// What was earned, as stable ids: a level of a family, or a trophy (records also carry their flight: a new record celebrates)
function pgEarned(P) {
  const m = new Map();
  [...P.fams, ...(P.rose ? [P.rose] : [])].forEach(F => F.steps.forEach((s, i) => {
    if (i < F.level) m.set(`L:${F.k}:${i}`, pgLevelItem(F, i));
  }));
  P.trophies.forEach(t => {
    const id = `T:${t.group}:${t.title}${t.group === 'Records' && t.f ? ':' + flightKey(t.f) : ''}`;
    m.set(id, { kind: t.group === 'Records' ? 'record' : 'trophy', icon: t.icon, title: t.title, sub: t.sub, approx: t.approx, f: t.f });
  });
  (P.mysteries || []).filter(x => x.done).forEach(x => m.set(`M:${x.id}`, mysteryItem(x)));
  // Ranks (the first one is the start, not a reward)
  for (let r = 1; r <= P.rankIdx; r++) m.set(`R:${r}`, rankItem(r));
  if (P.ultimate) m.set('R:5', rankItem(5));
  return m;
}
function rankItem(r) {
  const names = RANK_NAMES();
  return { kind: 'rank', rank: r, icon: '', title: names[r], sub: r < 5 ? `${PG_RANKS[r][0]} level points` : 'the four corners of the world and the whole alphabet', next: names[r + 1] ? `Next rank: ${names[r + 1]}` : 'The highest rank' };
}
function pgLevelItem(F, i) {
  const next = F.steps[i + 1];
  return {
    kind: 'level', fam: F.k, medal: MEDALS[i].k, icon: MEDALS[i].icon, famIcon: F.icon,
    title: `${F.name}: ${MEDALS[i].name}`, sub: F.k === 'rose' ? F.steps[i] : `${F.fmt(F.steps[i])} reached`,
    next: next ? `Next level: ${MEDALS[i + 1].icon} ${MEDALS[i + 1].name} at ${F.fmt(next)}` : 'The highest level of this family'
  };
}
// The flight form tells what this flight would unlock (mystery achievements stay a surprise)
let pgPreviewTimer = null, pgPreviewBase = null;
function schedulePgPreview() { clearTimeout(pgPreviewTimer); pgPreviewTimer = setTimeout(updatePgPreview, 350); }
function updatePgPreview() {
  const box = $('pg-preview');
  if (!box || !$('flight-modal').classList.contains('open')) return;
  const from = $('from-code').value, to = $('to-code').value, date = $('flight-date').value;
  if (!AIRPORTS[from] || !AIRPORTS[to] || !/^\d{4}-\d{2}-\d{2}$/.test(date)) { box.hidden = true; return; }
  const id = $('flight-id').value;
  const cand = normalizeFlight({
    id: id || 'pg-preview', from, to, date, airline: $('airline').value, flightNumber: $('flight-number').value,
    registration: $('registration').value, aircraftType: $('aircraft-type').value, coTravelers: $('co-travelers').value,
    departureTime: $('departure-time').value, arrivalDate: $('arrival-date').value, arrivalTime: $('arrival-time').value,
    durationMin: parseDuration($('duration').value), distKm: getDistance(from, to) || flights.find(f => f.id === id)?.distKm
  });
  const saved = flights;
  let fresh = [];
  try {
    const before = pgPreviewBase || pgEarned(progression());
    pgPreviewBase = before;
    flights = id && saved.some(f => f.id === id) ? saved.map(f => (f.id === id ? { ...f, ...cand, photo: f.photo, real: f.real } : f)) : [...saved, cand];
    const after = pgEarned(progression());
    fresh = [...after].filter(([k, it]) => !before.has(k) && it.kind !== 'mystery').map(([, it]) => it);
  } catch (e) { fresh = []; } finally { flights = saved; }
  box.hidden = !fresh.length;
  if (fresh.length) box.innerHTML = `<b>🎉 This flight will unlock</b><span>${fresh.map(it => `${it.kind === 'rank' ? '🏅' : it.icon} ${esc(it.title)}`).join(' · ')}</span>`;
}
// Called after a save: celebrates what the save unlocked
function celebrateNew(before) {
  if (!before) return;
  const after = pgEarned(progression());
  const fresh = [...after].filter(([id]) => !before.has(id)).map(([, it]) => it);
  // Levels first, then trophies; one family shows only its highest new level
  const best = {};
  fresh.filter(it => it.kind === 'level').forEach(it => { const k = it.title.split(': ')[0]; if (!best[k] || MEDALS.findIndex(m => m.k === it.medal) > MEDALS.findIndex(m => m.k === best[k].medal)) best[k] = it; });
  const list = [...fresh.filter(it => it.kind === 'rank'), ...Object.values(best).flatMap(it => [it, ladderItem(it.fam)]), ...fresh.filter(it => !['level', 'mystery', 'rank'].includes(it.kind)), ...fresh.filter(it => it.kind === 'mystery')];
  markMysterySeen([...after.values()].filter(it => it.kind === 'mystery').map(it => it.mid));
  if (list.length) celebrate(list);
}
// A badge of a flight sheet or of Progression, shaped for the animation
function pgReplayItem(b) {
  if (b.medal && b.fam) {
    const F = progression().fams.find(x => x.k === b.fam);
    const i = MEDALS.findIndex(m => m.k === b.medal);
    if (F && i >= 0) return pgLevelItem(F, i);
  }
  return { kind: b.kind || 'trophy', icon: b.icon, title: b.title, sub: b.sub, approx: b.approx, medal: b.medal };
}

const PGC_COLORS = {
  bronze: ['#F2B880', '#CD7F32', '#8C5523'], silver: ['#FFFFFF', '#C9CED6', '#8C96A3'], gold: ['#FFF1B8', '#F2C94C', '#B8860B'],
  platinum: ['#E6FBFF', '#8ED8E6', '#3E9BB0'], diamond: ['#F3EEFF', '#B8A6FF', '#7B61E8'], trophy: ['#FFE3C2', '#F6A15B', '#D4553A'],
  rank: ['#FFF3DC', '#E3C58C', '#74202C', '#C9A35E'],
  mystery: ['#F3EEFF', '#9C7BFF', '#2A1F55']
};
let pgcQueue = [], pgcIndex = 0, pgcStop = null;
function celebrate(items) {
  if (!items?.length) return;
  pgcQueue = items; pgcIndex = 0;
  let el = $('pg-celebrate');
  if (!el) {
    el = document.createElement('div');
    el.id = 'pg-celebrate';
    el.className = 'pgc';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', 'Achievement unlocked');
    el.innerHTML = '<canvas class="pgc-confetti" aria-hidden="true"></canvas><div class="pgc-stage"></div>';
    document.body.appendChild(el);
    // A tap moves on; inside a reading card (a ladder, a series), only "continue" or outside the card does
    el.addEventListener('click', e => {
      if (e.target.closest('.pgc-close')) return;
      if (e.target.closest('.pgc-ladder') && !e.target.closest('.pgc-tap')) return;
      pgcNext();
    });
    document.addEventListener('keydown', e => {
      if (!$('pg-celebrate')?.classList.contains('open')) return;
      if (e.key === 'Escape') { e.preventDefault(); pgcClose(); }
      else if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowRight') { e.preventDefault(); pgcNext(); }
      else if (e.key === 'ArrowLeft' && pgcIndex > 0) { e.preventDefault(); pgcIndex--; pgcShow(); }
    }, true);
  }
  el.classList.add('open');
  pgcShow();
}
// The ladder of one family: the levels reached (when, with which flight) and the ones ahead, with their date at the pace
// of the last five complete years. Shown after a level's animation, as the next card of the carousel.
const PACE_UNIT = { flights: ['flight', 'flights'], km: ['km', 'km'], hours: ['h', 'h'], long: ['long-haul flight', 'long-haul flights'],
  airports: ['new airport', 'new airports'], countries: ['new country', 'new countries'], continents: ['new continent', 'new continents'] };
function roseLadderHTML(P) {
  const R = P.rose;
  const rows = R.steps.map((s, i) => {
    const m = MEDALS[i], done = i < R.level, next = i === R.level;
    const left = i < 2 ? `${plural(Math.max(0, (i ? 26 : 20) - R.letters), 'letter', 'letters')} to go` : i < 4 ? `${plural(Math.max(0, [2, 4][i - 2] - R.coinN), 'corner', 'corners')} to go` : 'by plane or by boat';
    return `<li class="pgl${done ? ' done' : next ? ' next' : ''} pg-${m.k}"><span class="pgl-ic">${m.icon}</span><span><b>${m.name} · ${esc(s)}</b>
      <small>${done ? 'reached' : esc(left)}</small>${next ? `<span class="pg-bar"><i style="width:${(R.pct * 100).toFixed(1)}%"></i></span>` : ''}</span></li>`;
  }).join('');
  return `<div class="pgc-kicker">The ultimate challenge</div>
    <h2 class="pgc-title pgl-title"><span class="pgl-rose">${rankEmblemSVG(5)}</span>${esc(PG_ULTIMATE)}</h2>
    <p class="pgc-sub">${R.letters} of 26 letters · ${R.coinN} of 4 corners · Antarctica: ${R.antarctica ? 'yes' : 'not yet'}</p>
    <ol class="pgl-list">${rows}</ol>
    <div class="pg-coins">${R.coins.map(c => `<span class="${c.done ? 'on' : ''}" title="${esc(EXT_LABEL[c.k])}">${c.done ? '✅' : '⬜'} <b>${esc(c.code)}</b> ${esc(c.city)}</span>`).join('')}</div>
    <div class="pg-abc" aria-label="Alphabet: ${R.letters} of 26 letters">${R.alphabet.map(a => `<span class="${a.done ? 'on' : ''}">${a.L}</span>`).join('')}</div>
    <p class="pgl-note">A letter: the first letter of the IATA code of an airport in the logbook. The four corners: the northernmost, southernmost, easternmost and westernmost airports in the world. Antarctica: no scheduled flight goes there, so it counts by plane or by boat (add it in the Passport, "without a plane"). The levels come in order. This card does not count in the rank points: ${esc(PG_ULTIMATE)} = Legend + Diamond here.</p>`;
}
function ladderHTML(famKey) {
  const P = progression(), O = rankOutlook(P);
  if (famKey === 'rose') return roseLadderHTML(P);
  const F = P.fams.find(x => x.k === famKey);
  if (!F) return '';
  const rate = O.pace[F.k] || 0;
  const r = rate >= 10 ? fmtInt(rate) : String(Math.round(rate * 10) / 10);
  const paceTxt = rate > 0 ? `${r} ${rate > 1 ? PACE_UNIT[F.k][1] : PACE_UNIT[F.k][0]} per year` : `no ${PACE_UNIT[F.k][0]} in these five years`;
  const rows = F.steps.map((s, i) => {
    const m = MEDALS[i];
    if (i < F.level) {
      const f = F.crossed[i];
      return `<li class="pgl done pg-${m.k}"><span class="pgl-ic">${m.icon}</span><span><b>${m.name} · ${esc(F.fmt(s))}</b><small>${f ? `reached ${esc(f.date ? formatDate(f.date) : flightWhen(f))}, with ${esc(pgLabel(f))}` : 'reached'}</small></span></li>`;
    }
    const x = O.future.find(y => y.F.k === F.k && y.i === i);
    const next = i === F.level;
    return `<li class="pgl${next ? ' next' : ''} pg-${m.k}"><span class="pgl-ic">${m.icon}</span><span><b>${m.name} · ${esc(F.fmt(s))}</b>
      <small>${esc((F.fmtLeft || F.fmt)(s - F.v))} to go · <b>${esc(aboutYear(x?.eta))}</b>${x?.eta != null && x.eta - O.now <= 1 ? ' <span class="pg-soon">soon!</span>' : ''}</small>
      ${next ? `<span class="pg-bar"><i style="width:${(F.pct * 100).toFixed(1)}%"></i></span>` : ''}</span></li>`;
  }).join('');
  return `<div class="pgc-kicker">Your progress</div>
    <h2 class="pgc-title pgl-title">${F.icon} ${esc(F.name)}</h2>
    <p class="pgc-sub">Today: <b>${esc(F.fmt(F.v))}</b></p>
    ${famChartSVG(F, O)}
    <ol class="pgl-list">${rows}</ol>
    <p class="pgl-note">Dates at the pace of your last five years (${O.y0}-${O.y1}): ${esc(paceTxt)}. They change with every saved flight.</p>`;
}
const ladderItem = fam => ({ kind: 'ladder', fam });
// One series opened: what it counts, every tier with its date and flight, and the next ones (with a date when a pace exists)
function trackDetailHTML(key) {
  const P = progression(), O = rankOutlook(P);
  const T = P.tracks.find(x => x.key === key);
  if (!T) return '';
  pgcRefs = [];
  const rows = T.tiers.map(x => {
    const f = x.t?.f || x.f;
    if (x.done) return `<li class="pgl done"><span class="pgl-ic">✅</span><span><b>${esc(x.t?.title || x.label)}</b>
      <small>${f ? `${x.t?.approx ? '≈ ' : ''}${esc(f.date ? formatDate(f.date) : flightWhen(f))} · <button type="button" class="pgl-go" data-pgc-ref="${pgcRefs.push(f) - 1}">${esc(pgLabel(f))}</button>` : 'reached'}</small></span></li>`;
    const rate = T.pace ? O.measured[T.pace] : 0;
    const left = x.n != null && T.pace ? x.n - (T.pace === 'km' ? P.value.km : T.pace === 'flights' ? P.value.flights : P.value.airports) : null;
    const eta = left != null && rate > 0 ? O.now + left / rate : null;
    return `<li class="pgl"><span class="pgl-ic">⬜</span><span><b>${esc(x.label)}</b><small>${esc(x.sub && x.sub !== 'not yet' ? x.sub : 'not yet')}${eta != null ? ` · <b>${esc(aboutYear(eta))}</b>` : ''}</small></span></li>`;
  }).join('');
  const nDone = T.tiers.filter(x => x.done).length;
  return `<div class="pgc-kicker">${esc(T.group)}</div>
    <h2 class="pgc-title pgl-title">${T.icon} ${esc(T.name)}</h2>
    <p class="pgc-sub">${esc(T.value || '')} · ${nDone} of ${T.tiers.length}</p>
    <p class="pgl-how">${esc(T.how || '')}</p>
    <ol class="pgl-list">${rows}</ol>
    ${T.pace ? `<p class="pgl-note">Dates at the pace of your last five years (${O.y0}-${O.y1}).</p>` : ''}`;
}
let pgcRefs = [];   // flights linked from the open slide
// Ten years of one family, one bar a year, with the pace line (mean of the last five complete years)
function famChartSVG(F, O) {
  const ys = Array.from({ length: 10 }, (_, i) => O.y1 - 9 + i);
  const vals = ys.map(y => O.yearly[F.k]?.[y] || 0);
  const pace = O.measured[F.k] || 0, max = Math.max(1, pace, ...vals);
  const W = 300, H = 64, bw = W / ys.length;
  const bars = vals.map((v, i) => { const h = Math.round(v / max * (H - 14)); return `<rect x="${(i * bw + 3).toFixed(1)}" y="${H - 12 - h}" width="${(bw - 6).toFixed(1)}" height="${Math.max(h, v > 0 ? 2 : 0)}" rx="2" class="${ys[i] >= O.y0 ? 'win' : ''}"><title>${ys[i]}: ${esc(F.fmt(Math.round(v)))}</title></rect>`; }).join('');
  const py = H - 12 - pace / max * (H - 14);
  const labels = ys.map((y, i) => (i % 3 === 0 || i === ys.length - 1) ? `<text x="${(i * bw + bw / 2).toFixed(1)}" y="${H - 1}" text-anchor="middle">${String(y).slice(2)}</text>` : '').join('');
  return `<div class="pgl-chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(F.name)} per year, from ${ys[0]} to ${O.y1}">${bars}
      ${pace > 0 ? `<line x1="0" x2="${W}" y1="${py.toFixed(1)}" y2="${py.toFixed(1)}" class="pace"/>` : ''}${labels}</svg>
    <small>Per year, from ${ys[0]} to ${O.y1}. The line: your pace ${O.y0}-${O.y1}.</small></div>`;
}
function pgcShow() {
  const el = $('pg-celebrate'), it = pgcQueue[pgcIndex];
  if (!el || !it) return;
  const many0 = pgcQueue.length > 1;
  const foot = `<div class="pgc-foot">${many0 ? `<span class="pgc-dots">${pgcQueue.map((_, k) => `<i class="${k === pgcIndex ? 'on' : ''}"></i>`).join('')}</span>` : '<span></span>'}
      <span class="pgc-nav">${pgcIndex > 0 ? '<button type="button" class="pgc-prev" aria-label="Previous">‹</button>' : ''}<span class="pgc-tap">${pgcIndex < pgcQueue.length - 1 ? 'Tap to continue' : 'Tap to close'}</span></span></div>`;
  if (it.kind === 'ladder' || it.kind === 'track') {
    el.querySelector('.pgc-stage').innerHTML = `<div class="pgc-card pgc-ladder"><button type="button" class="pgc-close" aria-label="Close">✕</button>${it.kind === 'track' ? trackDetailHTML(it.key) : ladderHTML(it.fam)}${foot}</div>`;
    el.querySelectorAll('[data-pgc-ref]').forEach(b => { b.onclick = e => { e.stopPropagation(); const f = pgcRefs[+b.dataset.pgcRef]; pgcClose(); if (f) flightSheet(f); }; });
    el.querySelector('.pgc-close').onclick = e => { e.stopPropagation(); pgcClose(); };
    const pv = el.querySelector('.pgc-prev'); if (pv) pv.onclick = e => { e.stopPropagation(); pgcIndex--; pgcShow(); };
    el.querySelector('.pgc-close').focus({ preventScroll: true });
    return;
  }
  const tone = it.kind === 'mystery' ? 'mystery' : it.kind === 'rank' ? 'rank' : it.medal || 'trophy';
  const kicker = it.kind === 'rank' ? 'New rank' : it.kind === 'level' ? 'Level reached' : it.kind === 'record' ? 'New record' : it.kind === 'mystery' ? 'Mystery achievement unlocked' : 'Achievement unlocked';
  el.querySelector('.pgc-stage').innerHTML = `<div class="pgc-card pgc-${tone}">
      <button type="button" class="pgc-close" aria-label="Close">✕</button>
      <div class="pgc-kicker">${kicker}</div>
      <div class="pgc-medal-wrap"><div class="pgc-rays" aria-hidden="true"></div>
        <div class="pgc-medal"><span>${it.kind === 'rank' ? rankEmblemSVG(it.rank, 'pgc-emb') : it.kind === 'level' && it.famIcon ? it.famIcon : it.icon}</span>${it.kind === 'level' ? `<i class="pgc-medal-tag">${it.icon}</i>` : ''}${it.kind === 'mystery' ? '<b class="pgc-q" aria-hidden="true"><i>?</i><i>?</i></b>' : ''}</div></div>
      <h2 class="pgc-title">${it.approx ? '≈ ' : ''}${esc(it.title)}</h2>
      ${it.sub ? `<p class="pgc-sub">${esc(it.sub)}</p>` : ''}
      ${it.next ? `<p class="pgc-next">${esc(it.next)}</p>` : ''}
      ${foot}
    </div>`;
  el.querySelector('.pgc-close').onclick = e => { e.stopPropagation(); pgcClose(); };
  const pv = el.querySelector('.pgc-prev'); if (pv) pv.onclick = e => { e.stopPropagation(); pgcIndex--; pgcShow(); };
  el.querySelector('.pgc-close').focus({ preventScroll: true });
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (!reduce) {
    pgcConfetti(el.querySelector('.pgc-confetti'), PGC_COLORS[tone]);
    try { navigator.vibrate?.(it.kind === 'level' ? [40, 60, 90] : [30, 40, 50]); } catch (e) { /* no vibration here */ }
  }
}
function pgcNext() {
  if (pgcIndex < pgcQueue.length - 1) { pgcIndex++; pgcShow(); } else pgcClose();
}
function pgcClose() {
  const el = $('pg-celebrate');
  if (pgcStop) { pgcStop(); pgcStop = null; }
  if (el) el.classList.remove('open');
  pgcQueue = [];
}
// Confetti on a full-screen canvas: a burst from the medal, then a gentle fall
function pgcConfetti(canvas, colors) {
  if (pgcStop) pgcStop();
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const W = canvas.width = innerWidth * dpr, H = canvas.height = innerHeight * dpr;
  const cx = W / 2, cy = H * 0.42;
  const parts = Array.from({ length: 170 }, (_, i) => {
    const a = Math.random() * Math.PI * 2, v = (6 + Math.random() * 12) * dpr;
    return {
      x: cx, y: cy, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 6 * dpr, r: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.3,
      w: (6 + Math.random() * 6) * dpr, h: (3 + Math.random() * 4) * dpr, c: colors[i % colors.length], star: i % 9 === 0
    };
  });
  let raf = 0, t0 = performance.now(), alive = true;
  const step = now => {
    if (!alive) return;
    const t = (now - t0) / 1000;
    ctx.clearRect(0, 0, W, H);
    parts.forEach(p => {
      p.vx *= 0.985; p.vy = p.vy * 0.985 + 0.32 * dpr; p.x += p.vx; p.y += p.vy; p.r += p.vr;
      ctx.save(); ctx.globalAlpha = Math.max(0, 1 - Math.max(0, t - 2.2) / 1.2);
      ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.fillStyle = p.c;
      if (p.star) { ctx.beginPath(); for (let k = 0; k < 5; k++) { const ang = k * 4 * Math.PI / 5; ctx.lineTo(Math.cos(ang) * p.w, Math.sin(ang) * p.w); } ctx.fill(); }
      else ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.r * 2)));
      ctx.restore();
    });
    if (t < 3.4) raf = requestAnimationFrame(step); else ctx.clearRect(0, 0, W, H);
  };
  raf = requestAnimationFrame(step);
  pgcStop = () => { alive = false; cancelAnimationFrame(raf); ctx.clearRect(0, 0, W, H); };
}

// ─── Album: photos and short videos for the recaps, shared by the two logbooks ───
// album.json in the data repository: { items: [{ id, path, kind, w, h, dur, carnet, trip: { start, end, keys }, pick, role }] }
// An item belongs to a trip of the logbook that added it; it shows in the other logbook too when that one has one of the
// trip's flights (same day, same airports): photos of a trip taken together go into both recaps.
const ALBUM_FILE = 'album.json';
const MEDIA_MAX_MB = 20;
let album = { items: [] }, albumSha = null, albumLoaded = false;
async function loadAlbum() {
  try { const { doc, sha } = await readDataFile(ALBUM_FILE); album = doc && Array.isArray(doc.items) ? doc : { items: [] }; albumSha = sha; albumLoaded = true; }
  catch (e) { album = { items: [] }; albumSha = null; albumLoaded = false; throw e; }
}
function saveAlbum(message) {
  return queue(async () => {
    const body = utf8ToB64(JSON.stringify(album, null, 2) + '\n');
    try { albumSha = await putFile(ALBUM_FILE, body, message, albumSha); }
    catch (e) {
      if (e.status !== 409 && e.status !== 422) throw e;
      // Changed elsewhere meanwhile (the other logbook, another device): take the latest and apply this change again
      const mine = album;
      const { doc, sha } = await readDataFile(ALBUM_FILE);
      const theirs = doc && Array.isArray(doc.items) ? doc.items : [];
      const byId = new Map(theirs.map(x => [x.id, x]));
      mine.items.forEach(x => byId.set(x.id, x));
      album = { ...(doc || {}), music: { ...(doc?.music || {}), ...(mine.music || {}) }, ranks: { ...(doc?.ranks || {}), ...(mine.ranks || {}) }, items: [...byId.values()].filter(x => !mine.removed?.includes(x.id)) };
      albumSha = await putFile(ALBUM_FILE, utf8ToB64(JSON.stringify(album, null, 2) + '\n'), message, sha);
    }
  });
}
const flightKeyOf = f => `${f.date}|${f.from}|${f.to}`;
// The trips of a year in the open logbook, with the keys of their flights
function yearTrips(Y) {
  const ys = String(Y);
  return [...buildTrips().map(t => ({ title: t.places.join(', '), start: t.start, end: t.end, flights: t.flights, countries: t.countries })),
    ...memoryJournalTrips().filter(t => t.allDated).map(t => ({ title: t.title, start: t.dStart, end: t.dEnd, flights: t.flights, countries: t.countries }))]
    .filter(t => t.start.startsWith(ys) || t.end.startsWith(ys)).sort((a, b) => a.start.localeCompare(b.start))
    .map(t => ({ ...t, keys: t.flights.filter(f => !f.memory).map(flightKeyOf) }));
}
// The items that belong to a trip of this logbook (added here, or sharing a flight with it)
function tripItems(t) {
  return album.items.filter(x => (x.carnet === carnet && x.trip.start === t.start && x.trip.end === t.end) || x.trip.keys.some(k => t.keys.includes(k)))
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id));
}
const isPicked = x => x.pick?.[carnet] !== false;
const mediaCache = new Map();
async function mediaURL(x) {
  if (mediaCache.has(x.path)) return mediaCache.get(x.path);
  const r = await ghFetch(ghUrl(x.path) + refQuery(), {}, true);
  const url = URL.createObjectURL(new Blob([await r.arrayBuffer()], { type: x.kind === 'video' || x.kind === 'audio' ? (x.type || (x.kind === 'audio' ? 'audio/mpeg' : 'video/mp4')) : 'image/jpeg' }));
  mediaCache.set(x.path, url);
  return url;
}
const fileToB64 = file => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.onerror = rej; fr.readAsDataURL(file); });
const videoMeta = file => new Promise(res => {
  const v = document.createElement('video'); v.preload = 'metadata'; v.muted = true;
  v.onloadedmetadata = () => { res({ dur: Math.round(v.duration * 10) / 10, w: v.videoWidth, h: v.videoHeight }); URL.revokeObjectURL(v.src); };
  v.onerror = () => res({});
  v.src = URL.createObjectURL(file);
});
const imgSize = dataUrl => new Promise(res => { const i = new Image(); i.onload = () => res({ w: i.width, h: i.height }); i.onerror = () => res({}); i.src = dataUrl; });

// The album screen: the trips of the year, their photos and videos; add, keep in the recap or not, pick the backgrounds
// The album is open all year on the current year: photos can be added after each trip, while the recap of the year
// stays hidden until 1 December. The years of the album: those of the recaps, plus the current year once a trip has begun.
const tripsSoFar = Y => { const t = todayISO(); return yearTrips(Y).filter(x => x.start <= t); };
function albumYears() {
  const y = +todayISO().slice(0, 4);
  const out = recapYears().filter(Y => flights.some(f => f.date.startsWith(String(Y))));
  if (!out.includes(y) && tripsSoFar(y).length) out.push(y);
  return out;
}
const albumYear = () => albumYears().slice(-1)[0] ?? lastRecapYear();
async function openAlbum(Y = albumYear()) {
  showStatPopup(`📷 Photos and videos for the ${Y} recap`, '<p class="muted">Loading the album…</p>');
  $('stat-popup-modal').querySelector('.modal').classList.add('al-wide');
  try { await loadAlbum(); } catch (e) { $('stat-popup-body').innerHTML = `<p class="muted">The album could not be read. ${esc(e.message || '')}</p>`; return; }
  renderAlbum(Y);
}
function renderAlbum(Y) {
  const body = $('stat-popup-body');
  if (!body) return;
  $('stat-popup-title').textContent = `📷 Photos and videos for the ${Y} recap`;
  const thisYear = +todayISO().slice(0, 4), early = Y === thisYear && !recapYears().includes(Y);
  const trips = Y === thisYear ? tripsSoFar(Y) : yearTrips(Y);
  const years = albumYears();
  const role = r => album.items.find(x => x.role?.[carnet] === r && trips.some(t => tripItems(t).includes(x)));
  body.innerHTML = `<div class="al">
    ${years.length > 1 ? `<div class="pills al-years" role="group" aria-label="Album year">${years.map(y => `<button type="button" class="pill${y === Y ? ' on' : ''}" aria-pressed="${y === Y}" onclick="renderAlbum(${y})">${y}</button>`).join('')}</div>` : ''}
    ${early ? `<p class="al-early">🎁 The ${Y} recap will appear on December 1. Until then, add the photos of each trip when you get back: they will be waiting for you there.</p>` : ''}
    <p class="muted al-intro">Add photos and short videos (${MEDIA_MAX_MB} MB at most) to your ${Y} trips. They go into the recap, trip by trip. ${otherCarnets().length ? 'Those from a trip taken together also go into the recaps of the other travelers on that trip.' : ''} Also choose the background of the opening screen and of the closing screen.</p>
    <div class="al-roles">🎬 Opening: <b>${role('intro') ? 'chosen' : 'none'}</b> · 🏁 End: <b>${role('outro') ? 'chosen' : 'none'}</b></div>
    <div class="al-music">🎵 Recap music: <b>${esc(album.music?.[carnet]?.name || 'none')}</b>
      <label class="btn btn-ghost btn-sm al-add">${album.music?.[carnet] ? 'Change' : 'Choose a file'}<input type="file" accept="audio/*" hidden data-al-music></label>
      ${album.music?.[carnet] ? '<button type="button" class="btn btn-ghost btn-sm" data-al-music-del>Remove</button>' : ''}
      <small class="muted">MP3 or M4A, 15 MB at most. It starts at the first tap.</small></div>
    ${trips.map((t, ti) => {
      const items = tripItems(t);
      return `<section class="al-trip">
        <div class="al-head"><div><b>${esc(t.title || 'Trip')}</b><small>${esc(formatDate(t.start))} → ${esc(formatDate(t.end))} · ${t.countries.map(cc => countryFlag(cc)).join(' ')}</small></div>
          <label class="btn btn-ghost btn-sm al-add">＋ Add<input type="file" accept="image/*,video/*" multiple hidden data-al-add="${ti}"></label></div>
        <div class="al-grid">${items.length ? items.map((x, k) => `<figure class="al-item${isPicked(x) ? '' : ' off'}" data-al-id="${esc(x.id)}">
            <div class="al-thumb" data-al-thumb="${esc(x.id)}">${x.kind === 'video' ? '🎞' : '🖼'}</div>
            <figcaption>
              <label><input type="checkbox" data-al-pick="${esc(x.id)}" ${isPicked(x) ? 'checked' : ''}> In the recap</label>
              <span class="al-roles-btn"><button type="button" data-al-move="-1" data-id="${esc(x.id)}" title="Earlier in the recap"${k ? '' : ' disabled'}>◀</button><button type="button" data-al-move="1" data-id="${esc(x.id)}" title="Later in the recap"${k < items.length - 1 ? '' : ' disabled'}>▶</button>${x.kind === 'photo' ? `<button type="button" class="${x.role?.[carnet] === 'intro' ? 'on' : ''}" data-al-role="intro" data-id="${esc(x.id)}" title="Background of the opening screen">🎬</button><button type="button" class="${x.role?.[carnet] === 'outro' ? 'on' : ''}" data-al-role="outro" data-id="${esc(x.id)}" title="Background of the closing screen">🏁</button>` : `<small>${x.dur ? `${Math.round(x.dur)} s` : 'video'}</small>`}${x.carnet === carnet ? `<button type="button" data-al-del="${esc(x.id)}" title="Remove from the album">🗑</button>` : ''}</span>
            </figcaption></figure>`).join('') : '<p class="muted al-empty">No photo yet.</p>'}</div>
      </section>`;
    }).join('') || '<p class="muted">No trip this year.</p>'}
    <p class="muted al-status" id="al-status"></p>
  </div>`;
  // thumbnails, loaded one by one
  body.querySelectorAll('[data-al-thumb]').forEach(async el => {
    const x = album.items.find(i => i.id === el.dataset.alThumb);
    try { const url = await mediaURL(x); if (!el.isConnected) return; el.innerHTML = x.kind === 'video' ? `<video src="${url}" muted playsinline preload="metadata"></video>` : `<img src="${url}" alt="">`; } catch (e) { el.textContent = '⚠'; }
  });
  const status = m => { const s = $('al-status'); if (s) s.textContent = m; };
  body.querySelectorAll('[data-al-add]').forEach(inp => {
    inp.onchange = async () => {
      const t = trips[+inp.dataset.alAdd], files = [...inp.files];
      for (let k = 0; k < files.length; k++) {
        const file = files[k];
        status(`Uploading ${k + 1} of ${files.length}…`);
        try {
          const id = uid();
          let item;
          if (file.type.startsWith('video/')) {
            if (file.size > MEDIA_MAX_MB * 1048576) { showToast(`"${file.name}" is larger than ${MEDIA_MAX_MB} MB: shorten the video.`, true); continue; }
            const meta = await videoMeta(file);
            const ext = /quicktime/.test(file.type) ? 'mov' : /webm/.test(file.type) ? 'webm' : 'mp4';
            const path = `videos/${id}.${ext}`;
            await queue(async () => putFile(path, await fileToB64(file), `Recap video: ${t.title}`));
            item = { id, path, kind: 'video', type: file.type || 'video/mp4', ...meta };
          } else {
            const dataUrl = await resizeImage(file, 1600, 0.82);
            const size = await imgSize(dataUrl);
            const path = `photos/album/${id}.jpg`;
            await queue(() => putFile(path, dataUrl.split(',')[1], `Recap photo: ${t.title}`));
            mediaCache.set(path, dataUrl);
            item = { id, path, kind: 'photo', ...size };
          }
          album.items.push({ ...item, carnet, added: todayISO(), trip: { start: t.start, end: t.end, keys: t.keys }, pick: {}, role: {}, order: Date.now() });
          await saveAlbum(`Album: ${t.title}`);
        } catch (e) { showToast(`"${file.name}" could not be added. ${e.message || ''}`, true); }
      }
      status('');
      renderAlbum(Y);
    };
  });
  body.querySelectorAll('[data-al-move]').forEach(b => {
    b.onclick = async () => {
      // The order inside a trip: swap with the neighbor, then number the trip's items again
      const t = trips.find(tr => tripItems(tr).some(i => i.id === b.dataset.id));
      const items = tripItems(t), k = items.findIndex(i => i.id === b.dataset.id), j = k + Number(b.dataset.alMove);
      if (j < 0 || j >= items.length) return;
      [items[k], items[j]] = [items[j], items[k]];
      items.forEach((i, n) => { i.order = n; });
      renderAlbum(Y);
      try { await saveAlbum('Album: photo order'); } catch (e) { showToast(`Not saved. ${e.message || ''}`, true); }
    };
  });
  const mus = body.querySelector('[data-al-music]');
  if (mus) mus.onchange = async () => {
    const file = mus.files[0];
    if (!file) return;
    if (file.size > 15 * 1048576) { showToast('The music file is larger than 15 MB.', true); return; }
    status('Uploading the music…');
    try {
      const id = uid(), ext = (file.name.split('.').pop() || 'mp3').toLowerCase().replace(/[^a-z0-9]/g, '') || 'mp3';
      const path = `music/${id}.${ext}`;
      await queue(async () => putFile(path, await fileToB64(file), `Recap music (${CARNETS[carnet].label})`));
      const old = album.music?.[carnet];
      album.music = { ...(album.music || {}), [carnet]: { path, name: file.name, type: file.type || 'audio/mpeg' } };
      await saveAlbum('Album: recap music');
      if (old?.path && !Object.values(album.music).some(m => m?.path === old.path)) deletePhoto(old.path, 'Removing the old music');
    } catch (e) { showToast(`Music not added. ${e.message || ''}`, true); }
    status('');
    renderAlbum(Y);
  };
  const musDel = body.querySelector('[data-al-music-del]');
  if (musDel) musDel.onclick = async () => {
    const old = album.music?.[carnet];
    album.music = { ...(album.music || {}), [carnet]: null };
    try { await saveAlbum('Album: music removed'); if (old?.path && !Object.values(album.music).some(m => m?.path === old.path)) deletePhoto(old.path, 'Removing the music'); } catch (e) { showToast(`Not saved. ${e.message || ''}`, true); }
    renderAlbum(Y);
  };
  body.querySelectorAll('[data-al-pick]').forEach(cb => {
    cb.onchange = async () => {
      const x = album.items.find(i => i.id === cb.dataset.alPick);
      x.pick = { ...(x.pick || {}), [carnet]: cb.checked };
      cb.closest('.al-item').classList.toggle('off', !cb.checked);
      try { await saveAlbum('Album: recap selection'); } catch (e) { showToast(`Not saved. ${e.message || ''}`, true); }
    };
  });
  body.querySelectorAll('[data-al-role]').forEach(b => {
    b.onclick = async () => {
      const r = b.dataset.alRole, x = album.items.find(i => i.id === b.dataset.id);
      const on = x.role?.[carnet] === r;
      album.items.forEach(i => { if (i.role?.[carnet] === r) i.role = { ...i.role, [carnet]: '' }; });
      if (!on) x.role = { ...(x.role || {}), [carnet]: r };
      try { await saveAlbum(`Album: ${r === 'intro' ? 'opening' : 'closing'} background`); } catch (e) { showToast(`Not saved. ${e.message || ''}`, true); }
      renderAlbum(Y);
    };
  });
  body.querySelectorAll('[data-al-del]').forEach(b => {
    b.onclick = async () => {
      if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Sure?'; setTimeout(() => { if (b.isConnected) { b.dataset.sure = ''; b.textContent = '🗑'; } }, 3000); return; }
      const x = album.items.find(i => i.id === b.dataset.alDel);
      album.items = album.items.filter(i => i !== x);
      album.removed = [...(album.removed || []), x.id];
      try { await saveAlbum('Album: a photo removed'); delete album.removed; deletePhoto(x.path, 'Removing a photo from the album'); } catch (e) { showToast(`Not saved. ${e.message || ''}`, true); }
      renderAlbum(Y);
    };
  });
}

// ═══════════════════════════════════════
//  YEARLY RECAP (like a music app's yearly story)
// ═══════════════════════════════════════
// A full-screen story: tap on the right to go on, on the left to go back, hold to pause. Static screens wait for a tap;
// animated screens play by themselves, then move on. Computed live from the logbook (prototype, 2026 only, no photos yet).
// The recap years: from 2026 (the first one), each year until the last one ended, plus the current year from 1 December
function recapYears() {
  const t = todayISO(), y = +t.slice(0, 4), out = [];
  for (let Y = 2026; Y < y || (Y === y && t.slice(5, 7) === '12'); Y++) out.push(Y);
  return out;
}
const lastRecapYear = () => recapYears().slice(-1)[0];

function recapData(Y) {
  const P = progression();
  const ys = String(Y);
  const yf = flights.filter(f => f.date.startsWith(ys)).sort((a, b) => (a.date + (a.departureTime || a.schedDep || '')).localeCompare(b.date + (b.departureTime || b.schedDep || '')));
  if (!yf.length) return { Y, n: 0 };
  const km = yf.reduce((s, f) => s + (f.distKm || 0), 0);
  const mins = yf.reduce((s, f) => s + durMinutes(f), 0);
  const homeAt = d => { const h = [...homes].reverse().find(x => x.from <= d) || homes[0]; return h ? city(h.airport) : city(homeAirport()); };
  const home = homeAt(`${ys}-06-15`);
  const count = (list, key) => { const m = {}; list.forEach(x => { const k = key(x); if (k) m[k] = (m[k] || 0) + 1; }); return Object.entries(m).sort((a, b) => b[1] - a[1]); };
  // Destinations: the arrival city, home excluded
  // A connection (the next flight leaves soon from there) is not a destination
  const dests = count(yf.filter((f, i) => !isConnection(f, yf[i + 1])), f => (city(f.to) !== homeAt(f.date) ? city(f.to) : null));
  const destCode = c => yf.find(f => city(f.to) === c)?.to;
  // What came first this year, over the whole logbook in time order
  const visited = new Set(countryInfo().visited.map(r => r.cc));
  const firstC = {}, firstA = {}, firstL = {}, firstT = {};
  P.ordered.forEach(f => {
    const y = String(f.date || f.year || '').slice(0, 4);
    [f.from, f.to].forEach(c => { if (!(c in firstA)) firstA[c] = y; const cc = AIRPORTS[c]?.country; if (cc && visited.has(cc) && !(cc in firstC)) firstC[cc] = y; });
    if (f.airline && !(f.airline in firstL)) firstL[f.airline] = y;
    if (f.aircraftType && !(f.aircraftType in firstT)) firstT[f.aircraftType] = y;
  });
  const newOf = m => Object.keys(m).filter(k => m[k] === ys);
  const countries = [...new Set(yf.flatMap(f => [f.from, f.to]).map(c => AIRPORTS[c]?.country).filter(cc => cc && visited.has(cc)))];
  const longest = yf.reduce((a, b) => ((b.distKm || 0) > (a.distKm || 0) ? b : a));
  const night = yf.filter(f => { const t = f.departureTime || f.schedDep; if (!t) return false; const h = +t.slice(0, 2); return h >= 22 || h < 5; });
  const people = count(yf.flatMap(f => (f.coTravelers || '').split(',').map(p => p.trim()).filter(p => p && !/^(seule?|alone)$/i.test(p))), p => p);
  // Trips of the year, as the Journal shows them
  const trips = [...buildTrips().filter(t => t.start.startsWith(ys) || t.end.startsWith(ys)).map(t => ({ title: t.places.join(', '), start: t.start, end: t.end, n: t.flights.length, km: t.km, countries: t.countries })),
    ...memoryJournalTrips().filter(t => t.allDated && (t.dStart.startsWith(ys))).map(t => ({ title: t.title, start: t.dStart, end: t.dEnd, n: t.flights.length, km: t.km, countries: t.countries }))]
    .sort((a, b) => a.start.localeCompare(b.start));
  // Achievements of the year: the ones whose flight is in this year (levels included)
  const earned = [];
  P.badges.forEach((list, key) => { const f = flights.find(x => x.id === key); if (f && f.date.startsWith(ys)) list.forEach(b => earned.push({ ...b, f })); });
  earned.sort((a, b) => a.f.date.localeCompare(b.f.date));
  // The traveler of the year
  const pairs = count(yf, f => [city(f.from), city(f.to)].sort().join(' ↔ '));
  const longHaul = yf.filter(f => (f.distKm || 0) >= LONG_HAUL_KM).length;
  const nNewC = newOf(firstC).length;
  // The recap speaks to the traveler: the names agree with the traveler's gender (config.json)
  const g = (m, f) => (CARNETS[carnet]?.fem ? f : m);
  const profile = pairs[0] && pairs[0][1] / yf.length >= 0.4 ? { name: g('Commuter', 'Commuter'), line: `${pairs[0][0]}: ${plural(pairs[0][1], 'flight', 'flights')} out of ${yf.length}. You know the way by heart.` }
    : longHaul >= 2 && nNewC >= 2 ? { name: g('Long-haul explorer', 'Long-haul explorer'), line: `${plural(longHaul, 'long-haul flight', 'long-haul flights')} and ${plural(nNewC, 'new country', 'new countries')}.` }
    : nNewC >= 3 ? { name: g('Explorer', 'Explorer'), line: `${plural(nNewC, 'new country', 'new countries')} this year.` }
    : countries.length >= 6 ? { name: g('Globetrotter', 'Globetrotter'), line: `${countries.length} countries in one year.` }
    : { name: g('Loyal traveler', 'Loyal traveler'), line: `${plural(yf.length, 'flight', 'flights')}, and always ready to go again.` };
  return {
    Y, n: yf.length, flights: yf, km, mins, home, dests, destCode, countries,
    newCountries: newOf(firstC), newAirports: newOf(firstA).filter(c => AIRPORTS[c]), newAirlines: newOf(firstL), newTypes: newOf(firstT),
    airlines: count(yf, f => f.airline), types: count(yf, f => f.aircraftType), longest, night, people, trips, earned, profile,
    rank: P.ultimate ? 5 : P.rankIdx, rankName: RANK_NAMES()[P.ultimate ? 5 : P.rankIdx], who: CARNETS[carnet].label,
    // From the album: the chosen photos and videos of each trip, and the background photos of the first and last screens
    ...recapAlbumPart(Y),
    compare: recapCompare(Y, yf.length, km, countries.length, visited),
    records: recapRecords(ys, yf, P),
    next: recapNext(+Y, P)
  };
}
// What may come next year, at the pace of the last five years: the levels of the families, the next rank,
// and the milestones that have a pace (flights, distance, airports). The mystery achievements never show.
function recapNext(Y, P) {
  const O = rankOutlook(P), end = Y + 2, out = [];
  const when = eta => { const y = Math.floor(eta), f = eta - y; return y < Y + 1 ? `by the end of ${Y}` : `${f < 0.34 ? 'early' : f < 0.67 ? 'mid-' : 'late'}${f >= 0.34 && f < 0.67 ? '' : ' '}${y}`; };
  const seen = new Set();
  O.future.forEach(x => {
    if (x.eta == null || x.eta >= end || x.eta < O.now) return;
    seen.add(`${x.F.k}|${x.s}`);
    out.push({ eta: x.eta, icon: MEDALS[x.i].icon, title: `${x.F.name}: ${MEDALS[x.i].name}`, sub: `${x.F.fmt(x.s)} · ${stepInWords(x)}`, when: when(x.eta) });
  });
  const nextRank = O.ranks.find(r => !r.reached);
  if (nextRank?.eta != null && nextRank.eta < end) out.push({ eta: nextRank.eta + 0.001, icon: '🏅', title: `${RANK_NAMES()[nextRank.r]} rank`, sub: `${plural(nextRank.need, 'more level', 'more levels')}`, when: when(nextRank.eta) });
  P.tracks.forEach(T => {
    if (!T.pace) return;
    const x = T.tiers.find(t => !t.done && t.n != null);
    if (!x) return;
    const have = T.pace === 'km' ? P.value.km : T.pace === 'flights' ? P.value.flights : P.value.airports;
    const rate = O.measured[T.pace], left = x.n - have;
    if (!(rate > 0) || left <= 0) return;
    const eta = O.now + left / rate;
    const famK = { km: 'km', flights: 'flights', airports: 'airports' }[T.pace];
    if (eta >= end || seen.has(`${famK}|${x.n}`)) return;
    out.push({ eta, icon: T.icon, title: `${T.name}: ${x.label}`, sub: `${T.pace === 'km' ? `${fmtInt(left)} km` : T.pace === 'flights' ? plural(left, 'flight', 'flights') : plural(left, 'airport', 'airports')} to go`, when: when(eta) });
  });
  // Within reach, without a pace: one or two more (flights, airports, airlines, capitals...), or the one month still missing
  const MONTH_FULL = Object.fromEntries(MONTHS_SHORT.map((m, i) => [m.toLowerCase(), MONTHS[i]]));
  const near = [];
  const today = todayISO(), h = [...homes].reverse().find(x => x.from <= today) || homes[0];
  const homeCity = h ? city(h.airport) : city(homeAirport());
  P.tracks.forEach(T => {
    const x = T.tiers.find(t => !t.done);
    if (!x) return;
    if (T.group === 'Shuttles' && !T.name.split(' ↔ ').includes(homeCity)) return;   // a shuttle counts only from home
    const dated = out.some(o => o.title === `${T.name}: ${x.label}`) || (T.pace && seen.has(`${T.pace}|${x.n}`));
    if (dated) return;
    // the tier's text starts with what is left ("5 more", "2 flights to go", "120 m to go"), whatever the digit grouping
    const m = String(x.sub || '').match(/^(?:still )?(\d{1,3}(?:[,.\u00a0\u202f ]\d{3})+|\d+)(?: ([a-z]+))?/i);
    const left = m ? Number(m[1].replace(/\D/g, '')) : null;
    const unit = T.group === 'Shuttles' || T.name === 'Number of flights' ? ['flight', 'flights'] : T.name === 'Night flights' ? ['night flight', 'night flights']
      : T.name === 'Flag carriers' ? ['country', 'countries'] : T.group === 'Airlines' ? ['airline', 'airlines'] : T.name === 'Capitals' ? ['capital', 'capitals']
      : T.name === 'Manufacturers' ? ['manufacturer', 'manufacturers'] : T.name === 'My airport' ? ['visit', 'visits'] : T.name === 'Airports' ? ['airport', 'airports'] : null;
    if (m && left <= 2 && !/^(km|m)$/.test(m[2] || '')) near.push({ left, icon: T.icon, title: `${T.name}: ${x.label}`, sub: unit ? `${plural(left, unit[0], unit[1])} to go` : x.sub, when: 'within reach' });
    else if (T.name === 'Twelve months' && T.tiers.filter(t => !t.done).length === 1) near.push({ left: 1, icon: T.icon, title: 'Twelve months', sub: `only ${MONTH_FULL[String(x.label).toLowerCase()] || x.label} is missing`, when: 'within reach' });
  });
  near.sort((a, b) => a.left - b.left);
  return [...out.sort((a, b) => a.eta - b.eta), ...near].slice(0, 5);
}
// The year against the other years. Totals per year as in Statistics: dated flights, and flights of the history
// whose year is remembered; the recap's own year keeps the recap's figures
function recapCompare(Y, n, km, nCountries, visited) {
  const by = {};
  const add = (y, k, d) => { const o = by[y] = by[y] || { n: 0, km: 0 }; o.n += k; o.km += d; };
  flights.forEach(f => add(+f.date.slice(0, 4), 1, f.distKm || 0));
  routes.forEach(r => (r.known || []).forEach(k => { if (k.year) add(+k.year, k.n, k.n * r.distKm); }));
  by[Y] = { n, km };
  const years = Object.keys(by).map(Number).filter(y => y <= Y && by[y].n > 0).sort((a, b) => a - b);
  if (years.length < 2) return null;
  const cOf = y => new Set(flights.filter(f => f.date.startsWith(String(y))).flatMap(f => [f.from, f.to]).map(c => AIRPORTS[c]?.country).filter(cc => cc && visited.has(cc))).size;
  const prev = by[Y - 1] || { n: 0, km: 0 };
  const rank = years.slice().sort((a, b) => by[b].km - by[a].km).indexOf(Y) + 1;
  const bars = [];
  for (let y = years[0]; y <= Y; y++) bars.push({ y, km: by[y]?.km || 0 });
  return { bars, rank, count: years.length, lastBigger: years.filter(y => y < Y && by[y].km > km).pop(), prev: { y: Y - 1, n: prev.n, km: prev.km, countries: cOf(Y - 1) }, now: { n, km, countries: nCountries } };
}
// Records beaten this year, against everything before it (dated flights, remembered flights, the undated history)
function recapRecords(ys, yf, P) {
  const before = [...P.ordered.filter(f => { const y = String(f.date || f.year || '').slice(0, 4); return y && y < ys; }), ...routes];
  if (!before.length) return [];
  const el = c => AIRPORTS[c]?.elev, lat = c => AIRPORTS[c]?.lat;
  const dist = f => f.distKm || getDistance(f.from, f.to);
  const best = (list, val, cmp) => list.reduce((b, f) => { const v = val(f); return Number.isFinite(v) && (b == null || cmp(v, b.v)) ? { v, f } : b; }, null);
  const pick = (f, pickFn) => [f.from, f.to].filter(c => AIRPORTS[c]).reduce((a, c) => (a == null || pickFn(c, a) ? c : a), null);
  const out = [];
  // a record counts when it beats the old one by a real margin (not 0.1° further north)
  const test = (icon, title, val, higher, show, margin) => {
    const cmp = higher ? (a, b) => a > b : (a, b) => a < b;
    const now = best(yf, val, cmp), was = best(before, val, cmp);
    if (now && was && Math.abs(now.v - was.v) >= margin && cmp(now.v, was.v)) out.push({ icon, title, ...show(now, was) });
  };
  test('📏', 'Your longest flight', dist, true, (a, b) => ({ what: `${city(a.f.from)} → ${city(a.f.to)}`, value: `${fmtInt(a.v)} km`, old: `${city(b.f.from)} → ${city(b.f.to)}, ${fmtInt(b.v)} km` }), 50);
  const north = f => Math.max(...[f.from, f.to].map(lat).filter(Number.isFinite)), south = f => Math.min(...[f.from, f.to].map(lat).filter(Number.isFinite));
  const deg = v => `${Math.abs(v).toFixed(1)}° ${v < 0 ? 'S' : 'N'}`;
  test('⬆️', 'Farthest north', north, true, (a, b) => ({ what: city(pick(a.f, (c, x) => lat(c) > lat(x))), value: deg(a.v), old: `${city(pick(b.f, (c, x) => lat(c) > lat(x)))}, ${deg(b.v)}` }), 0.5);
  test('⬇️', 'Farthest south', south, false, (a, b) => ({ what: city(pick(a.f, (c, x) => lat(c) < lat(x))), value: deg(a.v), old: `${city(pick(b.f, (c, x) => lat(c) < lat(x)))}, ${deg(b.v)}` }), 0.5);
  const high = f => Math.max(...[f.from, f.to].map(el).filter(Number.isFinite)), low = f => Math.min(...[f.from, f.to].map(el).filter(Number.isFinite));
  test('🏔', 'Highest airport', high, true, (a, b) => ({ what: city(pick(a.f, (c, x) => (el(c) ?? -1e9) > (el(x) ?? -1e9))), value: `${fmtInt(a.v)} m`, old: `${city(pick(b.f, (c, x) => (el(c) ?? -1e9) > (el(x) ?? -1e9)))}, ${fmtInt(b.v)} m` }), 50);
  test('🏖', 'Lowest airport', low, false, (a, b) => ({ what: city(pick(a.f, (c, x) => (el(c) ?? 1e9) < (el(x) ?? 1e9))), value: `${fmtInt(a.v)} m`, old: `${city(pick(b.f, (c, x) => (el(c) ?? 1e9) < (el(x) ?? 1e9)))}, ${fmtInt(b.v)} m` }), 50);
  return out;
}

// The map of the year: the world cropped to the year's flights, each flight drawn in turn (CSS, so a pause stops it)
function recapMapSVG(R, stepS) {
  const X = lon => (lon - MINI.x0) * MINI.k, Yp = lat => (MINI.y0 - lat) * MINI.k;
  const codes = [...new Set(R.flights.flatMap(f => [f.from, f.to]))].filter(c => AIRPORTS[c]);
  const xs = codes.map(c => X(AIRPORTS[c].lon)), ys = codes.map(c => Yp(AIRPORTS[c].lat));
  let x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const pad = Math.max(24, (x1 - x0) * 0.12, (y1 - y0) * 0.12);
  x0 -= pad; x1 += pad; y0 -= pad; y1 += pad;
  // a portrait screen: make the box at least as tall as 0.8 × its width
  const w = x1 - x0, h = Math.max(y1 - y0, w * 0.8), cy = (y0 + y1) / 2;
  const vb = `${x0.toFixed(1)} ${(cy - h / 2).toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)}`;
  const arcs = R.flights.map((f, i) => {
    const a = AIRPORTS[f.from], b = AIRPORTS[f.to];
    if (!a || !b) return '';
    const pts = f.from === f.to ? [[a.lat, a.lon], [a.lat + 0.3, a.lon + 0.3], [a.lat, a.lon]] : greatCirclePoints(a.lat, a.lon, b.lat, b.lon, 40);
    let d = '', prev = null;
    pts.forEach(([la, lo]) => { if (prev != null && Math.abs(lo - prev) > 180) lo += lo < prev ? 360 : -360; d += (d ? 'L' : 'M') + X(lo).toFixed(1) + ' ' + Yp(la).toFixed(1); prev = lo; });
    return `<path class="rc-arc" pathLength="1" d="${d}" style="animation-delay:${(0.6 + i * stepS).toFixed(2)}s"/>`;
  }).join('');
  const dots = codes.map((c, i) => `<circle class="rc-dot" cx="${X(AIRPORTS[c].lon).toFixed(1)}" cy="${Yp(AIRPORTS[c].lat).toFixed(1)}" r="${(w / 160).toFixed(2)}"/>`).join('');
  // The names, once the flights are drawn: the countries of the year (in capitals, faint), then the cities next to their dot
  const top = cy - h / 2, fs = w / 34, late = (0.8 + R.flights.length * stepS).toFixed(2);
  const inBox = (x, y, half) => [Math.min(x0 + w - half - fs * 0.3, Math.max(x0 + half + fs * 0.3, x)), Math.min(top + h - fs, Math.max(top + fs * 1.2, y))];
  const countryLabel = cc => {
    const ctr = countryCenter(cc);
    if (!ctr) return '';
    const name = countryName(cc).toUpperCase(), half = name.length * fs * 0.36, hh = fs * 0.8;
    // the middle of the country, or a little above or below it, where no city name is
    let pos = null;
    for (const dy of [0, -1.4, 1.4, -2.8, 2.8]) {
      const [x, y] = inBox(X(ctr[0]), Yp(ctr[1]) + dy * fs, half);
      const box = [x - half, y - hh, x + half, y + fs * 0.2];
      if (!placed.some(b => !(box[2] < b[0] || box[0] > b[2] || box[3] < b[1] || box[1] > b[3]))) { pos = [x, y]; placed.push(box); break; }
    }
    if (!pos) return '';
    const [x, y] = pos;
    return `<text class="rc-lbl rc-lbl-cc" x="${x.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="middle" font-size="${(fs * 0.78).toFixed(2)}" letter-spacing="${(fs * 0.12).toFixed(2)}" fill="#ffffff" fill-opacity="0.38" font-family="Inter, system-ui, sans-serif" font-weight="700" style="animation-delay:${late}s">${esc(name)}</text>`;
  };
  // one name per city (two airports of the same city share it), on the side with more room
  const cities = new Map();
  codes.forEach(c => { const a = AIRPORTS[c], k = a.city; if (!cities.has(k)) cities.set(k, []); cities.get(k).push([X(a.lon), Yp(a.lat)]); });
  const placed = codes.map(c => { const x = X(AIRPORTS[c].lon), y = Yp(AIRPORTS[c].lat), r = w / 120; return [x - r, y - r, x + r, y + r]; });
  const labels = [...cities].sort((a, b) => a[1][0][1] - b[1][0][1]).map(([city, pts]) => {
    const px = pts.reduce((t, p) => t + p[0], 0) / pts.length, py = pts.reduce((t, p) => t + p[1], 0) / pts.length;
    const tw = city.length * fs * 0.56, gap = w / 90;
    const tries = [px > x0 + w * 0.62 ? 'l' : 'r', px > x0 + w * 0.62 ? 'r' : 'l'].flatMap(side => [[side, 0], [side, -fs * 0.9], [side, fs * 0.9]]);
    let best = null;
    for (const [side, dy] of tries) {
      const lx = side === 'r' ? px + gap : px - gap - tw, ly = py + fs * 0.35 + dy;
      const box = [lx, ly - fs * 0.85, lx + tw, ly + fs * 0.2];
      const out = box[0] < x0 || box[2] > x0 + w || box[1] < top || box[3] > top + h;
      const hit = placed.some(b => !(box[2] < b[0] || box[0] > b[2] || box[3] < b[1] || box[1] > b[3]));
      if (!out && !hit) { best = [side, ly, box]; break; }
      if (!best && !out) best = [side, ly, box];
    }
    if (!best) best = ['r', py + fs * 0.35, [px, py, px, py]];
    placed.push(best[2]);
    const [side, ly] = best;
    return `<text class="rc-lbl" x="${(side === 'r' ? px + gap : px - gap).toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="${side === 'r' ? 'start' : 'end'}" font-size="${fs.toFixed(2)}" fill="#ffffff" font-family="Inter, system-ui, sans-serif" font-weight="600" stroke="#101a33" stroke-width="${(fs * 0.22).toFixed(2)}" stroke-linejoin="round" paint-order="stroke" style="animation-delay:${late}s">${esc(city)}</text>`;
  }).join('');
  return `<svg class="rc-map" viewBox="${vb}" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
    ${miniWorldPaths().map(p => `<path class="rc-land" d="${p.d}"/>`).join('')}${R.countries.map(countryLabel).join('')}${arcs}${dots}${labels}</svg>`;
}
// The middle of a country (its largest piece of land), in degrees [lon, lat]
const countryCenters = {};
function countryCenter(cc) {
  if (cc in countryCenters) return countryCenters[cc];
  const c = typeof WORLD !== 'undefined' && WORLD.countries.find(k => k.c === cc);
  let best = null, bestA = 0;
  (c?.r || []).forEach(r => {
    let x = 0, y = 0;
    const pts = [];
    for (let i = 0; i < r.length; i += 2) { x += r[i]; y += r[i + 1]; pts.push([x / 100, y / 100]); }
    let a = 0, cx = 0, cy = 0;
    for (let i = 0; i < pts.length; i++) {
      const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length], f = x1 * y2 - x2 * y1;
      a += f; cx += (x1 + x2) * f; cy += (y1 + y2) * f;
    }
    if (Math.abs(a) > bestA && a) { bestA = Math.abs(a); best = [cx / (3 * a), cy / (3 * a)]; }
  });
  return (countryCenters[cc] = best);
}

// The screens. kind: 'static' (waits for a tap) or 'anim' (plays for dur seconds, then goes on)
function recapSlides(R) {
  const S = [];
  const flagList = ccs => ccs.map(cc => `<span class="rc-flag" title="${esc(countryName(cc))}">${countryFlag(cc)}</span>`).join('');
  const earth = R.km / 40075;
  S.push({ kind: 'static', bg: 'rc-bg-1', bgItem: R.bgIntro, html: `
    <div class="rc-emb">${rankEmblemSVG(R.rank)}</div>
    <div class="rc-kicker">${esc(R.who)} · ${esc(R.rankName)}</div>
    <div class="rc-year">${R.Y}</div>
    <h1 class="rc-h">Your year in flight</h1>
    <p class="rc-p rc-tapstart">Tap to start</p>
    <div class="rc-film-row"><button type="button" class="rc-share rc-film-btn" data-rc-film>🎬 Film mode</button>
    ${RECAP_CAN_MAKE ? '<button type="button" class="rc-share rc-film-btn" data-rc-make>🎞 Make the video</button>' : ''}
    <button type="button" class="rc-share rc-film-btn" data-rc-book>📖 Make the book</button></div>
    <p class="rc-film-note">${RECAP_CAN_MAKE ? 'Make the video: the site creates an MP4 file with the music, to keep or to share. ' : ''}Make the book: a 15 × 15 cm PDF to have printed (CEWE Kompakt kvadratisk). Film mode: everything plays by itself, to watch or to record the screen.</p>` });
  S.push({ kind: 'anim', dur: 7, bg: 'rc-bg-2', html: `
    <div class="rc-kicker">This year, you took</div>
    <div class="rc-big"><span data-count="${R.n}">0</span></div><div class="rc-unit">${R.n > 1 ? 'flights' : 'flight'}</div>
    <div class="rc-row rc-late1"><b data-count="${Math.round(R.km)}" data-fmt="1">0</b> km</div>
    <div class="rc-row rc-late2"><b data-count="${Math.round(R.mins / 60)}">0</b> hours in the air</div>
    <p class="rc-p rc-late3">that is ${earth >= 1 ? `${earth.toFixed(1)} times around` : `${Math.round(earth * 100)}% of the way around`} the Earth</p>` });
  if (R.compare) {
    const C = R.compare, max = Math.max(...C.bars.map(b => b.km)) || 1, nb = C.bars.length, bw = 300 / nb;
    const bars = C.bars.map((b, i) => {
      const h = Math.max(1.5, b.km / max * 108), on = b.y === R.Y;
      return `<rect class="rc-bar" x="${(10 + i * bw + bw * 0.14).toFixed(1)}" y="${(118 - h).toFixed(1)}" width="${(bw * 0.72).toFixed(1)}" height="${h.toFixed(1)}" rx="${Math.min(2, bw * 0.2).toFixed(1)}" fill="${on ? '#ffd27a' : 'rgba(255,255,255,.32)'}" style="animation-delay:${(0.2 + i * Math.min(0.08, 1.6 / nb)).toFixed(2)}s"/>`;
    }).join('');
    const sign = (d, u = '') => d > 0 ? `+${fmtInt(d)}${u}` : d < 0 ? `−${fmtInt(-d)}${u}` : 'same';
    const cell = (now, label, prev, delta) => `<div><b>${now}</b><span>${label}</span>${delta ? `<i class="${delta.startsWith('+') ? 'up' : delta.startsWith('−') ? 'down' : ''}">${delta}</i>` : ''}<small>in ${C.prev.y}: ${prev}</small></div>`;
    const pct = C.prev.km ? Math.round((C.now.km - C.prev.km) / C.prev.km * 100) : null;
    const line = C.rank === 1 ? 'Your biggest year in kilometers.'
      : C.lastBigger && C.lastBigger < R.Y - 1 ? `Your biggest year since ${C.lastBigger}.`
      : `Your ${ordinal(C.rank)} biggest year in kilometers, out of ${C.count} years of flying.`;
    S.push({ kind: 'anim', dur: 7, bg: 'rc-bg-4', html: `
      <div class="rc-kicker">Your year against the other years</div>
      <svg class="rc-years" viewBox="0 0 320 136" aria-hidden="true">${bars}
        <text x="10" y="132" font-size="9" fill="rgba(255,255,255,.7)" font-family="Inter, sans-serif">${C.bars[0].y}</text>
        <text x="310" y="132" font-size="9" fill="#ffd27a" font-weight="700" text-anchor="end" font-family="Inter, sans-serif">${R.Y}</text></svg>
      <p class="rc-p rc-late1"><b>${esc(line)}</b>${C.prev.n && C.now.km < C.prev.km && C.now.n < C.prev.n ? ` A calmer year than ${C.prev.y}.` : ''}</p>
      ${C.prev.n ? `<div class="rc-cmp rc-late2">
        ${cell(R.n, 'flights', C.prev.n, sign(C.now.n - C.prev.n))}
        ${cell(fmtInt(C.now.km), 'km', fmtInt(C.prev.km), pct == null ? '' : sign(pct, ' %'))}
        ${cell(C.now.countries, 'countries', C.prev.countries, sign(C.now.countries - C.prev.countries))}
      </div>` : ''}` });
  }
  const step = Math.min(0.7, 5 / R.n);
  S.push({ kind: 'anim', dur: Math.min(14, 2.2 + R.n * step + 3), bg: 'rc-bg-3', html: `
    <div class="rc-kicker">Your year, flight by flight</div>
    ${recapMapSVG(R, step)}
    <p class="rc-p">${plural(R.countries.length, 'country', 'countries')} · ${plural(new Set(R.flights.flatMap(f => [f.from, f.to])).size, 'airport', 'airports')}</p>` });
  if (R.dests.length) {
    const [c, n] = R.dests[0], code = R.destCode(c);
    S.push({ kind: 'static', bg: 'rc-bg-4', html: `
      <div class="rc-kicker">Your destination of the year</div>
      <div class="rc-flagbig">${countryFlag(AIRPORTS[code]?.country)}</div>
      <h1 class="rc-h rc-hbig">${esc(c)}</h1>
      <p class="rc-p">${plural(n, 'arrival', 'arrivals')} this year${R.dests[1]?.[1] >= 2 ? `. Close behind: ${esc(R.dests[1][0])}` : ''}.</p>` });
  }
  S.push({ kind: 'static', bg: 'rc-bg-5', html: `
    <div class="rc-kicker">Your favorites</div>
    <ol class="rc-top">
      ${R.airlines[0] ? `<li><small>Airline</small><b>${esc(R.airlines[0][0])}</b><span>${plural(R.airlines[0][1], 'flight', 'flights')}</span></li>` : ''}
      ${R.types[0] ? `<li><small>Aircraft</small><b>${esc(R.types[0][0])}</b><span>${plural(R.types[0][1], 'flight', 'flights')}</span></li>` : ''}
      ${R.people[0] ? `<li><small>Travel companion</small><b>${esc(R.people[0][0])}</b><span>${plural(R.people[0][1], 'flight', 'flights')} together</span></li>` : ''}
    </ol>` });
  if (R.newCountries.length || R.newAirports.length || R.newAirlines.length) {
    S.push({ kind: 'anim', dur: 6, bg: 'rc-bg-6', html: `
      <div class="rc-kicker">For the first time</div>
      ${R.newCountries.length ? `<div class="rc-pop" style="animation-delay:.3s"><b>${plural(R.newCountries.length, 'new country', 'new countries')}</b><div class="rc-flags">${flagList(R.newCountries)}</div><small>${R.newCountries.map(cc => esc(countryName(cc))).join(', ')}</small></div>` : ''}
      ${R.newAirports.length ? `<div class="rc-pop" style="animation-delay:1.3s"><b>${plural(R.newAirports.length, 'new airport', 'new airports')}</b><small>${R.newAirports.map(c => `${esc(c)} ${esc(city(c))}`).join(' · ')}</small></div>` : ''}
      ${R.newAirlines.length ? `<div class="rc-pop" style="animation-delay:2.3s"><b>${plural(R.newAirlines.length, 'new airline', 'new airlines')}</b><small>${R.newAirlines.map(esc).join(' · ')}</small></div>` : ''}
      ${R.newTypes.length ? `<div class="rc-pop" style="animation-delay:3.3s"><b>${plural(R.newTypes.length, 'new aircraft type', 'new aircraft types')}</b><small>${R.newTypes.map(esc).join(' · ')}</small></div>` : ''}` });
  }
  const L = R.longest;
  S.push({ kind: 'static', bg: 'rc-bg-7', html: `
    <div class="rc-kicker">Your longest flight</div>
    <div class="rc-route"><b>${esc(L.from)}</b><i>✈</i><b>${esc(L.to)}</b></div>
    <p class="rc-p">${esc(city(L.from))} → ${esc(city(L.to))}, on ${esc(formatDate(L.date))}</p>
    <div class="rc-big rc-big2">${fmtInt(L.distKm)}<small> km</small></div>
    <p class="rc-p">${durMinutes(L) ? `${Math.floor(durMinutes(L) / 60)} h ${String(durMinutes(L) % 60).padStart(2, '0')} of flying` : ''}${L.airline ? ` with ${esc(L.airline)}` : ''}</p>` });
  if (R.records.length) S.push({ kind: 'static', bg: 'rc-bg-5', html: `
    <div class="rc-kicker">${R.records.length > 1 ? 'Records broken' : 'Record broken'} in ${R.Y}</div>
    <ul class="rc-recs">${R.records.map((r, i) => `<li style="animation-delay:${(0.3 + i * 0.35).toFixed(2)}s"><span class="rc-rec-i">${r.icon}</span><span><small>${esc(r.title)}</small><b>${esc(r.what)}</b><em>${esc(r.value)}</em><i>Previous record: ${esc(r.old)}</i></span></li>`).join('')}</ul>` });
  if (R.trips.length) S.push({ kind: 'static', bg: 'rc-bg-8', html: `
    <div class="rc-kicker">Your trips</div>
    <ol class="rc-trips">${R.trips.map(t => `<li><span>${esc(formatDate(t.start).slice(0, 5))}</span><b>${esc(t.title)}</b><small>${t.countries.map(cc => countryFlag(cc)).join(' ')} · ${plural(t.n, 'flight', 'flights')}</small></li>`).join('')}</ol>
    ${R.chapters.length ? '' : '<p class="rc-p rc-soon">Add photos to your trips from the Passport: they will show here, trip by trip.</p>'}` });
  // One chapter per trip with photos or videos: each picture or clip fills the screen, the trip's name on the first one.
  // The chapters are spread between the screens of figures (see below), in the order of the trips.
  const chapters = R.chapters.map(c => c.items.map((x, k) => ({
    kind: 'anim', dur: x.kind === 'video' ? Math.min(30, Math.max(3, x.dur || 8)) : 4, bg: 'rc-bg-media', media: x, html: `
      <div class="rc-media${x.kind === 'photo' ? ' kb' + (k % 3) : ''}" data-media="${esc(x.id)}"></div>
      <div class="rc-media-cap${k ? ' small' : ''}"><div class="rc-kicker">${esc(formatDate(c.start))} → ${esc(formatDate(c.end))}</div>
        <h2 class="rc-h">${c.countries.map(cc => countryFlag(cc)).join(' ')} ${esc(c.title)}</h2></div>` })));
  S.chapters = chapters;
  if (R.earned.length) S.push({ kind: 'static', bg: 'rc-bg-9', html: `
    <div class="rc-kicker">Your ${R.Y} achievements</div>
    <div class="rc-big rc-big2">${R.earned.length}</div><div class="rc-unit">${R.earned.length > 1 ? 'achievements unlocked' : 'achievement unlocked'}</div>
    <ul class="rc-badges">${R.earned.slice(0, 6).map(b => `<li>${b.icon} ${esc(b.title)}</li>`).join('')}</ul>
    ${R.earned.length > 6 ? `<p class="rc-p">and ${R.earned.length - 6} more</p>` : ''}` });
  if (R.next.length) S.push({ kind: 'static', bg: 'rc-bg-6', html: `
    <div class="rc-kicker">And in ${R.Y + 1}?</div>
    <p class="rc-p">Your next achievements within reach:</p>
    <ul class="rc-recs rc-next">${R.next.map((x, i) => `<li style="animation-delay:${(0.3 + i * 0.3).toFixed(2)}s"><span class="rc-rec-i">${x.icon}</span><span><small>${esc(x.when)}</small><b>${esc(x.title)}</b><i>${esc(x.sub)}</i></span></li>`).join('')}</ul>` });
  S.push({ kind: 'static', bg: 'rc-bg-10', html: `
    <div class="rc-kicker">This year, you were</div>
    <h1 class="rc-h rc-hbig">${esc(R.profile.name)}</h1>
    <p class="rc-p">${esc(R.profile.line)}</p>` });
  S.push({ kind: 'static', bg: 'rc-bg-1', bgItem: R.bgOutro, html: `
    <div class="rc-kicker">${esc(R.who)} · ${R.Y}</div>
    <div class="rc-card">
      <div><b>${R.n}</b><small>flights</small></div><div><b>${fmtInt(R.km)}</b><small>km</small></div>
      <div><b>${R.countries.length}</b><small>countries</small></div><div><b>${R.newCountries.length}</b><small>new countries</small></div>
      <div class="wide"><b>${esc(R.dests[0]?.[0] || '–')}</b><small>destination of the year</small></div>
      <div class="wide"><b>${esc(R.profile.name)}</b><small>profile of the year</small></div>
    </div>
    <p class="rc-p">See you next year ✈</p>
    <button type="button" class="rc-share" data-rc-share>Share the image</button>` });
  // Spread the photo chapters between the screens of figures (never before the first two, never after the last one)
  const first = S.slice(0, 1), last = S.slice(-1), core = S.slice(1, -1), ch = S.chapters || [];
  if (!ch.length) return S;
  const out = [...first];
  const slots = ch.map((_, k) => Math.min(core.length - 1, Math.max(1, Math.round((k + 1) * core.length / (ch.length + 1)))));
  core.forEach((sl, i) => { out.push(sl); slots.forEach((at, k) => { if (at === i) out.push(...ch[k]); }); });
  return [...out, ...last];
}

// ─── The story player ───
let RC = null;
async function openRecap(Y = lastRecapYear()) {
  if (!albumLoaded) { try { await loadAlbum(); } catch (e) { /* the recap works without photos */ } }
  const R = await recapFor(Y);
  if (!R.n) { showToast(`No flights in ${Y} yet.`); return; }
  if (!R.frozen) recapKeepRank(R);
  const slides = recapSlides(R);
  let el = $('recap');
  if (!el) {
    el = document.createElement('div');
    el.id = 'recap';
    el.className = 'rc';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    document.body.appendChild(el);
  }
  el.setAttribute('aria-label', `Recap ${Y}`);
  el.innerHTML = `<div class="rc-bars">${slides.map(() => '<i><b></b></i>').join('')}</div>
    <button type="button" class="rc-close" aria-label="Close">✕</button>
    <div class="rc-stage"></div>
    <div class="rc-hint" aria-hidden="true">‹ tap left · tap right ›</div>`;
  // One video element for all the clips: once it has played after a touch, phones let it play with sound
  const vid = document.createElement('video');
  vid.className = 'rc-fit'; vid.playsInline = true; vid.setAttribute('playsinline', '');
  RC = { slides, i: -1, el, timer: null, started: 0, left: 0, paused: false, raf: 0, R, audio: null, muted: false, film: false, vid, gain: null, ac: null };
  // Load the photos now, so the screens do not wait for them; each video only comes just before its screen
  // (all the videos at once could weigh hundreds of MB on a phone's data plan)
  slides.forEach(sl => [sl.media, sl.bgItem].filter(x => x && x.kind === 'photo').forEach(x => mediaURL(x).catch(() => {})));
  // Music: the file chosen in the album; it can only start with a touch (the browser's rule), so it starts at the first one
  const mus = album.music?.[carnet];
  if (mus?.path) {
    RC.audio = new Audio(); RC.audio.loop = true;
    el.insertAdjacentHTML('beforeend', '<button type="button" class="rc-mute" aria-label="Mute the music">🔊</button>');
    mediaURL({ path: mus.path, kind: 'audio', type: mus.type }).then(url => { if (RC && RC.el === el) RC.audio.src = url; }).catch(() => {});
    el.querySelector('.rc-mute').onclick = e => {
      e.stopPropagation();
      RC.muted = !RC.muted;
      e.currentTarget.textContent = RC.muted ? '🔇' : '🔊';
      if (RC.muted) RC.audio.pause(); else recapMusic();
    };
  }
  el.classList.add('open');
  document.body.style.overflow = 'hidden';
  el.querySelector('.rc-close').onclick = e => { e.stopPropagation(); closeRecap(); };
  let downAt = 0, held = false, holdT = null;
  el.onpointerdown = e => {
    if (RC.making || e.target.closest('.rc-close') || e.target.closest('.rc-mute') || e.target.closest('[data-rc-share]') || e.target.closest('[data-rc-film]') || e.target.closest('[data-rc-make]') || e.target.closest('[data-rc-book]')) return;
    downAt = Date.now(); held = false;
    holdT = setTimeout(() => { held = true; recapPause(true); }, 350);
  };
  el.onpointerup = e => {
    if (e.target.closest('.rc-close') || e.target.closest('.rc-mute')) return;
    clearTimeout(holdT);
    if (e.target.closest('[data-rc-film]')) { recapFilm(); return; }
    if (RC.making) return;
    if (e.target.closest('[data-rc-make]')) { recapMakeFilm(); return; }
    if (e.target.closest('[data-rc-book]')) { recapMakeBook(); return; }
    // A touch during the film stops the film mode (and cancels an export): the buttons come back, the screens wait for a touch again
    if (RC.film) { RC.film = false; RC.el.classList.remove('rc-film'); recapGo(RC.i); return; }
    if (!held) recapMusic();
    if (e.target.closest('[data-rc-share]')) { recapShare(); return; }
    if (held) { recapPause(false); return; }
    const x = e.clientX / window.innerWidth;
    if (x < 0.3) recapGo(RC.i - 1); else recapGo(RC.i + 1);
  };
  el.onpointercancel = () => { clearTimeout(holdT); if (held) recapPause(false); };
  recapGo(0);
}
function recapGo(i) {
  if (!RC) return;
  if (i < 0) i = 0;
  if (i >= RC.slides.length) {
    // End of the film: the music fades out, the last screen stays
    if (RC.film) { recapFade(0, 3); RC.film = false; setTimeout(() => { if (!RC) return; RC.el.classList.remove('rc-film'); }, 3500); return; }
    closeRecap(); return;
  }
  clearTimeout(RC.timer); cancelAnimationFrame(RC.raf);
  RC.vid.pause();
  RC.i = i; RC.paused = false;
  const s = RC.slides[i];
  const bars = RC.el.querySelectorAll('.rc-bars b');
  bars.forEach((b, k) => { b.style.transition = 'none'; b.style.width = k < i ? '100%' : '0%'; });
  const stage = RC.el.querySelector('.rc-stage');
  stage.className = `rc-stage ${s.bg} rc-${s.kind}`;
  stage.innerHTML = `${s.bgItem ? `<div class="rc-bgimg" data-media="${esc(s.bgItem.id)}"></div>` : ''}<div class="rc-slide${s.media ? ' rc-slide-media' : ''}">${s.html}</div>`;
  // Photos and videos come from the data repository: fill them in as they arrive
  stage.querySelectorAll('[data-media]').forEach(async el => {
    const x = album.items.find(i => i.id === el.dataset.media);
    if (!x) return;
    try {
      const url = await mediaURL(x);
      if (!el.isConnected) return;
      if (x.kind === 'video') {
        if (RC.making) return;
        // With sound if the browser allows it, and then the music fades out; muted otherwise, and the music goes on
        const v = RC.vid;
        v.src = url; v.currentTime = 0; v.muted = false;
        el.innerHTML = ''; el.appendChild(v);
        if (!RC.paused) v.play().then(() => { if (RC?.i === i && !v.muted) recapFade(0, 1.5); }).catch(() => { v.muted = true; v.play().catch(() => {}); });
      } else if (el.classList.contains('rc-media')) {
        // The whole photo, on a blurred and enlarged copy of itself: nothing is cut
        el.innerHTML = `<div class="rc-blur" style="background-image:url('${url}')"></div><img class="rc-fit" src="${url}" alt="">`;
      } else el.style.backgroundImage = `url("${url}")`;
      el.classList.add('ready');
    } catch (e) { /* missing file: the screen stays without it */ }
  });
  RC.el.classList.remove('paused');
  if (s.media?.kind !== 'video') recapFade(RECAP_VOL, 1.5);
  RC.slides.slice(i + 1, i + 3).forEach(n => { if (n.media?.kind === 'video') mediaURL(n.media).catch(() => {}); });
  const bar = bars[i];
  if (s.media?.kind === 'video' && !mediaCache.has(s.media.path)) {
    // The clip is still on its way: its time starts when it plays (or now, if it cannot be loaded)
    const start = () => { if (RC?.i === i && RC.waiting === i && !RC.paused) recapClock(s, i); };
    RC.timer = null; RC.waiting = i;
    RC.vid.addEventListener('playing', start, { once: true });
    mediaURL(s.media).catch(start);
    return;
  }
  recapClock(s, i);
}
// Starts the time of a screen: its progress bar, then the next screen
function recapClock(s, i) {
  RC.waiting = null;
  if (RC.making) return;
  const bar = RC.el.querySelectorAll('.rc-bars b')[i];
  const stage = RC.el.querySelector('.rc-stage');
  if (recapTimed(s)) {
    // In the film, photos go by faster (2.5 s instead of 4); videos keep their length
    const dur = s.kind === 'anim' ? (RC.film && s.media?.kind === 'photo' ? 2.5 : s.dur) : (i === 0 ? 4 : i === RC.slides.length - 1 ? 8 : 6);
    requestAnimationFrame(() => { bar.style.transition = `width ${dur}s linear`; bar.style.width = '100%'; });
    RC.left = dur * 1000; RC.started = performance.now();
    RC.timer = setTimeout(() => recapGo(RC.i + 1), RC.left);
    recapCounters(stage);
  } else {
    bar.style.width = '100%';
  }
}
// Numbers that count up (they follow the pause)
function recapCounters(stage) {
  const els = [...stage.querySelectorAll('[data-count]')];
  if (!els.length) return;
  const t0 = performance.now(), D = 2200;
  let pausedFor = 0, pauseAt = 0;
  const tick = now => {
    if (!RC) return;
    if (RC.paused) { if (!pauseAt) pauseAt = now; RC.raf = requestAnimationFrame(tick); return; }
    if (pauseAt) { pausedFor += now - pauseAt; pauseAt = 0; }
    let done = true;
    els.forEach((e, k) => {
      const t = Math.max(0, Math.min(1, (now - t0 - pausedFor - k * 700) / D));
      if (t < 1) done = false;
      const v = Math.round(+e.dataset.count * (1 - Math.pow(1 - t, 3)));
      e.textContent = e.dataset.fmt ? fmtInt(v) : v;
    });
    if (!done) RC.raf = requestAnimationFrame(tick);
  };
  RC.raf = requestAnimationFrame(tick);
}
function recapPause(on) {
  if (!RC) return;
  const s = RC.slides[RC.i];
  if (!recapTimed(s) || RC.paused === on) return;
  RC.paused = on;
  RC.el.classList.toggle('paused', on);
  if (RC.waiting === RC.i) { if (on) RC.vid.pause(); else RC.vid.play().catch(() => {}); return; }
  RC.el.querySelectorAll('.rc-stage video').forEach(v => { if (on) v.pause(); else v.play().catch(() => {}); });
  if (RC.audio && !RC.muted) { if (on) RC.audio.pause(); else RC.audio.play().catch(() => {}); }
  if (!RC.vid.isConnected) RC.vid.pause();
  const bar = RC.el.querySelectorAll('.rc-bars b')[RC.i];
  if (on) {
    clearTimeout(RC.timer);
    RC.left -= performance.now() - RC.started;
    const w = getComputedStyle(bar).width;
    bar.style.transition = 'none'; bar.style.width = w;
  } else {
    RC.started = performance.now();
    requestAnimationFrame(() => { bar.style.transition = `width ${Math.max(0, RC.left) / 1000}s linear`; bar.style.width = '100%'; });
    RC.timer = setTimeout(() => recapGo(RC.i + 1), Math.max(0, RC.left));
  }
}
const RECAP_VOL = 0.8;
const recapTimed = s => s.kind === 'anim' || RC?.film;
// Called during a touch: starts the music, and lets the clips play with sound later on (phones ask for a touch first)
function recapMusic() {
  if (!RC) return;
  const v = RC.vid;
  if (!v.dataset.unlocked) { v.dataset.unlocked = '1'; v.muted = false; v.play().catch(() => {}); v.pause(); }
  const a = RC.audio;
  if (!a || RC.muted) return;
  // The volume goes through Web Audio: on the iPhone, it is the only way to make the music fade
  if (!RC.gain) {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      RC.ac = new AC();
      const g = RC.ac.createGain(); g.gain.value = RECAP_VOL;
      RC.ac.createMediaElementSource(a).connect(g).connect(RC.ac.destination);
      RC.gain = g;
    } catch (e) { a.volume = RECAP_VOL; }
  }
  RC.ac?.resume().catch(() => {});
  if (a.paused) a.play().catch(() => {});
}
// The music goes smoothly to a volume (0 = silent) in some seconds
function recapFade(to, sec) {
  if (!RC?.audio) return;
  if (RC.gain) {
    const g = RC.gain.gain, now = RC.ac.currentTime;
    g.cancelScheduledValues(now); g.setValueAtTime(g.value, now); g.linearRampToValueAtTime(to, now + sec);
    return;
  }
  const a = RC.audio, from = a.volume, t0 = performance.now();
  const step = t => { if (!RC || RC.audio !== a) return; const k = Math.min(1, (t - t0) / (sec * 1000)); a.volume = Math.max(0, Math.min(1, from + (to - from) * k)); if (k < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}
// The film: every screen goes by on its own, without buttons or hints, for a screen recording
function recapFilm() {
  if (!RC) return;
  recapMusic();
  if (RC.audio) { RC.audio.currentTime = 0; if (RC.gain) RC.gain.gain.value = RECAP_VOL; }
  RC.film = true;
  RC.el.classList.add('rc-film');
  recapGo(0);
}
// ─── The recap as a video file, made by the site itself ───
// Each screen is turned into a picture (html-to-image), photos and clips are drawn straight on a 1080 × 1920 canvas,
// 30 images per second, encoded in H.264 (WebCodecs). The sound (music, clips, fades) is mixed in advance
// (OfflineAudioContext) and encoded in AAC. Both go into a standard MP4 (mp4-muxer). No screen capture, so nothing
// can freeze, and it works on a phone as well as on a computer.
const MP4_MUXER_URL = 'lib/mp4-muxer.js';
const HTML2IMG_URL = 'lib/html-to-image.js';
const RECAP_CAN_MAKE = !!(window.VideoEncoder && window.AudioEncoder && window.VideoFrame && window.AudioData && window.OfflineAudioContext);
const FILM_W = 1080, FILM_H = 1920, FILM_FPS = 30, FILM_FADE = 0.35;
async function needLib(url, name) {
  if (typeof window[name] !== 'undefined') return;
  await loadScript(url);
  if (typeof window[name] === 'undefined') throw new Error('library not loaded');
}
// How long each screen lasts in the film (the same as the film mode)
function filmDur(s, i, n) {
  if (s.media?.kind === 'video') return s.dur;
  if (s.kind === 'anim') return s.media?.kind === 'photo' ? 2.5 : s.dur;
  return i === 0 ? 4 : i === n - 1 ? 8 : 6;
}
// Gets the screen on show ready for a picture: final numbers, SVG styles written on the elements, background loaded
async function filmPrep(el) {
  el.querySelectorAll('[data-count]').forEach(e => { e.textContent = e.dataset.fmt ? fmtInt(+e.dataset.count) : e.dataset.count; });
  el.querySelectorAll('.rc-stage svg').forEach(svg => {
    const vb = svg.viewBox?.baseVal, k = vb && vb.width && svg.clientWidth ? vb.width / svg.clientWidth : 1;
    svg.querySelectorAll('*').forEach(n => {
      const cs = getComputedStyle(n);
      ['fill', 'fill-opacity', 'stroke', 'stroke-opacity', 'stroke-linecap', 'stroke-linejoin', 'opacity', 'stroke-dasharray', 'stroke-dashoffset'].forEach(p => n.style.setProperty(p, cs.getPropertyValue(p)));
      if (cs.getPropertyValue('vector-effect') === 'non-scaling-stroke') { n.style.setProperty('stroke-width', String(parseFloat(cs.strokeWidth) * k)); n.style.setProperty('vector-effect', 'none'); }
      else n.style.setProperty('stroke-width', cs.getPropertyValue('stroke-width'));
    });
  });
  keepLines(el.querySelectorAll('.rc-stage *'));
  const bg = el.querySelector('.rc-bgimg');
  for (let k = 0; bg && k < 50 && !bg.classList.contains('ready'); k++) await new Promise(r => setTimeout(r, 100));
  el.getBoundingClientRect();   // the layout is ready (no animation frame: a hidden tab has none)
}
// The site's fonts (Google Fonts), put inside the pictures: Latin and Latin Extended only (accents, "Gdańsk").
// Read once; without them the pictures fall back to the system fonts.
let filmFontCSS = null;
async function filmFonts() {
  if (filmFontCSS != null) return filmFontCSS;
  filmFontCSS = '';
  try {
    const href = document.querySelector('link[href*="fonts.css"]')?.href;
    if (!href) return '';
    const css = await (await fetch(href)).text();
    const blocks = css.split(/(?=\/\* )/).filter(b => /\/\* (latin|latin-ext) \*\//.test(b));
    const out = await Promise.all(blocks.map(async b => {
      const m = b.match(/url\(([^)]+)\)/);
      if (!m) return '';
      const blob = await (await fetch(new URL(m[1], href))).blob();
      const data = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(blob); });
      return b.replace(m[1], data);
    }));
    filmFontCSS = out.join('\n');
  } catch (e) { filmFontCSS = ''; }
  return filmFontCSS;
}
// A text on one line on screen stays on one line in the picture (the picture's text can come out a hair wider,
// and then breaks where the screen did not: "Distance: / Bronze")
function keepLines(nodes) {
  const range = document.createRange();
  nodes.forEach(n => {
    if (n.closest('svg')) return;
    const texts = [...n.childNodes].filter(t => t.nodeType === 3 && t.textContent.trim());
    if (!texts.length) return;
    const tops = new Set();
    texts.forEach(t => { range.selectNodeContents(t); [...range.getClientRects()].forEach(r => r.width && tops.add(Math.round(r.top / 4))); });
    if (tops.size <= 1) n.style.whiteSpace = 'nowrap';
  });
}
async function filmShot(el, clear) {
  const rect = el.getBoundingClientRect();
  const fontEmbedCSS = await filmFonts();
  const canvas = await htmlToImage.toCanvas(el, {
    pixelRatio: FILM_W / rect.width, width: rect.width, height: rect.height,
    ...(fontEmbedCSS ? { fontEmbedCSS } : { skipFonts: true }),
    style: { transform: 'none', left: '0', inset: '0', boxShadow: 'none', ...(clear ? { background: 'transparent' } : {}) },
    filter: n => !(n.classList && ['rc-bars', 'rc-close', 'rc-mute', 'rc-hint', 'rc-making'].some(c => n.classList.contains(c)))
  });
  return new Promise(r => canvas.toBlob(r, clear ? 'image/png' : 'image/jpeg', 0.9));
}
const fetchBlob = async url => (await fetch(url)).blob();
const fitRect = (iw, ih, W, H, cover) => { const k = cover ? Math.max(W / iw, H / ih) : Math.min(W / iw, H / ih); return [(W - iw * k) / 2, (H - ih * k) / 2, iw * k, ih * k]; };
function seekTo(v, t) {
  return new Promise(res => {
    if (Math.abs(v.currentTime - t) < 0.001 && v.readyState >= 2) return res();
    const done = () => { clearTimeout(to); v.removeEventListener('seeked', done); res(); };
    const to = setTimeout(done, 2000);
    v.addEventListener('seeked', done);
    v.currentTime = t;
  });
}

async function recapMakeFilm(opts = {}) {
  if (!RC || RC.making) return null;
  RC.making = true; RC.cancelMaking = false; RC.film = false;
  clearTimeout(RC.timer); cancelAnimationFrame(RC.raf);
  RC.audio?.pause(); RC.vid.pause();
  const el = RC.el, R = RC.R, startAt = RC.i;
  el.insertAdjacentHTML('beforeend', `<div class="rc-making"><div class="rc-making-box"><b>Making the video</b>
    <span class="rc-making-p">Getting ready…</span><i class="rc-making-bar"><u></u></i>
    <div class="rc-making-btns"><button type="button" data-mk="cancel">Cancel</button></div></div></div>`);
  const ui = el.querySelector('.rc-making');
  const say = (txt, frac) => { ui.querySelector('.rc-making-p').textContent = txt; if (frac != null) ui.querySelector('.rc-making-bar u').style.width = `${Math.round(frac * 100)}%`; };
  ui.querySelector('[data-mk="cancel"]').onclick = e => { e.stopPropagation(); RC.cancelMaking = true; };
  const check = () => { if (!RC || RC.cancelMaking) throw new Error('cancel'); };
  const tmp = [];   // things to close at the end
  let result = null;
  try {
    await Promise.all([needLib(MP4_MUXER_URL, 'Mp4Muxer'), needLib(HTML2IMG_URL, 'htmlToImage')]);
    await document.fonts.ready;
    const vcfg = await (async () => {
      for (const codec of ['avc1.640028', 'avc1.4d0028', 'avc1.42e028']) {
        // about 3 Mbit/s, less on still screens: a 3-minute film weighs some 40 to 70 MB
        for (const mode of [{ bitrateMode: 'variable' }, {}]) {
          const c = { codec, width: FILM_W, height: FILM_H, bitrate: 3000000, framerate: FILM_FPS, avc: { format: 'avc' }, ...mode };
          if ((await VideoEncoder.isConfigSupported(c).catch(() => ({}))).supported) return c;
        }
      }
      return null;
    })();
    if (!vcfg) throw new Error('this browser cannot make H.264 video');
    const acfg = { codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 160000 };
    if (!(await AudioEncoder.isConfigSupported(acfg).catch(() => ({}))).supported) throw new Error('this browser cannot make AAC sound');

    // 1. One picture per screen (the clips and photos get only their caption, on a clear background)
    el.classList.add('rc-export', 'rc-snap', 'rc-film');
    const slides = RC.slides.slice(0, opts.limit || RC.slides.length), N = slides.length;
    const plan = [];
    for (let i = 0; i < N; i++) {
      check();
      say(`Screen ${i + 1} of ${N}`, 0.25 * i / N);
      const s = slides[i];
      el.classList.toggle('rc-snap-clear', !!s.media);
      recapGo(i); clearTimeout(RC.timer); cancelAnimationFrame(RC.raf);
      await filmPrep(el);
      const p = { s, dur: filmDur(s, i, RC.slides.length), shot: await filmShot(el, !!s.media), k: s.media ? +(s.html.match(/ kb(\d)/) || [0, 0])[1] : 0 };
      if (s.media?.kind === 'photo') p.photo = await createImageBitmap(await fetchBlob(await mediaURL(s.media)));
      if (s.media?.kind === 'video') {
        const v = document.createElement('video');
        v.muted = true; v.playsInline = true; v.preload = 'auto';
        v.src = await mediaURL(s.media);
        await new Promise((res, rej) => { v.onloadeddata = res; v.onerror = () => rej(new Error('unreadable video')); setTimeout(res, 8000); });
        p.video = v; p.dur = Math.min(30, Math.max(1, v.duration || s.dur));
      }
      plan.push(p);
    }
    el.classList.remove('rc-snap-clear');
    const total = plan.reduce((a, p) => a + p.dur, 0);
    const starts = []; plan.reduce((a, p, i) => { starts[i] = a; return a + p.dur; }, 0);

    // 2. The sound: music (fading out while a clip plays and at the end) and the clips' own sound
    say('Mixing the sound…', 0.27);
    const SR = 48000, len = Math.ceil(total * SR);
    const oac = new OfflineAudioContext(2, len, SR);
    const clipSound = [];
    for (let i = 0; i < plan.length; i++) {
      if (!plan[i].video) continue;
      try {
        const buf = await oac.decodeAudioData(await (await fetchBlob(plan[i].video.src)).arrayBuffer());
        const src = oac.createBufferSource(); src.buffer = buf; src.connect(oac.destination);
        src.start(starts[i], 0, plan[i].dur);
        clipSound.push([starts[i], starts[i] + plan[i].dur]);
      } catch (e) { /* a clip without sound */ }
    }
    const mus = album.music?.[carnet];
    if (mus?.path) {
      try {
        const buf = await oac.decodeAudioData(await (await fetchBlob(await mediaURL({ path: mus.path, kind: 'audio', type: mus.type }))).arrayBuffer());
        const src = oac.createBufferSource(); src.buffer = buf; src.loop = true;
        const g = oac.createGain(); src.connect(g).connect(oac.destination);
        // the clips next to each other count as one silence
        const quiet = [];
        clipSound.forEach(([a, b]) => { const last = quiet[quiet.length - 1]; if (last && a - last[1] < 0.01) last[1] = b; else quiet.push([a, b]); });
        g.gain.setValueAtTime(RECAP_VOL, 0);
        quiet.forEach(([a, b]) => {
          g.gain.setValueAtTime(RECAP_VOL, a); g.gain.linearRampToValueAtTime(0, Math.min(b, a + 1.5));
          g.gain.setValueAtTime(0, b); g.gain.linearRampToValueAtTime(RECAP_VOL, Math.min(total, b + 1.5));
        });
        const end = Math.max(0, total - 3);
        if (!quiet.some(([a, b]) => end < b + 1.5 && end > a)) g.gain.setValueAtTime(RECAP_VOL, end);
        g.gain.linearRampToValueAtTime(0, total);
        src.start(0);
      } catch (e) { /* the film goes without music */ }
    }
    const mix = await oac.startRendering();
    check();

    // 3. The file
    const target = new Mp4Muxer.ArrayBufferTarget();
    const muxer = new Mp4Muxer.Muxer({ target, fastStart: 'in-memory', firstTimestampBehavior: 'offset',
      video: { codec: 'avc', width: FILM_W, height: FILM_H, frameRate: FILM_FPS },
      audio: { codec: 'aac', sampleRate: SR, numberOfChannels: 2 } });
    let err = null;
    const aenc = new AudioEncoder({ output: (c, m) => muxer.addAudioChunk(c, m), error: e => { err = e; } });
    aenc.configure(acfg);
    const L = mix.getChannelData(0), Rr = mix.numberOfChannels > 1 ? mix.getChannelData(1) : L;
    for (let off = 0; off < len; off += 1024) {
      const n = Math.min(1024, len - off), buf = new Float32Array(n * 2);
      buf.set(L.subarray(off, off + n), 0); buf.set(Rr.subarray(off, off + n), n);
      const d = new AudioData({ format: 'f32-planar', sampleRate: SR, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round(off / SR * 1e6), data: buf });
      aenc.encode(d); d.close();
      if (aenc.encodeQueueSize > 20) await new Promise(r => { aenc.addEventListener('dequeue', r, { once: true }); setTimeout(r, 50); });
    }
    await aenc.flush();
    if (err) throw err;

    const venc = new VideoEncoder({ output: (c, m) => muxer.addVideoChunk(c, m), error: e => { err = e; } });
    venc.configure(vcfg);
    const canvas = document.createElement('canvas'); canvas.width = FILM_W; canvas.height = FILM_H;
    const g = canvas.getContext('2d');
    const prev = document.createElement('canvas'); prev.width = FILM_W; prev.height = FILM_H;
    const pg = prev.getContext('2d');
    const blur = document.createElement('canvas'); blur.width = FILM_W; blur.height = FILM_H;
    const bg = blur.getContext('2d');
    const totalFrames = Math.round(total * FILM_FPS);
    let fno = 0;
    for (let i = 0; i < plan.length; i++) {
      const p = plan[i];
      const shot = await createImageBitmap(p.shot);
      tmp.push(shot);
      if (p.photo) {
        // the photo's blurred and darkened copy, behind the whole photo (as on screen)
        bg.filter = 'blur(28px) brightness(0.55)';
        bg.drawImage(p.photo, ...fitRect(p.photo.width, p.photo.height, FILM_W + 80, FILM_H + 80, true).map((v, j) => j < 2 ? v - 40 : v));
        bg.filter = 'none';
      }
      const frames = Math.round((starts[i] + p.dur) * FILM_FPS) - fno;
      for (let f = 0; f < frames; f++) {
        if (f % 10 === 0) { check(); say(`Frame ${fno + 1} of ${totalFrames}`, 0.3 + 0.68 * fno / totalFrames); }
        const t = f / FILM_FPS;
        g.fillStyle = '#000'; g.fillRect(0, 0, FILM_W, FILM_H);
        if (p.photo) {
          g.drawImage(blur, 0, 0);
          // the same slow movement as on screen (5 s from start to end)
          const u = 1 - Math.pow(1 - Math.min(1, t / 5), 3);
          const [x, y, w, h] = fitRect(p.photo.width, p.photo.height, FILM_W, FILM_H, false);
          const sc = p.k === 0 ? 1.04 - 0.04 * u : p.k === 1 ? 1 + 0.04 * u : 1.03 - 0.03 * u;
          const dx = p.k === 1 ? (-0.01 + 0.02 * u) * FILM_W : 0, dy = p.k === 2 ? (0.01 - 0.02 * u) * FILM_H : 0;
          g.save(); g.translate(FILM_W / 2 + dx, FILM_H / 2 + dy); g.scale(sc, sc); g.translate(-FILM_W / 2, -FILM_H / 2);
          g.drawImage(p.photo, x, y, w, h); g.restore();
          g.drawImage(shot, 0, 0, FILM_W, FILM_H);
        } else if (p.video) {
          await seekTo(p.video, Math.min(t, Math.max(0, (p.video.duration || p.dur) - 0.05)));
          if (p.video.videoWidth) g.drawImage(p.video, ...fitRect(p.video.videoWidth, p.video.videoHeight, FILM_W, FILM_H, false));
          g.drawImage(shot, 0, 0, FILM_W, FILM_H);
        } else g.drawImage(shot, 0, 0, FILM_W, FILM_H);
        // a short cross-fade from the previous screen
        if (i > 0 && t < FILM_FADE) { g.globalAlpha = 1 - t / FILM_FADE; g.drawImage(prev, 0, 0); g.globalAlpha = 1; }
        const vf = new VideoFrame(canvas, { timestamp: Math.round(fno * 1e6 / FILM_FPS), duration: Math.round(1e6 / FILM_FPS) });
        venc.encode(vf, { keyFrame: fno % (FILM_FPS * 2) === 0 }); vf.close();
        fno++;
        while (venc.encodeQueueSize > 4) await new Promise(r => { venc.addEventListener('dequeue', r, { once: true }); setTimeout(r, 50); });
        if (err) throw err;
      }
      pg.drawImage(canvas, 0, 0);
      shot.close(); p.photo?.close(); p.photo = null;
      if (p.video) { p.video.removeAttribute('src'); p.video.load(); }
    }
    say('Finishing the file…', 0.99);
    await venc.flush();
    if (err) throw err;
    muxer.finalize();
    const name = `Le Grand Cirque - ${R.Y} - ${R.who}.mp4`;
    const blob = new Blob([target.buffer], { type: 'video/mp4' });
    result = blob;
    // 4. Keep or share: the browser wants a fresh touch for that, hence the buttons
    if (!opts.silent) {
      const file = new File([blob], name, { type: 'video/mp4' });
      const canShare = !!navigator.canShare?.({ files: [file] });
      ui.querySelector('.rc-making-box b').textContent = '🎬 Video ready';
      say(`${Math.floor(total / 60)} min ${String(Math.round(total % 60)).padStart(2, '0')} · ${(blob.size / 1048576).toFixed(1)} MB`, 1);
      ui.querySelector('.rc-making-btns').innerHTML = `<button type="button" data-mk="save">⬇ Save</button>${canShare ? '<button type="button" data-mk="share">↗ Share</button>' : ''}<button type="button" data-mk="close">Close</button>`;
      await new Promise(done => {
        ui.querySelector('[data-mk="save"]').onclick = e => { e.stopPropagation(); download(blob, name); showToast('🎬 Video saved to Downloads.'); };
        const sh = ui.querySelector('[data-mk="share"]');
        if (sh) sh.onclick = e => { e.stopPropagation(); navigator.share({ files: [file], title: `My year in flight ${R.Y}` }).catch(() => {}); };
        ui.querySelector('[data-mk="close"]').onclick = e => { e.stopPropagation(); done(); };
        const iv = setInterval(() => { if (!RC || RC.el !== el || !el.contains(ui)) { clearInterval(iv); done(); } }, 500);
      });
    }
  } catch (e) {
    if (e.message !== 'cancel') showToast(`The video could not be made: ${e.message || e}`, true);
    else showToast('Canceled.');
  } finally {
    tmp.forEach(b => { try { b.close(); } catch (e) {} });
    ui.remove();
    el.classList.remove('rc-export', 'rc-snap', 'rc-film', 'rc-snap-clear');
    if (RC && RC.el === el) { RC.making = false; RC.cancelMaking = false; recapGo(Math.max(0, startAt)); }
  }
  return result;
}
// ─── The recap as a printed book: CEWE Kompakt kvadratisk, 15 × 15 cm, hard cover ───
// Each page is HTML drawn at print size, turned into a picture (html-to-image, as for the video), then put in a PDF
// (jsPDF): 15 cm pages plus a bleed on each side (cut away by the printer), at 300 dots per inch.
// Inner pages: at least 26, then by 4 (CEWE's rule); pages for notes fill what is missing.
const BOOK = { mm: 150, bleed: 3, px: 4, dpi: 300, minPages: 26, step: 4 };
const JSPDF_URL = 'lib/jspdf.umd.min.js';
const BOOK_SIDE = (BOOK.mm + 2 * BOOK.bleed) * BOOK.px;   // a page, bleed included, in CSS pixels
const spitPaths = () => document.querySelector('.logo-mark svg')?.innerHTML || '';   // the Spitfire of the header

// The pages of the book, in order (covers apart)
async function bookPages(R) {
  const P = [];
  const page = (cls, inner, extra = '') => P.push(`<div class="bk-page ${cls}">${extra}<div class="bk-in">${inner}</div><div class="bk-folio"></div></div>`);
  const flags = ccs => ccs.map(cc => countryFlag(cc)).join(' ');
  const earth = R.km / 40075;
  // 1. Title
  page('bk-title', `
    <div class="bk-brand"><svg viewBox="0 0 64 64" fill="currentColor">${spitPaths()}</svg> Le Grand Cirque</div>
    <div class="bk-emb">${rankEmblemSVG(R.rank)}</div>
    <div class="bk-year">${R.Y}</div>
    <h1 class="bk-h">Your year in flight</h1>
    <div class="bk-kicker">${esc(R.who)} · ${esc(R.rankName)}</div>`);
  // 2. The figures
  page('', `
    <div class="bk-kicker">This year, you took</div>
    <div class="bk-big">${R.n}</div><div class="bk-unit">${R.n > 1 ? 'flights' : 'flight'}</div>
    <div class="bk-row"><b>${fmtInt(R.km)}</b> km · <b>${fmtInt(Math.round(R.mins / 60))}</b> hours in the air</div>
    <p class="bk-p">that is ${earth >= 1 ? `${earth.toFixed(1)} times around` : `${Math.round(earth * 100)}% of the way around`} the Earth</p>`);
  // 3. The map
  page('bk-mappage', `
    <div class="bk-kicker">Your year, flight by flight</div>
    <div class="bk-map">${recapMapSVG(R, 0)}</div>
    <p class="bk-p">${plural(R.countries.length, 'country', 'countries')} · ${plural(new Set(R.flights.flatMap(f => [f.from, f.to])).size, 'airport', 'airports')} · ${flags(R.countries)}</p>`);
  // 4. Against the other years
  if (R.compare) {
    const C = R.compare, max = Math.max(...C.bars.map(b => b.km)) || 1, nb = C.bars.length, bw = 300 / nb;
    const bars = C.bars.map((b, i) => { const h = Math.max(1.5, b.km / max * 108); return `<rect x="${(10 + i * bw + bw * 0.14).toFixed(1)}" y="${(118 - h).toFixed(1)}" width="${(bw * 0.72).toFixed(1)}" height="${h.toFixed(1)}" rx="${Math.min(2, bw * 0.2).toFixed(1)}" fill="${b.y === R.Y ? '#74202C' : '#d8c9b2'}"/>`; }).join('');
    const sign = (d, u = '') => d > 0 ? `+${fmtInt(d)}${u}` : d < 0 ? `−${fmtInt(-d)}${u}` : 'same';
    const pct = C.prev.km ? Math.round((C.now.km - C.prev.km) / C.prev.km * 100) : null;
    const line = C.rank === 1 ? 'Your biggest year in kilometers.' : C.lastBigger && C.lastBigger < R.Y - 1 ? `Your biggest year since ${C.lastBigger}.` : `Your ${ordinal(C.rank)} biggest year in kilometers, out of ${C.count} years of flying.`;
    const cell = (now, label, prev, delta) => `<div><b>${now}</b><span>${label}</span>${delta ? `<i>${delta}</i>` : ''}<small>in ${C.prev.y}: ${prev}</small></div>`;
    page('', `
      <div class="bk-kicker">Your year against the other years</div>
      <svg class="bk-years" viewBox="0 0 320 136">${bars}
        <text x="10" y="132" font-size="9" fill="#8a7560" font-family="Inter, sans-serif">${C.bars[0].y}</text>
        <text x="310" y="132" font-size="9" fill="#74202C" font-weight="700" text-anchor="end" font-family="Inter, sans-serif">${R.Y}</text></svg>
      <p class="bk-p"><b>${esc(line)}</b></p>
      ${C.prev.n ? `<div class="bk-cmp">${cell(R.n, 'flights', C.prev.n, sign(C.now.n - C.prev.n))}${cell(fmtInt(C.now.km), 'km', fmtInt(C.prev.km), pct == null ? '' : sign(pct, ' %'))}${cell(C.now.countries, 'countries', C.prev.countries, sign(C.now.countries - C.prev.countries))}</div>` : ''}`);
  }
  // 5. Destination and favorites
  const [dc, dn] = R.dests[0] || [], dcode = dc && R.destCode(dc);
  page('', `
    ${dc ? `<div class="bk-kicker">Your destination of the year</div>
    <div class="bk-flag">${countryFlag(AIRPORTS[dcode]?.country)}</div>
    <h2 class="bk-h">${esc(dc)}</h2><p class="bk-p">${plural(dn, 'arrival', 'arrivals')}${R.dests[1]?.[1] >= 2 ? ` · close behind: ${esc(R.dests[1][0])}` : ''}</p>` : ''}
    <div class="bk-kicker bk-gap">Your favorites</div>
    <div class="bk-cards">
      ${R.airlines[0] ? `<div><small>Airline</small><b>${esc(R.airlines[0][0])}</b><span>${plural(R.airlines[0][1], 'flight', 'flights')}</span></div>` : ''}
      ${R.types[0] ? `<div><small>Aircraft</small><b>${esc(R.types[0][0])}</b><span>${plural(R.types[0][1], 'flight', 'flights')}</span></div>` : ''}
      ${R.people[0] ? `<div><small>Travel companion</small><b>${esc(R.people[0][0])}</b><span>${plural(R.people[0][1], 'flight', 'flights')} together</span></div>` : ''}
    </div>`);
  // 6. Firsts
  if (R.newCountries.length || R.newAirports.length || R.newAirlines.length || R.newTypes.length) page('', `
    <div class="bk-kicker">For the first time</div>
    <div class="bk-list">
      ${R.newCountries.length ? `<div><b>${plural(R.newCountries.length, 'new country', 'new countries')}</b><span>${flags(R.newCountries)} ${R.newCountries.map(cc => esc(countryName(cc))).join(', ')}</span></div>` : ''}
      ${R.newAirports.length ? `<div><b>${plural(R.newAirports.length, 'new airport', 'new airports')}</b><span>${R.newAirports.map(c => `${esc(c)} ${esc(city(c))}`).join(' · ')}</span></div>` : ''}
      ${R.newAirlines.length ? `<div><b>${plural(R.newAirlines.length, 'new airline', 'new airlines')}</b><span>${R.newAirlines.map(esc).join(' · ')}</span></div>` : ''}
      ${R.newTypes.length ? `<div><b>${plural(R.newTypes.length, 'new aircraft type', 'new aircraft types')}</b><span>${R.newTypes.map(esc).join(' · ')}</span></div>` : ''}
    </div>`);
  // 7. The longest flight, and the records
  const L = R.longest;
  page('', `
    <div class="bk-kicker">Your longest flight</div>
    <div class="bk-route"><b>${esc(L.from)}</b><i>✈</i><b>${esc(L.to)}</b></div>
    <p class="bk-p">${esc(city(L.from))} → ${esc(city(L.to))}, on ${esc(formatDate(L.date))}</p>
    <div class="bk-big bk-big2">${fmtInt(L.distKm)}<small> km</small></div>
    <p class="bk-p">${durMinutes(L) ? `${Math.floor(durMinutes(L) / 60)} h ${String(durMinutes(L) % 60).padStart(2, '0')} of flying` : ''}${L.airline ? ` with ${esc(L.airline)}` : ''}</p>
    ${R.records.length ? `<div class="bk-kicker bk-gap">${R.records.length > 1 ? 'Records broken' : 'Record broken'}</div>
    <div class="bk-list bk-small">${R.records.map(r => `<div><b>${r.icon} ${esc(r.title)}: ${esc(r.what)}, ${esc(r.value)}</b><span>previous record: ${esc(r.old)}</span></div>`).join('')}</div>` : ''}`);
  // 8. The logbook: every flight of the year, like a pilot's log
  const rows = R.flights.map(f => `<tr><td>${esc(formatDate(f.date).slice(0, 5))}</td><td><b>${esc(f.from)} → ${esc(f.to)}</b><small>${esc(city(f.from))} → ${esc(city(f.to))}</small></td><td>${esc([f.airline, f.flightNumber].filter(Boolean).join(' ') || '–')}</td><td>${esc(f.aircraftType || '–')}</td><td>${durMinutes(f) ? `${Math.floor(durMinutes(f) / 60)} h ${String(durMinutes(f) % 60).padStart(2, '0')}` : '–'}</td></tr>`);
  for (let k = 0; k < rows.length; k += 11) page('bk-logpage', `
    <div class="bk-kicker">Logbook ${R.Y}${rows.length > 11 ? ` · ${k / 11 + 1}/${Math.ceil(rows.length / 11)}` : ''}</div>
    <table class="bk-log"><thead><tr><th>Date</th><th>Route</th><th>Flight</th><th>Aircraft</th><th>Duration</th></tr></thead><tbody>${rows.slice(k, k + 11).join('')}</tbody></table>`);
  // 9. Stamps: the countries of the year
  page('', `
    <div class="bk-kicker">Your ${R.Y} stamps</div>
    <div class="bk-stamps">${R.countries.map((cc, i) => `<div class="bk-stamp" style="transform:rotate(${[-8, 5, -3, 7, -6, 4][i % 6]}deg)"><span>${countryFlag(cc)}</span><b>${esc(countryName(cc))}</b><small>${R.Y}</small></div>`).join('')}</div>`);
  // 10. The trips, then a chapter of photos for each trip that has some
  if (R.trips.length) page('', `
    <div class="bk-kicker">Your trips</div>
    <ol class="bk-trips">${R.trips.map(t => `<li><span>${esc(formatDate(t.start).slice(0, 5))}</span><b>${esc(t.title)}</b><small>${flags(t.countries)} · ${plural(t.n, 'flight', 'flights')}</small></li>`).join('')}</ol>`);
  for (const c of R.chapters) {
    const photos = c.items.filter(x => x.kind === 'photo');
    if (!photos.length) continue;
    const trip = R.trips.find(t => t.start === c.start);
    page('bk-opener', `
      <div class="bk-kicker">${esc(formatDate(c.start))} → ${esc(formatDate(c.end))}</div>
      <div class="bk-flag">${flags(c.countries)}</div>
      <h2 class="bk-h bk-hbig">${esc(c.title)}</h2>
      ${trip ? `<p class="bk-p">${plural(trip.n, 'flight', 'flights')}${trip.km ? ` · ${fmtInt(trip.km)} km` : ''}</p>` : ''}`);
    // Two landscape photos one above the other, two upright ones side by side, otherwise one per page; never cropped
    const urls = await Promise.all(photos.map(x => mediaURL(x).catch(() => null)));
    const items = photos.map((x, i) => ({ url: urls[i], wide: (x.w || 4) >= (x.h || 3) })).filter(x => x.url);
    for (let i = 0; i < items.length;) {
      const a = items[i], b = items[i + 1];
      const pair = b && a.wide === b.wide;
      const img = x => `<div class="bk-ph"><img src="${x.url}" alt=""></div>`;
      page(`bk-photos ${pair ? (a.wide ? 'bk-two-rows' : 'bk-two-cols') : 'bk-one'}`, pair ? img(a) + img(b) : img(a), '');
      P[P.length - 1] = P[P.length - 1].replace('<div class="bk-folio"></div>', `<div class="bk-folio bk-cap">${esc(c.title)}</div>`);
      i += pair ? 2 : 1;
    }
  }
  // 11. Achievements of the year
  if (R.earned.length) page('', `
    <div class="bk-kicker">Your ${R.Y} achievements</div>
    <div class="bk-big bk-big2">${R.earned.length}</div><div class="bk-unit">${R.earned.length > 1 ? 'achievements unlocked' : 'achievement unlocked'}</div>
    <div class="bk-badges">${R.earned.slice(0, 12).map(b => `<span>${b.icon} ${esc(b.title)}</span>`).join('')}</div>
    ${R.earned.length > 12 ? `<p class="bk-p">and ${R.earned.length - 12} more</p>` : ''}`);
  // 12. Next year
  if (R.next.length) page('', `
    <div class="bk-kicker">And in ${R.Y + 1}?</div>
    <p class="bk-p">Your next achievements within reach:</p>
    <div class="bk-list bk-small">${R.next.map(x => `<div><b>${x.icon} ${esc(x.title)}</b><span>${esc(x.when)} · ${esc(x.sub)}</span></div>`).join('')}</div>`);
  // 13. The traveler of the year, and the summary
  page('', `
    <div class="bk-kicker">This year, you were</div>
    <h2 class="bk-h bk-hbig">${esc(R.profile.name)}</h2>
    <p class="bk-p">${esc(R.profile.line)}</p>
    <div class="bk-card">
      <div><b>${R.n}</b><small>flights</small></div><div><b>${fmtInt(R.km)}</b><small>km</small></div>
      <div><b>${R.countries.length}</b><small>countries</small></div><div><b>${R.newCountries.length}</b><small>new countries</small></div>
    </div>
    <p class="bk-p">See you next year ✈</p>`);
  // Pages for notes, up to CEWE's count (26 at least, then by 4)
  let total = Math.max(BOOK.minPages, P.length);
  if ((total - BOOK.minPages) % BOOK.step) total += BOOK.step - (total - BOOK.minPages) % BOOK.step;
  while (P.length < total) page('bk-notes', `<div class="bk-kicker">Notes</div><div class="bk-lines">${'<i></i>'.repeat(11)}</div>`);
  // page numbers
  return P.map((h, i) => h.replace('<div class="bk-folio"></div>', `<div class="bk-folio">${i + 1}</div>`));
}
async function bookCovers(R) {
  const bg = R.bgIntro || R.bgOutro || R.chapters.flatMap(c => c.items).find(x => x.kind === 'photo');
  const url = bg ? await mediaURL(bg).catch(() => null) : null;
  const front = `<div class="bk-page bk-cover">${url ? `<img class="bk-cover-img" src="${url}" alt="">` : ''}<div class="bk-cover-shade"></div>
    <div class="bk-in bk-cover-in">
      <div class="bk-brand"><svg viewBox="0 0 64 64" fill="currentColor">${spitPaths()}</svg> Le Grand Cirque</div>
      <div class="bk-year">${R.Y}</div><h1 class="bk-h">Your year in flight</h1>
      <div class="bk-kicker">${esc(R.who)}</div></div></div>`;
  // The back: the closing photo of the recap (or the last photo of the year), with only a small title at the bottom
  const photos = R.chapters.flatMap(c => c.items).filter(x => x.kind === 'photo');
  const bgBack = R.bgOutro && R.bgOutro !== bg ? R.bgOutro : [...photos].reverse().find(x => x !== bg);
  const urlBack = bgBack ? await mediaURL(bgBack).catch(() => null) : null;
  const back = urlBack ? `<div class="bk-page bk-back bk-back-photo"><img class="bk-cover-img" src="${urlBack}" alt=""><div class="bk-back-shade"></div>
      <div class="bk-back-foot"><svg viewBox="0 0 64 64" fill="currentColor">${spitPaths()}</svg> Le Grand Cirque · ${R.Y} · ${esc(R.who)}</div></div>`
    : `<div class="bk-page bk-back"><div class="bk-in">
      <svg class="bk-back-logo" viewBox="0 0 64 64" fill="currentColor">${spitPaths()}</svg>
      <div class="bk-back-name">Le Grand Cirque</div><div class="bk-kicker">${esc(R.who)} · ${R.Y}</div></div></div>`;
  return { front, back };
}

async function recapMakeBook(opts = {}) {
  if (!RC || RC.making) return null;
  RC.making = true; RC.cancelMaking = false; RC.film = false;
  clearTimeout(RC.timer); cancelAnimationFrame(RC.raf);
  RC.audio?.pause(); RC.vid.pause();
  const el = RC.el, R = RC.R;
  el.insertAdjacentHTML('beforeend', `<div class="rc-making"><div class="rc-making-box"><b>Making the book</b>
    <span class="rc-making-p">Getting ready…</span><i class="rc-making-bar"><u></u></i>
    <div class="rc-making-btns"><button type="button" data-mk="cancel">Cancel</button></div></div></div>`);
  const ui = el.querySelector('.rc-making');
  const say = (txt, frac) => { ui.querySelector('.rc-making-p').textContent = txt; if (frac != null) ui.querySelector('.rc-making-bar u').style.width = `${Math.round(frac * 100)}%`; };
  ui.querySelector('[data-mk="cancel"]').onclick = e => { e.stopPropagation(); RC.cancelMaking = true; };
  const check = () => { if (!RC || RC.cancelMaking) throw new Error('cancel'); };
  const stage = document.createElement('div'); stage.className = 'bk-stage'; document.body.appendChild(stage);
  let result = null;
  try {
    await Promise.all([needLib(HTML2IMG_URL, 'htmlToImage'), needLib(JSPDF_URL, 'jspdf')]);
    await document.fonts.ready;
    const fontEmbedCSS = await filmFonts();
    const inner = await bookPages(R), cov = await bookCovers(R);
    const all = [cov.front, ...inner, cov.back].slice(0, opts.limit || 1e9);
    const sideMm = BOOK.mm + 2 * BOOK.bleed, sidePx = Math.round(sideMm / 25.4 * BOOK.dpi);
    const pdf = new jspdf.jsPDF({ unit: 'mm', format: [sideMm, sideMm], orientation: 'portrait', compress: true });
    for (let i = 0; i < all.length; i++) {
      check();
      say(`Page ${i + 1} of ${all.length}`, i / all.length);
      stage.innerHTML = all[i];
      const pg = stage.firstElementChild;
      await Promise.all([...pg.querySelectorAll('img')].map(im => im.complete ? 0 : new Promise(r => { im.onload = im.onerror = r; })));
      bookPrep(pg);
      const canvas = await htmlToImage.toCanvas(pg, { pixelRatio: sidePx / BOOK_SIDE, width: BOOK_SIDE, height: BOOK_SIDE, ...(fontEmbedCSS ? { fontEmbedCSS } : { skipFonts: true }) });
      if (i) pdf.addPage([sideMm, sideMm], 'portrait');
      pdf.addImage(canvas.toDataURL('image/jpeg', 0.92), 'JPEG', 0, 0, sideMm, sideMm, undefined, 'FAST');
      if (opts.thumbs) { const t = document.createElement('canvas'), z = opts.thumbSize || 300; t.width = t.height = z; t.getContext('2d').drawImage(canvas, 0, 0, z, z); opts.thumbs.push(t.toDataURL('image/jpeg', 0.8)); }
    }
    say('Finishing the file…', 1);
    const blob = pdf.output('blob');
    result = blob;
    const name = `Le Grand Cirque - ${R.Y} - ${R.who} - book 15x15.pdf`;
    if (!opts.silent) {
      const file = new File([blob], name, { type: 'application/pdf' });
      const canShare = !!navigator.canShare?.({ files: [file] });
      ui.querySelector('.rc-making-box b').textContent = '📖 Book ready';
      say(`${all.length} pages (${all.length - 2} inside pages and the cover) · ${(blob.size / 1048576).toFixed(1)} MB`, 1);
      ui.querySelector('.rc-making-btns').innerHTML = `<button type="button" data-mk="save">⬇ Save</button>${canShare ? '<button type="button" data-mk="share">↗ Share</button>' : ''}<button type="button" data-mk="close">Close</button>`;
      await new Promise(done => {
        ui.querySelector('[data-mk="save"]').onclick = e => { e.stopPropagation(); download(blob, name); showToast('📖 Book saved to Downloads.'); };
        const sh = ui.querySelector('[data-mk="share"]');
        if (sh) sh.onclick = e => { e.stopPropagation(); navigator.share({ files: [file], title: `My year in flight ${R.Y}` }).catch(() => {}); };
        ui.querySelector('[data-mk="close"]').onclick = e => { e.stopPropagation(); done(); };
        const iv = setInterval(() => { if (!RC || RC.el !== el || !el.contains(ui)) { clearInterval(iv); done(); } }, 500);
      });
    }
  } catch (e) {
    if (e.message !== 'cancel') showToast(`The book could not be made: ${e.message || e}`, true);
    else showToast('Canceled.');
  } finally {
    stage.remove(); ui.remove();
    if (RC && RC.el === el) { RC.making = false; RC.cancelMaking = false; recapGo(Math.max(0, RC.i)); }
  }
  return result;
}
// The SVG of a page, ready for its picture: the styles written on each element (as for the video)
function bookPrep(root) {
  keepLines(root.querySelectorAll('*'));
  root.querySelectorAll('svg').forEach(svg => {
    const vb = svg.viewBox?.baseVal, k = vb && vb.width && svg.clientWidth ? vb.width / svg.clientWidth : 1;
    svg.querySelectorAll('*').forEach(n => {
      const cs = getComputedStyle(n);
      ['fill', 'fill-opacity', 'stroke', 'stroke-opacity', 'stroke-linecap', 'stroke-linejoin', 'opacity', 'stroke-dasharray', 'stroke-dashoffset'].forEach(p => n.style.setProperty(p, cs.getPropertyValue(p)));
      if (cs.getPropertyValue('vector-effect') === 'non-scaling-stroke') { n.style.setProperty('stroke-width', String(parseFloat(cs.strokeWidth) * k)); n.style.setProperty('vector-effect', 'none'); }
      else n.style.setProperty('stroke-width', cs.getPropertyValue('stroke-width'));
    });
  });
}

function closeRecap() {
  if (!RC) return;
  clearTimeout(RC.timer); cancelAnimationFrame(RC.raf);
  if (RC.audio) { RC.audio.pause(); RC.audio.removeAttribute('src'); }
  RC.vid.pause(); RC.vid.removeAttribute('src');
  RC.ac?.close().catch(() => {});
  if (RC.making) RC.cancelMaking = true;
  RC.el.querySelector('.rc-mute')?.remove();
  RC.el.classList.remove('rc-film');
  RC.el.classList.remove('open');
  document.body.style.overflow = '';
  RC = null;
}
// The summary as a picture (story format, 1080 × 1920): shared from the phone, saved on a computer
async function recapShare() {
  if (!RC) return;
  const R = RC.R, W = 1080, H = 1920;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  const gr = g.createLinearGradient(0, 0, W, H); gr.addColorStop(0, '#6b1f6e'); gr.addColorStop(0.6, '#1f1147'); gr.addColorStop(1, '#0b0714');
  g.fillStyle = gr; g.fillRect(0, 0, W, H);
  const bg = R.bgOutro || R.bgIntro;
  if (bg) {
    try {
      const img = await new Promise(async (res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = await mediaURL(bg); });
      const k = Math.max(W / img.width, H / img.height);
      g.globalAlpha = 0.38; g.drawImage(img, (W - img.width * k) / 2, (H - img.height * k) / 2, img.width * k, img.height * k); g.globalAlpha = 1;
      const sh = g.createLinearGradient(0, 0, 0, H); sh.addColorStop(0, 'rgba(11,7,20,.55)'); sh.addColorStop(0.4, 'rgba(11,7,20,.15)'); sh.addColorStop(1, 'rgba(11,7,20,.8)');
      g.fillStyle = sh; g.fillRect(0, 0, W, H);
    } catch (e) { /* no background */ }
  }
  const serif = getComputedStyle(document.documentElement).getPropertyValue('--serif') || 'Georgia, serif';
  const sans = getComputedStyle(document.documentElement).getPropertyValue('--sans') || 'sans-serif';
  g.textAlign = 'center'; g.fillStyle = '#fff';
  g.font = `700 34px ${sans}`; g.fillText(`${R.who.toUpperCase()} · ${R.rankName.toUpperCase()}`, W / 2, 230);
  const yg = g.createLinearGradient(240, 0, 840, 0); yg.addColorStop(0, '#ffd27a'); yg.addColorStop(1, '#e0573a');
  g.fillStyle = yg; g.font = `800 300px ${serif}`; g.fillText(String(R.Y), W / 2, 540);
  g.fillStyle = '#fff'; g.font = `700 76px ${serif}`; g.fillText('My year in flight', W / 2, 660);
  const cells = [[R.n, R.n > 1 ? 'flights' : 'flight'], [fmtInt(R.km), 'km'], [R.countries.length, R.countries.length > 1 ? 'countries' : 'country'], [R.newCountries.length, 'new countries']];
  cells.forEach(([v, l], i) => {
    const x = 120 + (i % 2) * 440, y = 760 + Math.floor(i / 2) * 260;
    g.fillStyle = 'rgba(255,255,255,.12)'; g.beginPath(); g.roundRect(x, y, 400, 220, 34); g.fill();
    g.fillStyle = '#fff'; g.font = `800 96px ${serif}`; g.fillText(String(v), x + 200, y + 125);
    g.font = `500 36px ${sans}`; g.globalAlpha = 0.85; g.fillText(l, x + 200, y + 180); g.globalAlpha = 1;
  });
  [[R.dests[0]?.[0] || '–', 'destination of the year', 1300], [R.profile.name, 'profile of the year', 1560]].forEach(([v, l, y]) => {
    g.fillStyle = 'rgba(255,255,255,.12)'; g.beginPath(); g.roundRect(120, y, 840, 220, 34); g.fill();
    g.fillStyle = '#fff'; g.font = `800 72px ${serif}`; g.fillText(String(v), W / 2, y + 115);
    g.font = `500 36px ${sans}`; g.globalAlpha = 0.85; g.fillText(l, W / 2, y + 175); g.globalAlpha = 1;
  });
  g.font = `500 30px ${sans}`; g.globalAlpha = 0.7; g.fillText('Le Grand Cirque', W / 2, H - 50); g.globalAlpha = 1;
  const blob = await new Promise(res => c.toBlob(res, 'image/png'));
  const file = new File([blob], `le-grand-cirque-${R.Y}-${carnet}.png`, { type: 'image/png' });
  if (navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file], title: `My year in flight ${R.Y}` }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  download(blob, file.name);
  showToast('🖼 Recap image saved.');
}
document.addEventListener('keydown', e => {
  if (!RC || RC.making) return;
  if (e.key === 'Escape') { e.preventDefault(); closeRecap(); }
  else if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'Enter') { e.preventDefault(); recapGo(RC.i + 1); }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); recapGo(RC.i - 1); }
});

// The way in: a banner on the passport, for the years that have a recap
// The photos of a recap, from the album (they stay free to change, even in a frozen recap)
function recapAlbumPart(Y) {
  return {
    chapters: yearTrips(Y).map(t => ({ title: t.title, start: t.start, end: t.end, countries: t.countries, items: tripItems(t).filter(isPicked) })).filter(c => c.items.length),
    bgIntro: album.items.find(x => x.role?.[carnet] === 'intro'), bgOutro: album.items.find(x => x.role?.[carnet] === 'outro')
  };
}

// ─── Frozen recaps: from 15 January, the recap of the year before is kept as it was ───
// recaps/<year>-<logbook>.json in the data repository holds every figure and text of the recap (flights, map, comparison,
// records, next year, rank). The recap, its video and its book are then made from it, whatever changes in the code or
// the data later. Only the photos still come from the album. To make a frozen recap again: delete its file.
const RECAP_FREEZE_DAY = '01-15';
const recapFile = (Y, who = carnet) => `recaps/${Y}-${who}.json`;
const frozenRecaps = {};   // 'logbook|year' -> the snapshot, or null when there is none
// The snapshot of a recap: plain data only
function recapSnapshot(R) {
  const fl = f => ({ id: f.id, date: f.date, from: f.from, to: f.to, airline: f.airline || '', flightNumber: f.flightNumber || '', aircraftType: f.aircraftType || '',
    departureTime: f.departureTime || '', arrivalTime: f.arrivalTime || '', schedDep: f.schedDep || '', distKm: f.distKm || getDistance(f.from, f.to), durationMin: durMinutes(f) });
  return {
    schema: 1, frozen: todayISO(), carnet, Y: R.Y, who: R.who, rank: R.rank, rankName: R.rankName,
    n: R.n, km: R.km, mins: R.mins, home: R.home, countries: R.countries,
    dests: R.dests, destCodes: Object.fromEntries(R.dests.map(([c]) => [c, R.destCode(c)])),
    newCountries: R.newCountries, newAirports: R.newAirports, newAirlines: R.newAirlines, newTypes: R.newTypes,
    airlines: R.airlines, types: R.types, people: R.people, trips: R.trips, profile: R.profile,
    earned: R.earned.map(b => ({ icon: b.icon, title: b.title, date: b.f?.date || '' })),
    compare: R.compare, records: R.records, next: R.next,
    flights: R.flights.map(fl), longest: fl(R.longest)
  };
}
function recapFromSnapshot(snap) {
  return { ...snap, destCode: c => snap.destCodes?.[c], ...recapAlbumPart(snap.Y) };
}
// The frozen recap of a year: the snapshot, null when there is none, undefined when it could not be read
async function frozenRecap(Y) {
  if (Y >= +todayISO().slice(0, 4)) return null;
  const k = `${carnet}|${Y}`;
  if (!(k in frozenRecaps)) {
    try { frozenRecaps[k] = (await readDataFile(recapFile(Y))).doc || null; } catch (e) { return undefined; }
  }
  return frozenRecaps[k];
}
async function recapFor(Y) {
  const snap = await frozenRecap(Y);
  return snap ? recapFromSnapshot(snap) : recapData(Y);
}
// After each loading: freeze the recaps whose 15 January has come (each logbook when it is opened)
let freezing = false;
async function recapFreezeDue() {
  if (freezing || !cfg || DEMO) return;
  freezing = true;
  const who = carnet;
  try {
    const t = todayISO(), y = +t.slice(0, 4);
    for (const Y of recapYears()) {
      if (Y >= y || t < `${Y + 1}-${RECAP_FREEZE_DAY}` || !flights.some(f => f.date.startsWith(String(Y)))) continue;
      if ((await frozenRecap(Y)) !== null) continue;   // already frozen, or not readable now: next time
      if (!albumLoaded) await loadAlbum();
      if (carnet !== who) return;
      const R = recapData(Y);
      const kept = album.ranks?.[String(Y)]?.[carnet];
      if (kept != null) { R.rank = kept; R.rankName = RANK_NAMES()[kept]; }
      const snap = recapSnapshot(R);
      await queue(() => putFile(recapFile(Y, who), utf8ToB64(JSON.stringify(snap, null, 2) + '\n'), `Recap ${Y} frozen (${CARNETS[who].label})`));
      frozenRecaps[`${who}|${Y}`] = snap;
    }
  } catch (e) { /* tried again at the next opening */ } finally { freezing = false; }
}

// The rank shown in a recap is the one at the end of its year: kept in album.json while the year runs,
// so a later rank does not change an old recap
function recapKeepRank(R) {
  const key = String(R.Y), kept = album.ranks?.[key]?.[carnet];
  if (todayISO().slice(0, 4) === key) {
    if (albumLoaded && kept !== R.rank) {
      album.ranks = { ...(album.ranks || {}), [key]: { ...(album.ranks?.[key] || {}), [carnet]: R.rank } };
      saveAlbum(`Recap ${key}: rank of the year`).catch(() => {});
    }
  } else if (kept != null) { R.rank = kept; R.rankName = RANK_NAMES()[kept]; }
}
function recapBanner() {
  const years = recapYears().filter(Y => flights.some(f => f.date.startsWith(String(Y))));
  const Y = years.pop();
  if (!Y) return '';
  const older = years.length ? `<div class="rc-older">Earlier recaps: ${years.reverse().map(y => `<button type="button" onclick="openRecap(${y})">${y}</button>`).join('')}</div>` : '';
  return `<div class="rc-launch-row"><button type="button" class="rc-launch" onclick="openRecap(${Y})"><span class="rc-launch-y">${Y}</span><span><b>Your year in flight</b><small>The ${Y} recap, in a few screens</small></span><i aria-hidden="true">▶</i></button>
    <button type="button" class="rc-album-btn" onclick="openAlbum()" title="Photos and videos for the recaps">📷<small>Photos</small></button></div>${older}`;
}

// ═══════════════════════════════════════
//  ANALYTICS
// ═══════════════════════════════════════
let yearMode = 'flights';   // what the year chart shows: flights, km or hours

// Statistics: the same sections for every logbook. With a history, the flights of the history count too.
// A section that needs a date, a month, an aircraft or a seat uses only the flights where it is known,
// and says how many they are: nothing is placed at random.
const DIST_BUCKETS = [[0, 500, 'under 500'], [500, 1000, '500 to 1,000'], [1000, 2500, '1,000 to 2,500'], [2500, 5000, '2,500 to 5,000'], [5000, 10000, '5,000 to 10,000'], [10000, Infinity, 'over 10,000']];
const HAULS = [['court', 'Short-haul', 'under 1,500 km', 0, 1500, 'var(--accent)'], ['moyen', 'Medium-haul', '1,500 to 4,000 km', 1500, 4000, 'var(--yellow)'], ['long', 'Long-haul', 'over 4,000 km', 4000, Infinity, 'var(--passport)']];
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function renderAnalytics() {
  charts.forEach(c => c.destroy());
  charts = [];
  const container = $('charts-container');
  const hist = hasHistory();
  if (!flights.length && !hist) {
    container.innerHTML = '<div class="empty-state"><div class="emoji">📊</div><p>Add flights to see the stats.</p></div>';
    return;
  }
  const T = logTotals();
  const legs = T.legs;
  const pct = (x, t) => t ? Math.round(x / t * 100) : 0;
  // "known for X flights out of Y", only when some are missing
  const cov = (x, what) => x < T.n ? `<p class="muted st-cov">${what} for ${fmtInt(x)} of ${fmtInt(T.n)} flights.</p>` : '';

  // Flight time: the real one when known, else estimated from the distance
  let estimated = 0;
  const minsOf = f => { if (f.durationMin > 0) return f.durationMin; estimated++; return estFlightMin(f.distKm || 0); };
  let totalMins = flights.reduce((s, f) => s + minsOf(f), 0);
  routes.forEach(r => { totalMins += r.count * estFlightMin(r.distKm); estimated += r.count; });

  // Per year: detailed flights, and flights of the history whose year is remembered
  const byYear = {};
  const addYear = (y, n, km, mins) => { const Y = byYear[y] = byYear[y] || { flights: 0, km: 0, hours: 0 }; Y.flights += n; Y.km += km; Y.hours += mins / 60; };
  flights.forEach(f => addYear(f.date.slice(0, 4), 1, f.distKm || 0, f.durationMin > 0 ? f.durationMin : estFlightMin(f.distKm || 0)));
  routes.forEach(r => (r.known || []).forEach(k => { if (k.year) addYear(String(k.year), k.n, k.n * r.distKm, k.n * estFlightMin(r.distKm)); }));
  const ys = Object.keys(byYear).map(Number);
  const years = [];
  if (ys.length) for (let y = Math.min(...ys); y <= Math.max(...ys); y++) years.push(String(y));
  const withYear = Object.values(byYear).reduce((s, Y) => s + Y.flights, 0);

  // Per month: detailed flights, and remembered flights whose month is known
  const byMonth = Array(12).fill(0);
  flights.forEach(f => { byMonth[+f.date.slice(5, 7) - 1]++; });
  memoryTrips.forEach(t => t.legs.forEach(l => { const m = l.date ? +l.date.slice(5, 7) : l.month; if (m) byMonth[m - 1]++; }));
  const withMonth = byMonth.reduce((s, n) => s + n, 0);
  const maxMonth = Math.max(...byMonth), topMonth = byMonth.indexOf(maxMonth);

  const buckets = DIST_BUCKETS.map(([lo, hi]) => legs.filter(l => l.km >= lo && l.km < hi).reduce((s, l) => s + l.n, 0));
  const maxB = Math.max(...buckets), topB = buckets.indexOf(maxB);
  const hauls = HAULS.map(([k, name, range, lo, hi, color]) => {
    const ls = legs.filter(l => l.km >= lo && l.km < hi);
    return { k, name, range, color, n: ls.reduce((s, l) => s + l.n, 0), km: ls.reduce((s, l) => s + l.n * l.km, 0) };
  });

  const top = o => Object.entries(o).sort((a, b) => b[1] - a[1]);
  const passages = airportPassages();
  const byCountry = {};
  Object.entries(passages).forEach(([c, n]) => { const cc = AIRPORTS[c]?.country; if (cc) byCountry[cc] = (byCountry[cc] || 0) + n; });
  const topAirports = top(passages).filter(([c]) => AIRPORTS[c]);
  const topRoutes = [...legs].sort((a, b) => b.n - a.n || b.km - a.km);
  const topCountries = top(byCountry);
  // Airlines: flights of each one (detailed, remembered or deduced) ...
  const alFlights = {};
  legs.forEach(l => Object.entries(l.al).forEach(([a, v]) => { alFlights[a] = (alFlights[a] || 0) + v.n; }));
  const withAl = Object.values(alFlights).reduce((s, n) => s + n, 0);
  // ... or, with the Excel lists, in how many airports each one was taken or left
  const alAirports = {};
  if (hist) {
    const addAl = (name, code) => { (alAirports[name] = alAirports[name] || new Set()).add(code); };
    Object.entries(airportAirlines).forEach(([c, list]) => list.forEach(a => addAl(a, c)));
    flights.forEach(f => { if (f.airline) { addAl(f.airline, f.from); addAl(f.airline, f.to); } });
    airlinesList.forEach(a => { alAirports[a] = alAirports[a] || new Set(); });
  }
  const byAirports = hist && airlineSort === 'airports';
  const topAirlines = byAirports
    ? Object.entries(alAirports).map(([a, set]) => [a, set.size]).sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))
    : Object.entries(alFlights).filter(([, n]) => n).sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]));
  const nAirlines = hist ? Object.keys(alAirports).length : topAirlines.length;
  const byAircraft = {};
  flights.forEach(f => { const ac = f.aircraftType || f.registration; if (ac) byAircraft[ac] = (byAircraft[ac] || 0) + 1; });
  const topAircraft = top(byAircraft);
  const withAircraft = topAircraft.reduce((s, [, n]) => s + n, 0);

  const first = flights.reduce((m, f) => f.date < m ? f.date : m, '9999');
  const span = !years.length ? 0 : hist ? new Date().getFullYear() - +years[0] + 1 : years.length;   // with a history: since the first known year
  const rankCard = (id, title, sub, extra = '') => `<section class="st-card"><div class="st-card-head"><h2>${title}</h2><span>${sub}</span></div>${extra}<ol class="top-list" id="${id}"></ol>`;

  container.innerHTML = `
    <div class="st-head">
      <h1 class="fl-title">Stats</h1>
      <span class="muted">${hist
        ? `${fmtInt(T.n)} flights · ${plural(legs.length, 'route', 'routes')}${historyUntil ? ` · history until ${formatDate(historyUntil)}` : ''}${flights.length ? ` · including ${plural(flights.length, 'dated flight', 'dated flights')}` : ''}`
        : `${plural(flights.length, 'flight', 'flights')} since ${formatDate(first)}`}</span>
    </div>

    <div class="st-avg st-avg6">
      <div><b>${fmtInt(T.km / T.n)} km</b><span>per flight on average</span></div>
      <div><b>${T.n ? fmtDur(Math.round(totalMins / T.n)) : '–'}</b><span>flight time on average${estimated ? (estimated === T.n ? ' (estimated)' : ' (partly estimated)') : ''}</span></div>
      <div><b>${span ? (T.n / span).toFixed(1) : '–'}</b><span>flights per year${hist && years.length ? ` since ${years[0]}` : ''}</span></div>
      <div><b>${legs.length}</b><span>different routes</span></div>
      <div><b>${pct(hauls[2].km, T.km)}%</b><span>of kilometers on long-haul</span></div>
      <div><b>${withMonth ? MONTHS[topMonth] : '–'}</b><span>most frequent month${withMonth ? ` (${maxMonth} flights)` : ''}</span></div>
    </div>

    ${years.length ? `<section class="st-card st-wide">
      <div class="st-card-head">
        <h2>Over the years</h2>
        <div class="seg" role="tablist" aria-label="Value shown">
          ${[['flights', 'Flights'], ['km', 'Kilometers'], ['hours', 'Hours']].map(([k, l]) => `<button type="button" role="tab" data-year-mode="${k}" aria-selected="${yearMode === k}" class="${yearMode === k ? 'on' : ''}">${l}</button>`).join('')}
        </div>
      </div>
      <div class="st-chart"><canvas id="chart-year"></canvas></div>
      ${cov(withYear, 'Year known')}
    </section>` : ''}

    <section class="st-card st-wide">
      <div class="st-card-head"><h2>Departure month</h2><span>all years</span></div>
      <div class="months">${byMonth.map((n, i) => `<div class="month${n && i === topMonth ? ' best' : ''}" title="${MONTHS[i]}: ${plural(n, 'flight', 'flights')}">
          <span class="mv">${n || ''}</span><span class="mb" style="height:${maxMonth ? Math.max(n ? 6 : 2, Math.round(n / maxMonth * 100)) : 2}%"></span><span class="ml">${MONTHS_SHORT[i]}</span></div>`).join('')}</div>
      ${cov(withMonth, 'Month known')}
    </section>

    <section class="st-card st-wide">
      <div class="st-card-head"><h2>Short, medium and long-haul</h2><span>share of flights and kilometers</span></div>
      <div class="haul-bar" aria-hidden="true">${hauls.map(h => `<span style="width:${pct(h.km, T.km)}%;background:${h.color}"></span>`).join('')}</div>
      <div class="hauls">${hauls.map(h => `<div class="haul">
          <div class="haul-name"><i style="background:${h.color}"></i>${h.name}<small>${h.range}</small></div>
          <div class="haul-figs"><b>${fmtInt(h.n)}</b> flights · ${pct(h.n, T.n)}%</div>
          <div class="haul-figs"><b>${fmtInt(h.km)}</b> km · ${pct(h.km, T.km)}%</div>
        </div>`).join('')}</div>
    </section>

    <section class="st-card st-wide">
      <div class="st-card-head"><h2>Flight distance</h2><span>number of flights, in km</span></div>
      <div class="months buckets">${buckets.map((n, i) => `<div class="month${n && i === topB ? ' best' : ''}" title="${DIST_BUCKETS[i][2]} km: ${plural(n, 'flight', 'flights')}">
          <span class="mv">${n || ''}</span><span class="mb" style="height:${maxB ? Math.max(n ? 6 : 2, Math.round(n / maxB * 100)) : 2}%"></span><span class="ml">${DIST_BUCKETS[i][2]}</span></div>`).join('')}</div>
    </section>

    ${punctHTML()}
    <div class="st-grid">
      ${rankCard('top-airports', 'Airports', 'visits')}</section>
      ${rankCard('top-routes', 'Routes', 'flights, both directions')}</section>
      ${rankCard('top-countries', 'Countries', 'airport visits')}</section>
      ${rankCard('top-airlines', 'Airlines', `${nAirlines} different`, hist ? `<div class="pills" role="group" aria-label="Sort airlines">${[['flights', 'By flights'], ['airports', 'By airports']].map(([k, label]) =>
          `<button type="button" class="pill${k === airlineSort ? ' on' : ''}" data-airline-sort="${k}" aria-pressed="${k === airlineSort}">${label}</button>`).join('')}</div>` : '')}
        ${byAirports ? '<p class="muted st-cov">Number of airports where you boarded or left each airline.</p>'
          : hist && withAl < T.n ? `<p class="muted st-cov">Airline known for ${fmtInt(withAl)} of ${fmtInt(T.n)} flights: entered, remembered, or deduced from the airlines of each airport in the Excel file. The other routes had several possible airlines.</p>`
          : cov(withAl, 'Airline known')}</section>
      ${rankCard('top-aircraft', 'Aircraft types', 'flights')}${topAircraft.length ? '' : '<p class="muted st-cov">No aircraft type saved.</p>'}${topAircraft.length ? cov(withAircraft, 'Aircraft type known') : ''}</section>
    </div>

    <section class="st-card st-wide"><div class="st-card-head"><h2>Seats on board</h2><span>from the seat number</span></div><div id="seat-summary"></div></section>`;

  if (years.length && typeof Chart !== 'undefined') {
    const val = y => Math.round((byYear[y] || {})[yearMode] || 0);
    charts.push(new Chart($('chart-year'), {
      type: 'bar',
      data: { labels: years, datasets: [{ data: years.map(val), backgroundColor: cssVar('--accent'), hoverBackgroundColor: cssVar('--passport'), borderRadius: 6, maxBarThickness: 46 }] },
      options: {
        responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => `${fmtInt(c.raw)} ${{ flights: 'flights', km: 'km', hours: 'h' }[yearMode]}` } } },
        scales: {
          x: { ticks: { color: cssVar('--text3'), font: { family: 'IBM Plex Mono' }, autoSkip: true, maxRotation: 0 }, grid: { display: false } },
          y: { ticks: { color: cssVar('--text3'), precision: 0, callback: v => fmtInt(v) }, grid: { color: cssVar('--border') }, border: { display: false }, beginAtZero: true }
        }
      }
    }));
  }

  const bar = (n, max, color) => `<div class="bar-wrap"><div class="bar" style="width:${(n / (max || 1) * 100).toFixed(0)}%;background:${color}"></div></div>`;
  $('top-airports').innerHTML = topAirports.map(([c, n], i) => `<li>
      <span class="rank">${i + 1}</span><span class="rk-code">${esc(c)}</span><span class="rk-name">${esc(city(c))}</span>
      ${bar(n, topAirports[0][1], 'var(--accent)')}<span class="count">${n}</span></li>`).join('');
  $('top-routes').innerHTML = topRoutes.map((l, i) => `<li>
      <span class="rank">${i + 1}</span><span class="rk-code">${esc(l.a)} ${l.a === l.b ? '↺' : '↔ ' + esc(l.b)}</span>
      <span class="rk-name">${l.a === l.b ? esc(city(l.a)) + ', local flights' : esc(city(l.a)) + ' · ' + esc(city(l.b))}</span>
      ${bar(l.n, topRoutes[0].n, 'var(--yellow)')}<span class="count">${l.n}</span></li>`).join('');
  $('top-countries').innerHTML = topCountries.map(([cc, n], i) => `<li>
      <span class="rank">${i + 1}</span><span class="rk-name rk-main">${countryFlag(cc)} ${esc(countryName(cc))}</span>
      ${bar(n, topCountries[0][1], 'var(--green)')}<span class="count">${n}</span></li>`).join('');
  $('top-airlines').innerHTML = topAirlines.map(([a, n], i) => `<li>
      <span class="rank">${i + 1}</span><span class="rk-name rk-main">${esc(a)}</span>
      ${bar(n, topAirlines[0][1], 'var(--accent2)')}<span class="count">${n}</span></li>`).join('');
  $('top-aircraft').innerHTML = topAircraft.map(([a, n], i) => `<li>
      <span class="rank">${i + 1}</span><span class="rk-name rk-main">${esc(a)}</span>
      ${bar(n, topAircraft[0][1], 'var(--purple)')}<span class="count">${n}</span></li>`).join('');
  ['top-airports', 'top-routes', 'top-countries', 'top-airlines', 'top-aircraft'].forEach(id => addShowMore(id, 8));
  renderSeatSummary();
}

// Statistics: punctuality and real flights (Flightradar24 tracks with planned times)
function punctHTML() {
  const S = punctStats(flights);
  const typed = flights.filter(f => f.aircraftType), wide = typed.filter(f => isWideBody(f.aircraftType)).length;
  if (!S.nArr) return `<section class="st-card st-wide"><div class="st-card-head"><h2>Punctuality</h2><span>real flights</span></div>
      <p class="muted st-cov">No flight with a Flightradar24 track and planned times yet. Add them on a flight's card.</p></section>`;
  const tile = (v, t, sub = '') => `<div><b>${v}</b><span>${t}</span>${sub ? `<small>${sub}</small>` : ''}</div>`;
  const w = S.worst;
  return `<section class="st-card st-wide">
      <div class="st-card-head"><h2>Punctuality</h2><span>from ${plural(S.nArr, 'flight', 'flights')} with a real track</span></div>
      <div class="pu-grid">
        ${tile(`${Math.round(S.onTime / S.nArr * 100)}%`, 'on time', `${S.onTime} of ${S.nArr}, arriving less than ${ON_TIME_MIN} min after the planned time`)}
        ${tile(signMin(S.arr), 'at arrival, on average', 'compared with the planned time')}
        ${S.dep != null ? tile(signMin(S.dep), 'leaving the gate, on average', 'compared with the planned time') : ''}
        ${tile(fmtDur(Math.round(S.lateMin)) || '0 min', 'of delay in total', 'at arrival, late flights only')}
        ${S.taxiOut != null ? tile(`${Math.round(S.taxiOut)} min`, 'of taxiing before takeoff', S.taxiIn != null ? `and ${Math.round(S.taxiIn)} min after landing` : '') : ''}
        ${S.detour != null ? tile(`+${Math.round(S.detour * 100)}%`, 'more distance than the straight line', S.speed ? `average speed ${fmtInt(S.speed)} km/h` : '') : ''}
      </div>
      ${w && w.arr > 0 ? `<p class="pu-note">Biggest delay: <button type="button" class="mp-link" onclick="openFlightDetail('${w.f.id}')">${esc(w.f.from)} → ${esc(w.f.to)}, ${esc([w.f.airline, w.f.flightNumber].filter(Boolean).join(' '))}, ${formatDate(w.f.date)}</button>: ${shortDur(w.arr)} at arrival.</p>` : ''}
      ${S.airlines.some(a => a.n >= 2) ? `<table class="pr-table pu-table"><thead><tr><th>Airline</th><th>Flights</th><th>Average arrival</th><th>On time</th></tr></thead><tbody>
        ${S.airlines.filter(a => a.n >= 2).map(a => `<tr><td>${esc(a.a)}</td><td>${a.n}</td><td>${signMin(a.arr)}</td><td>${a.onTime} of ${a.n}</td></tr>`).join('')}</tbody></table>` : ''}
      <p class="muted st-cov">Dated flights with a Flightradar24 track and planned times: ${S.nArr} of ${plural(flights.length, 'dated flight', 'dated flights')}. Arrival measured at the gate for ${S.gate} of them, at landing for the others.${typed.length ? ` Wide-body aircraft (two aisles): ${plural(wide, 'flight', 'flights')} of ${typed.length} with a known aircraft (${Math.round(wide / typed.length * 100)}%).` : ''}</p>
    </section>`;
}

// Shows the first items of a list and a button for the rest. The choice is kept while the page is open.
const expandedLists = new Set();
function addShowMore(id, limit) {
  const ul = $(id);
  if (!ul) return;
  const items = [...ul.children].filter(el => !el.classList.contains('add'));
  if (items.length <= limit) return;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'more-btn';
  const apply = () => {
    const open = expandedLists.has(id);
    items.forEach((li, i) => { if (i >= limit) li.hidden = !open; });
    btn.textContent = open ? 'Show less' : `Show all (${items.length})`;
    btn.setAttribute('aria-expanded', String(open));
  };
  btn.onclick = () => { if (expandedLists.has(id)) expandedLists.delete(id); else expandedLists.add(id); apply(); };
  ul.after(btn);
  apply();
}

// Window, middle or aisle: the same letter means different places on different
// aircraft, so the cabin layout is chosen from the aircraft type.
const SEAT_LAYOUTS = {
  // 2 + 2 (Embraer E-Jets, ATR, Dash 8, CRJ). Letters are A C | D F, or A B | C D on some airlines
  regional: { window: 'AF', aisle: 'BCD', middle: '' },
  // 2 + 3 (Airbus A220)
  a220: { window: 'AF', aisle: 'CD', middle: 'E' },
  // 3 + 3 (A318 to A321, Boeing 737 and 757)
  narrow: { window: 'AF', aisle: 'CD', middle: 'BE' },
  // 3 + 3 + 3 (Boeing 787, Airbus A350)
  w333: { window: 'AK', aisle: 'CDFG', middle: 'BEHJ' },
  // 3 + 4 + 3 (Boeing 777 and 747, Airbus A380)
  w343: { window: 'AK', aisle: 'CDGH', middle: 'BEFJ' },
  // 2 + 4 + 2 or 2 + 3 + 2 (Airbus A330 and A340, Boeing 767)
  w242: { window: 'AKL', aisle: 'CDGH', middle: 'EF' }
};
function seatLayout(type) {
  const t = norm(type).replace(/\s+/g, '');
  if (/EMBRAER|^E1[79]\d|^E2|ERJ|EMB|ATR|DASH|DHC|Q400|CRJ/.test(t)) return SEAT_LAYOUTS.regional;
  if (/A220|CS[13]00|BCS/.test(t)) return SEAT_LAYOUTS.a220;
  if (/787|A350/.test(t)) return SEAT_LAYOUTS.w333;
  if (/777|747|A380/.test(t)) return SEAT_LAYOUTS.w343;
  if (/A33\d|A34\d|767/.test(t)) return SEAT_LAYOUTS.w242;
  return SEAT_LAYOUTS.narrow;
}
function seatPosition(f) {
  const m = (f.seat || '').trim().toUpperCase().match(/^(\d{1,3})([A-L])$/);
  if (!m) return null;
  const L = seatLayout(f.aircraftType), letter = m[2];
  const pos = L.window.includes(letter) ? 'window' : L.aisle.includes(letter) ? 'aisle' : L.middle.includes(letter) ? 'middle' : null;
  return { row: +m[1], letter, pos };
}

function renderSeatSummary() {
  const el = $('seat-summary');
  const seated = flights.map(f => ({ f, s: seatPosition(f) })).filter(x => x.s);
  if (!seated.length) {
    el.innerHTML = '<p class="muted" style="padding:8px 0">No seat saved. Add the seat number (e.g. 14A) to your flights.</p>';
    return;
  }
  const count = { window: 0, middle: 0, aisle: 0 };
  seated.forEach(x => { if (x.s.pos) count[x.s.pos]++; });
  const classified = count.window + count.middle + count.aisle;
  const pct = n => classified ? Math.round(n / classified * 100) : 0;
  const best = Object.entries(count).sort((a, b) => b[1] - a[1])[0][0];
  // A row of seats seen from above: window, middle, aisle, then the aisle itself
  const seat = (key, label) => `<div class="seat seat-${key}${key === best ? ' best' : ''}">
      <div class="seat-shape"><b>${count[key]}</b><span>${pct(count[key])}%</span></div>
      <div class="seat-label">${label}</div>
    </div>`;

  const bySeat = {};
  seated.forEach(x => { const k = x.s.row + x.s.letter; bySeat[k] = (bySeat[k] || 0) + 1; });
  const [favSeat, favN] = Object.entries(bySeat).sort((a, b) => b[1] - a[1])[0];
  const rows = seated.map(x => x.s.row);
  const avgRow = Math.round(rows.reduce((s, r) => s + r, 0) / rows.length);
  const missing = flights.length - seated.length;
  const unclassified = seated.length - classified;

  el.innerHTML = `<div class="seat-row">
      <div class="seat-window-frame" aria-hidden="true"></div>
      ${seat('window', 'window')}
      ${seat('middle', 'middle')}
      ${seat('aisle', 'aisle')}
      <div class="seat-aisle-gap" aria-hidden="true"><span>aisle</span></div>
    </div>
    <div class="seat-kpis">
      <div><span>Most frequent seat</span><b class="mono">${esc(favSeat)}</b><small>${favN > 1 ? `${favN} times` : ''}</small></div>
      <div><span>Average row</span><b class="mono">${avgRow}</b><small>from ${Math.min(...rows)} to ${Math.max(...rows)}</small></div>
      <div><span>Known seats</span><b class="mono">${seated.length}</b><small>${missing ? `${plural(missing, 'flight', 'flights')} without a seat` : 'all flights'}</small></div>
    </div>
    ${unclassified ? `<p class="seat-note">${plural(unclassified, 'unclassified seat', 'unclassified seats')} (unexpected letter for this aircraft type).</p>` : ''}
    <p class="seat-note">The position depends on the cabin: on an Embraer, the letter B is an aisle seat; on a Boeing 737, it is the middle seat.</p>`;
}

// ═══════════════════════════════════════
//  ADD / EDIT
// ═══════════════════════════════════════
function airportLabel(code) { return AIRPORTS[code] ? `${code} · ${AIRPORTS[code].city}` : (code || ''); }

function setHint(id, text, cls = '') {
  const el = $(id);
  el.textContent = text;
  el.className = 'form-hint' + (cls ? ' ' + cls : '');
}

function refreshDatalists() {
  const fill = (id, key) => {
    const counts = {};
    flights.forEach(f => { if (f[key]) counts[f[key]] = (counts[f[key]] || 0) + 1; });
    $(id).innerHTML = Object.keys(counts).sort((a, b) => counts[b] - counts[a]).map(v => `<option value="${esc(v)}">`).join('');
  };
  fill('airline-list', 'airline');
  fill('type-list', 'aircraftType');
}

function openModal(id) {
  $('flight-form').reset();
  ['from-code', 'to-code'].forEach(i => { $(i).value = ''; });
  ['from-list', 'to-list'].forEach(i => $(i).classList.remove('open'));
  setHint('duration-hint', ''); setHint('reg-status', ''); setHint('date-hint', '');
  setHint('fn-status', ''); clearTimeout(fnTimer); fnFound = null;
  setHint('bp-status', ''); setHint('fr-status', '');
  pendingTrack = null;
  $('flight-date').removeAttribute('min');
  $('remove-photo').value = '0';
  $('photo-preview').innerHTML = '';
  $('photo-filename').textContent = '';
  $('duration').dataset.auto = ''; $('aircraft-type').dataset.auto = '';
  refreshDatalists();

  const f = id ? flights.find(x => x.id === id) : null;
  if (id && !f) return;
  $('modal-title').textContent = f ? 'Edit flight' : `Add a flight · ${CARNETS[carnet].label}`;
  // A new flight can also go to the other logbook (a flight taken together)
  $('also-other-wrap').hidden = !!f;
  $('bp-wrap').hidden = !!f;
  const others = otherCarnets();
  if (!others.length) $('also-other-wrap').hidden = true;
  $('also-other-list').innerHTML = others.map(id => `<label><input type="checkbox" value="${esc(id)}"> ${esc(CARNETS[id].label)}</label>`).join('');
  $('co-travelers').placeholder = others.length ? `e.g. ${others.slice(0, 2).map(id => CARNETS[id].inOther).join(', ')}` : 'e.g. Marie, Paul';
  $('flight-id').value = f ? f.id : '';
  if (f) {
    $('from-input').value = airportLabel(f.from); $('from-code').value = f.from;
    $('to-input').value = airportLabel(f.to); $('to-code').value = f.to;
    $('flight-date').value = f.date;
    $('departure-time').value = f.departureTime;
    $('arrival-date').value = f.arrivalDate || '';
    $('arrival-time').value = f.arrivalTime;
    $('sched-dep').value = f.schedDep || ''; $('sched-arr').value = f.schedArr || '';
    if (f.real) setHint('fr-status', `✓ Flightradar24 track saved (${formatDist(f.real.km || 0)} flown). Importing another file replaces it.`, 'green');
    $('duration').value = fmtDur(f.durationMin);
    $('cabin-class').value = f.cabinClass;
    $('airline').value = f.airline;
    $('flight-number').value = f.flightNumber;
    $('registration').value = f.registration;
    $('aircraft-type').value = f.aircraftType;
    $('seat').value = f.seat;
    $('co-travelers').value = f.coTravelers;
    $('notes').value = f.notes;
    if (f.photo) {
      $('photo-filename').textContent = 'Current photo';
      photoURL(f.photo).then(url => { if ($('flight-id').value === f.id && $('remove-photo').value === '0' && !$('flight-photo').files.length) showPhotoThumb(url); }).catch(() => {});
    }
  } else {
    $('flight-date').value = todayISO();
    $('aircraft-type').dataset.auto = '1';
  }
  pgPreviewBase = null;
  if ($('pg-preview')) $('pg-preview').hidden = true;
  const form = $('flight-form');
  if (!form.dataset.pgWired) { ['input', 'change', 'click'].forEach(ev => form.addEventListener(ev, schedulePgPreview)); form.dataset.pgWired = '1'; }
  schedulePgPreview();
  $('flight-modal').classList.add('open');
}

// New flight in the other direction: airports swapped; airline, class and
// travel companions copied. Date, times, flight number, aircraft, seat and
// notes stay empty because they change on the way back.
function openReturnFlight(id) {
  const f = flights.find(x => x.id === id);
  if (!f) return;
  openModal();
  $('modal-title').textContent = `Return flight ${f.to} → ${f.from}`;
  $('from-input').value = airportLabel(f.to); $('from-code').value = f.to;
  $('to-input').value = airportLabel(f.from); $('to-code').value = f.from;
  $('airline').value = f.airline;
  $('cabin-class').value = f.cabinClass;
  $('co-travelers').value = f.coTravelers;

  // The date is required and left empty on purpose, so it cannot be saved with a wrong date by mistake
  const outbound = f.arrivalDate || f.date;
  $('flight-date').value = '';
  $('flight-date').min = outbound;
  const existing = flights
    .filter(x => x.from === f.to && x.to === f.from && x.date >= outbound)
    .sort((a, b) => a.date.localeCompare(b.date))[0];
  if (existing && existing.date <= addDays(outbound, 90)) {
    setHint('date-hint', `Careful: a flight ${existing.from} → ${existing.to} already exists on ${formatDate(existing.date)}.`, 'red');
  } else {
    setHint('date-hint', `Outbound on ${formatDate(f.date)}. Enter the return date.`);
  }
  setTimeout(() => $('flight-date').focus(), 50);
}

function closeModal(id) { if (id === 'travelers-modal' && tvFirst) return; $(id).classList.remove('open'); if (id === 'detail-modal') detailId = null; }
function closeModalOnOverlay(e, id) { if (e.target === $(id)) closeModal(id); }

function onDurationTyped() {
  const el = $('duration');
  el.dataset.auto = '';
  const txt = el.value.trim(), mins = parseDuration(txt);
  if (!txt) setHint('duration-hint', '');
  else if (mins == null) setHint('duration-hint', 'Format not recognized. Examples: 2h 05m, 2:05, 125 (minutes).', 'red');
  else setHint('duration-hint', `Entered by hand: ${fmtDur(mins) || '0h 00m'}`);
}

const tzPending = new Set();

// The duration is computed from the local times and the time zone of each airport.
// Without both time zones nothing is computed: a wrong value is worse than an empty field.
function recalcDuration() {
  const depDate = $('flight-date').value, depTime = $('departure-time').value;
  const arrDateIn = $('arrival-date').value, arrTime = $('arrival-time').value;
  const from = $('from-code').value, to = $('to-code').value;
  if (!depDate || !depTime || !arrTime || !from || !to) return;

  const A = AIRPORTS[from], B = AIRPORTS[to];
  if (!A?.tz || !B?.tz) {
    if (tzPending.has(from) || tzPending.has(to)) setHint('duration-hint', 'Looking up the time zone…', 'loading');
    else setHint('duration-hint', 'Time zone unknown for one airport. Enter the duration by hand (e.g. 2h 05m).');
    return;
  }
  const dep = localToUTCDate(depDate, depTime, A.tz);
  let arr = localToUTCDate(arrDateIn || depDate, arrTime, B.tz);
  let note = '';
  if (arr <= dep && !arrDateIn) {
    // No arrival date given and the arrival is before the departure: the flight lands the next day
    const next = addDays(depDate, 1);
    arr = localToUTCDate(next, arrTime, B.tz);
    $('arrival-date').value = next;
    note = ' Arrives the next day: arrival date filled in.';
  }
  const mins = Math.round((arr - dep) / 60000);
  if (mins <= 0) { setHint('duration-hint', 'The arrival must be after the departure.', 'red'); return; }
  if (mins > 24 * 60) { setHint('duration-hint', 'More than 24 hours: check the dates and times.', 'red'); return; }
  $('duration').value = fmtDur(mins);
  $('duration').dataset.auto = '1';
  setHint('duration-hint', 'Calculated with the time zones ✓' + note, 'green');
}

async function saveFlight(e) {
  e.preventDefault();
  if (saving) return;
  const from = $('from-code').value, to = $('to-code').value;
  if (!AIRPORTS[from] || !AIRPORTS[to]) { showToast('Choose both airports from the list.', true); return; }
  const durText = $('duration').value.trim();
  const durationMin = durText ? parseDuration(durText) : null;
  if (durText && !durationMin) { showToast('The duration is not recognized. Examples: 2h 05m, 2:05.', true); return; }

  const id = $('flight-id').value || uid();
  const existing = flights.find(f => f.id === id);
  const pgBefore = pgEarned(progression());   // to celebrate what this save unlocks
  const cabinClass = $('cabin-class').value;
  let dist = getDistance(from, to);
  if (!dist && existing && existing.from === from && existing.to === to) dist = existing.distKm;

  const flight = normalizeFlight({
    id, from, to,
    date: $('flight-date').value,
    departureTime: $('departure-time').value,
    arrivalDate: $('arrival-date').value,
    arrivalTime: $('arrival-time').value,
    durationMin,
    airline: $('airline').value, flightNumber: normFlightNumber($('flight-number').value), cabinClass,
    registration: $('registration').value, aircraftType: aircraftName($('aircraft-type').value),
    seat: $('seat').value.toUpperCase(), coTravelers: $('co-travelers').value, notes: $('notes').value,
    distKm: dist, co2kg: calcCO2(dist, cabinClass),
    schedDep: $('sched-dep').value, schedArr: $('sched-arr').value,
    real: pendingTrack ? pendingTrack.real : existing?.real,
    historic: existing?.historic
  });
  if (flight.arrivalDate === flight.date) flight.arrivalDate = null;
  const label = `${from}-${to} on ${formatDate(flight.date)}`;

  const removePhoto = $('remove-photo').value === '1';
  const file = $('flight-photo').files[0];
  const btn = $('save-btn');
  saving = true; btn.disabled = true; btn.textContent = 'Saving…';
  let uploaded = null;
  try {
    if (!removePhoto && file) {
      let dataUrl;
      try { dataUrl = await resizeImage(file); }
      catch (err) { showToast('This image cannot be read. Try another file.', true); return; }
      setStatus('busy', 'Uploading the photo…');
      uploaded = `photos/${id}-${Date.now().toString(36)}.jpg`;
      await uploadPhoto(uploaded, dataUrl, `Photo of flight ${label}`);
      flight.photo = uploaded;
    } else if (!removePhoto && existing?.photo) {
      flight.photo = existing.photo;
    }
    let trackUploaded = null;
    if (pendingTrack) {
      setStatus('busy', 'Uploading the track…');
      trackUploaded = `traces/${id}-${Date.now().toString(36)}.json`;
      await queue(() => putFile(trackUploaded, utf8ToB64(JSON.stringify(pendingTrack.file) + '\n'), `Flightradar24 track of flight ${label}`));
      flight.real = { ...pendingTrack.real, track: trackUploaded };
    }

    const ok = await commitChange(() => {
      const idx = flights.findIndex(f => f.id === id);
      if (idx >= 0) flights[idx] = flight; else flights.push(flight);
    }, `${existing ? 'Edit' : 'Add'} flight ${label}`);
    if (!ok) {
      if (uploaded) deletePhoto(uploaded, `Remove an unused photo`);
      if (trackUploaded) deletePhoto(trackUploaded, `Remove an unused track`);
      return;
    }
    if (existing?.real?.track && existing.real.track !== flight.real?.track) deletePhoto(existing.real.track, `Remove the old track of flight ${label}`);
    pendingTrack = null;

    if (existing?.photo && existing.photo !== flight.photo) deletePhoto(existing.photo, `Remove the old photo of flight ${label}`);
    const alsoTo = existing ? [] : [...document.querySelectorAll('#also-other-list input:checked')].map(i => i.value).filter(id => CARNETS[id] && id !== carnet);
    closeModal('flight-modal');
    showToast(existing ? '✅ Flight edited and saved.' : '✅ Flight added and saved.');
    pgQuiet = true;
    try { renderAll(); } finally { pgQuiet = false; }
    celebrateNew(pgBefore);
    for (const id of alsoTo) {
      const other = CARNETS[id];
      setStatus('busy', `Adding to ${other.of} logbook…`);
      copyToOtherCarnet(flight, id)
        .then(r => { setStatus('ok'); showToast(r === 'exists' ? `This flight is already in ${other.of} logbook.` : `✅ Also added to ${other.of} logbook.`); })
        .catch(err => { setStatus('error', err.message); showToast(`Not added to ${other.of} logbook. ${err.message || ''}`, true); });
    }
  } catch (err) {
    setStatus('error', err.message);
    showToast(`Not saved. ${err.message || ''}`, true);
  } finally {
    saving = false; btn.disabled = false; btn.textContent = 'Save';
  }
}

async function deleteFlight(id) {
  const f = flights.find(x => x.id === id);
  if (!f || saving) return;
  const label = `${f.from}-${f.to} on ${formatDate(f.date)}`;
  if (!confirm(`Delete flight ${label}?`)) return;
  saving = true;
  try {
    const ok = await commitChange(() => { flights = flights.filter(x => x.id !== id); }, `Delete flight ${label}`);
    if (!ok) return;
    if (f.photo) deletePhoto(f.photo, `Remove the photo of flight ${label}`);
    if (f.real?.track) deletePhoto(f.real.track, `Remove the track of flight ${label}`);
    closeModal('detail-modal');
    showToast('🗑️ Flight deleted.');
    renderAll();
  } finally { saving = false; }
}

// ═══════════════════════════════════════
//  WORLD AIRPORT LIST (OurAirports)
// ═══════════════════════════════════════
// 12.8 MB, so it is downloaded only when a search needs it, never at page load.
const extDb = { loaded: false, loading: false, failed: false };

function parseCSVLine(line) {
  const out = [];
  let field = '', inQuote = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') { if (inQuote && line[i + 1] === '"') { field += '"'; i++; } else inQuote = !inQuote; }
    else if (c === ',' && !inQuote) { out.push(field); field = ''; }
    else field += c;
  }
  out.push(field);
  return out;
}

async function loadExtAirDb() {
  if (extDb.loaded || extDb.loading) return;
  extDb.loading = true; extDb.failed = false;
  refreshOpenAirportLists();
  try {
    let csv = null;
    for (const url of ['https://davidmegginson.github.io/ourairports-data/airports.csv',
      'https://raw.githubusercontent.com/davidmegginson/ourairports-data/main/airports.csv']) {
      try { const r = await fetch(url); if (r.ok) { csv = await r.text(); break; } } catch (e) {}
    }
    if (!csv) throw new Error('download');
    const lines = csv.split(/\r?\n/);
    const head = parseCSVLine(lines[0]);
    const col = n => head.indexOf(n);
    const iT = col('type'), iN = col('name'), iLat = col('latitude_deg'), iLon = col('longitude_deg'),
      iC = col('iso_country'), iM = col('municipality'), iI = col('iata_code'), iE = col('elevation_ft');
    if ([iT, iN, iLat, iLon, iC, iM, iI].some(i => i < 0)) throw new Error('format');
    const VALID = new Set(['small_airport', 'medium_airport', 'large_airport']);
    for (let i = 1; i < lines.length; i++) {
      if (!lines[i]) continue;
      const c = parseCSVLine(lines[i]);
      if (!VALID.has(c[iT])) continue;
      const iata = (c[iI] || '').trim().toUpperCase();
      if (!/^[A-Z0-9]{3}$/.test(iata) || AIRPORTS[iata]) continue;   // known airports keep their time zone
      const lat = parseFloat(c[iLat]), lon = parseFloat(c[iLon]);
      if (isNaN(lat) || isNaN(lon)) continue;
      const name = (c[iN] || '').trim();
      const ft = parseFloat(c[iE]);
      AIRPORTS[iata] = { name, city: (c[iM] || '').trim() || name, country: (c[iC] || '').trim(), lat: +lat.toFixed(4), lon: +lon.toFixed(4), tz: null,
        ...(Number.isFinite(ft) ? { elev: Math.round(ft * 0.3048) } : {}) };
      frenchCity(AIRPORTS[iata]);
    }
    extDb.loaded = true;
  } catch (e) {
    extDb.failed = true;
  } finally {
    extDb.loading = false;
    refreshOpenAirportLists();
  }
}
function refreshOpenAirportLists() {
  ['from', 'to'].forEach(w => { if ($(w + '-list').classList.contains('open')) airportSearch(w); });
}

// ═══════════════════════════════════════
//  AIRPORT SEARCH
// ═══════════════════════════════════════
function airportSearch(which) {
  const input = $(which + '-input'), list = $(which + '-list');
  $(which + '-code').value = '';
  const q = norm(input.value).trim();
  if (q.length < 2) { list.classList.remove('open'); return; }

  const scored = [];
  for (const [code, ap] of Object.entries(AIRPORTS)) {
    const c = norm(ap.city), n = norm(ap.name), e = norm(ap.cityEn || '');
    const score = code === q ? 100 : code.startsWith(q) ? 80 : c.startsWith(q) || (e && e.startsWith(q)) ? 50 : n.startsWith(q) ? 40
      : c.includes(q) || (e && e.includes(q)) ? 30 : n.includes(q) ? 20 : 0;
    if (score) scored.push({ score, code, ap });
  }
  scored.sort((a, b) => b.score - a.score);
  const results = scored.slice(0, 12);

  let html = results.map(({ code, ap }) => `<div class="autocomplete-item" data-code="${esc(code)}">
      <span class="iata">${esc(code)}</span>${esc(ap.name)}<span class="city"> · ${esc([ap.city, ap.country].filter(Boolean).join(', '))}</span>
    </div>`).join('');
  if (extDb.loading) html += '<div class="autocomplete-item info">Loading the world airport list…</div>';
  else if (extDb.failed) html += '<div class="autocomplete-item more" data-more="1">The world list does not load. Try again</div>';
  else if (!extDb.loaded) html += '<div class="autocomplete-item more" data-more="1">Search all airports in the world…</div>';
  else if (!results.length) html += '<div class="autocomplete-item info">No airport found</div>';
  list.innerHTML = html;
  list.classList.add('open');
  // Nothing in the short list: load the world list without waiting for a click
  if (!results.length && !extDb.loaded && !extDb.loading && !extDb.failed) loadExtAirDb();
}

function selectAirport(which, code) {
  const ap = AIRPORTS[code];
  if (!ap) return;
  $(which + '-input').value = airportLabel(code);
  $(which + '-code').value = code;
  $(which + '-list').classList.remove('open');
  if (!ap.tz) fetchAirportTimezone(code);
  recalcDuration();
}

// Airports from the world list come without a time zone. It is looked up once
// from the coordinates, then saved with the flight.
async function fetchAirportTimezone(code) {
  const ap = AIRPORTS[code];
  if (!ap || ap.tz || tzPending.has(code)) return;
  tzPending.add(code);
  try {
    const r = await fetch(`https://timeapi.io/api/timezone/coordinate?latitude=${ap.lat}&longitude=${ap.lon}`);
    const tz = r.ok ? (await r.json())?.timeZone : null;
    if (tz) { new Intl.DateTimeFormat('en-US', { timeZone: tz }); ap.tz = tz; }   // throws if the name is not a real zone
  } catch (e) {}
  tzPending.delete(code);
  recalcDuration();
}

// ═══════════════════════════════════════
//  AIRCRAFT TYPE FROM REGISTRATION
// ═══════════════════════════════════════
// Type codes (ICAO) written the same way as the types already in the logbook
const TYPE_NAMES = {
  A318: 'Airbus A318', A319: 'Airbus A319', A320: 'Airbus A320', A321: 'Airbus A321',
  A19N: 'Airbus A319neo', A20N: 'Airbus A320neo', A21N: 'Airbus A321neo',
  A332: 'Airbus A330-200', A333: 'Airbus A330-300', A338: 'Airbus A330-800neo', A339: 'Airbus A330-900neo',
  A343: 'Airbus A340-300', A346: 'Airbus A340-600', A359: 'Airbus A350-900', A35K: 'Airbus A350-1000',
  A388: 'Airbus A380', BCS1: 'Airbus A220-100', BCS3: 'Airbus A220-300',
  B736: 'Boeing 737-600', B737: 'Boeing 737-700', B738: 'Boeing 737-800', B739: 'Boeing 737-900',
  B37M: 'Boeing 737 MAX 7', B38M: 'Boeing 737 MAX 8', B39M: 'Boeing 737 MAX 9',
  B744: 'Boeing 747-400', B748: 'Boeing 747-8', B752: 'Boeing 757-200', B753: 'Boeing 757-300',
  B763: 'Boeing 767-300', B764: 'Boeing 767-400', B772: 'Boeing 777-200', B77L: 'Boeing 777-200LR',
  B773: 'Boeing 777-300', B77W: 'Boeing 777-300ER', B788: 'Boeing 787-8', B789: 'Boeing 787-9', B78X: 'Boeing 787-10',
  E170: 'Embraer E170', E75L: 'Embraer E175', E75S: 'Embraer E175', E190: 'Embraer E190', E195: 'Embraer E195',
  E290: 'Embraer E190-E2', E295: 'Embraer E195-E2',
  AT72: 'ATR 72', AT75: 'ATR 72-500', AT76: 'ATR 72-600', AT45: 'ATR 42-500', AT46: 'ATR 42-600',
  DH8D: 'De Havilland Dash 8-400', CRJ9: 'Bombardier CRJ900', CRJX: 'Bombardier CRJ1000'
};
// One name per aircraft type, whatever the source wrote: an ICAO code (B738), a maker's model
// (Airbus A320-251N, Boeing 737-8JP, Embraer E195LR) or an older name of this logbook (Boeing B737-8 = a 737-800).
// A name it does not know is kept as written.
const AIRCRAFT_RULES = [
  [/A318/, 'A318'], [/A319(NEO|N$|-1[5-7]\dN)|A19N/, 'A319neo'], [/A319/, 'A319'],
  [/A320(NEO|-2[5-7]\dN)|A20N/, 'A320neo'], [/A320/, 'A320'],
  [/A321(NEO|-2[5-7]\dN)|A21N/, 'A321neo'], [/A321/, 'A321'],
  [/A3(50|5)-?(10|1000|1041)\b|A35K/, 'A350-1000'], [/A350|A359/, 'A350-900'], [/A380|A388/, 'A380'],
  [/A330-?(9|900)NEO|A339/, 'A330-900neo'], [/A330-?(3|300|3\d\d)\b|A333/, 'A330-300'], [/A330-?(2|200|2\d\d)\b|A332/, 'A330-200'],
  [/737-?(8|800)?\s*MAX\s*8?|MAX\s*8|B38M|737-8-200/, '737 MAX 8'], [/737-?7\s*MAX|MAX\s*7|B37M/, '737 MAX 7'], [/737-?9\s*MAX|MAX\s*9|B39M/, '737 MAX 9'],
  [/737-?(800|8[0-9A-Z]{2}|8)\b|B738/, '737-800'], [/737-?(700|7[0-9A-Z]{2}|7)\b|B737\b/, '737-700'], [/737-?(900|9[0-9A-Z]{2}|9)(ER)?\b|B739/, '737-900'],
  [/747-?8|B748/, '747-8'], [/747-?4|B744/, '747-400'],
  [/777-?3\w*\(?ER|B77W/, '777-300ER'], [/777-?2\w*LR|B77L/, '777-200LR'], [/\b777\b/, '777'], [/787-?10|B78X/, '787-10'], [/787-?9|B789/, '787-9'], [/787-?8|B788/, '787-8'],
  [/E-?190-?E2|E290/, 'E190-E2'], [/E-?195-?E2|E295/, 'E195-E2'],
  [/(EMBRAER|ERJ|^E)-?\s*170|E170/, 'E170'], [/(EMBRAER|ERJ|^E)-?\s*175|E75/, 'E175'],
  [/(EMBRAER|ERJ|^E)-?\s*190|E190/, 'E190'], [/(EMBRAER|ERJ|^E)-?\s*195|E195/, 'E195']
];
function aircraftName(v) {
  const t = String(v || '').trim();
  if (!t) return '';
  if (TYPE_NAMES[t.toUpperCase()]) return TYPE_NAMES[t.toUpperCase()];
  const u = t.toUpperCase().replace(/\bB(?=7\d7)/, '');   // "B737" written for "737"
  for (const [re, model] of AIRCRAFT_RULES) {
    if (!re.test(u)) continue;
    const maker = /^A\d/.test(model) ? 'Airbus' : /^E\d/.test(model) ? 'Embraer' : 'Boeing';
    return `${maker} ${model}`;
  }
  return t;
}

// ═══════════════════════════════════════
//  ROUTE FROM FLIGHT NUMBER
// ═══════════════════════════════════════
// adsbdb.com gives the route a flight number flies today. It fills only
// empty fields: an old flight may have used another route.
// ─── Boarding pass: reads its barcode (IATA BCBP standard) from a photo or a screenshot ───
// Everything happens on this device. The passenger name and the booking reference are not kept.
async function needZXing() {
  if (typeof ZXing !== 'undefined') return true;
  try { await loadScript('lib/zxing.min.js'); return typeof ZXing !== 'undefined'; }
  catch (e) { return false; }
}

async function decodeBarcode(file) {
  let img;
  try { img = await createImageBitmap(file); }
  catch (e) {
    img = await new Promise((resolve, reject) => {
      const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = URL.createObjectURL(file);
    });
  }
  // The browser's own reader when it has one (Chrome on Android), else the ZXing library
  if ('BarcodeDetector' in window) {
    try {
      const found = await new BarcodeDetector({ formats: ['pdf417', 'aztec', 'qr_code', 'data_matrix'] }).detect(img);
      const text = found.map(b => b.rawValue).find(v => /^M[1-9]/.test(v || ''));
      if (text) return text;
    } catch (e) {}
  }
  if (!await needZXing()) throw new Error('The barcode reader does not load. Check your internet connection.');
  const hints = new Map([
    [ZXing.DecodeHintType.POSSIBLE_FORMATS, [ZXing.BarcodeFormat.PDF_417, ZXing.BarcodeFormat.AZTEC, ZXing.BarcodeFormat.QR_CODE, ZXing.BarcodeFormat.DATA_MATRIX]],
    [ZXing.DecodeHintType.TRY_HARDER, true]
  ]);
  const reader = new ZXing.MultiFormatReader();
  reader.setHints(hints);
  const w = img.width, h = img.height;
  // Several sizes and both orientations: a photo is rarely as clean as a screenshot
  for (const max of [1600, 1000, 2400]) {
    const k = Math.min(1, max / Math.max(w, h));
    for (const turn of [false, true]) {
      const c = document.createElement('canvas');
      const cw = Math.round(w * k), ch = Math.round(h * k);
      c.width = turn ? ch : cw; c.height = turn ? cw : ch;
      const g = c.getContext('2d', { willReadFrequently: true });
      if (turn) { g.translate(ch, 0); g.rotate(Math.PI / 2); }
      g.drawImage(img, 0, 0, cw, ch);
      try {
        const text = reader.decode(new ZXing.BinaryBitmap(new ZXing.HybridBinarizer(new ZXing.HTMLCanvasElementLuminanceSource(c)))).getText();
        if (text) return text;
      } catch (e) {}
    }
  }
  return null;
}

// IATA Resolution 792: 'M', number of legs, name (20), e-ticket flag, then for each leg 37 fixed characters
// (booking reference 7, from 3, to 3, airline 3, flight 5, day of the year 3, cabin 1, seat 4, sequence 5,
// status 1, size of the variable part 2 in hexadecimal) followed by that variable part.
function parseBoardingPass(text) {
  const s = String(text || '');
  if (!/^M[1-9]/.test(s) || s.length < 60) return null;
  const legs = [];
  let pos = 23;
  for (let i = 0; i < +s[1]; i++) {
    const seg = s.slice(pos, pos + 37);
    if (seg.length < 37) break;
    const from = seg.slice(7, 10).trim().toUpperCase(), to = seg.slice(10, 13).trim().toUpperCase();
    const carrier = seg.slice(13, 16).trim().toUpperCase();
    const num = seg.slice(16, 21).trim().toUpperCase().match(/^0*(\d+)([A-Z]?)$/);
    const day = parseInt(seg.slice(21, 24), 10);
    if (/^[A-Z]{3}$/.test(from) && /^[A-Z]{3}$/.test(to)) legs.push({
      from, to,
      flightNumber: carrier && num ? carrier + num[1] + num[2] : '',
      date: day >= 1 && day <= 366 ? boardingPassDate(day) : '',
      cabin: { F: 'first', A: 'first', P: 'first', J: 'business', C: 'business', D: 'business', I: 'business', Z: 'business', R: 'business', W: 'premium', E: 'premium' }[seg[24].toUpperCase()] || 'economy',
      seat: seg.slice(25, 29).trim().replace(/^0+/, '')
    });
    pos += 37 + (parseInt(seg.slice(35, 37), 16) || 0);
  }
  return legs.length ? legs : null;
}

// The barcode gives the day of the year only. A logbook records past flights and the next few:
// the year chosen gives the latest date that is at most 60 days after today.
function boardingPassDate(day) {
  const now = new Date(), y = now.getFullYear(), limit = now.getTime() + 60 * 864e5;
  const dates = [y + 1, y, y - 1].map(year => new Date(Date.UTC(year, 0, day)));
  return (dates.find(d => d.getTime() <= limit) || dates[2]).toISOString().slice(0, 10);
}

async function readBoardingPass(input) {
  const file = input.files[0];
  input.value = '';
  if (!file) return;
  setHint('bp-status', '🔍 Reading the barcode…', 'loading');
  let legs = null;
  try { legs = parseBoardingPass(await decodeBarcode(file)); }
  catch (e) { setHint('bp-status', e.message || 'Cannot read it.'); return; }
  if (!legs) { setHint('bp-status', 'No boarding pass barcode found. Try a sharper image that shows the whole barcode.'); return; }
  const leg = legs[0];
  if ([leg.from, leg.to].some(c => !AIRPORTS[c])) await loadExtAirDb();
  ['from', 'to'].forEach(w => { if (AIRPORTS[leg[w]]) selectAirport(w, leg[w]); });
  if (leg.date) { $('flight-date').value = leg.date; recalcDuration(); }
  $('cabin-class').value = leg.cabin;
  if (leg.seat) $('seat').value = leg.seat;
  if (leg.flightNumber) {
    $('flight-number').value = leg.flightNumber;
    const airline = airlineForCode(leg.flightNumber);
    if (airline && !$('airline').value.trim()) $('airline').value = airline;
    onFlightNumberInput();   // finds the airline name
  }
  const missing = [leg.from, leg.to].filter(c => !AIRPORTS[c]);
  setHint('bp-status', `✓ Pass read: ${[leg.flightNumber, `${leg.from} → ${leg.to}`, leg.date && formatDate(leg.date), leg.seat && 'seat ' + leg.seat].filter(Boolean).join(', ')}.`
    + (legs.length > 1 ? ` The pass holds ${legs.length} flights: the first one is filled in.` : '')
    + (missing.length ? ` Unknown airport: ${missing.join(', ')}.` : '')
    + ' Check before you save.', 'green');
}

// ─── Flight detail: planned against real ───
// Planned times are local; each one is placed on the day (before, same, after) closest to what really happened.
function plannedUTC(f, time, tz, near) {
  if (!time || !tz || !f.date) return null;
  const days = [-1, 0, 1].map(d => localToUTCDate(addDays(f.date, d), time, tz));
  return near ? days.sort((a, b) => Math.abs(a - near) - Math.abs(b - near))[0] : days[1];
}
const shortDur = m => (m < 60 ? `${m} min` : fmtDur(m));
// Planned door-to-door time, in minutes, from the planned local times and the time zones of the two airports
function plannedMin(f) {
  const A = AIRPORTS[f.from], B = AIRPORTS[f.to];
  if (!f.schedDep || !f.schedArr || !A?.tz || !B?.tz) return null;
  const dep = localToUTCDate(f.date, f.schedDep, A.tz);
  let arr = localToUTCDate(f.arrivalDate || f.date, f.schedArr, B.tz);
  while (arr <= dep) arr = new Date(arr.getTime() + 864e5);
  const m = Math.round((arr - dep) / 60000);
  return m > 0 && m < 24 * 60 ? m : null;
}
// Times and duration as shown on a flight: the real ones, else the planned ones, marked "planned"
const PV = ' <small class="pv">planned</small>';
const depShown = f => f.departureTime ? esc(f.departureTime) : f.schedDep ? esc(f.schedDep) + PV : '';
const arrShown = f => f.arrivalTime ? esc(f.arrivalTime) : f.schedArr ? esc(f.schedArr) + PV : '';
const EST = ' <small class="pv">estimated</small>';
function durShown(f) {
  if (f.durationMin) return fmtDur(f.durationMin);
  const m = plannedMin(f);
  if (m) return fmtDur(m) + PV;
  const km = f.distKm || getDistance(f.from, f.to);
  return km ? '≈ ' + fmtDur(Math.round(estFlightMin(km))) + EST : '';
}
// The same rule, in minutes (averages, sorting)
function durMinutes(f) {
  if (f.durationMin) return f.durationMin;
  const m = plannedMin(f);
  if (m) return m;
  const km = f.distKm || getDistance(f.from, f.to);
  return km ? Math.round(estFlightMin(km)) : 0;
}
function gapText(min, late = 'late', early = 'early') {
  if (min == null) return '';
  if (Math.abs(min) <= 2) return '<span class="gap-early">on time</span>';
  const v = shortDur(Math.abs(min));
  return min > 0 ? `<span class="gap-late">${v} ${late}</span>` : `<span class="gap-early">${v} ${early}</span>`;
}
// ─── Punctuality: one flight with a Flightradar24 track and planned times ───
// Delays in minutes. Departure: leaving the gate against the planned departure. Arrival: at the gate when the
// track goes on to it, else the landing, against the planned arrival (a gate time).
function flightPunct(f) {
  const r = f.real;
  if (!r || (!f.schedDep && !f.schedArr)) return null;
  const tA = AIRPORTS[f.from]?.tz, tB = AIRPORTS[f.to]?.tz;
  const d = iso => (iso ? new Date(iso) : null);
  const offBlock = d(r.offBlock), takeoff = d(r.takeoff), landing = d(r.landing), onBlock = d(r.onBlock);
  const sDep = plannedUTC(f, f.schedDep, tA, offBlock || takeoff), sArr = plannedUTC(f, f.schedArr, tB, onBlock || landing);
  const mins = (a, b) => (a && b ? Math.round((a - b) / 60000) : null);
  const gc = getDistance(f.from, f.to), air = mins(landing, takeoff);
  return {
    f, dep: mins(offBlock, sDep), arr: mins(onBlock || landing, sArr), atGate: !!onBlock,
    taxiOut: mins(takeoff, offBlock), taxiIn: mins(onBlock, landing), air, planned: mins(sArr, sDep),
    detour: gc && r.km ? r.km / gc - 1 : null, speed: r.km && air ? r.km / (air / 60) : null, alt: r.maxAltFt || null
  };
}
const ON_TIME_MIN = 15;   // on time: arrival less than 15 minutes after the planned time (the usual rule, also Flighty's)
const isWideBody = t => /A3[3-8]\d|A35|A38|7[4-8]7|74\d|76\d|77\d|78\d/.test(String(t || '').replace(/\s/g, ''));
function punctStats(list) {
  const P = list.map(flightPunct).filter(Boolean);
  const avg = (k, l = P) => { const v = l.map(p => p[k]).filter(x => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const arr = P.filter(p => p.arr != null);
  const onTime = arr.filter(p => p.arr < ON_TIME_MIN).length;
  const worst = arr.reduce((w, p) => (!w || p.arr > w.arr ? p : w), null);
  const byAl = {};
  arr.forEach(p => { if (p.f.airline) (byAl[p.f.airline] = byAl[p.f.airline] || []).push(p); });
  const airlines = Object.entries(byAl).map(([a, l]) => ({ a, n: l.length, arr: avg('arr', l), onTime: l.filter(p => p.arr < ON_TIME_MIN).length }))
    .sort((x, y) => y.n - x.n || x.arr - y.arr);
  return {
    P, n: P.length, nArr: arr.length, gate: P.filter(p => p.atGate).length, dep: avg('dep'), arr: avg('arr'), onTime,
    lateMin: arr.reduce((s, p) => s + Math.max(0, p.arr), 0), worst, taxiOut: avg('taxiOut'), taxiIn: avg('taxiIn'),
    detour: avg('detour'), speed: avg('speed'), alt: avg('alt'), air: avg('air'), planned: avg('planned'), airlines
  };
}
const signMin = m => (m == null ? '–' : `${m > 0 ? '+' : m < 0 ? '−' : ''}${shortDur(Math.abs(Math.round(m)))}`);
// "On this line": every dated flight in the same direction, with its punctuality when known
function lineHTML(from, to, exceptId) {
  const list = flights.filter(f => f.from === from && f.to === to);
  const mem = [];
  memoryTrips.forEach(t => t.legs.forEach(l => { if (l.from === from && l.to === to) mem.push({ l, y: String(l.date ? l.date.slice(0, 4) : l.year || t.when || t.year) }); }));
  if (list.length + mem.length < 2) return '';
  const S = punctStats(list);
  const count = key => { const c = {}; list.forEach(f => { if (f[key]) c[f[key]] = (c[f[key]] || 0) + 1; }); return Object.entries(c).sort((a, b) => b[1] - a[1]); };
  const types = count('aircraftType'), regs = count('registration');
  const alc = {};
  [...list.map(f => f.airline), ...mem.map(m => m.l.airline)].forEach(a => { if (a) alc[a] = (alc[a] || 0) + 1; });
  const als = Object.entries(alc).sort((a, b) => b[1] - a[1]);
  const fmt = l => l.map(([k, n]) => `${esc(k)}${n > 1 ? ` ×${n}` : ''}`).join(', ');
  const rows = [];
  if (list.length) rows.push(['Dated flights', String(list.length)]);
  if (mem.length) rows.push(['Remembered flights', `${mem.length} (${[...new Set(mem.map(m => m.y))].sort().join(', ')})`]);
  if (als.length) rows.push(['Airlines', fmt(als)]);
  if (types.length) rows.push(['Aircraft', fmt(types)]);
  if (regs.length) rows.push(['Registrations', fmt(regs)]);
  if (S.nArr >= 2) {
    rows.push(['Arrival', `${signMin(S.arr)} on average · ${S.onTime} of ${S.nArr} on time`]);
    if (S.dep != null) rows.push(['Gate departure', `${signMin(S.dep)} on average`]);
    if (S.air != null && S.planned != null) rows.push(['Duration', `${fmtDur(Math.round(S.air))} in the air on average, ${fmtDur(Math.round(S.planned))} planned gate to gate`]);
    if (S.detour != null) rows.push(['Distance', `+${Math.round(S.detour * 100)}% compared with the straight line, on average`]);
  }
  return `<div style="margin-top:20px">
      <div class="section-label">🛫 On the route ${esc(from)} → ${esc(to)}</div>
      <table class="pr-table line-table"><tbody>${rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('')}</tbody></table>
      <div class="pr-legend">All flights in this direction${S.nArr >= 2 ? `, ${S.nArr} of them with a Flightradar24 track and planned times` : ''}. Aircraft and registrations: dated flights only.</div>
    </div>`;
}
function planVsRealHTML(f) {
  const r = f.real, A = AIRPORTS[f.from], B = AIRPORTS[f.to];
  if (!r && !f.schedDep && !f.schedArr) return '';
  const tA = A?.tz, tB = B?.tz;
  const loc = (iso, tz) => iso && tz ? localParts(new Date(iso), tz).time : '–';
  const offBlock = r?.offBlock ? new Date(r.offBlock) : null, takeoff = r ? new Date(r.takeoff) : null, landing = r ? new Date(r.landing) : null;
  const sDep = plannedUTC(f, f.schedDep, tA, offBlock || takeoff);
  const onBlock = r?.onBlock ? new Date(r.onBlock) : null;
  let sArr = plannedUTC(f, f.schedArr, tB, onBlock || landing);
  if (sDep && sArr && !landing) while (sArr <= sDep) sArr = new Date(sArr.getTime() + 864e5);
  const mins = (a, b) => (a && b ? Math.round((a - b) / 60000) : null);
  const plannedDur = mins(sArr, sDep), airDur = mins(landing, takeoff);
  const gc = getDistance(f.from, f.to);
  const rows = [];
  rows.push(['Departure', f.schedDep || '–', r ? `${r.offBlock ? `gate ${loc(r.offBlock, tA)}, ` : ''}takeoff ${loc(r.takeoff, tA)}` : '–',
    gapText(mins(offBlock, sDep)) + (offBlock && takeoff ? `<br><span class="muted">taxi ${shortDur(mins(takeoff, offBlock))}</span>` : '')]);
  rows.push(['Arrival', f.schedArr || '–', r ? `landing ${loc(r.landing, tB)}${r.onBlock ? `, gate ${loc(r.onBlock, tB)}` : ''}` : '–',
    gapText(mins(onBlock || landing, sArr)) + (onBlock && landing ? `<br><span class="muted">taxi ${shortDur(mins(onBlock, landing))}</span>` : '')]);
  rows.push(['Duration', plannedDur ? `${fmtDur(plannedDur)} <span class="muted">gate to gate</span>` : '–', airDur ? `${fmtDur(airDur)} <span class="muted">in the air</span>` : '–', '']);
  if (gc || r?.km) rows.push(['Distance', gc ? `${formatDist(gc)} <span class="muted">straight line</span>` : '–', r?.km ? `${formatDist(r.km)} <span class="muted">flown</span>` : '–',
    gc && r?.km ? `${r.km >= gc ? '+' : ''}${Math.round((r.km / gc - 1) * 100)}% detour` : '']);
  if (r?.km && airDur) rows.push(['Average speed', '', `${fmtInt(Math.round(r.km / (airDur / 60)))} km/h`, '']);
  if (r?.maxAltFt) rows.push(['Maximum altitude', '', `${fmtInt(r.maxAltFt)} feet`, `${fmtInt(Math.round(r.maxAltFt * 0.3048 / 10) * 10)} m`]);
  return `<div style="margin-top:20px">
      <div class="section-label">🕒 Planned and real</div>
      <table class="pr-table"><thead><tr><th></th><th>Planned</th><th>Real</th><th>Difference</th></tr></thead>
        <tbody>${rows.map(c => `<tr>${c.map(v => `<td>${v}</td>`).join('')}</tr>`).join('')}</tbody></table>
      <div class="pr-legend">Local times of each airport. Real: from the Flightradar24 track${r?.fr24 ? ` (<a href="https://www.flightradar24.com/data/playback/${esc(r.fr24)}" target="_blank" rel="noopener" style="color:var(--accent2)">see the flight's page</a>)` : ''}. The planned arrival is at the gate: the difference is measured at the gate when the track goes on to it, else at landing.</div>
    </div>`;
}
const trackCache = new Map();
// The map of a flight: the shortest line between the airports (dashed), and the real track when there is one
async function drawTrackMap(f, stillOpen) {
  let data = f.real?.track ? trackCache.get(f.real.track) : { points: [] };
  try {
    if (!data) {
      const r = await ghFetch(ghUrl(f.real.track) + refQuery(), {}, true);
      data = JSON.parse(await r.text());
      trackCache.set(f.real.track, data);
    }
  } catch (e) { data = { points: [] }; }   // the real track is missing: the theoretical line only
  if (!stillOpen() || !$('pr-track')) return;
  const pts = (data.points || []).map(p => [p[0], p[1]]);
  const A = AIRPORTS[f.from], B = AIRPORTS[f.to];
  if (!A || !B) { $('pr-track').innerHTML = '<div class="detail-photo-msg" style="padding:16px">Airports without coordinates.</div>'; return; }
  const gc = A && B ? greatCirclePoints(A.lat, A.lon, B.lat, B.lon, 64) : [];
  // Longitudes kept continuous (a track across the 180° meridian), then framed with a margin
  const all = [...pts, ...gc];
  for (let i = 1; i < pts.length; i++) { while (pts[i][1] - pts[i - 1][1] > 180) pts[i][1] -= 360; while (pts[i][1] - pts[i - 1][1] < -180) pts[i][1] += 360; }
  const lats = all.map(p => p[0]), lons = [...pts, ...gc].map(p => p[1]);
  let x0 = Math.min(...lons), x1 = Math.max(...lons), y0 = Math.min(...lats), y1 = Math.max(...lats);
  const padX = Math.max(1, (x1 - x0) * 0.08), padY = Math.max(1, (y1 - y0) * 0.12);
  x0 -= padX; x1 += padX; y0 -= padY; y1 += padY;
  // At least 2:1 wide, like the panel
  const kx = Math.cos(((y0 + y1) / 2) * D2R) || 1;
  let w = (x1 - x0) * kx, h = y1 - y0;
  if (w < h * 2) { const add = (h * 2 - w) / kx / 2; x0 -= add; x1 += add; w = (x1 - x0) * kx; }
  else { const add = (w / 2 - h) / 2; y0 -= add; y1 += add; h = y1 - y0; }
  const X = lon => ((lon - x0) * kx).toFixed(3), Y = lat => (y1 - lat).toFixed(3);
  const line = list => list.map((p, i) => (i ? 'L' : 'M') + X(p[1]) + ' ' + Y(p[0])).join('');
  // Country shapes come from the passport map (equirectangular, 2 units per degree): rescaled here
  const land = miniWorldPaths().map(p => `<path class="land" d="${p.d}"/>`).join('');
  const m = MINI;
  const t = `translate(${((m.x0 - x0) * kx).toFixed(3)} ${(y1 - m.y0).toFixed(3)}) scale(${(kx / m.k).toFixed(5)} ${(1 / m.k).toFixed(5)})`;
  $('pr-track').innerHTML = `<svg viewBox="0 0 ${w.toFixed(3)} ${h.toFixed(3)}" role="img" aria-label="${pts.length ? 'Real flight track' : 'Theoretical flight path'}">
      <g transform="${t}">${land}</g>
      <path class="gc" d="${line(gc)}"/>${pts.length ? `<path class="trk" d="${line(pts)}"/>` : ''}
      ${[A, B].filter(Boolean).map(a => `<circle class="ap" cx="${X(a.lon)}" cy="${Y(a.lat)}" r="${(Math.max(w, h) / 120).toFixed(3)}"/>`).join('')}
    </svg>`;
}

// ─── Flightradar24 track (CSV file downloaded from the flight's page) ───
// Columns: Timestamp, UTC, Callsign, Position ("lat,lon"), Altitude (ft), Speed (kts), Direction.
// Nothing is read from Flightradar24 itself: the file is the one downloaded from the traveler's own account.
let pendingTrack = null;   // { real, file } read from a CSV, saved with the flight

function parseFlightradarCSV(text) {
  const lines = String(text || '').split(/\r?\n/).filter(Boolean);
  const head = parseCSVLine(lines[0] || '').map(h => h.trim().toLowerCase());
  const iT = head.indexOf('timestamp'), iP = head.indexOf('position'), iA = head.indexOf('altitude'), iS = head.indexOf('speed');
  if ([iT, iP, iA, iS].some(i => i < 0)) return null;
  const pts = [];
  for (let i = 1; i < lines.length; i++) {
    const c = parseCSVLine(lines[i]);
    const [lat, lon] = String(c[iP] || '').split(',').map(Number);
    const t = +c[iT], alt = +c[iA], spd = +c[iS];
    if ([t, lat, lon, alt, spd].every(Number.isFinite)) pts.push({ t, lat, lon, alt, spd });
  }
  pts.sort((a, b) => a.t - b.t);
  const firstAir = pts.findIndex(p => p.alt > 0);
  if (firstAir < 0) return null;
  let lastAir = pts.length - 1;
  while (lastAir > firstAir && pts[lastAir].alt <= 0) lastAir--;
  const air = pts.slice(firstAir, lastAir + 1);
  // Leaving the gate: the first move, when the track starts with the aircraft standing still
  const startMove = pts[0].spd === 0 ? pts.findIndex(p => p.spd > 0) : -1;
  const offBlock = startMove > 0 && startMove <= firstAir ? pts[startMove].t : null;
  // Landing: the first point on the ground after the last airborne one, else the last airborne point
  const landing = pts[lastAir + 1] ? pts[lastAir + 1].t : pts[lastAir].t;
  // Arrival at the gate: the last move on the ground after landing, when the track goes on to the gate
  const ground = pts.slice(lastAir + 1), moving = ground.filter(p => p.spd > 2);
  const onBlock = ground.length >= 10 && moving.length && moving[moving.length - 1].t - landing >= 120 ? moving[moving.length - 1].t : null;
  let km = 0;
  for (let i = 1; i < air.length; i++) km += haversineKm(air[i - 1].lat, air[i - 1].lon, air[i].lat, air[i].lon);
  return { pts, air, offBlock, takeoff: air[0].t, landing, onBlock, km, maxAltFt: Math.max(...air.map(p => p.alt)) };
}
function haversineKm(la1, lo1, la2, lo2) {
  const a = Math.sin((la2 - la1) * D2R / 2) ** 2 + Math.cos(la1 * D2R) * Math.cos(la2 * D2R) * Math.sin((lo2 - lo1) * D2R / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(a));
}
// Keeps the shape of the track with a few hundred points (Ramer-Douglas-Peucker on lat/lon)
function simplifyTrack(pts, eps = 0.002) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const A = pts[a], B = pts[b], dx = B.lon - A.lon, dy = B.lat - A.lat, len = Math.hypot(dx, dy) || 1e-9;
    let best = -1, bestD = 0;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs(dy * (pts[i].lon - A.lon) - dx * (pts[i].lat - A.lat)) / len;
      if (d > bestD) { bestD = d; best = i; }
    }
    if (bestD > eps) { keep[best] = 1; stack.push([a, best], [best, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
const isoUTC = t => new Date(t * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
// Local date and time ('YYYY-MM-DD', 'HH:MM') of a UTC moment in an IANA time zone
function localParts(date, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(date).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
function nearestAirport(lat, lon) {
  let best = null, bestD = 40;   // km
  for (const [c, a] of Object.entries(AIRPORTS)) {
    const d = haversineKm(lat, lon, a.lat, a.lon);
    if (d < bestD) { bestD = d; best = c; }
  }
  return best;
}

async function readFlightradarCSV(input) {
  const file = input.files[0];
  input.value = '';
  if (!file) return;
  const tr = parseFlightradarCSV(await file.text());
  if (!tr) { setHint('fr-status', 'This file is not a readable Flightradar24 track (CSV).', 'red'); return; }
  // Airports: kept if already chosen, else the ones under the first and last points of the track
  for (const [w, p] of [['from', tr.pts[0]], ['to', tr.pts[tr.pts.length - 1]]]) {
    if (!$(w + '-code').value) { const c = nearestAirport(p.lat, p.lon); if (c) selectAirport(w, c); }
  }
  const from = $('from-code').value, to = $('to-code').value;
  // Flight number from the file name (TG954_42c3e049.csv), when the field is empty
  const m = file.name.match(/^([A-Z0-9]{2}\d{1,4}[A-Z]?)_([a-z0-9]{6,12})\.csv$/i);
  if (m && !$('flight-number').value.trim()) { $('flight-number').value = m[1].toUpperCase(); onFlightNumberInput(); }
  for (const c of [from, to]) if (c && !AIRPORTS[c]?.tz) await fetchAirportTimezone(c);
  for (let i = 0; i < 60 && [from, to].some(c => tzPending.has(c)); i++) await new Promise(r => setTimeout(r, 100));
  const A = AIRPORTS[from], B = AIRPORTS[to];
  if (!A?.tz || !B?.tz) { setHint('fr-status', 'Choose both airports first (time zone unknown).', 'red'); return; }
  const dep = localParts(new Date(tr.takeoff * 1000), A.tz), arr = localParts(new Date(tr.landing * 1000), B.tz);
  // Times already written and different: ask before replacing them
  const before = [$('flight-date').value, $('departure-time').value, $('arrival-time').value];
  // (the date alone is prefilled with today for a new flight: it does not count)
  if ((before[1] || before[2]) && (before[0] !== dep.date || before[1] !== dep.time || before[2] !== arr.time)
    && !confirm(`Replace the real times of the flight?\n\nBefore: ${before[0] ? formatDate(before[0]) : '–'}, takeoff ${before[1] || '–'}, landing ${before[2] || '–'}\nFlightradar24: ${formatDate(dep.date)}, takeoff ${dep.time}, landing ${arr.time}`)) {
    setHint('fr-status', 'Import canceled: nothing changed.');
    return;
  }
  $('flight-date').value = dep.date;
  $('departure-time').value = dep.time;
  $('arrival-date').value = arr.date !== dep.date ? arr.date : '';
  $('arrival-time').value = arr.time;
  $('duration').value = fmtDur(Math.round((tr.landing - tr.takeoff) / 60));
  $('duration').dataset.auto = '1';
  setHint('duration-hint', 'Real flight time, from Flightradar24 ✓', 'green');
  const t0 = tr.air[0].t;
  pendingTrack = {
    real: { offBlock: tr.offBlock ? isoUTC(tr.offBlock) : null, takeoff: isoUTC(tr.takeoff), landing: isoUTC(tr.landing),
      onBlock: tr.onBlock ? isoUTC(tr.onBlock) : null,
      km: Math.round(tr.km), maxAltFt: tr.maxAltFt, fr24: m ? m[2].toLowerCase() : null, track: null },
    file: { source: 'Flightradar24', fr24: m ? m[2].toLowerCase() : null, flight: m ? m[1].toUpperCase() : null, from, to,
      takeoff: isoUTC(tr.takeoff), columns: ['lat', 'lon', 'altFt', 'sec'],
      points: simplifyTrack(tr.air).map(p => [+p.lat.toFixed(4), +p.lon.toFixed(4), Math.round(p.alt / 100) * 100, p.t - t0]) }
  };
  setHint('fr-status', `✓ Track read: takeoff ${dep.time}, landing ${arr.time} (local times), ${formatDist(Math.round(tr.km))} flown, `
    + `${fmtInt(tr.maxAltFt)} feet at the highest. Add the planned times if you have them, then save.`, 'green');
}

let fnTimer = null, fnFound = null;

function normFlightNumber(v) { return String(v || '').toUpperCase().replace(/\s+/g, ''); }

// Airline name as already written in the logbook for the same code (SK -> "SAS")
function airlineForCode(fn) {
  const code = fn.slice(0, 2), counts = {};
  flights.forEach(f => { if (f.airline && normFlightNumber(f.flightNumber).slice(0, 2) === code) counts[f.airline] = (counts[f.airline] || 0) + 1; });
  return Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0] || '';
}

function onFlightNumberInput() {
  clearTimeout(fnTimer);
  fnFound = null;
  const fn = normFlightNumber($('flight-number').value);
  if (!/^[A-Z0-9]{2}\d{1,4}[A-Z]?$/.test(fn)) { setHint('fn-status', ''); return; }
  setHint('fn-status', '🔍 Looking up the route…', 'loading');
  fnTimer = setTimeout(() => lookupFlightNumber(fn), 800);
}

async function lookupFlightNumber(fn) {
  const current = () => normFlightNumber($('flight-number').value) === fn && $('flight-modal').classList.contains('open');
  let route = null;
  try {
    const r = await fetch(`https://api.adsbdb.com/v0/callsign/${encodeURIComponent(fn)}`);
    if (r.ok) route = (await r.json())?.response?.flightroute || null;
  } catch (e) {
    if (current()) setHint('fn-status', 'Lookup service unavailable. Fill in the fields by hand.');
    return;
  }
  if (!current()) return;
  const o = route?.origin, d = route?.destination;
  if (!o?.iata_code || !d?.iata_code) { setHint('fn-status', 'No route found for this number. Fill in the fields by hand.'); return; }

  // Airports not in the built-in list are added from the answer; their time zone is looked up afterwards
  [o, d].forEach(a => {
    const code = String(a.iata_code).toUpperCase();
    if (!/^[A-Z0-9]{3}$/.test(code) || AIRPORTS[code] || !Number.isFinite(+a.latitude) || !Number.isFinite(+a.longitude)) return;
    AIRPORTS[code] = frenchCity({ name: String(a.name || code), city: String(a.municipality || a.name || code), country: String(a.country_iso_name || ''), lat: +(+a.latitude).toFixed(4), lon: +(+a.longitude).toFixed(4), tz: null });
  });
  const from = String(o.iata_code).toUpperCase(), to = String(d.iata_code).toUpperCase();
  const airline = airlineForCode(fn) || String(route.airline?.name || '');
  fnFound = { from, to, airline };

  const filled = [];
  if (!$('from-code').value && AIRPORTS[from]) { selectAirport('from', from); filled.push('departure'); }
  if (!$('to-code').value && AIRPORTS[to]) { selectAirport('to', to); filled.push('arrival'); }
  if (!$('airline').value.trim() && airline) { $('airline').value = airline; filled.push('airline'); }

  const sameRoute = $('from-code').value === from && $('to-code').value === to;
  if (sameRoute) {
    setHint('fn-status', `✓ ${from} → ${to}${airline ? ' · ' + airline : ''}${filled.length ? ' (filled in: ' + filled.join(', ') + ')' : ''}`, 'green');
  } else {
    // Another route is already written: never replace it without asking
    const el = $('fn-status');
    el.className = 'form-hint';
    el.innerHTML = `Today, ${esc(fn)} flies ${esc(from)} → ${esc(to)}. It may have been another route at the time. <a href="#" onclick="useFoundRoute();return false" style="color:var(--accent2)">Use ${esc(from)} → ${esc(to)}</a>`;
  }
}

function useFoundRoute() {
  if (!fnFound) return;
  selectAirport('from', fnFound.from);
  selectAirport('to', fnFound.to);
  setHint('fn-status', `✓ ${fnFound.from} → ${fnFound.to}`, 'green');
}

let regTimer = null, foundType = '';

function onRegistrationInput() {
  clearTimeout(regTimer);
  const reg = $('registration').value.trim().toUpperCase();
  if (reg.length < 3) { setHint('reg-status', ''); return; }
  setHint('reg-status', '🔍 Looking up the type…', 'loading');
  regTimer = setTimeout(() => lookupAircraft(reg), 900);
}

async function lookupAircraft(reg) {
  const current = () => $('registration').value.trim().toUpperCase() === reg;
  const apply = (type, source) => {
    if (!current()) return;
    const field = $('aircraft-type');
    type = aircraftName(type);
    foundType = type;
    if (!field.value.trim() || field.dataset.auto === '1' || field.value.trim() === type) {
      field.value = type; field.dataset.auto = '1';
      setHint('reg-status', `✓ ${type} (${source})`, 'green');
    } else {
      // A type is already written: do not replace it without asking
      const el = $('reg-status');
      el.className = 'form-hint green';
      el.innerHTML = `Found: ${esc(type)} (${esc(source)}). <a href="#" onclick="useFoundType();return false" style="color:var(--accent2)">Use</a>`;
    }
  };

  // 1. The same aircraft already in the logbook
  const known = flights.find(f => f.registration === reg && f.aircraftType && f.id !== $('flight-id').value);
  if (known) { apply(known.aircraftType, 'already in your flights'); return; }

  // 2. adsbdb.com
  try {
    const r = await fetch(`https://api.adsbdb.com/v0/aircraft/${encodeURIComponent(reg)}`);
    if (r.ok) {
      const a = (await r.json())?.response?.aircraft;
      const type = TYPE_NAMES[a?.icao_type] || [a?.manufacturer, a?.type].filter(Boolean).join(' ').trim();
      if (type) { apply(type, 'adsbdb.com'); return; }
    }
  } catch (e) {}

  // 3. planespotters.net, when the photo record names the aircraft
  try {
    const p = (await (await fetch(`https://api.planespotters.net/pub/photos/reg/${encodeURIComponent(reg)}`)).json()).photos?.[0];
    const type = `${p?.aircraft?.manufacturer || ''} ${p?.aircraft?.model || ''}`.trim();
    if (type) { apply(type, 'planespotters.net'); return; }
  } catch (e) {}

  if (current()) setHint('reg-status', 'Type not found. Choose it from the list or type it.');
}
function useFoundType() {
  if (!foundType) return;
  $('aircraft-type').value = foundType; $('aircraft-type').dataset.auto = '1';
  setHint('reg-status', `✓ ${foundType}`, 'green');
}

// ═══════════════════════════════════════
//  PHOTOS IN THE FORM
// ═══════════════════════════════════════
function resizeImage(file, maxW = 1200, quality = 0.8) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = ev => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxW / img.width);
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.onerror = reject;
      img.src = ev.target.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}
function showPhotoThumb(url) {
  const wrap = document.createElement('div');
  wrap.className = 'photo-thumb';
  const img = new Image(); img.src = url; img.alt = '';
  const btn = document.createElement('button');
  btn.type = 'button'; btn.textContent = '✕'; btn.title = 'Remove the photo'; btn.onclick = clearPhoto;
  wrap.append(img, btn);
  $('photo-preview').replaceChildren(wrap);
}
function previewPhoto(input) {
  const file = input.files[0];
  if (!file) return;
  $('photo-filename').textContent = file.name;
  $('remove-photo').value = '0';
  const reader = new FileReader();
  reader.onload = e => showPhotoThumb(e.target.result);
  reader.readAsDataURL(file);
}
function clearPhoto() {
  $('flight-photo').value = '';
  $('photo-preview').innerHTML = '';
  $('photo-filename').textContent = '';
  $('remove-photo').value = '1';
}

// ═══════════════════════════════════════
//  EXPORT / IMPORT
// ═══════════════════════════════════════
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function exportData() {
  if (!flights.length && !hasHistory()) { showToast('No flights to export.', true); return; }
  download(new Blob([JSON.stringify(buildDoc(), null, 2)], { type: 'application/json' }), `flight-logbook-${carnet}-${todayISO()}.json`);
  showToast('📦 JSON file exported. The photos stay in the GitHub repository.');
}

// Runs fn on another logbook's data, then puts the open logbook back as it was
function withDoc(name, doc, fn) {
  // Everything applyDoc replaces, so the open logbook keeps its trips, homes and photos (an export must not lose them)
  const saved = { carnet, flights, routes, airlinesList, airportAirlines, memoryTrips, homes, historyUntil, countryStatus, aircraftPhotos, milestones };
  try {
    carnet = name;
    applyDoc(doc || { flights: [] });
    return fn();
  } finally {
    ({ carnet, flights, routes, airlinesList, airportAirlines, memoryTrips, homes, historyUntil, countryStatus, aircraftPhotos, milestones } = saved);
  }
}

// The sheets of the logbook in memory: detailed flights, history routes, airports and countries
function logbookSheets() {
  const sheets = [];
  if (flights.length) {
    const rows = [...flights].sort((a, b) => (b.date + b.departureTime).localeCompare(a.date + a.departureTime)).map(f => ({
      'Date': f.date,   // YYYY-MM-DD: the same on every device, read back without doubt
      'From': f.from, 'From city': AIRPORTS[f.from]?.city || '',
      'To': f.to, 'To city': AIRPORTS[f.to]?.city || '',
      'Airline': f.airline, 'Flight number': f.flightNumber,
      'Registration': f.registration, 'Aircraft type': f.aircraftType,
      'Class': CABIN_LABEL[f.cabinClass] || '',
      'Departure time': f.departureTime,
      'Arrival date': f.arrivalDate || '',
      'Arrival time': f.arrivalTime,
      'Duration': fmtDur(f.durationMin),
      'Distance (km)': f.distKm || '',
      'CO2 (kg)': co2Of(f) || '',
      'Seat': f.seat, 'Traveled with': f.coTravelers, 'Notes': f.notes,
      'Photo': f.photo ? f.photo.replace(/^photos\//, '') : '',
      'Planned departure': f.schedDep, 'Planned arrival': f.schedArr,
      'Gate departure': f.real?.offBlock && AIRPORTS[f.from]?.tz ? localParts(new Date(f.real.offBlock), AIRPORTS[f.from].tz).time : '',
      'Distance flown (km)': f.real?.km || '', 'Maximum altitude (feet)': f.real?.maxAltFt || '',
      'Flightradar24': f.real?.fr24 ? `https://www.flightradar24.com/data/playback/${f.real.fr24}` : ''
    }));
    sheets.push(['Flights', rows, [12, 8, 16, 8, 16, 20, 10, 14, 22, 14, 10, 12, 10, 10, 12, 10, 6, 22, 40, 24, 10, 10, 10, 12, 12, 50]]);
  }
  const legs = allLegs().sort((a, b) => b.n - a.n || b.km - a.km);
  if (hasHistory()) {
    const rows = legs.map(l => {
      const r = routes.find(x => routeKey(x.from, x.to) === l.key);
      const al = Object.entries(l.al).sort((p, q) => q[1].n - p[1].n);
      return {
        'Airport A': l.a, 'City A': city(l.a), 'Airport B': l.b, 'City B': city(l.b),
        'Flights': l.n, 'Entered in detail': l.flights,
        'From A to B': l.unk ? '' : l.ab, 'From B to A': l.unk ? '' : l.ba,
        'Split by direction': l.unk ? 'unknown' : l.est ? 'estimated' : 'known',
        'Distance per flight (km)': l.km, 'Total distance (km)': l.km * l.n,
        'Estimated time per flight': fmtDur(Math.round(estFlightMin(l.km))),
        'Airlines': al.map(([name, v]) => al.length > 1 || v.n < l.n ? `${name} ×${v.n}` : name).join(', '),
        'Airline source': al.length && !al.some(([, v]) => v.ded) ? (r?.known?.some(k => k.airline) ? 'remembered' : 'entered')
          : !r || !(r.airline || r.airlineMix) ? '' : r.airlineEst ? 'deduced (likely)' : 'deduced (certain)',
        'Known years': Object.entries(l.years).sort().map(([y, n]) => n > 1 ? `${y} ×${n}` : y).join(', '),
        'Memories': (r?.known || []).map(k => [k.airline, k.year, k.n > 1 ? `×${k.n}` : ''].filter(Boolean).join(' ')).join(', ')
      };
    });
    sheets.push(['Routes', rows, [8, 16, 8, 16, 6, 10, 8, 8, 12, 10, 12, 12, 34, 20, 24, 40]]);
  }
  const ap = {};
  legs.forEach(l => {
    const one = (c, out, inn) => { const x = ap[c] = ap[c] || { n: 0, out: 0, inn: 0, unk: false }; x.n += l.n; x.out += out; x.inn += inn; if (l.unk) x.unk = true; };
    if (l.a === l.b) one(l.a, l.n, l.n);
    else { one(l.a, l.ab, l.ba); one(l.b, l.ba, l.ab); }
  });
  const alAt = {};
  Object.entries(airportAirlines).forEach(([c, list]) => { alAt[c] = new Set(list); });
  flights.forEach(f => { if (f.airline) [f.from, f.to].forEach(c => (alAt[c] = alAt[c] || new Set()).add(f.airline)); });
  sheets.push(['Airports', Object.entries(ap).sort((p, q) => q[1].n - p[1].n).map(([c, x]) => ({
    'Code': c, 'Name': AIRPORTS[c]?.name || '', 'City': AIRPORTS[c]?.city || '', 'Country': countryName(AIRPORTS[c]?.country || ''),
    'Latitude': AIRPORTS[c]?.lat ?? '', 'Longitude': AIRPORTS[c]?.lon ?? '',
    'Visits': x.n, 'Takeoffs': x.unk ? '' : x.out, 'Landings': x.unk ? '' : x.inn,
    'Airlines': [...(alAt[c] || [])].join(', ')
  })), [8, 40, 18, 18, 10, 10, 9, 10, 12, 60]]);
  const ci = countryInfo();
  sheets.push(['Countries', [...ci.visited, ...ci.stopover].map(r => ({
    'Country': countryName(r.cc), 'Code': r.cc, 'Status': STATUS_LABEL[r.status] || r.status,
    'Status set by hand': r.overridden ? 'yes' : '', 'Flights': r.n || ''
  })), [24, 6, 20, 12, 8]]);
  return sheets;
}

function addSheets(wb, sheets, prefix = '') {
  sheets.forEach(([name, rows, widths]) => {
    const ws = XLSX.utils.json_to_sheet(rows);
    ws['!cols'] = widths.map(wch => ({ wch }));
    XLSX.utils.book_append_sheet(wb, ws, (prefix + name).slice(0, 31));
  });
}

async function exportExcel() {
  if (!flights.length && !hasHistory()) { showToast('No flights to export.', true); return; }
  if (!await needXLSX()) return;
  const wb = XLSX.utils.book_new();
  addSheets(wb, logbookSheets());
  XLSX.writeFile(wb, `flight-logbook-${carnet}-${todayISO()}.xlsx`);
  showToast('📊 Excel file exported (without the photos).');
}

// ─── Full backup: every logbook as saved on GitHub, every photo, and a readable Excel copy, in one ZIP file ───
async function needJSZip() {
  if (typeof JSZip !== 'undefined') return true;
  try { await loadScript('lib/jszip.min.js'); return typeof JSZip !== 'undefined'; }
  catch (e) { showToast('The ZIP module does not load. Check your internet connection.', true); return false; }
}

async function exportBackup() {
  if (!cfg) return;
  if (!await needJSZip() || !await needXLSX()) return;
  setStatus('busy', 'Backup: reading the logbooks…');
  try {
    const zip = new JSZip();
    const repo = zip.folder('data-repository');
    const docs = {};
    for (const name of Object.keys(CARNETS)) {
      const { doc } = await queue(() => readDataFile(CARNETS[name].file));
      if (!doc) continue;
      docs[name] = doc;
      repo.file(CARNETS[name].file, JSON.stringify(doc, null, 2) + '\n');
    }
    // The recap album (photos, videos and music of the recaps, for every logbook)
    const { doc: travelersDoc } = await queue(() => readDataFile('config.json'));
    if (travelersDoc) repo.file('config.json', JSON.stringify(travelersDoc, null, 2) + '\n');
    const { doc: albumDoc } = await queue(() => readDataFile(ALBUM_FILE));
    if (albumDoc) repo.file(ALBUM_FILE, JSON.stringify(albumDoc, null, 2) + '\n');
    // Every file of the photos, traces, videos and music folders and of their subfolders (photos/album: the recaps),
    // including files nothing uses any more
    const files = [];
    const listDir = async dir => {
      let list = [];
      try { list = await (await ghFetch(ghUrl(dir) + refQuery())).json(); }
      catch (e) { if (e.status !== 404) throw e; }
      for (const x of Array.isArray(list) ? list : []) {
        if (x.type === 'file') files.push(x);
        else if (x.type === 'dir') await listDir(x.path);
      }
    };
    for (const dir of ['photos', 'traces', 'videos', 'music', 'recaps']) await listDir(dir);
    for (let i = 0; i < files.length; i++) {
      setStatus('busy', `Backup: file ${i + 1} of ${files.length}…`);
      const r = await ghFetch(ghUrl(files[i].path) + refQuery(), {}, true);
      repo.file(files[i].path, await r.arrayBuffer());
    }
    const nOf = re => files.filter(x => re.test(x.path)).length;
    const nPhotos = nOf(/^photos\/(?!album\/)/), nAlbum = nOf(/^photos\/album\//), nTraces = nOf(/^traces\//), nVideos = nOf(/^videos\//), nMusic = nOf(/^music\//), nRecaps = nOf(/^recaps\//);
    setStatus('busy', 'Backup: Excel file…');
    const wb = XLSX.utils.book_new();
    for (const [name, doc] of Object.entries(docs)) addSheets(wb, withDoc(name, doc, logbookSheets), CARNETS[name].label + ' - ');
    zip.file('flight-logbooks.xlsx', XLSX.write(wb, { bookType: 'xlsx', type: 'array' }));
    const counts = Object.entries(docs).map(([name, doc]) => {
      const n = (doc.flights || []).length, h = (doc.routes || []).reduce((s, r) => s + (r.count || 0), 0);
      return `- ${CARNETS[name].of} logbook: ${CARNETS[name].file}, ${n} flight(s) entered${h ? ` and ${h} history flights` : ''}`;
    });
    zip.file('README.txt', [
      `Flight logbook backup, made on ${formatDate(todayISO())}.`,
      '',
      'flight-logbooks.xlsx: a readable copy of all logbooks (flights, routes, airports, countries).',
      '',
      'data-repository: an exact copy of the GitHub data repository.',
      ...counts,
      `- photos: ${nPhotos} photo(s) of flights and aircraft`,
      `- traces: ${nTraces} real Flightradar24 track(s)`,
      `- album.json, photos/album, videos, music: the recap album, ${nAlbum} photo(s), ${nVideos} video(s), ${nMusic} music file(s)`,
      `- recaps: ${nRecaps} recap(s), frozen on January 15 of the following year`,
      '',
      'To restore everything: copy the content of the data-repository folder into a private GitHub repository,',
      'then connect the site to that repository. For one logbook only: menu ☰, "Import a file", with the JSON file.',
      ''
    ].join('\r\n'));
    const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
    download(blob, `flight-logbook-backup-${todayISO()}.zip`);
    setStatus('ok');
    showToast(`💾 Full backup: ${plural(Object.keys(docs).length, 'logbook', 'logbooks')}, ${nPhotos + nAlbum} photo(s), ${nVideos} video(s), ${nMusic} music file(s) and ${nTraces} track(s).`);
  } catch (e) {
    setStatus('error', e.message);
    showToast(`Backup failed. ${e.message || ''}`, true);
  }
}

function handleImport(input) {
  const file = input.files[0];
  if (!file) return;
  const ext = file.name.split('.').pop().toLowerCase();
  (ext === 'xlsx' || ext === 'xls' ? importExcel(file) : importJSON(file))
    .catch(err => showToast(`Import failed. ${err.message || ''}`, true));
  input.value = '';
}

async function importJSON(file) {
  let data;
  try { data = JSON.parse(await file.text()); }
  catch (e) { throw new Error('This file is not a valid JSON file.'); }
  const list = Array.isArray(data) ? data : data?.flights;
  if (!Array.isArray(list)) throw new Error('This file does not contain a list of flights.');
  addAirports(data.airports);
  await mergeImported(list.map(normalizeFlight).filter(Boolean));
}

function parseAnyDate(v) {
  if (v instanceof Date && !isNaN(v)) return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
  const s = String(v ?? '').trim();
  let m;
  if ((m = s.match(/^(\d{4})-(\d{2})-(\d{2})/))) return `${m[1]}-${m[2]}-${m[3]}`;
  if ((m = s.match(/^(\d{1,2})[\/.](\d{1,2})[\/.](\d{4})$/))) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  if (/^\d{5}$/.test(s)) { const d = XLSX.SSF.parse_date_code(parseInt(s)); return `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`; }
  return '';
}

async function importExcel(file) {
  if (!await needXLSX()) return;
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true });
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' });
  if (!rows.length) throw new Error('The Excel file is empty.');
  const cabinMap = {};
  Object.entries({ economy: ['economy', 'economy class', 'économique', 'eco'], premium: ['premium economy', 'premium eco', 'premium', 'premium éco'],
    business: ['business', 'business class', 'affaires'], first: ['first', 'first class', 'première'] })
    .forEach(([k, names]) => names.forEach(n => { cabinMap[n] = k; }));
  const list = rows.map(row => {
    const raw = keys => { for (const k of keys) if (row[k] !== undefined && row[k] !== null && String(row[k]).trim() !== '') return row[k]; return ''; };
    const g = keys => String(raw(keys)).trim();
    // English headers (this app's exports), the French headers of older exports, and other common names
    return normalizeFlight({
      from: g(['From', 'Départ', 'from']), to: g(['To', 'Arrivée', 'to']),
      date: parseAnyDate(raw(['Date', 'date'])),
      departureTime: g(['Departure time', 'Heure de départ', 'Dep. Time', 'departureTime']),
      arrivalDate: parseAnyDate(raw(['Arrival date', 'Date d\'arrivée', 'Arr. Date', 'arrivalDate'])),
      arrivalTime: g(['Arrival time', 'Heure d\'arrivée', 'Arr. Time', 'arrivalTime']),
      duration: g(['Duration', 'Durée', 'duration']),
      airline: g(['Airline', 'Compagnie', 'airline']),
      flightNumber: g(['Flight number', 'N° de vol', 'Flight #', 'flightNumber']),
      registration: g(['Registration', 'Immatriculation', 'registration']),
      aircraftType: g(['Aircraft type', 'Type d\'avion', 'Aircraft Type', 'aircraftType']),
      cabinClass: cabinMap[g(['Class', 'Classe', 'Cabin Class', 'cabinClass']).toLowerCase()] || 'economy',
      seat: g(['Seat', 'Siège', 'seat']),
      coTravelers: g(['Traveled with', 'Voyagé avec', 'Co-travelers', 'coTravelers']),
      notes: g(['Notes', 'notes']),
      distKm: parseFloat(g(['Distance (km)', 'distKm'])) || null,
      co2kg: parseFloat(g(['CO2 (kg)', 'CO₂ (kg)', 'co2kg'])) || null
    });
  });
  await mergeImported(list);
}

// An import only adds flights. It never replaces or removes the flights already saved.
async function mergeImported(list) {
  const incoming = list.filter(f => f.date && f.from && f.to);
  if (!incoming.length) throw new Error('No valid flight in this file (each one needs a date and two airports).');
  const key = f => `${f.date}|${f.from}|${f.to}|${f.departureTime}`;
  const ids = new Set(flights.map(f => f.id)), keys = new Set(flights.map(key));
  const fresh = incoming.filter(f => !ids.has(f.id) && !keys.has(key(f)));
  if (!fresh.length) { showToast(`Nothing to add: the ${incoming.length} flights in the file are already in the logbook.`); return; }
  if (!confirm(`The file contains ${incoming.length} flight(s), ${fresh.length} of them new.\n\nAdd ${fresh.length} flight(s)? The flights already saved do not change.`)) return;

  if (fresh.some(f => !AIRPORTS[f.from] || !AIRPORTS[f.to])) await loadExtAirDb();
  setStatus('busy', 'Importing…');
  for (const f of fresh) {
    if (!f.distKm) f.distKm = getDistance(f.from, f.to) || null;
    if (!f.co2kg) f.co2kg = calcCO2(f.distKm, f.cabinClass) || null;
    if (f.photo && f.photo.startsWith('data:')) {
      const path = `photos/${f.id}.jpg`;
      try { await uploadPhoto(path, f.photo, `Photo of flight ${f.from}-${f.to} on ${formatDate(f.date)}`); f.photo = path; }
      catch (e) { f.photo = null; }
    }
  }
  const ok = await commitChange(() => { flights.push(...fresh); }, `Import ${fresh.length} flight(s)`);
  if (ok) { showToast(`✅ ${fresh.length} flight(s) added.`); renderAll(); }
}

// ═══════════════════════════════════════
//  START
// ═══════════════════════════════════════
document.addEventListener('click', e => {
  if (!e.target.closest('.autocomplete-wrap')) document.querySelectorAll('.autocomplete-list').forEach(l => l.classList.remove('open'));
  if (!e.target.closest('#menu')) $('menu').hidden = true;
});
['from', 'to'].forEach(which => {
  $(which + '-list').addEventListener('click', e => {
    const item = e.target.closest('.autocomplete-item');
    if (!item) return;
    if (item.dataset.code) selectAirport(which, item.dataset.code);
    else if (item.dataset.more) loadExtAirDb();
  });
});
// The logo and the name, top left: back to the home page (the passport), from anywhere
$('logo-home').addEventListener('click', e => {
  e.preventDefault();
  if (!cfg) return;
  document.querySelectorAll('.modal-overlay.open').forEach(m => closeModal(m.id));
  closeMapPanel();
  showView('passport');
  window.scrollTo({ top: 0, behavior: 'smooth' });
});
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  const open = document.querySelectorAll('.modal-overlay.open');
  if (open.length) open.forEach(m => closeModal(m.id)); else closeMapPanel();
});
$('passport').addEventListener('click', e => {
  const stamp = e.target.closest('[data-country]');
  if (stamp) openCountrySheet(stamp.dataset.country);
});
// A row of a popup list: the weekday chart redraws the popup; anything else closes it and opens what the row names
function popupGo(t) {
  if (t.dataset.weekday) { showWeekdayPopup(+t.dataset.weekday); return; }
  closeModal('stat-popup-modal');
  if (t.dataset.flight) openFlightDetail(t.dataset.flight);
  else if (t.dataset.mem) openMemoryFlight(...t.dataset.mem.split(':').map(Number));
  else if (t.dataset.route) openRouteOnMap(t.dataset.route);
  else if (t.dataset.airport) openAirportOnMap(t.dataset.airport);
  else if (t.dataset.person) openFlightsSearch(t.dataset.person);
}
const POPUP_GO = '[data-flight],[data-mem],[data-route],[data-airport],[data-person],[data-weekday]';
$('stat-popup-body').addEventListener('click', e => {
  const b = e.target.closest('[data-set-status]');
  if (b && $('stat-popup-body').dataset.country) { setCountryStatus($('stat-popup-body').dataset.country, b.dataset.setStatus); return; }
  const t = e.target.closest(POPUP_GO);
  if (t) popupGo(t);
});
$('stat-popup-body').addEventListener('keydown', e => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const t = e.target.closest(POPUP_GO);
  if (t && t.tagName === 'LI') { e.preventDefault(); popupGo(t); }
});
// Fun facts: the tags of the yearly news
$('fun-container').addEventListener('click', e => {
  const t = e.target.closest('.nt-tag[data-kind]');
  if (!t) return;
  const { kind, key } = t.dataset;
  if (kind === 'country') openCountrySheet(key);
  else if (kind === 'airport') openAirportOnMap(key);
  else if (kind === 'route') openRouteOnMap(key);
  else showUsePopup(kind, key);
});
$('view-journal').addEventListener('click', e => {
  const y = e.target.closest('[data-journal-year]');
  if (y) { journalYear = y.dataset.journalYear; renderJournal(); return; }
  if (e.target.closest('#journal-all')) {
    const all = [...document.querySelectorAll('#journal .j-trip')], open = !all.every(d => d.open);
    all.forEach(d => { d.open = open; if (open) openTrips.add(d.dataset.trip); else openTrips.delete(d.dataset.trip); });
    updateJournalAllButton();
  }
});
// A trip opened or closed by hand ('toggle' does not bubble: listened to on the way down)
$('journal').addEventListener('toggle', e => {
  const d = e.target;
  if (!d.matches?.('.j-trip')) return;
  if (d.open) openTrips.add(d.dataset.trip); else openTrips.delete(d.dataset.trip);
  updateJournalAllButton();
}, true);
$('view-map').addEventListener('click', e => {
  const y = e.target.closest('[data-map-year]');
  if (y) { mapYear = y.dataset.mapYear; closeMapPanel(); renderMap(); return; }
  const x = e.target.closest('[data-ext-airport]');
  if (x) focusAirport(x.dataset.extAirport);
});
$('charts-container').addEventListener('click', e => {
  const b = e.target.closest('[data-year-mode]');
  if (b && b.dataset.yearMode !== yearMode) { yearMode = b.dataset.yearMode; renderAnalytics(); }
  const al = e.target.closest('[data-airline-sort]');
  if (al && al.dataset.airlineSort !== airlineSort) { airlineSort = al.dataset.airlineSort; renderAnalytics(); }
});
$('flights-switch').addEventListener('click', e => {
  const view = e.target.closest('[data-flights-view]');
  if (view && view.dataset.flightsView !== flightsView) { flightsView = view.dataset.flightsView; renderFlightsTable(); }
});
$('flights-table').addEventListener('click', e => {
  const route = e.target.closest('[data-route]');
  if (route) { openRouteOnMap(route.dataset.route); return; }
  const item = e.target.closest('.fl[data-flight],.fl[data-mem]');
  if (item) item.dataset.mem ? openMemoryFlight(...item.dataset.mem.split(':').map(Number)) : openFlightDetail(item.dataset.flight);
});
$('flights-table').addEventListener('keydown', e => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const route = e.target.closest('[data-route]');
  if (route) { e.preventDefault(); openRouteOnMap(route.dataset.route); return; }
  const item = e.target.closest('.fl[data-flight],.fl[data-mem]');
  if (item) { e.preventDefault(); item.dataset.mem ? openMemoryFlight(...item.dataset.mem.split(':').map(Number)) : openFlightDetail(item.dataset.flight); }
});
// A detailed flight opens its card; a remembered flight opens its route on the map
const openJournalItem = item => item.dataset.flight ? openFlightDetail(item.dataset.flight)
  : item.dataset.mem ? openMemoryFlight(...item.dataset.mem.split(':').map(Number)) : item.dataset.route && openRouteOnMap(item.dataset.route);
$('journal').addEventListener('click', e => {
  const item = e.target.closest('.j-flight');
  if (item) openJournalItem(item);
});
$('journal').addEventListener('keydown', e => {
  const item = e.target.closest('.j-flight');
  if (item && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openJournalItem(item); }
});
$('map-panel').addEventListener('click', e => {
  const t = e.target.closest('[data-flight],[data-route],[data-airport],[data-mem],.mp-close');
  if (!t) return;
  if (t.classList.contains('mp-close')) closeMapPanel();
  else if (t.dataset.mem) openMemoryFlight(...t.dataset.mem.split(':').map(Number));
  else if (t.dataset.flight) openFlightDetail(t.dataset.flight);
  else if (t.dataset.route) showRoutePanel(t.dataset.route);
  else if (t.dataset.airport) showAirportPanel(t.dataset.airport);
});

document.addEventListener('click', e => {
  const b = e.target.closest('[data-carnet]');
  if (b) switchCarnet(b.dataset.carnet);
});
window.addEventListener('hashchange', applyRoute);   // an address typed or pasted by hand

// The demo's names in the page, its banner, and no "disconnect" in the menu
function demoUI() {
  document.body.classList.add('demo');
  const bar = document.createElement('div');
  bar.id = 'demo-bar';
  bar.innerHTML = '<span><b>Demo mode</b> · Sample logbooks, all made up. Nothing is saved: everything is erased when you leave the page.</span> <a href="./">Leave the demo</a>';
  document.body.prepend(bar);
}

// The travelers' list (config.json): returns false when the data repository has none yet
async function loadTravelers() {
  const { doc } = await queue(() => readDataFile('config.json'));
  if (!doc || !setTravelers(doc)) return false;
  try { localStorage.setItem(TRAVELERS_KEY, JSON.stringify(doc)); } catch (e) {}
  return true;
}
// The logbook to open: the one in the address, else the last one on this device, else the first traveler
function pickCarnet() {
  carnet = hashCarnet() || storedCarnet() || travelerIds()[0] || '';
  if (hashCarnet()) { try { localStorage.setItem(CARNET_KEY, carnet); } catch (e) {} }
}

async function init() {
  updateThemeButton();
  if (DEMO) demoUI();
  cfg = readCfg();
  if (!cfg) { showSetup(); return; }
  // The travelers: this device's copy at once (offline too), else the data repository before anything else
  try { setTravelers(JSON.parse(localStorage.getItem(TRAVELERS_KEY) || 'null')); } catch (e) {}
  if (!travelerIds().length) {
    try { if (!(await loadTravelers())) { firstLaunch(); return; } }
    catch (e) { showSetup(e.message); return; }
  } else {
    // A change made elsewhere (a traveler added or renamed) shows at the next opening, or now
    const before = JSON.stringify(CARNETS);
    loadTravelers().then(ok => {
      if (!ok || JSON.stringify(CARNETS) === before) return;
      renderWho(); showApp();
      if (!CARNETS[carnet]) switchCarnet(travelerIds()[0]); else updateCarnetUI();
    }).catch(() => {});
  }
  renderWho();
  pickCarnet();
  const askWho = !hashCarnet() && !storedCarnet() && travelerIds().length > 1;   // a new device: which logbook?
  showApp();
  showView(hashRoute().view || 'passport', false);
  if (!DEMO && askWho) openWhoModal();
  const cached = readCache();
  if (cached?.doc) {
    try { applyDoc(cached.doc); dataSha = cached.sha || null; renderAll(); } catch (e) {}
  }
  await reloadData(true);
}
init();
