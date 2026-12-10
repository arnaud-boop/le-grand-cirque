# Technical guide

This guide describes the code and the data, for you or for the assistant (Claude
or another one) that you connect to this repository. The setup steps are in the
[README](../README.md).

## 1. In short

- **A static site**: `index.html` (structure and style), `app.js` (all the
  logic, JavaScript with no framework and no build step), `airports.js`, `world.js`,
  and the libraries copied into `lib/`. Hosted for free by GitHub Pages.
- **The data** lives in **your own private GitHub repository**: one JSON file
  per traveler, an album, photos. The site reads and writes them with an access
  key pasted once on each device. Nothing is sent anywhere else.
- **One logbook per traveler**, as many as you want, listed in `config.json`
  (section 5). The button at the top switches logbook.
- The site installs like an app on a phone and opens offline.

## 2. What runs by itself

Nothing to do for:

- the achievements, the levels, the rank, the stats, the Fun facts: everything is
  computed again at each load, from the data;
- **the change from one year to the next**:
  - the recap of the current year appears on December 1 (`recapYears()`);
  - the album (📷 Photos button) opens all year on the current year, from
    its first trip: photos are added after each trip, and the recap stays a
    surprise until December. The year buttons at the top of the album let you
    complete an earlier year (`albumYears()`);
  - the recaps of past years stay available under "Previous recaps";
  - **from January 15**, the recap of the past year is frozen: the first time
    each logbook is opened after this date, the site saves all its numbers and
    texts in `recaps/<year>-<logbook>.json`. After that, this recap, its video and
    its book no longer change, whatever happens to the code or the data; only the
    photos still come from the album;
  - the "years in a row", the decades, the estimated dates of the ranks and
    "And in 2027?" move forward with today's date;
- the update of phones: at each visit, the page compares its version with
  `version.txt` and reloads if a new version exists.

## 3. What to do from time to time

| When | What | Why |
|---|---|---|
| At each code change | Change the version number in both places (`index.html`, `app-version` tag, and `version.txt`), run the test (section 9), then publish | Otherwise phones keep the old version |
| In December, each year | Open the recap of the year in each logbook | The rank shown in a recap is saved when you open it during the year (`album.ranks`) |
| After January 15, each year | Open each logbook once: the recap of the past year is frozen. Then export the video and the book, and keep them with your backups | The recap will not change anymore; an MP4 and a PDF will still open in 20 years |
| To redo a frozen recap | Delete its file `recaps/<year>-<logbook>.json` in the data repository, then open the logbook again | The recap is computed again and frozen again |
| From time to time | Menu ☰, "Full backup (ZIP)", to keep outside GitHub | A copy of everything, readable without the site |
| If a device is lost | Delete its access key on GitHub (Settings > Developer settings > Personal access tokens), create a new one, paste it on the other devices | The key opens your data repository |

## 4. The two repositories

### Site repository (this repository, public)

| File | Role |
|---|---|
| `index.html` | Page structure, all the style (CSS), the loader that adds the version to the files and checks `version.txt` |
| `app.js` | All the logic (plain JavaScript) |
| `airports.js` | 184 built-in airports (the others come from the data file or from OurAirports) |
| `world.js` | Country outlines (Natural Earth, public domain), for the small maps |
| `version.txt` | Version number, the same as in `index.html` |
| `icon*.svg`, `icon*.png`, `apple-touch-icon.png` | The logo, for the browser tab and the phone home screen |
| `manifest.webmanifest`, `sw.js` | The installable app: its description and its offline start (section 7) |
| `demo/` | The demo mode: two made-up sample logbooks (`config.json`, `traveler-1.json`, `traveler-2.json`), and `fabriquer.mjs` that builds them |
| `lib/` | Local copies of the libraries and fonts, with their versions and licenses (`lib/README.md`) |
| `tests/verifier.mjs` | Automatic test (section 9) |
| `tests/donnees.mjs` | Check of the data format, run by the test or on its own |
| `tests/fake_github.py` | The test server: serves the site and imitates GitHub with a data folder |

**Nothing private must go into this repository**: no data, no photos, no key.

### Data repository (yours, private)

| Path | Content |
|---|---|
| `config.json` | The list of travelers (section 5), created at the first launch |
| `<id>.json` | One logbook per traveler (format in section 5) |
| `album.json` | Photos, videos and music of the recaps, shared by all logbooks |
| `photos/` | Photos of flights and aircraft; `photos/album/`: photos of the recaps |
| `videos/`, `music/` | Short videos and music of the recaps |
| `traces/` | Real paths of the flights (Flightradar24) |
| `recaps/` | Recaps frozen on January 15 of the next year |

## 5. Data format

The files are readable JSON. The code that reads them is in `app.js`, section
"DATA FORMAT" (`normalizeFlight`, `applyDoc`); the code that writes them is
`buildDoc()`. An unknown field is ignored when reading.

### The travelers (`config.json`)

`{ "schema": 1, "travelers": [ { "id", "name", "file", "gender", "aka" } ] }`, in
the order of the button at the top (the first one opens by default).

| Key | Content |
|---|---|
| `id` | Short identifier (lowercase letters, digits, hyphens): in the address (`#elodie/passport`), the album (`carnet`, `pick`, `role`, `music`, `ranks`) and the frozen recaps (`2026-elodie.json`). **Never change it** once data has been entered |
| `name` | The first name shown |
| `file` | The logbook file (`elodie.json`…) |
| `gender` | `f` or `m`: kept by the code for gendered words (the French version used it for the ranks and the recap profile); in English the words are the same for everyone |
| `aka` | How the others name this traveler in their "traveled with" lists (a nickname); the first name by default |

The views of a logbook have these addresses: `#<id>/passport`, `#<id>/map`,
`#<id>/journal`, `#<id>/flights`, `#<id>/stats`, `#<id>/fun`,
`#<id>/achievements`.

**First launch**: if the data repository has no `config.json` yet, the site
asks "Who travels?" (number of travelers, first names, he or she, name in the
other logbooks), then creates `config.json` and an empty logbook for each person
(`elodie.json`…). **Later**: menu ☰, "Travelers…", to change a first name or
add a traveler. The site never removes or deletes a logbook: to remove someone,
edit `config.json` by hand.

Code: `setTravelers()`, `loadTravelers()`, `renderWho()`, `openTravelers()`,
`tvSave()`, `firstLaunch()`.

### A logbook (`<id>.json`)

| Key | Content |
|---|---|
| `schema` | Always `1` |
| `airports` | `{ code: { name, city (in English), country (2-letter ISO code), lat, lon, tz, elev } }`: the airports used, so the logbook never depends on a download |
| `flights` | The dated flights (table below) |
| `routes` | History without dates (optional): `{ from, to, count, distKm, ab, abEst, airline, airlineEst, airlineMix, known }` |
| `airlines`, `airportAirlines` | Airlines of the history, and airlines taken at each airport |
| `memoryTrips` | Remembered trips: `{ title, when, year, sort, note, legs: [{ from, to, airline, year, month, date, registration, aircraftType, historic, connection }], dated: [{ id, at }] }`. `dated`: dated flights of the logbook placed in this trip (`at`: their place among the routes); a trip can have only dated flights |
| `historyUntil` | Date until which the history is complete |
| `homes` | Homes: `[{ from (date), airport, note }]`, from oldest to newest |
| `countryStatus` | Countries with a forced status: `visited`, `stopover` (stopover only) or `land` (visited without a plane) |
| `aircraftPhotos` | Personal aircraft photos: `{ registration: [paths in photos/] }` |
| `milestones` | Milestones noted by hand (for example the 100th flight): `[{ n, id }]` |

**A flight** (`flights[]`):

| Field | Content |
|---|---|
| `id` | Unique identifier (letters and digits) |
| `from`, `to` | IATA codes (3 letters), or ICAO (4) for an airfield with no IATA code. Both can be the same (local flight, flying club) |
| `date`, `departureTime`, `arrivalDate`, `arrivalTime` | Date YYYY-MM-DD and local times HH:MM |
| `schedDep`, `schedArr` | Scheduled times, local |
| `durationMin`, `distKm`, `co2kg` | Duration in minutes, distance, estimated CO₂ |
| `airline`, `flightNumber`, `cabinClass` | Airline, flight number, class (`economy`, `premium`, `business`, `first`) |
| `registration`, `aircraftType` | Registration and aircraft type |
| `seat`, `coTravelers`, `notes` | Seat, traveled with (separated by commas), notes |
| `photo` | Path of a photo in `photos/` |
| `real` | Real Flightradar24 data: `{ offBlock, takeoff, landing, onBlock (UTC), km, maxAltFt, fr24, track }` |
| `historic` | Text for a flight that made history (rare) |

### The album (`album.json`)

`{ items: [...], music: { <id>: … }, ranks: { "2026": { <id>: … } } }` (the `<id>` keys are the traveler identifiers)

- an item: `{ id, path, kind (photo or video), type, w, h, dur, carnet, added, order, trip: { start, end, keys }, pick: { <id> }, role: { <id> } }`;
- `trip.keys`: the flights of the trip (`date|from|to`); a photo appears in the other logbook when it has one of these flights;
- `pick`: `false` if the item is removed from the recap of this logbook; `role`: `intro` or `outro` (background of the opening or closing screen);
- `music`: `{ path, name, type }` per logbook; `ranks`: the end-of-year rank kept for each recap;
- `removed`: identifiers of removed items, kept so that two devices do not bring back a deleted photo.

### A frozen recap (`recaps/<year>-<logbook>.json`)

All the values of the recap, as simple data: `frozen` (date), `Y`, `carnet`,
`who`, `rank`, `rankName`, `n`, `km`, `mins`, `home`, `countries`, `dests`,
`destCodes`, `newCountries`, `newAirports`, `newAirlines`, `newTypes`, `airlines`,
`types`, `people`, `trips`, `profile`, `earned`, `compare`, `records`, `next`,
`flights` (the flights of the year, reduced to the useful fields, with their duration) and
`longest`. Code: `recapSnapshot()`, `recapFromSnapshot()`, `recapFreezeDue()`.

### In the browser (`localStorage`)

`carnet_config` (repository and key of this device), `carnet_current` (last logbook
opened), `carnet_travelers` (copy of `config.json`), `carnet_cache_<id>` (copy
of each logbook for an instant and offline display), `carnet_theme`, `carnet_mystery_reveal`,
`carnet_mystery_seen`. Nothing that cannot be replaced: everything is rebuilt from GitHub.

## 6. Reference lists written in the code

They are in `app.js` and will get old. Each one is a simple array to edit.

| Constant | Content | To check |
|---|---|---|
| `AIRLINE_INFO` | Country and alliance of each airline, with the dates of joining and leaving (SAS: Star Alliance, then SkyTeam from 1 September 2024) | When an airline changes alliance |
| `FLAG_CARRIER` | Flag carrier of each country | Rarely |
| `GIANT_AIRPORTS` | The 10 largest airports (ACI 2024 ranking) | Each year, if you want to follow the ranking |
| `CAPITAL_OF` | Capital of each country | Rarely |
| `AC_RETIRING`, `AC_RANGES`, `AC_FOUR`, `AC_PROP`, `AC_LIGHT` | Aircraft families, aircraft being retired | When an aircraft type disappears |
| `PG_FAMILIES`, `PG_RANKS`, `MEDALS` | Thresholds of the levels and ranks, medals | Only if you want to change the rules |
| `PG_MYSTERY` | The mystery achievements, encoded | **Never reveal their conditions** (not in the site, not in a message, not in a commit) |
| `EXT_ELEV` | Highest and lowest airports in the world | Rarely |

## 7. External services, and what to do if they disappear

| Service | Used for | If it breaks | Replacement |
|---|---|---|---|
| **GitHub** (API and Pages) | Hosting the site, storing the data | The site no longer works | The site is static: any page host (Netlify, Cloudflare Pages, a web server). The data is files: you would need to adapt the functions `ghFetch`, `readDataFile`, `putFile` (section "GITHUB STORE") to another storage |
| Libraries: MapLibre (map), Chart.js (charts), SheetJS (Excel), JSZip (ZIP), ZXing (boarding passes), html-to-image, mp4-muxer, jsPDF (video and book), and the fonts | **Copied into `lib/`**: the site no longer fetches them from the Internet | Nothing breaks if their servers disappear | For a new version: replace the file in `lib/` and run the test |
| adsbdb.com | Route from a flight number; aircraft type from the registration | Manual entry | Another flight data service, or nothing |
| Planespotters, Wikimedia Commons, Wikidata | Aircraft photos in the details of a flight | No photo, or yours | Nothing required |
| timeapi.io | Time zone of an unknown airport | Duration to enter by hand | Another service, or the time zone entered in `airports` |
| OurAirports (GitHub) | World list of airports, for a missing airport | Airport to add by hand | Local copy of the CSV file |

The libraries are at a precise version, copied into `lib/`: a new version
cannot break the site unless someone chose it. The only services that are
required are GitHub and the access key; the others in this table are
for comfort.


### The installed app

The site installs like an app: on Android, in Chrome, open the site, then
menu ⋮ and "Install app" (or "Add to Home screen"). It then has its icon,
opens full screen and appears in the list of apps. It is not a Play Store app:
nothing to publish, nothing to pay, and updates arrive by themselves, as for the
site.

- `manifest.webmanifest`: name, icons, colors, full screen.
- `sw.js`: the offline start. It always tries the network first (the up-to-date
  code arrives as before); with no network, or after 8 seconds with no answer, it
  serves the last copy of the site files. The logbooks come from the copy that
  the site already keeps in the browser. It keeps nothing from GitHub or from
  the other services.
- If the installed app behaves badly: changing the `CACHE` name in `sw.js` (for
  example `grand-cirque-2`) deletes its copy at the next launch. As a last
  resort, on the phone: uninstall the app, then install it again from Chrome.


### The demo mode (`?demo=1`)

The address of the site followed by `?demo=1` opens two made-up sample logbooks
("Traveler 1" and "Traveler 2"), with no key. Everything works (add a flight, the
recap, the video, the book), but **nothing is saved**:
- `ghFetch` never contacts GitHub: it reads the files of `demo/` on the site,
  and keeps the changes in the page (`demoFetch`); they disappear when you
  leave it;
- the browser storage is replaced, for the site keys (`carnet_…`), by the
  page's own storage: the demo never reads or changes the real logbooks, the key
  or the device settings (except the light or dark theme);
- the mystery achievements do not appear, since anyone can open the demo;
- the menu has neither "Disconnect" nor "Travelers…".

To change the sample logbooks: edit `demo/fabriquer.mjs` (flights, trips,
history), then run `node demo/fabriquer.mjs`. The test checks their format.
Everything in them is made up: put no real data there, the site repository may
be public.

## 8. Code architecture (`app.js`)

The file is split into sections, each one announced by a large comment banner
(`// ═══`). In order: STATE (global state), UTILITIES,
DATA FORMAT, GITHUB STORE (reading and writing files, the `queue`,
`commitChange`), VIEWS (`showView`, `renderAll`), PASSPORT, STAT POPUPS,
FLIGHTS TABLE, FLIGHT DETAIL, MAP, JOURNAL, FUN FACTS, PROGRESSION (levels,
rank, achievements, celebrations), YEARLY RECAP (recap, album, video, book),
ANALYTICS, ADD / EDIT (form), airport and aircraft search,
EXPORT / IMPORT, START.

Principles:

- **one single source of truth** per logbook: the JSON file. After each
  change, the whole file is written again on GitHub (one commit per
  change, visible in the history of the data repository);
- everything that is shown is **computed again** from the data (`progression()`,
  `recapData()`, `countryInfo()`), nothing is stored twice, except the
  end-of-year rank of the recaps;
- the texts address the user as "you", in an informal and plain tone;
- dates and numbers follow the settings of the device (`formatDate()`,
  `fmtInt()`).

## 9. Testing

The test checks that the two version numbers are the same, that the code
reads with no error, and that the data follows its format (below), then opens
the two logbooks in a hidden Chrome with a copy of the data (the real data is
never changed): all the tabs, the rank, the album, the whole recap, the film
mode, and the making of a short video and three pages of the book. It fails at
the smallest JavaScript error.

```bash
node tests/verifier.mjs
```

To check that the site depends on no public server for libraries or fonts,
the same test with these servers blocked:

```bash
SANS_CDN=1 node tests/verifier.mjs
```

**The data format** (`tests/donnees.mjs`): each field of section 5, the dates,
the times, the airport codes, the identifiers (unique, and those that the
milestones and the remembered trips refer to exist), the files referred to
(photos, paths, videos, music) present in the repository, the album and the
frozen recaps. It also refuses any private field (booking, ticket, loyalty,
passport, price, phone, address) and any text that looks like a ticket number.
It only reads, and can run on its own, for example after an import or a change
by hand to the JSON files:

```bash
node tests/donnees.mjs
```

You need Node 22 or newer, Google Chrome and Python 3. With no argument, the
test uses the sample logbooks in `demo/`; to test your own data, give the
folder of a copy of your data repository:
`node tests/verifier.mjs /path/to/the/copy`.

To try the site by hand with a copy of the data:

```bash
python3 tests/fake_github.py . /path/to/a/copy/of/the/data 8765
```

then open http://localhost:8765, and in the browser console, save a test
configuration (`localStorage.carnet_config` with `owner: 'test'`,
`repo: 'data'`, `token: 'test-token'`) and redirect the calls to
`https://api.github.com` to `/__gh`.

## 10. Publishing a version

1. Change the code, change the version in both places, run the test.
2. Commit in your site repository, then **Push**.
3. GitHub Pages publishes in one or two minutes. Check the online version:
   the source code of the page contains `<meta name="app-version" content="…">`.
4. If the data format changes, publish **the site first**, then the data.

## 11. Backing up and restoring

- **From the site**: menu ☰, "Full backup (ZIP)": the logbooks,
  the album, all the photos, the videos, the music, the paths, the frozen
  recaps, and a copy readable in Excel.
- **One logbook only**: menu, "Export" (JSON or Excel).
- **On GitHub**: page of the data repository, "Code" then "Download ZIP".
  The Git history also lets you go back to any version of a
  file.
- **Restoring**: put the files back in the data repository. The site reads
  everything again at the next load.
