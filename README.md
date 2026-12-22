# Overture Flight Simulator

[![Play Now](https://img.shields.io/badge/Play%20Now-Live%20Demo-brightgreen?logo=github)](https://brad-richardson.github.io/overture-flight/)

A 3D flight simulator built with Three.js using real-world building and terrain data from Overture Maps. Fly over cities worldwide with realistic physics and dynamic terrain.

## Features

### Core Flight Experience
- **Realistic flight physics** - Pitch, roll, yaw controls with stall behavior and throttle management
- **Chase camera** - Smooth third-person camera with orbit controls
- **Autopilot** - Engages after 30 seconds of inactivity, maintains safe altitude above terrain
- **Mobile support** - Virtual joystick and throttle controls for touch devices

### World Rendering
- **Real-world 3D buildings** - Extruded building geometry from Overture Maps with LOD (Level of Detail)
- **Terrain elevation** - Real elevation data from AWS Terrarium tiles with displacement mapping
- **Land & water** - Terrain polygons from Overture base layer
- **Road networks** - Transportation layer rendering from Overture data
- **Procedural trees** - Dynamically generated trees in forest and woodland areas
- **Atmospheric sky** - Sky dome with sun, clouds, and atmosphere

### Interactive Features
- **Feature picking** - Click on buildings to view property information
- **Location search** - Jump to any city worldwide via geocoding, or to a random one
- **Settings** - Control sensitivity and graphics quality, saved in your browser
- **Minimap** - MapLibre-powered local navigation with position, search, and teleport controls
- **Collision detection** - Crash into buildings or terrain triggers respawn

### Performance
- **WebGPU & WebGL** - Supports both renderers with optimized shaders
- **Worker threads** - Offload geometry generation and tile parsing to background threads
- **Dynamic resolution** - Automatic quality scaling based on FPS
- **Texture caching** - IndexedDB persistent cache for faster repeat visits
- **Predictive tile loading** - Prioritizes tiles based on heading and speed

## Controls

| Key | Action |
|-----|--------|
| W / Arrow Up | Pitch down (descend) |
| S / Arrow Down | Pitch up (climb) |
| A / Arrow Left | Roll left |
| D / Arrow Right | Roll right |
| Shift | Increase throttle |
| Ctrl | Decrease throttle |
| Mouse drag | Orbit camera |
| Scroll wheel | Zoom camera |
| Click | Inspect building/feature |

## Getting Started

### Prerequisites

- Node.js 22.12 or newer (24 recommended)
- npm

### Installation

```bash
npm install
```

### Development

Start the Vite frontend:

```bash
npm run dev
```

The frontend runs at http://localhost:3000.

These URL switches also work on the live site, before the `#`:

- `?fps=1` shows the frame rate, the slowest recent frame and the renderer in use
- `?perf=1` adds a button that copies a short performance report: frame times, memory, tiles and downloads. It holds no location, and nothing is sent anywhere. Reload the page to start counting again
- `?aa=0` or `?aa=1` turns edge smoothing off or on, whatever the graphics quality
- `?roads=flat`, `?roads=bridges` or `?roads=raised` paints all roads on the ground, builds only bridges in 3D, or raises streets too (by default, Low paints them and the others raise them)
- `?webgpu=0` uses WebGL

### Production Build

```bash
npm run build
```

## Architecture

```
src/
├── main.ts                    # Game loop and initialization
├── scene.ts                   # Three.js scene, camera, renderer
├── plane.ts                   # Flight physics, controls, autopilot
├── camera.ts                  # Chase camera logic
├── tile-manager.ts            # PMTiles loading and tile management
├── buildings.ts               # Building extrusion with LOD
├── building-materials.ts      # Procedural building materials
├── base-layer.ts              # Land/water polygons
├── transportation-layer.ts    # Roads rendering
├── tree-layer.ts              # Procedural tree generation
├── elevation.ts               # Terrain elevation from Terrarium tiles
├── collision.ts               # Ground/building collision detection
├── sky.ts                     # Sky dome and atmosphere
├── minimap.ts                 # MapLibre-based minimap
├── random-location.ts         # Destinations for the random button
├── search-rate-limiter.ts     # Limits location searches
├── settings.ts                # Saved settings and graphics presets
├── settings-panel.ts          # Settings dialog
├── feature-picker.ts          # Click detection on 3D features
├── feature-modal.ts           # Property display UI
├── mobile-controls.ts         # Touch controls for mobile
├── keyboard-target.ts         # Keeps typing in form controls from flying the plane
├── ui.ts                      # HUD, search
├── constants.ts               # Configuration values
│
├── ground-texture/            # Texture-based ground rendering
│   ├── ground-layer.ts        # Core tile texture rendering
│   ├── expanded-ground-layer.ts # Outer ring terrain tiles
│   ├── terrain-quad.ts        # Mesh with terrain displacement
│   ├── terrain-shader.ts      # WebGL terrain shader
│   ├── terrain-shader-tsl.ts  # WebGPU TSL shader nodes
│   └── tile-texture-cache.ts  # LRU texture cache
│
├── workers/                   # Web worker thread pool
│   ├── geometry.worker.ts     # Base layer geometry
│   ├── building-geometry.worker.ts # Building parsing and extrusion
│   ├── mvt-parse.worker.ts    # Vector tile parsing
│   ├── elevation.worker.ts    # Elevation decoding
│   ├── tree-processing.worker.ts # Tree generation
│   └── full-pipeline.worker.ts # Combined fetch+parse+render
│
├── cache/                     # Caching utilities
│   └── indexed-db-texture-cache.ts
│
└── renderer/                  # Renderer utilities
    └── renderer-factory.ts    # WebGL/WebGPU creation
```

## Data Sources

- **Buildings**: Overture Maps buildings theme (PMTiles)
- **Terrain**: Overture Maps base theme - land, water, land use (PMTiles)
- **Elevation**: AWS Terrain Tiles (Mapzen Terrarium format)
- **Transportation**: Overture Maps transportation theme (PMTiles)
- **Trees**: OSM-derived tree density data

See [ATTRIBUTION.md](ATTRIBUTION.md) for complete attribution and licensing information.

## Tech Stack

- [Three.js](https://threejs.org/) - 3D rendering (WebGL & WebGPU)
- [Vite](https://vitejs.dev/) - Build tool
- [TypeScript](https://www.typescriptlang.org/) - Type-safe JavaScript
- [PMTiles](https://protomaps.com/docs/pmtiles) - Cloud-optimized map tiles
- [Overture Maps](https://overturemaps.org/) - Open map data
- [MapLibre GL](https://maplibre.org/) - Minimap rendering

## Configuration

Key environment variables:

| Variable | Description |
|----------|-------------|
| `VITE_PMTILES_URL` | Buildings PMTiles source |
| `VITE_BASE_PMTILES_URL` | Base layer PMTiles source |
| `VITE_TRANSPORTATION_PMTILES_URL` | Roads PMTiles source |
| `VITE_DIVISIONS_PMTILES_URL` | Administrative boundaries PMTiles source |
| `VITE_PROFILING` | Enable performance profiling |
| `VITE_WORKER_BUDGET` | Optional total browser-worker budget. Automatic sizing reserves only active protocols and otherwise follows available logical cores. |
| `VITE_BUILDING_ATLAS` | Set to `false` to disable procedural building facade textures. |

By default, the app resolves Overture's latest stable release from the official
STAC catalog at startup and constructs the four PMTiles URLs from that release.
The first lookup is bounded so it cannot hold up startup indefinitely. Later
visits start immediately from the cached release and refresh it in the
background for the next session; without one, the simulator still starts and
only unavailable, non-overridden Overture themes are omitted.
If all four per-theme variables are set, the STAC lookup is skipped entirely.

Rendered ground textures are persisted with a namespace derived from the
runtime Overture sources, texture resolution, neighbor mode, renderer style,
and application build. A release or rendering change therefore cannot reuse
stale textures.

## License

MIT
