import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import {
  planActorLod,
  ACTOR_LOD,
  gaitTimeScale,
} from '../../src/render/actorView.js';
import {
  makeFoliageClumps,
  makeFoliageCardGeometry,
  insideHex,
  createWorld,
} from '../../src/render/world.js';
import { createGroundMaterial, GROUND_TEXTURE_URL } from '../../src/render/shaders/ground.js';
import { createFogUniforms } from '../../src/render/shaders/fog.js';
import { createRimUniforms, attachRimLight } from '../../src/render/shaders/rim.js';
import { createFoliageMaterial } from '../../src/render/shaders/foliage.js';
import { createContactShadowPool } from '../../src/render/shaders/contactShadow.js';
import { QUALITY, QUALITY_PRESETS, setQualityProfile } from '../../src/render/shaders/quality.js';
import { MATCH, DOME, VISION, GAIT } from '../../src/core/params.js';

const PARAMS = { MATCH, DOME, VISION };

function fakeShader() {
  return {
    uniforms: {},
    vertexShader: '#include <common>\nvoid main() {\n#include <begin_vertex>\n#include <project_vertex>\n}',
    fragmentShader: '#include <common>\nvoid main() {\n#include <color_fragment>\n#include <emissivemap_fragment>\n#include <dithering_fragment>\n}',
  };
}

describe('passada do clipe (timeScale) — decisão 0028', () => {
  it('Run acompanha a velocidade do ator com o implicado de 3,16 m/s a 1×', () => {
    // 4,2–5,0 m/s são as velocidades de jogo do docs/18
    expect(gaitTimeScale(4.2, GAIT.run)).toBeCloseTo(1.33, 1);
    expect(gaitTimeScale(5.0, GAIT.run)).toBeCloseTo(1.58, 1);
    expect(gaitTimeScale(0.45, GAIT.walk)).toBeCloseTo(1, 1);
    expect(gaitTimeScale(0, GAIT.run)).toBe(GAIT.minScale);
    expect(gaitTimeScale(50, GAIT.run)).toBe(GAIT.maxScale);
  });
});

describe('LOD de atores (distância, sem teto de tris — decisão 0028)', () => {
  const row = (id, distance, kind = 'tribute', extra = {}) => ({
    id,
    kind,
    distance,
    triangles: 5048,
    ...extra,
  });

  it('corpo completo só perto; proxy até o limite; longe some', () => {
    const plan = planActorLod([
      row(1, 5),
      row(2, ACTOR_LOD.fullDistance - 1),
      row(3, ACTOR_LOD.fullDistance + 1),
      row(4, ACTOR_LOD.proxyDistance - 2),
      row(5, ACTOR_LOD.proxyDistance + 2),
    ]);
    expect(plan.get(1).lod).toBe('full');
    expect(plan.get(2).lod).toBe('full');
    expect(plan.get(3).lod).toBe('proxy');
    expect(plan.get(4).lod).toBe('proxy');
    expect(plan.get(5).lod).toBe('hidden');
  });

  it('não rebaixa ninguém por soma de triângulos (decisão 0028)', () => {
    const rows = Array.from({ length: 30 }, (_, i) => row(i, 1 + i * 0.1));
    const plan = planActorLod(rows, { ...ACTOR_LOD, fullDistance: 5 });
    let full = 0;
    for (const entry of plan.values()) if (entry.lod === 'full') full += 1;
    // todos dentro do fullDistance são corpo completo: o orçamento de tris não decide LOD
    expect(full).toBe(rows.length);
  });

  it('jogador nunca é rebaixado e projeta sombra se estiver perto', () => {
    const rows = [
      ...Array.from({ length: 12 }, (_, i) => row(100 + i, 1)),
      row(7, 40, 'tribute', { isPlayer: true }),
    ];
    const plan = planActorLod(rows);
    expect(plan.get(7).lod).toBe('full');
    // a 40 m o jogador continua completo, mas não entra no passe de sombra
    expect(plan.get(7).shadow).toBe(false);
  });

  it('sombra é limitada em quantidade e em distância', () => {
    const rows = Array.from({ length: 10 }, (_, i) => row(i, 2 + i));
    const plan = planActorLod(rows);
    const shadowed = [...plan.values()].filter((e) => e.shadow);
    expect(shadowed.length).toBeLessThanOrEqual(ACTOR_LOD.shadowActors);
  });

  it('fauna tem limiar próprio (mais perto, mais barato)', () => {
    const distance = (ACTOR_LOD.fullDistance + ACTOR_LOD.faunaFullDistance) / 2 + 1;
    const plan = planActorLod([row(1, distance, 'fauna'), row(2, distance, 'tribute')]);
    expect(plan.get(1).lod).toBe('proxy');
    expect(plan.get(2).lod).toBe('full');
  });

  it('ator morto não ocupa orçamento', () => {
    const plan = planActorLod([row(1, 3, 'fauna', { alive: false })]);
    expect(plan.get(1).lod).toBe('hidden');
  });
});

describe('folhagem em planos', () => {
  it('moitas ficam dentro do hexágono e fora do corredor central', () => {
    const clumps = makeFoliageClumps({ seed: 1, count: 300 });
    expect(clumps.length).toBeGreaterThan(200);
    for (const c of clumps) {
      expect(insideHex(c.x, c.z, MATCH.arenaRadius)).toBe(true);
      expect(Math.hypot(c.x, c.z)).toBeGreaterThan(MATCH.corridorRadius + 4);
      expect(c.scale).toBeGreaterThan(0.5);
      expect(c.scale).toBeLessThan(2.5);
    }
  });

  it('é determinística por seed e muda com a seed', () => {
    const a = makeFoliageClumps({ seed: 1000 });
    const b = makeFoliageClumps({ seed: 1000 });
    const c = makeFoliageClumps({ seed: 1001 });
    const key = (list) => list.map((p) => `${p.x.toFixed(2)},${p.z.toFixed(2)}`).join('|');
    expect(key(a)).toBe(key(b));
    expect(key(a)).not.toBe(key(c));
  });

  it('geometria são dois quadrados cruzados (4 triângulos, UV 0..1)', () => {
    const geo = makeFoliageCardGeometry();
    expect(geo.index.count / 3).toBe(4);
    const pos = geo.getAttribute('position');
    const uv = geo.getAttribute('uv');
    expect(pos.count).toBe(8);
    // base em y=0 e topo em y=1: o pivô é o chão, como os props
    const ys = Array.from({ length: pos.count }, (_, i) => pos.getY(i));
    expect(Math.min(...ys)).toBeCloseTo(0, 5);
    expect(Math.max(...ys)).toBeCloseTo(1, 5);
    expect(Math.min(...Array.from({ length: uv.count }, (_, i) => uv.getY(i)))).toBe(0);
    expect(Math.max(...Array.from({ length: uv.count }, (_, i) => uv.getY(i)))).toBe(1);
    geo.dispose();
  });

  it('material é alpha cutout, não transparente', () => {
    const { material, time } = createFoliageMaterial({ fogUniforms: createFogUniforms() });
    expect(material.alphaTest).toBeGreaterThan(0.3);
    expect(material.transparent).toBe(false);
    expect(material.side).toBe(THREE.DoubleSide);
    const shader = fakeShader();
    material.onBeforeCompile(shader, null);
    expect(shader.uniforms.uWindTime).toBe(time);
    expect(shader.vertexShader).toContain('uWindTime');
    expect(shader.fragmentShader).toContain('hhFogAlpha');
  });

  it('o mundo instancia as moitas num único mesh e conta os triângulos', () => {
    const scene = new THREE.Scene();
    const world = createWorld(scene, {}, PARAMS);
    expect(world.stats.foliageCards).toBeGreaterThan(150);
    expect(world.stats.foliageTriangles).toBe(world.stats.foliageCards * 4);
    expect(world.foliage.isInstancedMesh).toBe(true);
    expect(world.foliage.count).toBe(world.stats.foliageCards);
    // a textura chega depois do primeiro frame; em Node não há DOM, então fica oculta
    expect(world.foliage.visible).toBe(false);
    world.dispose();
  });
});

describe('textura pintada de chão', () => {
  it('material declara a textura e o contraste por bioma no shader', () => {
    const fogUniforms = createFogUniforms();
    const { material, uniforms } = createGroundMaterial({ fogUniforms, arenaRadius: 60 });
    expect(uniforms.uGroundReady.value).toBe(0);
    expect(uniforms.uGroundMap.value).toBe(null);
    expect(uniforms.uGroundScale.value).toBeGreaterThan(0);
    const shader = fakeShader();
    material.onBeforeCompile(shader, null);
    expect(shader.fragmentShader).toContain('uGroundMap');
    expect(shader.fragmentShader).toContain('vBiome');
    expect(shader.uniforms.uGroundReady).toBe(uniforms.uGroundReady);
    // a textura só entra quando carregada: sem ela o procedimento pinta
    expect(shader.fragmentShader).toContain('uGroundReady > 0.5');
    expect(GROUND_TEXTURE_URL).toContain('arena_ground');
  });

  it('o terreno carrega o atributo de bioma por vértice', () => {
    const scene = new THREE.Scene();
    const world = createWorld(scene, {}, PARAMS);
    const ground = world.group.getObjectByName('hh-ground');
    const biome = ground.geometry.getAttribute('aBiome');
    expect(biome).toBeTruthy();
    expect(biome.count).toBe(ground.geometry.getAttribute('position').count);
    // nenhum vértice tem mais de um bioma ao mesmo tempo
    for (let i = 0; i < biome.count; i += 37) {
      const sum = biome.getX(i) + biome.getY(i) + biome.getZ(i);
      expect(sum).toBeLessThanOrEqual(1);
    }
    world.dispose();
  });
});

describe('rim light', () => {
  it('injeta o termo emissivo no material standard', () => {
    const uniforms = createRimUniforms({ color: 0xe8a33d, power: 2.4 });
    const material = new THREE.MeshStandardMaterial();
    attachRimLight(material, uniforms, 0.9);
    expect(uniforms.uRimStrength.value).toBe(0.9);
    const shader = fakeShader();
    material.onBeforeCompile(shader, null);
    expect(shader.fragmentShader).toContain('uRimColor');
    expect(shader.fragmentShader).toContain('totalEmissiveRadiance +=');
    expect(shader.uniforms.uRimStrength).toBe(uniforms.uRimStrength);
    expect(material.customProgramCacheKey()).toContain('0.90');
  });

  it('não patcheia material que não recebe luz', () => {
    const uniforms = createRimUniforms();
    const basic = new THREE.MeshBasicMaterial();
    attachRimLight(basic, uniforms, 1);
    expect(basic.onBeforeCompile).toBe(THREE.Material.prototype.onBeforeCompile);
  });
});

describe('sombra de contato', () => {
  it('é um único InstancedMesh e escreve matrizes por ator', () => {
    const scene = new THREE.Scene();
    const pool = createContactShadowPool(scene, { max: 8, opacity: 0.5 });
    expect(pool.mesh.isInstancedMesh).toBe(true);
    expect(pool.mesh.count).toBe(0);
    pool.begin();
    pool.add(1, 2, 0.7);
    pool.add(-3, 4, 1.1);
    pool.end();
    expect(pool.mesh.count).toBe(2);
    expect(pool.mesh.visible).toBe(true);
    // o decal fica acima do chão para não brigar com ele
    const m = new THREE.Matrix4();
    pool.mesh.getMatrixAt(0, m);
    const pos = new THREE.Vector3().setFromMatrixPosition(m);
    expect(pos.x).toBeCloseTo(1);
    expect(pos.z).toBeCloseTo(2);
    expect(pos.y).toBeGreaterThan(0);
    // não passa do pool
    pool.begin();
    for (let i = 0; i < 20; i++) pool.add(i, 0, 0.7);
    pool.end();
    expect(pool.mesh.count).toBe(8);
    pool.dispose();
    expect(scene.children.length).toBe(0);
  });
});

describe('QUALITY (perfil alto/baixo)', () => {
  it('baixo desliga os passes de arte secundários e mantém a sombra do sol', () => {
    expect(QUALITY_PRESETS.low.post).toBe(false);
    expect(QUALITY_PRESETS.low.rimLight).toBe(false);
    expect(QUALITY_PRESETS.low.contactShadow).toBe(false);
    expect(QUALITY_PRESETS.low.foliageCards).toBe(false);
    expect(QUALITY_PRESETS.low.shadows).toBe(true);
    expect(QUALITY_PRESETS.low.shadowMapSize).toBeLessThan(QUALITY_PRESETS.high.shadowMapSize);
  });

  it('troca de perfil em runtime', () => {
    setQualityProfile('low');
    expect(QUALITY.profile).toBe('low');
    expect(QUALITY.post).toBe(false);
    setQualityProfile('high');
    expect(QUALITY.profile).toBe('high');
    expect(QUALITY.post).toBe(true);
  });
});
