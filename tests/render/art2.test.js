/**
 * art2.test.js — guarda o que a tarefa 08 mexeu (arte rodada 2).
 *
 * O aceite da 08 é numérico e mora nas capturas (`harness/reports/08-*.png`, medido
 * por `tools/border.py`). Aqui ficam as invariantes que impedem as quatro decisões
 * de voltarem atrás sem ninguém perceber:
 *
 *  1. o rim do campeão é DIRECIONAL (segue o sol em espaço de visão), não um vetor fixo;
 *  2. o material de prop deriva normal/roughness/AO do que já existe (sem textura por
 *     asset, sem draw call a mais);
 *  3. o chão tem hierarquia espacial (macro + trilhas em anel E raios) escrita no shader;
 *  4. o perfil baixo continua podendo desligar o detalhe de superfície.
 */
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { createRimUniforms, attachRimLight, setRimSun, SUN_DIR_WORLD } from '../../src/render/shaders/rim.js';
import { attachSurfaceDetail, getDetailNormalMap } from '../../src/render/shaders/surface.js';
import { createContactShadowPool } from '../../src/render/shaders/contactShadow.js';
import { createGroundMaterial, GROUND_TINT_GAIN } from '../../src/render/shaders/ground.js';
import { createFogUniforms } from '../../src/render/shaders/fog.js';
import { QUALITY_PRESETS } from '../../src/render/shaders/quality.js';

/** Shader falso com os chunks que o patch procura (mesmo formato do tone.test.js). */
function fakeShader() {
  return {
    uniforms: {},
    vertexShader: 'void main() {\n#include <begin_vertex>\n#include <skinning_vertex>\n}',
    fragmentShader:
      'void main() {\n#include <color_fragment>\n#include <roughnessmap_fragment>\n#include <aomap_fragment>\n#include <emissivemap_fragment>\n}',
  };
}

describe('rim direcional (tarefa 08)', () => {
  it('a direção do rim é a do sol na câmera, não um vetor fixo', () => {
    // câmera sem rotação (olhando para -Z, up +Y): espaço de visão == espaço de mundo
    const camera = new THREE.PerspectiveCamera(50, 1.6, 0.1, 500);
    camera.position.set(0, 0, 0);
    camera.lookAt(0, 0, -1);
    camera.updateMatrixWorld();
    const set = createRimUniforms({ power: 3 });
    const before = set.uRimDirView.value.clone();
    setRimSun(camera, [set]);
    const after = set.uRimDirView.value.clone();   // o uniforme é mutado no lugar
    expect(after.length()).toBeCloseTo(1, 5);
    expect(after.equals(before)).toBe(false);   // deixou de ser o vetor fixo da 05
    expect(after.x).toBeCloseTo(SUN_DIR_WORLD.x, 4);
    expect(after.y).toBeCloseTo(SUN_DIR_WORLD.y, 4);
    expect(after.z).toBeCloseTo(SUN_DIR_WORLD.z, 4);

    // girando a câmera 90° em Y, a direção acompanha a LUZ (fica em espaço de visão)
    const turned = new THREE.PerspectiveCamera(50, 1.6, 0.1, 500);
    turned.position.set(0, 0, 0);
    turned.lookAt(-1, 0, 0);
    setRimSun(turned, [set]);
    const rotated = set.uRimDirView.value;
    expect(rotated.length()).toBeCloseTo(1, 5);
    // 90° de guinada na câmera = ~90° de diferença entre as duas direções de rim
    expect(after.dot(rotated)).toBeLessThan(0.5);
  });

  it('o rim aplica AO de contato na base do corpo e apaga a fita no pé', () => {
    const mat = new THREE.MeshStandardMaterial();
    const set = createRimUniforms({ power: 3, feet: 0.42 });
    attachRimLight(mat, set, 3.1);
    const shader = fakeShader();
    mat.onBeforeCompile(shader, null);
    expect(shader.uniforms.uRimFeet.value).toBeCloseTo(0.42, 5);
    expect(shader.fragmentShader).toContain('hhFootAO');
    expect(shader.fragmentShader).toContain('hhFootFade');
    expect(shader.vertexShader).toContain('vRimHeight');
    expect(mat.customProgramCacheKey()).toContain('hh-rim-v2');
  });
});

describe('material derivado dos props (tarefa 08)', () => {
  it('a normal de detalhe é gerada uma vez e é uma normal válida', () => {
    const tex = getDetailNormalMap(32);
    expect(tex.image.width).toBe(32);
    expect(tex.image.height).toBe(32);
    expect(tex.image.data.length).toBe(32 * 32 * 4);
    expect(tex).toBe(getDetailNormalMap(32));   // singleton: 16 KB no total, não por asset
    let sum = [0, 0, 0];
    let minB = 255;
    let varX = 0;
    for (let i = 0; i < 32 * 32; i++) {
      const r = tex.image.data[i * 4];
      const g = tex.image.data[i * 4 + 1];
      const b = tex.image.data[i * 4 + 2];
      sum[0] += r; sum[1] += g; sum[2] += b;
      minB = Math.min(minB, b);
      varX += Math.abs(r - 128);
    }
    const n = 32 * 32;
    expect(sum[0] / n).toBeGreaterThan(100);
    expect(sum[0] / n).toBeLessThan(156);      // x/y centrados em 128 (normal "de frente")
    expect(minB).toBeGreaterThan(120);        // z sempre positivo (hemisfério da normal)
    expect(varX / n).toBeGreaterThan(2);       // tem relevo, não é plano
  });

  it('liga normalMap + roughness derivado + AO só quando há mapa de cor', () => {
    const comMapa = new THREE.MeshStandardMaterial({ map: new THREE.Texture() });
    attachSurfaceDetail(comMapa, { roughness: 0.55, ao: 0.34, base: 0.4, grime: 0.55 });
    expect(comMapa.normalMap).toBeTruthy();
    const shader = fakeShader();
    comMapa.onBeforeCompile(shader, null);
    expect(shader.fragmentShader).toContain('hhSurfL');
    expect(shader.fragmentShader).toContain('hhCavity');
    expect(shader.fragmentShader).toContain('hhGrime');
    expect(shader.vertexShader).toContain('vSurfPos');
    expect(comMapa.customProgramCacheKey()).toContain('hh-surface-v2');
  });

  it('é no-op em material sem os chunks (Lambert do chão) e sem mapa', () => {
    const lambert = new THREE.MeshLambertMaterial();
    const keyBefore = lambert.customProgramCacheKey();
    attachSurfaceDetail(lambert);
    expect(lambert.customProgramCacheKey()).toBe(keyBefore);
    const semMapa = new THREE.MeshStandardMaterial();
    attachSurfaceDetail(semMapa);
    expect(semMapa.normalMap).toBeNull();      // sem UV de textura não há normal map
  });

  it('o perfil baixo desliga o detalhe de superfície', () => {
    expect(QUALITY_PRESETS.high.surfaceDetail).toBe(true);
    expect(QUALITY_PRESETS.low.surfaceDetail).toBe(false);
  });
});

describe('chão com hierarquia espacial (tarefa 08)', () => {
  it('o shader do chão tem macro, anel e raios', () => {
    const { material } = createGroundMaterial({ fogUniforms: createFogUniforms(), arenaRadius: 60 });
    const shader = fakeShader();
    material.onBeforeCompile(shader, null);
    expect(shader.fragmentShader).toContain('macro');
    expect(shader.fragmentShader).toContain('ringMask');
    expect(shader.fragmentShader).toContain('spokeMask');
    expect(shader.fragmentShader).toContain('plaza');
    // o ganho de albedo da 07 continua valendo (a 08 não escureceu o palco)
    expect(GROUND_TINT_GAIN).toBeGreaterThan(2);
  });
});

describe('mancha de contato com força por instância (tarefa 08)', () => {
  it('grava a intensidade do jogador sem draw call extra', () => {
    const pool = createContactShadowPool(null, { max: 4 });
    pool.begin();
    pool.add(0, 0, 1, 0);      // tributo comum
    pool.add(2, 0, 1.36, 0.75); // campeão do jogador
    pool.end();
    expect(pool.mesh.count).toBe(2);
    const attr = pool.mesh.geometry.getAttribute('aStrength');
    expect(attr).toBeTruthy();
    expect(attr.getX(0)).toBe(0);
    expect(attr.getX(1)).toBeCloseTo(0.75, 5);
  });
});
