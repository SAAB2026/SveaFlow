# SveaFlow

Plan a factory layout from a dimensioned drawing, see it as an accurately scaled 3D hall, and know immediately where clearances, conflicts and material flow break down.

![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-20232A?logo=react&logoColor=61DAFB)
![Three.js](https://img.shields.io/badge/Three.js-000000?logo=threedotjs&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-646CFF?logo=vite&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)

**Live demo:** https://sveaflow.vercel.app

## Features

- Open a dimensioned 2D workshop drawing and watch it lift into a 3D hall at true scale.
- Bundled sample project: a 22.0 x 13.0 m, 286 m2 mechanical workshop (drawing V-2026-02) with a 1.9 m main transport corridor, machines M1 to M11, benches A1 to A5 and cabinets V1 to V7.
- Place, move, rotate, duplicate, group and lock equipment, including real STEP CAD models converted to lightweight meshes that keep their measured bounding boxes.
- Live clearance zones, conflict detection and corridor width checks while you drag.
- Routed material flow between stations, with per-station load and bottleneck analysis.
- Plan, orbit and walk views that share one spatial model, plus an x-ray mode.
- A deterministic layout assistant that turns plain-language requests into validated, previewable placements, or explains why a request is infeasible.
- Saved versions that can be compared and restored.
- Exports for plan PDF, PNG and SVG, GLB scene, equipment schedule CSV, project JSON and share links.
- Local autosave behind a repository interface.

## How it works

Every view reads from one project document measured in metres. Plan coordinates run east and south, the 3D scene maps them directly onto the floor, and an item's position is the centre of its footprint. Because nothing keeps a private copy of the geometry, a move made in one view is the same move in all of them, and analysis, the assistant and every export see exactly what you see.

```mermaid
flowchart LR
  D[Drawing or CAD import] --> M[(Project model)]
  M --> V[Plan / 3D / Walk views]
  M --> A[Analysis: clearances, corridors, flow]
  M --> S[Layout assistant]
  S -->|validated proposal| M
  M --> E[Exports and share links]
  M --> P[Repository: local autosave]
```

The assistant is deterministic. It parses a request, searches candidate placements and checks each one against the hard constraints (keep-out zones, walls, other equipment, corridor width and clearance envelopes). A result appears as a preview that you accept or discard, so an accepted change never violates a hard constraint. When no placement satisfies the request, it reports which constraint blocks it.

## Tech stack

- React 19 and TypeScript
- Three.js with React Three Fiber and drei for the 3D scene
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

Static checks run with `npm run typecheck` and `npm run lint`.

## Usage

Open the start screen, load the sample workshop or import your own drawing, then switch between views and edit in place. Shortcuts apply whenever focus is outside a text field.

| Key | Action |
| --- | --- |
| 1 / 2 / 3 | Plan, orbit and walk views |
| V / M / A / C | Select, measure, area and comment tools |
| R | Rotate selection |
| Ctrl+D | Duplicate |
| G | Group |
| Ctrl+Z / Ctrl+Y | Undo and redo |
| X | Toggle x-ray |
| F | Toggle material flow |
| / | Focus the assistant |
| Ctrl+S | Save a version |

Example assistant requests are "put the band saw next to the pillar drill", "move the press brake closer to the welding tables" and "add a tool cabinet beside the CNC mill". Each returns a previewable proposal, and a request that could only be met by blocking the corridor comes back with the reason.

## Supported imports and exports

| Format | Direction | Round-trips |
| --- | --- | --- |
| Project JSON | Import and export | Yes, the full model including versions and flows |
| Share link | Export and open | Yes, the compressed project in the URL |
| PDF or PNG drawing | Import | Used as a calibrated underlay |
| STEP CAD | Import | Converted to a lightweight mesh |
| Plan PDF, PNG, SVG | Export | Presentation only |
| GLB scene | Export | Presentation only |
| Equipment schedule CSV | Export | Presentation only |

## How values are derived

Floor areas come from polygon area over the hall and zone outlines, so the sample's 22.0 x 13.0 m footprint reports 286 m2. Corridor width is sampled along the corridor, measuring the free distance between the nearest equipment edges or walls at each step, and the narrowest sample is the reported width that gets compared with the zone's required minimum.

Material flow is routed with A* on a 0.1 m grid. Obstacles are inflated by the cart half-width, so a route that exists on the grid is one a cart can physically drive. Each piece of equipment carries a clearance envelope on its front, back and sides, drawn as a zone and checked for overlap with its neighbours.

Every dimension carries a provenance badge, so you can tell how far to trust it.

- **Drawing**: measured from the imported drawing.
- **CAD**: the bounding box of a converted STEP model.
- **Catalog**: a nominal size from the equipment catalog.
- **Estimate**: a placeholder to be replaced by a measurement.

## CAD pipeline

`scripts/convert-step.mjs` converts STEP files to GLB offline, with its shared logic in `scripts/stepCore.mjs`. It loads the OpenCascade WASM build through occt-import-js, tessellates the B-rep, converts millimetres to metres, merges near-identical colours into shared materials and simplifies the mesh with meshoptimizer, so each model stays light in the browser. The measured bounding box becomes the asset footprint and is tagged with CAD provenance. Source files live in `cad-source/` and converted models are served from `public/models/`.

## Project structure

```
src/
  core/        spatial model types, geometry, state store
  data/        bundled sample workshop (drawing V-2026-02)
  catalog/     equipment catalog and converted CAD assets
  render/      3D scene, interaction, flow layer, walk mode
  ui/          toolbar, inspector, catalog, assistant, proposals, export menu
  analysis/    station load, bottleneck, version diff
  export/      plan SVG/PNG/PDF, GLB, schedule CSV, download helpers
  services/    repository interface, local persistence, autosave
scripts/       STEP to GLB conversion
cad-source/    original STEP files
public/        sample drawings and converted models
tests/e2e/     Playwright specs
```

## Testing

`npm test` runs the Vitest unit tests for geometry, the store, the sample workshop, persistence, version diffing, station analysis and plan SVG output. `npx playwright test` drives the app in a browser end to end. `npm run typecheck` and `npm run lint` cover static checks.

## Deployment

SveaFlow is a static single-page app. Vercel builds it with `npm run build`, serves `dist/` and rewrites unknown routes to `index.html`. Converted models are cached as immutable because their content never changes under the same name.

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
