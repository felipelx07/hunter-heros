/**
 * beacon.js — coluna de luz âmbar da Cornucópia.
 *
 * Decisão de leitura: a Cornucópia é o único ponto de referência central do
 * mapa. Um feixe aditivo barato (1 draw call) e um anel no chão (1 draw call)
 * fazem ela ser lida a 60 m, mesmo com névoa e sem HUD. Não é post-processo e
 * não usa luz dinâmica: só um ShaderMaterial aditivo com gradiente vertical.
 */
import * as THREE from 'three';
import { GLSL_NOISE, PALETTE } from './common.js';

const VERT = /* glsl */ `
varying vec2 vUvBeacon;
varying vec3 vWorld;

void main() {
  vUvBeacon = uv;
  vec4 world = modelMatrix * vec4( position, 1.0 );
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const FRAG = /* glsl */ `
uniform float uTime;
uniform vec3 uCore;
uniform vec3 uEdge;
uniform float uOpacity;

varying vec2 vUvBeacon;
varying vec3 vWorld;

${GLSL_NOISE}

void main() {
  float h = clamp( vUvBeacon.y, 0.0, 1.0 );

  // ruído subindo em espiral
  float swirl = hhFbm( vec2( vUvBeacon.x * 6.0, h * 3.0 - uTime * 0.35 ) );
  float band = smoothstep( 0.35, 0.85, swirl );

  float fadeTop = 1.0 - smoothstep( 0.25, 1.0, h );
  float fadeBottom = smoothstep( 0.0, 0.06, h );
  float shimmer = 0.75 + 0.25 * sin( uTime * 1.7 + h * 9.0 );

  vec3 col = mix( uEdge, uCore, band );
  float alpha = uOpacity * fadeTop * fadeBottom * ( 0.35 + band * 0.45 ) * shimmer;
  gl_FragColor = vec4( col, alpha );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const RING_FRAG = /* glsl */ `
uniform float uTime;
uniform vec3 uColor;
uniform float uOpacity;
varying vec2 vUvBeacon;

void main() {
  vec2 p = vUvBeacon - 0.5;
  float r = length( p ) * 2.0;
  float ring = smoothstep( 0.72, 0.86, r ) * ( 1.0 - smoothstep( 0.92, 1.0, r ) );
  float pulse = 0.75 + 0.25 * sin( uTime * 1.4 );
  gl_FragColor = vec4( uColor, ring * uOpacity * pulse );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const RING_VERT = /* glsl */ `
varying vec2 vUvBeacon;
void main() {
  vUvBeacon = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
}
`;

export function createBeacon({ x = 0, z = 0, radius = 2.8, height = 15, color = PALETTE.amber } = {}) {
  const uniforms = {
    uTime: { value: 0 },
    uCore: { value: new THREE.Color(0xffd39a) },
    uEdge: { value: new THREE.Color(color) },
    uOpacity: { value: 0.42 },
  };

  const geo = new THREE.CylinderGeometry(radius * 0.45, radius, height, 18, 1, true);
  const mat = new THREE.ShaderMaterial({
    name: 'hh-beacon',
    uniforms,
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    toneMapped: true,
  });
  const shaft = new THREE.Mesh(geo, mat);
  shaft.name = 'hh-beacon';
  shaft.position.set(x, height / 2, z);
  shaft.renderOrder = 10;
  shaft.frustumCulled = false;

  const ringUniforms = {
    uTime: uniforms.uTime,
    uColor: { value: new THREE.Color(PALETTE.amber) },
    uOpacity: { value: 0.5 },
  };
  const ringGeo = new THREE.PlaneGeometry(radius * 5, radius * 5);
  ringGeo.rotateX(-Math.PI / 2);
  const ringMat = new THREE.ShaderMaterial({
    name: 'hh-beacon-ring',
    uniforms: ringUniforms,
    vertexShader: RING_VERT,
    fragmentShader: RING_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: true,
  });
  const ring = new THREE.Mesh(ringGeo, ringMat);
  ring.name = 'hh-beacon-ring';
  ring.position.set(x, 0.05, z);
  ring.renderOrder = 9;
  ring.frustumCulled = false;

  const group = new THREE.Group();
  group.name = 'hh-beacon-group';
  group.add(shaft, ring);

  return {
    group,
    update(dt) {
      uniforms.uTime.value += dt;
    },
    dispose() {
      geo.dispose();
      mat.dispose();
      ringGeo.dispose();
      ringMat.dispose();
    },
  };
}
