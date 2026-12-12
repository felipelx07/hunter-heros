/**
 * water.js — água decorativa (3 lagos + rio fora do hexágono).
 *
 * Decisão: ShaderMaterial próprio, transparente, com fresnel, ondulação por
 * ruído e espuma pela distância à margem (`aShore` calculado no build). Não usa
 * reflexão real (sem render target de reflexão): o "reflexo" é o gradiente do
 * céu, coerente com o resto da pintura e barato para Iris Xe.
 */
import * as THREE from 'three';
import { GLSL_NOISE, GLSL_SKY_GRADIENT, PALETTE } from './common.js';

const VERT = /* glsl */ `
attribute float aShore;

varying vec3 vWaterWorld;
varying vec2 vShoreUv;
varying float vShore;
varying float vViewDepth;

void main() {
  vec4 world = modelMatrix * vec4( position, 1.0 );
  vWaterWorld = world.xyz;
  vShore = aShore;
  vShoreUv = uv;
  vec4 mv = viewMatrix * world;
  vViewDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}
`;

const FRAG = /* glsl */ `
uniform float uTime;
uniform vec3 uDeep;
uniform vec3 uShallow;
uniform vec3 uFoam;
uniform vec3 uHaze;
uniform float uHazeDensity;

varying vec3 vWaterWorld;
varying vec2 vShoreUv;
varying float vShore;
varying float vViewDepth;

${GLSL_NOISE}
${GLSL_SKY_GRADIENT}

void main() {
  vec2 p = vWaterWorld.xz;

  // duas camadas de ondulação em direções diferentes
  float n1 = hhValueNoise( p * 0.55 + vec2( uTime * 0.09, uTime * 0.05 ) );
  float n2 = hhValueNoise( p * 1.9 + vec2( -uTime * 0.07, uTime * 0.11 ) );
  float ripple = n1 * 0.6 + n2 * 0.4;

  // normal aproximada por diferenças do ruído
  float e = 0.35;
  float dx = hhValueNoise( ( p + vec2( e, 0.0 ) ) * 0.55 + vec2( uTime * 0.09, uTime * 0.05 ) ) - n1;
  float dz = hhValueNoise( ( p + vec2( 0.0, e ) ) * 0.55 + vec2( uTime * 0.09, uTime * 0.05 ) ) - n1;
  vec3 normal = normalize( vec3( -dx * 2.2, 1.0, -dz * 2.2 ) );

  vec3 viewDir = normalize( cameraPosition - vWaterWorld );
  float fresnel = pow( 1.0 - clamp( dot( viewDir, normal ), 0.0, 1.0 ), 3.0 );

  vec3 base = mix( uDeep, uShallow, clamp( ripple * 0.9, 0.0, 1.0 ) );
  vec3 reflected = hhSkyGradient( reflect( -viewDir, normal ) );
  vec3 col = mix( base, reflected, 0.42 + fresnel * 0.45 );

  // espuma na margem, com faixas que respiram
  float shoreBand = smoothstep( 0.55, 0.98, vShore );
  float foamBreakup = smoothstep( 0.42, 0.72, hhValueNoise( p * 2.7 + vec2( uTime * 0.13, -uTime * 0.04 ) ) );
  float foam = shoreBand * ( 0.55 + 0.45 * foamBreakup );
  // espuma de corredeira no meio do rio quando a máscara é 0.35..0.6
  foam += smoothstep( 0.35, 0.55, vShore ) * ( 1.0 - smoothstep( 0.55, 0.72, vShore ) ) * foamBreakup * 0.35;
  col = mix( col, uFoam, clamp( foam, 0.0, 0.85 ) );

  // brilho especular do sol baixo
  vec3 sunDir = normalize( vec3( -0.55, 0.22, -0.42 ) );
  float spec = pow( max( dot( reflect( -viewDir, normal ), sunDir ), 0.0 ), 48.0 );
  col += vec3( 1.0, 0.78, 0.48 ) * spec * 0.55;

  // névoa atmosférica por distância (não é névoa de guerra)
  float haze = 1.0 - exp( -vViewDepth * uHazeDensity );
  col = mix( col, uHaze, haze * 0.65 );

  float alpha = mix( 0.82, 0.96, shoreBand ) + fresnel * 0.08;
  gl_FragColor = vec4( col, clamp( alpha, 0.0, 1.0 ) );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export function createWaterMaterial() {
  const uniforms = {
    uTime: { value: 0 },
    uDeep: { value: new THREE.Color(PALETTE.waterDeep) },
    uShallow: { value: new THREE.Color(PALETTE.waterShallow) },
    uFoam: { value: new THREE.Color(PALETTE.waterFoam) },
    uHaze: { value: new THREE.Color(PALETTE.skyHaze) },
    uHazeDensity: { value: 0.006 },
  };

  const material = new THREE.ShaderMaterial({
    name: 'hh-water',
    uniforms,
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: true,
  });

  return { material, uniforms };
}
