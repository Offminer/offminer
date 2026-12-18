// The landing hero's graphics card: a detailed 3D GPU whose three fans spin up and throw mined coins into the hall.
// Loaded after the page has rendered and only where WebGL works; it draws only while the hero is on screen.
// The labels on the coins are the contract's real parameters, never made-up winnings.
import {
  WebGLRenderer, Scene, PerspectiveCamera, Group, Mesh, InstancedMesh, BoxGeometry, CylinderGeometry, TorusGeometry,
  ExtrudeGeometry, Shape, Path, PlaneGeometry, CircleGeometry, MeshStandardMaterial, MeshBasicMaterial, HemisphereLight,
  DirectionalLight, PointLight, Vector3, Object3D, SRGBColorSpace, ACESFilmicToneMapping, AdditiveBlending,
  CanvasTexture, SpriteMaterial, Sprite, PMREMGenerator, DynamicDrawUsage, RoundedBoxGeometry, RoomEnvironment,
} from '../vendor/three.js';
import { cring, swell, setHum, onUnlock } from './sound.js';

const TAU = Math.PI * 2;
const clamp01 = (t) => Math.min(1, Math.max(0, t));
const outQuart = (t) => 1 - (1 - clamp01(t)) ** 4;
const smooth = (t) => ((t = clamp01(t)), t * t * (3 - 2 * t));
const lerp = (a, b, t) => a + (b - a) * t;

const L = 3.3; // card length
const H = 1.26; // card height
const FAN_R = 0.45;
const FAN_X = [-1.08, 0, 1.08];
const FAN_Y = -0.02;
const FRONT = 0.295; // z of the shroud's front face
const BASE = { x: 0.46, y: -0.58, z: 0.05 };
const MAX_SPIN = 24; // rad/s
const LABELS = [
  ['50 OFFM / round'],
  ['+OFFM'],
  ['LUCKY STRIKE', '1 in 4 paying rounds'],
  ['+OFFM'],
  ['HALVING', 'every 210,000 rounds'],
  ['50 OFFM / round'],
  ['MOTHER LODE', '1 in 625'],
  ['+OFFM'],
  ['21M MAX SUPPLY'],
];

function canvasTexture(w, h, paint) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const tex = new CanvasTexture(c);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 4;
  const redraw = (...a) => {
    const g = c.getContext('2d');
    g.clearRect(0, 0, w, h);
    paint(g, w, h, ...a);
    tex.needsUpdate = true;
  };
  redraw();
  return { tex, redraw };
}

/// The logo glyph recoloured, for the coin faces and fan hubs.
function tinted(img, color, w) {
  const h = Math.round((w * 620) / 800);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d');
  g.drawImage(img, 0, 0, w, h);
  g.globalCompositeOperation = 'source-in';
  g.fillStyle = color;
  g.fillRect(0, 0, w, h);
  return c;
}

function roundedRect(w, h, r) {
  const s = new Shape();
  const x = -w / 2;
  const y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r);
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

export function mountGpu({ canvas, pops, hero, calm, openingUntil = 0 }) {
  let renderer;
  try {
    renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
  } catch {
    return null;
  }
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.setClearColor(0x000000, 0);

  const scene = new Scene();
  const pmrem = new PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.55;
  pmrem.dispose();

  const camera = new PerspectiveCamera(30, 1, 0.1, 100);
  camera.position.set(0, 0, 12);

  scene.add(new HemisphereLight(0xffe2c0, 0x2a1406, 1.1));
  const key = new DirectionalLight(0xffc489, 3.1);
  key.position.set(-5, 6, 7);
  const rim = new DirectionalLight(0xff8a2a, 2.6);
  rim.position.set(6, 3, -5);
  const fill = new DirectionalLight(0xc0ccff, 0.45);
  fill.position.set(3, -4, 6);
  scene.add(key, rim, fill);

  // ------------------------------------------------------------------ textures
  const glyph = new Image();
  glyph.src = '/assets/img/logo-glyph.svg';

  const coinFace = canvasTexture(256, 256, (g, w, h, img) => {
    const r = w / 2;
    const grad = g.createRadialGradient(r * 0.72, r * 0.62, 8, r, r, r);
    grad.addColorStop(0, '#fff0b8');
    grad.addColorStop(0.4, '#ffc044');
    grad.addColorStop(0.82, '#ea8414');
    grad.addColorStop(1, '#9c4e06');
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
    g.lineWidth = 7;
    g.strokeStyle = 'rgba(122, 58, 2, 0.55)';
    g.beginPath();
    g.arc(r, r, r * 0.8, 0, TAU);
    g.stroke();
    g.lineWidth = 2;
    g.strokeStyle = 'rgba(255, 244, 205, 0.7)';
    g.beginPath();
    g.arc(r, r, r * 0.86, 0, TAU);
    g.stroke();
    g.fillStyle = 'rgba(122, 58, 2, 0.45)';
    for (let i = 0; i < 52; i++) {
      const a = (i / 52) * TAU;
      g.beginPath();
      g.arc(r + Math.cos(a) * r * 0.93, r + Math.sin(a) * r * 0.93, 2.6, 0, TAU);
      g.fill();
    }
    if (img) {
      const gw = 132;
      const gh = Math.round((gw * 620) / 800);
      g.drawImage(tinted(img, 'rgba(255, 246, 214, 0.85)', gw), r - gw / 2 - 2, r - gh / 2 - 2);
      g.drawImage(tinted(img, '#6a3302', gw), r - gw / 2, r - gh / 2);
    }
  });

  const hubFace = canvasTexture(128, 128, (g, w, h, img) => {
    const r = w / 2;
    g.fillStyle = '#16110e';
    g.beginPath();
    g.arc(r, r, r, 0, TAU);
    g.fill();
    g.lineWidth = 5;
    g.strokeStyle = '#f7931a';
    g.beginPath();
    g.arc(r, r, r * 0.84, 0, TAU);
    g.stroke();
    if (img) {
      const gw = 70;
      const gh = Math.round((gw * 620) / 800);
      g.drawImage(tinted(img, '#f7931a', gw), r - gw / 2, r - gh / 2);
    }
  });

  glyph.onload = () => {
    coinFace.redraw(glyph);
    hubFace.redraw(glyph);
  };

  // Motion blur for a spinning rotor: a smoky disc with random light streaks (no repeating pattern to strobe).
  const blur = canvasTexture(256, 256, (g, w) => {
    const r = w / 2;
    const fog = g.createRadialGradient(r, r, r * 0.24, r, r, r);
    fog.addColorStop(0, 'rgba(20, 15, 12, 0)');
    fog.addColorStop(0.08, 'rgba(20, 15, 12, 0.55)');
    fog.addColorStop(0.92, 'rgba(26, 19, 15, 0.62)');
    fog.addColorStop(1, 'rgba(26, 19, 15, 0)');
    g.fillStyle = fog;
    g.fillRect(0, 0, w, w);
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647), seed / 2147483647);
    for (let i = 0; i < 70; i++) {
      const rad = r * (0.3 + rnd() * 0.66);
      const a = rnd() * TAU;
      g.lineWidth = 0.8 + rnd() * 2.4;
      g.strokeStyle = i % 5 === 0 ? `rgba(255, 150, 60, ${0.08 + rnd() * 0.12})` : `rgba(255, 228, 200, ${0.04 + rnd() * 0.1})`;
      g.beginPath();
      g.arc(r, r, rad, a, a + 0.4 + rnd() * 1.3);
      g.stroke();
    }
  });

  const glow = canvasTexture(128, 128, (g, w) => {
    const r = w / 2;
    const grad = g.createRadialGradient(r, r, 0, r, r, r);
    grad.addColorStop(0, 'rgba(255, 246, 220, 1)');
    grad.addColorStop(0.18, 'rgba(255, 196, 96, 0.85)');
    grad.addColorStop(0.5, 'rgba(247, 147, 26, 0.25)');
    grad.addColorStop(1, 'rgba(247, 147, 26, 0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, w, w);
  });

  const strip = canvasTexture(2048, 72, (g, w, h) => {
    g.shadowColor = 'rgba(255, 140, 30, 0.95)';
    g.shadowBlur = 14;
    g.fillStyle = '#ffb347';
    g.textBaseline = 'middle';
    if ('fontStretch' in g) g.fontStretch = 'expanded';
    g.font = '850 50px Archivo, "Inter Tight", sans-serif';
    g.fillText('OFFMINER', 18, h / 2 + 2);
    g.font = '500 30px "Geist Mono", ui-monospace, monospace';
    g.textAlign = 'right';
    g.fillStyle = '#ffcf8a';
    g.fillText('HASHFORGE  OM-30  //  30 TILES  //  60 S ROUNDS', w - 18, h / 2 + 2);
    g.shadowBlur = 0;
    g.fillStyle = 'rgba(255, 170, 70, 0.55)';
    g.fillRect(390, h / 2 - 1, 640, 2);
  });
  document.fonts?.load('850 50px Archivo').then(() => strip.redraw(), () => {});

  // ------------------------------------------------------------------ the card
  const M = {
    shroud: new MeshStandardMaterial({ color: 0x1d1916, metalness: 0.82, roughness: 0.34 }),
    trim: new MeshStandardMaterial({ color: 0x9a9188, metalness: 1, roughness: 0.26 }),
    dark: new MeshStandardMaterial({ color: 0x0d0b0a, metalness: 0.3, roughness: 0.78 }),
    fin: new MeshStandardMaterial({ color: 0xcdc8c0, metalness: 1, roughness: 0.3 }),
    copper: new MeshStandardMaterial({ color: 0xd27b3e, metalness: 1, roughness: 0.24 }),
    back: new MeshStandardMaterial({ color: 0x25211d, metalness: 0.9, roughness: 0.4 }),
    pcb: new MeshStandardMaterial({ color: 0x0f150f, metalness: 0.2, roughness: 0.62 }),
    gold: new MeshStandardMaterial({ color: 0xe8b84f, metalness: 1, roughness: 0.2 }),
    bracket: new MeshStandardMaterial({ color: 0xd9d4cc, metalness: 1, roughness: 0.3 }),
    led: new MeshStandardMaterial({ color: 0xffa040, emissive: 0xff7a00, emissiveIntensity: 0, roughness: 0.4 }),
    blade: new MeshStandardMaterial({ color: 0x17120f, metalness: 0.2, roughness: 0.46, transparent: true }),
    hub: new MeshStandardMaterial({ map: hubFace.tex, metalness: 0.4, roughness: 0.4 }),
    strip: new MeshBasicMaterial({ map: strip.tex, transparent: true, opacity: 0, blending: AdditiveBlending, depthWrite: false, toneMapped: false }),
  };

  const rig = new Group(); // placed and scaled to fit the screen
  const card = new Group(); // animated
  rig.add(card);
  scene.add(rig);

  // Shroud: a bevelled plate with three fan openings.
  const plateShape = roundedRect(L, H, 0.13);
  for (const x of FAN_X) {
    const hole = new Path();
    hole.absarc(x, FAN_Y, FAN_R, 0, TAU, true);
    plateShape.holes.push(hole);
  }
  const plate = new Mesh(
    new ExtrudeGeometry(plateShape, { depth: 0.07, bevelEnabled: true, bevelThickness: 0.025, bevelSize: 0.025, bevelSegments: 3, curveSegments: 72 }),
    M.shroud,
  );
  plate.position.z = 0.2;
  card.add(plate);

  // Behind the fans, so the openings never show through.
  const shadowBox = new Mesh(new BoxGeometry(L - 0.2, H - 0.12, 0.03), M.dark);
  shadowBox.position.z = 0.15;
  card.add(shadowBox);

  // Lit rings round the fans, trim between them, a light bar and the name strip.
  for (const x of FAN_X) {
    const ring = new Mesh(new TorusGeometry(FAN_R + 0.004, 0.022, 14, 110), M.led);
    ring.position.set(x, FAN_Y, FRONT - 0.012);
    const inner = new Mesh(new TorusGeometry(FAN_R - 0.02, 0.012, 8, 96), M.dark);
    inner.position.set(x, FAN_Y, FRONT - 0.06);
    card.add(ring, inner);
  }
  for (const x of [-0.54, 0.54]) {
    const bar = new Mesh(new BoxGeometry(0.034, 0.52, 0.02), M.trim);
    bar.position.set(x, FAN_Y, FRONT + 0.006);
    card.add(bar);
  }
  const lightBar = new Mesh(new BoxGeometry(L - 0.55, 0.022, 0.012), M.led);
  lightBar.position.set(0, -H / 2 + 0.07, FRONT + 0.004);
  card.add(lightBar);
  const nameStrip = new Mesh(new PlaneGeometry(L - 0.36, (L - 0.36) * (72 / 2048)), M.strip);
  nameStrip.position.set(0, H / 2 - 0.08, FRONT + 0.004);
  card.add(nameStrip);

  // Fans.
  const bladeShape = new Shape();
  bladeShape.moveTo(0.1, -0.035);
  bladeShape.quadraticCurveTo(0.26, -0.1, 0.42, -0.06);
  bladeShape.quadraticCurveTo(0.445, 0.04, 0.4, 0.12);
  bladeShape.quadraticCurveTo(0.24, 0.07, 0.1, 0.05);
  bladeShape.lineTo(0.1, -0.035);
  const bladeGeo = new ExtrudeGeometry(bladeShape, { depth: 0.01, bevelEnabled: false, curveSegments: 10 });
  bladeGeo.translate(0, 0, -0.005);
  bladeGeo.rotateX(0.4);
  const hubGeo = new CylinderGeometry(0.105, 0.115, 0.07, 40);
  hubGeo.rotateX(Math.PI / 2);
  const strutGeo = new BoxGeometry(0.36, 0.024, 0.018);
  const blurMat = new MeshBasicMaterial({ map: blur.tex, transparent: true, opacity: 0, depthWrite: false });

  const fans = FAN_X.map((x, n) => {
    const fan = new Group();
    fan.position.set(x, FAN_Y, 0.235);
    for (let i = 0; i < 3; i++) {
      const strut = new Mesh(strutGeo, M.dark);
      const a = (i / 3) * TAU + 0.5;
      strut.position.set(Math.cos(a) * 0.25, Math.sin(a) * 0.25, -0.055);
      strut.rotation.z = a;
      fan.add(strut);
    }
    const rotor = new Group();
    for (let i = 0; i < 11; i++) {
      const b = new Mesh(bladeGeo, M.blade);
      b.rotation.z = (i / 11) * TAU;
      rotor.add(b);
    }
    const hub = new Mesh(hubGeo, M.dark);
    hub.position.z = 0.005;
    const cap = new Mesh(new CircleGeometry(0.1, 40), M.hub);
    cap.position.z = 0.042;
    rotor.add(hub, cap);
    const smear = new Mesh(new CircleGeometry(0.44, 64), blurMat);
    smear.position.z = 0.045;
    fan.add(rotor, smear);
    card.add(fan);
    return { rotor, smear, dir: n === 1 ? -1 : 1 };
  });

  // Heatsink: a fin stack between the shroud and the backplate, with copper heat pipes.
  const fins = new InstancedMesh(new BoxGeometry(0.016, H - 0.14, 0.4), M.fin, 66);
  const d = new Object3D();
  for (let i = 0; i < 66; i++) {
    d.position.set(-1.5 + (i / 65) * 3.05, 0, -0.04);
    d.updateMatrix();
    fins.setMatrixAt(i, d.matrix);
  }
  card.add(fins);
  const archGeo = new TorusGeometry(0.13, 0.026, 10, 28, Math.PI);
  for (const x of [-1.2, -0.96, -0.72, -0.48]) {
    const arch = new Mesh(archGeo, M.copper);
    arch.rotation.y = Math.PI / 2;
    arch.position.set(x, H / 2 - 0.1, -0.04);
    card.add(arch);
  }
  const pipeGeo = new CylinderGeometry(0.026, 0.026, 0.12, 14);
  pipeGeo.rotateZ(Math.PI / 2);
  for (const y of [-0.3, -0.1, 0.1, 0.3]) {
    const end = new Mesh(pipeGeo, M.copper);
    end.position.set(L / 2 - 0.03, y, -0.04);
    card.add(end);
  }

  const back = new Mesh(new RoundedBoxGeometry(L, H, 0.045, 3, 0.02), M.back);
  back.position.z = -0.27;
  card.add(back);

  // Board, PCIe edge with gold fingers, power socket and the IO bracket.
  const pcb = new Mesh(new BoxGeometry(2.3, H - 0.1, 0.03), M.pcb);
  pcb.position.set(-0.45, 0, -0.235);
  const tab = new Mesh(new BoxGeometry(1.05, 0.1, 0.03), M.pcb);
  tab.position.set(-0.62, -H / 2 - 0.04, -0.235);
  card.add(pcb, tab);
  const fingers = new InstancedMesh(new BoxGeometry(0.016, 0.075, 0.034), M.gold, 36);
  for (let i = 0; i < 36; i++) {
    d.position.set(-1.12 + i * 0.028 + (i >= 8 ? 0.03 : 0), -H / 2 - 0.045, -0.235);
    d.updateMatrix();
    fingers.setMatrixAt(i, d.matrix);
  }
  card.add(fingers);
  const socket = new Mesh(new BoxGeometry(0.3, 0.09, 0.13), M.dark);
  socket.position.set(0.72, H / 2 + 0.01, -0.06);
  const socketLed = new Mesh(new BoxGeometry(0.05, 0.02, 0.02), M.led);
  socketLed.position.set(0.95, H / 2 + 0.005, -0.06);
  card.add(socket, socketLed);
  const bracket = new Mesh(new BoxGeometry(0.022, H + 0.22, 0.56), M.bracket);
  bracket.position.set(-L / 2 - 0.03, 0.02, -0.06);
  const bracketTop = new Mesh(new BoxGeometry(0.16, 0.022, 0.56), M.bracket);
  bracketTop.position.set(-L / 2 - 0.1, 0.02 + (H + 0.22) / 2, -0.06);
  card.add(bracket, bracketTop);

  const ledLight = new PointLight(0xff8a1a, 0, 5, 2);
  ledLight.position.set(0, 0, 1.1);
  card.add(ledLight);

  // A warm halo behind the card lifts it off the photo.
  const halo = new Mesh(
    new PlaneGeometry(1, 1),
    new MeshBasicMaterial({ map: glow.tex, transparent: true, opacity: 0, blending: AdditiveBlending, depthWrite: false, toneMapped: false }),
  );
  halo.scale.set(L * 2.1, H * 3.2, 1);
  halo.position.z = -0.7;
  card.add(halo);

  // ------------------------------------------------------------------ coins
  const COINS = 60;
  const coinGeo = new CylinderGeometry(0.17, 0.17, 0.034, 44, 1);
  coinGeo.rotateX(Math.PI / 2);
  const edge = new MeshStandardMaterial({ color: 0xdf8d1c, metalness: 1, roughness: 0.28 });
  const face = new MeshStandardMaterial({ map: coinFace.tex, metalness: 0.92, roughness: 0.22 });
  const coins = new InstancedMesh(coinGeo, [edge, face, face], COINS);
  coins.instanceMatrix.setUsage(DynamicDrawUsage);
  coins.frustumCulled = false;
  scene.add(coins);
  const C = Array.from({ length: COINS }, () => ({ live: false, p: new Vector3(), v: new Vector3(), rx: 0, ry: 0, wx: 0, wy: 0, age: 0, life: 1 }));
  const hidden = new Object3D();
  hidden.scale.setScalar(0);
  hidden.updateMatrix();
  for (let i = 0; i < COINS; i++) coins.setMatrixAt(i, hidden.matrix);

  const flashes = Array.from({ length: 4 }, () => {
    const s = new Sprite(new SpriteMaterial({ map: glow.tex, blending: AdditiveBlending, transparent: true, opacity: 0, depthWrite: false, toneMapped: false }));
    s.visible = false;
    s.userData.age = 1;
    scene.add(s);
    return s;
  });

  // ------------------------------------------------------------------ layout
  let w = 1;
  let h = 1;
  let scale = 1;
  const resize = () => {
    w = canvas.clientWidth;
    h = canvas.clientHeight;
    if (!w || !h) return;
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, w * h > 1.4e6 ? 1.5 : 2));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    const vh = 2 * Math.tan((camera.fov * Math.PI) / 360) * camera.position.z;
    const vw = vh * camera.aspect;
    const wide = w >= 900 && w / h > 1.05;
    const cx = wide ? w * 0.7 : w * 0.5;
    const cy = wide ? Math.min(h * 0.35, 400) : Math.max(140, Math.min(innerHeight, h) * 0.225);
    const px = wide ? Math.min(w * 0.37, 660) : Math.min(w * 0.84, 440);
    scale = (px * vw) / w / 3.4;
    rig.position.set((cx / w * 2 - 1) * (vw / 2), (1 - (cy / h) * 2) * (vh / 2), 0);
    rig.scale.setScalar(scale);
  };

  // ------------------------------------------------------------------ bursts
  const tmp = new Vector3();
  let label = 0;
  function popLabel(at, big) {
    tmp.copy(at).project(camera);
    const [title, sub] = LABELS[label++ % LABELS.length];
    const el = document.createElement('span');
    el.className = `coin-pop${big || sub ? ' is-big' : ''}`;
    el.innerHTML = sub ? `${title}<small>${sub}</small>` : title;
    el.style.left = `${((tmp.x * 0.5 + 0.5) * w).toFixed(1)}px`;
    el.style.top = `${((-tmp.y * 0.5 + 0.5) * h - 30).toFixed(1)}px`;
    pops.append(el);
    el.addEventListener('animationend', () => el.remove(), { once: true });
  }

  function burst(n, big = false) {
    const ox = (Math.random() * 2 - 1) * 1.15;
    const origin = card.localToWorld(new Vector3(ox, H / 2 + 0.05, 0.05));
    let made = 0;
    for (const c of C) {
      if (made >= n) break;
      if (c.live) continue;
      made++;
      c.live = true;
      c.age = 0;
      c.life = 1.5 + Math.random() * 0.8;
      c.p.copy(origin).add(tmp.set((Math.random() - 0.5) * 0.3 * scale, 0, 0));
      c.v.set(((Math.random() - 0.5) * 2.8 + ox * 0.5) * scale, (3.4 + Math.random() * 2.6) * scale, 0.6 + Math.random() * 1.9);
      c.rx = Math.random() * TAU;
      c.ry = Math.random() * TAU;
      c.wx = (Math.random() - 0.5) * 18;
      c.wy = (Math.random() - 0.5) * 11;
    }
    const f = flashes.find((s) => s.userData.age >= 1) || flashes[0];
    f.position.copy(origin);
    f.userData.age = 0;
    f.userData.size = (big ? 2.2 : 1.4) * scale;
    f.visible = true;
    popLabel(origin, big);
    cring(big ? 1.15 : 0.8);
  }

  // ------------------------------------------------------------------ animation
  let visible = true;
  let raf = 0;
  let last = 0;
  let born = 0; // when the entrance starts
  let nextBurst = Infinity;
  let bursts = 0;
  let spin = 0;
  let smearSpin = 0;
  const pointer = { x: 0, y: 0, tx: 0, ty: 0 };
  if (matchMedia('(pointer: fine)').matches) {
    addEventListener('pointermove', (e) => {
      pointer.tx = e.clientX / innerWidth - 0.5;
      pointer.ty = e.clientY / innerHeight - 0.5;
    }, { passive: true });
  }

  function frame(now) {
    raf = 0;
    const t = now / 1000;
    const dt = Math.min(0.05, last ? t - last : 0.016);
    last = t;
    if (!born) born = t + Math.max(0, openingUntil - now) / 1000;
    const e = calm ? 9 : t - born; // seconds since the entrance began

    // Entrance: the card flies in out of the dark, turning, and powers up.
    const p = outQuart(e / 2);
    pointer.x += (pointer.tx - pointer.x) * Math.min(1, dt * 3);
    pointer.y += (pointer.ty - pointer.y) * Math.min(1, dt * 3);
    const bob = calm ? 0 : Math.sin(t * 1.3) * 0.05;
    card.position.set(0, bob, lerp(-18, 0, p));
    card.rotation.set(
      BASE.x + (1 - p) * 0.9 + pointer.y * 0.16 + (calm ? 0 : Math.sin(t * 0.7) * 0.02),
      BASE.y - (1 - p) * 2.8 + pointer.x * 0.3 + (calm ? 0 : Math.sin(t * 0.45) * 0.05),
      BASE.z + (1 - p) * -0.3,
    );
    const power = e < 0.7 ? 0 : e < 1.3 ? (Math.sin(e * 70) > -0.2 ? 0.7 : 0.1) : smooth((e - 1.3) / 0.4);
    M.led.emissiveIntensity = power * 2.6;
    M.strip.opacity = power;
    ledLight.intensity = power * 4;
    halo.material.opacity = smooth(e / 1.6) * 0.32;

    // Fans spin up, the blades fade into a blur as they go.
    const speed = calm ? 0 : MAX_SPIN * smooth((e - 0.6) / 1.8);
    spin += speed * dt;
    smearSpin += Math.min(speed, 8) * dt;
    const blurAmt = smooth(speed / MAX_SPIN);
    for (const f of fans) {
      f.rotor.rotation.z = spin * f.dir;
      f.smear.rotation.z = smearSpin * f.dir;
    }
    M.blade.opacity = 1 - blurAmt * 0.45;
    blurMat.opacity = blurAmt * 0.72;

    // Coins.
    if (!calm && e > 2.1 && nextBurst === Infinity) nextBurst = t;
    if (t >= nextBurst) {
      bursts++;
      const big = bursts % 5 === 0;
      burst(big ? 14 : 6 + Math.floor(Math.random() * 4), big);
      nextBurst = t + 1.7 + Math.random() * 1.3;
    }
    const g = 9.5 * scale;
    for (let i = 0; i < COINS; i++) {
      const c = C[i];
      if (!c.live) continue;
      c.age += dt;
      if (c.age >= c.life) {
        c.live = false;
        coins.setMatrixAt(i, hidden.matrix);
        continue;
      }
      c.v.y -= g * dt;
      c.p.addScaledVector(c.v, dt);
      c.rx += c.wx * dt;
      c.ry += c.wy * dt;
      const k = c.age / c.life;
      const s = scale * Math.min(1, c.age / 0.08) * (k > 0.82 ? 1 - (k - 0.82) / 0.18 : 1);
      d.position.copy(c.p);
      d.rotation.set(c.rx, c.ry, 0);
      d.scale.setScalar(s);
      d.updateMatrix();
      coins.setMatrixAt(i, d.matrix);
    }
    coins.instanceMatrix.needsUpdate = true;
    for (const f of flashes) {
      if (f.userData.age >= 1) continue;
      f.userData.age += dt / 0.45;
      const a = clamp01(f.userData.age);
      f.material.opacity = 1 - a;
      f.scale.setScalar(f.userData.size * (0.3 + a));
      if (a >= 1) f.visible = false;
    }

    renderer.render(scene, camera);
    if (!calm) loop();
  }
  const loop = () => {
    if (!raf && visible && !document.hidden) raf = requestAnimationFrame(frame);
  };

  new IntersectionObserver(([en]) => {
    visible = en.isIntersecting;
    setHum(visible && !calm);
    if (visible) {
      last = 0;
      loop();
    }
  }).observe(hero);
  document.addEventListener('visibilitychange', () => {
    last = 0;
    setHum(visible && !document.hidden && !calm);
    loop();
  });
  new ResizeObserver(() => {
    resize();
    if (calm) requestAnimationFrame(frame);
  }).observe(canvas);
  resize();
  requestAnimationFrame(frame);

  // The first click or key on the page unlocks audio: the power-up swell plays once per visit while the hero shows.
  onUnlock(() => {
    if (!visible || calm) return;
    try {
      if (sessionStorage.getItem('offminer:swell')) return;
      sessionStorage.setItem('offminer:swell', '1');
    } catch {}
    swell();
  });

  canvas.classList.add('is-ready');
  return { renderer };
}
