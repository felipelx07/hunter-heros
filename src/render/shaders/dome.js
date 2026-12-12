/**
 * dome.js — parede hexagonal tóxica.
 *
 * Decisão: uma única malha de prisma hexagonal unitário (raio 1, altura 1),
 * escalada por `mesh.scale` e com `uRadius`/`uCenter` por uniform. Encolher a
 * cúpula nunca recria geometria nem material — só muda escala e uniforms.
 * A leitura vem de: borda laranja no topo/base, fresnel nas arestas e ruído de
 * gás subindo; o interior é translúcido (depthWrite=false, sem depth-sort).
 */
import * as THREE from 'three';
import { GLSL_NOISE, PALETTE } from './common.js';

const VERT = /* glsl */ `
uniform float uRadius;
uniform float uHeight;
uniform vec2 uCenter;

varying vec3 vDomeLocal;
varying vec3 vDomeWorld;
varying vec3 vNormalW;
varying float vFresnel;

void main() {
  // geometria unitária (raio 1, altura 1): a escala vem dos uniforms
  vec3 local = position;
  vDomeLocal = local;

  vec3 world = vec3( local.x * uRadius + uCenter.x, local.y * uHeight, local.z * uRadius + uCenter.y );
  vDomeWorld = world;

  vec3 n = normalize( vec3( normal.x, 0.0, normal.z ) );
  vNormalW = n;

  vec3 viewDir = normalize( cameraPosition - world );
  vFresnel = pow( 1.0 - abs( dot( viewDir, n ) ), 2.2 );

  gl_Position = projectionMatrix * viewMatrix * vec4( world, 1.0 );
}
`;

const FRAG = /* glsl */ `
uniform float uTime;
uniform float uRadius;
uniform float uIntensity;
uniform float uGas;
uniform vec3 uToxicDeep;
uniform vec3 uToxicMid;
uniform vec3 uToxicEdge;

varying vec3 vDomeLocal;
varying vec3 vDomeWorld;
varying vec3 vNormalW;
varying float vFresnel;

${GLSL_NOISE}

void main() {
  float h = clamp( vDomeLocal.y, 0.0, 1.0 );

  // painéis hexagonais falsos: coordenadas em espaço de mundo, para o padrão
  // não esticar quando a cúpula encolhe
  vec2 cell = vec2( atan( vDomeWorld.z, vDomeWorld.x ) * uRadius * 0.9, h * 26.0 );
  vec2 hexUv = cell + vec2( 0.0, uTime * 0.6 );
  float edgeX = abs( fract( hexUv.x ) - 0.5 );
  float edgeY = abs( fract( hexUv.y ) - 0.5 );
  float panelLine = smoothstep( 0.44, 0.50, max( edgeX, edgeY ) );

  // gás subindo: duas camadas de ruído em direções opostas
  float gasA = hhFbm( vec2( cell.x * 1.6, h * 4.0 - uTime * 0.55 ) );
  float gasB = hhFbm( vec2( cell.x * 3.1 + 7.0, h * 7.0 - uTime * 0.95 ) );
  float gas = clamp( gasA * 0.65 + gasB * 0.55, 0.0, 1.0 );

  // cor: laranja profundo na base, âmbar no alto, borda quase branca
  vec3 col = mix( uToxicDeep, uToxicMid, smoothstep( 0.0, 0.75, h ) );
  col = mix( col, uToxicEdge, smoothstep( 0.55, 1.0, h ) * 0.65 );
  col += uToxicEdge * panelLine * 0.35;
  col += uToxicMid * gas * 0.30;

  // arestas laranja fortes: silhueta legível mesmo com névoa
  float rim = pow( vFresnel, 0.75 );
  col = mix( col, uToxicEdge, clamp( rim * 0.85 + panelLine * 0.15, 0.0, 1.0 ) );

  // topo e base: linha de luz
  float topLine = smoothstep( 0.985, 1.0, h );
  float baseLine = 1.0 - smoothstep( 0.0, 0.055, h );
  float lines = max( topLine, baseLine );

  // Alfa de base (tarefa 08): 0.10 aditivo não existia em tela; 0.20 normal tinge.
  float alpha = ( 0.20 + rim * 0.44 + panelLine * 0.12 ) * uIntensity;
  alpha += lines * 0.55;
  alpha *= 0.65 + 0.35 * uGas;

  gl_FragColor = vec4( col * ( 0.85 + gas * 0.4 ), clamp( alpha, 0.0, 0.92 ) );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const LINE_VERT = /* glsl */ `
uniform float uRadius;
uniform float uHeight;
uniform vec2 uCenter;
void main() {
  vec3 world = vec3( position.x * uRadius + uCenter.x, position.y * uHeight, position.z * uRadius + uCenter.y );
  gl_Position = projectionMatrix * viewMatrix * vec4( world, 1.0 );
}
`;

const LINE_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity;
void main() {
  gl_FragColor = vec4( uColor, uOpacity );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/** Prisma hexagonal unitário sem tampas: 6 lados × 1 segmento vertical. */
function makeUnitHexPrism(sides = 6, heightSegments = 1) {
  const positions = [];
  const normals = [];
  const indices = [];
  const step = (Math.PI * 2) / sides;
  for (let s = 0; s < sides; s++) {
    const a0 = s * step;
    const a1 = (s + 1) * step;
    const x0 = Math.cos(a0);
    const z0 = Math.sin(a0);
    const x1 = Math.cos(a1);
    const z1 = Math.sin(a1);
    const nx = Math.cos(a0 + step / 2);
    const nz = Math.sin(a0 + step / 2);
    for (let v = 0; v <= heightSegments; v++) {
      const t = v / heightSegments;
      positions.push(x0, t, z0, x1, t, z1);
      normals.push(nx, 0, nz, nx, 0, nz);
    }
    for (let v = 0; v < heightSegments; v++) {
      const b = s * (heightSegments + 1) * 2 + v * 2;
      indices.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setIndex(indices);
  return geo;
}

/**
 * @returns {{ group: THREE.Group, uniforms: object, update: Function, dispose: Function }}
 */
export function createDome({ radius = 60, height = 26, center = new THREE.Vector2(0, 0) } = {}) {
  const geometry = makeUnitHexPrism(6, 6);
  const uniforms = {
    uTime: { value: 0 },
    uRadius: { value: radius },
    uHeight: { value: height },
    uCenter: { value: center.clone ? center.clone() : new THREE.Vector2(center.x, center.z) },
    uIntensity: { value: 1 },
    uGas: { value: 0.2 },
    uToxicDeep: { value: new THREE.Color(PALETTE.toxicDeep) },
    uToxicMid: { value: new THREE.Color(PALETTE.toxicMid) },
    uToxicEdge: { value: new THREE.Color(PALETTE.toxicEdge) },
  };

  const material = new THREE.ShaderMaterial({
    name: 'hh-dome',
    uniforms,
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    // Tarefa 08: era AdditiveBlending. Aditivo sobre um chão de valor médio (~80)
    // soma quase nada — a cúpula media ZERO pixel com contribuição acima de 3 níveis
    // de luma no enquadramento de aceite, ou seja, a assinatura visual do jogo (a
    // parede tóxica) não existia na tela. Com blending normal e alfa de base ela
    // tinge o que está atrás sem apagar o cenário: lê como parede de gás.
    blending: THREE.NormalBlending,
    toneMapped: true,
  });

  const wall = new THREE.Mesh(geometry, material);
  wall.name = 'hh-dome-wall';
  wall.frustumCulled = false;
  wall.renderOrder = 20;

  // contorno de topo e base (linhas), a leitura mais forte de longe
  const lineGeo = new THREE.BufferGeometry();
  const pts = [];
  for (let i = 0; i < 6; i++) {
    const a0 = (i / 6) * Math.PI * 2;
    const a1 = ((i + 1) / 6) * Math.PI * 2;
    for (const y of [0, 1]) {
      pts.push(Math.cos(a0), y, Math.sin(a0), Math.cos(a1), y, Math.sin(a1));
    }
  }
  lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  const lineUniforms = {
    uRadius: uniforms.uRadius,
    uHeight: uniforms.uHeight,
    uCenter: uniforms.uCenter,
    uColor: { value: new THREE.Color(PALETTE.toxicEdge) },
    uOpacity: { value: 0.9 },
  };
  const lineMaterial = new THREE.ShaderMaterial({
    name: 'hh-dome-lines',
    uniforms: lineUniforms,
    vertexShader: LINE_VERT,
    fragmentShader: LINE_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: true,
  });
  const lines = new THREE.LineSegments(lineGeo, lineMaterial);
  lines.name = 'hh-dome-lines';
  lines.frustumCulled = false;
  lines.renderOrder = 21;

  const group = new THREE.Group();
  group.name = 'hh-dome';
  group.add(wall, lines);

  return {
    group,
    uniforms,
    lineUniforms,
    /** Raio em metros; nunca recria geometria. */
    setRadius(meters) {
      uniforms.uRadius.value = Math.max(0.001, meters);
      uniforms.uIntensity.value = THREE.MathUtils.lerp(0.55, 1.0, 1 - Math.min(meters / 60, 1));
      wall.visible = meters > 0.15;
      lines.visible = meters > 0.15;
    },
    setCenter(x, z) {
      uniforms.uCenter.value.set(x, z);
    },
    update(dt, { intensity = null, gas = null } = {}) {
      uniforms.uTime.value += dt;
      if (intensity !== null) uniforms.uIntensity.value = intensity;
      if (gas !== null) uniforms.uGas.value = gas;
    },
    dispose() {
      geometry.dispose();
      material.dispose();
      lineGeo.dispose();
      lineMaterial.dispose();
    },
  };
}
