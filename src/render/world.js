/**
 * world.js — arena, terreno, props instanciados, cúpula, céu, água e colisão.
 *
 * Contrato (harness/CONTRACTS.md): createWorld(scene, assets, params) →
 *   { group, update, groundPoint, collide, dispose }.
 * Extras (opcionais, documentados no relatório): lineOfSight, stats, fogAnchor,
 * fogUniforms, dome, waterUniforms, groundUniforms.
 *
 * Decisões de arquitetura:
 * - Um InstancedMesh por (espécie × parte de material). Nunca um por prop.
 * - Colisão em BVH estático (three-mesh-bvh) construído a partir de proxies
 *   sólidos dos props/paredes; o BVH não é reconstruído em runtime.
 * - O layout é determinístico por seed e vive em `createLayout`, função pura,
 *   testável em Node sem WebGL.
 * - Nada de alocação dentro de `update`: só uniforms e uma leitura de estado.
 */
import * as THREE from 'three';
import { MeshBVH, SAH, acceleratedRaycast } from 'three-mesh-bvh';
import { MATCH, DOME, VISION } from '../core/params.js';
import { createSky } from './shaders/sky.js';
import { createGroundMaterial, attachGroundTexture } from './shaders/ground.js';
import { QUALITY } from './shaders/quality.js';
import { createWaterMaterial } from './shaders/water.js';
import { createDome } from './shaders/dome.js';
import { createBeacon } from './shaders/beacon.js';
import { createFogUniforms, patchMaterialForFog } from './shaders/fog.js';
import { createHullMaterial } from './shaders/ink.js';
import { attachSurfaceDetail } from './shaders/surface.js';
import { createFoliageMaterial } from './shaders/foliage.js';
import { PALETTE } from './shaders/common.js';

/**
 * Perfis de material derivado (tarefa 08). Números vêm do que cada família de
 * superfície pede: mineral/metal tem rugidez média e cavidade marcada; orgânico
 * (tronco, moita) tem cavidade maior e contato mais escuro na base.
 */
const PROP_SURFACE = Object.freeze({ roughness: 0.55, ao: 0.34, base: 0.32, grime: 0.55, grimeTint: 0x4a4438 });
const VEG_SURFACE = Object.freeze({ roughness: 0.38, ao: 0.46, base: 0.55, grime: 0.62, grimeTint: 0x353b2a });

// ---------------------------------------------------------------------------
// Constantes de composição visual (não são gameplay: gameplay vem de params).
// ---------------------------------------------------------------------------

export const TERRAIN_RADIUS = 200;
export const OUTER_RING = Object.freeze([62, 92]);
export const WATER_LEVEL = -0.3;
export const BODY_TOP = 1.75; // altura de colisão do corpo (m)

export const LAKES = Object.freeze([
  Object.freeze({ x: -85, z: 50, r: 20 }),
  Object.freeze({ x: 70, z: -70, r: 16 }),
  Object.freeze({ x: -40, z: -95, r: 14 }),
]);

export const RIVER = Object.freeze([
  Object.freeze({ x: 108, z: 105, w: 7 }),
  Object.freeze({ x: 94, z: 34, w: 9 }),
  Object.freeze({ x: 114, z: -26, w: 10 }),
  Object.freeze({ x: 88, z: -104, w: 11 }),
  Object.freeze({ x: 58, z: -152, w: 9 }),
]);

/** Espécies de prop: tamanho final, colisor e papel visual. */
const PROP_SPECS = Object.freeze({
  objetivo_cornucopia: { height: 8.5, footprint: 5.0, collider: { type: 'circle', r: 2.5 }, occluder: true, hero: true },
  estrutura_torre_vigia: { height: 12.0, footprint: 3.6, collider: { type: 'box', w: 2.6, d: 2.6 }, occluder: true, hero: true },
  bioma_ruina_carro: { height: 2.0, footprint: 5.4, collider: { type: 'box', w: 3.2, d: 1.7 }, occluder: false, hero: true },
  bioma_ruina_muro: { height: 2.8, footprint: 4.2, collider: { type: 'box', w: 3.8, d: 1.2 }, occluder: true, hero: true },
  bioma_ruina_laje: { height: 1.2, footprint: 3.4, collider: { type: 'box', w: 2.4, d: 2.4 }, occluder: false, hero: true },
  bioma_rocha_grande: { height: 2.6, footprint: 3.5, collider: { type: 'circle', r: 1.5 }, occluder: false, hero: true },
  bioma_rocha_espeto: { height: 4.5, footprint: 1.6, collider: { type: 'circle', r: 0.8 }, occluder: false },
  bioma_rocha_laje: { height: 1.0, footprint: 3.0, collider: { type: 'box', w: 2.2, d: 2.2 }, occluder: false },
  bioma_tronco_caido: { height: 1.1, footprint: 2.4, collider: { type: 'box', w: 1.0, d: 3.2 }, occluder: false },
  bioma_tronco_betula: { height: 6.0, footprint: 1.6, collider: { type: 'circle', r: 0.4 }, occluder: false },
  bioma_tronco_carvalho: { height: 6.0, footprint: 2.0, collider: { type: 'circle', r: 0.5 }, occluder: false },
  prop_fogueira_v1: { height: 1.0, footprint: 2.0, collider: { type: 'circle', r: 0.9 }, occluder: false },
  item_pod_suprimento: { height: 1.3, footprint: 1.6, collider: { type: 'circle', r: 0.7 }, occluder: false },
  prop_drone_batedor_v2: { height: 0.8, footprint: 1.4, collider: { type: 'circle', r: 0.5 }, occluder: false },
});

/** Vegetação: sem normalização de altura (os GLB já vêm em metros). */
const VEG_SPECS = Object.freeze({
  arvore_betula_21: { kind: 'tree', radius: 0.42 },
  arvore_betula_22: { kind: 'tree', radius: 0.42 },
  arvore_betula_23: { kind: 'tree', radius: 0.38 },
  arvore_carvalho_11: { kind: 'tree', radius: 0.5 },
  arvore_carvalho_12: { kind: 'tree', radius: 0.52 },
  arvore_carvalho_13: { kind: 'tree', radius: 0.55 },
  arvore_seca_31: { kind: 'tree', radius: 0.28 },
  arvore_seca_32: { kind: 'tree', radius: 0.3 },
  arbusto_41: { kind: 'bush', radius: 0 },
  arbusto_42: { kind: 'bush', radius: 0 },
  arbusto_43: { kind: 'bush', radius: 0 },
  rocha_51: { kind: 'rock', radius: 0.62 },
  rocha_52: { kind: 'rock', radius: 0.9 },
  rocha_53: { kind: 'rock', radius: 0.8 },
  tronco_caido_61: { kind: 'log', radius: 0, box: { w: 0.8, d: 4.6 } },
  tronco_caido_62: { kind: 'log', radius: 0, box: { w: 0.8, d: 4.6 } },
});

// ---------------------------------------------------------------------------
// Matemática pura (testável sem WebGL)
// ---------------------------------------------------------------------------

/** RNG determinística local (não importa core/rng: render não depende do sim). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(x, z) {
  const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

export function valueNoise2(x, z) {
  const xi = Math.floor(x);
  const zi = Math.floor(z);
  const xf = x - xi;
  const zf = z - zi;
  const u = xf * xf * (3 - 2 * xf);
  const v = zf * zf * (3 - 2 * zf);
  const a = hash2(xi, zi);
  const b = hash2(xi + 1, zi);
  const c = hash2(xi, zi + 1);
  const d = hash2(xi + 1, zi + 1);
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
}

export function fbm2(x, z, octaves = 3) {
  let v = 0;
  let amp = 0.5;
  let px = x;
  let pz = z;
  for (let i = 0; i < octaves; i++) {
    v += amp * valueNoise2(px, pz);
    px = px * 2.03 + 17.1;
    pz = pz * 2.03 + 9.7;
    amp *= 0.5;
  }
  return v;
}

/** Apótema de um hexágono de circunraio R. */
export function hexApothem(R) {
  return R * Math.cos(Math.PI / 6);
}

/** Distância radial até a borda do hexágono (circunraio R) no ângulo θ. */
export function hexRadiusAt(angle, R) {
  const step = Math.PI / 3;
  const a = ((angle % step) + step) % step;
  return (R * Math.cos(Math.PI / 6)) / Math.cos(a - Math.PI / 6);
}

/** true se (x,z) está dentro do hexágono de circunraio R (vértices em 0°, 60°, …). */
export function insideHex(x, z, R = 60) {
  const ap = hexApothem(R);
  for (let k = 0; k < 6; k++) {
    // normais das arestas ficam a 30° + 60°k quando os vértices ficam a 60°k
    const a = (k * Math.PI) / 3 + Math.PI / 6;
    if (x * Math.cos(a) + z * Math.sin(a) > ap) return false;
  }
  return true;
}

/** Profundidade de água (positiva = dentro de lago/rio). */
export function waterDepthAt(x, z) {
  let depth = 0;
  for (const lake of LAKES) {
    const d = lake.r - Math.hypot(x - lake.x, z - lake.z);
    if (d > depth) depth = d;
  }
  for (let i = 0; i < RIVER.length - 1; i++) {
    const a = RIVER[i];
    const b = RIVER[i + 1];
    const abx = b.x - a.x;
    const abz = b.z - a.z;
    const len2 = abx * abx + abz * abz;
    let t = ((x - a.x) * abx + (z - a.z) * abz) / len2;
    t = Math.max(0, Math.min(1, t));
    const w = a.w + (b.w - a.w) * t;
    const d = w - Math.hypot(x - (a.x + abx * t), z - (a.z + abz * t));
    if (d > depth) depth = d;
  }
  return depth;
}

/** Altura do terreno. Plana (0) dentro da arena, como manda docs/10. */
export function heightAt(x, z, arenaRadius = MATCH.arenaRadius) {
  const r = Math.hypot(x, z);
  if (r <= arenaRadius) return 0;

  const outside = r - arenaRadius;
  let h = 0;

  // relevo suave perto da borda
  h += fbm2(x * 0.035, z * 0.035, 3) * 2.2 * Math.min(1, outside / 18);
  h += Math.max(0, outside - 22) * 0.035;

  // depressões de lago/rio (a água fica abaixo de 0)
  const depth = waterDepthAt(x, z);
  if (depth > 0) {
    h -= 1.7 * Math.min(1, depth / 5);
  }

  // serra distante: fecha o horizonte
  const far = Math.max(0, r - 95);
  h += Math.pow(far / 105, 1.7) * 26;
  h += fbm2(x * 0.02 + 40, z * 0.02 - 20, 3) * Math.min(12, far * 0.12);

  return h;
}

/** Bioma visual por posição (4 regiões de docs/10). */
export function biomeAt(x, z, arenaRadius = MATCH.arenaRadius) {
  const r = Math.hypot(x, z);
  if (r < 16) return 'centro';
  const a = Math.atan2(z, x);
  const deg = ((a * 180) / Math.PI + 360) % 360;
  if (deg >= 15 && deg < 150) return 'mata';
  if (deg >= 150 && deg < 250) return 'rocha';
  if (deg >= 250 && deg < 345) return 'ruinas';
  return 'mata';
}

/**
 * Ganho de albedo do chão (tarefa 07).
 *
 * A tarefa 05 escureceu o palco em −39% (luminância central 57,1 → 34,7) e o chão
 * em volta do campeão virou quase-preto: sombra de contato e rim light não tinham
 * contra o que contrastar. A paleta terrosa de docs/12 estava certa; o *valor* não.
 * Este ganho é aplicado no albedo do terreno (linear), não na exposição: sobe o chão
 * sem lavar os props nem o céu, e mantém as razões entre biomas (mata continua mais
 * escura que a clareira). Medido por Pillow no crop 18–82% (ver 07-art-fix.md).
 */
export const GROUND_ALBEDO_GAIN = 2.75;

export function biomeColor(biome, n) {
  const c = new THREE.Color();
  switch (biome) {
    case 'centro': c.setHex(PALETTE.earthLight); break;
    case 'rocha': c.setHex(PALETTE.stoneDark); break;
    case 'ruinas': c.setHex(PALETTE.rust); break;
    default: c.setHex(PALETTE.moss); break;
  }
  const light = 0.82 + n * 0.36;
  c.multiplyScalar(light * GROUND_ALBEDO_GAIN);
  return c;
}

/** Ponto mais próximo de um triângulo 2D (para o empurrão de colisão). */
export function closestPointOnTriangle2D(px, pz, ax, az, bx, bz, cx, cz) {
  // arestas
  const edges = [
    [ax, az, bx, bz],
    [bx, bz, cx, cz],
    [cx, cz, ax, az],
  ];
  let bestX = ax;
  let bestZ = az;
  let bestD2 = Infinity;
  for (const [x0, z0, x1, z1] of edges) {
    const ex = x1 - x0;
    const ez = z1 - z0;
    const len2 = ex * ex + ez * ez;
    let t = len2 > 1e-9 ? ((px - x0) * ex + (pz - z0) * ez) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const qx = x0 + ex * t;
    const qz = z0 + ez * t;
    const dx = px - qx;
    const dz = pz - qz;
    const d2 = dx * dx + dz * dz;
    if (d2 < bestD2) {
      bestD2 = d2;
      bestX = qx;
      bestZ = qz;
    }
  }
  // se o ponto está dentro do triângulo, a distância é zero
  const inside = pointInTriangle2D(px, pz, ax, az, bx, bz, cx, cz);
  if (inside) return { x: px, z: pz, d2: 0, inside: true };
  return { x: bestX, z: bestZ, d2: bestD2, inside: false };
}

function pointInTriangle2D(px, pz, ax, az, bx, bz, cx, cz) {
  const d1 = (px - bx) * (az - bz) - (ax - bx) * (pz - bz);
  const d2 = (px - cx) * (bz - cz) - (bx - cx) * (pz - cz);
  const d3 = (px - ax) * (cz - az) - (cx - ax) * (pz - az);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

// ---------------------------------------------------------------------------
// Layout determinístico
// ---------------------------------------------------------------------------

const VEG_TREES = ['arvore_betula_21', 'arvore_betula_22', 'arvore_betula_23', 'arvore_carvalho_11', 'arvore_carvalho_12', 'arvore_carvalho_13', 'arvore_seca_31', 'arvore_seca_32'];
const VEG_BUSHES = ['arbusto_41', 'arbusto_42', 'arbusto_43'];
const VEG_ROCKS = ['rocha_51', 'rocha_52', 'rocha_53'];
const VEG_LOGS = ['tronco_caido_61', 'tronco_caido_62'];

/**
 * Gera a colocação de props/vegetação. Pura: mesma seed → mesmo layout.
 * Cada item: { species, category:'prop'|'vegetation', x, z, yaw, scale, biome,
 *              collider: null|{type:'circle',r}|{type:'box',w,d}, occluder, hero }
 */
export function createLayout({ seed = 1, arenaRadius = MATCH.arenaRadius, corridorRadius = MATCH.corridorRadius, spawnRingRadius = MATCH.spawnRingRadius } = {}) {
  const rng = mulberry32(seed);
  const items = [];
  const placed = [];

  const apothem = hexApothem(arenaRadius);

  function tooClose(x, z, min) {
    for (const p of placed) {
      const d = Math.hypot(x - p.x, z - p.z);
      if (d < min + p.r) return true;
    }
    return false;
  }

  function addProp(species, x, z, yaw, scale, extra = {}) {
    const spec = PROP_SPECS[species];
    if (!spec) return;
    const item = {
      species,
      category: 'prop',
      x,
      z,
      yaw,
      scale,
      biome: biomeAt(x, z, arenaRadius),
      collider: spec.collider ? { ...spec.collider } : null,
      occluder: !!spec.occluder,
      hero: !!spec.hero,
      tall: spec.height > 2.2,
      ...extra,
    };
    items.push(item);
    placed.push({ x, z, r: spec.collider?.type === 'circle' ? spec.collider.r : 2.0 });
  }

  function isRingClear(x, z) {
    if (!spawnRingRadius) return true;
    const r = Math.hypot(x, z);
    return Math.abs(r - spawnRingRadius) > 3.2;
  }

  /** Props dentro da arena: respeitam Cornucópia, anel de largada e espaçamento. */
  function placeProp(species, minR, maxR, degRange, opts = {}) {
    const spec = PROP_SPECS[species];
    if (!spec) return null;
    let guard = 0;
    while (guard < 200) {
      guard++;
      const radius = minR + rng() * (maxR - minR);
      const deg = degRange[0] + rng() * (degRange[1] - degRange[0]);
      let [x, z] = polar(rng, radius, deg, apothem);
      const d = Math.hypot(x, z);
      if (d < corridorRadius + (opts.clearCenter ?? 4)) continue;
      if (opts.keepRing !== false && !isRingClear(x, z)) continue;
      if (tooClose(x, z, opts.spacing ?? 2.4)) continue;
      addProp(species, x, z, rng() * Math.PI * 2, opts.scale ?? 1);
      return { x, z };
    }
    return null;
  }

  // --- centro: Cornucópia, fogueira, pods de suprimento ---
  addProp('objetivo_cornucopia', 0, 0, rng() * Math.PI * 2, 1);
  addProp('prop_fogueira_v1', 7.2, -5.4, rng() * Math.PI * 2, 1);
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + 0.4;
    const r = 11 + (i % 3) * 2.1;
    addProp('item_pod_suprimento', Math.cos(a) * r, Math.sin(a) * r, a + Math.PI, 1);
  }

  // --- ruínas (250°..345°): torre, carro queimado, corredores de muro, lajes ---
  placeProp('estrutura_torre_vigia', 30, 34, [268, 276], { spacing: 5, scale: 1 });
  placeProp('estrutura_torre_vigia', 44, 48, [318, 326], { spacing: 5, scale: 1 });
  placeProp('bioma_ruina_carro', 26, 30, [282, 290], { spacing: 4 });
  placeProp('bioma_ruina_carro', 40, 44, [300, 308], { spacing: 4 });
  for (const deg of [276, 296, 316, 336]) {
    placeProp('bioma_ruina_muro', 22, 44, [deg - 2, deg + 2], { spacing: 3.2 });
  }
  for (let i = 0; i < 3; i++) {
    placeProp('bioma_ruina_laje', 20, 46, [255 + i * 26, 263 + i * 26], { spacing: 3 });
  }
  placeProp('prop_fogueira_v1', 34, 38, [330, 338], { spacing: 3 });

  // --- rocha (150°..250°): rochas grandes, espetos e lajes como cobertura ---
  for (let i = 0; i < 4; i++) {
    placeProp('bioma_rocha_grande', 18, 46, [158 + i * 22, 170 + i * 22], { spacing: 4 });
  }
  for (let i = 0; i < 3; i++) {
    placeProp('bioma_rocha_espeto', 20, 44, [162 + i * 26, 172 + i * 26], { spacing: 2.8 });
  }
  for (let i = 0; i < 3; i++) {
    placeProp('bioma_rocha_laje', 22, 48, [152 + i * 30, 160 + i * 30], { spacing: 3.4 });
  }

  // --- mata (15°..150°): troncos caídos e árvores mortas de grande porte ---
  for (let i = 0; i < 2; i++) {
    placeProp('bioma_tronco_caido', 22, 46, [40 + i * 45, 52 + i * 45], { spacing: 4, scale: 0.8 });
  }
  placeProp('bioma_tronco_betula', 24, 42, [60, 75], { spacing: 3 });
  placeProp('bioma_tronco_carvalho', 28, 44, [100, 115], { spacing: 3 });

  // --- cenário fora do hexágono: torres e fogueiras de acampamento ---
  let outsideProps = 0;
  while (outsideProps < 3) {
    const a = rng() * Math.PI * 2;
    const r = OUTER_RING[0] + 6 + rng() * 22;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (waterDepthAt(x, z) > 0.4) continue;
    addProp(outsideProps === 2 ? 'prop_fogueira_v1' : 'estrutura_torre_vigia', x, z, rng() * Math.PI * 2, 1, { outside: true });
    outsideProps++;
  }

  // --- vegetação interna (cobertura e esconderijo) ---
  function placeVeg(species, kind, count, { minR, maxR, arc, scaleRange, blocking = false }) {
    let guard = 0;
    let made = 0;
    while (made < count && guard < count * 40) {
      guard++;
      const [x, z] = polar(rng, minR + rng() * (maxR - minR), arc[0] + rng() * (arc[1] - arc[0]), apothem - 1.6);
      if (!insideHex(x, z, arenaRadius - 1.4)) continue;
      if (Math.hypot(x, z) < corridorRadius + 3.4) continue;
      if (blocking && (!isRingClear(x, z) || tooClose(x, z, 0.9))) continue;
      const scale = scaleRange[0] + rng() * (scaleRange[1] - scaleRange[0]);
      const spec = VEG_SPECS[species];
      items.push({
        species,
        category: 'vegetation',
        x,
        z,
        yaw: rng() * Math.PI * 2,
        scale,
        biome: biomeAt(x, z, arenaRadius),
        collider: spec.radius > 0 ? { type: 'circle', r: spec.radius * scale } : spec.box ? { type: 'box', w: spec.box.w * scale, d: spec.box.d * scale } : null,
        occluder: false,
        kind,
      });
      placed.push({ x, z, r: Math.max(spec.radius * scale, 0.4) });
      made++;
    }
    return made;
  }

  // mata fechada: pinheiros/bétulas densos
  for (const species of VEG_TREES) {
    placeVeg(species, 'tree', 4, { minR: 18, maxR: 54, arc: [20, 145], scaleRange: [0.85, 1.15], blocking: true });
  }
  for (const species of VEG_BUSHES) {
    placeVeg(species, 'bush', 12, { minR: 18, maxR: 55, arc: [15, 150], scaleRange: [0.8, 1.25] });
    placeVeg(species, 'bush', 6, { minR: 22, maxR: 52, arc: [250, 340], scaleRange: [0.8, 1.1] });
  }
  // rocha: pedras e lajes baixas (cobertura dura)
  for (const species of VEG_ROCKS) {
    placeVeg(species, 'rock', 9, { minR: 18, maxR: 54, arc: [150, 250], scaleRange: [1.4, 2.8], blocking: true });
    placeVeg(species, 'rock', 3, { minR: 20, maxR: 50, arc: [0, 360], scaleRange: [1.0, 1.8], blocking: true });
  }
  for (const species of VEG_LOGS) {
    placeVeg(species, 'log', 5, { minR: 20, maxR: 52, arc: [20, 340], scaleRange: [1.0, 1.4], blocking: true });
  }
  // árvores secas nas ruínas (silhueta de corredor)
  placeVeg('arvore_seca_31', 'tree', 6, { minR: 20, maxR: 50, arc: [255, 340], scaleRange: [0.9, 1.3], blocking: true });
  placeVeg('arvore_seca_32', 'tree', 4, { minR: 24, maxR: 48, arc: [150, 250], scaleRange: [0.9, 1.2], blocking: true });

  // --- anel externo 62..92 m: mata visual, lagos e rio ficam limpos ---
  function placeOuter(species, kind, count, scaleRange) {
    let guard = 0;
    let made = 0;
    while (made < count && guard < count * 30) {
      guard++;
      const angle = rng() * Math.PI * 2;
      // densidade maior na faixa visível (62..75 m); o anel distante fica ralo
      const radius = OUTER_RING[0] + Math.pow(rng(), 1.55) * (OUTER_RING[1] - OUTER_RING[0]);
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius;
      if (waterDepthAt(x, z) > 0.4) continue;
      const scale = scaleRange[0] + rng() * (scaleRange[1] - scaleRange[0]);
      const spec = VEG_SPECS[species];
      items.push({
        species,
        category: 'vegetation',
        x,
        z,
        yaw: rng() * Math.PI * 2,
        scale,
        biome: biomeAt(x, z, arenaRadius),
        collider: null,
        occluder: false,
        kind,
        outside: true,
      });
      made++;
    }
    return made;
  }

  const outerTreeCounts = [36, 34, 32, 30, 28, 26, 18, 16];
  VEG_TREES.forEach((species, i) => {
    placeOuter(species, 'tree', outerTreeCounts[i], [0.85, 1.25]);
  });
  VEG_BUSHES.forEach((species) => {
    placeOuter(species, 'bush', 18, [0.9, 1.3]);
  });
  VEG_ROCKS.forEach((species) => {
    placeOuter(species, 'rock', 18, [1.2, 2.6]);
  });
  VEG_LOGS.forEach((species) => {
    placeOuter(species, 'log', 10, [1.0, 1.4]);
  });

  return items.map((item) => {
    const r = Math.hypot(item.x, item.z);
    const angle = Math.atan2(item.z, item.x);
    // 8 setores para culling por frustum; 2 faixas radiais para LOD/medição
    const sector = Math.floor(((angle + Math.PI) / (Math.PI * 2)) * LOD_SECTORS) % LOD_SECTORS;
    const band = r <= arenaRadius ? 'arena' : r <= 75 ? 'near' : 'far';
    return { ...item, sector, band, radius: r };
  });
}

/** Setores angulares usados para dividir cada InstancedMesh. */
export const LOD_SECTORS = 4;

function polar(rng, minR, deg, apothem) {
  const radius = minR + rng() * 6;
  const a = (deg * Math.PI) / 180;
  let x = Math.cos(a) * radius;
  let z = Math.sin(a) * radius;
  // segurança: nunca nasce fora do hexágono
  const ap = apothem - 2.2;
  for (let k = 0; k < 6; k++) {
    const nx = Math.cos((k * Math.PI) / 3 + Math.PI / 6);
    const nz = Math.sin((k * Math.PI) / 3 + Math.PI / 6);
    const d = x * nx + z * nz;
    if (d > ap) {
      x -= nx * (d - ap);
      z -= nz * (d - ap);
    }
  }
  return [x, z];
}

// ---------------------------------------------------------------------------
// Estado da cúpula (defensivo: o núcleo pode expor de mais de uma forma)
// ---------------------------------------------------------------------------

/**
 * Lê a cúpula do state sem acoplar ao formato interno do sim.
 * Aceita state.dome.radius (metros ou fração ≤1,5), state.domeRadius,
 * state.dome.phase (índice) e devolve metros + centro + gás.
 */
export function domeTargetFromState(state, params = { DOME, MATCH }, out = null) {
  const startRadius = params?.DOME?.startRadius ?? DOME.startRadius;
  const phases = params?.DOME?.phases ?? DOME.phases;
  const dome = state?.dome ?? state?.zone ?? null;
  const result = out ?? { radius: startRadius, phase: 0, gas: 0, x: 0, z: 0 };

  let radius = null;
  let phase = null;
  let gas = null;
  let cx = 0;
  let cz = 0;

  if (dome && typeof dome === 'object') {
    if (typeof dome.phase === 'number') phase = dome.phase;
    if (typeof dome.radius === 'number') radius = dome.radius;
    if (typeof dome.fraction === 'number') radius = dome.fraction * startRadius;
    gas = typeof dome.gas === 'number' ? dome.gas : typeof dome.gasRate === 'number' ? dome.gasRate : null;
    const c = dome.center ?? dome.centre;
    if (c && typeof c.x === 'number') {
      cx = c.x;
      cz = c.z;
    } else if (typeof dome.x === 'number' && typeof dome.z === 'number') {
      cx = dome.x;
      cz = dome.z;
    }
  } else if (typeof state?.domeRadius === 'number') {
    radius = state.domeRadius;
    cx = state.domeCenter?.x ?? 0;
    cz = state.domeCenter?.z ?? 0;
  }

  if (radius === null && phase !== null) {
    const p = phases[Math.max(0, Math.min(phases.length - 1, phase))];
    radius = p.radius * startRadius;
    if (gas === null) gas = p.gas;
  }
  if (radius === null) radius = startRadius;
  // fração (fases usam 0..0.8) vs metros: valores ≤1,5 são fração
  if (radius > 0 && radius <= 1.5) radius *= startRadius;
  radius = Math.max(0, radius);

  if (phase === null) {
    phase = phases.findIndex((p) => Math.abs(p.radius * startRadius - radius) < 0.01);
    if (phase < 0) phase = 0;
  }
  if (gas === null) gas = phases[Math.min(phases.length - 1, phase)]?.gas ?? 0;

  result.radius = radius;
  result.phase = phase;
  result.gas = gas;
  result.x = cx;
  result.z = cz;
  return result;
}

// ---------------------------------------------------------------------------
// Geometrias auxiliares
// ---------------------------------------------------------------------------

function makeTerrain({ arenaRadius = 60 } = {}) {
  const angles = 128;
  const rings = [];
  for (let r = 1.6; r < arenaRadius; r += 4) rings.push({ r });
  for (let r = arenaRadius; r <= 96; r += 3) rings.push({ r });
  for (let r = 100; r <= TERRAIN_RADIUS; r += 7) rings.push({ r });

  const verts = [];
  const colors = [];
  const biomes = [];
  const indices = [];

  const rowOffset = [];
  // centro
  verts.push(0, heightAt(0, 0, arenaRadius), 0);
  colors.push(...biomeColor('centro', 0.6).toArray());
  biomes.push(0, 0, 0);
  let ringStart = 0;

  for (let ri = 0; ri < rings.length; ri++) {
    const { r } = rings[ri];
    rowOffset.push(verts.length / 3);
    for (let ai = 0; ai < angles; ai++) {
      const a = (ai / angles) * Math.PI * 2;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      const y = heightAt(x, z, arenaRadius);
      verts.push(x, y, z);
      const n = fbm2(x * 0.06, z * 0.06, 2);
      const biome = biomeAt(x, z, arenaRadius);
      const c = biomeColor(biome, n);
      if (y < -0.1) c.lerp(new THREE.Color(0x2a2620), 0.6); // leito de lago
      if (r > 96) c.multiplyScalar(0.82);
      colors.push(c.r, c.g, c.b);
      // pesos de bioma para o contraste tonal do shader (mata, rocha, ruínas).
      // Interpolados entre vértices, viram transições suaves de valor no chão.
      biomes.push(
        biome === 'mata' ? 1 : 0,
        biome === 'rocha' ? 1 : 0,
        biome === 'ruinas' ? 1 : 0,
      );
    }
  }

  // leque do centro para o primeiro anel
  for (let ai = 0; ai < angles; ai++) {
    const a0 = rowOffset[0] + ai;
    const a1 = rowOffset[0] + ((ai + 1) % angles);
    indices.push(ringStart, a1, a0);
  }
  for (let ri = 0; ri < rings.length - 1; ri++) {
    const a0 = rowOffset[ri];
    const b0 = rowOffset[ri + 1];
    for (let ai = 0; ai < angles; ai++) {
      const an = (ai + 1) % angles;
      const p0 = a0 + ai;
      const p1 = a0 + an;
      const p2 = b0 + ai;
      const p3 = b0 + an;
      indices.push(p0, p3, p2, p0, p1, p3);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setAttribute('aBiome', new THREE.Float32BufferAttribute(biomes, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function makeArenaFence({ radius = 60, segments = 7 } = {}) {
  const positions = [];
  const indices = [];
  const linePoints = [];

  const corners = [];
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    corners.push({ x: Math.cos(a) * radius, z: Math.sin(a) * radius });
  }

  const pushPost = (x, z, yaw) => {
    const w = 0.16;
    const h = 2.4;
    const hw = w / 2;
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    const base = positions.length / 3;
    const cornersLocal = [
      [-hw, 0, -hw], [hw, 0, -hw], [hw, 0, hw], [-hw, 0, hw],
      [-hw, h, -hw], [hw, h, -hw], [hw, h, hw], [-hw, h, hw],
    ];
    for (const [lx, ly, lz] of cornersLocal) {
      positions.push(x + lx * c - lz * s, ly, z + lx * s + lz * c);
    }
    const faces = [
      [0, 1, 2], [0, 2, 3],
      [4, 6, 5], [4, 7, 6],
      [0, 4, 5], [0, 5, 1],
      [1, 5, 6], [1, 6, 2],
      [2, 6, 7], [2, 7, 3],
      [3, 7, 4], [3, 4, 0],
    ];
    for (const f of faces) indices.push(base + f[0], base + f[1], base + f[2]);
  };

  for (let e = 0; e < 6; e++) {
    const a = corners[e];
    const b = corners[(e + 1) % 6];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz);
    const yaw = Math.atan2(dx, dz);
    for (let i = 0; i <= segments; i++) {
      const t = i / segments;
      pushPost(a.x + dx * t, a.z + dz * t, yaw);
    }
    // dois fios de arame
    for (const y of [1.0, 1.75]) {
      linePoints.push(a.x, y, a.z, b.x, y, b.z);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  const lineGeo = new THREE.BufferGeometry();
  lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(linePoints, 3));

  return { geo, lineGeo };
}

function makeWaterGeometry() {
  const positions = [];
  const uvs = [];
  const shores = [];
  const indices = [];

  const addVertex = (x, z, shore) => {
    positions.push(x, WATER_LEVEL, z);
    uvs.push(x * 0.05, z * 0.05);
    shores.push(shore);
    return positions.length / 3 - 1;
  };

  const rings = 7;
  const segs = 28;
  for (const lake of LAKES) {
    const center = addVertex(lake.x, lake.z, 0);
    const start = positions.length / 3;
    for (let ri = 1; ri <= rings; ri++) {
      const rr = (ri / rings) * lake.r;
      for (let si = 0; si < segs; si++) {
        const a = (si / segs) * Math.PI * 2;
        const x = lake.x + Math.cos(a) * rr;
        const z = lake.z + Math.sin(a) * rr;
        addVertex(x, z, Math.pow(ri / rings, 2.2));
      }
    }
    for (let si = 0; si < segs; si++) {
      indices.push(center, start + si, start + ((si + 1) % segs));
    }
    for (let ri = 1; ri < rings; ri++) {
      const inner = start + (ri - 1) * segs;
      const outer = start + ri * segs;
      for (let si = 0; si < segs; si++) {
        const sn = (si + 1) % segs;
        indices.push(inner + si, outer + si, outer + sn);
        indices.push(inner + si, outer + sn, inner + sn);
      }
    }
  }

  // rio: faixa ao longo da polilinha
  const cross = 8;
  let prevRing = null;
  for (let i = 0; i < RIVER.length; i++) {
    const p = RIVER[i];
    const prev = RIVER[Math.max(0, i - 1)];
    const next = RIVER[Math.min(RIVER.length - 1, i + 1)];
    const dx = next.x - prev.x;
    const dz = next.z - prev.z;
    const len = Math.hypot(dx, dz) || 1;
    const nx = -dz / len;
    const nz = dx / len;
    const ring = [];
    for (let c = 0; c < cross; c++) {
      const t = c / (cross - 1);
      const off = (t - 0.5) * 2 * p.w;
      const shore = Math.pow(Math.abs(t - 0.5) * 2, 2.2) * 0.9 + 0.06;
      ring.push(addVertex(p.x + nx * off, p.z + nz * off, shore));
    }
    if (prevRing) {
      for (let c = 0; c < cross - 1; c++) {
        indices.push(prevRing[c], ring[c], ring[c + 1]);
        indices.push(prevRing[c], ring[c + 1], prevRing[c + 1]);
      }
    }
    prevRing = ring;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aShore', new THREE.Float32BufferAttribute(shores, 1));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

// ---------------------------------------------------------------------------
// Colisão: BVH estático
// ---------------------------------------------------------------------------

function makePrismCircle(x, z, r, h, sides = 8) {
  const pos = [];
  const idx = [];
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2;
    pos.push(x + Math.cos(a) * r, 0, z + Math.sin(a) * r);
    pos.push(x + Math.cos(a) * r, h, z + Math.sin(a) * r);
  }
  for (let i = 0; i < sides; i++) {
    const n = (i + 1) % sides;
    const a0 = i * 2;
    const a1 = i * 2 + 1;
    const b0 = n * 2;
    const b1 = n * 2 + 1;
    idx.push(a0, b0, a1, a1, b0, b1);
  }
  return { pos, idx };
}

function makePrismBox(x, z, w, d, h, yaw) {
  const hw = w / 2;
  const hd = d / 2;
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  const local = [
    [-hw, 0, -hd], [hw, 0, -hd], [hw, 0, hd], [-hw, 0, hd],
    [-hw, h, -hd], [hw, h, -hd], [hw, h, hd], [-hw, h, hd],
  ];
  const pos = [];
  for (const [lx, ly, lz] of local) {
    pos.push(x + lx * c - lz * s, ly, z + lx * s + lz * c);
  }
  const faces = [
    [0, 1, 2], [0, 2, 3],
    [4, 6, 5], [4, 7, 6],
    [0, 4, 5], [0, 5, 1],
    [1, 5, 6], [1, 6, 2],
    [2, 6, 7], [2, 7, 3],
    [3, 7, 4], [3, 4, 0],
  ];
  const idx = [];
  for (const f of faces) idx.push(f[0], f[1], f[2]);
  return { pos, idx };
}

function mergeParts(parts) {
  let vCount = 0;
  let iCount = 0;
  for (const p of parts) {
    vCount += p.pos.length / 3;
    iCount += p.idx.length;
  }
  const position = new Float32Array(vCount * 3);
  const index = new Uint32Array(iCount);
  let vo = 0;
  let io = 0;
  let baseVertex = 0;
  for (const p of parts) {
    position.set(p.pos, vo);
    for (let i = 0; i < p.idx.length; i++) index[io + i] = p.idx[i] + baseVertex;
    vo += p.pos.length;
    baseVertex += p.pos.length / 3;
    io += p.idx.length;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

function buildColliderParts(items, arenaRadius) {
  const blockers = [];
  const occluders = [];

  for (const item of items) {
    if (!item.collider) continue;
    let part;
    if (item.category === 'prop') {
      const spec = PROP_SPECS[item.species];
      const h = spec?.height ?? 2;
      if (item.collider.type === 'circle') {
        part = makePrismCircle(item.x, item.z, item.collider.r, h);
      } else {
        part = makePrismBox(item.x, item.z, item.collider.w, item.collider.d, h, item.yaw);
      }
    } else if (item.collider.type === 'circle') {
      const h = item.kind === 'rock' ? 1.4 : 5.0;
      part = makePrismCircle(item.x, item.z, item.collider.r, h * item.scale);
    } else {
      part = makePrismBox(item.x, item.z, item.collider.w, item.collider.d, 1.1, item.yaw);
    }
    blockers.push(part);
    if (item.occluder) {
      const spec = PROP_SPECS[item.species];
      const h = spec?.height ?? 3;
      const oc = item.collider.type === 'circle'
        ? makePrismCircle(item.x, item.z, item.collider.r, h)
        : makePrismBox(item.x, item.z, item.collider.w, item.collider.d, h, item.yaw);
      occluders.push(oc);
    }
  }

  // parede do hexágono: 6 caixas finas nas arestas
  const corners = [];
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    corners.push({ x: Math.cos(a) * arenaRadius, z: Math.sin(a) * arenaRadius });
  }
  for (let e = 0; e < 6; e++) {
    const a = corners[e];
    const b = corners[(e + 1) % 6];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz);
    const yaw = Math.atan2(dx, dz);
    blockers.push(makePrismBox((a.x + b.x) / 2, (a.z + b.z) / 2, 2.4, len, 8, yaw));
    occluders.push(makePrismBox((a.x + b.x) / 2, (a.z + b.z) / 2, 0.9, len, 8, yaw));
  }

  return { blockers, occluders };
}

// ---------------------------------------------------------------------------
// Folhagem em planos cruzados (alpha cutout)
// ---------------------------------------------------------------------------

export const FOLIAGE_TEXTURE_URL = '/assets/textures/foliage_clump.png';

/**
 * Coloca moitas decorativas DENTRO do hexágono (tarefa 05, item 5): a mata lê como
 * mata fechada, não como 174 objetos espalhados. Pura e determinística.
 *
 * Não entram no `layout` de propósito: são decoração sem colisor (4 triângulos cada),
 * e misturá-las ao layout mexeria no orçamento de instâncias medido pela 03.
 */
export function makeFoliageClumps({ seed = 1, arenaRadius = 60, corridorRadius = 2.5, spawnRingRadius = MATCH.spawnRingRadius, count = 300 } = {}) {
  const rng = mulberry32((seed * 7919 + 13) >>> 0);
  const out = [];
  let guard = 0;
  while (out.length < count && guard < count * 40) {
    guard++;
    const angle = rng() * Math.PI * 2;
    const radius = 11 + Math.sqrt(rng()) * (arenaRadius - 15);
    const x = Math.cos(angle) * radius;
    const z = Math.sin(angle) * radius;
    if (!insideHex(x, z, arenaRadius - 2.4)) continue;
    if (Math.hypot(x, z) < corridorRadius + 4.5) continue;
    if (spawnRingRadius && Math.abs(radius - spawnRingRadius) < 2.2) continue;
    const deg = ((angle * 180) / Math.PI + 360) % 360;
    // concentração por bioma: mata fechada, ruínas com pouco mato, rocha quase nada
    const bias = deg >= 15 && deg < 150 ? 0.55 : deg >= 250 && deg < 345 ? 0.3 : 0.15;
    if (rng() > bias) continue;
    out.push({
      x,
      z,
      yaw: rng() * Math.PI * 2,
      scale: 1.0 + rng() * 1.0,
      biome: biomeAt(x, z, arenaRadius),
      clump: true,
    });
  }
  return out;
}

/** Dois quadrados verticais cruzados (1 m de largura, 1 m de altura, base em y=0). */
export function makeFoliageCardGeometry() {
  const pos = [];
  const uv = [];
  const idx = [];
  const quad = (ax, az, bx, bz) => {
    const base = pos.length / 3;
    pos.push(ax, 0, az, bx, 0, bz, bx, 1, bz, ax, 1, az);
    uv.push(0, 0, 1, 0, 1, 1, 0, 1);
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  quad(-0.5, -0.5, 0.5, 0.5);
  quad(0.5, -0.5, -0.5, 0.5);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

// ---------------------------------------------------------------------------
// Instancing
// ---------------------------------------------------------------------------

/** Coleta malhas de um GLB e assa a transformação local em cada geometria. */
function collectParts(root) {
  if (!root) return [];
  const parts = [];
  root.updateWorldMatrix(true, true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const tmp = new THREE.Matrix4();

  root.traverse((obj) => {
    if (!obj.isMesh || !obj.geometry || !obj.material) return;
    tmp.multiplyMatrices(inv, obj.matrixWorld);

    const src = obj.geometry;
    const index = src.getIndex();
    const materialList = Array.isArray(obj.material) ? obj.material : [obj.material];
    const groups = src.groups && src.groups.length > 0 ? src.groups : null;

    // Um grupo por material: assegura "1 InstancedMesh por (espécie × material)".
    const slices = [];
    if (groups && materialList.length > 1) {
      for (const group of groups) {
        if (!group.count) continue;
        slices.push({
          material: materialList[group.materialIndex ?? 0],
          start: group.start,
          count: group.count,
        });
      }
    } else {
      slices.push({
        material: materialList[0],
        start: 0,
        count: index ? index.count : src.attributes.position.count,
      });
    }

    for (const slice of slices) {
      const clone = new THREE.BufferGeometry();
      for (const name of Object.keys(src.attributes)) {
        // As partes compartilham os buffers do GLB em memória; a geometria
        // resultante só é usada para instancing e nunca é mutada.
        clone.setAttribute(name, src.attributes[name]);
      }
      const sub = index ? Array.from(index.array.slice(slice.start, slice.start + slice.count)) : null;
      let idx;
      if (sub) {
        idx = new Uint32Array(sub);
      } else {
        idx = new Uint32Array(slice.count);
        for (let i = 0; i < slice.count; i++) idx[i] = slice.start + i;
      }
      clone.setIndex(new THREE.BufferAttribute(idx, 1));
      clone.applyMatrix4(tmp);
      clone.computeBoundingBox();
      clone.computeBoundingSphere();
      parts.push({ geometry: clone, material: slice.material });
    }
  });
  return parts;
}

function geometryTriangles(geo) {
  const idx = geo?.getIndex?.();
  if (idx) return idx.count / 3;
  return (geo?.attributes?.position?.count ?? 0) / 3;
}

function makePlaceholder(species, category) {
  const group = new THREE.Group();
  const isRock = species.startsWith('rocha') || species.startsWith('bioma_rocha');
  const isTree = species.startsWith('arvore') || species.startsWith('bioma_tronco');
  const isBush = species.startsWith('arbusto');
  const mat = new THREE.MeshStandardMaterial({
    color: isRock ? PALETTE.stone : isBush || isTree ? PALETTE.moss : PALETTE.rust,
    roughness: 0.95,
    flatShading: false,
  });
  let geo;
  if (isRock) geo = new THREE.IcosahedronGeometry(0.8, 1);
  else if (isBush) geo = new THREE.IcosahedronGeometry(0.6, 1);
  else if (isTree) geo = new THREE.CylinderGeometry(0.16, 0.28, 6, 6);
  else geo = new THREE.BoxGeometry(1.4, 1.8, 1.2);
  const mesh = new THREE.Mesh(geo, mat);
  group.add(mesh);
  return group;
}

function prepMaterial(material, fogUniforms, surface = null) {
  if (!material) return material;
  const mat = material.clone();
  const prevCompile = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    if (typeof prevCompile === 'function') prevCompile.call(mat, shader, renderer);
    patchMaterialForFog(mat, fogUniforms, shader);
  };
  mat.customProgramCacheKey = () => `hh-world-fog-v1${surface ? '-surf' : ''}`;
  if (mat.isMeshStandardMaterial) {
    mat.roughness = Math.min(1, (mat.roughness ?? 0.9) * 1.02 + 0.04);
    mat.metalness = Math.min(0.2, mat.metalness ?? 0);
    mat.envMapIntensity = 0.4;
    // Tarefa 08: material derivado (normal de detalhe + roughness do albedo + AO).
    // Só em prop/vegetação — a cerca tem perfil próprio e a água/cúpula são shaders.
    if (surface) attachSurfaceDetail(mat, surface);
  }
  return mat;
}

/** Destaca as partes comuns (mata-bambu de material por espécie). */
function partKey(part, index) {
  return `${part.material?.uuid ?? 'm'}-${index}`;
}

// ---------------------------------------------------------------------------
// createWorld
// ---------------------------------------------------------------------------

/**
 * @param {THREE.Scene} scene
 * @param {{props?:Record<string,THREE.Object3D>, vegetation?:Record<string,THREE.Object3D>}} assets
 * @param {object} params
 */
export function createWorld(scene, assets = {}, params = { MATCH, DOME, VISION }) {
  const arenaRadius = params?.MATCH?.arenaRadius ?? MATCH.arenaRadius;
  const corridorRadius = params?.MATCH?.corridorRadius ?? MATCH.corridorRadius;
  const spawnRingRadius = params?.MATCH?.spawnRingRadius ?? MATCH.spawnRingRadius;
  const vision = params?.VISION ?? VISION;
  const domeParams = params?.DOME ?? DOME;

  const group = new THREE.Group();
  group.name = 'hh-world';
  scene?.add?.(group);

  const fogUniforms = createFogUniforms({
    unexplored: vision.fogUnexploredAlpha,
    explored: vision.fogExploredAlpha,
  });
  fogUniforms.uFogArena.value.set(arenaRadius, 6);

  // ---- céu ----
  const sky = createSky({ radius: 340 });
  group.add(sky.mesh);

  // A câmera só é conhecida no render; o céu é sempre desenhado primeiro e
  // frustumCulled=false, então é o ponto seguro para capturá-la. O LOD por
  // distância roda no update do frame seguinte.
  let viewCamera = null;
  sky.mesh.onBeforeRender = (rendererInstance, renderScene, renderCamera) => {
    viewCamera = renderCamera;
  };

  // ---- terreno ----
  const terrainGeo = makeTerrain({ arenaRadius });
  const { material: groundMaterial, uniforms: groundUniforms } = createGroundMaterial({ fogUniforms, arenaRadius });
  // Textura pintada (tarefa 05): carrega depois do primeiro frame; enquanto não chega,
  // o procedimento pinta o chão. Sem DOM (testes) o load é no-op.
  const groundTexture = QUALITY.detailTextures ? attachGroundTexture(groundUniforms) : null;
  const ground = new THREE.Mesh(terrainGeo, groundMaterial);
  ground.name = 'hh-ground';
  ground.receiveShadow = true;
  ground.matrixAutoUpdate = false;
  ground.updateMatrix();
  terrainGeo.boundsTree = new MeshBVH(terrainGeo, { maxLeafTris: 12 });
  ground.raycast = acceleratedRaycast;
  group.add(ground);

  // ---- água ----
  const waterGeo = makeWaterGeometry();
  const { material: waterMaterial, uniforms: waterUniforms } = createWaterMaterial();
  const water = new THREE.Mesh(waterGeo, waterMaterial);
  water.name = 'hh-water';
  water.renderOrder = 2;
  group.add(water);

  // ---- cerca do hexágono ----
  const { geo: fenceGeo, lineGeo: fenceLineGeo } = makeArenaFence({ radius: arenaRadius, segments: 7 });
  const fenceMaterial = prepMaterial(new THREE.MeshStandardMaterial({
    color: PALETTE.rust,
    roughness: 0.82,
    metalness: 0.35,
  }), fogUniforms);
  const fence = new THREE.Mesh(fenceGeo, fenceMaterial);
  fence.name = 'hh-fence';
  fence.castShadow = false;
  group.add(fence);
  const wireMaterial = new THREE.LineBasicMaterial({ color: 0x6a5a48, transparent: true, opacity: 0.75 });
  const wire = new THREE.LineSegments(fenceLineGeo, wireMaterial);
  wire.name = 'hh-fence-wire';
  group.add(wire);

  // ---- cúpula ----
  const dome = createDome({
    radius: domeParams.startRadius,
    height: 26,
    center: new THREE.Vector2(0, 0),
  });
  group.add(dome.group);
  let domeRadius = domeParams.startRadius;

  // feixe de leitura da Cornucópia (ver shaders/beacon.js)
  const beacon = createBeacon({ x: 0, z: 0, radius: 2.8, height: 15 });
  group.add(beacon.group);

  // ---- layout + instancing ----
  const layout = createLayout({
    seed: params?.seed ?? 1,
    arenaRadius,
    corridorRadius,
    spawnRingRadius,
  });

  const instancedMeshes = [];
  const materials = [];
  const textures = [];
  const warnings = [];
  const chunks = [];
  let estimatedTris = 0;

  // Chunking espacial: 1 InstancedMesh por (espécie × parte × setor). Isso dá
  // culling de frustum real — InstancedMesh é tudo-ou-nada — e permite LOD por
  // distância sem tocar nas matrizes.
  const byChunk = new Map();
  for (const item of layout) {
    const key = `${item.species}|${item.sector}`;
    if (!byChunk.has(key)) byChunk.set(key, []);
    byChunk.get(key).push(item);
  }

  const dummy = new THREE.Object3D();
  // Contorno de tinta por casco invertido apenas nos marcos (Cornucópia e
  // torres). O passe de tela cheia fica em shaders/ink.js para o scene.js
  // (01-core) compor; aqui garantimos que a silhueta principal já tenha tinta.
  const inkMaterial = createHullMaterial({ color: 0x120e0b, thickness: 0.02 });
  const HULL_SPECIES = new Set(['objetivo_cornucopia', 'estrutura_torre_vigia']);
  const SHADOW_SPECIES = new Set([
    'objetivo_cornucopia',
    'estrutura_torre_vigia',
    'bioma_ruina_carro',
    'bioma_ruina_muro',
    'bioma_rocha_grande',
    // Pedra média e tronco também precisam de sombra de contato: sem ela o objeto
    // lê como flutuando, mesmo com a base apoiada em y=0.
    'bioma_rocha_espeto',
    'bioma_rocha_laje',
    'bioma_tronco_betula',
    'bioma_tronco_carvalho',
    'bioma_tronco_caido',
    'item_pod_suprimento',
  ]);
  const bandStats = {
    arena: { instances: 0, triangles: 0 },
    near: { instances: 0, triangles: 0 },
    far: { instances: 0, triangles: 0 },
  };

  for (const [chunkKey, items] of byChunk) {
    const species = items[0].species;
    const isProp = items[0].category === 'prop';
    const source = isProp ? assets?.props?.[species] : assets?.vegetation?.[species];
    let parts = source ? collectParts(source) : [];

    if (parts.length === 0) {
      if (source) warnings.push(`asset vazio: ${species}`);
      parts = collectParts(makePlaceholder(species, items[0].category));
      if (!isProp) warnings.push(`vegetação ausente, placeholder: ${species}`);
    }

    // centro/base do asset em y=0 (contrato de pivô da 02-blender)
    const bbox = new THREE.Box3();
    for (const p of parts) bbox.union(p.geometry.boundingBox);

    const spec = PROP_SPECS[species];
    let baseScale = 1;
    if (isProp && spec) {
      const size = new THREE.Vector3();
      bbox.getSize(size);
      const horizontal = Math.max(0.001, Math.max(size.x, size.z));
      baseScale = spec.footprint / horizontal;
    }

    const matrixArray = new Float32Array(items.length * 16);
    const colorArray = new Float32Array(items.length * 3);
    let cx = 0;
    let cz = 0;
    items.forEach((item, i) => {
      const s = baseScale * item.scale;
      // Assenta pelo ponto mais baixo da própria malha. Pivô centrado (as árvores autorais
      // têm o pivô no meio do tronco) e terreno ondulado faziam o objeto flutuar.
      const ground = heightAt(item.x, item.z, arenaRadius);
      const y = ground - bbox.min.y * s + (item.category === 'vegetation' ? -0.02 : 0);
      dummy.position.set(item.x, y, item.z);
      dummy.rotation.set(0, item.yaw, 0);
      dummy.scale.set(s, s, s);
      dummy.updateMatrix();
      matrixArray.set(dummy.matrix.elements, i * 16);
      cx += item.x;
      cz += item.z;

      const tint = 0.86 + ((i * 37 + species.length * 11) % 23) / 90;
      colorArray[i * 3 + 0] = tint;
      colorArray[i * 3 + 1] = tint;
      colorArray[i * 3 + 2] = tint * (isProp ? 1 : 0.98);
    });
    cx /= items.length;
    cz /= items.length;

    const sharedMatrix = new THREE.InstancedBufferAttribute(matrixArray, 16);
    sharedMatrix.setUsage(THREE.StaticDrawUsage);
    const sharedColor = new THREE.InstancedBufferAttribute(colorArray, 3);
    sharedColor.setUsage(THREE.StaticDrawUsage);

    // LOD por distância: ocultação de chunks pequenos quando longe. A distância
    // é medida até a borda da esfera do chunk, não até o centro.
    // Distância de desenho por tipo: com vegetação detalhada, 210 m de árvore custava mais
    // que o orçamento inteiro de triângulos do frame.
    const kindMax = isProp ? 170 : items[0].kind === 'tree' ? 120 : items[0].kind === 'bush' ? 80 : 90;
    const chunk = {
      key: chunkKey,
      species,
      sector: items[0].sector,
      bands: [...new Set(items.map((i) => i.band))],
      center: { x: cx, z: cz },
      radius: 0,
      maxDistance: kindMax,
      meshes: [],
      instances: items.length,
      triangles: 0,
    };

    // Perfil de material derivado por categoria (tarefa 08): prop = mineral/metal
    // (rugidez média, cavidade forte), vegetação = orgânico (mais cavidade ainda e
    // contato ao nível do chão mais escuro, para a moita "nascer" do piso).
    const surface = QUALITY.surfaceDetail
      ? (isProp ? PROP_SURFACE : VEG_SURFACE)
      : null;

    parts.forEach((part, partIndex) => {
      const material = prepMaterial(part.material, fogUniforms, surface);
      materials.push(material);
      if (material.map) {
        material.map.anisotropy = 4;
        const img = material.map.image ?? material.map.source?.data ?? {};
        textures.push({ species, width: img.width ?? 0, height: img.height ?? 0 });
        if ((img.width ?? 0) > 1024) warnings.push(`textura >1024 em ${species}: ${img.width}px`);
      }

      const mesh = new THREE.InstancedMesh(part.geometry, material, items.length);
      mesh.name = `hh-${isProp ? 'prop' : 'veg'}-${species}-s${items[0].sector}-${partIndex}`;
      mesh.instanceMatrix = sharedMatrix;
      mesh.instanceColor = sharedColor;
      mesh.frustumCulled = true;
      // sombra só nos volumes grandes: custo de shadow map controlado
      mesh.castShadow = SHADOW_SPECIES.has(species);
      mesh.receiveShadow = true;
      mesh.computeBoundingSphere();
      if (mesh.boundingSphere) {
        chunk.radius = Math.max(chunk.radius, mesh.boundingSphere.radius);
      }

      group.add(mesh);
      instancedMeshes.push(mesh);
      chunk.meshes.push(mesh);
      const tris = geometryTriangles(part.geometry) * items.length;
      estimatedTris += tris;
      chunk.triangles += tris;

      if (HULL_SPECIES.has(species)) {
        const hull = new THREE.InstancedMesh(part.geometry, inkMaterial, items.length);
        hull.name = `hh-ink-hull-${species}-s${items[0].sector}-${partIndex}`;
        hull.instanceMatrix = sharedMatrix;
        hull.frustumCulled = true;
        hull.castShadow = false;
        hull.receiveShadow = false;
        hull.computeBoundingSphere();
        group.add(hull);
        instancedMeshes.push(hull);
        chunk.meshes.push(hull);
        estimatedTris += tris;
        chunk.triangles += tris;
      }
    });

    for (const item of items) {
      bandStats[item.band].instances++;
      bandStats[item.band].triangles += chunk.triangles / items.length;
    }
    chunks.push(chunk);
  }

  // ---- folhagem em planos cruzados (alpha cutout) ----
  // Uma moita por arbusto da arena + moitas decorativas que fecham a mata. Tudo num
  // único InstancedMesh (1 draw call, 4 triângulos por moita).
  const foliageCards = [];
  for (const item of layout) {
    if (item.kind !== 'bush' || item.outside) continue;
    foliageCards.push({
      x: item.x,
      z: item.z,
      yaw: item.yaw + 0.45,
      scale: 1.25 * item.scale,
      biome: item.biome,
    });
  }
  if (QUALITY.foliageCards) {
    const clumps = makeFoliageClumps({ seed: params?.seed ?? 1, arenaRadius, corridorRadius });
    for (const c of clumps) foliageCards.push(c);
  }

  const foliageTime = { value: 0 };
  const foliageGeometry = makeFoliageCardGeometry();
  const { material: foliageMaterial } = createFoliageMaterial({
    texture: null,
    fogUniforms,
    timeUniform: foliageTime,
  });
  const foliage = new THREE.InstancedMesh(foliageGeometry, foliageMaterial, Math.max(1, foliageCards.length));
  foliage.name = 'hh-foliage-cards';
  foliage.frustumCulled = true;
  foliage.castShadow = false;
  foliage.receiveShadow = true;
  foliage.count = foliageCards.length;
  foliage.visible = false; // aparece quando a textura carrega
  {
    const tint = new THREE.Color();
    foliageCards.forEach((card, i) => {
      dummy.position.set(card.x, 0, card.z);
      dummy.rotation.set(0, card.yaw ?? 0, 0);
      dummy.scale.set(card.scale, card.scale * 1.05, card.scale);
      dummy.updateMatrix();
      foliage.setMatrixAt(i, dummy.matrix);
      // valor por bioma: mata escura, ruínas secas, centro neutro
      const shade = card.biome === 'mata' ? 0.62 : card.biome === 'ruinas' ? 0.72 : card.biome === 'rocha' ? 0.66 : 0.8;
      tint.setRGB(shade * 0.92, shade, shade * 0.86);
      foliage.setColorAt(i, tint);
    });
    foliage.instanceMatrix.needsUpdate = true;
    if (foliage.instanceColor) foliage.instanceColor.needsUpdate = true;
    foliage.computeBoundingSphere();
    group.add(foliage);
  }
  let foliageTexture = null;
  if (QUALITY.foliageCards && typeof document !== 'undefined') {
    try {
      foliageTexture = new THREE.TextureLoader().load(FOLIAGE_TEXTURE_URL, (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = 4;
        foliageMaterial.map = tex;
        foliageMaterial.needsUpdate = true;
        foliage.visible = true;
      });
    } catch {
      foliage.visible = false;
    }
  }

  // ---- colisão ----
  const { blockers, occluders } = buildColliderParts(layout, arenaRadius);
  const collisionGeo = mergeParts(blockers);
  const occluderGeo = mergeParts(occluders);
  const collisionBvh = new MeshBVH(collisionGeo, { maxLeafTris: 6, strategy: SAH });
  const occluderBvh = new MeshBVH(occluderGeo, { maxLeafTris: 6, strategy: SAH });
  const colliderTris = geometryTriangles(collisionGeo);

  // As geometrias de colisão continuam vivas: o BVH guarda referência a elas.
  // Não são adicionadas à cena nem enviadas à GPU (nenhum draw call).

  // ---- estado de query reutilizado (zero alocação por tick) ----
  const _box = new THREE.Box3();
  const _tri = new THREE.Triangle();
  const _normal = new THREE.Vector3();
  const _seg = { bestDepth: 0, nx: 0, nz: 0 };
  const _ray = new THREE.Ray();
  const _rayDir = new THREE.Vector3();
  const _origin = new THREE.Vector3();
  const _plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const _planeHit = new THREE.Vector3();

  function clampToArena(x, z, radius) {
    const ap = hexApothem(arenaRadius) - radius;
    let px = x;
    let pz = z;
    for (let k = 0; k < 6; k++) {
      const a = (k * Math.PI) / 3 + Math.PI / 6;
      const nx = Math.cos(a);
      const nz = Math.sin(a);
      const d = px * nx + pz * nz;
      if (d > ap) {
        px -= nx * (d - ap);
        pz -= nz * (d - ap);
      }
    }
    return { x: px, z: pz };
  }

  /**
   * Resolve o empurrão de um corpo circular contra o BVH estático.
   * @param {{x:number,z:number}} pos
   * @param {number} radius
   * @returns {{x:number,z:number}} posição corrigida (novo objeto, salvo `out`)
   */
  function collide(pos, radius, out) {
    const r = Math.max(0.01, radius);
    let x = pos?.x ?? 0;
    let z = pos?.z ?? 0;

    for (let iter = 0; iter < 3; iter++) {
      _seg.bestDepth = 0;
      _seg.nx = 0;
      _seg.nz = 0;
      const minX = x - r;
      const maxX = x + r;
      const minZ = z - r;
      const maxZ = z + r;
      _box.min.set(minX, -2, minZ);
      _box.max.set(maxX, 42, maxZ);

      collisionBvh.shapecast({
        intersectsBounds: (box) => box.intersectsBox(_box),
        intersectsTriangle: (tri) => {
          const minY = Math.min(tri.a.y, tri.b.y, tri.c.y);
          const maxY = Math.max(tri.a.y, tri.b.y, tri.c.y);
          if (maxY < 0.06 || minY > BODY_TOP) return false;
          const c = closestPointOnTriangle2D(x, z, tri.a.x, tri.a.z, tri.b.x, tri.b.z, tri.c.x, tri.c.z);
          const dx = x - c.x;
          const dz = z - c.z;
          const d2 = c.d2;
          if (d2 >= r * r) return false;
          let d = Math.sqrt(d2);
          let nx;
          let nz;
          if (d < 1e-5) {
            // centro exatamente sobre a parede: usa a normal do triângulo
            _tri.copy(tri);
            _tri.getNormal(_normal);
            nx = _normal.x;
            nz = _normal.z;
            const len = Math.hypot(nx, nz) || 1;
            nx /= len;
            nz /= len;
            d = 0;
          } else {
            nx = dx / d;
            nz = dz / d;
          }
          const depth = r - d;
          if (depth > _seg.bestDepth) {
            _seg.bestDepth = depth;
            _seg.nx = nx;
            _seg.nz = nz;
          }
          return false;
        },
      });

      if (_seg.bestDepth <= 0) break;
      x += _seg.nx * (_seg.bestDepth + 0.002);
      z += _seg.nz * (_seg.bestDepth + 0.002);
    }

    const clamped = clampToArena(x, z, r);
    if (out && typeof out === 'object') {
      out.x = clamped.x;
      out.z = clamped.z;
      return out;
    }
    return clamped;
  }

  /** Linha de visão 3D por BVH: olhos a 1,35 m. Bloqueia em paredes/torre. */
  function lineOfSight(a, b, eyeHeight = 1.35) {
    if (!a || !b) return false;
    _origin.set(a.x, eyeHeight, a.z);
    _rayDir.set(b.x - a.x, 0, b.z - a.z);
    const distance = _rayDir.length();
    if (distance < 0.001) return true;
    _rayDir.multiplyScalar(1 / distance);
    _ray.set(_origin, _rayDir);
    const hit = occluderBvh.raycastFirst(_ray, THREE.DoubleSide, 0.05, distance - 0.05);
    return !hit;
  }

  /** Ponto do chão sob o cursor (malha real; fallback plano y=0). */
  function groundPoint(raycaster) {
    if (!raycaster) return null;
    const hits = raycaster.intersectObject(ground, false);
    if (hits.length > 0) return hits[0].point.clone();
    if (raycaster.ray.intersectPlane(_plane, _planeHit)) {
      if (Math.hypot(_planeHit.x, _planeHit.z) < TERRAIN_RADIUS + 40) return _planeHit.clone();
    }
    return null;
  }

  // ---- update ----
  let elapsed = 0;
  let targetDomeRadius = domeParams.startRadius;
  let targetDomeCenter = { x: 0, z: 0 };
  let targetGas = domeParams.phases[0].gas;
  const _domeTarget = { radius: domeParams.startRadius, phase: 0, gas: 0, x: 0, z: 0 };

  /** LOD por distância: esconde chunks pequenos quando a câmera está longe. */
  function updateChunkLod() {
    if (!viewCamera) return;
    const px = viewCamera.position.x;
    const pz = viewCamera.position.z;
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      const d = Math.hypot(px - chunk.center.x, pz - chunk.center.z) - chunk.radius;
      const visible = d <= chunk.maxDistance;
      for (let m = 0; m < chunk.meshes.length; m++) chunk.meshes[m].visible = visible;
    }
  }

  function update(state, dt) {
    const step = Math.min(0.1, Math.max(0, dt ?? 0));
    elapsed += step;

    sky.update(step);
    groundUniforms.uTime.value = elapsed;
    waterUniforms.uTime.value = elapsed;
    foliageTime.value = elapsed;

    if (state) {
      const target = domeTargetFromState(state, params, _domeTarget);
      targetDomeRadius = target.radius;
      targetDomeCenter.x = target.x;
      targetDomeCenter.z = target.z;
      targetGas = target.gas;
      sky.setDust(THREE.MathUtils.clamp(0.28 + target.gas / 20, 0, 1));
    }

    // suaviza o encolhimento; nunca recria geometria
    domeRadius += (targetDomeRadius - domeRadius) * Math.min(1, step * 4.5);
    if (Math.abs(targetDomeRadius - domeRadius) < 0.02) domeRadius = targetDomeRadius;
    dome.setRadius(domeRadius);
    dome.setCenter(targetDomeCenter.x, targetDomeCenter.z);
    dome.update(step, { gas: THREE.MathUtils.clamp(targetGas / 20, 0, 1) });
    beacon.update(step);

    updateChunkLod();
  }

  const stats = {
    instances: layout.length,
    species: new Set(layout.map((i) => i.species)).size,
    chunks: chunks.length,
    // 9 malhas fixas (céu, terreno, água, cerca, arame, cúpula, linhas,
    // feixe e anel da Cornucópia) + InstancedMeshes divididos por setor
    drawCalls: 9 + instancedMeshes.length,
    triangles: Math.round(
      estimatedTris
      + geometryTriangles(terrainGeo)
      + geometryTriangles(waterGeo)
      + geometryTriangles(fenceGeo)
      + geometryTriangles(sky.mesh.geometry)
      + geometryTriangles(dome.group.children[0].geometry)
      + geometryTriangles(beacon.group.children[0].geometry)
      + geometryTriangles(beacon.group.children[1].geometry)
      + geometryTriangles(foliageGeometry) * foliageCards.length
    ),
    trianglesByBand: {
      arena: Math.round(bandStats.arena.triangles),
      near: Math.round(bandStats.near.triangles),
      far: Math.round(bandStats.far.triangles),
    },
    instancesByBand: {
      arena: bandStats.arena.instances,
      near: bandStats.near.instances,
      far: bandStats.far.instances,
    },
    // orçamento de pior caso do shadow map (só volumes grandes projetam sombra)
    shadowTriangles: Math.round(
      chunks.filter((c) => SHADOW_SPECIES.has(c.species)).reduce((a, c) => a + c.triangles, 0)
    ),
    colliderTriangles: Math.round(colliderTris),
    instancedMeshes: instancedMeshes.length + (foliageCards.length ? 1 : 0),
    foliageCards: foliageCards.length,
    foliageTriangles: Math.round(geometryTriangles(foliageGeometry) * foliageCards.length),
  };

  function dispose() {
    scene?.remove?.(group);
    for (const mesh of instancedMeshes) {
      mesh.geometry.dispose();
      if (Array.isArray(mesh.material)) mesh.material.forEach((m) => m.dispose());
      else mesh.material.dispose();
    }
    for (const mat of materials) mat.dispose?.();
    terrainGeo.dispose();
    groundMaterial.dispose();
    groundTexture?.dispose?.();
    waterGeo.dispose();
    waterMaterial.dispose();
    fenceGeo.dispose();
    fenceLineGeo.dispose();
    fenceMaterial.dispose();
    wireMaterial.dispose();
    sky.dispose();
    dome.dispose();
    beacon.dispose();
    inkMaterial.dispose();
    foliageGeometry.dispose();
    foliageMaterial.dispose();
    foliageTexture?.dispose?.();
    collisionGeo.dispose?.();
    occluderGeo.dispose?.();
  }

  return {
    group,
    update,
    groundPoint,
    collide,
    lineOfSight,
    dispose,
    stats,
    layout,
    chunks,
    dome,
    fogAnchor: ground,
    fogUniforms,
    groundUniforms,
    waterUniforms,
    report: { textures, warnings, domeParams },
    groundTexture,
    foliage,
    get domeRadius() {
      return domeRadius;
    },
    // usado pelo preview/testes para validar o LOD sem renderer
    _setViewCamera(camera) {
      viewCamera = camera;
      updateChunkLod();
    },
  };
}
