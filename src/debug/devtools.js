/**
 * devtools.js — painel de debug e window.__hhPerf.
 *
 * Contrato (CONTRACTS.md):
 *   createDevtools({ scene, state, setTimeScale }) -> { update, toggle, destroy }
 *
 * Extras aceitos (todos opcionais, para o main ligar o que existe):
 *   getRenderer, camera, canvas, onSeed, onRestart, onFreeCamera,
 *   onToggleHud, onToggleFog, window, document
 *
 * window.__hhPerf.sample(ms) resolve com
 *   { fpsAvg, fpsP95, drawCalls, tris, msPerFrame }  (e extras de leitura).
 */
import { BUDGET } from '../core/params.js';
import { el } from '../ui/dom.js';
import { createGlCounter, PerfSampler, StatsPanel } from './stats.js';

const TIME_SCALES = [0, 0.25, 0.5, 1, 2, 4];

/**
 * Câmera livre: WASD + Q/E (desce/sobe), Shift acelera, botão do meio arrasta.
 * Roda depois do cameraRig no loop, então o override vale para o frame.
 */
export class FreeCamera {
  constructor({ getCamera, canvas, win = window }) {
    this.getCamera = getCamera;
    this.canvas = canvas ?? null;
    this.win = win;
    this.enabled = false;
    this.keys = new Set();
    this.yaw = 0;
    this.pitch = -0.4;
    this.pos = { x: 0, y: 14, z: 24 };
    this.speed = 12;
    this.drag = null;
    this.bound = {
      down: (e) => this.onDown(e),
      move: (e) => this.onMove(e),
      up: (e) => this.onUp(e),
      keydown: (e) => this.onKey(e, true),
      keyup: (e) => this.onKey(e, false),
    };
  }

  enable() {
    if (this.enabled) return true;
    const cam = this.getCamera?.();
    if (!cam) return false;
    this.enabled = true;
    this.pos = { x: cam.position?.x ?? 0, y: cam.position?.y ?? 12, z: cam.position?.z ?? 20 };
    this.yaw = cam.rotation?.y ?? 0;
    this.pitch = cam.rotation?.x ?? -0.4;
    if (this.canvas) {
      this.canvas.addEventListener('pointerdown', this.bound.down);
      this.canvas.addEventListener('pointermove', this.bound.move);
      this.canvas.addEventListener('pointerup', this.bound.up);
      this.canvas.addEventListener('pointercancel', this.bound.up);
      if (this.canvas.style) this.canvas.style.cursor = 'crosshair';
    }
    this.win.addEventListener('keydown', this.bound.keydown);
    this.win.addEventListener('keyup', this.bound.keyup);
    return true;
  }

  disable() {
    if (!this.enabled) return;
    this.enabled = false;
    this.keys.clear();
    this.drag = null;
    if (this.canvas) {
      this.canvas.removeEventListener('pointerdown', this.bound.down);
      this.canvas.removeEventListener('pointermove', this.bound.move);
      this.canvas.removeEventListener('pointerup', this.bound.up);
      this.canvas.removeEventListener('pointercancel', this.bound.up);
      if (this.canvas.style) this.canvas.style.cursor = '';
    }
    this.win.removeEventListener('keydown', this.bound.keydown);
    this.win.removeEventListener('keyup', this.bound.keyup);
  }

  onDown(event) {
    const middle = event.button === 1 || (event.button === 0 && event.altKey);
    if (!middle) return;
    event.preventDefault();
    this.drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
    this.canvas?.setPointerCapture?.(event.pointerId);
  }

  onMove(event) {
    if (!this.drag || this.drag.id !== event.pointerId) return;
    const dx = event.clientX - this.drag.x;
    const dy = event.clientY - this.drag.y;
    this.drag.x = event.clientX;
    this.drag.y = event.clientY;
    this.yaw -= dx * 0.0035;
    this.pitch = Math.max(-1.45, Math.min(1.2, this.pitch - dy * 0.0035));
  }

  onUp(event) {
    if (!this.drag || this.drag.id !== event.pointerId) return;
    this.drag = null;
    this.canvas?.releasePointerCapture?.(event.pointerId);
  }

  onKey(event, down) {
    if (!this.enabled) return;
    const tag = this.win.document?.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    const code = event.code;
    if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'ShiftLeft', 'ShiftRight'].includes(code)) {
      event.preventDefault();
      if (down) this.keys.add(code);
      else this.keys.delete(code);
    }
  }

  update(dt) {
    if (!this.enabled) return;
    const cam = this.getCamera?.();
    if (!cam) return;
    const step = (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') ? this.speed * 2.6 : this.speed) * dt;
    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    let mx = 0;
    let mz = 0;
    if (this.keys.has('KeyW')) {
      mx -= sin;
      mz -= cos;
    }
    if (this.keys.has('KeyS')) {
      mx += sin;
      mz += cos;
    }
    if (this.keys.has('KeyA')) {
      mx -= cos;
      mz += sin;
    }
    if (this.keys.has('KeyD')) {
      mx += cos;
      mz -= sin;
    }
    this.pos.x += mx * step;
    this.pos.z += mz * step;
    if (this.keys.has('KeyE')) this.pos.y += step;
    if (this.keys.has('KeyQ')) this.pos.y -= step;
    this.pos.y = Math.max(0.6, this.pos.y);
    if (cam.position?.set) cam.position.set(this.pos.x, this.pos.y, this.pos.z);
    if (cam.rotation) {
      cam.rotation.order = 'YXZ';
      cam.rotation.set(this.pitch, this.yaw, 0);
    }
    cam.updateMatrixWorld?.(true);
  }
}

export function createDevtools(ctx = {}) {
  const win = ctx.window ?? (typeof window !== 'undefined' ? window : null);
  const doc = ctx.document ?? (typeof document !== 'undefined' ? document : null);
  const scene = ctx.scene ?? null;
  const getRenderer =
    ctx.getRenderer ??
    (() => (scene && scene.renderer ? scene.renderer : ctx.renderer ?? null));
  const getCamera =
    ctx.getCamera ??
    (() => ctx.camera ?? scene?.camera ?? scene?.renderer?.camera ?? null);
  const canvas = ctx.canvas ?? doc?.getElementById?.('viewport') ?? null;
  const perf = new PerfSampler({ getRenderer, win, counter: createGlCounter(canvas) });
  const stateOf = typeof ctx.state === 'function' ? ctx.state : () => null;
  const setTimeScale = typeof ctx.setTimeScale === 'function' ? ctx.setTimeScale : () => {};

  let destroyed = false;
  let visible = false;
  let lastTick = 0;
  let scale = 1;
  let measureText = '—';
  let seedApplied = '';

  // ------------------------------------------------------------ painel (DOM)
  const host = doc ? el('div', { class: 'debug', attrs: { 'aria-label': 'Painel de debug', hidden: '' } }) : null;
  const statsHost = doc ? el('div', { class: 'stats' }) : null;
  const statsPanel = doc && statsHost ? new StatsPanel(statsHost) : null;

  const seedInput = doc
    ? el('input', { class: 'debug__input', attrs: { type: 'number', min: '0', step: '1', 'aria-label': 'Seed da partida' } })
    : null;
  const seedNote = doc ? el('span', { class: 'debug__note', text: '' }) : null;
  const measureOut = doc ? el('span', { class: 'debug__result', text: '—' }) : null;
  const scaleButtons = [];

  const freeCamera = new FreeCamera({ getCamera, canvas, win: win ?? undefined });
  const cameraCheck = doc
    ? el('input', { attrs: { type: 'checkbox', 'aria-label': 'Câmera livre' }, on: { change: (e) => setFreeCamera(e.target.checked) } })
    : null;

  function updateSeedNote() {
    if (!seedNote) return;
    const seed = stateOf()?.seed;
    seedNote.textContent = Number.isFinite(seed) ? `atual ${seed}` : 'seed não exposta';
    if (seedInput && doc?.activeElement !== seedInput && Number.isFinite(seed)) seedInput.value = String(seed);
  }

  function applySeed() {
    const value = Number.parseInt(seedInput?.value ?? '', 10);
    if (!Number.isFinite(value)) return;
    seedApplied = String(value);
    if (typeof ctx.onRestart === 'function') ctx.onRestart({ seed: value });
    else if (typeof ctx.onSeed === 'function') ctx.onSeed(value);
    else if (seedNote) seedNote.textContent = 'main.js não expôs recontrução por seed';
    updateSeedNote();
  }

  function randomSeed() {
    if (seedInput) seedInput.value = String(Math.floor(Math.random() * 1_000_000));
    applySeed();
  }

  function applyTimeScale(value) {
    scale = value;
    setTimeScale(value);
    for (const btn of scaleButtons) btn.classList.toggle('is-active', Number(btn.dataset.scale) === value);
  }

  function setFreeCamera(on) {
    if (on) {
      const ok = freeCamera.enable();
      if (!ok && cameraCheck) cameraCheck.checked = false;
      ctx.onFreeCamera?.(!!ok);
    } else {
      freeCamera.disable();
      ctx.onFreeCamera?.(false);
    }
  }

  async function measure(ms = 5000) {
    if (measureOut) measureOut.textContent = `medindo ${Math.round(ms / 1000)} s…`;
    const snap = await perf.sample(ms);
    measureText = `${Math.round(snap.fpsAvg)} fps · ${snap.msPerFrame.toFixed(1)} ms · ${snap.drawCalls} dc · ${snap.tris} tris`;
    if (measureOut) measureOut.textContent = measureText;
    return snap;
  }

  async function copyReport() {
    const snap = perf.snapshot();
    const data = JSON.stringify({ ...snap, seed: stateOf()?.seed ?? null, timeScale: scale }, null, 2);
    try {
      await win?.navigator?.clipboard?.writeText(data);
      if (measureOut) measureOut.textContent = 'JSON copiado';
    } catch {
      if (measureOut) measureOut.textContent = data;
    }
  }

  if (doc && host) {
    const scaleRow = el('div', { class: 'debug__row debug__row--wrap' }, [
      el('span', { class: 'debug__label', text: 'escala de tempo' }),
    ]);
    for (const value of TIME_SCALES) {
      const btn = el('button', {
        class: `debug__btn ${value === 1 ? 'is-active' : ''}`,
        attrs: { type: 'button', 'data-scale': String(value) },
        text: value === 0 ? 'pausa' : `${value}x`,
        on: { click: () => applyTimeScale(value) },
      });
      btn.dataset.scale = String(value);
      scaleButtons.push(btn);
      scaleRow.append(btn);
    }

    host.append(
      el('header', { class: 'debug__head' }, [
        el('strong', { class: 'debug__title', text: 'DEBUG' }),
        el('span', { class: 'debug__hint', text: 'F3' }),
        el('button', {
          class: 'debug__close',
          attrs: { type: 'button', 'aria-label': 'Fechar painel' },
          text: '×',
          on: { click: () => toggle(false) },
        }),
      ]),
      el('div', { class: 'debug__body' }, [
        statsHost,
        el('div', { class: 'debug__row' }, [
          el('span', { class: 'debug__label', text: 'seed' }),
          seedInput,
          el('button', { class: 'debug__btn', attrs: { type: 'button' }, text: 'aplicar', on: { click: applySeed } }),
          el('button', { class: 'debug__btn', attrs: { type: 'button' }, text: 'sortear', on: { click: randomSeed } }),
        ]),
        el('div', { class: 'debug__row' }, [seedNote]),
        scaleRow,
        el('div', { class: 'debug__row' }, [
          el('label', { class: 'debug__check' }, [cameraCheck, el('span', { text: 'câmera livre (WASD/QE, botão do meio)' })]),
        ]),
        el('div', { class: 'debug__row debug__row--wrap' }, [
          el('button', { class: 'debug__btn', attrs: { type: 'button' }, text: 'medir 5 s', on: { click: () => measure(5000) } }),
          el('button', { class: 'debug__btn', attrs: { type: 'button' }, text: 'copiar JSON', on: { click: copyReport } }),
        ]),
        el('div', { class: 'debug__row' }, [measureOut]),
        el('div', { class: 'debug__row debug__row--wrap' }, [
          ctx.onToggleHud
            ? el('button', { class: 'debug__btn', attrs: { type: 'button' }, text: 'HUD on/off', on: { click: () => ctx.onToggleHud() } })
            : null,
          ctx.onToggleFog
            ? el('button', { class: 'debug__btn', attrs: { type: 'button' }, text: 'névoa on/off', on: { click: () => ctx.onToggleFog() } })
            : null,
        ]),
        el('div', { class: 'debug__row debug__note' }, [
          `orçamento: ${BUDGET.drawCalls} draw calls · ${BUDGET.targetFps} fps (tris: sem teto, 0028)`,
        ]),
      ]),
    );
    doc.body.append(host);
    updateSeedNote();
  }

  function toggle(force = null) {
    visible = force == null ? !visible : !!force;
    if (host) host.hidden = !visible;
    perf.setContinuous(visible);
    if (visible && statsPanel) statsPanel.update(perf.snapshot(), true);
  }

  // ------------------------------------------------------------ exposição
  const perfApi = {
    sample: (ms) => perf.sample(ms),
    snapshot: () => perf.snapshot(),
    reset: () => perf.reset(),
    frame: (ts) => perf.pushFrame(ts ?? (win?.performance ?? performance).now()),
    setRenderer: (fn) => perf.setRenderer(fn),
    setContinuous: (on) => perf.setContinuous(on),
    get drawCalls() {
      return perf.snapshot().drawCalls;
    },
    get tris() {
      return perf.snapshot().tris;
    },
    get fps() {
      return perf.snapshot().fpsAvg;
    },
  };
  perfApi.measure = perfApi.sample;
  if (win) {
    win.__hhPerf = perfApi;
    win.__hhDebug = {
      toggle,
      open: () => toggle(true),
      close: () => toggle(false),
      setTimeScale: applyTimeScale,
      setFreeCamera,
      perf: perfApi,
      sampler: perf,
      freeCamera,
      get visible() {
        return visible;
      },
    };
  }

  // O rAF do painel precisa de um empurrão inicial quando a página abre com ?debug=1.
  const params = win?.location?.search ?? '';
  if (host && /(?:^|[?&])debug=1(?:&|$)/.test(params)) toggle(true);

  function onKey(event) {
    if (event.code === 'F3') {
      event.preventDefault();
      toggle();
    }
  }
  win?.addEventListener?.('keydown', onKey);

  return {
    update() {
      if (destroyed) return;
      const ts = (win?.performance ?? performance).now();
      const dt = lastTick ? Math.min(0.1, (ts - lastTick) / 1000) : 1 / 60;
      lastTick = ts;
      if (freeCamera.enabled) freeCamera.update(dt);
      if (!visible) return;
      const snap = perf.snapshot(ts);
      if (statsPanel) statsPanel.update(snap);
      updateSeedNote();
    },
    toggle,
    destroy() {
      destroyed = true;
      freeCamera.disable();
      perf.setContinuous(false);
      win?.removeEventListener?.('keydown', onKey);
      if (win && win.__hhPerf === perfApi) delete win.__hhPerf;
      if (win && win.__hhDebug?.perf === perfApi) delete win.__hhDebug;
      host?.remove();
    },
    // extras para o main
    perf: perfApi,
    freeCamera,
    get visible() {
      return visible;
    },
  };
}

export default createDevtools;
