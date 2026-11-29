# SveaFlow

Plan an industrial site from the globe down to a single workstation, watch a working day run through it, and see where space, flow and safety break down before anything is built.

A pilot you can talk or type to does the heavy lifting, from nudging one machine to building a parking garage and filling its decks with five hundred aircraft, and every request comes back with a single undo.

![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-20232A?logo=react&logoColor=61DAFB)
![Three.js](https://img.shields.io/badge/Three.js-000000?logo=threedotjs&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-646CFF?logo=vite&logoColor=white)
![Node 22.12+](https://img.shields.io/badge/Node-22.12%2B-339933?logo=nodedotjs&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)

**Live demo:** https://sveaflow.vercel.app

![A compound of five buildings with material flows running between them](docs/screenshot.png)

| Inside a building | Blueprint lens |
| --- | --- |
| ![The machining workshop in 3D](docs/hall.png) | ![The same workshop under the Blueprint lens](docs/blueprint.png) |
| **Multi-deck parking garage** | **500 aircraft at scale** |
| ![A five-deck parking garage cut at deck 3, with cars parked in its bays](docs/garage.png) | ![The top deck of an eight-deck garage holding 500 complete aircraft](docs/aircraft.png) |
| **Conversation with the pilot** | **Status lens** |
| ![The pilot building a garage for 500 jets, with his finished steps listed in the conversation panel](docs/assistant.png) | ![The machining workshop under the Status lens, with Ready, Tight and Blocked colours](docs/status.png) |
| **Supplied CAD, made light** | **An aircraft taking shape** |
| ![Three supplied STEP models shrinking from 39.0 MB to 4.5 MB of placeable web models, 88% smaller](docs/cad.png) | ![The final assembly line, where the aircraft grows station by station from a fuselage on its jig to a finished jet](docs/assembly.png) |
| **Alternatives to compare** | **Day reel and sunlight** |
| ![Three placement alternatives for a workbench, each with its status, ready to apply](docs/alternatives.png) | ![The compound at noon in the day reel, with sunlight and building shadows following the clock](docs/daylight.png) |

## Features

### The pilot

- **One conversation, typed or spoken.** Hold V and speak to the pilot, a small companion in the corner of the stage, or press / (or Ctrl+K) to type in the conversation panel beside him. Both reach the same pilot and land in the same scrollback, which shows what you asked, the steps he took while working and his answer. With continuous listening on, starting a sentence with "Pilot" works too. Spoken requests get a short spoken reply with captions, and typed ones are answered on screen.
- **Remembers the conversation.** Every request carries the conversation so far, so "make them all face north" or "do the same next to the welding area" builds on what came before. Words like "this" and "there" refer to what you have selected or are pointing at.
- **Sees what each action did and corrects course.** Every action returns a short account of what changed, what failed and why, down to how many items fit and on which decks. When something fails or falls short, the pilot reads that account and tries again in a further round, up to eight per request, and then names the count and the reason for anything left over.
- **Bulk work into the thousands.** One request can place up to 5,000 items, packed in rows, columns, grids, rings, along a wall or as many as fit, across every deck of a building. "All the jets", "everything on deck 3" or "the cars in the garage" become one edit of every matching item.
- **Buildings made for the load.** Asked to put something where no suitable building exists, the pilot creates one sized to hold it. A parking garage takes up to eight decks before the site has to grow, deck height follows the tallest thing it must hold, and when nothing fits on free ground the site grows to the east or south.
- **Planning scripts.** For patterns no fixed action expresses, such as herringbone rows, mirrored copies or arithmetic over items, the pilot writes a short JavaScript program against a small planning API. It runs in a sandboxed engine with no access to the page or the network, and everything it records is checked against the live layout before any of it is applied.
- **One undo per request.** Whatever a request changed, from one bench to a whole garage, comes back with a single Ctrl+Z or "undo that". The panel keeps Undo, Retry and Stop on the latest answer and shows a progress bar during long jobs. Bulk removals happen only when the request itself asks for something to go.
- **Works without a connection.** The app's own parser answers the commands it fully understands at once, without the network, and keeps doing so with no keys, offline or after the day's budget is spent. The panel then says plainly that only local commands are available and suggests the nearest ones.
- **Scene ontology.** Every object type carries a role (machining, storage, logistics, safety and so on), what it is for and where it belongs, whether against a wall, beside its partner machine or clear of doors and corridors. The pilot reads a compact description of the scene built from these rules and asks the same rules for legal, ranked positions, so a placement respects clearances and keep-out zones before it is applied.

### Building and site

- **One model from world to room.** A project is a world containing sites, each site holds buildings, and each building holds rooms and equipment. Because every level reads the same document, an edit made in a hall is already present in the site view, the analysis and every export.
- **Multi-deck buildings.** A building can hold up to 12 decks. The parking garage template (60 x 32 m with 61 bays a deck) picks its deck count on its card, and on the site it stands as an open car park with cars on their decks. A deck bar and PgUp/PgDn switch the deck in view, the stack is cut just above it, and placement and checks work on that deck. The catalogue includes cars, vans, EV chargers, pay stations and boom barriers.
- **Hands-on placement.** Pick an item from the searchable Library and a ghost follows the cursor with a live valid or invalid footprint on the deck in view. Keys 1 to 9 take recently placed items back in hand, the wheel turns the held item, and a right-click cancels or removes it. Items snap onto the surface beneath them, so a vise sits on a bench and travels with it, and the elevation can be set by hand.
- **Edit the selection.** A radial menu on a selection offers Rotate, Duplicate, Swap, Lock, Line up, Group and Delete, and previews each change before it is applied. The Inspector sets name, tag, size, position, angle, colour, label and elevation.
- **Building editor.** Resize an outer wall by dragging its handle, click a wall to add a door or a gate, and drag across the floor to paint a room. Growing the north or west side keeps the contents and the building's place on the site where they were.
- **Routes and processes.** The Flow panel edits vehicle and people routes on the site and process flows inside a building. Each flow lists its stops, mover, trips per day and colour, shows whether its path is clear, long or blocked, and reorders by drag. Routes are found around obstacles, vehicles and operators move along them, and each station shows its load against the shift.
- **Notes.** The Note tool pins a comment to a point in the building. A list collects the notes of the active building and lets you resolve them.
- **History.** H opens a timeline of recent edits with a small plan preview, so you can step to any earlier state and back.
- **Versions.** Save a named version of one building or of the whole site. Each version lists what moved, was added or removed and how flow, routes, conflicts and space compare with now. Restore applies it as a single undo step, and Morph first glides the buildings from where they stand to the saved layout.

### Seeing and checking

- **Categorical status.** Status reads as a word and a colour. Items, corridors and halls are Ready, Tight or Blocked, stations fit or run over their takt, and the weather chip rates outdoor work the same way, with the figures behind each rating one click away.
- **Lenses.** Normal, Status, Flow, Safety and Blueprint recolour the floor and equipment through a scan wipe. Flow shows how busy each part of the floor is, Safety shows distance from the nearest door or exit, and Blueprint redraws the building as a line plan. A lens appears only when the building has the data it needs, so Flow requires a route and Safety requires a door or exit.
- **Live checks.** Overlaps, items outside the hall, keep-out zones, clearance envelopes and corridor width update while you drag, and a layout score from 0 to 100 expands into the checks behind it. The Area tool shares the Measure button and reports the size of any polygon you draw, and tapping I shows dimensions.
- **Thousands of items stay smooth.** Every group of four or more identical models is drawn as instanced meshes while picking, hover and export still see each item, and the checks run on a spatial index. A hall of 2,000 items draws in 28 draw calls and shows an edit about 40 ms later (conditions under [How it works](#rendering-thousands-of-items)).
- **Day simulation.** The Day button opens a reel that starts a deterministic working day with shifts, breaks, deliveries and shift changes, and the reel scrubs it on a 24 hour track. Work-in-progress crates pile up at stations, a halo under each station turns green, amber or red as it flows, backs up or overflows, floors and roads wear where traffic runs, and a ripple marks the places where vehicles and people come within 3 m of each other. Robots swing and operators walk, reach and work in time with the day. Demand can be raised to two or three times normal.
- **Jig focus.** Double-click an assembly jig, or press F2, to frame the work around it. The panel shows the crew within reach, the tool cart, the live station state and whether the cycle fits the takt time.
- **Site insights.** A drawer turns the layout into plain figures such as the distance vehicles drive each year, the walking distance of staff, vehicle emissions, route crossings, daylight and roof solar yield. Each card states its assumptions and is left out when its inputs are missing.

### Place and environment

- **Real places.** A site sits at a latitude and longitude. The ground under the compound is painted at true scale from OpenStreetMap vector tiles in the scene's own palette, light or dark, with land cover, water, runways, buildings, roads and rail but never any names, so nothing competes with the plan. The world level is a globe drawn from Natural Earth outlines, and the camera flies in when a project opens.
- **Environment.** A sun clock moves the light through the day and the year for the site's position. A wind compass shows the prevailing wind, each gate is rated for cold-wind exposure, and each roof gets an annual solar yield estimate. Climate figures come from five years of observed weather, with a projection that shifts them for a warmer future.
- **Weather.** A weather chip rates live conditions at the site as Ready, Tight or Blocked for outdoor work such as towing, forklift and truck traffic and yard lifts. The numbers behind the rating open on demand and refresh every 15 minutes while the site is on screen.
- **Navigate by scale.** Scrolling past the zoom limit steps through World, Site, Building and Room, and an altitude rail on the right edge shows where you are on that ladder. Jump (Ctrl+P) searches every building, room and command, previews a place while you hover it and returns the camera on Esc. Alt+Left and Alt+Right move back and forward through places you visited. Front and Side views give flat elevations of the active building.
- **Walk mode.** Walk through a building at eye height with WASD or the arrow keys, hold Shift to move faster and press Esc to leave. Walking through a door carries you from the site into the building without a camera cut.
- **Tour.** Present > Auto tour, or Watch tour on the start screen, plays a scripted tour through the site, a sun sweep, moving flows, the inside of a hall, the Blueprint lens, the day reel, jig focus and an operator walk, and back out. Present can also play a story made from moments you saved.
- **VR walkthrough.** On a device with a headset, a button starts an immersive WebXR walkthrough of the building or site. The button is hidden when no headset is available.

### Files and sessions

- **Real CAD.** Five STEP models ship with measured footprints, other equipment is drawn from procedural models, and your own STEP, IGES, GLB, glTF, STL or OBJ files become placeable assets that stay in the browser between sessions.
- **Share and export.** Copy a link that reopens the same building and view, or export a plan PDF, site plan PDF, plan image, 3D model, STEP model, equipment list or project file.
- **Picks up where you left off.** The open project is stored in this browser a moment after each edit, so a reload lands straight back in the project and the view you left. A project nobody has edited yet is not stored, which keeps an untouched sample from pushing real work out, and the six most recent projects are kept. Opening a preset or another project over edited work shows an Undo that brings the old one back, and leaving the page asks first only while an edit is still being written.
- **Start screen.** Each new visit opens on the start screen with default settings. Start building opens the sample compound, and the screen also offers the tour, a blank hall, a drawing import, a saved file and the illustrative examples. In the workspace the project menu holds **Select Presets…**, and on first look a small hint arrow points to it. The arrow never blocks anything and leaves when the menu opens, on its close button or after 12 seconds.
- **First-run hints.** A few one-time hints appear beside the cursor the first time they are useful and go away on the next action.

## Illustrative presets

Presets are complete, unbranded sample sites meant for exploring the product. They are illustrative and do not describe any real facility.

| Preset | Idea |
| --- | --- |
| Machine shop | Measured from the drawing |
| Composite plant | Layup, autoclave, ultrasonic scan |
| Assembly campus | Section build, takt line, paint |
| Airfield | Runway, hangars, engine-run pen |
| MRO hangar | Three bays: strip, inspect, return |

Start building opens a sample compound of five buildings (machining workshop, aircraft assembly hall, warehouse, paint shop and office) with its site flows. Building templates cover an assembly hall, machining workshop, warehouse, paint and surface shop, office, parking garage and an empty hall, and the building editor resizes any hall between 6 and 600 m.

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

## Tech stack

- React 19 and TypeScript
- Three.js with React Three Fiber and drei, with instanced meshes for repeated models
- Zustand and Immer for state and undoable edits
- Vite for the dev server and build
- occt-import-js (OpenCascade WASM) for STEP and IGES conversion
- QuickJS compiled to WebAssembly (quickjs-emscripten) for the sandboxed planning scripts
- @react-three/xr for the WebXR walkthrough
- pdf.js for reading drawings and jsPDF for plan export
- idb-keyval for local persistence and lz-string for share links
- Vitest and Playwright for tests
- Vercel serverless functions and the Anthropic TypeScript SDK for the pilot's API
- Claude Opus 5.5 through the Anthropic API as the pilot's brain, with Nebius Token Factory as its backup
- ElevenLabs for realtime speech-to-text and text-to-speech
- Open-Meteo for weather, OpenStreetMap for place search and OpenFreeMap vector tiles for the ground map

## Getting started

Node 22.12 or newer is required (Node 22 or 24).

```bash
npm ci               # install the locked dependencies
npm run dev          # start the dev server on http://localhost:5173
npm run build        # production build into dist/
npm run preview      # serve the production build locally
```

The planner, the local parser and the browser's own speech work without any configuration or key.

### Environment variables

The pilot's brain and server voice need API keys, which are read only on the server. Copy the example file and fill in what you have.

```bash
cp .env.example .env.local
```

| Variable | What it enables | Default |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | The pilot's brain (Claude) for bulk work, new buildings, planning scripts, questions and anything the local parser cannot read | none (local commands only) |
| `NEBIUS_API_KEY` | A backup brain that takes a new request when Claude is missing, failing or slow to start | none |
| `NEBIUS_BASE_URL` | Another endpoint for the backup | `https://api.tokenfactory.nebius.com/v1` |
| `NEBIUS_MODEL` | Another backup model | `deepseek-ai/DeepSeek-V4.1-Flash-1017-fast` |
| `ELEVENLABS_API_KEY` | Realtime speech-to-text and the spoken reply | none (browser speech) |
| `JARVIS_VOICE_ID` | Another ElevenLabs voice | premade voice "Daniel" |
| `JARVIS_DAILY_CAP_USD` | Daily brain spend cap in US dollars per server instance | 5 |
| `JARVIS_TTS_DAILY_CHARS` | Daily speech character cap per server instance | 20000 |
| `JARVIS_UNLOCK` | An access code for the assistant endpoints | unset (open) |
| `JARVIS_OFF` | `1` turns every assistant endpoint off | unset |

Never prefix these with `VITE_`, which would put them in the browser bundle. The dev server and `npm run preview` serve `/api/jarvis/*` themselves, and the dev server re-reads `.env.local` every few seconds, so a new key applies without a restart.

When `JARVIS_UNLOCK` is set, requests from anywhere other than localhost must present the code. Opening the site once with `?unlock=CODE` stores it in the browser, where it survives the fresh start, and removes it from the address bar.

## Usage

### Talking to the pilot

Press / and type, or hold V and speak. Requests the local parser understands word for word run at once, with or without keys. In the sample workshop, for example, these answer instantly.

```text
show traffic and play a day
move M4 next to M1 and rotate it 90
add a workbench near M4
show the sun at 8 in december
what's the bottleneck
undo
```

With `ANTHROPIC_API_KEY` set, the pilot also takes bulk work, new buildings and requests that lean on earlier turns.

```text
put 500 fighter jets in a car parking garage
build a hangar east of the paint shop and put two rows of aircraft in it
put four workbenches along the north wall
make them all face north
move them 2 m east
do the same next to the welding area
undo what you did before
```

For the garage the pilot creates a parking building sized for 500 complete aircraft, adding decks before it grows the site, packs them across the decks with the ramp and stairs left clear and reports the count. When only part of a request fits, he places what fits and says what stopped the rest.

### Keyboard shortcuts

Shortcuts apply whenever focus is outside a text field.

| Key | Action |
| --- | --- |
| Tab (Shift+Tab) | Cycle Site, Plan, 3D and Walk views while the 3D view has focus |
| Ctrl+P | Jump to any place or command |
| Alt+Left / Alt+Right | Back and forward through visited places |
| PgUp / PgDn | Next deck up or down in a multi-deck building |
| L | Next lens |
| F | Toggle material flow |
| X | Toggle clearance view |
| I | Toggle dimensions in Plan and 3D |
| 1 to 9 | Take a recently placed item in hand |
| Wheel | Rotate the held item |
| Right-click | Cancel or remove the held item |
| V (tap) / M / N | Select, Measure (click again for Area) and Note tools |
| V (hold) | Talk to the pilot |
| / or Ctrl+K | Open the conversation with the pilot |
| H | Open the history timeline |
| F2 | Focus the work around the selected jig |
| R, Q / E | Rotate selection or held item by 90 degrees (Shift for 15) |
| B | Enter the pointed building, or return to the site |
| Enter | Enter the hovered or selected building in site view |
| Ctrl+C / Ctrl+X / Ctrl+V | Copy, cut and paste |
| Ctrl+D | Duplicate selection |
| G | Group selection (Shift+G ungroups) |
| Delete | Remove selection |
| Arrow keys | Nudge selection by 0.1 m (Shift for 0.5 m) |
| Ctrl+A | Select all |
| Ctrl+Z / Ctrl+Y | Undo and redo (Ctrl+Shift+Z also redoes) |
| Ctrl+S / Ctrl+O | Save or open a project file |
| ? | Help |
| WASD / arrows, Shift | Move in walk mode, Shift to go faster |
| Esc | Cancel placement and clear selection, or leave walk mode |

### Imports and exports

| Format | Direction | Notes |
| --- | --- | --- |
| Project file (JSON) | Import and export | Full model including versions, flows and decks |
| Share link | Export and open | The compressed project in the URL, reopening the same view |
| PDF or PNG drawing | Import | Calibrated underlay, automatic scale for vector PDFs |
| STEP, IGES, GLB, glTF, STL, OBJ | Import (up to 60 MB) | STEP and IGES are read in a background worker and kept in IndexedDB |
| Plan PDF, site plan PDF, plan SVG and image | Export | Presentation output |
| 3D model (GLB) | Export | Presentation output |
| STEP model | Export | Building or whole site as solids, checked by reading the file back with OpenCascade |
| Equipment list (CSV) | Export | Presentation output |

Vector PDFs are analysed for walls and dimension text so the scale is set automatically, and a calibration tool corrects it by hand for raster drawings.

## Project structure

```
src/
  core/          project model (world, site, building, room), geometry, snapping, actions, store and Op history
    levels.ts    decks: elevations, deck frames, clear height, parking layout
  data/          illustrative presets, building templates (parking garage included), sample compound
  catalog/       equipment, vehicle and site catalogs, CAD manifest
  env/           sun clock, wind and gate exposure, roof solar yield, climate, geography, vector tile reader
  nav/           Jump palette, history, altitude rail, globe, scale crossing
  sim/           deterministic day simulation for buildings and sites
  analysis/      status, checks, routing, layout score, station load, version diff, site insights
  render/        scene, site compound, airfield, environment and map ground, lenses, flow, simulation, building editor, jig focus, WebXR
    batch/       instanced drawing of repeated item models
    levels/      deck stacks, the open car park and its vehicles
  ui/            sidebar, hotbar, radial menu, conversation panel, deck bar, day reel, flow panel, versions, notes, history, insights, hints
  ai/            command parsers, building and site planners
  jarvis/        the pilot: router, conversation, executor, tools, scene ontology, voice, pilot figure, captions
    script/      sandboxed planning scripts: QuickJS worker, planning API, host-side validation
  import/        PDF and image drawings, scale detection, STEP and IGES worker, asset store
  export/        plan SVG, PNG and PDF, site plan, GLB, STEP, equipment CSV
  services/      repository, autosave, fresh start, share links
api/jarvis/      serverless entry for /api/jarvis/* (status, brain, tts, stt-token)
server/jarvis/   brain (Claude and backup), conversation checks, voice, spend guards and rate limits, dev-server plugin
scripts/         STEP to GLB conversion
  pilot-eval/    pilot bench cases, stubbed brain and report writer
public/          sample drawings, converted models, Natural Earth outlines, OpenCascade WASM
tests/e2e/       Playwright specs
```

## How it works

Every view reads one project document measured in metres. Plan coordinates run east and south, and an item's position is the centre of its footprint. Every edit, by hand or by the pilot, is an `Op` applied through one store, which keeps a labelled undo history of up to 200 steps. Because nothing keeps a private copy of the geometry, a move in one view is the same move everywhere, and undo means the same thing whoever made the change.

```mermaid
flowchart LR
  D[Drawing or STEP import] --> M[(Project: world, site, building, room)]
  M --> V[Site / Plan / 3D / Walk views]
  M --> A[Analysis: status, routes, score]
  M --> T[Day simulation]
  E[Place, sun, wind, climate] --> V
  P[Pilot and planners] -->|Ops, one undo step per request| M
  M -->|scene summary| P
  M --> X[Exports and share links]
  M --> F[Project file and autosave]
```

Material flow is routed with A* on a 0.1 m grid. Obstacles are inflated by half a cart width (0.35 m), so a route that exists on the grid is one a cart can physically drive. The corridor check compares the narrowest free width along a corridor with the zone's required minimum, which is 1.9 m for the sample workshop.

The day simulation is a discrete-event model that draws no random numbers, so the same project and scenario always produce the same day. Vehicles run their trips evenly through the working minutes, and people arrive in a bunch before each shift and leave after it. Station load is minutes of work per day against a 450 minute shift.

Gate exposure counts the share of all hours in a year below 5 degrees C with wind of at least 5 m/s blowing at the facade, from within 45 degrees of the way it faces. Under 2% is sheltered, 2 to 5% is exposed and over 5% is blasted. Roof yield assumes 60% of the roof is usable, 21% module efficiency and an 80% performance ratio. Sun position follows the NOAA solar equations, which are accurate far beyond what a site view can show.

### The pilot

```mermaid
flowchart LR
  K["Hold V, or say Pilot ..."] --> STT[Realtime speech-to-text]
  Q["Conversation panel (/ or Ctrl+K)"] --> R{Router}
  STT --> R
  R -->|"every word understood, also offline"| L[Local parser]
  R -->|anything else| C[Conversation and scene changes]
  C -->|"POST /api/jarvis/brain"| G[Server guards]
  G --> CL[Claude]
  G -.->|"no key, failure or slow start"| NB[Backup model]
  CL -->|streamed tool calls| X[Executor in the browser]
  NB --> X
  L --> X
  X -->|"result of each call, next round up to 8"| C
  X -->|one undo step per request| M[(Project)]
  CL -->|spoken lines| T["/api/jarvis/tts"] --> P[Spoken reply and captions]
```

A finished utterance or typed line goes to the router first. The app's own parsers take a request only when they account for every word of it, so navigation and simple edits respond at once without the network, while anything uncertain, compound or oddly counted goes to the brain. A brain request posts the conversation so far to `/api/jarvis/brain` together with the scene, described in full on the first request and as a list of what changed after that. Claude streams its answer back as server-sent events, and the executor in the browser runs each tool call as it arrives, through the same actions as the interface and checked against the scene ontology.

Each tool call returns a short account of what it did. When a call failed or fell short, when the model read or built something it will work on next, or when it was in the middle of a plan, those results go straight back to Claude for another round, up to eight in one request. Otherwise everything asked is already done, so the results wait and open the next request instead of costing a round trip now. The whole request folds into one undo step. The pilot's tools cover placing, moving, editing and removing items, bulk edits over a filter, buildings on the site, zones, the hall, flows, notes, the camera, read-only inspection with real counts, distances and free space, and the planning-script engine.

The browser holds the conversation and the server stays stateless. Past about 30 kB the browser starts a fresh conversation that opens with a recap of recent turns, and the server refuses a conversation over 48 kB. The tool definitions and rules form a fixed prefix cached for an hour, so a pause between spoken requests does not pay for them again. Commands and edits run as quick requests and open-ended planning or analysis as deep ones with room for long multi-tool plans, both on Claude Opus 5.5 in fast mode at low effort. When no Claude key is set, a call fails or Claude has not started answering within 6 seconds, a new request moves to a backup model on Nebius Token Factory. The backup serves only the first round of a request, because it cannot read tool results.

Speech-to-text runs over a WebSocket to ElevenLabs with a single-use token from `GET /api/jarvis/stt-token`, and the spoken reply streams from `POST /api/jarvis/tts` as MP3 that starts playing as it arrives. `GET /api/jarvis/status` tells the app which of these are available. API keys stay on the server, and without them the pilot keeps working on the local parser and the browser's own speech.

### Planning scripts

The `script` tool gives the pilot a small programming language for layouts no fixed tool can express. Its program runs in QuickJS, compiled to WebAssembly, inside a Web Worker. Each run gets a fresh runtime with 2 seconds of program time, 64 MB of memory and a hard stop from outside after 8 seconds, and it sees only a frozen JSON snapshot of the site and the planning API, with no DOM, network, imports or app objects.

The program records placements, moves, removals, zones and new buildings, up to 5,000 placements a run. The app then checks every record against the live layout, so each asset must exist in the catalogue, each building and deck must exist, and each item must stand inside its hall, lower than the deck above, clear of corridors, keep-out zones and other items on the same deck, with locked items left alone. What passes is applied as one labelled undo step, and the result reports counts, rejections grouped by reason and any `log()` lines. A runtime or syntax error applies nothing and comes back with its line number, so the pilot can fix the code and run it again. The engine is its own chunk and loads on the first script run.

The tool's description ends with a worked example, which the unit tests run verbatim.

```js
const jet = 'fighter-complete', f = footprint(jet), n = 500;
const cells = b => rows({x0: 1, y0: 1, x1: b.w - 1, y1: b.d - 1, w: f.w, d: f.d, gap: 1.5, lane: 14, avoid: b.keepouts});
let g = site.buildings.find(b => b.kind === 'parking' && b.clear > f.h && cells(b).length * b.levels >= n);
if (!g) {
  const spec = {name: 'Jet garage', kind: 'parking', w: 140, d: 120, levels: 2, levelHeight: f.h + 1.5};
  g = building({...spec, levels: Math.ceil(n / cells({...spec, keepouts: keepouts(spec)}).length)});
}
const c = cells(g);
for (let i = 0; i < n; i++) { const s = c[i % c.length]; place(jet, {x: s.x, y: s.y, rotation: s.face, level: Math.floor(i / c.length), building: g}); }
```

### Decks

`src/core/levels.ts` keeps the deck arithmetic in one place. An item on deck k stands at `elevationFor(k, hall)`, and `levelOf(item, hall)` reads the deck back from its elevation, so a deck is never stored twice. `deckFrame(project, level)` presents one deck as a floor of its own, which lets snapping, stacking and placement checks written for a single floor work on any deck unchanged. Analysis treats items on different decks as never overlapping and measures zone, corridor and overhead heights from each item's own deck floor. The parking garage lays out 2.5 x 5 m bays, aisles, a ramp and stairs identically on every deck and keeps the ramp and stairs clear as keep-out zones. In the 3D view the whole stack is four merged meshes, and a clipping plane cuts it just above the active deck, so switching decks changes a constant and never recompiles a shader.

### Rendering thousands of items

Every group of four or more identical item models is drawn as one instanced mesh per model part. Just before each frame renders, the instances take each item's world placement, animations included, and the items' own meshes step aside for that render only, so picking, hover, bounds and GLB export still see every item. Selected, hovered and X-ray items draw themselves. The checks use a grid index cached per layout, so overlaps, zones, clearances and corridor widths stay fast as the hall fills.

The figures below come from one large hall filled half with complete aircraft and half with CNC mills, measured in a development build in Chromium with a desktop GPU (Radeon RX 7800 XT) at 1440 x 900.

| Items | Draw calls | CPU per frame while orbiting (median) | Edit to next frame | Checks, status and score per change |
| --- | --- | --- | --- | --- |
| 500 | 28 | 0.8 ms | 30 ms | 0.5 ms |
| 1,000 | 28 | 1.0 ms | 49 ms | 0.9 ms |
| 2,000 | 28 | 1.9 ms | 41 ms | 1.9 ms |

### Planners

The local planners parse a request, search candidate placements and check each one against the hard constraints. In a building they search positions for equipment, and every spot is taken in rank order only when it creates no conflict and keeps clear of other items' access zones. On the site they search building positions on a 2 m grid in four rotations, keep 4 m between buildings and off roads, runways and fences, and route the best candidates for real, and no proposal may make a route worse than it is today. Because the planner verifies every proposal against the model, an accepted change never violates a hard constraint, and when nothing satisfies a request it names the constraint that blocks it.

## Testing

`npm test` runs more than 800 Vitest unit tests. They cover geometry and snapping, surface stacking, building edits, the store and its history, decks and the parking layout, presets and templates, persistence and autosave, checks and categorical status on every deck, routing, the layout score, station analysis, site insights, version diffs, the sun, exposure and climate models, the vector tile reader, scale crossings, lens fields, the day simulation, airfield geometry, drawing detection, CAD import, both planners, plan output, STEP export and instanced batching. The STEP tests read the written file back with OpenCascade to confirm that every part and its colour survive. The pilot's tests cover the router and its follow-up rounds, the conversation and its recap, pointing words, the executor and its result lines, the bulk packer, building fitting, the scene ontology, the stream parser, the voice pipeline and the planning-script sandbox, including its limits, errors with line numbers and the worked example. The server suite covers the conversation checks and size caps, the brain and its backup, voice, spend guards and handlers.

```bash
npm test                                          # unit tests
npx vitest run --config server/vitest.config.ts   # server tests
npx tsc --noEmit -p tsconfig.app.json             # type check the app
npx tsc --noEmit -p server/tsconfig.json          # type check the server and API
npm run lint                                      # oxlint
npx playwright test                               # end-to-end tests
```

The end-to-end tests run against `http://localhost:5173`, and Playwright starts the dev server there when none is running. Set `E2E_URL` to point them at another server. `journey.spec.ts` drives the demo path in a browser and fails on any page or console error, `import.spec.ts` imports STEP, GLB, IGES, PDF and PNG files in a real browser, and `smoke.spec.ts` checks that the app loads and draws. `jarvis.spec.ts` drives the pilot end to end with spoken phrases and typed requests in one conversation, including several items placed in one request and taken back with a single undo, Stop on a hanging request and overlap checks for the panel at three screen sizes. It stubs the brain, speech and transcription endpoints, so no test run calls a paid service.

### Pilot bench

`tests/e2e/pilot-eval.spec.ts` sends 32 hard requests to the pilot, from bulk and compound jobs to spatial, memory, analysis, vague and odd ones, waits for each to finish, checks the planner state and the reply, and records speed, rounds, tools and cost per case. With `EVAL=stub` a canned brain answers, so a run spends nothing. The bench drives the dev build's hooks, so start a dev server first.

```bash
JARVIS_OFF=1 npx vite --port 5219 --strictPort --host 127.0.0.1
EVAL=stub E2E_URL=http://127.0.0.1:5219 npx playwright test tests/e2e/pilot-eval.spec.ts --reporter=line
```

`EVAL_TAGS` (for example `smoke`, `bulk` or `memory`) and `EVAL_CASES` narrow a run, and reports go to `test-results/pilot-eval` as JSON and Markdown. `EVAL=live` uses the server's real brain instead and stops once the reported cost reaches `EVAL_CAP_USD` (1.80 by default). Without `EVAL` the bench is skipped, so `npx playwright test` never spends anything.

## Deployment

SveaFlow is a single-page app with one serverless function for the pilot. Heavy modules load on demand, among them the compound renderer, PDF reading and export, STEP export, the globe, the place panel, the importers, the pilot and the planning-script engine. Vercel builds it with `npm run build`, serves `dist/` and rewrites unknown routes to `index.html`. Models are cached as immutable because their content never changes under the same name. `/api/*` is kept out of the single-page rewrite and served by `api/jarvis/[route].ts`, which may run for up to 60 seconds, and the brain closes every request within 50 seconds so a streamed reply always ends cleanly.

Every response carries a content security policy that denies framing, `nosniff`, a strict referrer policy and a permissions policy that turns off camera and location and allows the microphone for this site only. The policy allows WebAssembly and blob workers because STEP conversion and the planning-script sandbox need both, blob media because the spoken reply plays from a stream, HTTPS connections so weather and map tiles can load, and the ElevenLabs speech socket. Images come only from the site itself.

Deploying your own copy takes four steps.

1. Import the repository into Vercel. The framework (Vite), build command and output directory come from `vercel.json`.
2. Under Project Settings > Environment Variables, add `ANTHROPIC_API_KEY` and `ELEVENLABS_API_KEY`, and `NEBIUS_API_KEY` for the backup brain. Set `JARVIS_DAILY_CAP_USD` and `JARVIS_TTS_DAILY_CHARS` to the daily spend you accept. The other variables are optional.
3. Deploy. From then on a push to `main` builds and goes live automatically.
4. Open `/api/jarvis/status` on the deployed site. It reports whether the brain, speech-to-text and text-to-speech are available and which brain is in use.

### Spend guards

The assistant endpoints protect the keys behind them, so an open public demo stays affordable.

| Guard | Behaviour |
| --- | --- |
| Daily brain cap | `JARVIS_DAILY_CAP_USD` (default 5) per server instance and UTC day. While a call runs, its worst-case cost for the whole conversation is held against the cap, so a burst of calls cannot all slip under it. |
| Daily speech cap | `JARVIS_TTS_DAILY_CHARS` (default 20,000) characters per UTC day. |
| Per-caller rate limits | Brain 20 calls a minute and 300 a day, speech 60 a minute and 5,000 a day, transcription sessions 40 a minute and 1,500 a day, with 1,500 sessions a day across all callers. IPv6 callers are grouped by their /64. |
| Cross-site calls | Brain, speech and transcription refuse requests from other sites. |
| Request size | The body is capped at 400 kB and the conversation at 80 messages or 120,000 characters. |
| Kill switch | `JARVIS_OFF=1` turns every assistant endpoint off. Any value other than empty, `0`, `false`, `no` or `off` counts as off. |
| Unlock code | `JARVIS_UNLOCK` requires a code from every caller other than localhost, compared in constant time. |

For an open public demo, leave `JARVIS_UNLOCK` unset and rely on the daily caps and per-caller rate limits. Setting `JARVIS_OFF=1` and redeploying switches the assistant off without a code change.

## Data sources

- Map data and place search by OpenStreetMap contributors, under the [OpenStreetMap copyright](https://www.openstreetmap.org/copyright). The ground is painted in the browser from OpenStreetMap vector tiles in the OpenMapTiles schema, served by OpenFreeMap without a key, and credited as © OpenStreetMap contributors · OpenMapTiles · OpenFreeMap in the corner of the stage whenever tiles are on screen and on the site plan export. Place search sends only the name you type, and only when you submit it.
- Weather data by [Open-Meteo.com](https://open-meteo.com/), licensed CC BY 4.0.
- Land outlines on the globe from Natural Earth, public domain.

If map tiles cannot load, the compound keeps its plain lawn, so planning continues without a connection.

## Roadmap and limitations

- Server-side CAD conversion and shared projects through the repository interface are next.
- Spend caps and rate limits live in memory on each server instance, so they reset on a cold start and are not shared between instances. The spend limits set at each provider remain the hard ceiling.
- The backup brain answers only the first round of a request, since follow-up rounds carry tool results it cannot read.
- Hold-to-talk needs microphone permission on a secure page (HTTPS or localhost). Without an ElevenLabs key, recognition depends on the browser's built-in speech support.
- The pilot speaks and understands English.
- Walk mode moves on the ground deck of a multi-deck building.
- Projects live in the browser that made them. Save a project file or copy a share link to move work elsewhere.
- Presets are illustrative, and the layout score is a planning aid that supports engineering judgement without replacing it.

## Contributing

Issues and pull requests are welcome. Please run `npm run typecheck`, `npm run lint` and `npm test` before opening one, add `npx vitest run --config server/vitest.config.ts` when you touch the server, and keep geometry in metres so every view stays consistent.

## License

MIT, see [LICENSE](LICENSE).

## Author

shafir-01
