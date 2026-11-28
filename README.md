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
- **Real places.** A site sits at a latitude and longitude. The compound is laid over OpenStreetMap tiles at true scale, and the world level is a globe drawn from Natural Earth outlines.
- **Environment.** A sun clock moves the light through the day and the year for the site's position. A wind compass shows the prevailing wind, each gate is rated for cold-wind exposure, and each roof gets an annual solar yield estimate. Climate figures come from five years of observed weather, with a projection that shifts them for a warmer future.
- **Navigate by scale.** Scrolling past the zoom limit steps through World, Site, Building and Room, and an altitude rail on the right edge shows where you are on that ladder. Jump (Ctrl+P) searches every building, room and command, previews a place while you hover it and returns the camera on Esc. Alt+Left and Alt+Right move back and forward through places you visited.
- **Lenses.** Normal, Status, Flow, Safety and Blueprint recolour the floor and equipment through a scan wipe. Status marks every item, corridor and hall as ready, tight or blocked. Flow shows how busy each part of the floor is, Safety shows distance from the nearest door or exit, and Blueprint redraws the building as a line plan. A lens appears only when the building has the data it needs, so Flow requires a route and Safety requires a door or exit.
- **Day simulation.** The Day button runs a deterministic working day with shifts, breaks, deliveries and shift changes, and a reel scrubs it on a 24 hour track. Work-in-progress crates pile up at stations, a halo under each station turns green, amber or red as it flows, backs up or overflows, floors and roads wear where traffic runs, and a ripple marks the places where vehicles and people come within 3 m of each other. Demand can be raised to two or three times normal.
- **Hands-on placement.** Pick an item from the searchable Library and a ghost follows the cursor with a live valid or invalid footprint. Keys 1 to 9 take recently placed items back in hand, the wheel turns the held item, and a right-click cancels or removes it. A radial menu on a selection offers Rotate, Duplicate, Swap, Lock, Line up and Delete, and previews each change before it is applied.
- **Live checks.** Overlaps, items outside the hall, keep-out zones, clearance envelopes and corridor width update while you drag, and a layout score from 0 to 100 expands into the checks behind it.
- **Flow on real paths.** Routes are found around obstacles, vehicles and operators move along them, and each station shows its load against the shift. Site flows connect buildings across the compound.
- **Ask.** A command bar turns plain-language requests into previewable placements that you accept or discard.
- **Real CAD.** Five STEP models ship with measured footprints, and other equipment is drawn from procedural models.
- **Share and export.** Copy a link, or export a plan PDF, plan image, 3D model, equipment list or project file. Projects autosave in the browser, and named versions can be compared with the current state and restored.

## Illustrative presets

Presets are complete, unbranded sample sites meant for exploring the product. They are illustrative and do not describe any real facility.

| Preset | Idea |
| --- | --- |
| Machining workshop | Measured from a drawing |
| Composite parts plant | Layup, autoclave, ultrasonic scan |
| Fighter assembly campus | Section build, takt line, paint |
| Airfield and flight test | Runway, hangars, engine-run pen |
| MRO hangar | Three bays, strip, inspect, return |

Start building opens a sample compound of five buildings (machining workshop, aircraft assembly hall, warehouse, paint shop and office) with its site flows. Building templates cover an assembly hall, machining workshop, warehouse, paint and surface shop, office and an empty hall, and a blank hall can be any size from 4 to 200 m.

## Real CAD models

Each footprint is the bounding box measured from the STEP geometry, and each mesh is simplified for the browser.

| Model | W x D x H (mm) | Triangles |
| --- | --- | --- |
| Assembly workbench | 1829 x 1030 x 1104 | 5,584 |
| Bench vise | 104 x 188 x 59 | 6,954 |
| CNC machining centre VCS-530-C | 4624 x 2788 x 2925 | 26,030 |
| Small 6-axis robot (IRB 120) | 578 x 219 x 700 | 48,060 |
| Welding workbench | 1349 x 862 x 841 | 45,488 (reduced from 143,316) |

`scripts/convert-step.mjs` converts STEP files to GLB ahead of time. It tessellates the B-rep with the OpenCascade WASM build in occt-import-js, converts millimetres to metres, merges near-identical colours into shared materials and simplifies the mesh. The measured box becomes the asset footprint and carries CAD provenance. In the app, Import CAD runs the same kind of conversion in a worker so a large file never blocks the interface.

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
  M --> S[Assistant and planner]
  S -->|validated proposal| M
  M --> X[Exports and share links]
  M --> P[Local autosave]
```

Material flow is routed with A* on a 0.1 m grid. Obstacles are inflated by half a cart width (0.35 m), so a route that exists on the grid is one a cart can physically drive. The corridor check compares the narrowest free width along a corridor with the zone's required minimum, which is 1.9 m for the sample workshop.

The day simulation is a discrete-event model that draws no random numbers, so the same project and scenario always produce the same day. Vehicles run their trips evenly through the working minutes, and people arrive in a bunch before each shift and leave after it. Station load is minutes of work per day against a 450 minute shift.

Gate exposure counts the share of all hours in a year below 5 degrees C with wind of at least 5 m/s blowing at the facade, from within 45 degrees of the way it faces. Under 2% is sheltered, 2 to 5% is exposed and over 5% is blasted. Roof yield assumes 60% of the roof is usable, 21% module efficiency and an 80% performance ratio. Sun position follows the NOAA solar equations, which are accurate far beyond what a site view can show.

The assistant parses a request locally, searches candidate placements and checks each one against the hard constraints. Because the planner verifies every proposal against the model, an accepted change never violates a hard constraint, and when nothing satisfies a request it names the constraint that blocks it. Interpretation sits behind the interface in `src/ai/provider.ts`, so a hosted language model can replace the local parser while validation stays local.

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
| V / M | Select and Measure tools |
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
| Esc | Cancel placement and clear selection |

Example requests for Ask are "put the band saw next to the pillar drill" and "add a tool cabinet beside the CNC mill".

## Imports and exports

| Format | Direction | Notes |
| --- | --- | --- |
| Project file (JSON) | Import and export | Full model including versions and flows |
| Share link | Export and open | The compressed project in the URL |
| PDF or PNG drawing | Import | Calibrated underlay, automatic scale for vector PDFs |
| STEP, GLB, glTF, STL, OBJ | Import (up to 60 MB) | STEP is read in a background worker |
| Plan PDF and plan image | Export | Presentation output |
| 3D model (GLB) | Export | Presentation output |
| Equipment list (CSV) | Export | Presentation output |

Vector PDFs are analysed for walls and dimension text so the scale is set automatically, and a calibration tool corrects it by hand for raster drawings.

## Tech stack

- React 19 and TypeScript
- Three.js with React Three Fiber and drei
- Zustand and Immer for state and undoable edits
- Vite for the dev server and build
- occt-import-js (OpenCascade WASM) for STEP conversion
- pdf.js for reading drawings and jsPDF for plan export
- idb-keyval for local persistence and lz-string for share links
- Vitest and Playwright for tests

## Getting started

Node 20 or newer is required.

```bash
npm install
npm run dev          # start the dev server
npm run build        # production build into dist/
npm test             # unit tests
npx playwright test  # end-to-end tests
```

Static checks run with `npm run typecheck` and `npm run lint`. The end-to-end tests expect the app on `http://127.0.0.1:5197`, which Playwright starts on its own. No configuration or environment variables are needed.

## Project structure

```
src/
  core/        project model (world, site, building, room), geometry, snapping, actions, store
  data/        illustrative presets, building templates, sample compound
  catalog/     equipment and site catalogs, CAD manifest
  env/         sun clock, wind and gate exposure, roof solar yield, climate, geography
  nav/         Jump palette, history, altitude rail, globe, scale crossing
  sim/         deterministic day simulation for buildings and sites
  analysis/    status, checks, routing, layout score, station load, version diff
  render/      scene, site compound, airfield, environment, lenses, flow, simulation layers
  ui/          sidebar, hotbar, radial menu, day reel, panels, menus
  ai/          command parser, constraint planner, provider interface
  import/      PDF and image drawings, scale detection, STEP worker
  export/      plan SVG, PNG and PDF, GLB, equipment CSV
  services/    repository, autosave, share links
scripts/       STEP to GLB conversion
cad-source/    original STEP files
public/        sample drawings, converted models, Natural Earth outlines, OpenCascade WASM
tests/e2e/     Playwright specs
```

## Testing

`npm test` runs 315 Vitest unit tests in 31 files. They cover geometry and snapping, the store and actions, presets and templates, persistence, checks and categorical status, routing, the layout score, station analysis, the sun, exposure and climate models, scale crossings, lens fields, the day simulation, airfield geometry, drawing detection, CAD import and plan output. `tests/e2e/journey.spec.ts` drives the demo path in a browser and fails on any page or console error. `npm run typecheck` and `npm run lint` cover static checks.

## Deployment

SveaFlow is a static single-page app. Vercel builds it with `npm run build`, serves `dist/` and rewrites unknown routes to `index.html`. Models are cached as immutable because their content never changes under the same name. Every response carries a content security policy that denies framing, `nosniff`, a strict referrer policy and a permissions policy that turns off camera, microphone and location. The policy allows WebAssembly and blob workers because STEP conversion needs both, and it allows HTTPS connections so map tiles and weather data can load.

## Data sources

- Map tiles and place search by OpenStreetMap contributors, under the [OpenStreetMap copyright](https://www.openstreetmap.org/copyright). Only the place you search is sent.
- Weather data by [Open-Meteo.com](https://open-meteo.com/), licensed CC BY 4.0.
- Land outlines on the globe from Natural Earth, public domain.

If map tiles cannot load, the compound keeps its plain lawn, so planning continues without a connection.

## Roadmap and limitations

- Server-side CAD conversion and shared projects through the repository interface.
- VR walkthrough.
- Presets are illustrative, and the layout score is a planning aid that supports engineering judgement without replacing it.

## Contributing

Issues and pull requests are welcome. Please run `npm run typecheck`, `npm run lint` and `npm test` before opening one, and keep geometry in metres so every view stays consistent.

## License

MIT, see [LICENSE](LICENSE).

## Author

shafir-01
