/**
 * scene.js — renderer, câmera em terceira pessoa, luzes e resize.
 *
 * Único módulo de render que o 01-core possui. Não conhece regra de jogo:
 * lê `state` só para achar o tributo que a câmera segue.
 */
import * as THREE from 'three';
import { CAMERA, MATCH, BUDGET } from '../core/params.js';
import { QUALITY } from './shaders/quality.js';

const DEG = Math.PI / 180;
const CHEST_HEIGHT = 1.4;      // altura visual do ponto de mira (não é gameplay)
const MIN_CAM_HEIGHT = 1.5;    // a câmera nunca raspa no chão
const MANUAL_HOLD_SECONDS = 2.5;

/** Plano do chão (y=0) reutilizado pela mira. */
const GROUND_PLANE = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

/**
 * Câmera orbital atrás do campeão.
 * Distância 10 (7–14) e pitch 35° vêm de CAMERA; `height` é o piso de altura
 * da câmera acima do pivô, para ela não colar no chão no zoom mínimo.
 */
function createCameraRig(camera) {
  const pos = new THREE.Vector3(0, CAMERA.height, CAMERA.distance);
  const look = new THREE.Vector3(0, CHEST_HEIGHT, 0);
  const desired = new THREE.Vector3();
  const focus = new THREE.Vector3();
  const state = {
    targetId: null,
    distance: CAMERA.distance,
    pitch: CAMERA.pitchDeg * DEG,
    yawOffset: 0,
    manualTimer: 0,
    initialized: false,
    dragging: false,
  };

  function actorFor(game) {
    if (!game) return null;
    const id = state.targetId ?? game.playerId;
    return game.actors.find((a) => a.id === id && a.kind === 'tribute') ?? null;
  }

  function update(game, dt) {
    const actor = actorFor(game);
    if (!actor) return;
    const step = Math.max(0, Math.min(dt, 0.1));

    const baseYaw = actor.yaw ?? 0;
    state.manualTimer = Math.max(0, state.manualTimer - step);
    if (state.manualTimer <= 0) {
      // Sem rotação manual, a câmera se alinha ao movimento (docs/18).
      state.yawOffset *= Math.max(0, 1 - step * 1.5);
    }
    const yaw = baseYaw + state.yawOffset;

    // Antecipação de CAMERA.lookAhead na direção do movimento.
    const moving = actor.moveTo || (actor.path && actor.path.length > 0);
    const ahead = moving ? CAMERA.lookAhead : 0;
    focus.set(
      actor.pos.x + Math.sin(baseYaw) * ahead,
      CHEST_HEIGHT,
      actor.pos.z + Math.cos(baseYaw) * ahead,
    );

    const horizontal = Math.cos(state.pitch) * state.distance;
    const vertical = Math.max(CAMERA.height, Math.sin(state.pitch) * state.distance);
    desired.set(
      focus.x - Math.sin(yaw) * horizontal,
      vertical,
      focus.z - Math.cos(yaw) * horizontal,
    );
    desired.y = Math.max(MIN_CAM_HEIGHT, desired.y);

    if (!state.initialized) {
      pos.copy(desired);
      look.copy(focus);
      state.initialized = true;
    } else {
      const k = 1 - Math.exp(-CAMERA.followLerp * step);
      pos.lerp(desired, k);
      look.lerp(focus, Math.min(1, k * 1.6));
    }

    camera.position.copy(pos);
    camera.lookAt(look);
  }

  return {
    update,
    setTarget(id) {
      state.targetId = id;
      state.initialized = false;
    },
    /** Roda a câmera com o botão do meio arrastado. */
    orbit(dx, dy) {
      state.yawOffset -= dx * 0.005;
      state.pitch = THREE.MathUtils.clamp(
        state.pitch + dy * 0.003,
        CAMERA.pitchRange[0] * DEG,
        CAMERA.pitchRange[1] * DEG,
      );
      state.manualTimer = MANUAL_HOLD_SECONDS;
    },
    /** Zoom da roda: multiplicativo, dentro de CAMERA.distanceRange. */
    zoom(wheelDelta) {
      const dir = Math.sign(wheelDelta);
      state.distance = THREE.MathUtils.clamp(
        state.distance * (1 + dir * CAMERA.zoomStep),
        CAMERA.distanceRange[0],
        CAMERA.distanceRange[1],
      );
      return state.distance;
    },
    get distance() {
      return state.distance;
    },
    get pitch() {
      return state.pitch;
    },
    setDragging(on) {
      state.dragging = on;
    },
  };
}

/**
 * Grade de cor + atmosfera (tarefa 05) — SEM passe extra.
 *
 * Primeira versão: render em RT + quad de tela cheia. Medido por CDP nesta máquina
 * (bench de 60 frames com readPixels): 9,9 ms direto → 14,3 ms com o passe, ou seja
 * **+4,4 ms/frame**, acima da regra de 2 ms da tarefa. O custo não era o FXAA (0,5 ms),
 * era o próprio RT de 1080p.
 *
 * Solução: o grade entra no chunk de tone mapping do three (`ShaderChunk`), que TODO
 * material iluminado já inclui — contraste, dessaturação e split-tone passam a custar
 * ~0,1 ms e nenhum draw call. A vinheta de tela cheia e o "haze" do fundo ficam de fora
 * (precisariam de posição de tela); a vinheta foi substituída pela queda de valor do
 * chão por raio (shaders/ground.js).
 *
 * Custo: os ShaderMaterials do mundo (céu, água, cúpula, feixe) TAMBÉM incluem o chunk
 * `tonemapping_fragment` — e o three injeta `tonemapping_pars_fragment` no prefixo de
 * qualquer material com `toneMapped`, então eles recebem o grade igual ao resto.
 * (O comentário antigo dizia o contrário; a tarefa 08 provou por interceptação de
 * `gl.shaderSource`: 186 de 186 programas de fragmento trazem `hhGradeColor` e
 * `#define TONE_MAPPING`. Ver `harness/reports/08-art2.md`.) O que separava céu, água
 * e cúpula do resto era a PALETA, não o passe — e foi ela que a 08 unificou.
 */
let gradeInstalled = false;

export function installColorGrade() {
  if (gradeInstalled) return;   // o chunk é global: instalar duas vezes duplicaria a função
  gradeInstalled = true;
  const pars = /* glsl */ `
vec3 hhLinearToSrgb( vec3 c ) {
  c = clamp( c, 0.0, 1.0 );
  return mix( c * 12.92, 1.055 * pow( c, vec3( 1.0 / 2.4 ) ) - 0.055, step( 0.0031308, c ) );
}
vec3 hhSrgbToLinear( vec3 c ) {
  c = clamp( c, 0.0, 1.0 );
  return mix( c / 12.92, pow( ( c + 0.055 ) / 1.055, vec3( 2.4 ) ), step( 0.04045, c ) );
}
vec3 hhGradeColor( vec3 c ) {
  // O grade é perceptual: o contraste tem de ser aplicado no espaço de tela, não em luz
  // linear (a mediana da cena é ~0,06 linear; contraste em torno de 0.18 esmaga tudo).
  vec3 s = hhLinearToSrgb( c );

  s = ( s - 0.5 ) * 1.14 + 0.5;

  float l = dot( s, vec3( 0.2126, 0.7152, 0.0722 ) );
  s = mix( vec3( l ), s, 1.02 );

  // split-tone: altas quentes (âmbar), sombras frias (azul-petróleo)
  const float k = 0.50;
  s += k * vec3( 0.020, 0.008, -0.014 ) * smoothstep( 0.35, 0.95, l );
  s += k * vec3( -0.010, 0.000, 0.014 ) * ( 1.0 - smoothstep( 0.05, 0.45, l ) );

  return hhSrgbToLinear( clamp( s, 0.0, 1.0 ) );
}
`;
  THREE.ShaderChunk.tonemapping_pars_fragment = pars + THREE.ShaderChunk.tonemapping_pars_fragment;
  THREE.ShaderChunk.tonemapping_fragment = /* glsl */ `
#if defined( TONE_MAPPING )
  gl_FragColor.rgb = toneMapping( gl_FragColor.rgb );
#endif
  gl_FragColor.rgb = hhGradeColor( gl_FragColor.rgb );
`;
}

/** Cartão aditivo que finge o bloom do sol (billboard, 2 triângulos, sem RT). */
function createSunGlow() {
  const material = new THREE.ShaderMaterial({
    name: 'hh-sun-glow',
    uniforms: {
      uColor: { value: new THREE.Color(0xffd7a3) },
      uIntensity: { value: 0.62 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      uniform vec3 uColor;
      uniform float uIntensity;
      void main() {
        float d = length( vUv * 2.0 - 1.0 );
        float a = pow( clamp( 1.0 - d, 0.0, 1.0 ), 2.6 ) * uIntensity;
        gl_FragColor = vec4( uColor * a, a );
      }
    `,
    blending: THREE.AdditiveBlending,
    transparent: false,
    depthWrite: false,
    depthTest: true,
    toneMapped: false,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
  mesh.name = 'hh-sun-glow';
  mesh.scale.setScalar(150);
  mesh.frustumCulled = false;
  mesh.renderOrder = -1;   // antes do mundo: o cenário cobre o que estiver na frente
  return { mesh, material };
}

export function createScene(canvas) {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance',
    alpha: false,
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(BUDGET.resolution[0], BUDGET.resolution[1], false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  // Exposição acima de 1.0 + contraste no grade (tarefa 05): "cores lavadas" era o
  // ACES em 1.05 sobre uma paleta já dessaturada. A tarefa 07 subiu para 1.40 — mas
  // o valor principal veio do albedo do chão, não daqui (exposição sozinha em 2.0
  // dava 51,6 de luminância; ver 07-art-fix.md). O perfil baixo volta a 1.05.
  renderer.toneMappingExposure = QUALITY.post ? 1.30 : 1.05;
  renderer.shadowMap.enabled = QUALITY.shadows;
  // PCFSoftShadowMap foi removido do three 0.187 (só PCF/VSM existem)
  renderer.shadowMap.type = THREE.PCFShadowMap;

  // Grade de cor no tone mapping (zero passe). Perfil baixo mantém o ACES puro.
  if (QUALITY.post) installColorGrade();

  const scene = new THREE.Scene();
  // Fundo/atmosfera: haze quente de fim de tarde (PALETTE.skyHorizon) em vez do azul
  // noturno, para o fundo dessaturar na direção do céu em vez de virar silhueta preta.
  // Tarefa 08: era 0x6f5a44 (matiz 30°, ferrugem). É a cor que cobre TODO o fundo do
  // quadro (a névoa a 55–260 m) — e era o maior desalinhamento de matiz da cena
  // contra o chão (81°). 0x686141 tem matiz ~50°: o fundo passa a ser a mesma
  // família ocre-oliva do piso, sem perder a poeira quente.
  const HAZE = 0x686141;
  scene.background = new THREE.Color(0x0b1220);
  scene.fog = new THREE.Fog(HAZE, 55, 260);

  const camera = new THREE.PerspectiveCamera(
    CAMERA.fov,
    BUDGET.resolution[0] / BUDGET.resolution[1],
    CAMERA.near,
    CAMERA.far,
  );
  camera.position.set(0, CAMERA.height + 4, 12);

  // Céu frio + sol âmbar: o contraste quente/frio vem daqui, não de mais post.
  // Tarefa 07: o hemisfério subiu (0,85 → 1,28) e o chão dele ficou terroso e mais
  // claro (0x3a2f23) — era o que faltava para o terreno lido em valor médio.
  // Rodada 13 (decisão 0028, vegetação em 20k): a cena ficou densa e clara demais —
  // luminância central 96,8 com p95 123, ou seja "lavada". O conserto é razão, não brilho
  // bruto: sol 2,05 → 2,85 e hemisfério 1,40 → 1,05 abrem a faixa tonal (key/fill maior),
  // e a exposição desce para 1,30 para o meio continuar entre 75 e 110.
  const hemi = new THREE.HemisphereLight(0xa9c6e0, 0x3a2f23, QUALITY.post ? 1.05 : 0.95);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(0xffe8d2, 2.85);
  sun.position.set(45, 70, 30);
  sun.castShadow = QUALITY.shadows;
  sun.shadow.mapSize.set(QUALITY.shadowMapSize, QUALITY.shadowMapSize);
  // O shadow map cobre ±40 m (o que a câmera de terceira pessoa lê de fato) em vez de
  // ±70: mesma resolução por metro com um mapa 2× menor no perfil baixo.
  sun.shadow.camera.left = -34;
  sun.shadow.camera.right = 34;
  sun.shadow.camera.top = 34;
  sun.shadow.camera.bottom = -34;
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 220;
  // Sem isto a câmera de sombra continua com a projeção padrão do three (±5 m): o shadow
  // map era desenhado e quase nada caía dentro dele. Era a razão real de "sem sombra".
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias = -0.0006;
  sun.shadow.normalBias = 0.02;
  scene.add(sun);
  scene.add(sun.target);

  // "Bloom" barato (tarefa 05): o sol do céu é um halo procedural no shader da cúpula
  // celeste e um cartão aditivo aqui. Um passe de bloom de verdade custaria dois RTs a
  // mais; o cartão custa 2 triângulos e só aparece olhando na direção do sol.
  const sunGlow = QUALITY.post ? createSunGlow() : null;
  if (sunGlow) {
    sunGlow.mesh.position.set(-0.55, 0.22, -0.42).normalize().multiplyScalar(300);
    scene.add(sunGlow.mesh);
  }

  const rig = createCameraRig(camera);

  function resize() {
    const w = window.innerWidth || BUDGET.resolution[0];
    const h = window.innerHeight || BUDGET.resolution[1];
    renderer.setSize(w, h, false);
    camera.aspect = w / Math.max(1, h);
    camera.updateProjectionMatrix();
  }

  // O shadow map é de ±40 m: mantê-lo centrado na câmera (e não na origem) é o que faz
  // o campeão ter sombra em qualquer ponto do hexágono. A direção do sol não muda —
  // só o centro do volume.
  // sol baixo (≈36° de elevação): sombra projetada 2,4× a altura do corpo é o que
  // dá relevo ao chão; de cima (70 unidades) a sombra some debaixo do personagem.
  const SUN_OFFSET = new THREE.Vector3(55, 45, 30);
  function updateSunShadow() {
    if (!QUALITY.shadows) return;
    sun.target.position.set(camera.position.x, 0, camera.position.z);
    sun.position.copy(sun.target.position).add(SUN_OFFSET);
    sun.target.updateMatrixWorld();
  }

  function render() {
    if (sunGlow) sunGlow.mesh.quaternion.copy(camera.quaternion);
    updateSunShadow();
    renderer.render(scene, camera);
  }

  function dispose() {
    if (sunGlow) {
      sunGlow.mesh.geometry.dispose();
      sunGlow.material.dispose();
    }
    renderer.dispose();
  }

  // Ponte de diagnóstico (não é API de jogo): permite medir o RT do grade e o
  // `renderer.info` do frame real por CDP/console, como o harness faz.
  if (typeof window !== 'undefined') {
    window.__hhRender = { renderer, scene, camera };
  }

  return { renderer, scene, camera, lights: { hemi, sun }, resize, render, dispose, cameraRig: rig, quality: QUALITY };
}

/**
 * Mira: NDC do cursor → ponto no plano do chão (y=0), como docs/18 pede.
 * @param {THREE.PerspectiveCamera} camera
 * @param {{x:number,y:number}} ndc
 * @param {THREE.Vector3} [out]
 */
export function screenToGround(camera, ndc, out = new THREE.Vector3()) {
  const raycaster = new THREE.Raycaster();
  raycaster.setFromCamera(ndc, camera);
  const hit = raycaster.ray.intersectPlane(GROUND_PLANE, out);
  return hit ? out : null;
}

/**
 * Arena provisória: chão, anel do hexágono e a Cornucópia.
 * Existe para `npm run dev` funcionar antes de world.js (tarefa 03) chegar.
 */
export function createPlaceholderArena(scene) {
  const group = new THREE.Group();
  group.name = 'placeholder-arena';

  const groundGeo = new THREE.CircleGeometry(MATCH.arenaRadius * 1.6, 64);
  groundGeo.rotateX(-Math.PI / 2);
  const ground = new THREE.Mesh(
    groundGeo,
    new THREE.MeshStandardMaterial({ color: 0x2f3a2b, roughness: 0.95, metalness: 0 }),
  );
  ground.receiveShadow = true;
  group.add(ground);

  const ringGeo = new THREE.RingGeometry(MATCH.arenaRadius - 0.35, MATCH.arenaRadius, 64);
  ringGeo.rotateX(-Math.PI / 2);
  const ring = new THREE.Mesh(
    ringGeo,
    new THREE.MeshBasicMaterial({ color: 0x7dd3fc, transparent: true, opacity: 0.55, side: THREE.DoubleSide }),
  );
  ring.position.y = 0.02;
  group.add(ring);

  const grid = new THREE.GridHelper(MATCH.arenaRadius * 2, 40, 0x3b4a3b, 0x2a352a);
  grid.position.y = 0.01;
  group.add(grid);

  const corn = new THREE.Mesh(
    new THREE.CylinderGeometry(MATCH.corridorRadius * 0.8, MATCH.corridorRadius, 6, 12),
    new THREE.MeshStandardMaterial({ color: 0x8a6b3a, roughness: 0.7, metalness: 0.2 }),
  );
  corn.position.set(0, 3, 0);
  corn.castShadow = true;
  corn.receiveShadow = true;
  group.add(corn);

  scene.add(group);

  return {
    group,
    dispose() {
      scene.remove(group);
      group.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) o.material.dispose();
      });
    },
  };
}

export default { createScene, screenToGround, createPlaceholderArena };