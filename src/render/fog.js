/**
 * fog.js — névoa de guerra a 10 Hz.
 *
 * Contrato (CONTRACTS.md): createFog(world, params) →
 *   { update(state, dt), setEnabled(on), dispose() }.
 *
 * Como funciona:
 * 1. Uma câmera ortográfica de topo desenha a máscara (R = visão atual,
 *    G = explorado) num WebGLRenderTarget 256² a cada 100 ms.
 * 2. O RT é aplicado por `patchMaterialForFog` em cada material do mundo
 *    (terreno, props, vegetação, cerca): o escurecimento acontece no próprio
 *    material, sem overlay e sem draw call extra por frame.
 * 3. O "já explorado" é memória de CPU (128²), rasterizada a 10 Hz junto com
 *    os círculos de visão, e enviada como DataTexture R8.
 *
 * A renderização da máscara acontece no `onBeforeRender` da malha do chão
 * (mesmo truque do Reflector do three): o renderer só é conhecido no primeiro
 * frame, e não há como pedir outro renderer ao main.
 */
import * as THREE from 'three';
import { CLASSES, ATTRIBUTES, VISION as VISION_PARAMS } from '../core/params.js';
import { createFogMaskMaterial, FOG_MAX_CIRCLES, FOG_MAX_OCCLUDERS } from './shaders/fog.js';

export const FOG_RT_SIZE = 256;
export const FOG_GRID = 128;
export const FOG_EXTENT = 72; // metros: cobre o hexágono (60) + margem

/**
 * Círculos de visão a partir do state. Defensivo de propósito: o núcleo ainda
 * está sendo escrito em paralelo e o formato exato pode variar.
 * @returns {{circles:Array<{x:number,z:number,r:number,s:number}>, spectator:boolean}}
 */
export function collectVisionSources(state, params = {}) {
  const circles = [];
  if (!state) return { circles, spectator: false };

  const actors = state.actors ?? state.tributes ?? (Array.isArray(state) ? state : []);
  const spectator = state.mode === 'sponsor' || state.spectator === true || state.fog === false;
  if (spectator) return { circles, spectator: true };

  const playerId = state.playerId ?? state.player ?? state.localPlayerId ?? null;
  const player = playerId !== null ? actors.find((a) => a && a.id === playerId) : null;
  const groupId = player?.groupId ?? null;
  const visionParams = params?.VISION ?? VISION_PARAMS;
  const attributes = params?.ATTRIBUTES ?? ATTRIBUTES;
  const classes = params?.CLASSES ?? CLASSES;

  const addActor = (actor) => {
    if (!actor || actor.alive === false) return;
    const pos = actor.pos ?? actor.position;
    if (!pos || typeof pos.x !== 'number') return;
    let r = typeof actor.vision === 'number' ? actor.vision : null;
    if (r === null) {
      const base = classes?.[actor.classId]?.vision ?? 9;
      const per = actor.attrs?.PER ?? actor.attributes?.PER;
      const bonus = typeof per === 'number' ? Math.max(0, per - attributes?.keyMin ?? 3) * (attributes?.PER?.vision ?? 1.2) : 0;
      r = base + bonus;
    }
    // olho do predador / revelar / tocha: campos opcionais
    if (typeof actor.status?.revealRadius === 'number') r = Math.max(r, actor.status.revealRadius);
    circles.push({ x: pos.x, z: pos.z, r, s: 1 });
  };

  if (player) {
    addActor(player);
    for (const actor of actors) {
      if (!actor || actor === player) continue;
      if (groupId !== null && actor.groupId === groupId && actor.alive !== false) addActor(actor);
    }
  } else {
    // sem jogador identificado (preview/dev): a visão do mapa é a união de todos
    for (const actor of actors) addActor(actor);
  }

  // Áreas temporárias de revelação: state.reveals | state.visionAreas | state.effects
  const areas = state.reveals ?? state.visionAreas ?? state.effects;
  if (Array.isArray(areas)) {
    for (const area of areas) {
      if (!area) continue;
      if (typeof area.remaining === 'number' && area.remaining <= 0) continue;
      if (typeof area.x === 'number' && typeof area.z === 'number') {
        const radius = area.radius ?? area.r;
        if (typeof radius !== 'number') continue;
        circles.push({ x: area.x, z: area.z, r: radius, s: 1 });
        continue;
      }
      const pos = area.pos ?? area.center;
      if (!pos || typeof pos.x !== 'number') continue;
      const radius = area.radius ?? area.r;
      if (typeof radius !== 'number') continue;
      circles.push({ x: pos.x, z: pos.z, r: radius, s: 1 });
    }
  }

  // corta no limite do shader, priorizando o jogador
  return { circles: circles.slice(0, FOG_MAX_CIRCLES), spectator: false };
}

/** Oclusores grandes visíveis na máscara (sombras de visão). */
export function collectOccluders(world) {
  const out = [];
  if (!world?.layout) return out;
  for (const item of world.layout) {
    if (!item.occluder) continue;
    if (item.collider?.type === 'circle') {
      out.push({ x: item.x, z: item.z, r: item.collider.r });
    } else if (item.collider?.type === 'box') {
      out.push({ x: item.x, z: item.z, r: Math.max(item.collider.w, item.collider.d) * 0.5 });
    }
    if (out.length >= FOG_MAX_OCCLUDERS) break;
  }
  return out;
}

/**
 * @param {ReturnType<import('./world.js').createWorld>} world
 * @param {object} params
 */
export function createFog(world, params = {}) {
  const visionParams = params?.VISION ?? VISION_PARAMS;
  // A cadência de 10 Hz é responsabilidade do main (LOOP.fogUpdateHz); aqui
  // expomos apenas o valor efetivo para leitura no relatório/devtools.
  const fogHz = params?.LOOP?.fogUpdateHz ?? visionParams.fogHz ?? 10;

  const fogUniforms = world?.fogUniforms;
  const unexplored = fogUniforms?.uFogLevels?.value?.x ?? visionParams.fogUnexploredAlpha;
  const exploredAlpha = fogUniforms?.uFogLevels?.value?.y ?? visionParams.fogExploredAlpha;

  // ---- máscara ----
  const renderTarget = new THREE.WebGLRenderTarget(FOG_RT_SIZE, FOG_RT_SIZE, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    depthBuffer: false,
    stencilBuffer: false,
    generateMipmaps: false,
  });
  renderTarget.texture.name = 'hh-fog-mask';

  const maskMaterial = createFogMaskMaterial();
  const maskScene = new THREE.Scene();
  const maskCamera = new THREE.OrthographicCamera(-FOG_EXTENT, FOG_EXTENT, FOG_EXTENT, -FOG_EXTENT, 0.1, 80);
  maskCamera.position.set(0, 40, 0);
  maskCamera.up.set(0, 0, -1);
  maskCamera.lookAt(0, 0, 0);
  maskCamera.updateMatrixWorld();

  const maskGeo = new THREE.PlaneGeometry(FOG_EXTENT * 2, FOG_EXTENT * 2);
  maskGeo.rotateX(-Math.PI / 2);
  const maskMesh = new THREE.Mesh(maskGeo, maskMaterial);
  maskMesh.frustumCulled = false;
  maskScene.add(maskMesh);

  // ---- memória de explorado ----
  const exploredData = new Uint8Array(FOG_GRID * FOG_GRID);
  const exploredTexture = new THREE.DataTexture(exploredData, FOG_GRID, FOG_GRID, THREE.RedFormat, THREE.UnsignedByteType);
  exploredTexture.minFilter = THREE.LinearFilter;
  exploredTexture.magFilter = THREE.LinearFilter;
  exploredTexture.wrapS = THREE.ClampToEdgeWrapping;
  exploredTexture.wrapT = THREE.ClampToEdgeWrapping;
  exploredTexture.needsUpdate = true;
  maskMaterial.uniforms.uExplored.value = exploredTexture;

  const visionData = new Uint8Array(FOG_GRID * FOG_GRID);
  const gridScale = FOG_GRID / (FOG_EXTENT * 2);
  const maskScale = 1 / (FOG_EXTENT * 2);

  if (fogUniforms) {
    fogUniforms.uFogMap.value = renderTarget.texture;
    fogUniforms.uFogXform.value.set(maskScale, -maskScale, 0.5, 0.5);
    fogUniforms.uFogLevels.value.set(unexplored, exploredAlpha);
    fogUniforms.uFogArena.value.set(params?.MATCH?.arenaRadius ?? 60, 6);
    fogUniforms.uFogReady.value = 0;
  }

  const occ = collectOccluders(world);
  const occUniform = maskMaterial.uniforms.uOccluders.value;
  occ.forEach((o, i) => occUniform[i].set(o.x, o.z, o.r, 1));
  maskMaterial.uniforms.uOccluderCount.value = occ.length;

  const circleUniforms = maskMaterial.uniforms.uCircles.value;

  // ---- hook de render: o renderer só existe no primeiro frame ----
  let renderer = null;
  let dirty = true;
  let enabled = true;
  let didFirstRender = false;
  const anchor = world?.fogAnchor ?? null;
  const prevOnBeforeRender = anchor?.onBeforeRender ?? null;

  function renderMask() {
    if (!renderer) return;
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    const prevXr = renderer.xr?.enabled ?? false;
    renderer.autoClear = true;
    if (renderer.xr) renderer.xr.enabled = false;
    renderer.setRenderTarget(renderTarget);
    renderer.render(maskScene, maskCamera);
    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;
    if (renderer.xr) renderer.xr.enabled = prevXr;
    dirty = false;
    if (!didFirstRender) {
      didFirstRender = true;
      if (fogUniforms) fogUniforms.uFogReady.value = enabled ? 1 : 0;
    }
  }

  if (anchor) {
    anchor.onBeforeRender = function hhFogOnBeforeRender(rendererInstance, ...rest) {
      if (!renderer && rendererInstance) renderer = rendererInstance;
      if (dirty && enabled) renderMask();
      if (typeof prevOnBeforeRender === 'function') prevOnBeforeRender.call(this, rendererInstance, ...rest);
    };
  }

  // O main já chama fog.update a 10 Hz (LOOP.fogUpdateHz). Não repetimos o
  // throttle aqui: assim o módulo funciona tanto chamado a 10 Hz quanto por
  // frame (preview), sem depender de acumular dt de chamadas esparsas.
  let lastCircles = [];

  function rasterize(grid, circles) {
    grid.fill(0);
    for (const c of circles) {
      const rCells = c.r * gridScale;
      const cx = (c.x + FOG_EXTENT) * gridScale;
      const cz = (-c.z + FOG_EXTENT) * gridScale;
      const minX = Math.max(0, Math.floor(cx - rCells));
      const maxX = Math.min(FOG_GRID - 1, Math.ceil(cx + rCells));
      const minZ = Math.max(0, Math.floor(cz - rCells));
      const maxZ = Math.min(FOG_GRID - 1, Math.ceil(cz + rCells));
      const r2 = rCells * rCells;
      for (let z = minZ; z <= maxZ; z++) {
        const dz = z - cz;
        for (let x = minX; x <= maxX; x++) {
          const dx = x - cx;
          if (dx * dx + dz * dz <= r2) grid[z * FOG_GRID + x] = 1;
        }
      }
    }
  }

  function refreshMask(circles) {
    const count = Math.min(circles.length, FOG_MAX_CIRCLES);
    for (let i = 0; i < FOG_MAX_CIRCLES; i++) {
      const c = circles[i];
      if (i < count && c) circleUniforms[i].set(c.x, c.z, c.r, c.s ?? 1);
      else circleUniforms[i].set(0, 0, 0, 0);
    }
    maskMaterial.uniforms.uCircleCount.value = count;
  }

  function update(state, dt) {
    if (!enabled) return;

    const { circles, spectator } = collectVisionSources(state, params);
    if (spectator) {
      // espectador/patrocinador veem tudo: explora o mapa inteiro e desliga a névoa
      exploredData.fill(255);
      exploredTexture.needsUpdate = true;
      if (fogUniforms) fogUniforms.uFogReady.value = 0;
      dirty = true;
      return;
    }

    lastCircles = circles;
    rasterize(visionData, circles);
    // explora = explora ∪ visão atual
    let changed = false;
    for (let i = 0; i < exploredData.length; i++) {
      if (visionData[i] && !exploredData[i]) {
        exploredData[i] = 255;
        changed = true;
      }
    }
    if (changed) exploredTexture.needsUpdate = true;

    refreshMask(circles);
    dirty = true;
  }

  function setEnabled(on) {
    enabled = !!on;
    if (fogUniforms) fogUniforms.uFogReady.value = enabled && didFirstRender ? 1 : 0;
    if (enabled) dirty = true;
  }

  function isVisible(x, z) {
    const gx = Math.floor((x + FOG_EXTENT) * gridScale);
    const gz = Math.floor((-z + FOG_EXTENT) * gridScale);
    if (gx < 0 || gz < 0 || gx >= FOG_GRID || gz >= FOG_GRID) return false;
    return visionData[gz * FOG_GRID + gx] === 1;
  }

  function isExplored(x, z) {
    const gx = Math.floor((x + FOG_EXTENT) * gridScale);
    const gz = Math.floor((-z + FOG_EXTENT) * gridScale);
    if (gx < 0 || gz < 0 || gx >= FOG_GRID || gz >= FOG_GRID) return false;
    return exploredData[gz * FOG_GRID + gx] === 255;
  }

  let attached = false;
  function attach(rendererInstance) {
    renderer = rendererInstance;
    attached = true;
    dirty = true;
  }
  // fallback: se o main tiver o renderer, pode nos entregar explicitamente
  function captureFromAnchor() {
    return attached;
  }

  function dispose() {
    if (anchor) anchor.onBeforeRender = prevOnBeforeRender;
    renderTarget.dispose();
    maskGeo.dispose();
    maskMaterial.dispose();
    exploredTexture.dispose();
    if (fogUniforms) {
      fogUniforms.uFogMap.value = null;
      fogUniforms.uFogReady.value = 0;
    }
  }

  return {
    update,
    setEnabled,
    dispose,
    isVisible,
    isExplored,
    attach,
    captureFromAnchor,
    get enabled() {
      return enabled;
    },
    /** Cadência efetiva (10 Hz por LOOP.fogUpdateHz); o main é quem chama. */
    hz: fogHz,
    get circles() {
      return lastCircles;
    },
    // expostos para depuração/preview
    _renderTarget: renderTarget,
    _maskScene: maskScene,
    _maskCamera: maskCamera,
    _setRenderer(instance) {
      renderer = instance;
    },
    _renderMask: renderMask,
  };
}
