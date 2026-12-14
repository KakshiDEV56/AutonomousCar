# Autonomous SUV — living simulation

Browser Three.js demo: tunnel road, SUV with cabin hardware, barriers + traffic cones, warn / path-change / short-brake.

## Local

```bash
cd simulation
python3 -m http.server 8765
```

Open http://127.0.0.1:8765/

## Vercel

1. Import the `autonomous-car` repo in Vercel.
2. Set **Root Directory** to `simulation`.
3. Framework preset: **Other** (static). No build command.
4. Deploy.

Or from this folder:

```bash
npx vercel --prod
```

## Runtime assets (required)

- `assets/tunnel_road_fit.glb`
- `assets/car.glb`
- `assets/barrier_fit.glb`
- `assets/obstacle_conus_fit.glb` — [Obstacle conus](https://sketchfab.com/3d-models/obstacle-conus-9c351c8ce517403ca609c6352da7d524) by AAAndrey (CC-BY)
- `assets/hardware/*`
- `vendor/three.module.js` + `vendor/jsm/`
