import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { patchMaterialForFog, createFogUniforms, createFogMaskMaterial } from '../../src/render/shaders/fog.js';
import { createGroundMaterial } from '../../src/render/shaders/ground.js';
import { createWaterMaterial } from '../../src/render/shaders/water.js';
import { createDome } from '../../src/render/shaders/dome.js';
import { createSky } from '../../src/render/shaders/sky.js';
import { createInkMaterial, createInkPass, createHullMaterial } from '../../src/render/shaders/ink.js';
import { createBeacon } from '../../src/render/shaders/beacon.js';

/** Simula a passagem do WebGLRenderer por onBeforeCompile. */
function fakeShader(vertex, fragment) {
  return {
    uniforms: {},
    vertexShader: vertex ?? '#include <common>\nvoid main() {\n#include <begin_vertex>\n#include <project_vertex>\n}',
    fragmentShader: fragment ?? '#include <common>\nvoid main() {\n#include <color_fragment>\n#include <dithering_fragment>\n}',
  };
}

describe('patch de névoa em materiais standard', () => {
  it('injeta varying e uniformes no vertex e no fragment', () => {
    const uniforms = createFogUniforms();
    const shader = fakeShader();
    const material = new THREE.MeshStandardMaterial();
    patchMaterialForFog(material, uniforms, shader);

    expect(shader.vertexShader).toContain('varying vec2 vFogXZ;');
    expect(shader.vertexShader).toContain('vFogXZ = ( modelMatrix * hhFogLocal ).xz;');
    expect(shader.vertexShader).toContain('#include <project_vertex>');
    expect(shader.fragmentShader).toContain('varying vec2 vFogXZ;');
    expect(shader.fragmentShader).toContain('float hhFogAlpha');
    expect(shader.fragmentShader).toContain('uFogArena');
    expect(shader.uniforms.uFogMap).toBe(uniforms.uFogMap);
    expect(shader.uniforms.uFogReady).toBe(uniforms.uFogReady);
    expect(material.userData.hhFogPatched).toBe(true);
  });

  it('não injeta duas vezes no mesmo material', () => {
    const uniforms = createFogUniforms();
    const material = new THREE.MeshStandardMaterial();
    const shader = fakeShader();
    patchMaterialForFog(material, uniforms, shader);
    const once = shader.fragmentShader;
    patchMaterialForFog(material, uniforms, shader);
    expect(shader.fragmentShader).toBe(once);
  });
});

describe('materiais do mundo (sem compilar GLSL)', () => {
  it('chão: pinta por procedural e mantém vertexColors', () => {
    const fogUniforms = createFogUniforms();
    const { material, uniforms } = createGroundMaterial({ fogUniforms, arenaRadius: 60 });
    expect(material.vertexColors).toBe(true);
    expect(uniforms.uArenaRadius.value).toBe(60);
    const shader = fakeShader();
    material.onBeforeCompile(shader, null);
    expect(shader.fragmentShader).toContain('hhFbm');
    expect(shader.fragmentShader).toContain('uOcreTint');
    expect(shader.fragmentShader).toContain('uArenaRadius');
    expect(shader.fragmentShader).toContain('vFogXZ');
    expect(shader.uniforms.uTime).toBe(uniforms.uTime);
  });

  it('água: shader transparente com fresnel e espuma', () => {
    const { material, uniforms } = createWaterMaterial();
    expect(material.transparent).toBe(true);
    expect(material.vertexShader).toContain('aShore');
    expect(material.fragmentShader).toContain('fresnel');
    expect(material.fragmentShader).toContain('foam');
    expect(uniforms.uDeep.value).toBeInstanceOf(THREE.Color);
  });

  it('cúpula: raio e centro por uniform, sem recriar geometria', () => {
    const dome = createDome({ radius: 60, height: 26 });
    const geo = dome.group.children[0].geometry;
    dome.setRadius(21.5);
    dome.setCenter(4, -3);
    expect(dome.uniforms.uRadius.value).toBe(21.5);
    expect(dome.uniforms.uCenter.value.x).toBe(4);
    expect(dome.group.children[0].geometry).toBe(geo);
    dome.update(0.5, { gas: 0.7 });
    expect(dome.uniforms.uTime.value).toBeCloseTo(0.5);
    expect(dome.uniforms.uGas.value).toBe(0.7);
    dome.setRadius(0);
    expect(dome.group.children[0].visible).toBe(false);
    dome.dispose();
  });

  it('céu: gradiente com sol e poeira', () => {
    const sky = createSky();
    expect(sky.mesh.material.fragmentShader).toContain('hhSkyGradient');
    expect(sky.mesh.material.fragmentShader).toContain('uSunDir');
    sky.update(0.25);
    sky.setDust(2);
    expect(sky.uniforms.uTime.value).toBeCloseTo(0.25);
    expect(sky.uniforms.uDust.value).toBe(1);
    sky.dispose();
  });

  it('tinta: material, passe e casco', () => {
    const ink = createInkMaterial({ strength: 0.4 });
    expect(ink.uniforms.uStrength.value).toBe(0.4);
    expect(ink.fragmentShader).toContain('Sobel');
    const pass = createInkPass();
    pass.setSize(1280, 720);
    expect(pass.material.uniforms.uTexel.value.x).toBeCloseTo(1 / 1280);
    pass.dispose();
    const hull = createHullMaterial({ thickness: 0.03 });
    expect(hull.uniforms.uThickness.value).toBe(0.03);
    expect(hull.side).toBe(THREE.BackSide);
  });

  it('feixe da Cornucópia: dois draws aditivos', () => {
    const beacon = createBeacon({ x: 0, z: 0, radius: 2.8, height: 15 });
    expect(beacon.group.children.length).toBe(2);
    beacon.update(0.3);
    expect(beacon.group.children[0].material.uniforms.uTime.value).toBeCloseTo(0.3);
    beacon.dispose();
  });
});

describe('máscara de névoa', () => {
  it('tem limites de círculos e oclusores declarados no shader', () => {
    const material = createFogMaskMaterial();
    expect(material.uniforms.uCircles.value.length).toBe(32);
    expect(material.uniforms.uOccluders.value.length).toBe(6);
    expect(material.fragmentShader).toContain('#define MAX_CIRCLES 32');
    expect(material.fragmentShader).toContain('segmentHitsCircle');
    expect(material.depthTest).toBe(false);
  });
});
