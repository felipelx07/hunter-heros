/**
 * stats.js — medidor de frame e painel de FPS.
 *
 * `PerfSampler` mede intervalos entre frames com o próprio rAF (só enquanto há
 * alguém medindo: custo zero no jogo normal) e lê draw calls/triângulos do
 * renderer. É a fonte de `window.__hhPerf.sample(ms)`.
 *
 * `StatsPanel` desenha FPS, ms/frame, draw calls e tris em DOM, com orçamento
 * vindo de `BUDGET` (params.js) para colorir o excesso.
 */
import { BUDGET } from '../core/params.js';

const MAX_SAMPLES = 900;

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

export class PerfSampler {
  /**
   * @param {{ getRenderer?:()=>any, win?:any, counter?:{take:()=>({calls:number,tris:number})|null} }} [deps]
   */
  constructor({ getRenderer, win = typeof window !== 'undefined' ? window : null, counter = null } = {}) {
    this.getRenderer = typeof getRenderer === 'function' ? getRenderer : () => null;
    this.win = win;
    this.counter = counter;
    this.lastGl = { calls: 0, tris: 0 };
    this.intervals = [];
    this.last = null;
    this.rafId = null;
    this.pending = [];
    this.frames = 0;
    this.startedAt = 0;
    this.continuous = false;
    this.loop = this.loop.bind(this);
  }

  /** Marca um frame; usado pelo rAF interno e pelos testes. */
  pushFrame(ts) {
    if (!Number.isFinite(ts)) return;
    if (this.counter) this.lastGl = this.counter.take();
    if (this.last != null) {
      const dt = ts - this.last;
      if (dt > 0.05 && dt < 1000) {
        this.intervals.push(dt);
        if (this.intervals.length > MAX_SAMPLES) this.intervals.shift();
        this.frames += 1;
      }
    }
    this.last = ts;
    if (this.pending.length) {
      const done = [];
      for (const job of this.pending) {
        if (ts >= job.until) done.push(job);
      }
      if (done.length) {
        this.pending = this.pending.filter((job) => !done.includes(job));
        const snap = this.snapshot(ts);
        for (const job of done) {
          clearTimeout(job.timer);
          job.resolve({ ...snap, durationMs: Math.round(ts - job.started) });
        }
      }
    }
  }

  loop(ts) {
    this.rafId = null;
    this.pushFrame(ts);
    this.ensureRunning();
  }

  ensureRunning() {
    if (this.rafId != null) return;
    const raf = this.win?.requestAnimationFrame;
    if (!this.continuous && this.pending.length === 0) return;
    if (typeof raf === 'function') {
      this.rafId = raf.call(this.win, this.loop);
    } else {
      const timer = setTimeout(() => this.loop((this.win?.performance ?? performance).now()), 1000 / 60);
      this.rafId = timer;
    }
  }

  /** Liga a medição contínua (painel de debug aberto). */
  setContinuous(on) {
    this.continuous = !!on;
    if (this.continuous) {
      this.last = null;
      this.ensureRunning();
    } else if (this.pending.length === 0) {
      this.stop();
    }
  }

  stop() {
    if (this.rafId != null) {
      const cancel = this.win?.cancelAnimationFrame;
      if (typeof cancel === 'function') cancel.call(this.win, this.rafId);
      else clearTimeout(this.rafId);
      this.rafId = null;
    }
    this.last = null;
  }

  /** Renderer pode aparecer depois (main cria cena async). */
  setRenderer(fn) {
    if (typeof fn === 'function') this.getRenderer = fn;
  }

  /** Leitura instantânea. */
  snapshot(now = null) {
    const list = this.intervals.slice(-MAX_SAMPLES);
    const sorted = list.slice().sort((a, b) => a - b);
    const avg = list.length ? list.reduce((s, v) => s + v, 0) / list.length : 0;
    const p95 = percentile(sorted, 95);
    const renderer = this.getRenderer?.();
    const info = renderer?.info?.render ?? null;
    const hasRenderer = !!(info && (info.frame > 0 || info.calls > 0));
    return {
      fpsAvg: avg > 0 ? Math.round((1000 / avg) * 10) / 10 : 0,
      fpsP95: p95 > 0 ? Math.round((1000 / p95) * 10) / 10 : 0,
      fpsMin: sorted.length ? Math.round((1000 / sorted[sorted.length - 1]) * 10) / 10 : 0,
      fpsMax: sorted.length ? Math.round((1000 / sorted[0]) * 10) / 10 : 0,
      msPerFrame: Math.round(avg * 100) / 100,
      drawCalls: hasRenderer ? info.calls ?? 0 : this.lastGl.calls,
      tris: hasRenderer ? info.triangles ?? 0 : this.lastGl.tris,
      frames: list.length,
      at: Math.round(now ?? (this.win?.performance ?? performance).now()),
    };
  }

  reset() {
    this.intervals.length = 0;
    this.last = null;
    this.frames = 0;
  }

  /**
   * Mede por `ms` milissegundos e resolve com {fpsAvg, fpsP95, drawCalls, tris, msPerFrame}.
   * @param {number} ms
   */
  sample(ms = 5000) {
    const duration = Math.max(50, Math.min(120000, Number(ms) || 5000));
    this.reset();
    this.startedAt = (this.win?.performance ?? performance).now();
    return new Promise((resolve) => {
      const job = { until: this.startedAt + duration, started: this.startedAt, resolve, timer: null };
      job.timer = setTimeout(() => {
        const idx = this.pending.indexOf(job);
        if (idx >= 0) this.pending.splice(idx, 1);
        resolve(this.snapshot());
      }, duration + 750);
      this.pending.push(job);
      this.ensureRunning();
    });
  }
}

/** Triângulos de um drawElements/drawArrays, para o contador de fallback. */
function trianglesFrom(args, countIndex) {
  return (Number(args[countIndex]) || 0) / 3;
}

/**
 * Contador de draw calls por frame quando o renderer não está exposto.
 *
 * O main.js do núcleo passa `scene` (THREE.Scene), não o wrapper do createScene;
 * sem `renderer.info` o painel mediria zero. Envolver os métodos de desenho do
 * contexto WebGL já existente dá o número real sem tocar no renderer.
 */
export function createGlCounter(canvas) {
  if (!canvas || typeof canvas.getContext !== 'function') return null;
  let gl = null;
  try {
    gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
  } catch {
    return null;
  }
  if (!gl) return null;
  let calls = 0;
  let tris = 0;
  const wrap = (name, triFn) => {
    const original = gl[name];
    if (typeof original !== 'function') return;
    gl[name] = function wrapped(...args) {
      calls += 1;
      tris += triFn(args);
      return original.apply(this, args);
    };
  };
  wrap('drawElements', (a) => trianglesFrom(a, 1));
  wrap('drawArrays', (a) => trianglesFrom(a, 2));
  wrap('drawElementsInstanced', (a) => trianglesFrom(a, 1) * (Number(a[4]) || 1));
  wrap('drawArraysInstanced', (a) => trianglesFrom(a, 2) * (Number(a[3]) || 1));
  return {
    take() {
      const out = { calls, tris: Math.round(tris) };
      calls = 0;
      tris = 0;
      return out;
    },
  };
}

function kFormat(value) {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace('.', ',')}M`;
  if (value >= 1000) return `${Math.round(value / 1000)}k`;
  return String(Math.round(value));
}

/** Painel compacto: FPS, ms, draw calls e tris contra o orçamento. */
export class StatsPanel {
  /** @param {HTMLElement} host */
  constructor(host) {
    this.host = host;
    this.fps = document.createElement('b');
    this.p95 = document.createElement('span');
    this.ms = document.createElement('b');
    this.calls = document.createElement('b');
    this.callsBar = document.createElement('i');
    this.tris = document.createElement('b');
    this.trisBar = document.createElement('i');
    this.lastAt = 0;

    const row = (label, value, extra = null, bar = null) => {
      const line = document.createElement('div');
      line.className = 'stats__row';
      const l = document.createElement('span');
      l.className = 'stats__label';
      l.textContent = label;
      line.append(l, value);
      if (extra) line.append(extra);
      if (bar) {
        const meter = document.createElement('span');
        meter.className = 'stats__meter';
        meter.append(bar);
        line.append(meter);
      }
      return line;
    };

    this.callsBar.className = 'stats__fill';
    this.trisBar.className = 'stats__fill';
    this.p95.className = 'stats__sub';
    this.fps.className = 'stats__value';
    this.ms.className = 'stats__value';
    this.calls.className = 'stats__value';
    this.tris.className = 'stats__value';

    host.append(
      row('FPS', this.fps, this.p95),
      row('ms/frame', this.ms),
      row('draw calls', this.calls, null, this.callsBar),
      row('triângulos', this.tris, null, this.trisBar),
    );
  }

  /** @param {ReturnType<PerfSampler['snapshot']>} snap */
  update(snap, force = false) {
    const now = snap.at ?? 0;
    if (!force && now - this.lastAt < 240) return;
    this.lastAt = now;
    this.fps.textContent = String(Math.round(snap.fpsAvg));
    this.p95.textContent = `p95 ${Math.round(snap.fpsP95)} · min ${Math.round(snap.fpsMin)}`;
    this.ms.textContent = snap.msPerFrame.toFixed(1).replace('.', ',');
    this.calls.textContent = `${snap.drawCalls} / ${BUDGET.drawCalls}`;
    this.tris.textContent = kFormat(snap.tris);
    this.callsBar.style.setProperty('--fill', `${Math.min(100, (snap.drawCalls / BUDGET.drawCalls) * 100).toFixed(1)}%`);
    // Decisão 0028: triângulo não tem teto. A barra fica só como referência visual do
    // volume atual (escala fixa de 2 M), sem estado de estouro.
    this.trisBar.style.setProperty('--fill', `${Math.min(100, (snap.tris / 2000000) * 100).toFixed(1)}%`);
    this.callsBar.classList.toggle('is-over', snap.drawCalls > BUDGET.drawCalls);
    this.trisBar.classList.remove('is-over');
    this.fps.classList.toggle('is-low', snap.fpsAvg < BUDGET.minFps);
    this.fps.classList.toggle('is-ok', snap.fpsAvg >= BUDGET.targetFps - 5);
  }
}

export { percentile };
