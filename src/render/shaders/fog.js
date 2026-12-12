/**
 * fog.js (shader) — máscara de visão e aplicação da névoa em materiais.
 *
 * Arquitetura (ver relatório): a névoa é um render target 256² redesenhado a
 * 10 Hz por uma câmera ortográfica de topo. O RT guarda R = visão atual (0..1)
 * e G = explorado (0..1). Nenhum overlay extra é desenhado: cada material do
 * mundo amostra o RT pela posição de mundo e escurece a si mesmo. Isso mantém
 * o custo em 1 draw call de máscara (10×/s) e zero draw calls por frame.
 */
import * as THREE from 'three';

export const FOG_MAX_CIRCLES = 32;
export const FOG_MAX_OCCLUDERS = 6;

/**
 * @returns {{uFogMap:{value:THREE.Texture|null}, uFogReady:{value:number},
 *            uFogXform:{value:THREE.Vector4}, uFogLevels:{value:THREE.Vector2}}}
 */
export function createFogUniforms({ unexplored = 0.92, explored = 0.2 } = {}) {
  return {
    uFogMap: { value: null },
    uFogReady: { value: 0 },
    // xz * xy + zw -> uv do RT
    uFogXform: { value: new THREE.Vector4(1 / 400, -1 / 400, 0.5, 0.5) },
    uFogLevels: { value: new THREE.Vector2(unexplored, explored) },
    // (raio da arena, suavidade): a névoa de guerra só cobre a área jogável;
    // o cenário decorativo fora do hexágono permanece legível.
    uFogArena: { value: new THREE.Vector2(60, 6) },
  };
}

const FOG_FRAG_PARS = /* glsl */ `
varying vec2 vFogXZ;

uniform sampler2D uFogMap;
uniform float uFogReady;
uniform vec4 uFogXform;
uniform vec2 uFogLevels;
uniform vec2 uFogArena;

float hhFogAlpha( vec2 xz ) {
  vec2 uv = xz * uFogXform.xy + uFogXform.zw;
  if ( uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0 ) return uFogLevels.x;
  vec4 m = texture2D( uFogMap, uv );
  float vis = smoothstep( 0.12, 0.72, m.r );
  float explored = m.g;
  return mix( mix( uFogLevels.x, uFogLevels.y, explored ), 0.0, vis );
}
`;

const FOG_FRAG_APPLY = /* glsl */ `
#include <dithering_fragment>
{
  float hhA = hhFogAlpha( vFogXZ ) * uFogReady;
  hhA *= 1.0 - smoothstep( uFogArena.x - 2.0, uFogArena.x + uFogArena.y, length( vFogXZ ) );
  gl_FragColor.rgb = mix( gl_FragColor.rgb, vec3( 0.016, 0.020, 0.028 ), hhA );
}
`;

/**
 * Aplica a névoa num MeshStandardMaterial/MeshLambertMaterial já em
 * `onBeforeCompile`. Não recompila se chamado antes do primeiro render:
 * só injeta código e uniforms.
 *
 * @param {THREE.Material} material
 * @param {ReturnType<typeof createFogUniforms>} uniforms
 * @param {object} shader  objeto recebido em onBeforeCompile
 */
export function patchMaterialForFog(material, uniforms, shader) {
  if (!shader || material.userData.hhFogPatched) {
    if (material) material.userData.hhFogUniforms = uniforms;
    return;
  }
  material.userData.hhFogPatched = true;
  material.userData.hhFogUniforms = uniforms;

  shader.uniforms.uFogMap = uniforms.uFogMap;
  shader.uniforms.uFogReady = uniforms.uFogReady;
  shader.uniforms.uFogXform = uniforms.uFogXform;
  shader.uniforms.uFogLevels = uniforms.uFogLevels;

  // Prepende as declarações (robusto mesmo que outro módulo já tenha
  // substituído `#include <common>`), e calcula a posição de mundo logo antes
  // de `project_vertex`, onde `transformed` e `instanceMatrix` já existem.
  shader.vertexShader = 'varying vec2 vFogXZ;\n' + shader.vertexShader.replace(
    '#include <project_vertex>',
    /* glsl */ `
    {
      vec4 hhFogLocal = vec4( transformed, 1.0 );
      #ifdef USE_INSTANCING
        hhFogLocal = instanceMatrix * hhFogLocal;
      #endif
      vFogXZ = ( modelMatrix * hhFogLocal ).xz;
    }
    #include <project_vertex>`
  );

  shader.fragmentShader = `${FOG_FRAG_PARS}\n${shader.fragmentShader}`.replace(
    '#include <dithering_fragment>',
    FOG_FRAG_APPLY
  );
}

/** Máscara: câmera ortográfica de topo; R=visão, G=explorado. */
export function createFogMaskMaterial() {
  return new THREE.ShaderMaterial({
    name: 'hh-fog-mask',
    uniforms: {
      uCircles: { value: Array.from({ length: FOG_MAX_CIRCLES }, () => new THREE.Vector4(0, 0, 0, 0)) },
      uCircleCount: { value: 0 },
      uOccluders: { value: Array.from({ length: FOG_MAX_OCCLUDERS }, () => new THREE.Vector4(0, 0, 0, 0)) },
      uOccluderCount: { value: 0 },
      uExplored: { value: null },
      uExploredXform: { value: new THREE.Vector4(1 / 400, -1 / 400, 0.5, 0.5) },
    },
    vertexShader: /* glsl */ `
      varying vec2 vMaskXZ;
      void main() {
        vec4 world = modelMatrix * vec4( position, 1.0 );
        vMaskXZ = world.xz;
        gl_Position = projectionMatrix * viewMatrix * world;
      }
    `,
    fragmentShader: /* glsl */ `
      #define MAX_CIRCLES ${FOG_MAX_CIRCLES}
      #define MAX_OCCLUDERS ${FOG_MAX_OCCLUDERS}
      uniform vec4 uCircles[ MAX_CIRCLES ];
      uniform int uCircleCount;
      uniform vec4 uOccluders[ MAX_OCCLUDERS ];
      uniform int uOccluderCount;
      uniform sampler2D uExplored;
      uniform vec4 uExploredXform;
      varying vec2 vMaskXZ;

      // segmento (a -> b) x círculo (c, r): true se cruza e o círculo não contém a origem
      bool segmentHitsCircle( vec2 a, vec2 b, vec2 c, float r ) {
        if ( distance( a, c ) <= r ) return false;
        vec2 ab = b - a;
        float denom = dot( ab, ab );
        if ( denom < 1e-5 ) return false;
        float t = clamp( dot( c - a, ab ) / denom, 0.0, 1.0 );
        return distance( a + ab * t, c ) <= r;
      }

      void main() {
        float vis = 0.0;
        for ( int i = 0; i < MAX_CIRCLES; i ++ ) {
          if ( i >= uCircleCount ) break;
          vec4 c = uCircles[ i ];
          float d = distance( vMaskXZ, c.xy );
          float f = ( 1.0 - smoothstep( c.z * 0.72, c.z, d ) ) * c.w;
          if ( f <= 0.0 ) continue;
          // sombra de oclusores grandes (Cornucópia, torre, carro) dentro do cone
          for ( int j = 0; j < MAX_OCCLUDERS; j ++ ) {
            if ( j >= uOccluderCount ) break;
            vec4 o = uOccluders[ j ];
            if ( segmentHitsCircle( c.xy, vMaskXZ, o.xy, o.z ) ) { f = 0.0; break; }
          }
          vis = max( vis, f );
        }

        vec2 euv = vMaskXZ * uExploredXform.xy + uExploredXform.zw;
        float explored = texture2D( uExplored, clamp( euv, vec2( 0.0 ), vec2( 1.0 ) ) ).r;
        explored = max( explored, vis );
        gl_FragColor = vec4( vis, explored, 0.0, 1.0 );
      }
    `,
    depthTest: false,
    depthWrite: false,
    blending: THREE.NoBlending,
  });
}
