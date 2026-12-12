/**
 * foliage.js — material dos planos de folhagem (arbusto/copa) com alpha cutout.
 *
 * O asset `assets/textures/foliage_clump.png` é RGB sem alfa; `v2/tools/prepare-art-textures.py`
 * deriva o alfa (percentis de luminância × máscara radial) e grava 512² RGBA. Aqui o
 * material é `MeshStandardMaterial` com `alphaTest` (não transparente): cutout não precisa
 * de sorting e recebe luz/tonemapping como o resto do mundo — decisão da 03 mantida.
 *
 * Custo: 2 quad cruzados (4 triângulos) por moita, 1 único InstancedMesh para todas as
 * moitas do mundo. O vento é um deslocamento no vertex shader por altura de UV: nenhum
 * buffer é reescrito por frame.
 */
import * as THREE from 'three';
import { patchMaterialForFog } from './fog.js';

const VERT_WIND_PARS = /* glsl */ `
uniform float uWindTime;
`;

const VERT_WIND = /* glsl */ `
  {
    #ifdef USE_INSTANCING
      float hhPhase = instanceMatrix[ 3 ].x * 0.63 + instanceMatrix[ 3 ].z * 0.41;
    #else
      float hhPhase = 0.0;
    #endif
    float hhSway = sin( uWindTime * 1.35 + hhPhase ) * 0.075 * uv.y;
    transformed.x += hhSway;
    transformed.z += hhSway * 0.55;
  }
`;

/**
 * @param {object} opts
 * @param {THREE.Texture} opts.texture
 * @param {ReturnType<import('./fog.js').createFogUniforms>} opts.fogUniforms
 * @param {THREE.IUniform<number>} [opts.timeUniform]
 */
export function createFoliageMaterial({ texture, fogUniforms, timeUniform } = {}) {
  const time = timeUniform ?? { value: 0 };
  const material = new THREE.MeshStandardMaterial({
    name: 'hh-foliage-card',
    map: texture ?? null,
    color: 0xffffff,
    roughness: 0.98,
    metalness: 0.0,
    alphaTest: 0.42,
    side: THREE.DoubleSide,
    // sem `transparent`: cutout entra no passe opaco, com depth write e sem sorting
    transparent: false,
    fog: true,
  });

  const prev = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    if (typeof prev === 'function') prev.call(material, shader, renderer);
    shader.uniforms.uWindTime = time;
    shader.vertexShader = VERT_WIND_PARS + shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>\n${VERT_WIND}`,
    );
    patchMaterialForFog(material, fogUniforms, shader);
  };
  material.customProgramCacheKey = () => 'hh-foliage-card-v1';
  return { material, time };
}

export default { createFoliageMaterial };
