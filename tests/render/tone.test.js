/**
 * tone.test.js — guarda o que a tarefa 07 mexeu: valor tonal do chão, custo do
 * fragmento do terreno e orçamento do shadow map.
 *
 * O aceite da 07 é numérico e mora na captura (`harness/reports/07-depois.png`,
 * medido por Pillow); aqui ficam as invariantes que impedem alguém de voltar ao
 * "quase-preto" ou de reintroduzir o passe caro sem perceber.
 */
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { biomeColor, createWorld, GROUND_ALBEDO_GAIN } from '../../src/render/world.js';
import { createGroundMaterial, GROUND_TINT_GAIN } from '../../src/render/shaders/ground.js';
import { createFogUniforms } from '../../src/render/shaders/fog.js';
import { PALETTE } from '../../src/render/shaders/common.js';
import { QUALITY_PRESETS } from '../../src/render/shaders/quality.js';
import { MATCH, DOME, VISION } from '../../src/core/params.js';

const PARAMS = { MATCH, DOME, VISION };

function fakeShader() {
  return {
    uniforms: {},
    vertexShader: '#include <common>\nvoid main() {\n#include <begin_vertex>\n#include <project_vertex>\n}',
    fragmentShader: '#include <common>\nvoid main() {\n#include <color_fragment>\n#include <emissive_fragment>\n#include <dithering_fragment>\n}',
  };
}

/** Luminância relativa (Rec.709) de uma cor já em espaço linear de trabalho. */
function relLuma(c) {
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
}

describe('valor tonal do chão (tarefa 07)', () => {
  it('o albedo do chão sobe no albedo, não na exposição', () => {
    // a captura antes/depois: 34,1 → 76,3 de luminância média (crop 18–82%).
    // Só o ganho de albedo explica a maior parte disso; exposição sozinha em 2.0
    // media 51,6 (ver 07-art-fix.md).
    expect(GROUND_ALBEDO_GAIN).toBeGreaterThan(1.5);
    const c = biomeColor('centro', 0.5);
    const base = new THREE.Color(PALETTE.earthLight);   // ×1,0 pelo fator de ruído
    expect(relLuma(c)).toBeGreaterThan(relLuma(base) * 1.5);
    // e continua sendo um albedo plausível, não branco
    expect(relLuma(c)).toBeLessThan(0.35);
  });

  it('mantém a ordem dos biomas: mata mais escura que a rocha e que a clareira', () => {
    // O que separa os biomas não é só a cor por vértice: o shader ainda multiplica
    // a mata por (0,74, 0,82, 0,94) e a rocha por (1,12, 1,07, 1,00) — a paleta
    // "moss" é mais verde que a terra, então em luminância crua ela chega a ser
    // mais clara. O valor efetivo é cor × tint do shader.
    const biomLuma = (biome, tint) => {
      const c = biomeColor(biome, 0.5);
      const t = new THREE.Color(...tint);
      return relLuma(new THREE.Color(c.r * t.r, c.g * t.g, c.b * t.b));
    };
    const mata = biomLuma('mata', [0.74, 0.82, 0.94]);
    const rocha = biomLuma('rocha', [1.12, 1.07, 1.00]);
    const centro = relLuma(biomeColor('centro', 0.5));
    expect(mata).toBeLessThan(rocha);
    expect(mata).toBeLessThan(centro);
    // mata não pode virar silhueta chapada: pelo menos 85% do valor da clareira
    // (a separação visual final é medida na captura: 68,1 contra 79,5 de luma).
    expect(mata / centro).toBeGreaterThan(0.85);
  });

  it('os tints do shader acompanham o ganho do terreno', () => {
    expect(GROUND_TINT_GAIN).toBeCloseTo(GROUND_ALBEDO_GAIN, 5);
    const { uniforms } = createGroundMaterial({ fogUniforms: createFogUniforms(), arenaRadius: 60 });
    const moss = new THREE.Color(PALETTE.moss).multiplyScalar(GROUND_TINT_GAIN);
    expect(uniforms.uMossTint.value.getHex()).toBe(moss.getHex());
  });

  it('o terreno continua com cor por vértice (o bioma pinta, o shader só contrapõe)', () => {
    const scene = new THREE.Scene();
    const world = createWorld(scene, {}, PARAMS);
    const ground = world.group.getObjectByName('hh-ground');
    expect(ground.material.vertexColors).toBe(true);
    const colors = ground.geometry.getAttribute('color');
    // nenhum vértice preto: o piso do valor tonal subiu junto com o ganho
    let minLuma = Infinity;
    for (let i = 0; i < colors.count; i += 53) {
      minLuma = Math.min(minLuma, 0.2126 * colors.getX(i) + 0.7152 * colors.getY(i) + 0.0722 * colors.getZ(i));
    }
    expect(minLuma).toBeGreaterThan(0.01);
    world.dispose();
  });
});

describe('custo do fragmento do chão (frame pacing)', () => {
  it('usa Lambert: sem especular GGX numa superfície de roughness ~1', () => {
    const { material } = createGroundMaterial({ fogUniforms: createFogUniforms(), arenaRadius: 60 });
    expect(material.isMeshLambertMaterial).toBe(true);
    expect(material.isMeshStandardMaterial).toBeUndefined();
    expect(material.name).toBe('hh-ground');
  });

  it('grão fino e textura ficam atrás do gate de derivada', () => {
    const { material } = createGroundMaterial({ fogUniforms: createFogUniforms(), arenaRadius: 60 });
    const shader = fakeShader();
    material.onBeforeCompile(shader, null);
    const frag = shader.fragmentShader;
    // o fade é calculado fora do branch (derivada em branch é indefinida)
    expect(frag).toContain('fwidth( wp )');
    expect(frag).toContain('if ( detailFade > 0.02 )');
    // a decodificação sRGB da textura é do hardware: nada de pow(2.2) por canal
    expect(frag).not.toContain('pow( texture2D');
    // e a oitava que não se via a 1 m/texel saiu do fbm das pinceladas
    expect(frag).not.toContain('hhFbm( wp');
  });

  it('shadow map do perfil alto cabe em 1024 (o passe custava 3–4 ms em 1536)', () => {
    expect(QUALITY_PRESETS.high.shadowMapSize).toBeLessThanOrEqual(1024);
    expect(QUALITY_PRESETS.low.shadowMapSize).toBeLessThan(QUALITY_PRESETS.high.shadowMapSize);
    // a sombra do sol continua ligada nos dois perfis: é leitura, não enfeite
    expect(QUALITY_PRESETS.high.shadows).toBe(true);
    expect(QUALITY_PRESETS.low.shadows).toBe(true);
  });
});
