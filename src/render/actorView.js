/**
 * actorView.js — um AnimationMixer por tributo visível, com LOD, rim light e
 * sombra de contato.
 *
 * O GLB de cada classe é clonado com SkeletonUtils.clone (skinned mesh não
 * aceita Object3D.clone). Clipes vêm de assets.clips; se a classe ainda não
 * tem GLB (lanceiro/assassino no manifesto atual), entra a cápsula.
 *
 * Tarefa 05 (arte):
 * - **Rim light** (`shaders/rim.js`) no material do corpo: o jogador tem contorno âmbar
 *   forte, os outros campeões médio, a fauna fraco. Custo zero de draw call.
 * - **Sombra de contato** (`shaders/contactShadow.js`): 1 InstancedMesh para todos os
 *   atores, 2 triângulos cada.
 * - **LOD de runtime**: o manifesto entrega os três níveis do campeão (hero 100k, mid 24k,
 *   far 5k). Aqui os atores são classificados por distância da câmera em `full` (malha hero),
 *   `proxy` (cápsula de ~60 tris, silhueta com rim) e `hidden`. Decisão 0028: a distância é o
 *   único critério — não existe teto de triângulos por frame. A decisão é uma função pura
 *   (`planActorLod`) para poder ser medida em teste sem WebGL.
 */
import * as THREE from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { CLIPS, GAIT } from '../core/params.js';
import { CLASS_COLORS } from '../core/gameState.js';
import { QUALITY } from './shaders/quality.js';
import { createRimUniforms, attachRimLight, setRimSun } from './shaders/rim.js';
import { createContactShadowPool } from './shaders/contactShadow.js';

const FADE_SECONDS = 0.15;        // transição pedida na tarefa
const TARGET_HEIGHT = 1.75;      // altura visual do corpo em metros

const FAUNA_SCALE = Object.freeze({
  wolf: 1.1,
  lizard: 0.7,
  tiger: 1.25,
  bear: 1.7,
  dragon: 3.2,
});

/** Raio visual da mancha de contato, por espécie (m). */
const FAUNA_SHADOW_RADIUS = Object.freeze({
  wolf: 0.75,
  lizard: 0.55,
  tiger: 0.85,
  bear: 1.05,
  dragon: 1.9,
});

/**
 * Limiares de LOD. Medidos em 1920×1080 com a câmera do jogo (10 m atrás do campeão,
 * 35° de pitch): até 28 m o corpo tem ~40 px de altura e o LOD0 paga; de 28 a 76 m a
 * cápsula de 60 tris lê igual na tela; além disso o ator tem menos de 8 px e o fog de
 * guerra já o escondeu.
 */
export const ACTOR_LOD = Object.freeze({
  // Decisão 0028: corpo completo é decidido por leitura na tela, não por orçamento.
  // 55 m: o campeão de 1 m ainda tem ~24 px de altura e vale a malha hero.
  fullDistance: 55,
  proxyDistance: 110,
  faunaFullDistance: 45,
  faunaProxyDistance: 90,
  // Entrada de sombra é passe caro: segue limitada por distância/quantidade (é técnica de
  // render, não teto de geometria do asset).
  shadowDistance: 20,
  shadowActors: 3,
});

/**
 * timeScale do clipe para a velocidade do ator (decisão 0028 / relatório 12).
 * A velocidade implicada de cada clipe está em `GAIT` (params.js): Run = 3,16 m/s a 1×.
 * @param {number} speed m/s do ator
 * @param {number} implied m/s que o clipe implica a 1×
 * @param {typeof GAIT} [opts]
 */
export function gaitTimeScale(speed, implied, opts = GAIT) {
  if (!(implied > 0)) return 1;
  return Math.min(opts.maxScale, Math.max(opts.minScale, speed / implied));
}

/**
 * Decide o LOD de cada ator. Pura: mesma entrada → mesma saída (testável sem GPU).
 *
 * @param {Array<{id:any, kind:'tribute'|'fauna', distance:number, triangles:number, isPlayer?:boolean, alive?:boolean}>} rows
 * @param {typeof ACTOR_LOD} [opts]
 * @returns {Map<any,{lod:'full'|'proxy'|'hidden', shadow:boolean}>}
 */
export function planActorLod(rows, opts = ACTOR_LOD) {
  const plan = new Map();
  const sorted = rows.slice().sort((a, b) => {
    if (a.isPlayer !== b.isPlayer) return a.isPlayer ? -1 : 1;
    return a.distance - b.distance;
  });
  let shadowCasts = 0;
  for (const row of sorted) {
    const isFauna = row.kind === 'fauna';
    const fullAt = isFauna ? opts.faunaFullDistance : opts.fullDistance;
    const proxyAt = isFauna ? opts.faunaProxyDistance : opts.proxyDistance;
    let lod = 'hidden';
    if (row.alive === false) {
      lod = 'hidden';
    } else if (row.isPlayer || row.distance <= fullAt) {
      // Decisão 0028: corpo completo por distância, sem rebaixar ninguém por soma de tris.
      lod = 'full';
    } else if (row.distance <= proxyAt) {
      lod = 'proxy';
    }
    const shadow = lod === 'full' && row.distance <= opts.shadowDistance && shadowCasts < opts.shadowActors;
    if (shadow) shadowCasts += 1;
    plan.set(row.id, { lod, shadow });
  }
  return plan;
}

/**
 * Anel de seleção. Tarefa 08: ele deixou de ser o elemento de LEITURA do campeão
 * (quem faz esse trabalho agora é o rim + a mancha de contato escura) e voltou a ser
 * o que sempre foi na ficção: marca de chão do tributo que você controla. Fino,
 * quente e a 42% de opacidade — o bastante para o jogador se achar sem que a captura
 * dependa dele. `setPlayerRing(false)` esconde de vez (é a prova de aceite).
 */
/**
 * Mancha de contato do jogador (tarefa 08). Medido na caixa de tela do corpo: com
 * 0,72 m o chão encostado na silhueta ficava em ~78 de luma (o mesmo valor do
 * corpo) e a separação era do anel branco. Com 1,02 m e o dobro de opacidade, o
 * chão imediatamente em volta cai para ~40 e a fita de rim (p90 ~170) fecha a
 * razão de borda sem UI.
 */
const PLAYER_CONTACT = Object.freeze({ radius: 1.36, strength: 0.75 });

const RING = Object.freeze({
  inner: 0.55,
  outer: 0.66,
  opacity: 0.42,
  playerColor: 0xf6e7c8,
});

let playerRingVisible = true;

/** Liga/desliga o anel do jogador em todas as views (API de QA, não de gameplay). */
export function setPlayerRing(visible) {
  playerRingVisible = visible !== false;
}

function ringFor(color) {
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(RING.inner, RING.outer, 28),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: RING.opacity, side: THREE.DoubleSide, depthWrite: false }),
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.04;
  return ring;
}

function pickClip(clips, name) {
  if (!clips) return null;
  const direct = clips[name];
  if (direct && direct.length) return direct[0];
  const fallbacks = {
    Run: ['Walk', 'Idle'],
    Walk: ['Run', 'Idle'],
    Idle: ['Walk'],
    Hit: ['Idle'],
    Attack: ['Idle'],
    Death: ['Idle'],
  };
  for (const alt of fallbacks[name] ?? []) {
    if (clips[alt] && clips[alt].length) return clips[alt][0];
  }
  return null;
}

/** Triângulos de uma malha (sem instancing: ator é sempre 1 por view). */
function meshTriangles(mesh) {
  const g = mesh?.geometry;
  if (!g?.attributes?.position) return 0;
  const count = g.index ? g.index.count : g.attributes.position.count;
  return count / 3;
}

export function createActorViews(scene, assets, options = {}) {
  void options;
  const views = new Map();
  const raycaster = new THREE.Raycaster();
  void raycaster;

  // --- materiais com rim light -------------------------------------------------
  // Uniformes de intensidade diferentes = dois programas; cor/direção/potência iguais.
  // potência alta = contorno fino; potência baixa = aura larga que lava o material.
  // Medido em captura: 1.55 com power 2.4 virava "power-up"; 1.0 com power 3.4 é fita.
  // O jogador tem o rim mais "fita" (power alto) e a base mais escura (feet baixo):
  // é o par que faz o corpo se ler sem o anel (tarefa 08). Os outros tributos ficam
  // com base quase no valor do chão — eles não precisam competir com o campeão.
  const rimPlayer = createRimUniforms({ power: 2.9, feet: 0.42 });
  const rimOthers = createRimUniforms({ power: 3.0, feet: 0.86 });
  const rimFauna = createRimUniforms({ power: 3.6, feet: 0.9 });
  rimOthers.uRimColor.value.copy(rimPlayer.uRimColor.value);
  rimFauna.uRimColor.value.copy(rimPlayer.uRimColor.value);
  const rimSets = [rimPlayer, rimOthers, rimFauna];
  // jogador bem mais forte: é o critério de aceite "achar o campeão em 1 segundo".
  // Tarefa 07 levou de 1,15 a 1,55; a 08 subiu para 2,30 porque o termo direcional
  // novo (0.14 + 0.86·key) concentra a fita no lado do sol e apaga o outro lado —
  // o brilho médio cairia se a força ficasse igual.
  const RIM_STRENGTH = { player: 2.7, tribute: 0.36, fauna: 0.14 };

  /**
   * Ganho de albedo do corpo do jogador (tarefa 07).
   *
   * Com o chão em valor médio (75–110), o campeão precisa continuar sendo o ponto
   * mais claro/saturado do quadro (docs/12). Isto multiplica a cor do material
   * clonado do jogador — não a luz — e não afeta os outros 23 tributos, então o
   * "quem é o meu" continua legível mesmo com a mata visível ao fundo.
   */
  const PLAYER_ALBEDO_LIFT = 1.65;

  function patchBodyMaterials(body, kind, isPlayer) {
    const uniforms = kind === 'fauna' ? rimFauna : isPlayer ? rimPlayer : rimOthers;
    const strength = kind === 'fauna' ? RIM_STRENGTH.fauna : isPlayer ? RIM_STRENGTH.player : RIM_STRENGTH.tribute;
    const seen = new Set();
    const meshes = [];
    body.traverse((o) => {
      if (!(o.isMesh || o.isSkinnedMesh)) return;
      meshes.push(o);
      if (!QUALITY.rimLight) return;
      const list = Array.isArray(o.material) ? o.material : [o.material];
      const patched = list.map((m) => {
        if (!m) return m;
        if (seen.has(m)) return m;
        const clone = m.clone();
        if (isPlayer && clone.color) clone.color.multiplyScalar(PLAYER_ALBEDO_LIFT);
        attachRimLight(clone, uniforms, strength);
        seen.add(m);
        return clone;
      });
      o.material = Array.isArray(o.material) ? patched : patched[0];
    });
    return meshes;
  }

  /** Nível de detalhe disponível para a classe (cai para o hero quando não há LOD). */
  function championSource(classId, lod) {
    const lods = assets.championLods?.[classId];
    return lods?.[lod] ?? lods?.hero ?? assets.champions?.[classId] ?? null;
  }

  function championClips(classId, lod) {
    return assets.clips?.champLod?.[classId]?.[lod]
      ?? assets.clips?.champLod?.[classId]?.hero
      ?? assets.clips?.champ?.[classId]
      ?? null;
  }

  function buildTribute(actor, lod = 'hero') {
    const source = championSource(actor.classId, lod);
    const clips = championClips(actor.classId, lod) ?? source?.userData?.clips ?? null;
    const placeholder = !source || source.userData?.placeholder;
    const root = new THREE.Group();
    const color = CLASS_COLORS[actor.classId] ?? 0xffffff;

    let body;
    if (source && !placeholder) {
      body = SkeletonUtils.clone(source);
      const height = source.userData?.heightMeters ?? 1;
      const scale = TARGET_HEIGHT / Math.max(0.1, height);
      body.scale.setScalar(scale);
      body.traverse((o) => {
        if (o.isMesh || o.isSkinnedMesh) {
          o.castShadow = true;
          o.receiveShadow = true;
          o.frustumCulled = false;
        }
      });
    } else {
      body = new THREE.Group();
      const capsule = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.34, 0.9, 6, 12),
        new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.15 }),
      );
      capsule.position.y = 0.8;
      capsule.castShadow = true;
      body.add(capsule);
      const head = new THREE.Mesh(
        new THREE.SphereGeometry(0.24, 12, 10),
        new THREE.MeshStandardMaterial({ color: 0xf3d3b5, roughness: 0.8 }),
      );
      head.position.y = 1.55;
      head.castShadow = true;
      body.add(head);
    }

    const bodyMeshes = patchBodyMaterials(body, 'tribute', !!actor.isPlayer);

    root.add(body);
    const ring = ringFor(actor.isPlayer ? RING.playerColor : color);
    root.add(ring);
    root.position.set(actor.pos.x, 0, actor.pos.z);
    scene.add(root);

    const view = {
      id: actor.id,
      kind: 'tribute',
      lod,
      root,
      body,
      bodyMeshes,
      ring,
      mixer: null,
      actions: {},
      current: null,
      placeholder,
      hitTimer: 0,
      attackTimer: 0,
      deathTimer: 0,
      lastPos: new THREE.Vector3(actor.pos.x, 0, actor.pos.z),
      speed: 0,
      previousAction: null,
      triangles: 0,
      lod: 'full',
      shadowRadius: 0.72,
      proxyScale: 1.16,
    };
    view.triangles = Math.round(bodyMeshes.reduce((sum, m) => sum + meshTriangles(m), 0));

    if (!placeholder && clips && Object.keys(clips).length) {
      view.mixer = new THREE.AnimationMixer(body);
      for (const name of CLIPS) {
        const clip = pickClip(clips, name);
        if (!clip) continue;
        const action = view.mixer.clipAction(clip);
        action.enabled = true;
        view.actions[name] = action;
      }
      if (view.actions.Death) {
        view.actions.Death.setLoop(THREE.LoopOnce, 1);
        view.actions.Death.clampWhenFinished = true;
      }
      play(view, 'Idle');
    }

    return view;
  }

  function buildFauna(animal) {
    const source = assets.fauna?.[animal.species];
    const clips = assets.clips?.fauna?.[animal.species] ?? source?.userData?.clips ?? null;
    const placeholder = !source || source.userData?.placeholder;
    const root = new THREE.Group();
    const color = { wolf: 0x9ca3af, lizard: 0x84cc16, tiger: 0xf59e0b, bear: 0x92400e, dragon: 0xa855f7 }[animal.species] ?? 0x9ca3af;

    let body;
    if (source && !placeholder) {
      body = SkeletonUtils.clone(source);
      body.scale.setScalar(FAUNA_SCALE[animal.species] ?? 1);
      body.traverse((o) => {
        if (o.isMesh || o.isSkinnedMesh) {
          o.castShadow = true;
          o.receiveShadow = true;
          o.frustumCulled = false;
        }
      });
    } else {
      body = new THREE.Group();
      const capsule = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.35, 0.8, 6, 10),
        new THREE.MeshStandardMaterial({ color, roughness: 0.9 }),
      );
      capsule.rotation.z = Math.PI / 2;
      capsule.position.y = 0.55;
      capsule.castShadow = true;
      body.add(capsule);
    }

    const bodyMeshes = patchBodyMaterials(body, 'fauna', false);

    root.add(body);
    root.position.set(animal.pos.x, 0, animal.pos.z);
    scene.add(root);

    const view = {
      id: animal.id,
      kind: 'fauna',
      root,
      body,
      bodyMeshes,
      ring: null,
      mixer: null,
      actions: {},
      current: null,
      placeholder,
      hitTimer: 0,
      attackTimer: 0,
      deathTimer: 0,
      lastPos: new THREE.Vector3(animal.pos.x, 0, animal.pos.z),
      speed: 0,
      previousAction: null,
      triangles: 0,
      lod: 'full',
      shadowRadius: FAUNA_SHADOW_RADIUS[animal.species] ?? 0.8,
      proxyScale: Math.min(2.6, (FAUNA_SCALE[animal.species] ?? 1) * 0.95),
    };
    view.triangles = Math.round(bodyMeshes.reduce((sum, m) => sum + meshTriangles(m), 0));

    if (!placeholder && clips) {
      const walk = clips.Walk?.[0] ?? Object.values(clips)[0]?.[0];
      if (walk) {
        view.mixer = new THREE.AnimationMixer(body);
        view.actions.Walk = view.mixer.clipAction(walk);
        view.actions.Walk.play();
        view.current = 'Walk';
      }
    }
    return view;
  }

  function play(view, name) {
    const action = view.actions[name];
    if (!action || view.current === name) return;
    const previous = view.current ? view.actions[view.current] : null;
    action.reset();
    action.enabled = true;
    action.setEffectiveWeight(1);
    action.play();
    if (previous && previous !== action) previous.crossFadeTo(action, FADE_SECONDS, false);
    view.current = name;
  }

  function playOnce(view, name, hold) {
    const action = view.actions[name];
    if (!action) return;
    action.reset();
    action.setLoop(THREE.LoopOnce, 1);
    action.clampWhenFinished = true;
    action.enabled = true;
    action.setEffectiveWeight(1);
    action.play();
    const previous = view.current ? view.actions[view.current] : null;
    if (previous && previous !== action) previous.crossFadeTo(action, FADE_SECONDS, false);
    view.current = name;
    view[name === 'Attack' ? 'attackTimer' : 'hitTimer'] = hold;
  }

  // Distância de troca de LOD do tributo: abaixo de 22 m entra o mid (24k), acima disso
  // fica o far (5k). O jogador é sempre hero. Histerese evita troca a cada passo.
  const LOD_NEAR = 22;
  const LOD_BACK = 27;
  const LOD_SWAPS_PER_FRAME = 2;

  function ensureView(actor) {
    let view = views.get(actor.id);
    if (view) return view;
    const lod = actor.kind === 'tribute' && actor.isPlayer ? 'hero' : 'far';
    view = actor.kind === 'fauna' ? buildFauna(actor) : buildTribute(actor, lod);
    views.set(actor.id, view);
    return view;
  }

  /** Troca a malha do tributo de nível. Devolve a view nova (ou a mesma, se não trocou). */
  function swapLod(actor, view, lod) {
    if (view.kind !== 'tribute' || view.lod === lod) return view;
    if (view.mixer) view.mixer.stopAllAction();
    view.root.parent?.remove(view.root);
    views.delete(actor.id);
    const next = buildTribute(actor, lod);
    views.set(actor.id, next);
    next.root.position.set(actor.pos.x, 0, actor.pos.z);
    next.root.rotation.y = actor.yaw ?? 0;
    next.lastPos.set(actor.pos.x, 0, actor.pos.z);
    return next;
  }

  // --- pools de LOD e sombra de contato ---------------------------------------
  const proxyGeometry = new THREE.CapsuleGeometry(0.30, 0.85, 4, 8);
  const proxyMaterial = new THREE.MeshStandardMaterial({ color: 0x2a2521, roughness: 0.92, metalness: 0.02 });
  if (QUALITY.rimLight) attachRimLight(proxyMaterial, rimOthers, 0.30);
  const proxyMesh = new THREE.InstancedMesh(proxyGeometry, proxyMaterial, 64);
  proxyMesh.name = 'hh-actor-proxy';
  proxyMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  proxyMesh.count = 0;
  proxyMesh.frustumCulled = false;
  proxyMesh.castShadow = false;
  proxyMesh.receiveShadow = false;
  proxyMesh.visible = false;
  scene.add(proxyMesh);

  const contact = QUALITY.contactShadow ? createContactShadowPool(scene, { max: 96 }) : null;

  const proxyDummy = new THREE.Object3D();
  // reutilizado a cada frame (zero alocação no caminho quente)
  const lodRows = [];
  let lastPlan = new Map();

  function sync(state, dt, camera = null) {
    const camera3 = camera ?? null;
    // direção do sol em espaço de visão: a fita de rim acompanha a luz, não a câmera
    if (camera3) setRimSun(camera3, rimSets);

    // 1) posição e animação (independe do LOD: o mixer precisa continuar andando)
    let lodSwaps = 0;
    for (const actor of state.actors) {
      if (actor.kind !== 'tribute' && actor.kind !== 'fauna') continue;
      if (!actor.alive && !views.has(actor.id)) continue;
      let view = ensureView(actor);

      // Tributo troca de nível pela distância da câmera; o jogador fica sempre em hero.
      if (actor.kind === 'tribute' && actor.alive && camera3 && !actor.isPlayer && lodSwaps < LOD_SWAPS_PER_FRAME) {
        const d = camera3.position.distanceTo(view.root.position);
        const want = view.lod === 'far' ? (d <= LOD_NEAR ? 'mid' : 'far') : (d >= LOD_BACK ? 'far' : 'mid');
        if (want !== view.lod) {
          view = swapLod(actor, view, want);
          lodSwaps += 1;
        }
      }
      view.root.position.x = actor.pos.x;
      view.root.position.z = actor.pos.z;
      view.root.rotation.y = actor.yaw ?? 0;
      view.root.userData.isPlayer = !!actor.isPlayer;

      const dx = actor.pos.x - view.lastPos.x;
      const dz = actor.pos.z - view.lastPos.z;
      const instant = dt > 0 ? Math.hypot(dx, dz) / dt : 0;
      view.speed += (instant - view.speed) * Math.min(1, dt * 12);
      view.lastPos.set(actor.pos.x, 0, actor.pos.z);

      if (view.hitTimer > 0) view.hitTimer = Math.max(0, view.hitTimer - dt);
      if (view.attackTimer > 0) view.attackTimer = Math.max(0, view.attackTimer - dt);
      if (!actor.alive) {
        view.deathTimer = Math.min(2, view.deathTimer + dt);
        play(view, 'Death');
      } else if (view.attackTimer > 0) {
        // segura Attack até o timer acabar
      } else if (view.hitTimer > 0) {
        // segura Hit
      } else if (view.kind === 'fauna') {
        if (view.actions.Walk) view.actions.Walk.setEffectiveTimeScale(view.speed > 0.2 ? 1 : 0.3);
      } else if (view.speed > 0.35) {
        const running = view.speed >= GAIT.runThreshold;
        const name = running ? 'Run' : 'Walk';
        play(view, name);
        // timeScale = velocidade do ator / velocidade que o clipe implica a 1× (decisão 0028,
        // relatório 13). Sem isso o pé patina em qualquer velocidade diferente da nominal.
        const action = view.actions[name];
        if (action) {
          action.setEffectiveTimeScale(gaitTimeScale(view.speed, running ? GAIT.run : GAIT.walk));
        }
      } else {
        play(view, 'Idle');
      }

      if (view.mixer) view.mixer.update(dt);
    }

    // 2) LOD por distância + teto de triângulos
    lodRows.length = 0;
    for (const view of views.values()) {
      // corpo de tributo morto fica 1,4 s no chão; fauna morta some na hora
      const corpseGone = view.deathTimer > (view.kind === 'fauna' ? 0 : 1.4);
      lodRows.push({
        id: view.id,
        kind: view.kind,
        distance: camera3 ? camera3.position.distanceTo(view.root.position) : 0,
        triangles: view.triangles,
        isPlayer: view.root.userData?.isPlayer === true,
        alive: !corpseGone,
      });
    }
    const lodPlan = planActorLod(lodRows);
    lastPlan = lodPlan;

    let proxyCount = 0;
    if (contact) contact.begin();
    for (const view of views.values()) {
      const entry = lodPlan.get(view.id) ?? { lod: 'hidden', shadow: false };
      view.lod = entry.lod;
      const visible = entry.lod !== 'hidden';
      view.body.visible = entry.lod === 'full';
      const isMine = view.root.userData?.isPlayer === true;
      if (view.ring) view.ring.visible = visible && (!isMine || playerRingVisible);
      view.root.visible = visible;
      if (entry.lod === 'proxy' && proxyCount < 64) {
        proxyDummy.position.set(view.root.position.x, 0.725 * view.proxyScale, view.root.position.z);
        proxyDummy.rotation.set(0, view.root.rotation.y, 0);
        proxyDummy.scale.setScalar(view.proxyScale);
        proxyDummy.updateMatrix();
        proxyMesh.setMatrixAt(proxyCount, proxyDummy.matrix);
        proxyCount += 1;
      }
      if (visible) {
        for (const m of view.bodyMeshes) m.castShadow = entry.shadow;
        // O campeão do jogador tem mancha mais larga e mais densa (tarefa 08): é o
        // "poço" escuro que separa a silhueta do chão sem ajuda de UI.
        const mine = view.root.userData?.isPlayer === true;
        contact?.add(
          view.root.position.x,
          view.root.position.z,
          mine ? PLAYER_CONTACT.radius : view.shadowRadius,
          mine ? PLAYER_CONTACT.strength : 0,
        );
      }
    }
    proxyMesh.count = proxyCount;
    proxyMesh.visible = proxyCount > 0;
    if (proxyCount > 0) proxyMesh.instanceMatrix.needsUpdate = true;
    contact?.end();

    return lastPlan;
  }

  function playEvent(ev) {
    if (!ev) return;
    if (ev.type === 'hit' && ev.targetId != null) {
      const view = views.get(ev.targetId);
      if (view && view.actions.Hit) playOnce(view, 'Hit', 0.28);
    } else if (ev.type === 'skill:cast' && ev.actorId != null) {
      const view = views.get(ev.actorId);
      // O clipe de Attack tem 1,00 s: segurar 0,34 s cortava o golpe em 34% (relatório 13).
      if (view && view.actions.Attack) {
        const clip = view.actions.Attack.getClip?.();
        playOnce(view, 'Attack', clip?.duration ?? 1);
      }
    } else if (ev.type === 'death' && ev.actorId != null) {
      const view = views.get(ev.actorId);
      if (view && view.actions.Death) play(view, 'Death');
    }
  }

  function dispose() {
    for (const view of views.values()) {
      scene.remove(view.root);
      if (view.mixer) view.mixer.stopAllAction();
      view.root.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material && o.material.dispose) o.material.dispose();
      });
    }
    views.clear();
    scene.remove(proxyMesh);
    proxyGeometry.dispose();
    proxyMaterial.dispose();
    contact?.dispose();
  }

  return {
    sync,
    playEvent,
    dispose,
    views,
    proxyMesh,
    contact,
    setPlayerRing,
    get playerRingVisible() { return playerRingVisible; },
    get lodPlan() { return lastPlan; },
    ACTOR_LOD,
    RING,
  };
}

export default { createActorViews, planActorLod, setPlayerRing, ACTOR_LOD };
