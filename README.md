# SveaFlow

Plan a factory layout from a dimensioned drawing, see it as an accurately scaled 3D hall with material flowing through it, and know immediately where clearances, conflicts and corridors break down.

![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-20232A?logo=react&logoColor=61DAFB)
![Three.js](https://img.shields.io/badge/Three.js-000000?logo=threedotjs&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-646CFF?logo=vite&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)

**Live demo:** https://sveaflow.vercel.app

![SveaFlow showing the sample workshop in 3D with material flow running](docs/screenshot.png)

## Features

- **Start from what you have.** Open the bundled sample workshop, create a blank hall of any size from 4 to 200 m, or import a drawing. Vector PDFs are analysed for walls and dimension text so the scale is set automatically, and a calibration tool corrects it by hand for raster drawings or unusual sheets.
- **Library and hall list.** The left sidebar has a searchable Library of equipment with 3D thumbnails and an In hall tab that lists every placed item.
- **Game-style placement.** Pick an item and a ghost follows the cursor, with a valid or invalid footprint shown live. Items settle with a short drop animation and a soft sound.
- **Plan, 3D and Walk views.** A floating switch moves between a top-down plan, an orbiting 3D hall and a first-person walk, all reading the same model.
- **Layout score.** A badge rates the layout from 0 to 100 and expands into its parts (flow, conflicts, corridor, space and access) so every point traces back to a check.
- **Living flow.** Material routes follow real paths around obstacles, and AGVs and operators move along them. Each station shows its load, and the bottleneck is highlighted.
- **Live checks.** Overlaps, items outside the hall, keep-out zones, equipment clearance envelopes and corridor width update while you drag.
- **Ask.** A command bar turns plain-language requests into previewable placements that you accept or discard.
- **Real CAD.** STEP models are converted to lightweight meshes that keep their measured bounding boxes, and other equipment is drawn from procedural models.
- **Share and export.** The Share menu copies a link or exports a plan PDF, plan image, 3D model and equipment list, and a project file re-opens everything.
- **Saved versions.** Save the layout under a name, compare it with the current state and restore it later.
- **Getting started quests.** A small checklist walks a new user through placing, moving, flow and asking.

## Real CAD models

Five STEP models ship with the catalog. Each footprint is the bounding box measured from the STEP geometry, and each mesh is simplified for the browser.

| Model | W x D x H (mm) | Triangles |
| --- | --- | --- |
| Assembly workbench | 1829 x 1030 x 1104 | 5,584 |
| Bench vise | 104 x 188 x 59 | 6,954 |
| CNC machining centre VCS-530-C | 4624 x 2788 x 2925 | 26,030 |
| Small 6-axis robot (IRB 120) | 578 x 219 x 700 | 48,060 |
| Welding workbench | 1349 x 862 x 841 | 45,488 (reduced from 143,316) |

## Interface

- **Top bar.** The Plan, 3D and Walk switch sits at the top centre. On the right are the Score badge, Ask, Share and the more menu.
- **Dock.** The bottom dock holds undo and redo plus Select, Measure, Flow and Clearance. It hides in Walk view.
- **Object card.** Selecting an item opens a card with its dimensions, provenance, checks and, for stations, its load.
- **More menu.** Versions, flow details, light or dark theme, sound and a shortcut reference.

## How it works

Every view reads from one project document measured in metres. Plan coordinates run east and south, the 3D scene maps them directly onto the floor, and an item's position is the centre of its footprint. Because nothing keeps a private copy of the geometry, a move in one view is the same move in all of them, and analysis, the assistant and every export see exactly what you see.

```mermaid
flowchart LR
  D[Drawing or STEP import] --> M[(Project model)]
  M --> V[Plan / 3D / Walk views]
  M --> A[Analysis: checks, routes, score]
  M --> S[Assistant and planner]
  S -->|validated proposal| M
  M --> E[Exports and share links]
  M --> P[Repository: local autosave]
```

The assistant parses a request locally, searches candidate placements and checks each one against the hard constraints (keep-out zones, walls, other equipment, corridor width and clearance envelopes). Because the planner verifies every proposal against the model, an accepted change never violates a hard constraint, and when nothing satisfies the request it reports which constraint blocks it. Interpretation sits behind a small provider interface in `src/ai/provider.ts`, so a hosted language model can replace the local parser while planning and validation stay local.

Material flow is routed with A* on a 0.1 m grid. Obstacles are inflated by half a cart width (0.35 m), so a route that exists on the grid is one a cart can physically drive. The corridor check measures the free distance between the nearest equipment edges or walls along the corridor, and the narrowest sample is compared with the zone's required minimum, which is 1.9 m for the sample workshop. Station load is the minutes of work per day against a 450 minute shift.

## Sample project

The bundled mechanical workshop (drawing V-2026-02) is 22.0 x 13.0 m, which gives 286 m2, with a 1.9 m main transport corridor and 37 placed items including machines, benches, cabinets and CAD workbenches.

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

Static checks run with `npm run typecheck` and `npm run lint`. The end-to-end tests expect the app on `http://127.0.0.1:5197`, which Playwright starts on its own.

## Keyboard shortcuts

Shortcuts apply whenever focus is outside a text field.

| Key | Action |
| --- | --- |
| 1 / 2 / 3 | Plan, 3D and Walk views |
| V | Select tool |
| M | Measure tool |
| F | Toggle material flow |
| X | Toggle clearance view |
| R | Rotate selection by 90 degrees (Shift+R for 15) |
| Ctrl+D | Duplicate selection |
| G | Group selection (Shift+G ungroups) |
| Delete | Remove selection |
| Arrow keys | Nudge selection by 0.1 m (Shift for 0.5 m) |
| Ctrl+A | Select all |
| Ctrl+Z / Ctrl+Y | Undo and redo (Ctrl+Shift+Z also redoes) |
| / or Ctrl+K | Open Ask |
| W A S D | Pan the camera, or move in Walk view |
| Home | Frame the whole hall |

Example requests for Ask are "put the band saw next to the pillar drill" and "add a tool cabinet beside the CNC mill". Each returns a previewable proposal, and a request that could only be met by blocking the corridor comes back with the reason.

## Imports and exports

| Format | Direction | Notes |
| --- | --- | --- |
| Project file (JSON) | Import and export | Full model including versions and flows |
| Share link | Export and open | The compressed project in the URL |
| PDF or PNG drawing | Import | Calibrated underlay, with automatic scale for vector PDFs |
| STEP, GLB, glTF, STL, OBJ | Import (up to 60 MB) | STEP is read in a background worker |
| Plan PDF and plan image | Export | Presentation output |
| 3D model (GLB) | Export | Presentation output |
| Equipment list (CSV) | Export | Presentation output |

Every dimension carries a provenance badge, so you can tell how far to trust it.

- **Drawing** is measured from the imported drawing.
- **CAD** is the bounding box of a converted STEP model.
- **Catalog** is a nominal size from the equipment catalog.
- **Estimate** is a placeholder to be replaced by a measurement.

## CAD pipeline

`scripts/convert-step.mjs` converts STEP files to GLB ahead of time, with shared logic in `scripts/stepCore.mjs`. It loads the OpenCascade WASM build through occt-import-js, tessellates the B-rep, converts millimetres to metres, merges near-identical colours into shared materials and simplifies the mesh, so each model stays light in the browser. The measured bounding box becomes the asset footprint and is tagged with CAD provenance. Source files live in `cad-source/`, and converted models are served from `public/models/`. In the app, Import CAD runs the same kind of conversion in a worker, so a large STEP file never blocks the interface.

## Project structure

```
src/
  core/        spatial model, geometry, snapping, state store
  data/        bundled sample workshop (drawing V-2026-02)
  catalog/     equipment catalog and CAD manifest
  render/      3D scene, procedural models, flow layer, placement effects, walk mode
  ui/          sidebar, top bar, dock, object card, quests, start screen, menus
  analysis/    checks, routing, layout score, station load, version diff
  ai/          command parser, constraint planner, provider interface
  import/      PDF and image drawings, scale detection, STEP worker
  export/      plan SVG, PNG and PDF, GLB, equipment CSV
  services/    repository interface, autosave, share links
scripts/       STEP to GLB conversion
cad-source/    original STEP files
public/        sample drawings, converted models, OpenCascade WASM
tests/e2e/     Playwright specs
```

## Testing

`npm test` runs 93 Vitest unit tests in 14 files, covering geometry and snapping, the store, the sample workshop, persistence, checks, routing, the layout score, station analysis, version diffing, the assistant planner, drawing detection, CAD import and plan SVG output. `tests/e2e/journey.spec.ts` drives the full demo path in a browser, from the start screen through placing, moving, flow and the 3D and Walk views, and fails on any page or console error. `npm run typecheck` and `npm run lint` cover static checks.

## Deployment

SveaFlow is a static single-page app. Vercel builds it with `npm run build`, serves `dist/` and rewrites unknown routes to `index.html`. Models are cached as immutable because their content never changes under the same name, and a strict content security policy, `nosniff` and a locked-down permissions policy are applied to every response. The policy allows WebAssembly and blob workers because STEP conversion needs both.

## Roadmap

- Server-side CAD conversion and shared projects through the repository interface.
- Multi-building sites.
- Discrete-event simulation of the routed flows.
- VR walkthrough.

## Contributing

Issues and pull requests are welcome. Please run `npm run typecheck`, `npm run lint` and `npm test` before opening one, and keep geometry in metres so every view stays consistent.

## License

MIT, see [LICENSE](LICENSE).

## Author

shafir-01
