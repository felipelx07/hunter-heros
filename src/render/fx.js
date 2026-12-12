/**
 * fx.js — partículas, anéis, telegrafia e números de dano.
 *
 * Contrato: createFx(scene) → { burst, ring, telegraph, update, dispose }.
 * Extras: number(pos, value, opts) para números de dano.
 *
 * Decisões:
 * - Partículas em gl.POINTS com animação 100% na GPU: cada partícula guarda
 *   origem/velocidade/nascimento/vida/cor; `update` só muda `uTime`. Nenhum
 *   buffer é reescrito por frame; spawn escreve só 1 partícula.
 * - Anéis e telegrafia são InstancedMesh únicos (1 draw call por família),
 *   com atributos de instância (start, vida, cor, raio) e animação no shader.
 * - Números de dano são um InstancedMesh de quads com dígitos desenhados por
 *   SDF no fragment shader: nenhuma textura, nenhum DOM, 1 draw call. DOM
 *   projetado exigiria câmera e ownership do HUD (04-hud); sprite com atlas de
 *   dígitos exigiria canvas e upload. Esta opção é a mais barata e a mais nítida.
 * - Pools fixos: nada é criado no update; `count` vai a 0 quando ocioso.
 */
import * as THREE from 'three';

export const PARTICLE_CAPACITY = 2048;
export const RING_CAPACITY = 64;
export const TELEGRAPH_CAPACITY = 32;
export const NUMBER_CAPACITY = 64;

/** RNG visual determinística (efeitos não podem variar entre replays). */
function makeRng(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Helpers puros (testáveis sem WebGL)
// ---------------------------------------------------------------------------

/** Índice circular do pool: o mais antigo é sobrescrito. */
export function poolIndex(cursor, capacity) {
  return ((cursor % capacity) + capacity) % capacity;
}

/** Dígitos de um número de dano, mais significativo primeiro. */
export function damageDigits(value) {
  const v = Math.max(0, Math.min(9999, Math.floor(Math.abs(value))));
  return String(v).split('').map((d) => Number(d));
}

/** Progresso 0..1 de um efeito com nascimento/vida. */
export function effectProgress(start, life, now) {
  if (!(life > 0)) return 1;
  return Math.max(0, Math.min(1, (now - start) / life));
}

/** Empacota até 4 dígitos em um float (para atributo de instância). */
export function packDigits(digits) {
  let packed = 0;
  const count = Math.min(4, digits.length);
  for (let i = 0; i < count; i++) {
    packed += digits[digits.length - 1 - i] * Math.pow(10, i);
  }
  return packed;
}

// ---------------------------------------------------------------------------
// Shaders
// ---------------------------------------------------------------------------

const PARTICLE_VERT = /* glsl */ `
uniform float uTime;
uniform float uPixelRatio;
attribute vec3 aOrigin;
attribute vec3 aVelocity;
attribute float aStart;
attribute float aLife;
attribute float aSize;
attribute vec3 aColor;
attribute float aDrag;

varying vec3 vColor;
varying float vAlpha;

void main() {
  float age = uTime - aStart;
  float t = age / max( aLife, 0.001 );
  if ( age < 0.0 || t > 1.0 ) {
    gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 );
    gl_PointSize = 0.0;
    vAlpha = 0.0;
    vColor = vec3( 0.0 );
    return;
  }

  float dragFactor = exp( -aDrag * age );
  vec3 pos = aOrigin + aVelocity * ( ( 1.0 - dragFactor ) / max( aDrag, 0.001 ) );
  pos.y -= 4.2 * age * age * 0.5;

  vec4 mv = modelViewMatrix * vec4( pos, 1.0 );
  gl_Position = projectionMatrix * mv;
  float sizeScale = mix( 1.0, 0.35, t );
  gl_PointSize = aSize * sizeScale * uPixelRatio * ( 320.0 / max( -mv.z, 1.0 ) );

  vAlpha = pow( 1.0 - t, 1.8 );
  vColor = aColor;
}
`;

const PARTICLE_FRAG = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;

void main() {
  vec2 uv = gl_PointCoord - 0.5;
  float d = length( uv );
  if ( d > 0.5 ) discard;
  float soft = smoothstep( 0.5, 0.05, d );
  // núcleo quente
  float core = smoothstep( 0.30, 0.0, d );
  vec3 col = mix( vColor, vec3( 1.0, 0.92, 0.78 ), core * 0.55 );
  gl_FragColor = vec4( col * ( 0.7 + core ), soft * vAlpha );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const RING_VERT = /* glsl */ `
uniform float uTime;
attribute float aStart;
attribute float aLife;
attribute float aRadius;
attribute vec3 aColor;

varying vec3 vColor;
varying float vAlpha;
varying float vT;

void main() {
  float age = uTime - aStart;
  float t = age / max( aLife, 0.001 );
  vT = clamp( t, 0.0, 1.0 );
  vColor = aColor;
  vAlpha = ( age < 0.0 || t > 1.0 ) ? 0.0 : pow( 1.0 - t, 1.6 );

  float scale = aRadius * mix( 0.18, 1.0, 1.0 - pow( 1.0 - clamp( t, 0.0, 1.0 ), 2.2 ) );
  vec4 local = instanceMatrix * vec4( position * scale, 1.0 );
  gl_Position = projectionMatrix * modelViewMatrix * local;
}
`;

const RING_FRAG = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;
varying float vT;

void main() {
  gl_FragColor = vec4( vColor * ( 1.4 - vT * 0.4 ), vAlpha );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const TELEGRAPH_VERT = /* glsl */ `
uniform float uTime;
attribute float aStart;
attribute float aLife;
attribute float aRadius;
attribute vec3 aColor;

varying vec2 vLocal;
varying vec3 vColor;
varying float vProgress;
varying float vAlpha;

void main() {
  float age = uTime - aStart;
  float t = age / max( aLife, 0.001 );
  vProgress = clamp( t, 0.0, 1.0 );
  vAlpha = ( age < 0.0 || t > 1.0 ) ? 0.0 : 1.0;
  vColor = aColor;
  // depois do rotateX(-90°), o "y" do plano vive em position.z
  vLocal = vec2( position.x, position.z );

  vec4 local = instanceMatrix * vec4( position * aRadius, 1.0 );
  gl_Position = projectionMatrix * modelViewMatrix * local;
}
`;

const TELEGRAPH_FRAG = /* glsl */ `
varying vec2 vLocal;
varying vec3 vColor;
varying float vProgress;
varying float vAlpha;

void main() {
  float d = length( vLocal );
  if ( d > 1.0 ) discard;

  // borda do círculo de aviso
  float outline = smoothstep( 0.88, 0.96, d ) * ( 1.0 - smoothstep( 0.96, 1.0, d ) );

  // preenchimento que cresce do centro (leitura do tempo até o dano)
  float fill = step( d, vProgress );
  float fillFade = 0.10 + 0.16 * ( 1.0 - vProgress );

  // pulso nas bordas para chamar atenção sem poluir
  float pulse = 0.75 + 0.25 * sin( vProgress * 42.0 );

  vec3 col = mix( vColor, vec3( 1.0, 0.95, 0.85 ), outline );
  float alpha = ( outline * 0.9 + fill * fillFade ) * ( 0.55 + 0.45 * ( 1.0 - vProgress ) ) * pulse;
  gl_FragColor = vec4( col, alpha * vAlpha );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const NUMBER_VERT = /* glsl */ `
uniform float uTime;
uniform float uPixelRatio;
attribute float aStart;
attribute float aLife;
attribute float aValue;
attribute vec3 aColor;
attribute float aRise;

varying vec3 vColor;
varying float vAlpha;
varying float vValue;
varying float vProgress;

void main() {
  float age = uTime - aStart;
  float t = age / max( aLife, 0.001 );
  vProgress = clamp( t, 0.0, 1.0 );
  vAlpha = ( age < 0.0 || t > 1.0 ) ? 0.0 : 1.0 - smoothstep( 0.65, 1.0, t );
  vColor = aColor;
  vValue = aValue;

  // billboard em espaço de visão
  vec4 mvCenter = modelViewMatrix * instanceMatrix * vec4( 0.0, 0.0, 0.0, 1.0 );
  mvCenter.y += aRise * pow( t, 0.6 );
  float digits = max( 1.0, floor( log( max( aValue, 1.0 ) ) / log( 10.0 ) ) + 1.0 );
  float width = digits * 0.34;
  vec2 quad = vec2( position.x * width, position.y * 0.50 );
  mvCenter.xy += quad;

  gl_Position = projectionMatrix * mvCenter;
}
`;

const NUMBER_FRAG_REAL = /* glsl */ `
uniform float uOpacity;
varying vec3 vColor;
varying float vAlpha;
varying float vValue;
varying float vProgress;
varying vec2 vUv;

float sdBox( vec2 p, vec2 b, float r ) {
  vec2 d = abs( p ) - b + r;
  return length( max( d, 0.0 ) ) + min( max( d.x, d.y ), 0.0 ) - r;
}

float digitSDF( int digit, vec2 uv ) {
  float seg = 1e5;
  float w = 0.085;
  float h = 0.11;

  int masks[10];
  masks[0] = 63;  masks[1] = 6;   masks[2] = 91;  masks[3] = 79;  masks[4] = 102;
  masks[5] = 109; masks[6] = 125; masks[7] = 7;   masks[8] = 127; masks[9] = 111;
  int mask = masks[ digit ];

  vec2 p = uv - 0.5;
  if ( ( mask & 1 ) != 0 ) seg = min( seg, sdBox( p - vec2( 0.0, 0.36 ), vec2( 0.26, h ), 0.05 ) );
  if ( ( mask & 2 ) != 0 ) seg = min( seg, sdBox( p - vec2( 0.26, 0.18 ), vec2( w, 0.20 ), 0.05 ) );
  if ( ( mask & 4 ) != 0 ) seg = min( seg, sdBox( p - vec2( 0.26, -0.18 ), vec2( w, 0.20 ), 0.05 ) );
  if ( ( mask & 8 ) != 0 ) seg = min( seg, sdBox( p - vec2( 0.0, -0.36 ), vec2( 0.26, h ), 0.05 ) );
  if ( ( mask & 16 ) != 0 ) seg = min( seg, sdBox( p - vec2( -0.26, -0.18 ), vec2( w, 0.20 ), 0.05 ) );
  if ( ( mask & 32 ) != 0 ) seg = min( seg, sdBox( p - vec2( -0.26, 0.18 ), vec2( w, 0.20 ), 0.05 ) );
  if ( ( mask & 64 ) != 0 ) seg = min( seg, sdBox( p, vec2( 0.24, h ), 0.05 ) );

  return seg;
}

int extractDigit( int value, int place, int totalDigits ) {
  int divisor = 1;
  for ( int i = 0; i < 4; i ++ ) {
    if ( i >= place ) break;
    divisor *= 10;
  }
  return ( value / divisor ) % 10;
}

void main() {
  int value = int( vValue + 0.5 );
  int digits = 1;
  if ( value >= 1000 ) digits = 4;
  else if ( value >= 100 ) digits = 3;
  else if ( value >= 10 ) digits = 2;

  // fatiar o quad em "digits" colunas
  float colF = vUv.x * float( digits );
  int index = int( floor( colF ) );
  float localX = fract( colF );

  // espaço extra entre dígitos
  localX = ( localX - 0.08 ) / 0.84;
  int digitIndex = digits - 1 - index; // mais significativo à esquerda
  int d = extractDigit( value, digitIndex, digits );

  float sdf = ( localX < 0.0 || localX > 1.0 ) ? 1e5 : digitSDF( d, vec2( localX, vUv.y ) );

  float fill = 1.0 - smoothstep( 0.0, 0.035, sdf );
  float outline = 1.0 - smoothstep( 0.035, 0.075, sdf );

  vec3 ink = vec3( 0.06, 0.045, 0.03 );
  vec3 col = mix( ink, vColor, fill );
  float alpha = ( outline * 0.85 + fill ) * vAlpha * uOpacity;

  if ( alpha < 0.01 ) discard;
  gl_FragColor = vec4( col, clamp( alpha, 0.0, 1.0 ) );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// ---------------------------------------------------------------------------
// createFx
// ---------------------------------------------------------------------------

/**
 * @param {THREE.Scene} scene
 */
export function createFx(scene) {
  const group = new THREE.Group();
  group.name = 'hh-fx';
  scene?.add?.(group);

  let time = 0;
  let pixelRatio = 1;
  const fxRng = makeRng(0x51f15e);
  const color = new THREE.Color();
  const matrix = new THREE.Matrix4();
  const position = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scale = new THREE.Vector3(1, 1, 1);

  // ---- partículas ----
  const particleGeo = new THREE.BufferGeometry();
  const pOrigin = new Float32Array(PARTICLE_CAPACITY * 3);
  const pVelocity = new Float32Array(PARTICLE_CAPACITY * 3);
  const pStart = new Float32Array(PARTICLE_CAPACITY).fill(-9999);
  const pLife = new Float32Array(PARTICLE_CAPACITY).fill(0.001);
  const pSize = new Float32Array(PARTICLE_CAPACITY).fill(0.1);
  const pColor = new Float32Array(PARTICLE_CAPACITY * 3).fill(1);
  const pDrag = new Float32Array(PARTICLE_CAPACITY).fill(1);
  particleGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(PARTICLE_CAPACITY * 3), 3));
  particleGeo.setAttribute('aOrigin', new THREE.BufferAttribute(pOrigin, 3));
  particleGeo.setAttribute('aVelocity', new THREE.BufferAttribute(pVelocity, 3));
  particleGeo.setAttribute('aStart', new THREE.BufferAttribute(pStart, 1));
  particleGeo.setAttribute('aLife', new THREE.BufferAttribute(pLife, 1));
  particleGeo.setAttribute('aSize', new THREE.BufferAttribute(pSize, 1));
  particleGeo.setAttribute('aColor', new THREE.BufferAttribute(pColor, 3));
  particleGeo.setAttribute('aDrag', new THREE.BufferAttribute(pDrag, 1));
  particleGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 400);

  const particleMaterial = new THREE.ShaderMaterial({
    name: 'hh-fx-particles',
    uniforms: {
      uTime: { value: 0 },
      uPixelRatio: { value: 1 },
    },
    vertexShader: PARTICLE_VERT,
    fragmentShader: PARTICLE_FRAG,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
  });
  const particles = new THREE.Points(particleGeo, particleMaterial);
  particles.name = 'hh-fx-particles';
  particles.frustumCulled = false;
  group.add(particles);
  let pCursor = 0;

  // ---- anéis ----
  const ringGeo = new THREE.RingGeometry(0.82, 1, 40);
  ringGeo.rotateX(-Math.PI / 2);
  const ringStart = new Float32Array(RING_CAPACITY).fill(-9999);
  const ringLife = new Float32Array(RING_CAPACITY).fill(0.001);
  const ringRadius = new Float32Array(RING_CAPACITY).fill(1);
  const ringColor = new Float32Array(RING_CAPACITY * 3).fill(1);
  ringGeo.setAttribute('aStart', new THREE.InstancedBufferAttribute(ringStart, 1));
  ringGeo.setAttribute('aLife', new THREE.InstancedBufferAttribute(ringLife, 1));
  ringGeo.setAttribute('aRadius', new THREE.InstancedBufferAttribute(ringRadius, 1));
  ringGeo.setAttribute('aColor', new THREE.InstancedBufferAttribute(ringColor, 3));

  const ringMaterial = new THREE.ShaderMaterial({
    name: 'hh-fx-rings',
    uniforms: { uTime: { value: 0 } },
    vertexShader: RING_VERT,
    fragmentShader: RING_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
  });
  const rings = new THREE.InstancedMesh(ringGeo, ringMaterial, RING_CAPACITY);
  rings.name = 'hh-fx-rings';
  rings.frustumCulled = false;
  rings.count = 0;
  rings.instanceMatrix.setUsage(THREE.StaticDrawUsage);
  group.add(rings);
  let ringCursor = 0;

  // ---- telegrafia ----
  const telegraphGeo = new THREE.PlaneGeometry(2, 2);
  telegraphGeo.rotateX(-Math.PI / 2);
  const tStart = new Float32Array(TELEGRAPH_CAPACITY).fill(-9999);
  const tLife = new Float32Array(TELEGRAPH_CAPACITY).fill(0.001);
  const tRadius = new Float32Array(TELEGRAPH_CAPACITY).fill(1);
  const tColor = new Float32Array(TELEGRAPH_CAPACITY * 3).fill(1);
  telegraphGeo.setAttribute('aStart', new THREE.InstancedBufferAttribute(tStart, 1));
  telegraphGeo.setAttribute('aLife', new THREE.InstancedBufferAttribute(tLife, 1));
  telegraphGeo.setAttribute('aRadius', new THREE.InstancedBufferAttribute(tRadius, 1));
  telegraphGeo.setAttribute('aColor', new THREE.InstancedBufferAttribute(tColor, 3));

  const telegraphMaterial = new THREE.ShaderMaterial({
    name: 'hh-fx-telegraph',
    uniforms: { uTime: { value: 0 } },
    vertexShader: TELEGRAPH_VERT,
    fragmentShader: TELEGRAPH_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
  });
  const telegraphs = new THREE.InstancedMesh(telegraphGeo, telegraphMaterial, TELEGRAPH_CAPACITY);
  telegraphs.name = 'hh-fx-telegraphs';
  telegraphs.frustumCulled = false;
  telegraphs.count = 0;
  group.add(telegraphs);
  let telegraphCursor = 0;

  // ---- números de dano ----
  const numberGeo = new THREE.PlaneGeometry(1, 1);
  const nStart = new Float32Array(NUMBER_CAPACITY).fill(-9999);
  const nLife = new Float32Array(NUMBER_CAPACITY).fill(0.001);
  const nValue = new Float32Array(NUMBER_CAPACITY).fill(0);
  const nColor = new Float32Array(NUMBER_CAPACITY * 3).fill(1);
  const nRise = new Float32Array(NUMBER_CAPACITY).fill(1.2);
  numberGeo.setAttribute('aStart', new THREE.InstancedBufferAttribute(nStart, 1));
  numberGeo.setAttribute('aLife', new THREE.InstancedBufferAttribute(nLife, 1));
  numberGeo.setAttribute('aValue', new THREE.InstancedBufferAttribute(nValue, 1));
  numberGeo.setAttribute('aColor', new THREE.InstancedBufferAttribute(nColor, 3));
  numberGeo.setAttribute('aRise', new THREE.InstancedBufferAttribute(nRise, 1));

  const numberMaterial = new THREE.ShaderMaterial({
    name: 'hh-fx-numbers',
    uniforms: {
      uTime: { value: 0 },
      uPixelRatio: { value: 1 },
      uOpacity: { value: 1 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      ${NUMBER_VERT.replace('void main()', 'void main()')}
    `,
    fragmentShader: /* glsl */ `
      ${NUMBER_FRAG_REAL}
    `,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
  });
  // o vertex shader dos números precisa repassar a UV do quad
  numberMaterial.vertexShader = numberMaterial.vertexShader.replace(
    'void main() {',
    'void main() {\n  vUv = uv;'
  );

  const numbers = new THREE.InstancedMesh(numberGeo, numberMaterial, NUMBER_CAPACITY);
  numbers.name = 'hh-fx-numbers';
  numbers.frustumCulled = false;
  numbers.count = 0;
  group.add(numbers);
  let numberCursor = 0;

  // ---- API ----

  function spawnParticle(x, y, z, vx, vy, vz, start, life, size, hexColor, drag) {
    const i = poolIndex(pCursor, PARTICLE_CAPACITY);
    pCursor = (pCursor + 1) % PARTICLE_CAPACITY;
    pOrigin[i * 3] = x;
    pOrigin[i * 3 + 1] = y;
    pOrigin[i * 3 + 2] = z;
    pVelocity[i * 3] = vx;
    pVelocity[i * 3 + 1] = vy;
    pVelocity[i * 3 + 2] = vz;
    pStart[i] = start;
    pLife[i] = life;
    pSize[i] = size;
    pColor[i * 3] = ((hexColor >> 16) & 255) / 255;
    pColor[i * 3 + 1] = ((hexColor >> 8) & 255) / 255;
    pColor[i * 3 + 2] = (hexColor & 255) / 255;
    pDrag[i] = drag;
    particleGeo.attributes.aStart.needsUpdate = true;
  }

  /**
   * Explosão de partículas. `opts`: {count, speed, spread, life, size, up, color}
   */
  function burst(pos, colorHex = 0xff7a1e, opts = {}) {
    const count = Math.max(1, Math.min(96, opts.count ?? 22));
    const speed = opts.speed ?? 3.2;
    const life = opts.life ?? 0.75;
    const size = opts.size ?? 0.14;
    const up = opts.up ?? 1.2;
    const y = opts.y ?? 0.9;
    const rng = opts.rng ?? fxRng;
    for (let i = 0; i < count; i++) {
      const a = rng() * Math.PI * 2;
      const p = Math.acos(1 - 2 * rng());
      const v = speed * (0.55 + rng() * 0.45);
      spawnParticle(
        pos.x + (rng() - 0.5) * 0.25,
        y + (rng() - 0.5) * 0.2,
        pos.z + (rng() - 0.5) * 0.25,
        Math.cos(a) * Math.sin(p) * v,
        Math.cos(p) * v * 0.6 + up,
        Math.sin(a) * Math.sin(p) * v,
        time,
        life * (0.75 + rng() * 0.5),
        size * (0.7 + rng() * 0.7),
        colorHex,
        2.2
      );
    }
  }

  /** Anel de impacto expandindo no plano. */
  function ring(pos, radius = 1.2, colorHex = 0xffb066) {
    const i = poolIndex(ringCursor, RING_CAPACITY);
    ringCursor = (ringCursor + 1) % RING_CAPACITY;
    ringStart[i] = time;
    ringLife[i] = 0.45;
    ringRadius[i] = Math.max(0.1, radius);
    ringGeo.attributes.aColor.setXYZ(i, ((colorHex >> 16) & 255) / 255, ((colorHex >> 8) & 255) / 255, (colorHex & 255) / 255);
    ringGeo.attributes.aStart.needsUpdate = true;
    ringGeo.attributes.aLife.needsUpdate = true;
    ringGeo.attributes.aRadius.needsUpdate = true;
    rings.count = Math.min(RING_CAPACITY, Math.max(rings.count, i + 1));
    position.set(pos.x, 0.08, pos.z);
    quat.identity();
    scale.set(1, 1, 1);
    matrix.compose(position, quat, scale);
    rings.setMatrixAt(i, matrix);
    rings.instanceMatrix.needsUpdate = true;
  }

  /** Aviso circular no chão antes do dano. */
  function telegraph(pos, radius = 3, seconds = 0.6, colorHex = 0xff5a1e) {
    const i = poolIndex(telegraphCursor, TELEGRAPH_CAPACITY);
    telegraphCursor = (telegraphCursor + 1) % TELEGRAPH_CAPACITY;
    tStart[i] = time;
    tLife[i] = Math.max(0.05, seconds);
    tRadius[i] = Math.max(0.1, radius);
    tColor[i * 3] = ((colorHex >> 16) & 255) / 255;
    tColor[i * 3 + 1] = ((colorHex >> 8) & 255) / 255;
    tColor[i * 3 + 2] = (colorHex & 255) / 255;
    telegraphGeo.attributes.aStart.needsUpdate = true;
    telegraphGeo.attributes.aLife.needsUpdate = true;
    telegraphGeo.attributes.aRadius.needsUpdate = true;
    telegraphGeo.attributes.aColor.needsUpdate = true;
    telegraphs.count = Math.min(TELEGRAPH_CAPACITY, Math.max(telegraphs.count, i + 1));
    position.set(pos.x, 0.06, pos.z);
    quat.identity();
    scale.set(1, 1, 1);
    matrix.compose(position, quat, scale);
    telegraphs.setMatrixAt(i, matrix);
    telegraphs.instanceMatrix.needsUpdate = true;
  }

  /** Número de dano flutuante (sprite GPU, sem DOM e sem textura). */
  function number(pos, value, opts = {}) {
    const i = poolIndex(numberCursor, NUMBER_CAPACITY);
    numberCursor = (numberCursor + 1) % NUMBER_CAPACITY;
    const digits = damageDigits(value);
    const colorHex = opts.color ?? 0xfff0d0;
    nStart[i] = time;
    nLife[i] = opts.life ?? 0.9;
    nValue[i] = packDigits(digits);
    nColor[i * 3] = ((colorHex >> 16) & 255) / 255;
    nColor[i * 3 + 1] = ((colorHex >> 8) & 255) / 255;
    nColor[i * 3 + 2] = (colorHex & 255) / 255;
    nRise[i] = opts.rise ?? 1.2;
    numberGeo.attributes.aStart.needsUpdate = true;
    numberGeo.attributes.aLife.needsUpdate = true;
    numberGeo.attributes.aValue.needsUpdate = true;
    numberGeo.attributes.aColor.needsUpdate = true;
    numberGeo.attributes.aRise.needsUpdate = true;
    numbers.count = Math.min(NUMBER_CAPACITY, Math.max(numbers.count, i + 1));
    position.set(pos.x, (opts.y ?? 1.9) + (pos.y ?? 0), pos.z);
    quat.identity();
    scale.set(1, 1, 1);
    matrix.compose(position, quat, scale);
    numbers.setMatrixAt(i, matrix);
    numbers.instanceMatrix.needsUpdate = true;
  }

  function update(dt) {
    time += Math.min(0.1, Math.max(0, dt ?? 0));
    particleMaterial.uniforms.uTime.value = time;
    ringMaterial.uniforms.uTime.value = time;
    telegraphMaterial.uniforms.uTime.value = time;
    numberMaterial.uniforms.uTime.value = time;

    // descarta instâncias expiradas do fim do pool (count desce sem realocar)
    trimCount(rings, ringStart, ringLife, RING_CAPACITY);
    trimCount(telegraphs, tStart, tLife, TELEGRAPH_CAPACITY);
    trimCount(numbers, nStart, nLife, NUMBER_CAPACITY);
  }

  function trimCount(mesh, starts, lives, capacity) {
    let end = mesh.count;
    while (end > 0) {
      const i = end - 1;
      if (time - starts[i] <= lives[i]) break;
      end--;
    }
    mesh.count = end;
  }

  function setPixelRatio(ratio) {
    pixelRatio = ratio || 1;
    particleMaterial.uniforms.uPixelRatio.value = pixelRatio;
    numberMaterial.uniforms.uPixelRatio.value = pixelRatio;
  }

  function dispose() {
    scene?.remove?.(group);
    particleGeo.dispose();
    particleMaterial.dispose();
    ringGeo.dispose();
    ringMaterial.dispose();
    telegraphGeo.dispose();
    telegraphMaterial.dispose();
    numberGeo.dispose();
    numberMaterial.dispose();
  }

  return {
    burst,
    ring,
    telegraph,
    number,
    update,
    dispose,
    setPixelRatio,
    group,
    get time() {
      return time;
    },
    // para debug/medição
    _counts: () => ({
      particles: pCursor > 0 ? PARTICLE_CAPACITY : 0,
      rings: rings.count,
      telegraphs: telegraphs.count,
      numbers: numbers.count,
    }),
  };
}
