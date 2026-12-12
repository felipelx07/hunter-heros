/**
 * preview.js — harness visual da tarefa 03 (NÃO faz parte do jogo).
 *
 * Sobe o mundo real com os GLB do manifesto, 24 cápsulas de tributo (o que a
 * tarefa 04 vai substituir pelo actorView), névoa, fx e o passe de tinta; mede
 * draw calls/triângulos por `renderer.info` e desenha tudo na tela.
 *
 * Uso: /tests/render/preview.html?fog=1&view=overview&dome=1&fx=1
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { createWorld } from '../../src/render/world.js';
import { createFog } from '../../src/render/fog.js';
import { createFx } from '../../src/render/fx.js';
import { createInkPass } from '../../src/render/shaders/ink.js';
import { MATCH, DOME, VISION, BUDGET, CAMERA } from '../../src/core/params.js';

const q = new URLSearchParams(location.search);
const useFog = q.get('fog') !== '0';
const view = q.get('view') ?? 'overview';
const showDome = q.get('dome') !== '0';
const showFx = q.get('fx') !== '0';
const useInk = q.get('ink') !== '0';

const canvas = document.getElementById('viewport');
const statsEl = document.getElementById('stats');
const bootEl = document.getElementById('boot');

const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
renderer.setSize(innerWidth, innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.info.autoReset = false;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0d0d0e);
scene.fog = new THREE.FogExp2(0x6b5844, 0.0042);

const camera = new THREE.PerspectiveCamera(CAMERA.fov, innerWidth / innerHeight, CAMERA.near, CAMERA.far);

// câmera de pé no chão, terceira pessoa olhando para a Cornucópia
if (view === 'ground') {
  camera.position.set(-23, 5.2, 30);
  camera.lookAt(0, 2.4, 0);
} else if (view === 'close') {
  camera.position.set(-9, 3.2, 12);
  camera.lookAt(0, 4.2, 0);
} else if (view === 'top') {
  camera.position.set(0, 130, 0.01);
  camera.lookAt(0, 0, 0);
} else if (view === 'arena') {
  camera.position.set(34, 18, 44);
  camera.lookAt(0, 2, 0);
} else {
  camera.position.set(48, 26, 74);
  camera.lookAt(0, 2.0, 0);
}

// ---- luzes ----
const hemi = new THREE.HemisphereLight(0x9a8f7d, 0x241d15, 1.15);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xffc58a, 2.6);
sun.position.set(-70, 90, -55);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
sun.shadow.camera.left = -80;
sun.shadow.camera.right = 80;
sun.shadow.camera.top = 80;
sun.shadow.camera.bottom = -80;
sun.shadow.camera.near = 10;
sun.shadow.camera.far = 260;
sun.shadow.bias = -0.0008;
sun.shadow.normalBias = 0.04;
scene.add(sun);
const rim = new THREE.DirectionalLight(0xff7a2a, 0.55);
rim.position.set(60, 25, 70);
scene.add(rim);

// ---- assets ----
async function loadAssets() {
  const manifest = await fetch('/assets/manifest.json').then((r) => r.json());
  const loader = new GLTFLoader();
  // os GLB do pipeline vêm comprimidos com Draco (manifest.dracoDecoderPath)
  const draco = new DRACOLoader();
  draco.setDecoderPath(manifest.dracoDecoderPath || '/assets/draco/');
  loader.setDRACOLoader(draco);
  const load = (url) => new Promise((resolve, reject) => loader.load(url, resolve, undefined, reject));
  const assets = { props: {}, vegetation: {}, champions: {}, fauna: {}, clips: {} };

  const propList = manifest.props ?? [];
  const vegList = manifest.vegetation ?? [];
  let done = 0;
  const total = propList.length + vegList.length;

  for (const entry of propList) {
    const gltf = await load(entry.file);
    assets.props[entry.name] = gltf.scene;
    done++;
    bootEl.textContent = `carregando assets… ${done}/${total}`;
  }
  for (const entry of vegList) {
    const gltf = await load(entry.file);
    assets.vegetation[entry.name] = gltf.scene;
    done++;
    bootEl.textContent = `carregando assets… ${done}/${total}`;
  }
  return { assets, manifest };
}

// ---- tributos placeholder ----
function makeTributePlaceholders() {
  const group = new THREE.Group();
  group.name = 'preview-tributes';
  const geo = new THREE.CapsuleGeometry(0.34, 0.9, 4, 8);
  const mat = new THREE.MeshStandardMaterial({ color: 0x8b8577, roughness: 0.85 });
  const ringMat = new THREE.MeshStandardMaterial({ color: 0xd9b25f, roughness: 0.5, metalness: 0.2 });
  for (let i = 0; i < MATCH.tributes; i++) {
    const a = (i / MATCH.tributes) * Math.PI * 2;
    const body = new THREE.Mesh(geo, mat);
    body.position.set(Math.cos(a) * MATCH.spawnRingRadius, 0.78, Math.sin(a) * MATCH.spawnRingRadius);
    body.castShadow = true;
    const ringMesh = new THREE.Mesh(new THREE.TorusGeometry(0.55, 0.05, 6, 16), ringMat);
    ringMesh.rotation.x = Math.PI / 2;
    ringMesh.position.y = 0.04;
    body.add(ringMesh);
    group.add(body);
  }
  // fauna placeholder (5) para o orçamento de draw calls
  const faunaMat = new THREE.MeshStandardMaterial({ color: 0x5f563f, roughness: 0.95 });
  const faunaGeo = new THREE.CapsuleGeometry(0.45, 0.7, 4, 7);
  const faunaPos = [[-18, 22], [26, 12], [12, -28], [-30, -14], [0, -40]];
  for (const [x, z] of faunaPos) {
    const m = new THREE.Mesh(faunaGeo, faunaMat);
    m.position.set(x, 0.6, z);
    m.rotation.z = Math.PI / 2;
    m.castShadow = true;
    group.add(m);
  }
  return group;
}

// ---- estado mock (só o que o mundo/névoa consomem) ----
function makeMockState(time) {
  const actors = [];
  for (let i = 0; i < MATCH.tributes; i++) {
    const a = (i / MATCH.tributes) * Math.PI * 2 + 0.3;
    const r = MATCH.spawnRingRadius;
    actors.push({
      id: i + 1,
      classId: i % 2 === 0 ? 'cacadora' : 'vanguarda',
      pos: { x: Math.cos(a) * r, z: Math.sin(a) * r },
      alive: i !== 23,
      groupId: i < 4 ? 1 : null,
      vision: 11,
    });
  }
  const phaseIndex = Math.floor((time / 6) % DOME.phases.length);
  const phase = DOME.phases[phaseIndex];
  const radius = phase.radius * DOME.startRadius;
  return {
    playerId: 1,
    mode: 'arena',
    actors,
    dome: { phase: phaseIndex, radius, gas: phase.gas },
  };
}

// ---- boot ----
let world;
let fog;
let fx;
let tributes;
let inkPass;
let rt;
let frame = 0;
const clock = new THREE.Clock();
let elapsed = 0;

const perf = {
  samples: [],
  last: null,
  sample(ms = 1000) {
    return new Promise((resolve) => {
      const t0 = performance.now();
      const collect = () => {
        const s = perf.samples.slice();
        if (s.length === 0 || performance.now() - t0 < ms) {
          requestAnimationFrame(collect);
          return;
        }
        const fps = s.map((x) => x.fps).sort((a, b) => a - b);
        resolve({
          fpsAvg: Math.round(s.reduce((a, x) => a + x.fps, 0) / s.length),
          fpsP95: Math.round(fps[Math.floor(fps.length * 0.05)] ?? 0),
          drawCalls: Math.round(s.reduce((a, x) => a + x.drawCalls, 0) / s.length),
          tris: Math.round(s.reduce((a, x) => a + x.tris, 0) / s.length),
          msPerFrame: +(s.reduce((a, x) => a + x.ms, 0) / s.length).toFixed(2),
        });
      };
      requestAnimationFrame(collect);
    });
  },
};
window.__hhPerf = perf;
window.__hhErrors = [];
window.addEventListener('error', (e) => window.__hhErrors.push(String(e.message)));
window.addEventListener('unhandledrejection', (e) => window.__hhErrors.push(String(e.reason)));
{
  const origError = console.error.bind(console);
  console.error = (...args) => {
    window.__hhErrors.push(args.map((a) => (typeof a === 'string' ? a : String(a && a.message ? a.message : a))).join(' '));
    origError(...args);
  };
  const origWarn = console.warn.bind(console);
  console.warn = (...args) => {
    window.__hhErrors.push('WARN ' + args.map(String).join(' '));
    origWarn(...args);
  };
}

function updateStats(fps, drawCalls, tris, ms) {
  statsEl.textContent =
    `HUNTER HERO'S v2 — mundo (tarefa 03)\n` +
    `fps ${fps.toFixed(0).padStart(3)}   frame ${ms.toFixed(2)} ms\n` +
    `draw calls ${drawCalls} / ${BUDGET.drawCalls}\n` +
    `triângulos ${tris.toLocaleString('pt-BR')}\n` +
    `instâncias ${world?.stats.instances ?? 0} em ${world?.stats.instancedMeshes ?? 0} InstancedMesh\n` +
    `cúpula ${(world?.domeRadius ?? 0).toFixed(1)} m   névoa ${useFog ? 'on' : 'off'}`;
}

async function boot() {
  const { assets } = await loadAssets();
  world = createWorld(scene, assets, { MATCH, DOME, VISION, seed: 1 });
  fog = createFog(world, { MATCH, DOME, VISION, LOOP: { fogUpdateHz: VISION.fogHz } });
  fx = createFx(scene);
  fx.setPixelRatio(renderer.getPixelRatio());
  tributes = makeTributePlaceholders();
  scene.add(tributes);
  window.__hhWorld = world;
  window.__hhScene = scene;
  window.__hhCamera = camera;
  window.__hhRenderer = renderer;
  window.__hhAssets = assets;
  window.__hhThree = THREE;
  window.__hhFog = fog;
  window.__hhFx = fx;

  // O passe de tinta é opcional: `scene.js` (01-core) é dono do pós.
  // Aqui o RT é linear; se o jogo usar o passe, ele deve ser criado com
  // `linearInput: true` ou receber um RT já em sRGB (ver relatório).
  inkPass = createInkPass();
  inkPass.setSize(innerWidth * renderer.getPixelRatio(), innerHeight * renderer.getPixelRatio());
  rt = new THREE.WebGLRenderTarget(
    Math.floor(innerWidth * renderer.getPixelRatio()),
    Math.floor(innerHeight * renderer.getPixelRatio()),
    { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, type: THREE.HalfFloatType }
  );

  // efeitos de demonstração
  if (showFx) {
    fx.telegraph({ x: -14, z: 6 }, 4.5, 30, 0xff5a1e);
    fx.telegraph({ x: 12, z: 18 }, 3.2, 30, 0xffa53d);
    fx.ring({ x: 0, z: 8 }, 3.2, 0xffb066);
    fx.burst({ x: -6, z: 14 }, 0xff7a1e, { count: 40, y: 1.2, speed: 4 });
    fx.number({ x: -2, z: 10 }, 42, { y: 2.2 });
    fx.number({ x: 4, z: 6 }, 127, { y: 2.6, color: 0xffb066 });
  }

  bootEl.remove();
  renderer.setAnimationLoop(render);
}

function render() {
  const dt = Math.min(0.05, clock.getDelta());
  elapsed += dt;
  frame++;

  const state = makeMockState(elapsed);
  if (!showDome) state.dome = { radius: DOME.startRadius, phase: 0, gas: 2 };

  world.update(state, dt);
  fog.update(state, dt);
  fx.update(dt);

  // tributos giram a cabeça devagar (leitura de que estão vivos)
  tributes.rotation.y = Math.sin(elapsed * 0.05) * 0.02;

  const t0 = performance.now();
  renderer.info.reset();
  if (useInk) {
    renderer.setRenderTarget(rt);
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    inkPass.apply(renderer, rt.texture, null);
  } else {
    renderer.render(scene, camera);
  }
  const ms = performance.now() - t0;
  const { calls, triangles } = renderer.info.render;
  const fps = 1 / Math.max(dt, 0.0001);
  perf.samples.push({ fps, drawCalls: calls, tris: triangles, ms });
  if (perf.samples.length > 240) perf.samples.shift();
  if (frame % 12 === 0) updateStats(fps, calls, triangles, ms);

  window.__hhFrame = { calls, triangles, ms };
}

addEventListener('resize', () => {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  inkPass?.setSize(innerWidth * renderer.getPixelRatio(), innerHeight * renderer.getPixelRatio());
  rt?.setSize(innerWidth * renderer.getPixelRatio(), innerHeight * renderer.getPixelRatio());
});

boot().catch((err) => {
  bootEl.textContent = `erro: ${err.message}`;
  console.error(err);
});
