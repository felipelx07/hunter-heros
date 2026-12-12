/**
 * sky.js — céu de pintura: gradiente, sol baixo e poeira atmosférica.
 *
 * Decisão: esfera invertida de 340 m com ShaderMaterial barato (sem textura, sem
 * environment map). O horizonte e a névoa atmosférica usam a MESMA função de
 * gradiente de `common.js`, então água e cúpula "refletem" o céu sem custo de IBL.
 */
import * as THREE from 'three';
import { GLSL_NOISE, GLSL_SKY_GRADIENT } from './common.js';

const VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize( position );
  vec4 mv = modelViewMatrix * vec4( position, 1.0 );
  gl_Position = projectionMatrix * mv;
}
`;

const FRAG = /* glsl */ `
uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uDust;

varying vec3 vDir;

${GLSL_NOISE}
${GLSL_SKY_GRADIENT}

void main() {
  vec3 dir = normalize( vDir );

  vec3 col = hhSkyGradient( dir );

  // sol baixo: disco e halo largo, ambos aditivos e dessaturados
  float sunDot = max( dot( dir, normalize( uSunDir ) ), 0.0 );
  float halo = pow( sunDot, 9.0 ) * 0.55;
  float disc = smoothstep( 0.9975, 0.9990, sunDot );
  col += uSunColor * ( halo + disc * 2.2 );

  // bandas de nuvem fina: só no alto, para não brigar com o horizonte
  float cloudBand = smoothstep( 0.06, 0.35, dir.y ) * ( 1.0 - smoothstep( 0.55, 0.95, dir.y ) );
  vec2 cloudUv = vec2( atan( dir.z, dir.x ) * 1.6, dir.y * 5.0 );
  float clouds = hhFbm4( cloudUv * 2.0 + vec2( uTime * 0.004, 0.0 ) );
  clouds = smoothstep( 0.52, 0.78, clouds ) * cloudBand;
  col = mix( col, vec3( 0.42, 0.40, 0.36 ), clouds * 0.35 );

  // poeira quente em contraluz (uDust cresce quando a cúpula aperta)
  float dust = smoothstep( 0.0, 0.35, dir.y ) * ( 1.0 - smoothstep( 0.35, 0.9, dir.y ) );
  col = mix( col, vec3( 0.62, 0.42, 0.25 ), dust * uDust * 0.30 );

  // vinheta de horizonte para esconder a borda do terreno
  col *= mix( 0.72, 1.0, smoothstep( -0.25, 0.20, dir.y ) );

  gl_FragColor = vec4( col, 1.0 );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/**
 * @returns {{ mesh: THREE.Mesh, update: (dt:number, camera?:THREE.Camera)=>void,
 *             setDust: (v:number)=>void, dispose: ()=>void }}
 */
export function createSky({ radius = 340 } = {}) {
  const uniforms = {
    uTime: { value: 0 },
    // sol baixo a oeste: direção já normalizada
    uSunDir: { value: new THREE.Vector3(-0.55, 0.22, -0.42).normalize() },
    uSunColor: { value: new THREE.Color(0xffd79a) },
    uDust: { value: 0.35 },
  };

  const geometry = new THREE.SphereGeometry(radius, 48, 24);
  const material = new THREE.ShaderMaterial({
    name: 'hh-sky',
    uniforms,
    vertexShader: VERT,
    fragmentShader: FRAG,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    fog: false,
    toneMapped: true,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'hh-sky';
  mesh.frustumCulled = false;
  mesh.renderOrder = -1000;
  mesh.matrixAutoUpdate = false;

  return {
    mesh,
    uniforms,
    update(dt) {
      uniforms.uTime.value += dt;
    },
    setDust(v) {
      uniforms.uDust.value = THREE.MathUtils.clamp(v, 0, 1);
    },
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}
