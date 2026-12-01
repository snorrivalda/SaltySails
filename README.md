# SaltySails

Two offline-capable sailing web apps for **Iceland**, in one repository with a shared
engine. They run in any modern phone, tablet or laptop browser and can be installed
to the home screen as apps (PWA). There is no build step.

| App | Address | What it is |
| --- | --- | --- |
| **SaltySails** — racing & planning | `/` (saltysails.vercel.app) | Official charts, tides, weather and wave forecasts, AIS, and a **regatta planner** (courses, laylines, start line, start timer) |
| **SaltySails Play** — tactics game & teaching | `/play/` (also its own address, saltysails-play…) | The **tactics & weather simulator**: lessons, stories from Icelandic waters, your own course, and **online races** — create a room or join one from the public lobby (or with a 4-letter code / link `…/play/#ABCD`) and every sailor steers their own boat. The host's phone runs the race and sends it to the others over Supabase Realtime (channels only, nothing stored). |

Shared code: `js/sim.js` (simulator), `js/race.js` (course maths), `js/story.js`
(stories, coastlines), `js/geo.js`, `js/flow-layer.js`, `js/basemap.js` (chart
layers), `js/sim-ui.js` and `js/story-ui.js`. The game's own code is in `js/play/`
and `play/`. Courses laid in the racing app can be used in the game (same site).
The tables below describe both: the **Sim** rows are the game's *Sail* tab.

**SAR mode** (Nav → Settings, or open the app with `?sar=1`) adds the search-and-rescue
tools for rescue crews: IAMSAR search patterns, the drift/datum estimate and the
Landhelgisgæslan AIS feed. Open with `?sar=0` to turn it off again. MOB, SOS and
AIS beacon (AIS-SART/MOB/EPIRB) alarms are always on.

> ⚠️ **Not a certified navigation system.** SaltySails is a support tool. It does not
> replace official ENC/paper charts, the vessel's chartplotter/ECDIS, radar, or the
> instructions of the Icelandic Coast Guard JRCC (Landhelgisgæslan). The base chart is
> OpenStreetMap/OpenSeaMap, which is crowd-sourced and not survey-grade.

## Features

| Tab | What it does |
| --- | --- |
| **Top bar** | Live GPS position (tap to switch between DDM / DMS / DD), SOG (kn), COG (°T), GPS accuracy, night-mode toggle |
| **MOB** | One tap marks the man-overboard position, logs it with the time, vibrates, and starts navigation back to it |
| **Nav** | Bearing, distance, ETA and cross-track error (XTE) to the active mark or search-pattern waypoint. Advances to the next waypoint automatically within ~90 m |
| **Race** | Regatta planner. Boat types: **Optimist**, **ILCA (Laser)** and **29er** (each with its own upwind/downwind angles and speeds, how it copes with light and strong wind — the Optimist overpowered in a breeze, the ILCA and 29er planing downwind, the 29er sailing high and fast with its asymmetric spinnaker — and how long a tack or gybe takes), plus generic dinghy, sportboat and keelboat. **Lay a course** from the committee boat (your position, the chart centre or a tap on the chart), the wind direction, beat length, line length and laps: windward–leeward (one windward mark, or a windward gate 1s/1p, and a leeward gate 4s/4p), a simple **training course** (one top mark; the start line is also the finish, and the pin is the bottom mark on extra laps), Olympic triangle, or custom marks you tap on the chart. **Drag any mark** on the chart and everything recomputes; **move the whole course** by dragging ✥ or with *Move course* and a tap on the chart; **rotate it to a new wind** with *Rotate to wind* (uses the wind entered under Conditions) or by dragging ⟳ round the start line — the course keeps its shape and turns about the middle of the start line. New courses default to a training course with a 0.2 NM beat and a 30 m line. **Tactics**: per-leg bearing, distance, TWA, beat/reach/run, the long tack, and the leg time for your boat (dinghy / sportboat / keelboat presets or your own target angles and speeds), corrected for current; **laylines** at every windward and leeward mark (starboard green, port red), bent by the current; **start-line bias**: which end is favoured, by how many degrees, metres and boat lengths. **Conditions at the start**: wind and current from the forecast for the start time, and the tide at the nearest harbour. **Start timer**: 5 or 3 minutes with Sync to the nearest minute, vibration every minute and the last 10 s, live distance to the line, time to the line at your speed and time to burn, and an over-the-line warning. *Navigate course* follows the marks in order on the Nav tab; GPX exports marks and route. Courses are saved on the device |
| **Sim** | Tactics & local-weather simulator for teaching, on the Race-tab course (or a training course — 0.2 NM beat, 30 m line — laid in one tap). Lessons: **the start: line bias and timing** (countdown, pin-favoured line, boats starting at each end, in the middle, late and over early; sail your own boat with a GO button and live time-to-line / time-to-burn; after the gun the boats race the full course with tactics: tacking on headers, for clear air, covering the boat behind, on the layline — the leaderboard shows each boat's last move and why), **shifty offshore breeze**, **wind veering all race** (persistent shift), **more wind on one side**, **sea breeze fills in (hafgola)**, **gusts off the mountains (fallvindar)**, **puffs from clouds** (each puff fans out: backed on its right side looking upwind, veered on its left, strongest at the front — a seventh boat, *reads the puffs*, looks upwind for them and sails the lifted tack), **tide against you** (current strongest in the channel, turning mid-race), and **make your own**. The wind field (arrows coloured by strength, gusts as soft-edged, irregular dark patches and holes as pale ones, the sea-breeze front) and current are drawn on the chart. A fleet of computer boats, all with the same speed, sails one strategy each: *goes left*, *goes right*, *stays in the middle*, *plays the shifts*, *looks for more wind*, *plays the current*. Boats sail right round the marks (to port; the right-hand gate mark to starboard). **Current**: add a foul, fair or cross current to any lesson, even or stronger on one side, drawn on the course; a sixth boat, *plays the current*, heads for the side where it helps most. Each boat's trail is coloured by its speed (red slow … blue fast, scaled to the boat type, with a key in the playback bar) over a faint band in the boat's colour, so you can see where boats lost speed: tacks, holes, the lee of the land, bad air (switch it off for plain trails). A **race leaderboard on the chart** (top right; tap its heading to fold it) shows the clock, the leg, and for each boat its place, distance behind the leader along the course (then finish times and gaps), speed, tacks and 💨/🐢. Hide and show any boat on the chart with 👁 in the leaderboard (it keeps racing). Optional **wind shadow**: each boat takes wind from the boats close behind it, drawn as cones, and boats in bad air tack away for clear air. You can sail your own boat with a big TACK / GYBE button — it only changes tack when you say so (mark roundings apart), with hints when you reach or pass the layline, or tick *Tack on the laylines for me*, and you can set its tack and gybe efficiency (50% = like the computer boats; lower and the boat sails off course and slow for longer after each tack or gybe, up to about 5 minutes at 0%, shown with 🐢 in the leaderboard); the computer boats' tack and gybe efficiency can be set the same way (all of them together) — with clumsy tacks the boats that tack most lose most and its spinnaker-hoist (29er) or bear-away-and-ease time — (or the space bar), with live lifted/headed feedback. **Start**: every lesson (and online race) can begin with a 1-, 2- or 3-minute **countdown** (or go straight into the race): the computer boats line up and time their starts, and you sail your own boat into position with **↺ Left / Right ↻** (or the ← → keys) — find a gap, check the line — then press GO to sheet in for the line from where you are; over the line at the gun and you go back and start again. **Trails**: show the last 30 seconds, 2 minutes or 5 minutes of each boat's track, the whole race, or none. Your boat finds its way round land between it and the mark (the shortest way by sea round a point or an island) instead of turning away along the shore. Downwind, **Head up** and **Bear away** (or the ↑ and ↓ keys) steer your boat 5° at a time hotter or deeper than the best gybing angle, to sail into a puff or away from a hole (hotter is faster but further to sail); it goes back to the best angle on the next beat, and works in online races too. Play at ×1–×60 or skip to the finish, from a playback bar on the chart (with TACK/GO), so a lesson can be run with the panel collapsed and the chart full screen. Wind and current are drawn as animated particles, switched with the Wind and Current buttons on the chart. After the race, a debrief shows the winner and the lesson. **Inshore effects** (Auto / Off / Normal / Strong): on a small course close to land the wind is much more uneven than in open water, so the shifts and the difference across the course are made bigger, small puffs (dark) and holes (pale) drift down the course, persistent shifts come on sooner and cloud puffs are smaller than the course; where the coastline is known the shore shapes the wind too — much less wind in its lee (and gusty and shifty there), recovering a few hundred metres out, and wind bending to cross the shoreline. Auto is Strong in Skerjafjörður and Fossvogur, Normal on a short course (beat under 0.35 NM) or near other known coasts, otherwise Off. The boats that look for more wind, puffs or current look around at a distance scaled to the course. Boats round every mark a few boat lengths off, never over it. Near Reykjavík, in Breiðafjörður and along the south-west coast the lessons know the coastline: every boat, yours too, tacks or gybes off the shore and bears away along it rather than sailing over land (and you're warned if a mark is laid right by the shore). Every scenario plays out exactly the same each time, so the class can replay it with a different plan |
| **Sim → Stories** | Real passages replayed on the chart, with a simple model of the local weather that decided them: **Sólfarsvindar** (Reykjavík–Vestmannaeyjar on a sunny day: the sea breeze builds along the south coast in the afternoon and a land breeze blows off it at night — the boat along the coast beats the one on the straight line by about eleven hours) and **Reykjanesröst** (beating into the tidal race against a north-going stream with overfalls, with the tidal stream along the coast and Garðskagaröst too: stuck for hours, sometimes going backwards, while the boat that went outside Eldey sails past; later the stream turns against the wind and the röst breaks). Wind and tidal streams as animated particles, coloured by strength, with stream speeds written on the chart (Wind and Current buttons on the chart, off when you open a story) and rough water, drawn hour by hour, both boats with their tracks, a timeline to scrub, and chapter captions. Also **Breiðafjörður: among the islands** (Stykkishólmur–Flatey: wind shadows behind the islands and the ebb racing through the sounds, versus open water) and four regattas off Reykjavík: **Round Engey: the wind shadow**, **Engeyjarsund: with the tide, against the tide**, **Skerjafjörður: the hafgola fills in** (a sea-breeze front crossing the course) and **Skerjafjörður: cheating the tide** (short-tacking up the Ægisíða shore out of the stream). Island effects come from the real coastline: wind shadow downwind of land, faster streams in narrow sounds, slower near the shore, and routes that find their own way between the islands. Illustrative, not a forecast; coastlines from Landmælingar Íslands |
| **Tide** | Official Coast Guard tide tables for the 5 reference ports and 45 secondary harbours. Shows the nearest station (or any you pick) with the height now, rising or falling and how fast, spring or neap, and the next HW/LW with countdowns. The curve covers 24 h, 3 days or 7 days; touch it to read any time. Below is a 7-day HW/LW table. Times are GMT. The *Tide stations* map overlay shows live heights; tap a pin to open it |
| **Weather** | Forecast for your position, the chart centre or any mark: wind, gusts and Beaufort, waves, period and swell, current, pressure, air and sea temperature, rain and visibility. 3-hourly for 7 days in a Windguru-style colour table, plus the nearest measured buoy, coastal wind station and harbour sea level from Vegagerðin |
| **Warnings** | Official Icelandic Met Office weather warnings (yellow, orange, red). A banner appears when one covers your position or is within 10 NM. It shows what applies now and any worse warning coming. The Weather tab lists all warnings, nearest first, in English (wind also in knots) and Icelandic. The *Weather warnings (Veðurstofa)* map overlay is on by default; warnings not yet in force are dashed. The last warnings fetched are kept for offline use and marked with their age |
| **Ölduspá (Wx → Ölduspá)** | Vegagerðin's wave forecast from sjolag.is, in its own colour bands, with direction arrows and peak period. It covers the national offshore model (≈10 days, 3-hourly) and, from zoom 7, the eight high-resolution coastal models: Þorlákshöfn, Grindavík, Vestmannaeyjar, Vík, Hornafjörður, Eyjafjörður, Húsavík and Vestfirðir. Land is masked with Landmælingar's coastline, as on sjolag.is. It shares the Wx time slider; tap to read the band |
| **Wx (map)** | Windy-style layer: a colour field for wind, gusts, waves, swell or current, with animated particles for wind and current and direction arrows for waves. Includes a 7-day time slider with play and a legend. Tap the chart to read the value there |
| **AIS** | Ships from an **onboard receiver** (Signal K server, or any gateway sending NMEA `!AIVDM` over a WebSocket; works with no internet) and/or **internet AIS** (aisstream.io through the app's relay). **AIS-SART, MOB and EPIRB-AIS beacons raise an alarm**: a flashing banner with Go to / Mark, vibration and a log entry. SAR vessels (ship type 51) and SAR aircraft are highlighted and listed first. Every target shows BRG/RNG and CPA/TCPA, with an alarm for close approaches (default CPA < 0.5 NM within 12 min). Map icons are coloured by type, with 6-minute course vectors and names when zoomed in. Can use the boat's GPS from Signal K for own position |
| **Marks** | Add marks at own position, by tapping the chart, or by typing coordinates (`64 08.50N 021 56.30W`, `64°08.5'N 21°56.3'W`, `64.1416, -21.9383`, `64,1416; -21,9383`; `V` for *vestur* is accepted). The newest mark becomes the default search datum / LKP |
| **Search** *(SAR mode)* | IAMSAR patterns: **Expanding square (SS)**, **Sector search (VS)**, **Parallel track / creeping line (PS)**. Set first track, spacing, legs, radius, turn direction, and search speed. Shows total distance and time, previews the pattern on the chart, follows it leg by leg, and exports it as a GPX route for the chartplotter |
| **Drift** *(SAR mode)* | Simple datum estimate from LKP + time + leeway (downwind) + total water current. *Fill wind & current from forecast* uses the forecast's vector mean at the LKP between its time and now. Save the result as a mark, or start a search from it in one tap |
| **Log** | Track recording (GPX export, including marks) and an incident log. Each entry is stamped with the time and position; export it as `.txt` |
| **SOS** | 112 call button, VHF Ch 16 / DSC Ch 70, own position in large type, and a MAYDAY script filled in with vessel name, call sign/MMSI, POB and the current position |

Also included:
- **Night mode** (red on black) to keep dark adaptation on the bridge
- **Screen wake lock** while the app is open
- **Offline**: the app shell is precached, and every chart tile you view is cached (up to about 6,000 tiles). To prepare for a callout, pan and zoom over your area while you have signal
- A **nautical-mile scale bar** next to the metric one
- Base maps: **Sjókort (LHG)**, the official Icelandic nautical charts from Landhelgisgæslan; OSM; and Esri satellite
- Overlays: OpenSeaMap seamarks (lights, buoys, beacons), plus LHG open data: depth areas, depth contours with depth numbers in metres, the 12 NM territorial sea, the 24 NM contiguous zone, the 200 NM EEZ, and the baseline. The app remembers your layer choice
- Everything (marks, track, log, settings) is stored only on the device

## Chart sources

| Layer | Service | Notes |
| --- | --- | --- |
| Sjókort (LHG) | `https://gis.natt.is/mapcache/sjokort/web-mercator/wmst`, layer `Sjomaelingar:Sjokort_Sjomaelinga` | The same tile cache the Coast Guard's viewer uses ([atlas.lmi.is/mapview/?application=LHG](https://atlas.lmi.is/mapview/?application=LHG)) |
| Depth numbers | Precomputed from `LHG:dypislinur` (`minz`, metres) into `data/depth-labels.json` by `tools/make_depth_labels.py` | Shown with *Depth contours (LHG)*. The LHG server can't label lines itself, so the label positions are generated once and shipped with the app, which also makes them work offline. Re-run the script if LHG updates its contours |
| Depth / maritime limits | `https://gis.lmi.is/geoserver/LHG/wms`, layers `dyptarflakar`, `dypislinur`, `landhelgi_12_milur_lina`, `adlaekt_belti_24_milur_lina`, `efnahagslogsaga_lina`, `grunnlina` | Open data, no fees; terms at https://www.natt.is/en/resources/open-data |

The chart layer is a raster rendering of the paper charts. It is not an official ENC. Confirm
with Landhelgisgæslan (sjokort@lhg.is) that SaltySails may display and cache it before
relying on it operationally.

## Tides

`data/tides-2026.json` is generated from the Coast Guard's yearly tide tables PDF
([Sjávarfallatöflur 2026](https://www.lhg.is/wp-content/uploads/2025/11/Sjavarfallatoflur_2026_vefutgafa.pdf)):

- **Table I:** every high and low water at Reykjavík, Ísafjörður, Siglufjörður, Djúpivogur and Þorlákshöfn.
- **Table II:** time differences and spring/neap height differences for 45 secondary harbours. The app
  interpolates the height difference by the reference port's height, which is the standard method.
- **Between HW and LW:** the cosine curve behind the tables' Table III. Unit tests check it against both
  worked examples in the PDF.

Heights are metres above chart datum. Add them to charted depths for the depth now. The tables
assume average air pressure: about +0.1 m for every 10 hPa below 1013, and more with onshore wind.

**Each November**, when the new tables come out:

```bash
python3 -I tools/make_tides.py Sjavarfallatoflur_2027_vefutgafa.pdf 2027 data/tides-2027.json
```

Then add `data/tides-2027.json` to `TIDE_FILES` in `js/tide-ui.js` and to `SHELL_FILES` in `sw.js`.
The script refuses to write data that fails its checks: every day present, high and low water
alternating, and plausible gaps. The app warns 30 days before the loaded tables run out.

## Weather sources

| Data | Source | Notes |
| --- | --- | --- |
| Wind, gusts, pressure, temperature, rain, visibility | [Open-Meteo](https://open-meteo.com/) forecast API (best-match models: ECMWF, DWD, DMI and others) | Free without a key for non-commercial use, with attribution. A paid key is needed for commercial or organisational use |
| Waves, swell, currents, sea temperature | Open-Meteo Marine (DWD ICON-Wave, Copernicus) | Model data, not for coastal navigation on its own |
| Measured buoys, coastal wind, harbour sea level and surge | Vegagerðin via [sjolag.is](https://sjolag.is) | Vegagerðin states the measurements are open data (gagnaveita.vegagerdin.is). The sjolag.is API sends no CORS headers, so `vercel.json` proxies it at `/api/sjolag/*`, and `npm start` does the same locally |

Vegagerðin's wave forecast (*ölduspá*) is read straight from the PMTiles vector tiles that sjolag.is publishes:
`tiles/forecast/<AREA>_<run>.pmtiles`, with the current run's files listed in `tiles/style.json`. The layers are
`olduhaed` (bands), `olduhaed_lines` (contours) and `stefna_*` (Dir/Tp points). These files send no CORS headers,
so the small function `api/sjolag-pm.js` proxies them (and the land-mask tiles). It forwards Range requests and
turns off CDN caching, so byte ranges can't get mixed up, and it only fetches sjolag.is's PMTiles and style file.
and the PMTiles reader is bundled in `vendor/pmtiles-vt.js` (licences in `vendor/pmtiles-vt.LICENSES.txt`).
`Dir` is the direction the waves travel. Checked 4 Nov 2026: 12 points were 177° on average from Open-Meteo's
"from" direction. These tiles are fetched with Range requests, so they aren't stored for offline use.

Forecasts you have viewed are cached and used when offline. The Tide tab adds Vegagerðin's modelled storm surge
for the nearest harbour (within 15 NM) to the table height.

Weather warnings come from the Icelandic Met Office's CAP feed (`https://api.vedur.is/cap`, Common Alerting Protocol 1.2):
the active list (`/capbroker/active/category/met`, where 204 means none), then each full message. Updates and cancellations
replace the messages they refer to. The feed covers the land forecast regions, whose areas include the coast. Gale
warnings for the offshore fishing areas (*stormviðvörun á miðum*) are not in this feed, so check them in the Met
Office's marine forecasts. Unit tests use real messages from 14 Oct 2026 (`test/fixtures`).

Always check the Icelandic Met Office's marine forecasts and warnings (vedur.is). The app does not replace them.

## AIS sources

**Onboard (recommended at sea):** in the AIS tab, enter the WebSocket URL of the boat's receiver:

- **Signal K:** `wss://<server>:3443/signalk/v1/stream`. The app subscribes to all vessels, aircraft and aids to navigation, and can use the boat's own GPS.
- **Plain NMEA over WebSocket:** any gateway whose text frames contain `!AIVDM`/`!AIVDO` lines.

The app is served over https, so browsers only allow **wss://** connections, apart from localhost. Enable SSL on the Signal K
server and open its address in the browser once to accept its certificate.

**Internet:** aisstream.io (free account and API key; coverage depends on shore stations). Their terms don't allow
browser connections, so `api/ais.js` (a Vercel function) holds the key and relays the area around the chart view as
Server-Sent Events, limited to 60–70°N, 32–8°W. To enable it:

1. Create a free key at https://aisstream.io.
2. In Vercel: Project → Settings → Environment Variables, add `AISSTREAM_API_KEY` (Production), then redeploy.

Without the key, the relay answers 503 and the AIS tab shows "relay not configured".

To check the live feed, use `/api/ais?probe=1&bbox=s,w,n,e`, which connects for 8 s and returns a JSON summary;
`&control=1` probes the Dover Strait instead. **Measured 4 Nov 2026:** the key and relay worked, and the Dover
Strait gave a ship within 8 s, but all Icelandic waters (60–70°N, 32–8°W) gave none. aisstream.io's coverage around
Iceland is very limited, so the onboard receiver is the source to rely on.

The NMEA decoder is tested against sentences generated by [pyais](https://github.com/M0r13n/pyais), an independent reference
implementation (`test/fixtures/ais-nmea.json`). The relay is tested against a mock aisstream server.

### Landhelgisgæslan AIS (SAR mode; needs an agreement)

Landhelgisgæslan has no public AIS feed. `api/ais-lhg.js` is ready for a data-sharing agreement:

- **Feeds it reads:** NMEA 0183 `!AIVDM` over TCP, TLS or WebSocket, including TAG blocks and an optional login line.
- **Filtering:** it decodes on the server and streams only the viewed area, plus distress beacons and SAR aircraft anywhere.
- **Access code:** it refuses to run without one, and the code is checked in constant time.

It's tested against a mock TCP feed. A draft request letter in Icelandic is in
[`docs/beidni-lhg-ais.md`](docs/beidni-lhg-ais.md). Once access is granted, set these in Vercel (Production) and redeploy:

| Variable | Example | |
| --- | --- | --- |
| `LHG_AIS_URL` | `tls://ais.example.lhg.is:4001` | the feed address LHG gives you |
| `LHG_AIS_LOGIN` | `LOGIN user password` | only if the feed wants a login line |
| `LHG_RELAY_TOKEN` | a long random string | the access code you give your crews (AIS tab → Landhelgisgæslan) |

Check it with `/api/ais-lhg?token=…&probe=1`.

## Running

Any static file server works. Geolocation and service workers need **HTTPS** (or `localhost`).

```bash
npm start          # serves on http://localhost:8080 (with the /api/sjolag proxy)
```

To deploy, put the folder on any static host: GitHub Pages, Vercel, Netlify, or a
web server on the rescue station. Then open it on the device and choose
*Add to Home Screen*.

## Tests

The navigation maths (`js/geo.js`) has no dependencies and is unit-tested with Node's
built-in test runner:

```bash
npm test
```

The tests cover great-circle distance and bearing, destination point, cross-track sign,
coordinate formatting and parsing, the geometry of all three search patterns, drift
vectors, and GPX escaping.

## Project layout

```
index.html            UI markup
css/app.css           styles (day + night themes)
js/geo.js             pure navigation maths, search patterns, drift, GPX
js/race.js            regatta maths: courses, leg analysis, laylines, line bias, start timer
js/race-ui.js         Race tab and race-course map layer
js/sim.js             tactics simulator: wind/current field, boat model, strategies, lessons
js/sim-ui.js          Sim tab, simulator map layer and the playback bar
js/flow-layer.js      wind/current particles and the Wind/Current map buttons (Lessons and Stories)
js/story.js           Stories: coastline, sólfarsvindur, tidal race, passage model
js/story-ui.js        Stories player on the chart
data/sw-coast.json    simplified SW Iceland coastline (tools/make_coast.mjs)
data/coast-*.json     detailed coastlines for Breiðafjörður and Reykjavík (Engey, Skerjafjörður)
js/app.js             map, GPS, UI wiring, persistence
sw.js                 service worker (offline shell + tile cache)
manifest.webmanifest  PWA manifest
vendor/leaflet/       Leaflet 1.9.4 (BSD-2-Clause), vendored for offline use
test/geo.test.js      unit tests
```

## Ideas / roadmap

- Use Vegagerðin's own open data service (gagnaveita.vegagerdin.is) directly instead of the sjolag.is website API
- Gale warnings for the offshore fishing areas (stormviðvaranir á miðum), if the Met Office publishes them in machine-readable form
- Shared incident: sync marks, datum and assigned search areas between units
- IAMSAR leeway tables by object type, and datum lines/areas with probability of
  containment
- NMEA 0183 / Signal K input for the vessel's own GPS and heading
- Icelandic UI translation
