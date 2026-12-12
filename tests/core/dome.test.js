import { describe, expect, it } from 'vitest';
import { createState } from '../../src/core/gameState.js';
import { advanceDome, domeTimeline } from '../../src/core/sim.js';
import { makeRng } from '../../src/core/rng.js';
import { DOME } from '../../src/core/params.js';

describe('cúpula (docs/03)', () => {
  it('tem 6 fases e soma 1.500 s de espera + encolhimento', () => {
    const timeline = domeTimeline();
    expect(timeline).toHaveLength(6);
    expect(timeline.at(-1).shrinkEnd).toBe(1500);
    expect(timeline.at(-1).radius).toBe(0);
    expect(timeline.map((p) => p.gas)).toEqual([2, 3, 5, 8, 12, 20]);
  });

  it('raio final 0 e gás 20, com um evento de encolhimento por fase', () => {
    const state = createState({ seed: 31, mode: 'sponsor' });
    state.actors = []; // a cúpula não depende de corpos
    const rng = makeRng(1);
    const dt = 1;
    for (let t = 0; t < 1500; t += dt) advanceDome(state, dt, rng);

    const shrinks = state.events.filter((e) => e.type === 'zone:shrink');
    expect(shrinks).toHaveLength(6);
    expect(shrinks.map((e) => Math.round(e.toRadius * 10) / 10)).toEqual([48, 37.2, 27, 16.8, 7.2, 0]);
    expect(state.dome.radius).toBeCloseTo(0, 6);
    expect(state.dome.phase).toBe(5);
    expect(DOME.phases[state.dome.phase].gas).toBe(20);
  });

  it('raio fica parado durante a espera e cai durante o encolhimento', () => {
    const state = createState({ seed: 32, mode: 'sponsor' });
    state.actors = [];
    const rng = makeRng(2);
    for (let t = 0; t < 300; t += 1) advanceDome(state, 1, rng);
    expect(state.dome.radius).toBeCloseTo(60, 6);
    for (let t = 300; t < 330; t += 1) advanceDome(state, 1, rng);
    expect(state.dome.radius).toBeLessThan(60);
    expect(state.dome.radius).toBeGreaterThan(48);
    for (let t = 330; t < 360; t += 1) advanceDome(state, 1, rng);
    expect(state.dome.radius).toBeCloseTo(48, 5);
  });

  it('gás fere quem está fora e não fere quem está dentro', () => {
    const state = createState({ seed: 33, mode: 'sponsor' });
    const tributes = state.actors.filter((a) => a.kind === 'tribute');
    const inside = tributes[0];
    const outside = tributes[1];
    inside.pos = { x: 0, z: 0 };
    outside.pos = { x: 59, z: 0 };
    inside.hp = inside.maxHp = 500;
    outside.hp = outside.maxHp = 500;
    // força cúpula pequena e um pulso de gás
    state.dome.radius = 10;
    state.dome.targetRadius = 10;
    state.dome.gasTimer = 0;
    const rng = makeRng(3);
    advanceDome(state, DOME.gasTickSeconds, rng);
    expect(outside.hp).toBeLessThan(500);
    expect(inside.hp).toBe(500);
  });
});
