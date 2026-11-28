# SveaFlow

Plan an industrial site from the globe down to a single workstation, watch a working day run through it, and see where space, flow and safety break down before anything is built.

![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-20232A?logo=react&logoColor=61DAFB)
![Three.js](https://img.shields.io/badge/Three.js-000000?logo=threedotjs&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-646CFF?logo=vite&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)

**Live demo:** https://sveaflow.vercel.app

![A compound of five buildings with material flows running between them](docs/screenshot.png)

| Inside a building | Blueprint lens |
| --- | --- |
| ![The machining workshop in 3D](docs/hall.png) | ![The same workshop under the Blueprint lens](docs/blueprint.png) |

## Features

- **One model from world to room.** A project is a world containing sites, each site holds buildings, and each building holds rooms and equipment. Because every level reads the same document, an edit made in a hall is already present in the site view, the analysis and every export.
- **Real places.** A site sits at a latitude and longitude. The compound is laid over a label-free OpenStreetMap base at true scale, so street names never compete with the plan, and the world level is a globe drawn from Natural Earth outlines. The camera flies in when a project opens.
- **Environment.** A sun clock moves the light through the day and the year for the site's position. A wind compass shows the prevailing wind, each gate is rated for cold-wind exposure, and each roof gets an annual solar yield estimate. Climate figures come from five years of observed weather, with a projection that shifts them for a warmer future.
- **Navigate by scale.** Scrolling past the zoom limit steps through World, Site, Building and Room, and an altitude rail on the right edge shows where you are on that ladder. Jump (Ctrl+P) searches every building, room and command, previews a place while you hover it and returns the camera on Esc. Alt+Left and Alt+Right move back and forward through places you visited. Front and Side views give flat elevations of the active building.
- **Lenses.** Normal, Status, Flow, Safety and Blueprint recolour the floor and equipment through a scan wipe. Status marks every item, corridor and hall as ready, tight or blocked. Flow shows how busy each part of the floor is, Safety shows distance from the nearest door or exit, and Blueprint redraws the building as a line plan. A lens appears only when the building has the data it needs, so Flow requires a route and Safety requires a door or exit.
- **Day simulation.** The Day button opens a reel that starts a deterministic working day with shifts, breaks, deliveries and shift changes, and the reel scrubs it on a 24 hour track. Work-in-progress crates pile up at stations, a halo under each station turns green, amber or red as it flows, backs up or overflows, floors and roads wear where traffic runs, and a ripple marks the places where vehicles and people come within 3 m of each other. Robots swing and operators walk, reach and work in time with the day. Demand can be raised to two or three times normal.
- **Hands-on placement.** Pick an item from the searchable Library and a ghost follows the cursor with a live valid or invalid footprint. Keys 1 to 9 take recently placed items back in hand, the wheel turns the held item, and a right-click cancels or removes it. Items snap onto the surface beneath them, so a vise sits on a bench and travels with it, and the elevation can be set by hand.
- **Edit the selection.** A radial menu on a selection offers Rotate, Duplicate, Swap, Lock, Line up, Group and Delete, and previews each change before it is applied. The Inspector sets name, tag, size, colour, label and elevation.
- **Building editor.** Resize an outer wall by dragging its handle, click a wall to add a door or a gate, and drag across the floor to paint a room. Growing the north or west side keeps the contents and the building's place on the site where they were.
- **Routes and processes.** The Flow panel edits vehicle and people routes on the site and process flows inside a building. Each flow lists its stops, mover, trips per day and colour, shows whether its path is clear, long or blocked, and reorders by drag. Routes are found around obstacles, vehicles and operators move along them, and each station shows its load against the shift.
- **Live checks.** Overlaps, items outside the hall, keep-out zones, clearance envelopes and corridor width update while you drag, and a layout score from 0 to 100 expands into the checks behind it. The Area tool shares the Measure button and reports the size of any polygon you draw.
- **Notes.** The Note tool pins a comment to a point in the building. A list collects the notes of the active building and lets you resolve them.
- **History.** H opens a timeline of recent edits with a small plan preview, so you can step to any earlier state and back.
- **Jig focus.** Double-click an assembly jig, or press F2, to frame the work around it. The panel shows the crew within reach, the tool cart, the live station state and whether the cycle fits the takt time.
- **Site insights.** A drawer turns the layout into plain figures such as the distance vehicles drive each year, the walking distance of staff, vehicle emissions, route crossings, daylight and roof solar yield. Each card states its assumptions and is left out when its inputs are missing.
- **Fresh start on every visit.** Each visit opens on the start screen with default settings, so nobody inherits an earlier session. Pick a preset, open the sample compound, watch the tour or draw a blank hall. In the workspace the project menu holds **Select Presets…**, and on first look a small hint arrow points to it. The arrow never blocks anything and leaves when the menu opens, on its close button or after 12 seconds.
- **First-run hints.** A few one-time hints appear beside the cursor the first time they are useful and go away on the next action.
- **Weather and map.** The site sits on a label-free map at true scale. A weather chip rates live conditions at the site as Ready, Tight or Blocked for outdoor work such as towing, forklift and truck traffic and yard lifts. The numbers behind the rating open on demand and refresh every 15 minutes while the site is on screen.
- **Walk mode.** Walk through a building at eye height with WASD or the arrow keys, hold Shift to move faster and press Esc to leave. Walking through a door carries you from the site into the building without a camera cut.
- **Tour.** Present > Auto tour, or Watch tour on the start screen, plays a scripted tour: the site, a sun sweep, moving flows, the inside of a hall, the Blueprint lens, the day reel, jig focus, an operator walk and back out. Present can also play a story made from moments you saved.
- **Versions.** Save a named version of one building or of the whole site. Each version lists what moved, was added or removed and how flow, routes, conflicts and space compare with now. Restore applies it as a single undo step, and Morph first glides the buildings from where they stand to the saved layout.
- **Pilot assistant.** Hold V and speak to the pilot, a small companion in the corner of the stage. With continuous listening on, starting a sentence with "Pilot" works too. He answers with a short spoken reply and captions, and acts on the layout. One request can place several items at once ("put three workbenches along the north wall"), and he can move, rotate, align, lock or swap equipment, edit zones, the hall, flows and notes, and switch views, lenses or the day reel. Words like "this" and "there" refer to what you have selected or are pointing at. Each request lands as a single undo step, so Ctrl+Z (or "undo that") takes back everything one request did.
- **Ask.** The command bar (/ or Ctrl+K) shares the pilot's brain. A typed request gets the same understanding and the same actions, and the reply is shown without being spoken. The app's own parser handles simple commands at once, and anything it cannot read goes to the brain. Inside a building it places and arranges equipment, and on the site it places buildings, roads, gates and parking and adds routes between them. Every site proposal is routed before it is offered, and none may make a route worse than it is today.
- **Scene ontology.** Every object type carries a role (machining, storage, logistics, safety and so on), what it is for and where it belongs: against a wall, beside its partner machine, clear of doors and corridors. The pilot reads a compact description of the scene built from these rules and asks the same rules for legal, ranked positions, so a placement respects clearances and keep-out zones before it is applied.
- **Real CAD.** Five STEP models ship with measured footprints, other equipment is drawn from procedural models, and your own STEP, IGES, GLB, glTF, STL or OBJ files become placeable assets that stay in the browser between sessions.
- **VR walkthrough.** On a device with a headset, a button starts an immersive WebXR walkthrough of the building or site. The button is hidden when no headset is available.
- **Share and export.** Copy a link that reopens the same building and view, or export a plan PDF, site plan PDF, plan image, 3D model, STEP model, equipment list or project file. Every visit starts fresh at the intro; save a project file to keep your work.

## Illustrative presets

Presets are complete, unbranded sample sites meant for exploring the product. They are illustrative and do not describe any real facility.

| Preset | Idea |
| --- | --- |
| Machine shop | Measured from the drawing |
| Composite plant | Layup, autoclave, ultrasonic scan |
| Assembly campus | Section build, takt line, paint |
| Airfield | Runway, hangars, engine-run pen |
| MRO hangar | Three bays: strip, inspect, return |

Start building opens a sample compound of five buildings (machining workshop, aircraft assembly hall, warehouse, paint shop and office) with its site flows. Building templates cover an assembly hall, machining workshop, warehouse, paint and surface shop, office and an empty hall, and the building editor resizes any hall between 6 and 600 m.

## Real CAD models

Each footprint is the bounding box measured from the STEP geometry, and each mesh is simplified for the browser.

| Model | W x D x H (mm) | Triangles |
| --- | --- | --- |
| Assembly workbench | 1829 x 1030 x 1104 | 5,584 |
| Bench vise | 104 x 188 x 59 | 6,954 |
| CNC machining centre VCS-530-C | 4624 x 2788 x 2925 | 26,030 |
| Small 6-axis robot (IRB 120) | 578 x 219 x 700 | 48,060 |
| Welding workbench | 1349 x 862 x 841 | 45,488 (reduced from 143,316) |

`scripts/convert-step.mjs` converts STEP files to GLB ahead of time. It tessellates the B-rep with the OpenCascade WASM build in occt-import-js, converts millimetres to metres, merges near-identical colours into shared materials and simplifies the mesh. The measured box becomes the asset footprint and carries CAD provenance. In the app, Import CAD runs the same kind of conversion for STEP and IGES in a worker so a large file never blocks the interface, and the converted model is stored in IndexedDB so it is still there after a reload.

Every dimension carries a provenance badge, so you can tell how far to trust it. Drawing is measured from an imported drawing, CAD is the bounding box of a converted model, Catalog is a nominal size and Estimate is a placeholder awaiting a measurement.

## How it works

Every view reads one project document measured in metres. Plan coordinates run east and south, and an item's position is the centre of its footprint. Because nothing keeps a private copy of the geometry, a move in one view is the same move everywhere.

```mermaid
flowchart LR
  D[Drawing or STEP import] --> M[(Project: world, site, building, room)]
  M --> V[Site / Plan / 3D / Walk views]
  M --> A[Analysis: status, routes, score]
  M --> T[Day simulation]
  E[Place, sun, wind, climate] --> V
  M --> S[Assistant and planners]
  S -->|validated proposal| M
  M --> X[Exports and share links]
  M --> P[Project file]
```

Material flow is routed with A* on a 0.1 m grid. Obstacles are inflated by half a cart width (0.35 m), so a route that exists on the grid is one a cart can physically drive. The corridor check compares the narrowest free width along a corridor with the zone's required minimum, which is 1.9 m for the sample workshop.

The day simulation is a discrete-event model that draws no random numbers, so the same project and scenario always produce the same day. Vehicles run their trips evenly through the working minutes, and people arrive in a bunch before each shift and leave after it. Station load is minutes of work per day against a 450 minute shift.

Gate exposure counts the share of all hours in a year below 5 degrees C with wind of at least 5 m/s blowing at the facade, from within 45 degrees of the way it faces. Under 2% is sheltered, 2 to 5% is exposed and over 5% is blasted. Roof yield assumes 60% of the roof is usable, 21% module efficiency and an 80% performance ratio. Sun position follows the NOAA solar equations, which are accurate far beyond what a site view can show.

### The pilot

```mermaid
flowchart LR
  K["Hold V, or say Pilot ..."] --> STT[Realtime speech-to-text]
  A[Ask box] --> R{Router}
  STT --> R
  R -->|known command| L[Local parser]
  R -->|anything else| B["/api/jarvis/brain"]
  O[Scene ontology] --> B
  B -->|streamed tool calls| X[Executor]
  L --> X
  O --> X
  X -->|one undo step| M[(Project)]
  B --> T["/api/jarvis/tts"] --> P[Spoken reply and captions]
```

A finished utterance goes to the app's own parsers first, so navigation and simple edits respond at once without the network. Anything else goes to `POST /api/jarvis/brain`, which sends the request with a budgeted text summary of the scene to Claude and streams tool calls back as server-sent events. A backup model on Nebius Token Factory takes over when Claude is missing, failing or slow. The executor in the browser applies the tool calls through the same actions as the interface, checks placements against the scene ontology and folds the whole request into one undo step. Speech-to-text runs over a WebSocket to ElevenLabs with a single-use token from `GET /api/jarvis/stt-token`, and the spoken reply streams from `POST /api/jarvis/tts` as MP3 that starts playing as it arrives. `GET /api/jarvis/status` tells the app which of these are available. API keys stay on the server, and without them the pilot keeps working on the local parser and the browser's own speech.

The server keeps a daily spend cap for the brain and a daily character cap for speech, rate-limits each caller, refuses brain calls from other sites and can be switched off with one variable.

### Planners

The assistant parses a request locally, searches candidate placements and checks each one against the hard constraints. In a building it searches positions for equipment. On the site it searches building positions on a 2 m grid in four rotations, keeps 4 m between buildings and off roads, runways and fences, and routes the best candidates for real. Because the planner verifies every proposal against the model, an accepted change never violates a hard constraint, and when nothing satisfies a request it names the constraint that blocks it. Interpretation sits behind the interface in `src/ai/provider.ts`, so a hosted language model can replace the local parser while validation stays local.

## Keyboard shortcuts

Shortcuts apply whenever focus is outside a text field.

| Key | Action |
| --- | --- |
| Tab (Shift+Tab) | Cycle Site, Plan, 3D and Walk views |
| Ctrl+P | Jump to any place or command |
| Alt+Left / Alt+Right | Back and forward through visited places |
| L | Next lens |
| F | Toggle material flow |
| X | Toggle clearance view |
| 1 to 9 | Take a recently placed item in hand |
| Wheel | Rotate the held item |
| Right-click | Cancel or remove the held item |
| V (tap) / M / N | Select, Measure (click again for Area) and Note tools |
| V (hold) | Talk to the pilot |
| H | Open the history timeline |
| F2 | Focus the work around the selected jig |
| R, Q / E | Rotate selection or held item by 90 degrees (Shift for 15) |
| B | Enter the pointed building, or return to the site |
| Enter | Enter the hovered or selected building in site view |
| Ctrl+D | Duplicate selection |
| G | Group selection (Shift+G ungroups) |
| Delete | Remove selection |
| Arrow keys | Nudge selection by 0.1 m (Shift for 0.5 m) |
| Ctrl+A | Select all |
| Ctrl+Z / Ctrl+Y | Undo and redo (Ctrl+Shift+Z also redoes) |
| / or Ctrl+K | Open Ask |
| WASD / arrows, Shift | Move in walk mode, Shift to go faster |
| Esc | Cancel placement and clear selection, or leave walk mode |

Example requests for Ask or the pilot are "put the band saw next to the pillar drill", "add a tool cabinet beside the CNC mill", "place four pallet racks along the east wall", "move this to the assembly zone" and "undo that".

## Imports and exports

| Format | Direction | Notes |
| --- | --- | --- |
| Project file (JSON) | Import and export | Full model including versions and flows |
| Share link | Export and open | The compressed project in the URL, reopening the same view |
| PDF or PNG drawing | Import | Calibrated underlay, automatic scale for vector PDFs |
| STEP, IGES, GLB, glTF, STL, OBJ | Import (up to 60 MB) | STEP and IGES are read in a background worker and kept in IndexedDB |
| Plan PDF, site plan PDF, plan SVG and image | Export | Presentation output |
| 3D model (GLB) | Export | Presentation output |
| STEP model | Export | Building or whole site as solids, checked by reading the file back with OpenCascade |
| Equipment list (CSV) | Export | Presentation output |

Vector PDFs are analysed for walls and dimension text so the scale is set automatically, and a calibration tool corrects it by hand for raster drawings.

## Tech stack

- React 19 and TypeScript
- Three.js with React Three Fiber and drei
- Zustand and Immer for state and undoable edits
- Vite for the dev server and build
- occt-import-js (OpenCascade WASM) for STEP and IGES conversion
- @react-three/xr for the WebXR walkthrough
- pdf.js for reading drawings and jsPDF for plan export
- idb-keyval for local persistence and lz-string for share links
- Vitest and Playwright for tests
- Vercel serverless functions for the pilot's API
- Integrations: Claude (Anthropic API) as the pilot's brain, Nebius Token Factory as its backup, ElevenLabs for realtime speech-to-text and text-to-speech, Open-Meteo for weather, OpenStreetMap and Esri for the map

## Getting started

Node 20 or newer is required.

```bash
npm install
npm run dev          # start the dev server
npm run build        # production build into dist/
npm test             # unit tests
npx playwright test  # end-to-end tests
```

Static checks run with `npm run typecheck` and `npm run lint`. The end-to-end tests expect the app on `http://127.0.0.1:5197`, which Playwright starts on its own.

### Environment variables

The planner needs no configuration. The pilot's brain and server voice need API keys, which are read only on the server. Copy the example file and fill in what you have:

```bash
cp .env.example .env.local
```

| Variable | Needed for | Default |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | The pilot's brain (Claude) | none |
| `NEBIUS_API_KEY` | Backup brain when Claude is missing, failing or slow | none |
| `NEBIUS_BASE_URL`, `NEBIUS_MODEL` | Overriding the backup endpoint and model | Token Factory defaults |
| `ELEVENLABS_API_KEY` | Realtime speech-to-text and the spoken reply | none (browser speech) |
| `JARVIS_VOICE_ID` | Choosing the ElevenLabs voice | premade voice "Daniel" |
| `JARVIS_DAILY_CAP_USD` | Daily brain spend cap per server instance | 5 |
| `JARVIS_TTS_DAILY_CHARS` | Daily speech character cap per server instance | 20000 |
| `JARVIS_UNLOCK` | Optional access code for the assistant endpoints | unset (open) |
| `JARVIS_OFF` | `1` turns every assistant endpoint off | unset |

Never prefix these with `VITE_`, which would put them in the browser bundle. The dev server serves `/api/jarvis/*` itself and re-reads `.env.local` every few seconds, so a new key applies without a restart. With no keys at all, the pilot still runs on the local parser and the browser's own speech recognition and voice.

When `JARVIS_UNLOCK` is set, requests from anywhere other than localhost must present the code. Opening the site once with `?unlock=CODE` stores it in the browser, where it survives the fresh start, and removes it from the address bar.

## Project structure

```
src/
  core/        project model (world, site, building, room), geometry, snapping, actions, store
  data/        illustrative presets, building templates, sample compound
  catalog/     equipment and site catalogs, CAD manifest
  env/         sun clock, wind and gate exposure, roof solar yield, climate, geography
  nav/         Jump palette, history, altitude rail, globe, scale crossing
  sim/         deterministic day simulation for buildings and sites
  analysis/    status, checks, routing, layout score, station load, version diff, site insights
  render/      scene, site compound, airfield, environment, lenses, flow, simulation, building editor, jig focus, robot and operator motion, WebXR
  ui/          sidebar, hotbar, radial menu, day reel, flow panel, versions, notes, history, insights, hints
  ai/          command parsers, building and site planners, provider interface
  import/      PDF and image drawings, scale detection, STEP and IGES worker, asset store
  export/      plan SVG, PNG and PDF, site plan, GLB, STEP, equipment CSV
  services/    repository, fresh start, share links
scripts/       STEP to GLB conversion
cad-source/    original STEP files
public/        sample drawings, converted models, Natural Earth outlines, OpenCascade WASM
  jarvis/      pilot assistant: router, brain client, executor, scene ontology, voice, pilot figure, panel
api/jarvis/    serverless entry for /api/jarvis/* (status, brain, tts, stt-token)
server/jarvis/ brain (Claude and backup), voice, spend guards and rate limits, dev-server plugin
tests/e2e/     Playwright specs
```

## Testing

`npm test` runs 365 Vitest unit tests in 36 files. They cover geometry and snapping, surface stacking, building edits, the store and actions, presets and templates, persistence, checks and categorical status, routing, the layout score, station analysis, site insights, version diffs, the sun, exposure and climate models, scale crossings, lens fields, the day simulation, airfield geometry, drawing detection, CAD import, both planners, plan output and STEP export. The STEP tests read the written file back with OpenCascade to confirm that every part and its colour survive. `tests/e2e/journey.spec.ts` drives the demo path in a browser and fails on any page or console error, and `tests/e2e/import.spec.ts` imports STEP, GLB, IGES, PDF and PNG files in a real browser. `tests/e2e/jarvis.spec.ts` drives the pilot end to end, including several items placed in one request and taken back with a single undo. The pilot's unit tests cover the router, pointing words, the executor, the scene ontology, the stream parser and the voice pipeline, and the server tests cover the brain, voice, guards and handlers.

```bash
npm test                                          # unit tests
npx vitest run --config server/vitest.config.ts   # server tests
npx tsc --noEmit -p tsconfig.app.json             # type check the app
npx tsc --noEmit -p server/tsconfig.json          # type check the server and API
npm run lint                                      # oxlint
npx playwright test                               # end-to-end tests
```

## Deployment

SveaFlow is a single-page app with one serverless function for the pilot. The entry chunk is about 218 kB gzipped and the 3D engine adds about 667 kB. Heavy modules load on demand, namely the compound renderer, PDF reading and export, STEP export, the globe, the place panel, the assistant and the importers. Vercel builds it with `npm run build`, serves `dist/` and rewrites unknown routes to `index.html`. Models are cached as immutable because their content never changes under the same name. `/api/*` is kept out of the single-page rewrite and served by `api/jarvis/[route].ts`, which may run for up to 60 seconds so a streamed brain reply is never cut short. Every response carries a content security policy that denies framing, `nosniff`, a strict referrer policy and a permissions policy that turns off camera and location and allows the microphone for this site only. The policy allows WebAssembly and blob workers because STEP conversion needs both, blob media because the spoken reply plays from a stream, HTTPS connections so weather data can load, the ElevenLabs speech socket, and Esri basemap tiles for images.

To deploy your own copy:

1. Import the repository into Vercel. The framework (Vite), build command and output directory come from `vercel.json`.
2. Under Project Settings > Environment Variables, add `ANTHROPIC_API_KEY` and `ELEVENLABS_API_KEY`, and `NEBIUS_API_KEY` for the backup brain. Set `JARVIS_DAILY_CAP_USD` and `JARVIS_TTS_DAILY_CHARS` to the daily spend you accept. The other variables are optional.
3. Deploy. From then on a push to `main` builds and goes live automatically.
4. Open `/api/jarvis/status` on the deployed site. It reports whether the brain, speech-to-text and text-to-speech are available and which brain is in use.

For an open public demo, leave `JARVIS_UNLOCK` unset and rely on the daily caps and per-caller rate limits. Setting `JARVIS_OFF=1` and redeploying switches the assistant off without a code change.

## Data sources

- Map data and place search by OpenStreetMap contributors, under the [OpenStreetMap copyright](https://www.openstreetmap.org/copyright), drawn as the label-free Esri Light Gray Canvas basemap (© OpenStreetMap contributors · Esri). Only the place you search is sent.
- Weather data by [Open-Meteo.com](https://open-meteo.com/), licensed CC BY 4.0.
- Land outlines on the globe from Natural Earth, public domain.

If map tiles cannot load, the compound keeps its plain lawn, so planning continues without a connection.

## Roadmap and limitations

- Server-side CAD conversion and shared projects through the repository interface.
- The pilot's spend caps and rate limits live in memory on each server instance, so they reset on a cold start and are not shared between instances.
- Hold-to-talk needs microphone permission on a secure page (HTTPS or localhost). Without an ElevenLabs key, recognition depends on the browser's built-in speech support.
- The pilot speaks and understands English.
- Nothing is kept between visits apart from the assistant access code and rendered thumbnails. Save a project file or copy a share link to keep work.
- Presets are illustrative, and the layout score is a planning aid that supports engineering judgement without replacing it.

## Contributing

Issues and pull requests are welcome. Please run `npm run typecheck`, `npm run lint` and `npm test` before opening one, and keep geometry in metres so every view stays consistent.

## License

MIT, see [LICENSE](LICENSE).

## Author

shafir-01
