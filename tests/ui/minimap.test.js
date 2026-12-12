// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { MATCH } from '../../src/core/params.js';
import {
  MARKER_TINT,
  MINIMAP_SIZE,
  Minimap,
  collectMarkers,
  hexPoints,
  minimapKey,
  toPixel,
} from '../../src/ui/minimap.js';
import { buildView } from '../../src/ui/stateView.js';
import { makeState } from './_mockState.js';

/** Contexto 2D falso: registra as chamadas para provar o que foi desenhado. */
function fakeCtx() {
  const calls = [];
  const rec = (name) => (...args) => calls.push({ name, args });
  return {
    calls,
    setTransform: rec('setTransform'),
    clearRect: rec('clearRect'),
    beginPath: rec('beginPath'),
    moveTo: rec('moveTo'),
    lineTo: rec('lineTo'),
    closePath: rec('closePath'),
    arc: rec('arc'),
    fill: rec('fill'),
    stroke: rec('stroke'),
    fillText: rec('fillText'),
    setLineDash: rec('setLineDash'),
    createRadialGradient: () => ({ addColorStop() {} }),
  };
}

describe('minimapa — geometria', () => {
  it('põe o centro da arena no centro do canvas', () => {
    expect(toPixel(0, 0, 200)).toEqual([100, 100]);
  });

  it('põe a borda da arena perto da borda do canvas', () => {
    const [x] = toPixel(MATCH.arenaRadius, 0, 200);
    expect(x).toBeGreaterThan(190);
    expect(x).toBeLessThanOrEqual(200);
  });

  it('hexágono tem 6 vértices equidistantes', () => {
    const pts = hexPoints(50, 50, 20);
    expect(pts).toHaveLength(6);
    for (const [x, y] of pts) expect(Math.hypot(x - 50, y - 50)).toBeCloseTo(20, 5);
  });
});

describe('minimapa — marcadores', () => {
  const state = makeState();
  const view = buildView(state);
  const markers = collectMarkers(state, view);

  it('marca o jogador com anel e id próprio', () => {
    expect(markers.player).toHaveLength(1);
    expect(markers.player[0]).toMatchObject({ id: 1, kind: 'player', ring: true, tint: MARKER_TINT.player });
  });

  it('aliados do grupo ficam em dourado, separados dos demais', () => {
    expect(markers.allies.map((m) => m.id)).toEqual([2]);
    for (const a of markers.allies) expect(a.tint).toBe(MARKER_TINT.ally);
    // ninguém é aliado e tributo ao mesmo tempo
    const all = new Set([...markers.tributes.map((m) => m.id), ...markers.allies.map((m) => m.id)]);
    expect(all.size).toBe(markers.tributes.length + markers.allies.length);
  });

  it('tributos vivos que não são do grupo entram como tributo', () => {
    const vivos = state.actors.filter((a) => a.kind === 'tribute' && a.alive);
    expect(markers.counts.player + markers.counts.allies + markers.counts.tributes).toBe(vivos.length);
    expect(markers.tributes.length).toBeGreaterThan(15);
  });

  it('mortos não aparecem como vivos', () => {
    expect(markers.dead.length).toBe(state.actors.filter((a) => a.kind === 'tribute' && !a.alive).length);
    const idsVivos = [...markers.player, ...markers.allies, ...markers.tributes].map((m) => m.id);
    for (const d of markers.dead) expect(idsVivos).not.toContain(d.id);
  });

  it('ignora fauna (id acima dos 24 tributos)', () => {
    const ids = [...markers.player, ...markers.allies, ...markers.tributes, ...markers.dead].map((m) => m.id);
    expect(ids).not.toContain(101);
    expect(Math.max(...ids)).toBeLessThanOrEqual(MATCH.tributes);
  });

  it('traz a cúpula com raio e a Cornucópia no centro', () => {
    expect(markers.dome.r).toBeCloseTo(60, 5);
    expect(markers.cornucopia).toMatchObject({ x: 0, z: 0, kind: 'cornucopia' });
  });
});

describe('minimapa — chave de redesenho', () => {
  it('não muda quando ninguém se move', () => {
    const state = makeState();
    const a = minimapKey(collectMarkers(state, buildView(state)));
    const b = minimapKey(collectMarkers(state, buildView(state)));
    expect(a).toBe(b);
  });

  it('muda quando um aliado anda meio metro', () => {
    const state = makeState();
    const before = minimapKey(collectMarkers(state, buildView(state)));
    state.actors[1].pos = { ...state.actors[1].pos, x: state.actors[1].pos.x + 1 };
    const after = minimapKey(collectMarkers(state, buildView(state)));
    expect(after).not.toBe(before);
  });

  it('muda quando a cúpula encolhe', () => {
    const state = makeState();
    state.dome = { radius: 54, center: { x: 0, z: 0 } };
    const a = minimapKey(collectMarkers(state, buildView(state)));
    state.dome = { radius: 30, center: { x: 0, z: 0 } };
    const b = minimapKey(collectMarkers(state, buildView(state)));
    expect(a).not.toBe(b);
  });
});

describe('minimapa — desenho', () => {
  it('sem contexto 2D (happy-dom) vira no-op silencioso', () => {
    const map = new Minimap(null);
    const state = makeState();
    expect(map.update(state, buildView(state))).toBe(false);
    expect(map.stats().drawMs).toBe(0);
  });

  it('desenha arena, cúpula, Cornucópia, jogador com anel e o "N"', () => {
    const map = new Minimap(null, { size: MINIMAP_SIZE });
    map.ctx = fakeCtx();
    const state = makeState();
    const markers = collectMarkers(state, buildView(state));
    map.draw(markers);
    const names = map.ctx.calls.map((c) => c.name);
    expect(names).toContain('clearRect');
    expect(names).toContain('fillText');
    expect(map.ctx.calls.find((c) => c.name === 'fillText').args[0]).toBe('N');
    // anel do jogador = um arc com raio maior que o ponto
    const arcs = map.ctx.calls.filter((c) => c.name === 'arc').map((c) => c.args[2]);
    expect(Math.max(...arcs)).toBeGreaterThanOrEqual(6);
    // arena, anéis e cúpula são hexágonos: 6 vértices cada (1 moveTo + 5 lineTo)
    expect(names.filter((n) => n === 'closePath').length).toBeGreaterThanOrEqual(4);
    expect(names.filter((n) => n === 'lineTo').length).toBeGreaterThanOrEqual(20);
  });

  it('um redesenho fica bem abaixo de 1 ms de chamadas', () => {
    const map = new Minimap(null, { size: MINIMAP_SIZE });
    map.ctx = fakeCtx();
    const state = makeState();
    const view = buildView(state);
    map.update(state, view);
    const stats = map.stats();
    expect(stats.drawMs).toBeLessThan(1);
    expect(stats.draws).toBe(1);
    // mesmo estado não redesenha
    expect(map.update(state, view)).toBe(false);
    expect(map.stats().draws).toBe(1);
  });
});
