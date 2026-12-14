/**
 * Living SUV — car.glb inside tunnel_road_fit.glb, barriers + cones on the tunnel road.
 * Safety loop: warn / path-change, short brake. Smooth velocity + steer.
 *
 * Performance follows minor/3d-js-skills: setAnimationLoop, capped lights,
 * no per-frame allocations, freeze static matrices, selective shadows.
 */
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

/** Demo distances (m). Hardware targets remain 30 cm / 12 cm in the legend. */
const WARN_M = 3.4;
const EMERGENCY_M = 1.2;
/** Lateral offset from curved tunnel centerline (interior ~7–8 m wide). */
const LANE_OFFSET = 1.05;
const CRUISE = 1.25;
const AVOID_SPEED = 0.85;
const CRAWL = 0.22;
/** Seconds for a full lane change — kept short so the drift is not huge. */
const LANE_CHANGE_S = 1.85;
/** Half-width (m) — obstacles closer than this count as blocking this lane. */
const LANE_CLEAR_LAT = 0.9;
/** Oncoming NPC cruise (m/s) along −s. */
const NPC_SPEED = 1.15;
/** Nose-to-nose half-length allowance when ranking along-path gaps (m). */
const CAR_HALF_LEN = 1.05;
/** Time-to-collision (s) that triggers path-change vs another vehicle. */
const VEHICLE_WARN_TTC = 4.2;
/** Time-to-collision (s) that forces brake / last-chance weave. */
const VEHICLE_EMERGENCY_TTC = 1.8;

/** Each part speaks for itself when selected. */
const PARTS = [
  {
    id: "esp32",
    name: "ESP32-CAM (OV2640)",
    role: "Forward vision · JPEG over UDP",
    color: 0x0f7b6c,
    image: "./assets/hardware/esp32-cam.jpg",
    about:
      "I am the ESP32-CAM with an OV2640 colour sensor. I capture the road ahead, JPEG-encode frames, and stream them over Wi-Fi/UDP to the laptop for lane detection. My camera bus uses most of the ESP32 pins, so I never drive the motors — I only forward the laptop’s steering number over UART to the Arduino Nano. My onboard white LED is just a lab illuminator.",
  },
  {
    id: "nano",
    name: "Arduino Nano",
    role: "Safety override · PWM · brake",
    color: 0x2383e2,
    image: "./assets/hardware/nano.jpg",
    about:
      "I am the Arduino Nano (ATmega328P @ 16 MHz, 5 V). I am the only board allowed to write motor PWM. Every cycle I read the two HC-SR04 ranges first; Wi-Fi steering from the ESP32 is used only if the range law allows it. If range hits the emergency band or UART goes quiet, I short-brake through the TB6612 and light the red LED. Ultrasound always beats the network.",
  },
  {
    id: "usL",
    name: "HC-SR04 (left)",
    role: "Front bumper · left 40 kHz beam",
    color: 0xcb912f,
    image: "./assets/hardware/hcsr04.jpg",
    about:
      "I am the left HC-SR04 ultrasonic ranger on the front bumper. When the Nano holds my trigger high for 10 µs I fire a 40 kHz burst; my echo pin stays high for the round-trip time t. Range is d = v·t/2 (v ≈ 343 m/s at 20 °C). I am fired in sequence with my right twin so our echoes do not mix. Together we decide warn (≤30 cm hardware) vs short-brake (≤12 cm).",
  },
  {
    id: "usR",
    name: "HC-SR04 (right)",
    role: "Front bumper · right 40 kHz beam",
    color: 0xcb912f,
    image: "./assets/hardware/hcsr04.jpg",
    about:
      "I am the right HC-SR04 ultrasonic ranger. Same 40 kHz time-of-flight as the left module. The Nano compares both beams, keeps the nearer range, and knows which side is blocked so it can steer away during path-change — or short-brake if either beam says we are inside the emergency distance.",
  },
  {
    id: "driver",
    name: "TB6612FNG",
    role: "Dual MOSFET H-bridge",
    color: 0xe03e3e,
    image: "./assets/hardware/tb6612.jpg",
    about:
      "I am the TB6612FNG dual MOSFET H-bridge. The Nano drives AIN1/AIN2/PWMA and BIN1/BIN2/PWMB; STBY must stay high or my outputs go high-Z. VM is the 7.4 V motor pack; VCC is the 5 V logic rail. For a short brake I keep PWM high and tie both direction pins of a channel together so the wheel stops electrically instead of coasting.",
    sketchfab: {
      title: "TB6612FNG Motor Driver",
      uid: "90115d30aef34a5d80f78bb54b2945f0",
      author: "Anson Au",
      authorUrl: "https://sketchfab.com/ansonau",
    },
  },
  {
    id: "motorL",
    name: "Geared DC motor L",
    role: "Left rear drivetrain",
    color: 0x787774,
    about:
      "I am the left geared brushed DC motor (≈6 V class, plastic gearbox). Direction comes from the TB6612 input pair; speed is PWM duty. Differential drive: speed up or slow relative to my right twin and the car yaws. I run from the 2S 18650 pack through the H-bridge, not from the camera board.",
  },
  {
    id: "motorR",
    name: "Geared DC motor R",
    role: "Right rear drivetrain",
    color: 0x787774,
    about:
      "I am the right geared brushed DC motor — mirror of the left drivetrain. With my twin I make the car roll, turn, and execute the Nano’s short-brake when both channels clamp. Gearbox reduces RPM so a small lab chassis can crawl and stop without wheelspin.",
  },
  {
    id: "leds",
    name: "Status LEDs",
    role: "Green / amber / red mode",
    color: 0x37352f,
    about:
      "We are the three 5 mm status LEDs (≈330 Ω series). Green = lane follow, amber = path-change, red = short-brake. The Nano drives us from the safety state table so anyone watching the demo can see which rule won. The ESP32’s white LED is separate — that one only lights the scene for the camera.",
  },
  {
    id: "batt",
    name: "18650 pack (2S)",
    role: "7.4 V motor rail",
    color: 0x787774,
    about:
      "I am the 2S 18650 Li-ion pack — nominal 7.4 V for the motor rail (VM on the TB6612). Ground is shared with the Nano, camera 5 V rail, and ultrasonics. A bulk capacitor across VM soaks motor inrush so the radio does not brown out when the wheels start.",
  },
  {
    id: "buck",
    name: "LM2596 buck",
    role: "5.0 V logic rail",
    color: 0x6940a5,
    about:
      "I am the LM2596 buck module. I take the 7.4 V pack and trim to a verified 5.0 V logic rail for the Nano, ESP32-CAM 5 V pin, and both HC-SR04 boards. Set me with a meter before anything logic-side is plugged in — an over-voltage trim will kill the 5 V parts.",
  },
];

const GHOST_OPACITY = 0.62;

const canvas = document.getElementById("viewport");
const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || "");
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !isMobile, powerPreference: "high-performance" });
renderer.setPixelRatio(Math.min(devicePixelRatio || 1, isMobile ? 1.5 : 2));
// Daylight sky outside the tunnel (interior still point-lit)
renderer.setClearColor(0x87b5d9, 1);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;

const scene = new THREE.Scene();
// Soft daylight haze — far enough that tunnel fixtures stay readable inside
scene.fog = new THREE.Fog(0xb7cfe3, 55, 210);

const camera = new THREE.PerspectiveCamera(50, 1, 0.05, 360);
camera.position.set(4.5, 2.4, 11);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.enablePan = true;
controls.screenSpacePanning = true;
controls.maxPolarAngle = Math.PI * 0.92;
controls.minPolarAngle = 0.05;
controls.minDistance = 0.28;
controls.maxDistance = 90;
controls.zoomSpeed = 1.15;
controls.target.set(0, 1.0, 0);

// Daylight skylight + sun (tunnel still gets its own point lights)
scene.add(new THREE.HemisphereLight(0xd8e7f5, 0x3d4a28, 0.72));
const sun = new THREE.DirectionalLight(0xfff1d6, 1.05);
sun.position.set(28, 48, 12);
sun.castShadow = !isMobile;
sun.shadow.mapSize.set(isMobile ? 1024 : 1536, isMobile ? 1024 : 1536);
sun.shadow.camera.near = 2;
sun.shadow.camera.far = 160;
sun.shadow.camera.left = -70;
sun.shadow.camera.right = 70;
sun.shadow.camera.top = 70;
sun.shadow.camera.bottom = -70;
sun.shadow.bias = -0.00025;
scene.add(sun);
scene.add(new THREE.AmbientLight(0xf0f4ea, 0.38));

/** Decorative outdoors only — never registered as drive obstacles. */
const outdoorRoot = new THREE.Group();
outdoorRoot.name = "outdoorScenery";
scene.add(outdoorRoot);

const carRoot = new THREE.Group();
scene.add(carRoot);
const hardwareRoot = new THREE.Group();
carRoot.add(hardwareRoot);

/** Car headlights — follow the SUV so the road ahead stays lit. */
const headLight = new THREE.SpotLight(0xfff1d6, 3.2, 32, Math.PI / 5.5, 0.4, 1.15);
headLight.position.set(0, 0.55, -0.85);
headLight.castShadow = false;
const headTarget = new THREE.Object3D();
headTarget.position.set(0, 0.15, -14);
carRoot.add(headLight);
carRoot.add(headTarget);
headLight.target = headTarget;

const partMeshes = {};
const ledMeshes = {};
const bodyMats = [];
/** Wheel spin pivots (local rotation.x) — not raw GLB meshes. */
const wheelMeshes = [];
/** Oncoming traffic: { root, wheels, s, lane, lat, speed, obstacle, laneChange }. */
const npcCars = [];
const _camLook = new THREE.Vector3();
const _boxSize = new THREE.Vector3();
const _boxCenter = new THREE.Vector3();
const _wheelCenter = new THREE.Vector3();
/** Reused path / pose results — never allocate these in the frame loop. */
const _pathA = { s: 0, z: 0, x: 0, yaw: 0, halfW: 3, tx: 0, tz: -1 };
const _pathB = { s: 0, z: 0, x: 0, yaw: 0, halfW: 3, tx: 0, tz: -1 };
const _poseA = { x: 0, z: 0, y: 0, yaw: 0, halfW: 3, tx: 0, tz: -1, pathX: 0, pathZ: 0 };
const _poseB = { x: 0, z: 0, y: 0, yaw: 0, halfW: 3, tx: 0, tz: -1, pathX: 0, pathZ: 0 };
let wheelRadius = 0.28;

const elStatRange = document.getElementById("statRange");
const elStatError = document.getElementById("statError");
const elStatSteer = document.getElementById("statSteer");
const elStatState = document.getElementById("statState");

/** Freeze static hierarchies (3d-js-skills: render-update-matrix-manual). */
function freezeStatic(root) {
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    o.matrixAutoUpdate = false;
    o.updateMatrix();
  });
}
let carLoaded = null;
let overlayPinned = false;
let hoverPartId = null;
let barrierTemplate = null;
/** Sketchfab Obstacle conus (AAAndrey) — fitted upright ~0.78 m. */
let coneTemplate = null;
/** concrete_obstacle.glb — block on the path. */
let concreteTemplate = null;
/** Sketchfab Victorian street lamp (wallstreetgoat) — fitted ~3.4 m. */
let streetLightTemplate = null;
/** Outdoor props (outside tunnel only — clouds / trees / grass). */
let cloudTemplate = null;
/** Diverse tree templates (maple + low-poly pack variants). */
let treeTemplates = [];
let grassTemplate = null;
let roadSurfaceY = 0;
let roadHalfWidth = 3.2;
let trackZMin = -40;
let trackZMax = 40;
let pathLength = 0;
/** Arc-length path samples: { s, z, x, yaw, halfW, tx, tz }. */
let pathSamples = [];
let pathLine = null;
const obstacles = [];
/** Ego registered so oncoming NPCs can path-change instead of driving through. */
const egoObstacle = { s: 0, lat: 0, lane: 1, kind: "ego", x: 0, z: 0 };
/** Yellow hardware warn band (labelled 30 cm) — ego only; hides after path-change. */
let warnBand = null;
let warnBandLabel = null;

const state = {
  playing: true,
  inspecting: false,
  speedScale: 1,
  /** Distance along tunnel centerline (m). Increases while driving. */
  s: 0,
  z: 18,
  lane: 1,
  /** Lateral offset from centerline (m), + = right of travel. */
  x: LANE_OFFSET,
  targetX: LANE_OFFSET,
  yaw: 0,
  speed: 0,
  targetSpeed: CRUISE,
  mode: "green",
  range: 9,
  errorPx: 0,
  steer: 0,
  selected: null,
  brakeHold: 0,
  ghost: true,
  ready: false,
  /** Active lane-change: { from, to, t, duration, laneTo } or null */
  laneChange: null,
};

function setLoad(p, hint) {
  document.getElementById("loadBar").style.width = `${Math.round(p * 100)}%`;
  if (hint) document.getElementById("loadHint").textContent = hint;
}

function groundObject(obj) {
  obj.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(obj);
  obj.position.y -= box.min.y;
  obj.updateMatrixWorld(true);
}

/** True if this object or any ancestor name matches `re`. */
function nameInAncestry(obj, re) {
  for (let p = obj; p; p = p.parent) {
    if (re.test((p.name || "").toLowerCase())) return true;
  }
  return false;
}

/**
 * car.glb: nodes are roda.* / Retrovisor / carr, but mesh names are Plane.* / Cube.*
 * and glass is material "VD" on the body. Classify by ancestry + material name.
 * (Keep spaces around dots+slash so this block comment is not closed early.)
 */
function classifyCarPart(o) {
  if (nameInAncestry(o, /roda|wheel|tire|tyre|rim/)) return "wheel";
  if (nameInAncestry(o, /retro|mirror|espec/)) return "mirror";
  const name = (o.name || "").toLowerCase();
  if (/glass|window|wind|vidro|para|screen|lens/.test(name)) return "glass";
  const mats = Array.isArray(o.material) ? o.material : [o.material];
  for (let i = 0; i < mats.length; i++) {
    const mn = ((mats[i] && mats[i].name) || "").toLowerCase();
    if (/^vd$|vidro|glass|window|windshield/.test(mn)) return "glass";
  }
  return "body";
}

/**
 * Wrap each roda.* node in a centered pivot so tires spin with local rotation.x.
 * Mesh-local axes and rotateOnWorldAxis were unreliable on this GLB.
 */
function wrapWheelPivots(root, out) {
  const rodas = [];
  root.traverse((o) => {
    const n = (o.name || "").toLowerCase();
    if (/^roda(\.\d+)?$/.test(n)) rodas.push(o);
  });
  root.updateMatrixWorld(true);
  for (let i = 0; i < rodas.length; i++) {
    const wheel = rodas[i];
    const parent = wheel.parent;
    if (!parent) continue;
    const box = new THREE.Box3().setFromObject(wheel);
    if (box.isEmpty()) continue;
    box.getCenter(_wheelCenter);
    parent.worldToLocal(_wheelCenter);
    const pivot = new THREE.Group();
    pivot.name = `${wheel.name}_spin`;
    parent.add(pivot);
    pivot.position.copy(_wheelCenter);
    pivot.attach(wheel);
    out.push(pivot);
  }
}

function paintPartMaterial(m, part, role, bodyColor) {
  if (!m) return m;
  const mat = role === "npc" ? m.clone() : m;
  // Wheels + side mirrors stay solid black on ego and NPCs (not ghosted with the shell)
  if (part === "wheel" || part === "mirror") {
    mat.transparent = false;
    mat.opacity = 1;
    mat.depthWrite = true;
    mat.color = new THREE.Color(0x050505);
    mat.roughness = part === "mirror" ? 0.28 : 0.92;
    mat.metalness = part === "mirror" ? 0.65 : 0.05;
    mat.emissive = new THREE.Color(0x000000);
    if (mat.map) mat.map = null;
    mat.needsUpdate = true;
  } else if (role === "npc") {
    mat.transparent = false;
    mat.opacity = 1;
    mat.depthWrite = true;
    if (part === "glass") {
      mat.color = new THREE.Color(0x050505);
      mat.roughness = 0.12;
      mat.metalness = 0.08;
      mat.emissive = new THREE.Color(0x000000);
      if (mat.map) mat.map = null;
    } else {
      mat.color = new THREE.Color(bodyColor);
      mat.roughness = 0.45;
      mat.metalness = 0.15;
      if (mat.map) mat.map = null;
    }
    mat.needsUpdate = true;
  } else {
    // Ego body + cabin glass: ghostable so Stop & inspect can see hardware
    bodyMats.push(mat);
    mat.transparent = true;
    mat.depthWrite = true;
    mat.opacity = state.ghost ? GHOST_OPACITY : 1;
  }
  if (mat.map) mat.map.colorSpace = THREE.SRGBColorSpace;
  return mat;
}

/**
 * Orient + scale car.glb. Ego uses ghostable bodyMats; NPCs get opaque paint.
 * @param {object} opts
 * @param {"ego"|"npc"} [opts.role]
 * @param {number} [opts.bodyColor] hex body paint for NPCs
 * @param {THREE.Object3D[]} [opts.wheelsOut] collect wheel spin pivots
 */
function fitAndOrientCar(sceneIn, opts = {}) {
  const role = opts.role || "ego";
  const bodyColor = opts.bodyColor ?? 0xffffff;
  const wheelsOut = opts.wheelsOut || (role === "ego" ? wheelMeshes : []);

  const wrapper = new THREE.Group();
  wrapper.add(sceneIn);

  const box = new THREE.Box3().setFromObject(wrapper);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);
  sceneIn.position.sub(center);

  const box2 = new THREE.Box3().setFromObject(wrapper);
  box2.getSize(size);
  // Long axis → local Z. Ry(+π/2) maps +X → -Z, which is travel-forward at yaw 0.
  // Do NOT add π — that was driving the car in reverse.
  if (size.x >= size.z) wrapper.rotation.y = Math.PI / 2;

  const box3 = new THREE.Box3().setFromObject(wrapper);
  box3.getSize(size);
  wrapper.scale.setScalar(1.95 / Math.max(size.x, size.z));
  groundObject(wrapper);

  if (role === "ego") wheelMeshes.length = 0;

  wrapper.traverse((o) => {
    const name = (o.name || "").toLowerCase();
    // grade3/grade2/Cube.001 are broken grille leftovers — tall vertical stick on the nose
    if (/^grade[23]$|^cube\.001$/.test(name)) {
      o.visible = false;
      return;
    }
    if (!o.isMesh || !o.material) return;
    o.castShadow = true;
    o.receiveShadow = true;
    const part = classifyCarPart(o);
    const srcMats = Array.isArray(o.material) ? o.material : [o.material];
    const outMats = srcMats.map((orig) => paintPartMaterial(orig, part, role, bodyColor));
    o.material = Array.isArray(o.material) ? outMats : outMats[0];
  });

  wrapWheelPivots(wrapper, wheelsOut);

  // Measure tire radius from the first wheel pivot bbox (after scale/ground)
  if (role === "ego" && wheelMeshes.length) {
    const wb = new THREE.Box3().setFromObject(wheelMeshes[0]);
    const ws = new THREE.Vector3();
    wb.getSize(ws);
    // After orient, wheel thin axis is width; radius ≈ half of the larger of Y/Z
    wheelRadius = Math.max(0.12, Math.max(ws.y, ws.z) * 0.5);
  }

  return wrapper;
}

/**
 * Two oncoming cars (white + red) traveling −s on opposite heading.
 * Registered as dynamic obstacles so lane-change waits for a clear gap.
 */
function spawnNpcCars(carGltfScene) {
  while (npcCars.length) {
    const old = npcCars.pop();
    scene.remove(old.root);
  }

  const specs = [
    { bodyColor: 0xf2f2f2, lane: -1, sFrac: 0.42, speed: NPC_SPEED },
    { bodyColor: 0xc62828, lane: 1, sFrac: 0.68, speed: NPC_SPEED * 0.95 },
  ];

  specs.forEach((spec) => {
    const wheels = [];
    const root = new THREE.Group();
    const mesh = fitAndOrientCar(carGltfScene.clone(true), {
      role: "npc",
      bodyColor: spec.bodyColor,
      wheelsOut: wheels,
    });
    root.add(mesh);
    scene.add(root);

    const laneW = Math.min(LANE_OFFSET, roadHalfWidth * 0.28);
    const lat = spec.lane * laneW;
    const s0 = THREE.MathUtils.clamp(pathLength * spec.sFrac, 20, pathLength - 20);
    const obstacle = {
      s: s0,
      lat,
      lane: spec.lane,
      kind: "npc",
      x: 0,
      z: 0,
    };
    obstacles.push(obstacle);
    npcCars.push({
      root,
      wheels,
      s: s0,
      lane: spec.lane,
      lat,
      speed: spec.speed,
      cruise: spec.speed,
      obstacle,
      laneChange: null,
      yieldForEgo: false,
    });
  });

  updateNpcCars(0);
  console.info(`[npc] oncoming ×2, wheels=${npcCars.map((n) => n.wheels.length).join(",")}`);
}

/** Live lateral offset (current pose — for same-lane / no-pass checks). */
function liveLat(o) {
  if (o.kind === "ego") return state.x;
  if (o.kind === "npc") {
    for (let i = 0; i < npcCars.length; i++) {
      if (npcCars[i].obstacle === o) return npcCars[i].lat;
    }
  }
  return o.lat ?? (o.lane ?? 0) * Math.min(LANE_OFFSET, roadHalfWidth * 0.28);
}

/** Lateral corridor reserved by a dynamic agent (includes lane-change target). */
function agentLat(o) {
  if (o.kind === "ego") {
    if (state.laneChange) return state.laneChange.to;
    return state.x;
  }
  if (o.kind === "npc") {
    for (let i = 0; i < npcCars.length; i++) {
      const n = npcCars[i];
      if (n.obstacle !== o) continue;
      if (n.laneChange) return n.laneChange.to;
      return n.lat;
    }
  }
  return o.lat ?? (o.lane ?? 0) * Math.min(LANE_OFFSET, roadHalfWidth * 0.28);
}

function isVehicleKind(kind) {
  return kind === "npc" || kind === "ego";
}

/** True while ego still overlaps this NPC's lane enough that they must not pass. */
function egoStillInNpcLane(npc) {
  return Math.abs(state.x - npc.lat) <= LANE_CLEAR_LAT;
}

/**
 * Ahead threat for an NPC traveling −s.
 * Vehicles use time-to-collision so head-ons trigger a path-change early.
 */
function npcSenseAhead(npc) {
  let bestRange = 9;
  let bestKind = null;
  const mySpeed = Math.max(npc.speed, npc.cruise * 0.4, 0.2);
  for (let i = 0; i < obstacles.length; i++) {
    const o = obstacles[i];
    if (o === npc.obstacle) continue;
    const ds = npc.s - (o.s ?? 0) - CAR_HALF_LEN;
    if (ds < -0.4) continue;
    if (Math.abs(liveLat(o) - npc.lat) > LANE_CLEAR_LAT) continue;
    let range = Math.max(0, ds);
    if (isVehicleKind(o.kind)) {
      // Ego (and any +s traveler) closes; other −s NPCs are same-direction.
      const theirSpeed = o.kind === "ego" ? Math.max(state.speed, 0.2) : 0.05;
      const closing = mySpeed + (o.kind === "ego" ? theirSpeed : 0);
      const ttc = range / Math.max(closing, 0.2);
      if (o.kind === "ego") {
        range = ttc * npc.cruise; // comparable to WARN_M / EMERGENCY_M
      } else {
        // Same-direction NPC ahead: use raw gap
        range = Math.max(0, ds);
      }
    }
    if (range < bestRange) {
      bestRange = range;
      bestKind = o.kind || "static";
    }
  }
  return { range: bestRange, kind: bestKind };
}

/** Other lane clear along NPC travel (−s). Vehicles reserve their destination lat. */
function npcLaneIsClear(npc, laneId, sHi, sLo) {
  const laneLat = laneId * Math.min(LANE_OFFSET, pathAtS(npc.s, _pathA).halfW * 0.28);
  const lo = Math.min(sHi, sLo);
  const hi = Math.max(sHi, sLo);
  for (let i = 0; i < obstacles.length; i++) {
    const o = obstacles[i];
    if (o === npc.obstacle) continue;
    if (Math.abs(agentLat(o) - laneLat) > LANE_CLEAR_LAT * 0.85) continue;
    const os = o.s ?? 0;
    if (isVehicleKind(o.kind)) {
      // Block if we would meet them in this lane during the weave
      if (o.kind === "ego") {
        const ds = npc.s - os;
        if (ds < -2) continue;
        const closing = Math.max(npc.cruise, 0.2) + Math.max(state.speed, 0.2);
        const meetIn = ds / closing;
        if (meetIn >= 0 && meetIn < LANE_CHANGE_S + 1.2) return false;
      }
      if (os >= lo - 1.5 && os <= hi + 1.5) return false;
      continue;
    }
    if (os >= lo - 0.5 && os <= hi + 0.5) return false;
  }
  return true;
}

function beginNpcLaneChange(npc, laneTo, latTo) {
  if (npc.laneChange) return;
  if (npc.lane === laneTo && Math.abs(npc.lat - latTo) < 0.05) return;
  npc.laneChange = {
    from: npc.lat,
    to: latTo,
    t: 0,
    duration: LANE_CHANGE_S / Math.max(0.7, state.speedScale || 1),
    laneTo,
  };
}

function planNpc(npc, dt) {
  const scale = state.speedScale || 1;
  const laneW = Math.min(LANE_OFFSET, pathAtS(npc.s, _pathA).halfW * 0.28);

  if (npc.laneChange) {
    const lc = npc.laneChange;
    lc.t += dt;
    const u = smoothstep(lc.t / Math.max(lc.duration, 0.01));
    npc.lat = lerp(lc.from, lc.to, u);
    const steer = Math.sin(u * Math.PI) * Math.sign(lc.to - lc.from || 1) * 0.42;
    npc.speed = npc.cruise * 0.72 * scale;
    if (lc.t >= lc.duration) {
      npc.lat = lc.to;
      npc.lane = lc.laneTo;
      npc.laneChange = null;
      npc.speed = npc.cruise * scale;
      return 0;
    }
    return steer;
  }

  const threat = npcSenseAhead(npc);
  const range = threat.range;

  // Same-line head-on with ego: STOP and hold this lane until ego has woven clear,
  // then resume — never drive through the autonomous car.
  if (threat.kind === "ego") {
    if (egoStillInNpcLane(npc) || range <= VEHICLE_WARN_TTC * npc.cruise) {
      npc.yieldForEgo = true;
      npc.speed = 0;
      return 0;
    }
    npc.yieldForEgo = false;
    npc.speed = npc.cruise * scale;
    return 0;
  }

  // Barriers / cones / other same-direction traffic — weave or slow
  if (range <= WARN_M) {
    const other = -npc.lane;
    const lookLo = npc.s - Math.max(WARN_M + 2, npc.cruise * LANE_CHANGE_S + 2.5);
    if (npcLaneIsClear(npc, other, npc.s + 1.0, lookLo)) {
      beginNpcLaneChange(npc, other, other * laneW);
      npc.speed = npc.cruise * 0.7 * scale;
    } else if (range <= EMERGENCY_M) {
      npc.speed = Math.max(0.12, npc.cruise * 0.22) * scale;
    } else {
      npc.speed = npc.cruise * 0.5 * scale;
    }
  } else {
    npc.speed = npc.cruise * scale;
  }
  return 0;
}

/**
 * Keep ego and NPCs from sliding through each other on the same line.
 * Zeros closing speed and clamps along-track s so shells never occupy the same gap
 * (one frame of high relative speed must not tunnel past minGap).
 */
function enforceNoPassThrough() {
  const minGap = CAR_HALF_LEN * 2.35;
  let npcPoseDirty = false;
  for (let i = 0; i < npcCars.length; i++) {
    const npc = npcCars[i];
    if (Math.abs(npc.lat - state.x) > LANE_CLEAR_LAT) continue;
    const gap = npc.s - state.s; // >0: NPC still ahead of ego along +s
    if (Math.abs(gap) >= minGap) continue;

    // Separate about the midpoint; preserve who was ahead when possible
    const mid = (npc.s + state.s) * 0.5;
    if (gap >= 0) {
      state.s = mid - minGap * 0.5;
      npc.s = mid + minGap * 0.5;
    } else {
      // Already crossed on paper — push back apart without swapping order
      state.s = mid + minGap * 0.5;
      npc.s = mid - minGap * 0.5;
    }
    state.speed = 0;
    if (state.targetSpeed > 0 && !state.laneChange) state.targetSpeed = 0;
    npc.speed = 0;
    npc.yieldForEgo = true;
    npc.obstacle.s = npc.s;
    npcPoseDirty = true;
  }
  if (npcPoseDirty) {
    for (let i = 0; i < npcCars.length; i++) {
      const npc = npcCars[i];
      const pose = poseOnPath(npc.s, npc.lat, _poseB);
      npc.root.position.set(pose.x, pose.y, pose.z);
      npc.obstacle.x = pose.x;
      npc.obstacle.z = pose.z;
    }
  }
}

function updateEgoObstacle() {
  egoObstacle.s = state.s;
  egoObstacle.lat = state.x;
  egoObstacle.lane = state.laneChange ? state.laneChange.laneTo : state.lane;
  egoObstacle.x = carRoot.position.x;
  egoObstacle.z = carRoot.position.z;
}

function updateNpcCars(dt) {
  if (!npcCars.length || !pathSamples.length) return;
  updateEgoObstacle();
  const moving = dt > 0 && state.playing && !state.inspecting;
  for (let i = 0; i < npcCars.length; i++) {
    const npc = npcCars[i];
    let steerBump = 0;
    if (moving) {
      steerBump = planNpc(npc, dt);
      npc.s -= npc.speed * dt;
      if (npc.s < 8) {
        npc.s = pathLength - 10;
        npc.laneChange = null;
      }
    }
    const pose = poseOnPath(npc.s, npc.lat, _poseB);
    npc.root.position.set(pose.x, pose.y, pose.z);
    // Face opposite travel (+π); yaw into the lane change so it is not a slide
    npc.root.rotation.y = pose.yaw + Math.PI - steerBump;
    npc.root.rotation.z = -steerBump * 0.5;
    npc.obstacle.s = npc.s;
    npc.obstacle.lat = npc.lat;
    npc.obstacle.lane = npc.lane;
    npc.obstacle.x = pose.x;
    npc.obstacle.z = pose.z;

    if (moving) {
      const spin = (Math.abs(npc.speed) / Math.max(wheelRadius, 0.05)) * dt;
      for (let w = 0; w < npc.wheels.length; w++) {
        npc.wheels[w].rotation.x += spin;
      }
    }
  }
}

function collectRoadVerts(root) {
  root.updateMatrixWorld(true);
  const verts = [];
  const tmp = new THREE.Vector3();
  root.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    const pos = o.geometry.attributes.position;
    if (!pos) return;
    for (let i = 0; i < pos.count; i++) {
      tmp.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
      if (tmp.y > 0.45) continue;
      verts.push(tmp.x, tmp.z);
    }
  });
  return verts;
}

/** Sliding-window road center → smoothed polyline → arc-length path (follows real curve). */
function buildDrivePath(root) {
  const verts = collectRoadVerts(root);
  let zMin = Infinity;
  let zMax = -Infinity;
  for (let i = 1; i < verts.length; i += 2) {
    zMin = Math.min(zMin, verts[i]);
    zMax = Math.max(zMax, verts[i]);
  }

  const raw = [];
  const win = 5;
  for (let z = zMin + 1; z <= zMax - 1; z += 1.0) {
    let xmin = Infinity;
    let xmax = -Infinity;
    let n = 0;
    for (let i = 0; i < verts.length; i += 2) {
      const vz = verts[i + 1];
      if (vz < z - win || vz > z + win) continue;
      const vx = verts[i];
      xmin = Math.min(xmin, vx);
      xmax = Math.max(xmax, vx);
      n++;
    }
    if (n < 6 || xmax - xmin < 3) continue;
    raw.push({ z, x: (xmin + xmax) * 0.5, halfW: (xmax - xmin) * 0.5 });
  }

  if (raw.length < 6) {
    console.warn("[tunnel] sparse road verts — straight fallback");
    return {
      samples: [
        { s: 0, z: zMin + 5, x: 0, yaw: 0, halfW: 3, tx: 0, tz: -1 },
        { s: Math.max(20, zMax - zMin - 10), z: zMax - 5, x: 0, yaw: 0, halfW: 3, tx: 0, tz: -1 },
      ],
      length: Math.max(20, zMax - zMin - 10),
      halfW: 3,
      zMin: zMin + 5,
      zMax: zMax - 5,
    };
  }

  // Drive from high Z toward low Z (into the tunnel)
  const ordered = raw.slice().sort((a, b) => b.z - a.z);

  // Smooth centerline X (and halfW) so the car does not jitter on the curve
  const smoothed = ordered.map((p) => ({ ...p }));
  for (let pass = 0; pass < 5; pass++) {
    const next = smoothed.map((p) => ({ ...p }));
    for (let i = 1; i < smoothed.length - 1; i++) {
      next[i].x = (smoothed[i - 1].x + smoothed[i].x * 2 + smoothed[i + 1].x) / 4;
      next[i].halfW = (smoothed[i - 1].halfW + smoothed[i].halfW * 2 + smoothed[i + 1].halfW) / 4;
    }
    for (let i = 1; i < smoothed.length - 1; i++) {
      smoothed[i].x = next[i].x;
      smoothed[i].halfW = next[i].halfW;
    }
  }

  // Densify with Catmull-Rom between measured points (~0.5 m steps)
  const dense = [];
  for (let i = 0; i < smoothed.length - 1; i++) {
    const p0 = smoothed[Math.max(0, i - 1)];
    const p1 = smoothed[i];
    const p2 = smoothed[i + 1];
    const p3 = smoothed[Math.min(smoothed.length - 1, i + 2)];
    const segLen = Math.hypot(p2.x - p1.x, p2.z - p1.z);
    const subdiv = Math.max(3, Math.ceil(segLen / 0.5));
    for (let k = 0; k < subdiv; k++) {
      const t = k / subdiv;
      dense.push({
        x: catmull(p0.x, p1.x, p2.x, p3.x, t),
        z: catmull(p0.z, p1.z, p2.z, p3.z, t),
        halfW: p1.halfW * (1 - t) + p2.halfW * t,
      });
    }
  }
  const last = smoothed[smoothed.length - 1];
  dense.push({ x: last.x, z: last.z, halfW: last.halfW });

  const samples = [];
  let sAcc = 0;
  for (let i = 0; i < dense.length; i++) {
    const cur = dense[i];
    let tx;
    let tz;
    if (i === 0) {
      tx = dense[1].x - cur.x;
      tz = dense[1].z - cur.z;
    } else if (i === dense.length - 1) {
      tx = cur.x - dense[i - 1].x;
      tz = cur.z - dense[i - 1].z;
    } else {
      tx = dense[i + 1].x - dense[i - 1].x;
      tz = dense[i + 1].z - dense[i - 1].z;
    }
    const len = Math.hypot(tx, tz) || 1;
    tx /= len;
    tz /= len;
    // Object yaw 0 faces -Z → world forward = (-sin(yaw), -cos(yaw))
    const yaw = Math.atan2(-tx, -tz);

    if (i > 0) {
      sAcc += Math.hypot(cur.x - dense[i - 1].x, cur.z - dense[i - 1].z);
    }
    samples.push({ s: sAcc, z: cur.z, x: cur.x, yaw, halfW: cur.halfW, tx, tz });
  }

  // Unwrap yaw so lerp along the path never jumps ±π
  for (let i = 1; i < samples.length; i++) {
    let d = samples[i].yaw - samples[i - 1].yaw;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    samples[i].yaw = samples[i - 1].yaw + d;
  }

  const halfW = samples.reduce((sum, p) => sum + p.halfW, 0) / samples.length;

  return {
    samples,
    length: sAcc,
    halfW,
    zMin: Math.min(samples[0].z, samples[samples.length - 1].z),
    zMax: Math.max(samples[0].z, samples[samples.length - 1].z),
  };
}

function catmull(p0, p1, p2, p3, t) {
  const t2 = t * t;
  const t3 = t2 * t;
  return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
}

function pathAtS(s, out = _pathA) {
  if (!pathSamples.length) {
    out.s = 0;
    out.z = 0;
    out.x = 0;
    out.yaw = 0;
    out.halfW = roadHalfWidth;
    out.tx = 0;
    out.tz = -1;
    return out;
  }
  const first = pathSamples[0];
  const last = pathSamples[pathSamples.length - 1];
  if (s <= first.s) {
    out.s = first.s;
    out.z = first.z;
    out.x = first.x;
    out.yaw = first.yaw;
    out.halfW = first.halfW;
    out.tx = first.tx;
    out.tz = first.tz;
    return out;
  }
  if (s >= last.s) {
    out.s = last.s;
    out.z = last.z;
    out.x = last.x;
    out.yaw = last.yaw;
    out.halfW = last.halfW;
    out.tx = last.tx;
    out.tz = last.tz;
    return out;
  }
  let lo = 0;
  let hi = pathSamples.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pathSamples[mid].s < s) lo = mid;
    else hi = mid;
  }
  const a = pathSamples[lo];
  const b = pathSamples[hi];
  const t = (s - a.s) / Math.max(b.s - a.s, 1e-6);
  let tx = a.tx + (b.tx - a.tx) * t;
  let tz = a.tz + (b.tz - a.tz) * t;
  const len = Math.hypot(tx, tz) || 1;
  tx /= len;
  tz /= len;
  out.s = s;
  out.z = a.z + (b.z - a.z) * t;
  out.x = a.x + (b.x - a.x) * t;
  out.yaw = a.yaw + (b.yaw - a.yaw) * t;
  out.halfW = a.halfW + (b.halfW - a.halfW) * t;
  out.tx = tx;
  out.tz = tz;
  return out;
}

/** World pose on the curved road for lateral offset (m). */
function poseOnPath(s, laneOffset, out = _poseA) {
  const p = pathAtS(s, _pathB);
  // Right of travel in XZ for tangent (tx, tz)
  const nx = p.tz;
  const nz = -p.tx;
  out.x = p.x + laneOffset * nx;
  out.z = p.z + laneOffset * nz;
  out.y = roadSurfaceY;
  out.yaw = p.yaw;
  out.halfW = p.halfW;
  out.tx = p.tx;
  out.tz = p.tz;
  out.pathX = p.x;
  out.pathZ = p.z;
  return out;
}

function addTunnelLights() {
  // Cap dynamic lights (3d-js-skills: lighting-limit-lights) — fewer, brighter fixtures
  const MAX_LIGHTS = isMobile ? 6 : 10;
  if (!pathSamples.length) return;
  const bulbGeo = new THREE.SphereGeometry(0.08, 8, 8);
  const bulbMat = new THREE.MeshStandardMaterial({
    color: 0xffe6c0,
    emissive: 0xffc878,
    emissiveIntensity: 1.8,
    roughness: 0.35,
  });
  const endS = pathSamples[pathSamples.length - 1].s;
  for (let i = 0; i < MAX_LIGHTS; i++) {
    const p = pathAtS(((i + 0.5) / MAX_LIGHTS) * endS, _pathA);
    const ceiling = new THREE.PointLight(0xffe2b5, isMobile ? 3.6 : 3.2, 30, 1.35);
    ceiling.position.set(p.x, roadSurfaceY + 3.45, p.z);
    scene.add(ceiling);

    const bulb = new THREE.Mesh(bulbGeo, bulbMat);
    bulb.position.copy(ceiling.position);
    bulb.castShadow = false;
    bulb.receiveShadow = false;
    bulb.frustumCulled = true;
    scene.add(bulb);
    freezeStatic(bulb);
  }
}

function clearPathGuide() {
  if (!pathLine) return;
  scene.remove(pathLine);
  pathLine.geometry.dispose();
  pathLine.material.dispose();
  pathLine = null;
}

function fitTunnelRoad(gltfScene) {
  const wrapper = new THREE.Group();
  wrapper.add(gltfScene);

  const box0 = new THREE.Box3().setFromObject(wrapper);
  const size = new THREE.Vector3();
  box0.getSize(size);

  if (size.y >= size.x && size.y >= size.z) {
    wrapper.rotation.x = -Math.PI / 2;
  } else if (size.x > size.z * 1.2 && size.x > size.y) {
    wrapper.rotation.y = Math.PI / 2;
  }

  wrapper.updateMatrixWorld(true);
  const box1 = new THREE.Box3().setFromObject(wrapper);
  box1.getSize(size);
  if (size.y < 2.5) wrapper.scale.setScalar(5 / Math.max(size.y, 0.01));

  groundObject(wrapper);

  wrapper.traverse((o) => {
    if (!o.isMesh) return;
    // Tunnel is static — receive only (selective shadows)
    o.castShadow = false;
    o.receiveShadow = true;
    o.frustumCulled = true;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    mats.forEach((m) => {
      if (!m) return;
      if (m.map) m.map.colorSpace = THREE.SRGBColorSpace;
      m.side = THREE.DoubleSide; // interior visible from inside
    });
  });

  const path = buildDrivePath(wrapper);
  pathSamples = path.samples;
  pathLength = path.length;
  roadHalfWidth = path.halfW;
  trackZMin = path.zMin;
  trackZMax = path.zMax;
  roadSurfaceY = 0;

  scene.add(wrapper);
  freezeStatic(wrapper);
  addTunnelLights();
  clearPathGuide(); // no debug centerline — car already follows the curve

  console.info("[tunnel path]", {
    samples: pathSamples.length,
    length: +pathLength.toFixed(1),
    halfW: +roadHalfWidth.toFixed(2),
    yaw0: pathSamples[0]?.yaw,
    yawMid: pathSamples[pathSamples.length >> 1]?.yaw,
  });

  return wrapper;
}

function makeBoard(w, h, d, color) {
  return new THREE.Mesh(
    new THREE.BoxGeometry(w, h, d),
    new THREE.MeshStandardMaterial({ color, roughness: 0.45, metalness: 0.25 })
  );
}

function loadTexture(url) {
  return new Promise((resolve, reject) => {
    new THREE.TextureLoader().load(
      url,
      (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
        resolve(tex);
      },
      undefined,
      reject
    );
  });
}

/** Fit a GLB prop so its longest edge ≈ maxDim metres, grounded on local Y. */
function fitGltfProp(gltfScene, maxDim) {
  // Normalize weird Sketchfab / negative scales so Box3 is trustworthy
  gltfScene.traverse((o) => {
    if (!o.isMesh && !o.isObject3D) return;
    if (o.scale) {
      o.scale.x = Math.abs(o.scale.x) || 1;
      o.scale.y = Math.abs(o.scale.y) || 1;
      o.scale.z = Math.abs(o.scale.z) || 1;
    }
  });
  gltfScene.updateMatrixWorld(true);

  const wrapper = new THREE.Group();
  wrapper.add(gltfScene);
  wrapper.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(wrapper);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);
  if (!Number.isFinite(size.x) || size.length() < 1e-8) {
    console.warn("[fitGltfProp] empty bbox", size);
    return null;
  }
  gltfScene.position.sub(center);
  const longest = Math.max(size.x, size.y, size.z, 1e-6);
  wrapper.scale.setScalar(maxDim / longest);
  wrapper.updateMatrixWorld(true);
  const grounded = new THREE.Box3().setFromObject(wrapper);
  wrapper.position.y -= grounded.min.y;
  wrapper.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.receiveShadow = true;
    o.renderOrder = 3;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    mats.forEach((m) => {
      if (!m) return;
      if (m.map) m.map.colorSpace = THREE.SRGBColorSpace;
      m.side = THREE.DoubleSide;
      m.depthWrite = true;
      m.transparent = false;
      m.opacity = 1;
    });
  });
  return wrapper;
}

async function loadGltf(url) {
  const loader = new GLTFLoader();
  return new Promise((resolve, reject) => loader.load(url, resolve, undefined, reject));
}

async function makePhotoModule(imgUrl, w, d, h = 0.008, fallbackColor = 0x1a1a1a) {
  const g = new THREE.Group();
  const base = makeBoard(w, h, d, fallbackColor);
  base.renderOrder = 3;
  g.add(base);
  try {
    const tex = await loadTexture(imgUrl);
    const face = new THREE.Mesh(
      new THREE.PlaneGeometry(w * 0.94, d * 0.94),
      new THREE.MeshStandardMaterial({
        map: tex,
        roughness: 0.5,
        metalness: 0.05,
        emissive: 0x222222,
        emissiveIntensity: 0.15,
      })
    );
    face.rotation.x = -Math.PI / 2;
    face.position.y = h * 0.5 + 0.001;
    face.renderOrder = 4;
    g.add(face);
  } catch (err) {
    console.warn("photo module texture failed", imgUrl, err);
  }
  return g;
}

function makeMotor() {
  const g = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.CylinderGeometry(0.024, 0.024, 0.07, 20),
    new THREE.MeshStandardMaterial({ color: 0x90a4ae, metalness: 0.55, roughness: 0.4 })
  );
  body.rotation.z = Math.PI / 2;
  body.renderOrder = 3;
  const gear = new THREE.Mesh(
    new THREE.BoxGeometry(0.036, 0.04, 0.036),
    new THREE.MeshStandardMaterial({ color: 0xffc107, roughness: 0.55, metalness: 0.1 })
  );
  gear.position.x = 0.05;
  gear.renderOrder = 3;
  g.add(body, gear);
  return g;
}

async function placeHardware(carLength = 1.95, carWidth = 0.85) {
  while (hardwareRoot.children.length) hardwareRoot.remove(hardwareRoot.children[0]);
  Object.keys(partMeshes).forEach((k) => delete partMeshes[k]);
  Object.keys(ledMeshes).forEach((k) => delete ledMeshes[k]);

  // Sit modules clearly inside the cabin volume (above floor, under roof)
  const floorY = 0.34;
  const cabinZ = 0.05;
  const rearZ = carLength * 0.22;

  const tray = new THREE.Mesh(
    new THREE.BoxGeometry(carWidth * 0.62, 0.012, carLength * 0.36),
    new THREE.MeshStandardMaterial({
      color: 0x3d3d38,
      roughness: 0.7,
      metalness: 0.1,
      emissive: 0x111111,
      emissiveIntensity: 0.2,
    })
  );
  tray.position.set(0, floorY - 0.02, cabinZ);
  tray.renderOrder = 2;
  hardwareRoot.add(tray);

  function add(id, obj, x, y, z, rotY = 0) {
    obj.userData.partId = id;
    obj.traverse((c) => {
      if (c.isMesh) {
        c.userData.partId = id;
        c.renderOrder = Math.max(c.renderOrder || 0, 3);
      }
    });
    obj.position.set(x, y, z);
    obj.rotation.y = rotY;
    hardwareRoot.add(obj);
    partMeshes[id] = obj;
  }

  // Everything stays on the cabin tray — nothing mounted on the bumper/nose
  const espBoard = await makePhotoModule("./assets/hardware/esp32-cam.jpg", 0.09, 0.07, 0.01, 0x1b5e20);
  const nanoBoard = await makePhotoModule("./assets/hardware/nano.jpg", 0.048, 0.09, 0.01, 0x1565c0);
  const drvBoard = await makePhotoModule("./assets/hardware/tb6612.jpg", 0.075, 0.06, 0.011, 0xb71c1c);
  const usBoardL = await makePhotoModule("./assets/hardware/hcsr04.jpg", 0.07, 0.035, 0.01, 0x2e7d32);
  const usBoardR = await makePhotoModule("./assets/hardware/hcsr04.jpg", 0.07, 0.035, 0.01, 0x2e7d32);

  add("esp32", espBoard, 0, floorY, cabinZ - 0.06, 0);
  add("usL", usBoardL, -carWidth * 0.22, floorY, cabinZ + 0.08, 0);
  add("usR", usBoardR, carWidth * 0.22, floorY, cabinZ + 0.08, 0);
  add("nano", nanoBoard, -0.13, floorY, cabinZ + 0.02, 0);
  add("driver", drvBoard, 0.13, floorY, cabinZ + 0.05, 0);

  const buck = makeBoard(0.05, 0.012, 0.035, 0x6a1b9a);
  buck.renderOrder = 3;
  add("buck", buck, 0.13, floorY, cabinZ - 0.11);

  const batt = new THREE.Group();
  [-0.02, 0.02].forEach((x) => {
    const cell = new THREE.Mesh(
      new THREE.CylinderGeometry(0.015, 0.015, 0.09, 20),
      new THREE.MeshStandardMaterial({
        color: 0x455a64,
        metalness: 0.45,
        roughness: 0.35,
        emissive: 0x222222,
        emissiveIntensity: 0.1,
      })
    );
    cell.rotation.z = Math.PI / 2;
    cell.position.set(x, 0.015, 0);
    cell.renderOrder = 3;
    batt.add(cell);
  });
  add("batt", batt, 0, floorY, rearZ);

  add("motorL", makeMotor(), -carWidth * 0.34, 0.24, rearZ);
  add("motorR", makeMotor(), carWidth * 0.34, 0.24, rearZ);

  const leds = new THREE.Group();
  [
    ["green", 0x0f7b6c, -0.04],
    ["amber", 0xcb912f, 0],
    ["red", 0xe03e3e, 0.04],
  ].forEach(([name, color, x]) => {
    const led = new THREE.Mesh(
      new THREE.SphereGeometry(0.014, 14, 14),
      new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.55 })
    );
    led.position.set(x, 0, 0);
    led.renderOrder = 4;
    leds.add(led);
    ledMeshes[name] = led;
  });
  // Keep status LEDs low on the tray — not a tall stack in front of the cabin
  add("leds", leds, 0, floorY + 0.04, cabinZ - 0.02);

  hardwareRoot.visible = true;
  console.info("[hardware]", Object.keys(partMeshes), "children", hardwareRoot.children.length);
}

/** Build the ego-only yellow warn line + "30 cm" label (demo distance = WARN_M). */
function createWarnBand() {
  const root = new THREE.Group();
  root.name = "warnBand30cm";
  root.visible = false;

  const half = 0.85;
  const mat = new THREE.LineBasicMaterial({
    color: 0xf5c518,
    transparent: true,
    opacity: 0.95,
    depthTest: true,
  });
  const cross = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(-half, 0.06, 0),
    new THREE.Vector3(half, 0.06, 0),
  ]);
  root.add(new THREE.Line(cross, mat));
  // Short ticks so the band reads on the road, not only as a hairline
  const tickL = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(-half, 0.06, -0.12),
    new THREE.Vector3(-half, 0.06, 0.12),
  ]);
  const tickR = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(half, 0.06, -0.12),
    new THREE.Vector3(half, 0.06, 0.12),
  ]);
  root.add(new THREE.Line(tickL, mat));
  root.add(new THREE.Line(tickR, mat));

  const glow = new THREE.Mesh(
    new THREE.PlaneGeometry(half * 2.05, 0.14),
    new THREE.MeshBasicMaterial({
      color: 0xf5c518,
      transparent: true,
      opacity: 0.35,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
  );
  glow.rotation.x = -Math.PI / 2;
  glow.position.y = 0.03;
  root.add(glow);

  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 160;
  const ctx = c.getContext("2d");
  ctx.clearRect(0, 0, 512, 160);
  ctx.fillStyle = "rgba(255, 248, 220, 0.94)";
  roundRect(ctx, 24, 28, 464, 104, 16);
  ctx.fill();
  ctx.strokeStyle = "#d4a017";
  ctx.lineWidth = 6;
  roundRect(ctx, 24, 28, 464, 104, 16);
  ctx.stroke();
  ctx.fillStyle = "#8a6a00";
  ctx.font = "700 56px Segoe UI, Helvetica Neue, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("30 cm", 256, 70);
  ctx.fillStyle = "#a68520";
  ctx.font = "600 26px Segoe UI, Helvetica Neue, sans-serif";
  ctx.fillText("ultrasonic warn", 256, 108);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const spr = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false })
  );
  spr.scale.set(0.95, 0.3, 1);
  spr.position.set(0, 0.55, 0);
  root.add(spr);

  scene.add(root);
  warnBand = root;
  warnBandLabel = spr;
  return root;
}

/**
 * Show the yellow 30 cm warn band while the autonomous car sees an obstacle /
 * is path-changing; hide once the turn finishes and the lane is clear again.
 */
function updateWarnBand() {
  if (!warnBand || !pathSamples.length) return;
  // Ego only: visible while PATH CHANGE / SHORT BRAKE / mid-turn; gone on LANE FOLLOW
  warnBand.visible = !!(state.ready && (state.mode !== "green" || state.laneChange));
  if (!warnBand.visible) return;

  // Place the band at the demo warn distance ahead (stands in for hardware 30 cm)
  const markS = Math.min(pathLength - 1, state.s + WARN_M);
  const pose = poseOnPath(markS, state.x, _poseB);
  warnBand.position.set(pose.x, pose.y, pose.z);
  warnBand.rotation.y = pose.yaw;
  if (warnBandLabel) warnBandLabel.quaternion.copy(camera.quaternion);
}

function makeLabel(title, subtitle, color) {
  const c = document.createElement("canvas");
  c.width = 768;
  c.height = 220;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "rgba(255,255,255,0.95)";
  roundRect(ctx, 16, 24, 736, 172, 18);
  ctx.fill();
  ctx.strokeStyle = `#${color.toString(16).padStart(6, "0")}`;
  ctx.lineWidth = 6;
  roundRect(ctx, 16, 24, 736, 172, 18);
  ctx.stroke();
  ctx.fillStyle = "#37352f";
  ctx.font = "700 44px Segoe UI, Helvetica Neue, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(title, 384, 88);
  ctx.fillStyle = "#787774";
  ctx.font = "500 28px Segoe UI, Helvetica Neue, sans-serif";
  const line = subtitle.length > 42 ? `${subtitle.slice(0, 40)}…` : subtitle;
  ctx.fillText(line, 384, 148);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
  spr.scale.set(0.72, 0.21, 1);
  return spr;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function applyGhost(on) {
  state.ghost = on;
  bodyMats.forEach((m) => {
    m.transparent = true;
    m.opacity = on ? GHOST_OPACITY : 1;
    m.depthWrite = !on;
    m.needsUpdate = true;
  });
  // Wheel spin pivots + any mirror/wheel meshes under the ego stay opaque black
  const keepBlack = (root) => {
    root.traverse((o) => {
      if (!o.isMesh || !o.material) return;
      const part = classifyCarPart(o);
      if (part !== "wheel" && part !== "mirror") return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      mats.forEach((m) => {
        if (!m) return;
        m.transparent = false;
        m.opacity = 1;
        m.depthWrite = true;
        m.color?.setHex?.(0x050505);
        m.needsUpdate = true;
      });
    });
  };
  wheelMeshes.forEach((w) => keepBlack(w));
  if (carLoaded) keepBlack(carLoaded);
  hardwareRoot.visible = true;
}

/**
 * Place a road obstacle template on the curved path and register it for sensing.
 * @param {"barrier"|"cone"|"concrete"} kind
 */
function placePathObstacle(template, p, opts = {}) {
  const laneLat = Math.min(LANE_OFFSET, roadHalfWidth * 0.28);
  const s = THREE.MathUtils.clamp(pathLength * p.sFrac, 10, pathLength - 10);
  const lat = laneLat * p.lane;
  const pose = poseOnPath(s, lat);

  const inst = template.clone(true);
  inst.updateMatrixWorld(true);
  const box0 = new THREE.Box3().setFromObject(inst);
  const size0 = new THREE.Vector3();
  box0.getSize(size0);
  const targetH = opts.targetH ?? null;
  const targetW = opts.targetW ?? null;
  if (targetH != null) {
    const curH = Math.max(size0.y, 0.001);
    if (Math.abs(curH - targetH) > 0.05) inst.scale.setScalar(targetH / curH);
  } else if (targetW != null) {
    const curW = Math.max(size0.x, size0.z, 0.001);
    if (Math.abs(curW - targetW) > 0.15) inst.scale.setScalar(targetW / curW);
  }

  // Barriers sit across the lane; cones stand upright facing travel
  inst.rotation.y = pose.yaw + (opts.yawOffset ?? Math.PI / 2);
  inst.position.set(pose.x, roadSurfaceY, pose.z);
  inst.updateMatrixWorld(true);

  const grounded = new THREE.Box3().setFromObject(inst);
  inst.position.y += roadSurfaceY - grounded.min.y;
  inst.updateMatrixWorld(true);
  const midBox = new THREE.Box3().setFromObject(inst);
  midBox.getCenter(_boxCenter);
  inst.position.x += pose.x - _boxCenter.x;
  inst.position.z += pose.z - _boxCenter.z;
  inst.updateMatrixWorld(true);

  inst.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = !isMobile;
      o.receiveShadow = true;
      o.frustumCulled = true;
    }
  });
  scene.add(inst);

  const wb = new THREE.Box3().setFromObject(inst);
  wb.getSize(_boxSize);
  wb.getCenter(_boxCenter);

  const onPath = poseOnPath(s, 0, _poseB);
  const lateral = Math.hypot(_boxCenter.x - onPath.x, _boxCenter.z - onPath.z);
  if (lateral > roadHalfWidth * 0.45) {
    inst.position.x += onPath.x - _boxCenter.x;
    inst.position.z += onPath.z - _boxCenter.z;
    inst.updateMatrixWorld(true);
    wb.setFromObject(inst);
    wb.getSize(_boxSize);
    wb.getCenter(_boxCenter);
  }

  freezeStatic(inst);

  obstacles.push({
    x: _boxCenter.x,
    z: _boxCenter.z,
    w: _boxSize.x,
    d: _boxSize.z,
    h: _boxSize.y,
    s,
    lat,
    lane: p.lane,
    kind: opts.kind || "barrier",
    mesh: inst,
  });
}

function spawnBarriers() {
  if (!barrierTemplate || !pathSamples.length) return;
  const placements = [
    { lane: 1, sFrac: 0.12 },
    { lane: -1, sFrac: 0.24 },
    { lane: 1, sFrac: 0.36 },
    { lane: -1, sFrac: 0.48 },
    { lane: 1, sFrac: 0.60 },
    { lane: -1, sFrac: 0.72 },
    { lane: 1, sFrac: 0.84 },
  ];
  placements.forEach((p) => placePathObstacle(barrierTemplate, p, { targetW: 1.05, kind: "barrier" }));
}

/**
 * Traffic cones on the curved path (avoidance-aware).
 * Asset: Sketchfab "Obstacle conus" by AAAndrey (CC-BY)
 * https://sketchfab.com/3d-models/obstacle-conus-9c351c8ce517403ca609c6352da7d524
 */
function spawnCones() {
  if (!coneTemplate || !pathSamples.length) return;
  const placements = [
    { lane: -1, sFrac: 0.30 },
    { lane: 1, sFrac: 0.52 },
    { lane: -1, sFrac: 0.66 },
  ];
  placements.forEach((p) =>
    placePathObstacle(coneTemplate, p, { targetH: 0.78, yawOffset: 0, kind: "cone" })
  );
}

/** Fit concrete_obstacle.glb upright and grounded for path placement. */
function prepareConcreteTemplate(gltfScene, targetH = 0.85) {
  const wrapper = new THREE.Group();
  wrapper.add(gltfScene);
  wrapper.updateMatrixWorld(true);
  let box = new THREE.Box3().setFromObject(wrapper);
  box.getSize(_boxSize);
  // Tip up only when Z is clearly the tall axis (near-cubes must stay upright)
  if (_boxSize.z > _boxSize.y * 1.2 && _boxSize.z > _boxSize.x * 0.9) {
    gltfScene.rotation.x = -Math.PI / 2;
    wrapper.updateMatrixWorld(true);
    box.setFromObject(wrapper);
    box.getSize(_boxSize);
  }
  const h = Math.max(_boxSize.y, 1e-3);
  wrapper.scale.setScalar(targetH / h);
  wrapper.updateMatrixWorld(true);
  box.setFromObject(wrapper);
  box.getCenter(_boxCenter);
  gltfScene.position.x -= _boxCenter.x;
  gltfScene.position.z -= _boxCenter.z;
  wrapper.updateMatrixWorld(true);
  box.setFromObject(wrapper);
  gltfScene.position.y -= box.min.y;
  wrapper.updateMatrixWorld(true);
  wrapper.traverse((o) => {
    if (!o.isMesh || !o.material) return;
    o.castShadow = true;
    o.receiveShadow = true;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    mats.forEach((m) => {
      if (!m) return;
      if (m.map) m.map.colorSpace = THREE.SRGBColorSpace;
      m.side = THREE.DoubleSide;
    });
  });
  return wrapper;
}

function spawnConcreteObstacles() {
  if (!concreteTemplate || !pathSamples.length) return;
  const placements = [
    { lane: 1, sFrac: 0.40 },
    { lane: -1, sFrac: 0.58 },
  ];
  placements.forEach((p) =>
    placePathObstacle(concreteTemplate, p, { targetH: 0.85, yawOffset: 0, kind: "concrete" })
  );
  console.info("[concrete] obstacle ×2 on path");
}

/**
 * Fit street-light.glb upright, grounded, ~targetH metres tall.
 * Asset: Sketchfab "Street Lamp / Victorian Lamp Post - Low Poly" by wallstreetgoat (CC-BY-4.0)
 * https://sketchfab.com/3d-models/street-lamp-victorian-lamp-post-low-poly-adeab5f156bf4f77b3732065e7abfe8e
 */
function prepareStreetLightTemplate(gltfScene, targetH = 3.4) {
  const wrapper = new THREE.Group();
  wrapper.add(gltfScene);
  wrapper.updateMatrixWorld(true);
  let box = new THREE.Box3().setFromObject(wrapper);
  box.getSize(_boxSize);
  if (_boxSize.z >= _boxSize.y && _boxSize.z > _boxSize.x * 0.9) {
    gltfScene.rotation.x = -Math.PI / 2;
    wrapper.updateMatrixWorld(true);
    box.setFromObject(wrapper);
    box.getSize(_boxSize);
  }
  const h = Math.max(_boxSize.y, 1e-3);
  wrapper.scale.setScalar(targetH / h);
  wrapper.updateMatrixWorld(true);
  box.setFromObject(wrapper);
  box.getCenter(_boxCenter);
  gltfScene.position.x -= _boxCenter.x;
  gltfScene.position.z -= _boxCenter.z;
  wrapper.updateMatrixWorld(true);
  box.setFromObject(wrapper);
  gltfScene.position.y -= box.min.y;
  wrapper.updateMatrixWorld(true);
  wrapper.traverse((o) => {
    if (!o.isMesh || !o.material) return;
    o.castShadow = !isMobile;
    o.receiveShadow = true;
    o.frustumCulled = true;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    mats.forEach((m) => {
      if (!m) return;
      if (m.map) m.map.colorSpace = THREE.SRGBColorSpace;
    });
  });
  return wrapper;
}

/**
 * Four lamp posts on each side of the tunnel (8 total) at fixed arc-length spacing.
 * Decorative only — not registered as avoidance obstacles.
 */
function spawnStreetLights() {
  if (!streetLightTemplate || !pathSamples.length) return;
  const fracs = [0.2, 0.4, 0.6, 0.8];
  const sideLat = Math.min(Math.max(roadHalfWidth * 0.78, 2.4), 3.2);
  fracs.forEach((sFrac) => {
    const s = THREE.MathUtils.clamp(pathLength * sFrac, 12, pathLength - 12);
    for (const side of [-1, 1]) {
      const pose = poseOnPath(s, side * sideLat, _poseA);
      const inst = streetLightTemplate.clone(true);
      // Face slightly toward the roadway
      inst.rotation.y = pose.yaw + (side > 0 ? -Math.PI / 2 : Math.PI / 2);
      inst.position.set(pose.x, roadSurfaceY, pose.z);
      inst.updateMatrixWorld(true);
      const grounded = new THREE.Box3().setFromObject(inst);
      inst.position.y += roadSurfaceY - grounded.min.y;
      inst.updateMatrixWorld(true);
      scene.add(inst);
      freezeStatic(inst);
    }
  });
  console.info("[street lights] ×8 (4 per side) wallstreetgoat / Sketchfab CC-BY-4.0");
}

/**
 * Merge many GLB meshes into one mesh per material (3d-js-skills: geometry-merge-static).
 * realtime_grass.glb ships ~2000 tiny plates — unusable as draw calls until merged.
 */
function mergeGltfByMaterial(gltfScene) {
  const wrapper = new THREE.Group();
  wrapper.add(gltfScene);
  wrapper.updateMatrixWorld(true);
  const buckets = new Map();
  wrapper.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    mats.forEach((mat, mi) => {
      const key = mat?.uuid || `m${mi}`;
      if (!buckets.has(key)) buckets.set(key, { mat, geos: [] });
      let geo = o.geometry;
      if (Array.isArray(o.material) && o.geometry.groups?.length) {
        // Multi-material meshes are rare here; clone full geo once per first mat
        if (mi > 0) return;
      }
      geo = geo.clone();
      geo.applyMatrix4(o.matrixWorld);
      buckets.get(key).geos.push(geo);
    });
  });
  const out = new THREE.Group();
  out.name = "mergedProp";
  for (const { mat, geos } of buckets.values()) {
    if (!geos.length) continue;
    let merged = null;
    try {
      merged = mergeGeometries(geos, false);
    } catch (err) {
      console.warn("[mergeGltfByMaterial]", err);
    }
    geos.forEach((g) => g.dispose());
    if (!merged) continue;
    const mesh = new THREE.Mesh(merged, mat);
    mesh.frustumCulled = true;
    out.add(mesh);
  }
  // Free original GPU buffers once merge succeeded (skills: memory-dispose-geometry)
  if (out.children.length) {
    gltfScene.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
    });
  }
  wrapper.remove(gltfScene);
  return out;
}

function tipUpIfFlat(root) {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  box.getSize(_boxSize);
  if (_boxSize.z > _boxSize.y * 1.15 && _boxSize.z > _boxSize.x * 0.85) {
    root.rotation.x = -Math.PI / 2;
    root.updateMatrixWorld(true);
  }
}

function centerOnXZAndGround(root) {
  root.updateMatrixWorld(true);
  let box = new THREE.Box3().setFromObject(root);
  box.getCenter(_boxCenter);
  root.position.x -= _boxCenter.x;
  root.position.z -= _boxCenter.z;
  root.updateMatrixWorld(true);
  box = new THREE.Box3().setFromObject(root);
  root.position.y -= box.min.y;
  root.updateMatrixWorld(true);
}

function prepareCloudTemplate(gltfScene) {
  const root = new THREE.Group();
  root.add(gltfScene);
  tipUpIfFlat(root);
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  box.getSize(_boxSize);
  const targetW = 38;
  root.scale.setScalar(targetW / Math.max(_boxSize.x, _boxSize.z, 1));
  centerOnXZAndGround(root);
  root.traverse((o) => {
    if (!o.isMesh || !o.material) return;
    o.castShadow = false;
    o.receiveShadow = false;
    o.frustumCulled = true;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    mats.forEach((m) => {
      if (!m) return;
      if (m.map) m.map.colorSpace = THREE.SRGBColorSpace;
      m.transparent = true;
      m.opacity = Math.min(m.opacity ?? 1, 0.92);
      m.depthWrite = false;
      m.side = THREE.DoubleSide;
    });
  });
  return root;
}

function polishTreeMaterials(root) {
  root.traverse((o) => {
    if (!o.isMesh || !o.material) return;
    o.castShadow = !isMobile;
    o.receiveShadow = true;
    o.frustumCulled = true;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    mats.forEach((m) => {
      if (!m) return;
      if (m.map) m.map.colorSpace = THREE.SRGBColorSpace;
      // Leaves: cutout instead of blending (skills: material-avoid-transparency)
      const name = (m.name || "").toLowerCase();
      if (m.transparent || m.alphaTest > 0 || /leaf|leaves|foliage/.test(name)) {
        m.transparent = false;
        m.alphaTest = Math.max(m.alphaTest || 0, 0.4);
        m.depthWrite = true;
        m.side = THREE.DoubleSide;
      }
    });
  });
}

function prepareTreeTemplate(gltfScene, targetH = 11) {
  const root = new THREE.Group();
  root.add(gltfScene);
  tipUpIfFlat(root);
  root.updateMatrixWorld(true);
  let box = new THREE.Box3().setFromObject(root);
  box.getSize(_boxSize);
  root.scale.setScalar(targetH / Math.max(_boxSize.y, 1e-3));
  centerOnXZAndGround(root);
  polishTreeMaterials(root);
  return root;
}

/** Normalize one Tree_XX group from outdoor_nature_pack.glb to a grounded template. */
function preparePackTreeTemplate(treeRoot, targetH) {
  const root = new THREE.Group();
  root.name = treeRoot.name || "packTree";
  root.add(treeRoot.clone(true));
  tipUpIfFlat(root);
  root.updateMatrixWorld(true);
  let box = new THREE.Box3().setFromObject(root);
  box.getSize(_boxSize);
  root.scale.setScalar(targetH / Math.max(_boxSize.y, 1e-3));
  centerOnXZAndGround(root);
  polishTreeMaterials(root);
  return root;
}

/**
 * Extract Tree_00… templates + GrassPack from outdoor_nature_pack.glb.
 * Returns { trees: Group[], grassScene: Object3D|null }.
 */
function extractNaturePack(gltfScene) {
  const trees = [];
  let grassScene = null;
  const nodes = [];
  gltfScene.traverse((o) => {
    if (/^Tree_\d+/i.test(o.name) && !/_Bark|_Leaves/i.test(o.name)) nodes.push(o);
    if (/^GrassPack$/i.test(o.name)) grassScene = o;
  });
  // Prefer empties / unique roots (avoid double-counting children)
  const seen = new Set();
  nodes
    .filter((o) => !nodes.some((p) => p !== o && o.parent === p))
    .sort((a, b) => a.name.localeCompare(b.name))
    .forEach((o) => {
      if (seen.has(o.name)) return;
      seen.add(o.name);
      trees.push(o);
    });
  return { trees, grassScene };
}

function prepareGrassTemplate(gltfScene, targetBladeH = 0.85) {
  // Merge plates → few draw calls, keep a wide natural field footprint
  let merged = mergeGltfByMaterial(gltfScene);
  let meshCount = 0;
  merged.traverse((o) => {
    if (o.isMesh) meshCount += 1;
  });
  if (meshCount === 0) {
    console.warn("[grass] merge failed — using unmerged patch");
    merged = new THREE.Group();
    merged.add(gltfScene);
  }
  tipUpIfFlat(merged);
  merged.updateMatrixWorld(true);
  let box = new THREE.Box3().setFromObject(merged);
  box.getSize(_boxSize);
  // Scale so blade height is realistic; preserve wide XZ coverage
  const h = Math.max(_boxSize.y, 1e-3);
  const s = targetBladeH / h;
  merged.scale.setScalar(s);
  centerOnXZAndGround(merged);
  const maxAni = renderer.capabilities.getMaxAnisotropy();
  merged.traverse((o) => {
    if (!o.isMesh || !o.material) return;
    o.castShadow = false;
    o.receiveShadow = true;
    o.frustumCulled = true;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    mats.forEach((m) => {
      if (!m) return;
      if (m.map) {
        m.map.colorSpace = THREE.SRGBColorSpace;
        m.map.wrapS = m.map.wrapT = THREE.RepeatWrapping;
        m.map.anisotropy = Math.min(8, maxAni || 1);
      }
      // Soften flat plastic look
      if ("roughness" in m) m.roughness = Math.max(m.roughness ?? 0.8, 0.85);
      if ("metalness" in m) m.metalness = 0;
      if (m.color) m.color.offsetHSL(0, 0.02, -0.02);
      if (m.transparent || m.alphaTest > 0 || /grass/i.test(m.name || "")) {
        m.transparent = false;
        m.alphaTest = Math.max(m.alphaTest || 0, 0.3);
        m.depthWrite = true;
        m.side = THREE.DoubleSide;
      }
    });
  });
  return merged;
}

/** Layered ground: deep soil + meadow tint under outdoor props. */
function addOutdoorGround() {
  const earth = new THREE.Mesh(
    new THREE.CircleGeometry(140, isMobile ? 48 : 72),
    new THREE.MeshLambertMaterial({ color: 0x3f5f32 })
  );
  earth.name = "outdoorEarth";
  earth.rotation.x = -Math.PI / 2;
  earth.position.y = roadSurfaceY - 0.14;
  earth.receiveShadow = true;
  earth.castShadow = false;
  outdoorRoot.add(earth);
  freezeStatic(earth);

  // Closer meadow ring — color break so it doesn't read as one flat cartoon disc
  const meadow = new THREE.Mesh(
    new THREE.RingGeometry(8, 95, isMobile ? 48 : 72),
    new THREE.MeshLambertMaterial({ color: 0x5a8a45 })
  );
  meadow.name = "outdoorMeadow";
  meadow.rotation.x = -Math.PI / 2;
  meadow.position.y = roadSurfaceY - 0.11;
  meadow.receiveShadow = true;
  meadow.castShadow = false;
  outdoorRoot.add(meadow);
  freezeStatic(meadow);
}

function placeGroundedClone(template, x, z, yaw, scaleMul = 1) {
  const inst = template.clone(true);
  if (scaleMul !== 1) inst.scale.multiplyScalar(scaleMul);
  inst.rotation.y = yaw;
  inst.position.set(x, roadSurfaceY, z);
  inst.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(inst);
  inst.position.y += roadSurfaceY - box.min.y;
  outdoorRoot.add(inst);
  freezeStatic(inst);
  return inst;
}

/**
 * Place clouds / diverse trees / grass OUTSIDE the tunnel only.
 * Decorative — never pushed into `obstacles`. Counts capped on mobile.
 */
function spawnOutdoorScenery() {
  if (!pathSamples.length) return;
  addOutdoorGround();

  const treeCount = isMobile ? 10 : 18;
  const grassCount = isMobile ? 8 : 14;
  const cloudCount = isMobile ? 3 : 5;
  const outsideLat = Math.max(roadHalfWidth * 2.55, 9.2);
  const templates = treeTemplates.length ? treeTemplates : [];

  if (templates.length) {
    for (let i = 0; i < treeCount; i++) {
      const u = (i + 0.37) / treeCount;
      const s = THREE.MathUtils.clamp(pathLength * (0.06 + u * 0.88), 10, pathLength - 10);
      const side = i % 2 === 0 ? -1 : 1;
      // Irregular orchard spacing — not a drill row
      const lat =
        side * (outsideLat + (i % 5) * 1.7 + ((i * 17) % 7) * 0.35 + (i % 3) * 0.9);
      const pose = poseOnPath(s, lat, _poseA);
      const tmpl = templates[i % templates.length];
      const scaleMul = 0.78 + ((i * 13) % 9) * 0.045;
      const yaw = pose.yaw + ((i * 47) % 360) * (Math.PI / 180);
      placeGroundedClone(tmpl, pose.x, pose.z, yaw, scaleMul);
    }
  }

  if (grassTemplate) {
    // Overlap wide grass fields along both flanks so the ground reads as meadow, not stamps
    for (let i = 0; i < grassCount; i++) {
      const u = (i + 0.2) / grassCount;
      const s = THREE.MathUtils.clamp(pathLength * (0.04 + u * 0.92), 6, pathLength - 6);
      const side = i % 2 === 0 ? 1 : -1;
      const lat = side * (outsideLat * 0.55 + (i % 4) * 2.2 + 1.2);
      const pose = poseOnPath(s, lat, _poseA);
      const scatter = 0.95 + (i % 5) * 0.12;
      placeGroundedClone(grassTemplate, pose.x, pose.z, pose.yaw + i * 0.55, scatter);
    }
  }

  if (cloudTemplate) {
    for (let i = 0; i < cloudCount; i++) {
      const u = (i + 0.2) / cloudCount;
      const s = THREE.MathUtils.clamp(pathLength * (0.12 + u * 0.76), 15, pathLength - 15);
      const side = i % 2 === 0 ? -1 : 1;
      const lat = side * (outsideLat * 1.4 + (i % 3) * 6);
      const pose = poseOnPath(s, lat, _poseA);
      const inst = cloudTemplate.clone(true);
      const skyY = roadSurfaceY + 26 + (i % 3) * 5;
      inst.position.set(pose.x + side * 4, skyY, pose.z);
      inst.rotation.y = i * 1.1;
      outdoorRoot.add(inst);
      freezeStatic(inst);
    }
  }

  freezeStatic(outdoorRoot);
  console.info(
    `[outdoor] treeTypes=${templates.length} trees=${treeCount} grass=${grassCount} clouds=${cloudCount}`
  );
}

async function loadAssets() {
  const loader = new GLTFLoader();
  setLoad(0.04, "Loading tunnel interior…");

  const roadGltf = await new Promise((resolve, reject) => {
    loader.load(
      "./assets/tunnel_road_fit.glb",
      resolve,
      (e) => setLoad(0.04 + 0.28 * (e.loaded / Math.max(e.total || 1, 1)), "Loading tunnel interior…"),
      reject
    );
  });
  fitTunnelRoad(roadGltf.scene);

  setLoad(0.35, "Loading SUV into tunnel…");
  const carGltf = await new Promise((resolve, reject) => {
    loader.load(
      "./assets/car.glb",
      resolve,
      (e) => setLoad(0.35 + 0.35 * (e.loaded / Math.max(e.total || 1, 1)), "Loading SUV mesh…"),
      reject
    );
  });

  carLoaded = fitAndOrientCar(carGltf.scene, { role: "ego" });
  carRoot.add(carLoaded);

  setLoad(0.48, "Spawning oncoming traffic…");
  spawnNpcCars(carGltf.scene);

  setLoad(0.55, "Mounting cabin hardware (ESP32 / HC-SR04)…");
  const carBox = new THREE.Box3().setFromObject(carLoaded);
  const carSize = new THREE.Vector3();
  carBox.getSize(carSize);
  await placeHardware(carSize.z || 1.95, carSize.x || 0.9);

  setLoad(0.78, "Placing barriers inside tunnel…");
  const barrierGltf = await new Promise((resolve, reject) => {
    loader.load(
      "./assets/barrier_fit.glb",
      resolve,
      (e) => setLoad(0.75 + 0.22 * (e.loaded / Math.max(e.total || 1, 1)), "Loading barriers…"),
      reject
    );
  });

  barrierTemplate = new THREE.Group();
  barrierTemplate.add(barrierGltf.scene);
  // Make height stand on +Y (fitted export can leave height on Z)
  barrierTemplate.updateMatrixWorld(true);
  let bb = new THREE.Box3().setFromObject(barrierTemplate);
  const size = new THREE.Vector3();
  bb.getSize(size);
  if (size.z >= size.y && size.z < size.x) {
    barrierGltf.scene.rotation.x = -Math.PI / 2;
  }
  barrierTemplate.updateMatrixWorld(true);
  bb = new THREE.Box3().setFromObject(barrierTemplate);
  const c = new THREE.Vector3();
  bb.getCenter(c);
  barrierGltf.scene.position.x -= c.x;
  barrierGltf.scene.position.z -= c.z;
  barrierTemplate.updateMatrixWorld(true);
  bb = new THREE.Box3().setFromObject(barrierTemplate);
  barrierGltf.scene.position.y -= bb.min.y;
  barrierTemplate.updateMatrixWorld(true);
  spawnBarriers();

  setLoad(0.9, "Placing Obstacle conus…");
  try {
    const coneGltf = await new Promise((resolve, reject) => {
      loader.load("./assets/obstacle_conus_fit.glb", resolve, undefined, reject);
    });
    coneTemplate = new THREE.Group();
    coneTemplate.add(coneGltf.scene);
    coneTemplate.updateMatrixWorld(true);
    let cbb = new THREE.Box3().setFromObject(coneTemplate);
    const cc = new THREE.Vector3();
    cbb.getCenter(cc);
    coneGltf.scene.position.x -= cc.x;
    coneGltf.scene.position.z -= cc.z;
    coneTemplate.updateMatrixWorld(true);
    cbb = new THREE.Box3().setFromObject(coneTemplate);
    coneGltf.scene.position.y -= cbb.min.y;
    coneTemplate.updateMatrixWorld(true);
    coneTemplate.traverse((o) => {
      if (!o.isMesh || !o.material) return;
      o.castShadow = true;
      o.receiveShadow = true;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      mats.forEach((m) => {
        if (!m) return;
        if (m.map) m.map.colorSpace = THREE.SRGBColorSpace;
        m.side = THREE.DoubleSide;
      });
    });
    spawnCones();
    console.info("[cones] Obstacle conus ×3 on path (AAAndrey / Sketchfab CC-BY)");
  } catch (err) {
    console.warn("obstacle_conus_fit.glb", err);
  }

  setLoad(0.92, "Placing concrete obstacles…");
  try {
    const concreteGltf = await new Promise((resolve, reject) => {
      loader.load("./assets/concrete_obstacle.glb", resolve, undefined, reject);
    });
    concreteTemplate = prepareConcreteTemplate(concreteGltf.scene, 0.85);
    spawnConcreteObstacles();
  } catch (err) {
    console.warn("concrete_obstacle.glb", err);
  }

  setLoad(0.9, "Placing street lights…");
  try {
    const lampGltf = await new Promise((resolve, reject) => {
      loader.load("./assets/street_light.glb", resolve, undefined, reject);
    });
    streetLightTemplate = prepareStreetLightTemplate(lampGltf.scene, 3.4);
    spawnStreetLights();
  } catch (err) {
    console.warn("street_light.glb", err);
  }

  setLoad(0.93, "Dressing outdoors (diverse trees / grass / clouds)…");
  treeTemplates = [];
  // Primary: low-poly nature pack (multiple tree shapes + denser grass field)
  try {
    const packGltf = await new Promise((resolve, reject) => {
      loader.load("./assets/outdoor_nature_pack.glb", resolve, undefined, reject);
    });
    const extracted = extractNaturePack(packGltf.scene);
    const heights = isMobile
      ? [6.5, 7.5, 8.2, 9.0, 10.0, 11.0]
      : [6.2, 7.4, 8.5, 9.6, 10.8, 12.0, 13.2, 8.0, 11.5, 14.0];
    extracted.trees.forEach((t, i) => {
      treeTemplates.push(preparePackTreeTemplate(t, heights[i % heights.length]));
    });
    if (extracted.grassScene) {
      grassTemplate = prepareGrassTemplate(extracted.grassScene, 0.9);
      console.info(`[outdoor] nature pack trees=${extracted.trees.length} + grass field`);
    }
  } catch (err) {
    console.warn("outdoor_nature_pack.glb", err);
  }
  // Maple accent for extra species diversity
  try {
    const treeGltf = await new Promise((resolve, reject) => {
      loader.load("./assets/real_trees.glb", resolve, undefined, reject);
    });
    treeTemplates.push(prepareTreeTemplate(treeGltf.scene, isMobile ? 9 : 11));
  } catch (err) {
    console.warn("real_trees.glb", err);
  }
  // Fallback grass if pack had none
  if (!grassTemplate) {
    try {
      const grassGltf = await new Promise((resolve, reject) => {
        loader.load("./assets/realtime_grass.glb", resolve, undefined, reject);
      });
      grassTemplate = prepareGrassTemplate(grassGltf.scene, 0.75);
    } catch (err) {
      console.warn("realtime_grass.glb", err);
    }
  }
  try {
    const cloudGltf = await new Promise((resolve, reject) => {
      loader.load("./assets/cloud.glb", resolve, undefined, reject);
    });
    cloudTemplate = prepareCloudTemplate(cloudGltf.scene);
  } catch (err) {
    console.warn("cloud.glb", err);
  }
  try {
    spawnOutdoorScenery();
  } catch (err) {
    console.warn("outdoor scenery", err);
  }

  const lane = Math.min(LANE_OFFSET, roadHalfWidth * 0.28);
  state.lane = 1;
  state.x = lane;
  state.targetX = lane;
  state.laneChange = null;
  state.s = Math.max(2, pathLength * 0.04);
  const start = poseOnPath(state.s, state.x);
  state.z = start.z;
  state.yaw = start.yaw;
  carRoot.position.set(start.x, start.y, start.z);
  carRoot.rotation.y = state.yaw;

  if (!obstacles.includes(egoObstacle)) obstacles.push(egoObstacle);
  updateEgoObstacle();
  if (!warnBand) createWarnBand();
  if (warnBand) warnBand.visible = false;

  // Default: chase from behind looking FORWARD down the tunnel
  userOrbiting = false;
  setForwardCamera(start);

  setLoad(1, "Ready — ego + oncoming traffic in tunnel");
  document.getElementById("loader").classList.add("hidden");
  state.ready = true;
  applyGhost(true);
}

/** True after the user drags OrbitControls — chase cam yields until reset/play. */
let userOrbiting = false;
controls.addEventListener("start", () => {
  userOrbiting = true;
});

/**
 * Default open view: camera ahead looking at the nose (car comes toward you).
 * After that we only keep the orbit pivot on the car — never force camera
 * position — so drag / zoom / pan work normally.
 */
const CAM_AHEAD = 11;
const CAM_SIDE = 0.9;
const CAM_HEIGHT = 2.25;

function setForwardCamera(pose) {
  const tang = pathAtS(state.s);
  camera.position.set(
    pose.x + tang.tx * CAM_AHEAD + tang.tz * CAM_SIDE,
    roadSurfaceY + CAM_HEIGHT,
    pose.z + tang.tz * CAM_AHEAD - tang.tx * CAM_SIDE
  );
  controls.target.set(pose.x, roadSurfaceY + 0.8, pose.z);
  controls.update();
}

function updateChaseCamera(pose, dt) {
  if (state.inspecting) return;
  // Pivot follows the car so OrbitControls stay usable; do not teleport the camera
  const follow = userOrbiting ? 1.8 : 4.0;
  _camLook.set(pose.x, roadSurfaceY + 0.8, pose.z);
  controls.target.lerp(_camLook, Math.min(1, follow * dt));
}

/**
 * Nearest threat ahead along +s that overlaps the ego lateral corridor.
 * Oncoming NPCs are ranked by time-to-collision so we path-change before a head-on.
 */
function senseAhead() {
  let bestRange = 9;
  let bestKind = null;
  for (let i = 0; i < obstacles.length; i++) {
    const o = obstacles[i];
    if (o.kind === "ego") continue;
    const ds = (o.s ?? 0) - state.s - CAR_HALF_LEN;
    if (ds < -0.4) continue; // already passed
    if (Math.abs(liveLat(o) - state.x) > LANE_CLEAR_LAT) continue;
    let range = Math.max(0, ds);
    if (o.kind === "npc") {
      const closing = Math.max(state.speed, 0.2) + NPC_SPEED;
      const ttc = range / closing;
      range = ttc * CRUISE; // map TTC into the same units as WARN_M
    }
    if (range < bestRange) {
      bestRange = range;
      bestKind = o.kind || "static";
    }
  }
  return { range: bestRange, kind: bestKind };
}

function senseRange() {
  return senseAhead().range;
}

function laneIsClear(laneId, sFrom, sTo) {
  const laneLat = laneId * Math.min(LANE_OFFSET, pathAtS(state.s, _pathA).halfW * 0.28);
  for (let i = 0; i < obstacles.length; i++) {
    const o = obstacles[i];
    if (o.kind === "ego") continue;
    if (Math.abs(agentLat(o) - laneLat) > LANE_CLEAR_LAT * 0.85) continue;
    const os = o.s ?? 0;
    if (o.kind === "npc") {
      // Oncoming: block if we would meet them during the short lane change
      const ds = os - state.s;
      if (ds < -1.5) continue; // already passed
      const closing = Math.max(state.speed, 0.2) + NPC_SPEED;
      const meetIn = ds / closing;
      if (meetIn >= 0 && meetIn < LANE_CHANGE_S + 1.2) return false;
      if (os >= sFrom - 1.5 && os <= sTo + 5) return false;
      continue;
    }
    if (os >= sFrom - 0.5 && os <= sTo) return false;
  }
  return true;
}

function setMode(mode) {
  state.mode = mode;
  const pill = document.getElementById("modePill");
  pill.classList.remove("amber", "red");
  if (mode === "green") pill.textContent = "LANE FOLLOW";
  else if (mode === "amber") {
    pill.textContent = "PATH CHANGE";
    pill.classList.add("amber");
  } else {
    pill.textContent = "SHORT BRAKE";
    pill.classList.add("red");
  }
  Object.entries(ledMeshes).forEach(([name, mesh]) => {
    mesh.material.emissiveIntensity = name === mode ? 1.7 : 0.12;
  });
}

function smoothstep(t) {
  const u = Math.max(0, Math.min(1, t));
  return u * u * (3 - 2 * u);
}

function beginLaneChange(laneTo, latTo) {
  if (state.laneChange) return;
  if (state.lane === laneTo && Math.abs(state.x - latTo) < 0.05) return;
  state.laneChange = {
    from: state.x,
    to: latTo,
    t: 0,
    duration: LANE_CHANGE_S / Math.max(0.7, state.speedScale),
    laneFrom: state.lane,
    laneTo,
  };
  state.targetX = latTo;
}

function planTarget(dt) {
  const threat = senseAhead();
  const range = threat.range;
  const vehicle = threat.kind === "npc";
  state.range = range;
  const laneW = Math.min(LANE_OFFSET, pathAtS(state.s).halfW * 0.28);
  const desired = state.lane * laneW;
  state.errorPx = (state.x - desired) * 180;

  // Finish an in-progress lane change without re-planning away from it
  if (state.laneChange) {
    setMode("amber");
    // While still sharing an oncoming car's line: slide laterally only (no nose-through)
    let shareOncoming = false;
    for (let i = 0; i < npcCars.length; i++) {
      const n = npcCars[i];
      if (Math.abs(n.lat - state.x) <= LANE_CLEAR_LAT && n.s > state.s - 1) {
        shareOncoming = true;
        break;
      }
    }
    state.targetSpeed = shareOncoming ? 0 : AVOID_SPEED * state.speedScale;
    return;
  }

  if (state.brakeHold > 0) {
    state.brakeHold -= dt;
    setMode("red");
    state.targetSpeed = 0;
    return;
  }

  // Oncoming cars: warn earlier (TTC). Static barriers keep the short demo distances.
  const warnAt = vehicle ? VEHICLE_WARN_TTC * CRUISE : WARN_M;
  const emergAt = vehicle ? VEHICLE_EMERGENCY_TTC * CRUISE : EMERGENCY_M;

  const tryEscape = (lookAhead, opts = {}) => {
    const other = -state.lane;
    // Head-on: always weave (same-line NPC yields; statics handled after). Else need a clear corridor.
    if (!opts.headOn && !laneIsClear(other, state.s - 0.5, lookAhead)) return false;
    beginLaneChange(other, other * laneW);
    setMode("amber");
    state.targetSpeed = AVOID_SPEED * state.speedScale;
    return true;
  };

  if (vehicle && range <= warnAt) {
    // Demo law: both stop → ego weaves to the other lane → oncoming resumes in its lane
    const look = state.s + Math.max(warnAt + 2, state.speed * LANE_CHANGE_S + 2.5);
    tryEscape(look, { headOn: true });
    // Hold along-track while sharing the yielder's line (lateral weave still runs)
    state.targetSpeed = 0;
    if (!state.laneChange) setMode("red");
    return;
  }

  if (range <= emergAt) {
    const look = state.s + Math.max(WARN_M, warnAt) + 2;
    if (tryEscape(look, { headOn: vehicle })) return;
    setMode("red");
    state.targetSpeed = 0;
    if (!vehicle && range <= emergAt * 0.55) state.brakeHold = 0.55;
    return;
  }

  if (range <= warnAt) {
    const look = state.s + Math.max(warnAt + 2, state.speed * LANE_CHANGE_S + 2.5);
    if (tryEscape(look)) return;
    setMode("amber");
    state.targetSpeed = CRAWL * state.speedScale;
    return;
  }

  setMode("green");
  state.targetX = state.lane * laneW;
  state.targetSpeed = CRUISE * state.speedScale;
}

function resetSim() {
  const lane = Math.min(LANE_OFFSET, roadHalfWidth * 0.28);
  state.s = Math.max(2, pathLength * 0.04);
  state.lane = 1;
  state.x = lane;
  state.targetX = lane;
  state.laneChange = null;
  state.inspecting = false;
  userOrbiting = false;
  const pose = poseOnPath(state.s, state.x);
  state.z = pose.z;
  state.yaw = pose.yaw;
  const speedEl = document.getElementById("speed");
  if (speedEl) state.speedScale = Number(speedEl.value) || 1;
  state.speed = 0;
  state.targetSpeed = CRUISE * state.speedScale;
  state.brakeHold = 0;
  state.playing = true;
  syncSpeedLabel();
  document.getElementById("btnPlay").textContent = "Pause";
  document.getElementById("btnStopInspect").textContent = "Stop & inspect";
  carRoot.position.set(pose.x, pose.y, pose.z);
  carRoot.rotation.y = state.yaw;
  carRoot.rotation.z = 0;
  // Respawn oncoming cars ahead on the path
  const fracs = [0.42, 0.68];
  npcCars.forEach((npc, i) => {
    npc.s = THREE.MathUtils.clamp(pathLength * (fracs[i] ?? 0.5), 20, pathLength - 20);
    npc.laneChange = null;
    npc.yieldForEgo = false;
    const laneW = Math.min(LANE_OFFSET, roadHalfWidth * 0.28);
    npc.lane = i === 0 ? -1 : 1;
    npc.lat = npc.lane * laneW;
    npc.speed = npc.cruise;
  });
  updateNpcCars(0);
  setForwardCamera(pose);
}

function fillSidePanel(p) {
  const title = document.getElementById("partTitle");
  const role = document.getElementById("partRole");
  const about = document.getElementById("partAbout");
  const wrap = document.getElementById("sketchfabEmbed");
  if (!p) {
    title.textContent = "Cabin hardware";
    role.textContent = "Hover or click a module on the car";
    about.textContent =
      "Ghost the body to see the tray. A teacher card opens over the viewport with a photo or interactive 3D model.";
    wrap.classList.add("hidden");
    wrap.innerHTML = "";
    return;
  }
  title.textContent = p.name;
  role.textContent = p.role;
  about.textContent = p.about;
  if (p.sketchfab) {
    const sf = p.sketchfab;
    wrap.classList.remove("hidden");
    wrap.innerHTML = `
      <iframe title="${sf.title}" src="https://sketchfab.com/models/${sf.uid}/embed"
        allow="autoplay; fullscreen; xr-spatial-tracking" allowfullscreen></iframe>
      <p class="sf-credit">
        <a href="https://sketchfab.com/3d-models/tb6612fng-motor-driver-${sf.uid}" target="_blank" rel="noopener">${sf.title}</a>
        by <a href="${sf.authorUrl}" target="_blank" rel="noopener">${sf.author}</a> on Sketchfab
      </p>`;
  } else {
    wrap.classList.add("hidden");
    wrap.innerHTML = "";
  }
}

function showHwOverlay(p, pinned = false) {
  const overlay = document.getElementById("hwOverlay");
  const media = document.getElementById("hwMedia");
  if (!p) {
    if (!overlayPinned) overlay.classList.add("hidden");
    return;
  }
  document.getElementById("hwTitle").textContent = p.name;
  document.getElementById("hwRole").textContent = p.role;
  document.getElementById("hwAbout").textContent = p.about;
  if (p.sketchfab) {
    media.innerHTML = `<iframe title="${p.sketchfab.title}"
      src="https://sketchfab.com/models/${p.sketchfab.uid}/embed?autostart=1&ui_theme=dark"
      allow="autoplay; fullscreen; xr-spatial-tracking" allowfullscreen></iframe>`;
  } else if (p.image) {
    media.innerHTML = `<img src="${p.image}" alt="${p.name}" />`;
  } else {
    const hex = `#${p.color.toString(16).padStart(6, "0")}`;
    media.innerHTML = `<div style="width:100%;height:100%;display:grid;place-items:center;background:${hex}22;color:${hex};font-weight:700;font-size:18px">${p.name}</div>`;
  }
  overlay.classList.remove("hidden");
  overlay.classList.toggle("pinned", pinned);
  overlayPinned = pinned;
}

function hideHwOverlay(force = false) {
  if (overlayPinned && !force) return;
  overlayPinned = false;
  document.getElementById("hwOverlay").classList.add("hidden");
  document.getElementById("hwOverlay").classList.remove("pinned");
}

function selectPart(id, { pin = true } = {}) {
  state.selected = id;
  document.querySelectorAll(".bom button").forEach((b) => b.classList.toggle("active", b.dataset.id === id));
  const p = PARTS.find((x) => x.id === id);
  fillSidePanel(p || null);
  if (p) showHwOverlay(p, pin);
  else if (pin) hideHwOverlay(true);
}

function stopAndInspect() {
  state.playing = false;
  state.inspecting = true;
  state.speed = 0;
  state.targetSpeed = 0;
  document.getElementById("btnPlay").textContent = "Play";
  document.getElementById("btnStopInspect").textContent = "Inspecting…";
  document.getElementById("ghostBody").checked = true;
  applyGhost(true);
  const local = new THREE.Vector3(0, 0.45, 0);
  carRoot.localToWorld(local);
  controls.target.copy(local);
  camera.position.copy(local).add(new THREE.Vector3(1.6, 1.1, 2.2));
}

const bomList = document.getElementById("bomList");
PARTS.forEach((p) => {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.dataset.id = p.id;
  btn.innerHTML = `${p.name}<span class="role">${p.role}</span>`;
  btn.addEventListener("click", () => selectPart(p.id));
  bomList.appendChild(btn);
});

document.getElementById("btnPlay").addEventListener("click", () => {
  state.playing = !state.playing;
  if (state.playing) {
    state.inspecting = false;
    userOrbiting = false;
    document.getElementById("btnStopInspect").textContent = "Stop & inspect";
    setForwardCamera(poseOnPath(state.s, state.x));
  }
  document.getElementById("btnPlay").textContent = state.playing ? "Pause" : "Play";
});
document.getElementById("btnStopInspect").addEventListener("click", stopAndInspect);
document.getElementById("btnReset").addEventListener("click", resetSim);
function syncSpeedLabel() {
  const el = document.getElementById("speedVal");
  if (el) el.textContent = `${(state.speedScale || 1).toFixed(2)}×`;
}

/** Map the slider onto the car's current drive intent so speed changes feel immediate. */
function applySpeedScaleNow() {
  const scale = Math.max(0.05, state.speedScale || 1);
  syncSpeedLabel();
  if (!state.ready || state.inspecting) return;
  // Hard safety stop stays stopped; otherwise retarget cruise / avoid / crawl × scale
  if (state.brakeHold > 0) {
    state.targetSpeed = 0;
    return;
  }
  if (state.laneChange || state.mode === "amber") {
    state.targetSpeed = AVOID_SPEED * scale;
    return;
  }
  if (state.mode === "red") {
    // Emergency / yield: keep stopped if we already chose a full stop
    if (state.targetSpeed <= 0.01) return;
    state.targetSpeed = CRAWL * scale;
    return;
  }
  state.targetSpeed = CRUISE * scale;
  // Nudge actual speed so the slider is not fighting a long lerp
  if (state.playing) {
    state.speed = lerp(state.speed, state.targetSpeed, 0.35);
  }
}

document.getElementById("speed").addEventListener("input", (e) => {
  state.speedScale = Number(e.target.value) || 1;
  applySpeedScaleNow();
});
document.getElementById("speed").addEventListener("change", (e) => {
  state.speedScale = Number(e.target.value) || 1;
  applySpeedScaleNow();
});
syncSpeedLabel();
document.getElementById("ghostBody").addEventListener("change", (e) => applyGhost(e.target.checked));

/** Architecture panel — pause demo while teacher reads diagrams. */
const archView = document.getElementById("archView");
let archWasPlaying = false;
function setArchOpen(open) {
  if (!archView) return;
  archView.classList.toggle("hidden", !open);
  archView.setAttribute("aria-hidden", open ? "false" : "true");
  document.body.classList.toggle("arch-open", open);
  if (open) {
    archWasPlaying = state.playing;
    state.playing = false;
    document.getElementById("btnPlay").textContent = "Play";
  } else if (archWasPlaying && !state.inspecting) {
    state.playing = true;
    document.getElementById("btnPlay").textContent = "Pause";
  }
}
document.getElementById("btnArch")?.addEventListener("click", () => setArchOpen(true));
document.getElementById("btnArchClose")?.addEventListener("click", () => setArchOpen(false));
archView?.addEventListener("click", (e) => {
  if (e.target === archView) setArchOpen(false);
});
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && archView && !archView.classList.contains("hidden")) {
    setArchOpen(false);
  }
});

const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();

function pickHardware(clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointer, camera);
  const objs = [];
  hardwareRoot.traverse((c) => {
    if (c.isMesh) objs.push(c);
  });
  const hits = raycaster.intersectObjects(objs, true);
  if (!hits.length) return null;
  let o = hits[0].object;
  while (o && !o.userData.partId) o = o.parent;
  return o?.userData.partId || null;
}

canvas.addEventListener("pointermove", (e) => {
  if (overlayPinned) return;
  const id = pickHardware(e.clientX, e.clientY);
  if (id === hoverPartId) return;
  hoverPartId = id;
  if (id) {
    const p = PARTS.find((x) => x.id === id);
    if (p) showHwOverlay(p, false);
  } else {
    hideHwOverlay(false);
  }
});

canvas.addEventListener("click", (e) => {
  const id = pickHardware(e.clientX, e.clientY);
  if (id) selectPart(id, { pin: true });
});

document.getElementById("hwClose").addEventListener("click", () => hideHwOverlay(true));

function resize() {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / Math.max(h, 1);
  camera.updateProjectionMatrix();
}
window.addEventListener("resize", resize);
resize();

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function lerpAngle(a, b, t) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

let last = performance.now();
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;

  if (state.ready && state.playing) {
    updateNpcCars(dt);
    planTarget(dt);
    enforceNoPassThrough();

    // Faster catch-up so the Speed slider is obvious (brake still snaps down quicker)
    const accel = state.targetSpeed < state.speed ? 4.2 : 3.2;
    state.speed = lerp(state.speed, state.targetSpeed, Math.min(1, accel * dt));
    if (Math.abs(state.speed) < 0.01 && state.targetSpeed === 0) state.speed = 0;
    enforceNoPassThrough();

    // Advance along curved tunnel centerline (arc length)
    state.s += state.speed * dt;
    enforceNoPassThrough();
    const path = pathAtS(state.s, _pathA);
    const latMax = Math.min(path.halfW * 0.34, LANE_OFFSET * 1.2);

    // Gradual lane change while staying glued to the Frenet curve
    let steerBump = 0;
    if (state.laneChange) {
      const lc = state.laneChange;
      lc.t += dt;
      const u = smoothstep(lc.t / Math.max(lc.duration, 0.01));
      state.x = lerp(lc.from, lc.to, u);
      // Stronger nose yaw + bank so the path-change reads as a turn, not a slide
      steerBump = Math.sin(u * Math.PI) * Math.sign(lc.to - lc.from || 1) * 0.42;
      state.steer = steerBump;
      if (lc.t >= lc.duration) {
        state.x = lc.to;
        state.targetX = lc.to;
        state.lane = lc.laneTo;
        state.laneChange = null;
        state.steer = 0;
      }
    } else {
      state.x = lerp(state.x, state.targetX, Math.min(1, 2.2 * dt));
      state.steer = Math.max(-1, Math.min(1, (state.targetX - state.x) * 0.7));
    }
    state.x = Math.max(-latMax, Math.min(latMax, state.x));

    // Pose locked to curved path; yaw tracks path tangent (plus soft steer)
    const pose = poseOnPath(state.s, state.x, _poseA);
    state.z = pose.z;
    // Look a bit ahead so the car banks with the curve, not the instantaneous sample
    const lookYaw = pathAtS(state.s + Math.max(1.5, state.speed * 0.9), _pathA).yaw;
    const yawTarget = lookYaw + steerBump;
    state.yaw = lerpAngle(state.yaw, yawTarget, Math.min(1, 14 * dt));

    carRoot.position.set(pose.x, pose.y, pose.z);
    carRoot.rotation.y = state.yaw;
    carRoot.rotation.z = lerp(carRoot.rotation.z, -steerBump * 0.55, Math.min(1, 10 * dt));

    // Spin tire pivots on local X (roda nodes wrapped in centered groups)
    const spin = (state.speed / Math.max(wheelRadius, 0.05)) * dt;
    for (let i = 0; i < wheelMeshes.length; i++) {
      wheelMeshes[i].rotation.x += spin;
    }

    if (state.s >= pathLength - 6) resetSim();

    updateWarnBand();
    updateChaseCamera(pose, dt);
  } else if (state.ready && !state.inspecting) {
    if (warnBand) warnBand.visible = false;
    updateChaseCamera(poseOnPath(state.s, state.x, _poseA), dt);
  } else if (warnBand && state.inspecting) {
    warnBand.visible = false;
  }

  controls.update();

  elStatRange.textContent = state.range >= 9 ? "> 2 m" : `${(state.range * 100).toFixed(0)} cm`;
  elStatError.textContent = `${state.errorPx >= 0 ? "+" : ""}${state.errorPx.toFixed(0)} px`;
  elStatSteer.textContent = state.steer.toFixed(2);
  elStatState.textContent = state.mode;

  renderer.render(scene, camera);
}

renderer.setAnimationLoop(frame);
loadAssets().catch((err) => {
  console.error(err);
  document.getElementById("loadHint").textContent = `Load failed: ${err.message || err}`;
});
