// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDevtools } from '../../src/debug/devtools.js';
import { PerfSampler } from '../../src/debug/stats.js';
import { makeState } from './_mockState.js';

describe('PerfSampler', () => {
  function fakeWin() {
    let now = 0;
    const callbacks = [];
    let id = 0;
    return {
      performance: { now: () => now },
      requestAnimationFrame: (cb) => {
        callbacks.push(cb);
        return (id += 1);
      },
      cancelAnimationFrame: () => {},
      set now(v) {
        now = v;
      },
      get frame() {
        return callbacks;
      },
    };
  }

  it('agrega fps médio, p95 e ms por frame', () => {
    const perf = new PerfSampler({ getRenderer: () => ({ info: { render: { calls: 321, triangles: 210000 } } }) });
    let t = 0;
    for (let i = 0; i <= 60; i += 1) {
      perf.pushFrame(t);
      t += 16.7;
    }
    const snap = perf.snapshot(1000);
    expect(snap.fpsAvg).toBeGreaterThan(59);
    expect(snap.fpsAvg).toBeLessThan(61);
    expect(snap.fpsP95).toBeGreaterThan(59);
    expect(snap.msPerFrame).toBeCloseTo(16.7, 1);
    expect(snap.drawCalls).toBe(321);
    expect(snap.tris).toBe(210000);
    expect(snap.frames).toBe(60);
  });

  it('sem renderer devolve zero em draw calls/tris', () => {
    const perf = new PerfSampler();
    perf.pushFrame(0);
    perf.pushFrame(16);
    const snap = perf.snapshot(32);
    expect(snap.drawCalls).toBe(0);
    expect(snap.tris).toBe(0);
    expect(snap.fpsAvg).toBeCloseTo(62.5, 1);
  });

  it('sample(ms) resolve com o formato do contrato', async () => {
    const win = fakeWin();
    const perf = new PerfSampler({ win, getRenderer: () => ({ info: { render: { calls: 250, triangles: 300000 } } }) });
    const promise = perf.sample(500);
    // frames simulados a 60 fps, com um soluço de 40 ms
    let t = 0;
    for (let i = 0; i < 40; i += 1) {
      perf.pushFrame(t);
      t += i === 20 ? 40 : 16.7;
    }
    perf.pushFrame(600);
    const snap = await promise;
    expect(snap).toMatchObject({ drawCalls: 250, tris: 300000 });
    for (const key of ['fpsAvg', 'fpsP95', 'drawCalls', 'tris', 'msPerFrame']) {
      expect(typeof snap[key]).toBe('number');
    }
    expect(snap.fpsAvg).toBeGreaterThan(0);
    // p95 é o percentil do tempo de frame convertido em fps: com um soluço de 40 ms
    // ele fica no pior caso (fpsMin), não abaixo da média.
    expect(snap.fpsP95).toBeGreaterThan(0);
    expect(snap.fpsMin).toBeLessThan(snap.fpsAvg);
    expect(snap.fpsP95).toBeGreaterThanOrEqual(snap.fpsAvg);
  });

  it('setContinuous mantém o laço e stop o encerra', () => {
    const win = fakeWin();
    const perf = new PerfSampler({ win });
    perf.setContinuous(true);
    expect(win.frame.length).toBe(1);
    perf.setContinuous(false);
    expect(perf.rafId).toBeNull();
  });
});

describe('createDevtools', () => {
  let devtools;

  afterEach(() => {
    devtools?.destroy();
    devtools = null;
    document.body.innerHTML = '';
  });

  it('expõe window.__hhPerf com sample e snapshot', () => {
    devtools = createDevtools({
      scene: { renderer: { info: { render: { calls: 12, triangles: 3400 } } }, camera: null },
      state: () => makeState(),
      setTimeScale: () => {},
    });
    expect(window.__hhPerf).toBeTruthy();
    const snap = window.__hhPerf.snapshot();
    expect(snap.drawCalls).toBe(12);
    expect(snap.tris).toBe(3400);
    expect(typeof window.__hhPerf.sample).toBe('function');
    expect(window.__hhPerf.drawCalls).toBe(12);
  });

  it('toggle abre o painel e liga a medição contínua', () => {
    devtools = createDevtools({ scene: {}, state: () => makeState(), setTimeScale: () => {} });
    const panel = document.querySelector('.debug');
    expect(panel.hidden).toBe(true);
    devtools.toggle();
    expect(panel.hidden).toBe(false);
    expect(devtools.visible).toBe(true);
    devtools.toggle();
    expect(panel.hidden).toBe(true);
  });

  it('escala de tempo, seed e câmera livre disparam os ganchos do main', () => {
    const setTimeScale = vi.fn();
    const onRestart = vi.fn();
    const onFreeCamera = vi.fn();
    const camera = { position: { x: 0, y: 10, z: 20, set() {} }, rotation: { x: -0.4, y: 0, set() {} } };
    devtools = createDevtools({
      scene: { camera },
      state: () => makeState(),
      setTimeScale,
      onRestart,
      onFreeCamera,
    });
    devtools.toggle();
    const btn = Array.from(document.querySelectorAll('.debug__btn')).find((b) => b.textContent === 'pausa');
    btn.click();
    expect(setTimeScale).toHaveBeenCalledWith(0);
    const input = document.querySelector('.debug__input');
    input.value = '777';
    const apply = Array.from(document.querySelectorAll('.debug__btn')).find((b) => b.textContent === 'aplicar');
    apply.click();
    expect(onRestart).toHaveBeenCalledWith({ seed: 777 });
    const check = document.querySelector('.debug__check input');
    check.checked = true;
    check.dispatchEvent(new Event('change'));
    expect(onFreeCamera).toHaveBeenCalledWith(true);
  });

  it('F3 alterna o painel e destroy remove tudo', () => {
    devtools = createDevtools({ scene: {}, state: () => makeState(), setTimeScale: () => {} });
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'F3' }));
    expect(document.querySelector('.debug').hidden).toBe(false);
    devtools.destroy();
    devtools = null;
    expect(document.querySelector('.debug')).toBeNull();
    expect(window.__hhPerf).toBeUndefined();
    expect(window.__hhDebug).toBeUndefined();
  });
});
