import { describe, expect, it } from 'vitest';
import { createState } from '../../src/core/gameState.js';
import { decideTribute, decideFauna, canSee } from '../../src/ai/brain.js';
import { createNav } from '../../src/ai/pathfind.js';
import { makeRng } from '../../src/core/rng.js';
import { AI } from '../../src/core/params.js';

const nav = createNav();

function fresh(seed = 41) {
  const state = createState({ seed, mode: 'sponsor' });
  const tributes = state.actors.filter((a) => a.kind === 'tribute');
  // Isola a arena: deixa só os dois primeiros tributos vivos para os testes.
  for (const t of tributes.slice(2)) t.alive = false;
  return { state, a: tributes[0], b: tributes[1] };
}

describe('canSee', () => {
  it('enxerga dentro da visão e com linha de visão', () => {
    const { state, a, b } = fresh();
    a.pos = { x: 20, z: 20 };
    b.pos = { x: 26, z: 20 };
    expect(canSee(state, a, b, nav)).toBe(true);
  });

  it('não enxerga além do alcance', () => {
    const { state, a, b } = fresh();
    a.pos = { x: 20, z: 20 };
    b.pos = { x: 40, z: 20 };
    expect(canSee(state, a, b, nav)).toBe(false);
  });

  it('camuflagem esconde além de 2 m', () => {
    const { state, a, b } = fresh();
    a.pos = { x: 20, z: 20 };
    b.pos = { x: 23, z: 20 };
    b.status.invisible = 5;
    expect(canSee(state, a, b, nav)).toBe(false);
    b.pos = { x: 21, z: 20 };
    expect(canSee(state, a, b, nav)).toBe(true);
  });

  it('inimigo marcado é visto mesmo camuflado e longe', () => {
    const { state, a, b } = fresh();
    a.pos = { x: 0, z: 30 };
    b.pos = { x: 0, z: 45 };
    b.status.invisible = 5;
    b.status.marked = 5;
    expect(canSee(state, a, b, nav)).toBe(true);
  });
});

describe('decideTribute', () => {
  it('corre para dentro quando está fora da cúpula', () => {
    const { state, a } = fresh();
    state.dome.radius = 20;
    a.pos = { x: 55, z: 0 };
    a.hp = a.maxHp;
    const intent = decideTribute(state, a, { nav, rng: makeRng(1) });
    expect(intent.type).toBe('move');
    expect(Math.hypot(intent.to.x, intent.to.z)).toBeLessThan(20);
  });

  it('usa kit médico abaixo do limiar', () => {
    const { state, a, b } = fresh();
    b.alive = false;
    a.hp = a.maxHp * 0.3;
    a.medkits = 1;
    const intent = decideTribute(state, a, { nav, rng: makeRng(1) });
    expect(intent.type).toBe('heal');
  });

  it('não compra briga em desvantagem de vida', () => {
    const { state, a, b } = fresh();
    a.pos = { x: 0, z: 20 };
    b.pos = { x: 0, z: 24 };
    a.hp = a.maxHp * 0.4;
    b.hp = b.maxHp;
    state.dome.radius = 60;
    const intent = decideTribute(state, a, { nav, rng: makeRng(2) });
    expect(['move', 'idle']).toContain(intent.type);
  });

  it('ataca quando tem vantagem e a cúpula fechou', () => {
    const { state, a, b } = fresh();
    a.pos = { x: 4, z: 0 };
    b.pos = { x: 6.5, z: 0 };
    a.hp = a.maxHp;
    b.hp = b.maxHp * 0.5;
    state.dome.radius = AI.forcedEngageRadius - 1;
    const intent = decideTribute(state, a, { nav, rng: makeRng(3) });
    expect(['attack', 'skill']).toContain(intent.type);
  });

  it('propõe aliança a um vizinho quando está sozinho', () => {
    const { state, a, b } = fresh();
    a.pos = { x: 0, z: 20 };
    b.pos = { x: 4, z: 20 };
    a.hp = a.maxHp;
    a.socialCd = 0;
    for (const f of state.actors) if (f.kind === 'fauna') f.alive = false;
    let social = 0;
    const rng = makeRng(9);
    for (let i = 0; i < 20; i++) {
      const intent = decideTribute(state, a, { nav, rng });
      if (intent.type === 'social') social++;
    }
    expect(social).toBeGreaterThan(0);
  });
});

describe('decideFauna (docs/07)', () => {
  it('tigre persegue tributo dentro da percepção', () => {
    const { state, a } = fresh(51);
    const tiger = state.actors.find((x) => x.kind === 'fauna' && x.species === 'tiger');
    tiger.pos = { x: 10, z: 10 };
    tiger.home = { x: 10, z: 10 };
    a.pos = { x: 10, z: 16 };
    const intent = decideFauna(state, tiger, { nav, rng: makeRng(4) });
    expect(intent.type).toBe('move');
  });

  it('tigre anuncia o golpe quando o alvo está no alcance', () => {
    const { state, a } = fresh(52);
    const tiger = state.actors.find((x) => x.kind === 'fauna' && x.species === 'tiger');
    tiger.pos = { x: 10, z: 10 };
    tiger.home = { x: 10, z: 10 };
    tiger.attackCd = 0;
    a.pos = { x: 10, z: 11.5 };
    const intent = decideFauna(state, tiger, { nav, rng: makeRng(5) });
    expect(intent.type).toBe('faunaAttack');
    expect(tiger.state).toBe('announce');
  });

  it('lobo sem percepção definida fica em patrulha', () => {
    const { state } = fresh(53);
    const wolf = state.actors.find((x) => x.kind === 'fauna' && x.species === 'wolf');
    const intent = decideFauna(state, wolf, { nav, rng: makeRng(6) });
    expect(['idle', 'move']).toContain(intent.type);
    expect(wolf.state).toBe('patrol');
  });
});
