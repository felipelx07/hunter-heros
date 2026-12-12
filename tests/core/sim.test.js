import { describe, expect, it } from 'vitest';
import { createState, command } from '../../src/core/gameState.js';
import { step } from '../../src/core/sim.js';
import { MATCH, LOOP, DOME } from '../../src/core/params.js';

function aliveTributes(state) {
  return state.actors.filter((a) => a.kind === 'tribute' && a.alive);
}

describe('step — abertura', () => {
  it('os 24 tributos começam vivos e parados no gongo', () => {
    const state = createState({ seed: 1000, mode: 'sponsor' });
    expect(aliveTributes(state)).toHaveLength(24);
    const start = state.actors.filter((a) => a.kind === 'tribute').map((a) => ({ ...a.pos }));

    for (let i = 0; i < Math.floor(MATCH.gongSeconds / LOOP.simStep) - 1; i++) step(state, LOOP.simStep);
    expect(state.started).toBe(false);
    for (let i = 0; i < 2; i++) step(state, LOOP.simStep);
    expect(state.started).toBe(true);
    expect(state.events.some((e) => e.type === 'match:start')).toBe(true);

    const after = state.actors.filter((a) => a.kind === 'tribute').map((a) => ({ ...a.pos }));
    expect(after).toEqual(start);
  });

  it('é determinístico com a mesma seed', () => {
    const a = createState({ seed: 909, mode: 'sponsor' });
    const b = createState({ seed: 909, mode: 'sponsor' });
    for (let i = 0; i < 600; i++) {
      step(a, LOOP.simStep);
      step(b, LOOP.simStep);
    }
    expect(JSON.stringify(a.actors)).toBe(JSON.stringify(b.actors));
    expect(a.rngState).toBe(b.rngState);
    expect(a.dome.radius).toBe(b.dome.radius);
    expect(a.time).toBe(b.time);
  });
});

describe('step — movimento e comandos', () => {
  it('move o jogador na direção do comando e para com S', () => {
    const state = createState({ seed: 5, mode: 'arena', playerClass: 'vanguarda' });
    for (let i = 0; i < Math.ceil(MATCH.gongSeconds / LOOP.simStep) + 1; i++) step(state, LOOP.simStep);
    const player = state.actors.find((a) => a.id === state.playerId);
    const start = { ...player.pos };
    command(state, { kind: 'move', to: { x: 0, z: 14 } });
    for (let i = 0; i < 60; i++) step(state, LOOP.simStep);
    expect(Math.hypot(player.pos.x, player.pos.z)).toBeLessThan(Math.hypot(start.x, start.z));

    command(state, { kind: 'stop' });
    const stopped = { ...player.pos };
    for (let i = 0; i < 20; i++) step(state, LOOP.simStep);
    expect(Math.hypot(player.pos.x - stopped.x, player.pos.z - stopped.z)).toBeLessThan(0.2);
  });

  it('ninguém atravessa a Cornucópia em 60 s de simulação', () => {
    const state = createState({ seed: 1001, mode: 'sponsor' });
    let min = Infinity;
    for (let i = 0; i < 1200; i++) {
      step(state, LOOP.simStep);
      for (const a of state.actors) {
        if (a.kind !== 'tribute' || !a.alive) continue;
        min = Math.min(min, Math.hypot(a.pos.x, a.pos.z));
      }
    }
    expect(min).toBeGreaterThanOrEqual(MATCH.corridorRadius);
    expect(min).toBeGreaterThan(MATCH.corridorRadius + MATCH.tributeRadius * 0.9);
  });

  it('ninguém sai do hexágono jogável', () => {
    const state = createState({ seed: 1002, mode: 'sponsor' });
    for (let i = 0; i < 1200; i++) step(state, LOOP.simStep);
    // o hexágono está inscrito no círculo de raio 60: a hipotenusa é o limite conservador
    for (const a of state.actors) {
      if (a.kind !== 'tribute' || !a.alive) continue;
      expect(Math.hypot(a.pos.x, a.pos.z)).toBeLessThanOrEqual(MATCH.arenaRadius + 0.001);
    }
  });

  it('estado permanece finito (sem NaN) depois de 2.000 ticks', () => {
    const state = createState({ seed: 1003, mode: 'sponsor' });
    for (let i = 0; i < 2000; i++) step(state, LOOP.simStep);
    for (const a of state.actors) {
      if (a.kind === 'plant') continue;
      expect(Number.isFinite(a.pos.x)).toBe(true);
      expect(Number.isFinite(a.pos.z)).toBe(true);
      expect(Number.isFinite(a.hp)).toBe(true);
    }
    expect(Number.isFinite(state.dome.radius)).toBe(true);
  });
});

describe('step — partida completa', () => {
  it('termina por último vivo, não por tempo, na seed 1000', { timeout: 30000 }, () => {
    const state = createState({ seed: 1000, mode: 'sponsor' });
    let ticks = 0;
    while (!state.result && ticks < 40000) {
      step(state, LOOP.simStep);
      ticks++;
    }
    expect(state.result).not.toBeNull();
    expect(state.result.reason).not.toBe('timeout');
    expect(state.result.reason).toBe('last-alive');
    expect(aliveTributes(state)).toHaveLength(1);
    expect(state.time).toBeLessThan(MATCH.limitSeconds);
    expect(state.time).toBeGreaterThan(DOME.phases.reduce((s, p) => s + p.wait, 0) * 0.6);
  });
});
