<p align="center">
  <img src="./car-sim-favicon.png" alt="Autonomous SUV simulation icon" width="128" />
</p>

<h1 align="center">Autonomous Vehicle with Obstacle Detection</h1>

<p align="center">
  <strong>Living Three.js simulation</strong> · ECE · NIT Jalandhar<br/>
  Anitesh Kumar &amp; Chetan Gururani
</p>

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/Three.js-r160-black.svg" alt="Three.js" />
  <img src="https://img.shields.io/badge/Deploy-Vercel-black.svg" alt="Vercel" />
</p>

---

## Overview

Browser-based living model of an autonomous SUV driving inside a curved tunnel. The car follows an arc-length centerline, changes lane when ultrasonics “see” a barrier or cone ahead, and short-brakes in the emergency band. Cabin modules (ESP32-CAM, Arduino Nano, TB6612, HC-SR04, motors, LEDs, pack, buck) are visible through a ghost body for teacher walkthroughs.

| Mode | Meaning (demo distances) |
|------|--------------------------|
| **LANE FOLLOW** (green) | Cruise on current lane |
| **PATH CHANGE** (amber) | Gradual ease-in-out lane change when range ≤ warn |
| **SHORT BRAKE** (red) | Stop / crawl when emergency band and other lane blocked |

Hardware legend in the UI still cites lab targets **warn ≤ 30 cm** / **emergency ≤ 12 cm**; the 3D scene uses scaled metres for visibility.

---

## Quick start (local)

```bash
cd simulation
python3 -m http.server 8765
```

Open **http://127.0.0.1:8765/** and hard-refresh after edits.

## Deploy (Vercel)

1. Import the repo in Vercel.
2. Set **Root Directory** to `simulation`.
3. Framework: **Other** (static). No build command.
4. Deploy — or from this folder: `npx vercel --prod`.

`vercel.json` sets clean URLs and long-cache headers for `/assets/*`, `/vendor/*`, and `.glb` files. Favicons are served from the simulation root (`favicon.ico`, `car-sim-favicon.png`, etc.).

---

## Controls

| Control | Action |
|---------|--------|
| Play / Pause | Toggle motion |
| Reset | Restart at path start + default forward camera |
| Architecture | Full-screen teacher page: system diagram, safety table, circuit/wiring, pin map, BOM, build steps |
| Stop & inspect | Freeze, ghost body, orbit cabin hardware |
| Ghost body | See tray modules through the shell |
| Speed slider | Demo speed scale |
| Drag / scroll / pan | OrbitControls around the car |
| Hover / click modules or BOM | Teacher card (photo or Sketchfab embed) |

---

## Scene contents

| Item | Role in sim | Count / notes |
|------|-------------|----------------|
| Tunnel road | Curved drive surface + path samples | 1 fitted GLB |
| SUV (`car.glb`) | Ego vehicle; ghost shell; spinning wheels | 1 |
| Concrete barriers | Avoidance obstacles (lane-blocked) | 7 alternating lanes |
| Traffic cones | Avoidance obstacles | 3 |
| Street lamps | Decorative posts, both sides of tunnel | **4 per side (8 total)** at sFrac 0.2 / 0.4 / 0.6 / 0.8 |
| Oncoming NPCs | Opposite-direction traffic (reuse `car.glb`) | **2** — opaque white (black glass/tires) + opaque red (black mirrors/tires); lane-change waits for a clear gap |
| Cabin hardware | Photo boards + BOM explanations | ESP32, Nano, TB6612, HC-SR04×2, motors, LEDs, 18650, LM2596 |
| Ceiling fixtures | Warm PointLights + emissive bulbs | Capped for performance |

Street lamps sit near the tunnel walls (outside travel lanes) and are **not** registered as avoidance obstacles. Oncoming cars **are** dynamic obstacles so path-change only commits when the target lane is clear.

---

## 3D assets & references

Third-party meshes keep their original licences. Project code is **MIT** (see [LICENSE](./LICENSE)).

### Environment & props

| Asset (runtime file) | What it is | Author / source | Licence |
|----------------------|------------|-----------------|---------|
| `assets/tunnel_road_fit.glb` | Curved tunnel road (fitted from Sketchfab export) | [Tunnel Road](https://sketchfab.com) Sketchfab pack used in project | See original Sketchfab listing |
| `assets/barrier_fit.glb` | Concrete road barrier (fitted) | Sketchfab **concrete road barrier** family (`road_obstacles.glb` source) | See original Sketchfab listing |
| `assets/obstacle_conus_fit.glb` | Traffic cone | [Obstacle conus](https://sketchfab.com/3d-models/obstacle-conus-9c351c8ce517403ca609c6352da7d524) by **AAAndrey** | [CC BY](https://creativecommons.org/licenses/by/4.0/) |
| `assets/street_light.glb` | Victorian street lamp post | [Street Lamp / Victorian Lamp Post - Low Poly](https://sketchfab.com/3d-models/street-lamp-victorian-lamp-post-low-poly-adeab5f156bf4f77b3732065e7abfe8e) by **[wallstreetgoat](https://sketchfab.com/wallstreetgoat)** | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| `assets/car.glb` | SUV body + wheels | Project Blender export (`car_model`) | Project / MIT code; mesh as shipped in this repo |

### Cabin / BOM references

| Item | In-sim representation | Reference |
|------|----------------------|-----------|
| ESP32-CAM | Photo board + BOM | Lab hardware photo `assets/hardware/esp32-cam.jpg` |
| Arduino Nano | Photo board + BOM | `assets/hardware/nano.jpg` |
| HC-SR04 (L/R) | Photo boards + BOM | `assets/hardware/hcsr04.jpg` |
| TB6612FNG | Photo board + Sketchfab embed in card | [TB6612FNG Motor Driver](https://sketchfab.com/3d-models/tb6612fng-motor-driver-90115d30aef34a5d80f78bb54b2945f0) by **Anson Au** (embed; Editorial / not downloadable as GLB) |
| Motors / LEDs / 18650 / LM2596 | Procedural meshes + BOM text | Project |

### Engine & tooling

| Piece | Reference |
|-------|-----------|
| Three.js (vendored r160) | [threejs.org](https://threejs.org/) — `vendor/three.module.js`, `OrbitControls`, `GLTFLoader`, `BufferGeometryUtils` |
| Performance practices | Project `3d-js-skills` guide (import maps, `setAnimationLoop`, capped lights, freeze static matrices, no per-frame allocs) |

Please keep attribution when redistributing third-party GLBs or screenshots that show them.

---

## Runtime file map (deploy)

```
simulation/
├── index.html              # App shell + favicons
├── styles.css
├── sim.js                  # Scene, path, avoidance, hardware UI
├── vercel.json
├── LICENSE                 # MIT
├── car-sim-favicon.png     # Transparent app icon
├── favicon.ico / favicon-*.png / apple-touch-icon.png
├── assets/
│   ├── tunnel_road_fit.glb
│   ├── car.glb
│   ├── barrier_fit.glb
│   ├── obstacle_conus_fit.glb
│   ├── street_light.glb
│   └── hardware/*.jpg
└── vendor/
    ├── three.module.js
    └── jsm/...
```

Raw / unused GLBs (`road_obstacles.glb`, `tunnel_road.glb`, `obstacle_conus_raw.glb`, Blender scripts, etc.) are gitignored and not required for Vercel.

---

## Behaviour notes

- Drive path: sliding-window road centers → smooth → Catmull-Rom → arc-length samples; car pose via Frenet `poseOnPath(s, laneOffset)`.
- Default camera: ahead looking at the **front** of the car (vehicle approaches the viewer); orbit pivot then follows the car.
- Lane change: timed smoothstep (~3 s); lane id commits when the change finishes.
- Wheels: spin about the car’s world lateral axle so all four roll with road speed.

---

## Licence

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

This simulation **code and project documentation** are released under the **MIT License** — see [LICENSE](./LICENSE).

**Third-party 3D models** remain under their own terms (typically CC BY / Sketchfab). Their authors are listed in [3D assets & references](#3d-assets--references) above; keep those credits when you redistribute assets or captures that include them.
