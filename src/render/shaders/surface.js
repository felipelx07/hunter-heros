/**
 * surface.js — detalhe de MATERIAL nos props e na vegetação (tarefa 08).
 *
 * O problema medido: os props do mundo vêm do pipeline 3D com **um mapa de cor** e
 * mais nada. Sem normal, sem roughness, sem AO, o `MeshStandardMaterial` deles é
 * literalmente `roughness = 0,96` chapado: a luz do sol bate igual em toda a
 * superfície, o objeto não tem micro-relevo e, a 15 m, lê como adesivo no cenário.
 *
 * Não dá para pedir um bake novo ao pipeline da 02 dentro desta tarefa, então o
 * material é **derivado do que já existe** — três coisas, nenhuma textura nova por
 * asset e nenhum draw call:
 *
 *  1. **Normal de detalhe compartilhado**: um único `DataTexture` 64² com ruído
 *     normalizado (gerado em JS, ~16 KB no total). Ele entra como `normalMap` com
 *     `repeat` 2 e `normalScale` baixo: dá micro-relevo a pedra, metal e tronco sem
 *     mudar a silhueta.
 *  2. **Roughness derivado do albedo**: no chunk `roughnessmap_fragment`, o valor
 *     de rugidez é deslocado pela luminância do texel (escuro = poro/ranhura =
 *     mais rugoso; claro = superfície batida = mais lisa). É o que separa metal
 *     enferrujado de pedra mesmo com o mesmo mapa de cor.
 *  3. **AO**: (a) cavidade pelo albedo (texel escuro = fresta) na luz indireta, e
 *     (b) **AO de contato por altura de mundo** — o terço de baixo do prop escurece,
 *     o que "planta" a pedra e a moita no chão em vez de deixá-las boiando.
 *
 * Custo: 1 amostra de textura extra por pixel de prop, ~10 ALU e 2 varyings. Zero
 * draw call, zero textura por asset, zero memória relevante (uma 64² para todos).
 */
import * as THREE from 'three';
import { GLSL_NOISE } from './common.js';

let detailTexture = null;

/**
 * Normal map de detalhe 64×64 gerado uma vez (ruído de valor → gradiente → normal).
 * Compartilhado por TODOS os materiais de prop/vegetação do mundo.
 */
export function getDetailNormalMap(size = 64) {
  if (detailTexture) return detailTexture;
  const hash = (x, y) => {
    const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
    return s - Math.floor(s);
  };
  const smooth = (t) => t * t * (3 - 2 * t);
  const noise = (x, y) => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const xf = smooth(x - xi);
    const yf = smooth(y - yi);
    const a = hash(xi, yi);
    const b = hash(xi + 1, yi);
    const c = hash(xi, yi + 1);
    const d = hash(xi + 1, yi + 1);
    return (a * (1 - xf) + b * xf) * (1 - yf) + (c * (1 - xf) + d * xf) * yf;
  };
  // altura = 2 oitavas de ruído; normal = derivada central da altura
  const height = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // 4 células de ruído no UV inteiro (não 8): a feature fica em ~1/4 do prop,
      // que é o que ainda existe depois do mip a 20–40 m. Com 8 o normal virava
      // média e o material não mudava nada na tela.
      const u = (x / size) * 4;
      const v = (y / size) * 4;
      height[y * size + x] = noise(u, v) * 0.62 + noise(u * 2.3 + 11, v * 2.3 + 5) * 0.38;
    }
  }
  const data = new Uint8Array(size * size * 4);
  const at = (x, y) => height[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * 3.4;
      const dy = (at(x, y + 1) - at(x, y - 1)) * 3.4;
      // normal em espaço tangente: z dominante, x/y do gradiente
      const nx = -dx;
      const ny = -dy;
      const nz = 1;
      const len = Math.hypot(nx, ny, nz) || 1;
      const i = (y * size + x) * 4;
      data[i + 0] = Math.round(((nx / len) * 0.5 + 0.5) * 255);
      data[i + 1] = Math.round(((ny / len) * 0.5 + 0.5) * 255);
      data[i + 2] = Math.round(((nz / len) * 0.5 + 0.5) * 255);
      data[i + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1.6, 1.6);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.colorSpace = THREE.NoColorSpace;   // normal map é dado, não cor
  tex.needsUpdate = true;
  detailTexture = tex;
  return tex;
}

const SURFACE_PARS = /* glsl */ `
uniform float uSurfRough;
uniform float uSurfAO;
uniform float uSurfBase;
uniform float uSurfGrime;
uniform vec3 uSurfGrimeTint;
varying vec3 vSurfPos;
${GLSL_NOISE}
`;

const SURFACE_VERT = /* glsl */ `
#include <begin_vertex>
{
  vec4 hhSurf = vec4( transformed, 1.0 );
  #ifdef USE_INSTANCING
    hhSurf = instanceMatrix * hhSurf;
  #endif
  hhSurf = modelMatrix * hhSurf;
  vSurfPos = hhSurf.xyz;
}
`;

/**
 * Liga o detalhe de superfície num material de prop/vegetação.
 * Idempotente; só age em `MeshStandardMaterial` (o resto do mundo usa Lambert e
 * shaders próprios, que não têm os chunks onde os ganchos existem).
 *
 * @param {THREE.Material} material material já clonado e exclusivo da espécie
 * @param {{roughness?: number, ao?: number, base?: number, detail?: boolean}} [opts]
 */
export function attachSurfaceDetail(material, opts = {}) {
  if (!material || !material.isMeshStandardMaterial) return material;
  const {
    roughness = 0.55,
    ao = 0.28,
    base = 0.42,
    grime = 0.45,
    grimeTint = 0x3f4432,
    detail = true,
  } = opts;
  const uniforms = {
    uSurfRough: { value: roughness },
    uSurfAO: { value: ao },
    uSurfBase: { value: base },
    uSurfGrime: { value: grime },
    uSurfGrimeTint: { value: new THREE.Color(grimeTint) },
  };

  if (detail && material.map && !material.normalMap) {
    const tex = getDetailNormalMap();
    if (tex) {
      material.normalMap = tex;
      material.normalScale = new THREE.Vector2(1.0, 1.0);
    }
  }

  const prev = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    if (typeof prev === 'function') prev.call(material, shader, renderer);
    shader.uniforms.uSurfRough = uniforms.uSurfRough;
    shader.uniforms.uSurfAO = uniforms.uSurfAO;
    shader.uniforms.uSurfBase = uniforms.uSurfBase;
    shader.uniforms.uSurfGrime = uniforms.uSurfGrime;
    shader.uniforms.uSurfGrimeTint = uniforms.uSurfGrimeTint;

    // 1) roughness derivado do albedo (o `map` já foi amostrado em `diffuseColor`)
    shader.fragmentShader = `${SURFACE_PARS}\n${shader.fragmentShader}`.replace(
      '#include <roughnessmap_fragment>',
      `#include <roughnessmap_fragment>
  float hhSurfL = dot( diffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
  // escuro (0) → +uSurfRough na rugidez; claro (0.5+) → superfície mais lisa
  roughnessFactor = clamp( roughnessFactor + ( 0.34 - hhSurfL ) * uSurfRough, 0.3, 1.0 );`,
    );
    // 2) sujeira/musgo por posição de MUNDO (não por UV). É o que sobrevive ao mip:
    // a normal de detalhe vira média a partir de ~20 m, mas a variação de valor em
    // 1–4 m de mundo continua lendo no tamanho em que o prop aparece no jogo.
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <color_fragment>',
      `#include <color_fragment>
{
  float hhG = hhValueNoise( vSurfPos.xz * 0.55 + vSurfPos.y * 0.37 );
  float hhG2 = hhValueNoise( vSurfPos.xz * 1.70 + vec2( 13.0, 5.0 ) );
  float hhGrime = hhG * 0.66 + hhG2 * 0.34;
  diffuseColor.rgb *= mix( 1.0, mix( 0.70, 1.14, smoothstep( 0.22, 0.82, hhGrime ) ), uSurfGrime );
  diffuseColor.rgb = mix(
    diffuseColor.rgb, uSurfGrimeTint,
    smoothstep( 0.62, 0.96, hhGrime ) * uSurfGrime * 0.38
  );
}`,
    );
    // 3) AO de cavidade (albedo) + AO de contato (altura de mundo), só na indireta
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <aomap_fragment>',
      `#include <aomap_fragment>
{
  float hhCavity = mix( 1.0 - uSurfAO, 1.0, smoothstep( 0.02, 0.34, hhSurfL ) );
  float hhContact = mix( uSurfBase, 1.0, smoothstep( 0.04, 0.90, vSurfPos.y ) );
  reflectedLight.indirectDiffuse *= hhCavity * hhContact;
}`,
    );
    // 4) posição de mundo (AO de contato + sujeira), respeitando instancing
    shader.vertexShader = `varying vec3 vSurfPos;\n${shader.vertexShader}`.replace(
      '#include <begin_vertex>',
      SURFACE_VERT,
    );
  };
  material.customProgramCacheKey = () => `hh-surface-v2-${roughness.toFixed(2)}-${ao.toFixed(2)}-${base.toFixed(2)}-${grime.toFixed(2)}-${material.normalMap ? 1 : 0}`;
  material.needsUpdate = true;
  return material;
}

export default { attachSurfaceDetail, getDetailNormalMap };
