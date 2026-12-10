// Makes the example logbooks of the demo mode (index.html?demo=1): a fictional family from Lyon,
// Two invented travelers, "Traveler 1" (traveler-1.json) and "Traveler 2" (traveler-2.json), listed in config.json
// like any data repository.
// Every name, flight, seat and note is invented. Run again after a change:  node demo/fabriquer.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const AIRPORTS = new Function(readFileSync(join(HERE, '..', 'airports.js'), 'utf8') + ';return AIRPORTS')();
Object.assign(AIRPORTS, {
  LYS: { name: 'Lyon-Saint Exupéry', city: 'Lyon', country: 'FR', lat: 45.7256, lon: 5.0811, tz: 'Europe/Paris', elev: 250 },
  BOD: { name: 'Bordeaux-Mérignac', city: 'Bordeaux', country: 'FR', lat: 44.8283, lon: -0.7156, tz: 'Europe/Paris', elev: 49 },
  AJA: { name: 'Ajaccio Napoléon Bonaparte', city: 'Ajaccio', country: 'FR', lat: 41.9236, lon: 8.8029, tz: 'Europe/Paris', elev: 5 },
  RAK: { name: 'Marrakech Menara', city: 'Marrakech', country: 'MA', lat: 31.6069, lon: -8.0363, tz: 'Africa/Casablanca', elev: 466 },
  HKT: { name: 'Phuket International', city: 'Phuket', country: 'TH', lat: 8.1132, lon: 98.3169, tz: 'Asia/Bangkok', elev: 25 }
});

// A fixed random sequence: the files come out the same at each run
let seed = 20261210;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
const pick = a => a[Math.floor(rnd() * a.length)];
const id = () => 'demo' + Math.floor(rnd() * 36 ** 8).toString(36).padStart(8, '0');

const rad = d => d * Math.PI / 180;
function km(a, b) {
  const A = AIRPORTS[a], B = AIRPORTS[b];
  const h = Math.sin(rad(B.lat - A.lat) / 2) ** 2 + Math.cos(rad(A.lat)) * Math.cos(rad(B.lat)) * Math.sin(rad(B.lon - A.lon) / 2) ** 2;
  return Math.round(2 * 6371 * Math.asin(Math.sqrt(h)));
}
const estMin = k => k / 820 * 60 + 17.5 * (1 - Math.exp(-k / 150));
// Local time in a time zone <-> UTC
function offsetMin(tz, utc) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(utc).map(x => [x.type, x.value]));
  return (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - utc.getTime()) / 60000;
}
function toUTC(date, time, tz) {
  const guess = new Date(`${date}T${time}:00Z`);
  return new Date(guess.getTime() - offsetMin(tz, guess) * 60000);
}
function local(utc, tz) {
  const t = new Date(utc.getTime() + offsetMin(tz, utc) * 60000).toISOString();
  return { date: t.slice(0, 10), time: t.slice(11, 16) };
}
const addMin = (hhmm, m) => { const t = (+hhmm.slice(0, 2) * 60 + +hhmm.slice(3) + m + 1440) % 1440; return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; };

// [date, from, to, airline, flight number, aircraft, scheduled departure, who ('both' or 'first'), notes, cabin]
const LEGS = [
  ['2024-02-06', 'LYS', 'AMS', 'KLM', 'KL1412', 'Embraer 190', '07:05', 'first', 'Trade fair'],
  ['2024-02-08', 'AMS', 'LYS', 'KLM', 'KL1415', 'Embraer 190', '19:40', 'first'],
  ['2024-04-13', 'LYS', 'LIS', 'TAP', 'TP473', 'Airbus A320neo', '10:15', 'both', 'First spring holiday in Lisbon'],
  ['2024-04-20', 'LIS', 'LYS', 'TAP', 'TP472', 'Airbus A320neo', '15:30', 'both'],
  ['2024-06-11', 'LYS', 'CPH', 'SAS', 'SK2786', 'Airbus A320neo', '11:20', 'first'],
  ['2024-06-13', 'CPH', 'LYS', 'SAS', 'SK2787', 'Airbus A320neo', '17:05', 'first'],
  ['2024-08-03', 'LYS', 'CDG', 'Air France', 'AF7643', 'Airbus A318', '06:30', 'both'],
  ['2024-08-03', 'CDG', 'JFK', 'Air France', 'AF006', 'Airbus A350-900', '10:30', 'both', 'First long-haul flight'],
  ['2024-08-17', 'JFK', 'CDG', 'Air France', 'AF009', 'Boeing 777-300ER', '18:40', 'both'],
  ['2024-08-18', 'CDG', 'LYS', 'Air France', 'AF7648', 'Airbus A319', '12:05', 'both'],
  ['2024-10-15', 'LYS', 'BCN', 'Vueling', 'VY1221', 'Airbus A320', '08:50', 'first'],
  ['2024-10-17', 'BCN', 'LYS', 'Vueling', 'VY1222', 'Airbus A320', '20:10', 'first'],
  ['2024-12-14', 'LYS', 'VIE', 'Austrian', 'OS416', 'Embraer 195', '13:10', 'both', 'Christmas markets'],
  ['2024-12-18', 'VIE', 'LYS', 'Austrian', 'OS415', 'Embraer 195', '10:25', 'both'],
  ['2025-02-22', 'LYS', 'FCO', 'ITA Airways', 'AZ351', 'Airbus A220-100', '09:40', 'both'],
  ['2025-03-01', 'FCO', 'LYS', 'ITA Airways', 'AZ352', 'Airbus A220-100', '17:15', 'both'],
  ['2025-05-20', 'LYS', 'LHR', 'British Airways', 'BA363', 'Airbus A320', '07:15', 'first', 'Team meeting', 'business'],
  ['2025-05-21', 'LHR', 'LYS', 'British Airways', 'BA362', 'Airbus A320', '18:35', 'first', '', 'business'],
  ['2025-07-12', 'LYS', 'IST', 'Turkish Airlines', 'TK1806', 'Airbus A321neo', '13:05', 'both'],
  ['2025-07-12', 'IST', 'NRT', 'Turkish Airlines', 'TK52', 'Boeing 777-300ER', '20:05', 'both', 'The big trip: Japan'],
  ['2025-07-30', 'NRT', 'IST', 'Turkish Airlines', 'TK53', 'Boeing 777-300ER', '21:30', 'both'],
  ['2025-07-31', 'IST', 'LYS', 'Turkish Airlines', 'TK1805', 'Airbus A321neo', '08:15', 'both'],
  ['2025-10-18', 'LYS', 'ATH', 'Aegean', 'A3619', 'Airbus A320neo', '11:45', 'both', 'Fall school break'],
  ['2025-10-25', 'ATH', 'LYS', 'Aegean', 'A3618', 'Airbus A320neo', '08:05', 'both'],
  ['2025-11-24', 'LYS', 'DUB', 'Aer Lingus', 'EI553', 'Airbus A320', '12:40', 'first'],
  ['2025-11-26', 'DUB', 'LYS', 'Aer Lingus', 'EI552', 'Airbus A320', '08:30', 'first'],
  ['2026-01-20', 'LYS', 'MUC', 'Lufthansa', 'LH1077', 'Airbus A319', '06:55', 'first'],
  ['2026-01-21', 'MUC', 'LYS', 'Lufthansa', 'LH1078', 'Airbus A319', '19:20', 'first'],
  ['2026-02-14', 'LYS', 'RAK', 'easyJet', 'U24413', 'Airbus A320neo', '10:30', 'both', 'Winter sun'],
  ['2026-02-21', 'RAK', 'LYS', 'easyJet', 'U24414', 'Airbus A320neo', '15:10', 'both'],
  ['2026-04-11', 'LYS', 'CDG', 'Air France', 'AF7641', 'Airbus A319', '06:20', 'both'],
  ['2026-04-11', 'CDG', 'YUL', 'Air France', 'AF346', 'Airbus A350-900', '13:35', 'both', 'Montreal, visiting the cousins'],
  ['2026-04-24', 'YUL', 'CDG', 'Air France', 'AF347', 'Airbus A350-900', '21:15', 'both'],
  ['2026-04-25', 'CDG', 'LYS', 'Air France', 'AF7646', 'Airbus A319', '13:50', 'both'],
  ['2026-06-05', 'LYS', 'OPO', 'easyJet', 'U24423', 'Airbus A319', '18:40', 'both', 'Weekend in Porto'],
  ['2026-06-08', 'OPO', 'LYS', 'easyJet', 'U24424', 'Airbus A319', '21:55', 'both'],
  ['2026-08-01', 'LYS', 'DXB', 'Emirates', 'EK86', 'Boeing 777-300ER', '15:05', 'both', 'Off to Thailand'],
  ['2026-08-02', 'DXB', 'BKK', 'Emirates', 'EK372', 'Airbus A380', '03:30', 'both', 'First A380!'],
  ['2026-08-06', 'BKK', 'HKT', 'Thai Airways', 'TG201', 'Airbus A320', '08:00', 'both'],
  ['2026-08-16', 'HKT', 'BKK', 'Thai Airways', 'TG206', 'Airbus A320', '12:25', 'both'],
  ['2026-08-18', 'BKK', 'DXB', 'Emirates', 'EK385', 'Airbus A380', '01:15', 'both'],
  ['2026-08-18', 'DXB', 'LYS', 'Emirates', 'EK85', 'Boeing 777-300ER', '08:45', 'both'],
  ['2026-10-06', 'LYS', 'BER', 'easyJet', 'U24851', 'Airbus A320', '07:35', 'first'],
  ['2026-10-08', 'BER', 'LYS', 'easyJet', 'U24852', 'Airbus A320', '20:20', 'first'],
  ['2026-11-01', 'LYS', 'AJA', 'Air Corsica', 'XK760', 'ATR 72-600', '09:20', 'both', 'Corsica in the fall'],
  ['2026-11-05', 'AJA', 'LYS', 'Air Corsica', 'XK761', 'ATR 72-600', '17:45', 'both']
];

const first = [], second = [];
for (const [date, from, to, airline, flightNumber, aircraftType, schedDep, who, notes = '', cabin = 'economy'] of LEGS) {
  const A = AIRPORTS[from], B = AIRPORTS[to], d = km(from, to);
  const block = Math.round(estMin(d) + 15 + rnd() * 10);              // scheduled time, gate to gate
  const delay = Math.round(rnd() < .7 ? rnd() * 15 : 15 + rnd() * 35);  // real departure after the planned one
  const sArr = local(new Date(toUTC(date, schedDep, A.tz).getTime() + block * 60000), B.tz);
  const depT = addMin(schedDep, delay);
  const arr = local(new Date(toUTC(date, depT, A.tz).getTime() + (block - 5 + Math.round(rnd() * 8)) * 60000), B.tz);
  const air = Math.round(estMin(d) + rnd() * 6 - 3);
  const row = Math.floor(8 + rnd() * 25);
  const base = {
    from, to, date, departureTime: depT, arrivalDate: arr.date !== date ? arr.date : null, arrivalTime: arr.time,
    durationMin: air, airline, flightNumber, cabinClass: cabin, registration: '', aircraftType,
    distKm: d, co2kg: null, photo: null, schedDep, schedArr: sArr.time
  };
  const seat = `${row}${pick(['A', 'B', 'C', 'D', 'E', 'F'])}`;
  first.push({ id: id(), ...base, seat: cabin === 'business' ? `${Math.floor(1 + rnd() * 4)}A` : seat, coTravelers: who === 'both' ? 'Traveler 2' : '', notes });
  if (who === 'both') second.push({ id: id(), ...base, seat: `${row}${String.fromCharCode(seat.charCodeAt(seat.length - 1) + (seat.endsWith('F') ? -1 : 1))}`, coTravelers: 'Traveler 1', notes });
}

// The first traveler's flights before 2024, without dates (counted), and a few trips he remembers flight by flight
const MEMORY = [
  { title: 'Erasmus year in Dublin', when: 'September 2004', year: 2004, sort: '2004-09', note: 'A year of studies', legs: [['BOD', 'DUB', 'Aer Lingus', 2004, 9, 'Airbus A320'], ['DUB', 'BOD', 'Aer Lingus', 2005, 6, 'Airbus A320']] },
  { title: 'Honeymoon in Bali', when: 'August 2012', year: 2012, sort: '2012-08', note: '', legs: [['CDG', 'SIN', 'Singapore Airlines', 2012, 8, 'Airbus A380'], ['SIN', 'DPS', 'Singapore Airlines', 2012, 8, 'Boeing 777-200'], ['DPS', 'SIN', 'Singapore Airlines', 2012, 8, 'Boeing 777-200'], ['SIN', 'CDG', 'Singapore Airlines', 2012, 8, 'Airbus A380']] },
  { title: 'New York', when: 'May 2013', year: 2013, sort: '2013-05', note: '', legs: [['CDG', 'JFK', 'Air France', 2013, 5, 'Boeing 777-300ER'], ['JFK', 'CDG', 'Air France', 2013, 5, 'Boeing 777-300ER']] }
];
const counts = new Map();
const addRoute = (a, b, n) => { const k = a + '-' + b; counts.set(k, (counts.get(k) || 0) + n); };
for (const t of MEMORY) for (const [a, b] of t.legs) addRoute(a, b, 1);
for (const [a, b, n] of [['BOD', 'CDG', 6], ['CDG', 'BOD', 6], ['BOD', 'LHR', 2], ['LHR', 'BOD', 2], ['LYS', 'CDG', 9], ['CDG', 'LYS', 9],
  ['LYS', 'AMS', 4], ['AMS', 'LYS', 4], ['LYS', 'LHR', 3], ['LHR', 'LYS', 3], ['LYS', 'BCN', 2], ['BCN', 'LYS', 2], ['LYS', 'FCO', 1], ['FCO', 'LYS', 1]]) addRoute(a, b, n);
const routes = [...counts].map(([k, count]) => { const [from, to] = k.split('-'); return { from, to, count, distKm: km(from, to) }; });

const used = list => Object.fromEntries([...new Set(list.flatMap(x => [x.from, x.to]))].sort().map(c => [c, AIRPORTS[c]]));
const firstDoc = {
  schema: 1,
  airports: used([...first, ...routes, { from: 'BOD', to: 'LYS' }]),
  flights: first, routes,
  memoryTrips: MEMORY.map(t => ({ title: t.title, when: t.when, year: t.year, sort: t.sort, note: t.note, legs: t.legs.map(([from, to, airline, year, month, aircraftType]) => ({ from, to, airline, year, month, aircraftType })) })),
  historyUntil: '2023-12-31',
  homes: [{ from: '2003-09-01', airport: 'BOD', note: 'Bordeaux' }, { from: '2011-09-01', airport: 'LYS', note: 'Lyon' }],
  countryStatus: {}
};
const secondDoc = { schema: 1, airports: used(second), flights: second, countryStatus: {} };
const write = (f, d) => writeFileSync(join(HERE, f), JSON.stringify(d, null, 2) + '\n');
write('traveler-1.json', firstDoc);
write('traveler-2.json', secondDoc);
write('config.json', { schema: 1, travelers: [
  { id: 'traveler-1', name: 'Traveler 1', file: 'traveler-1.json', gender: 'm' },
  { id: 'traveler-2', name: 'Traveler 2', file: 'traveler-2.json', gender: 'f' }
] });
write('album.json', { items: [], music: {}, ranks: {} });
console.log(`Traveler 1: ${first.length} dated flights, ${routes.reduce((s, r) => s + r.count, 0)} history flights; Traveler 2: ${second.length} flights`);
