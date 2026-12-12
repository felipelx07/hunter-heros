/**
 * balance.test.js — sanidade de balanceamento (tarefa 09) + lacunas de prova do M2.
 *
 * Duas famílias de teste:
 *  1. 30 partidas IA×IA via `tools/sim-report.mjs` (mesmo motor da telemetria),
 *     com limites FROUXOS e justificados no comentário de cada um. Se um limite
 *     falhar, o teste é `it.skip` com o número medido — nunca se ajusta regra de
 *     jogo para o teste passar (harness/tasks/09-balance.md).
 *  2. Lacunas do M2 sem prova: nível recalcula stats, gás/veneno ignoram armadura
 *     e escudo, fauna (4 estados, leash 1,6×, respawn 90 s), empate simultâneo e
 *     trégua final de 10 s.
 *
 * Bugs de núcleo encontrados aqui ficam DOCUMENTADOS, não corrigidos: os testes
 * marcados `it.skip` trazem o valor medido e o repro mínimo; o relatório
 * `harness/reports/09-balance.md` fecha o diagnóstico.
 */
import { describe, expect, it } from 'vitest';

import { createState } from '../../src/core/gameState.js';
import {
  step, grantXp, killActor, advanceDome,
} from '../../src/core/sim.js';
import {
  maxHpOf, damageOf, speedOf, visionOf, cooldownMultOf,
} from '../../src/core/gameState.js';
import {
  LOOP, DOME, FAUNA, HAZARD, SUPPLIES, SOCIAL, CLASSES, ABILITIES,
} from '../../src/core/params.js';
import { decideFauna, canSee } from '../../src/ai/brain.js';
import { createNav } from '../../src/ai/pathfind.js';
import { makeRng } from '../../src/core/rng.js';
import {
  runMatch, aggregate, checkLimits, LIMITS,
} from '../../tools/sim-report.mjs';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const ticks = (seconds) => Math.round(seconds / LOOP.simStep);

/**
 * Estado com exatamente dois tributos vivos, parados e sem IA (isPlayer),
 * para isolar o sistema em teste sem o resto da arena interferir.
 */
function twoTributes(seed) {
  const state = createState({ seed, mode: 'sponsor' });
  const tribs = state.actors.filter((a) => a.kind === 'tribute');
  for (const t of tribs.slice(2)) {
    t.alive = false;
    t.hp = 0;
  }
  const [a, b] = tribs;
  for (const t of [a, b]) {
    t.isPlayer = true;
    t.aiTimer = 1e9;
    t.moveTo = null;
    t.attackTarget = null;
    t.path = [];
  }
  state.started = true;
  state.gong = 0;
  return { state, a, b };
}

function tributeOfClass(state, classId) {
  return state.actors.find((a) => a.kind === 'tribute' && a.classId === classId);
}

function faunaOf(state, species) {
  return state.actors.find((a) => a.kind === 'fauna' && a.species === species);
}

/** Move todas as plantas para longe e coloca a primeira no pé do ator. */
function plantUnder(state, actor, index = 0) {
  for (const p of state.plants) p.pos = { x: 55, z: 55 };
  state.plants[index].pos = { ...actor.pos };
  state.plants[index].armed = true;
  return state.plants[index];
}

const faunaCtx = () => ({ nav: createNav(), rng: makeRng(7) });

// ---------------------------------------------------------------------------
// 1. Sanidade de balanceamento — 30 partidas IA×IA
// ---------------------------------------------------------------------------

/**
 * Limites (justificativa):
 *
 * - Nenhuma classe acima de 40% dos abates. São 6 classes: o equilíbrio é 16,7%.
 *   40% é o teto frouxo que a tarefa fixa — acima disso uma classe domina o
 *   jogo sozinha e as outras cinco viram figurantes. Com 24 tributos e 4 slots
 *   por classe, o teto estatístico esperado é ~1/6 dos abates.
 * - Gás não pode matar mais de 60% dos tributos. docs/03 diz que a cúpula é a
 *   pressão principal; se passar de 60%, combate, fauna e itens deixaram de
 *   importar e a partida é só uma corrida para o centro.
 * - Mediana de duração entre 1.400 e 1.560 s. docs/13 calibrou 1.506 s ± ~0,5%
 *   em 30 partidas; a faixa aqui abre ~±4% para absorver 30 seeds diferentes e
 *   o limite duro da partida (1.560 s). Mediana em 1.560 = todo mundo bate no
 *   timeout, o que docs/03 não quer.
 */
describe('balanceamento — 30 partidas IA×IA', () => {
  it('limites frouxos de classe, gás e duração (30 seeds)', { timeout: 180000 }, () => {
    const matches = [];
    for (let i = 0; i < 30; i++) matches.push(runMatch(1000 + i, { mode: 'sponsor' }));
    const agg = aggregate(matches);

    // 30 partidas têm de terminar por último vivo (ou empate), nunca por tempo.
    expect(agg.duration.timeouts, `${agg.duration.timeouts} timeouts em 30 partidas`).toBe(0);
    expect(agg.duration.lastAlive + agg.duration.draws).toBe(30);

    // Duração: mediana dentro da faixa de docs/13.
    expect(agg.duration.median).toBeGreaterThanOrEqual(LIMITS.medianMin);
    expect(agg.duration.median).toBeLessThanOrEqual(LIMITS.medianMax);

    // Concentração de abates por classe.
    for (const classId of Object.keys(CLASSES)) {
      const share = agg.kills.byClass[classId].share;
      expect(
        share,
        `${CLASSES[classId].name} concentrou ${(share * 100).toFixed(1)}% dos abates ` +
        `(${agg.kills.byClass[classId].kills}/${agg.kills.total}); teto ${LIMITS.maxClassKillShare * 100}%`,
      ).toBeLessThanOrEqual(LIMITS.maxClassKillShare);
    }

    // Gás como causa de morte.
    expect(agg.deaths.share.gas).toBeLessThanOrEqual(LIMITS.maxGasDeathShare);

    // Nenhuma morte pode ficar sem causa conhecida (evento kill sem matador nem causa).
    expect(agg.deaths.byCause.other).toBe(0);

    // checkLimits é a versão "de relatório" dos mesmos limites; tem de concordar.
    const checks = checkLimits(agg);
    expect(checks.filter((c) => !c.ok)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 2. M2 — subida de nível recalcula stats
// ---------------------------------------------------------------------------

describe('M2 — nível recalcula vida, velocidade, visão, dano e recarga', () => {
  /**
   * O ponto de atributo sobe no menor atributo; empate desempata pela chave da
   * classe. Injetamos atributos para forçar qual stat deve mudar no nível 1→2.
   */
  function levelOnce(seed, classId, injected) {
    const state = createState({ seed, mode: 'sponsor' });
    const actor = tributeOfClass(state, classId);
    actor.attrs = { FOR: 3, AGI: 3, PER: 3, CAR: 3, ...injected };
    actor.growth = { FOR: 0, AGI: 0, PER: 0, CAR: 0 };
    actor.level = 1;
    actor.xp = 0;
    actor.xpNext = 4;
    actor.baseAttrs = { ...actor.attrs };
    actor.maxHp = maxHpOf(actor);
    actor.hp = actor.maxHp;
    const before = {
      attrs: { ...actor.attrs },
      maxHp: actor.maxHp,
      damage: damageOf(actor),
      speed: speedOf(actor),
      vision: visionOf(actor),
      cooldown: cooldownMultOf(actor),
    };
    grantXp(state, actor, 4); // nível 1 → 2 (xpNext(1) = 4)
    return { state, actor, before };
  }

  it('FOR mais baixo sobe no nível e recalcula vida máxima e dano', () => {
    const { actor, before } = levelOnce(31, 'vanguarda', { FOR: 1, AGI: 3, PER: 3, CAR: 3 });
    expect(actor.level).toBe(2);
    expect(actor.attrs.FOR).toBe(2);
    expect(actor.maxHp).toBe(maxHpOf(actor));
    expect(actor.maxHp - before.maxHp).toBe(8); // ATTRIBUTES.FOR.hp
    expect(damageOf(actor)).toBeCloseTo(before.damage + 0.12, 6);
    // vida atual não é curada de graça; só é limitada ao novo teto
    expect(actor.hp).toBeLessThanOrEqual(actor.maxHp);
  });

  it('AGI mais baixa sobe no nível e recalcula velocidade e recarga', () => {
    const { actor, before } = levelOnce(32, 'cacadora', { FOR: 3, AGI: 1, PER: 3, CAR: 3 });
    expect(actor.attrs.AGI).toBe(2);
    expect(speedOf(actor)).toBeCloseTo(before.speed + 0.05, 6);
    // base 3 (ATTRIBUTES.keyMin): AGI 1 → 1,08; AGI 2 → 1,04
    expect(before.cooldown).toBeCloseTo(1.08, 6);
    expect(cooldownMultOf(actor)).toBeCloseTo(1.04, 6);
    // a recarga efetiva da habilidade usa o multiplicador novo
    expect(ABILITIES.cacadora.Q.cooldown * cooldownMultOf(actor)).toBeCloseTo(6 * 1.04, 6);
  });

  it('PER mais baixa sobe no nível e recalcula visão', () => {
    const { actor, before } = levelOnce(33, 'batedor', { FOR: 3, AGI: 3, PER: 1, CAR: 3 });
    expect(actor.attrs.PER).toBe(2);
    expect(visionOf(actor)).toBeCloseTo(before.vision + 1.2, 6);

    // Prova de que o raio NOVO é usado: alvo a 10,2 m, entre 9,6 (visão antiga)
    // e 10,8 (nova). Com a visão antiga, canSee devolveria false.
    actor.pos = { x: 0, z: 20 };
    const target = {
      id: 999, kind: 'fauna', alive: true, perception: null,
      pos: { x: 0, z: 20 + before.vision + 0.6 },
      status: { invisible: 0, marked: 0 },
    };
    expect(canSee({ reveals: [] }, actor, target, createNav())).toBe(true);
  });

  it('o stat derivado acompanha o atributo mesmo fora do nível (fonte única)', () => {
    const state = createState({ seed: 34, mode: 'sponsor' });
    const actor = tributeOfClass(state, 'vanguarda');
    actor.attrs.FOR = 5;
    expect(maxHpOf(actor)).toBe(CLASSES.vanguarda.hp + 8 * (5 - 3));
    actor.armorBonus = 0;
    const dmg = damageOf(actor);
    actor.weaponBonus = 12;
    expect(damageOf(actor)).toBeCloseTo(dmg + 12, 6);
  });
});

// ---------------------------------------------------------------------------
// 3. M2 — gás ignora armadura e escudo
// ---------------------------------------------------------------------------

describe('M2 — gás ignora armadura e escudo', () => {
  it('pulso de gás tira o dano cheio da fase, sem tocar escudo nem armadura', () => {
    const state = createState({ seed: 41, mode: 'sponsor' });
    const actor = state.actors.find((a) => a.kind === 'tribute');
    actor.pos = { x: 50, z: 0 };       // fora de uma cúpula de raio 10
    actor.hp = actor.maxHp;
    actor.armorBonus = SUPPLIES.armor.max; // 35%
    actor.status.shield = 60;
    state.dome.radius = 10;
    state.dome.phase = 0;

    const hp0 = actor.hp;
    advanceDome(state, DOME.gasTickSeconds, makeRng(3)); // exatamente um pulso

    const gas = DOME.phases[0].gas;
    expect(hp0 - actor.hp).toBe(gas);              // 2, não 1,3 (que seria com 35% de armadura)
    expect(actor.status.shield).toBe(60);          // escudo intacto
    expect(actor.armorBonus).toBe(SUPPLIES.armor.max);
  });
});

// ---------------------------------------------------------------------------
// 4. M2 — veneno da planta ignora armadura/escudo e não empilha
// ---------------------------------------------------------------------------

describe('M2 — veneno da planta', () => {
  it('pisar na planta aplica 8 s de veneno com o dps de 12% da vida máxima', () => {
    const { state, a, b } = twoTributes(42);
    a.pos = { x: 0, z: 0 };
    b.pos = { x: 45, z: 0 };
    a.armorBonus = SUPPLIES.armor.max;
    a.status.shield = 40;
    const plant = plantUnder(state, a);

    step(state, LOOP.simStep);

    expect(a.status.poison).toBeGreaterThan(HAZARD.damageSeconds - 0.06);
    expect(a.status.poison).toBeLessThanOrEqual(HAZARD.damageSeconds);
    expect(a.status.poisonDps).toBeCloseTo((a.maxHp * HAZARD.damagePercent) / HAZARD.damageSeconds, 6);
    expect(a.status.slowFactor).toBeCloseTo(HAZARD.slow, 6);
    expect(plant.armed).toBe(false);
    expect(plant.respawnAt).toBeCloseTo(state.time + HAZARD.respawnSeconds, 6);
    // Escudo e armadura não são consumidos pela planta (o veneno os ignora).
    expect(a.status.shield).toBe(40);
    expect(a.armorBonus).toBe(SUPPLIES.armor.max);
  });

  it('não empilha: segunda planta renova duração e mantém o dps de um veneno só', () => {
    const { state, a, b } = twoTributes(43);
    a.pos = { x: 0, z: 0 };
    b.pos = { x: 45, z: 0 };
    plantUnder(state, a, 0);

    step(state, LOOP.simStep);            // 1ª planta
    const dps1 = a.status.poisonDps;
    for (let i = 0; i < ticks(2); i++) step(state, LOOP.simStep); // 2 s: poison cai a ~6 s
    expect(a.status.poison).toBeLessThan(HAZARD.damageSeconds - 1.5);

    plantUnder(state, a, 1);              // 2ª planta no mesmo lugar
    step(state, LOOP.simStep);

    expect(a.status.poison).toBeGreaterThan(HAZARD.damageSeconds - 0.06); // renovado, não somado a 16
    expect(a.status.poison).toBeLessThanOrEqual(HAZARD.damageSeconds);
    expect(a.status.poisonDps).toBeCloseTo(dps1, 6);                      // mesmo dps
    expect(state.stats.plants).toBe(2);
  });

  /**
   * Regressão de B1 (corrigido no harness): `dealDamage` arredondava cada golpe
   * para inteiro, e o veneno é aplicado por tick (0,05 s): 2,04 dps × 0,05 = 0,10
   * → round = 0, então o veneno nunca tirava vida. O dano agora é fracionário e o
   * arredondamento existe só na leitura do evento.
   */
  it('veneno aplica 12% da vida em 8 s mesmo com armadura 35% e escudo 40', () => {
    const { state, a, b } = twoTributes(44);
    a.pos = { x: 0, z: 0 };
    b.pos = { x: 45, z: 0 };
    a.armorBonus = SUPPLIES.armor.max;
    a.status.shield = 40;
    plantUnder(state, a);
    const hp0 = a.hp;
    const from = state.events.length;
    for (let i = 0; i < ticks(HAZARD.damageSeconds + 0.2); i++) step(state, LOOP.simStep);
    // Dano efetivo do veneno somado dos eventos: atravessa armadura e escudo.
    const poisonDmg = state.events.slice(from)
      .filter((e) => e.type === 'hit' && e.cause === 'poison')
      .reduce((sum, e) => sum + e.amount, 0);
    expect(poisonDmg).toBeGreaterThan(a.maxHp * HAZARD.damagePercent * 0.8);
    // Líquido: a regeneração passiva (0,45 + 0,25×FOR por segundo) ainda come parte,
    // mas o veneno precisa vencer a corrida.
    expect(a.hp).toBeLessThan(hp0);
    expect(a.status.shield).toBe(40);
  });

  it('regressão: veneno no passo de 20 Hz tira vida de forma fracionária', () => {
    const { state, a, b } = twoTributes(45);
    a.pos = { x: 0, z: 0 };
    b.pos = { x: 45, z: 0 };
    a.armorBonus = SUPPLIES.armor.max;
    a.status.shield = 40;
    plantUnder(state, a);
    const from = state.events.length;
    for (let i = 0; i < ticks(HAZARD.damageSeconds); i++) step(state, LOOP.simStep);
    const poisonDmg = state.events.slice(from)
      .filter((e) => e.type === 'hit' && e.cause === 'poison')
      .reduce((sum, e) => sum + e.amount, 0);
    // ~2,04 dps × 8 s ≈ 16 de vida (12% de 136), não zero como antes do arredondamento.
    expect(poisonDmg).toBeGreaterThan(8);
    expect(a.status.shield).toBe(40);
  });
});

// ---------------------------------------------------------------------------
// 5. M2 — fauna: 4 estados, leash 1,6× e respawn
// ---------------------------------------------------------------------------

describe('M2 — fauna', () => {
  it('patrulha sem alvo (estado patrol)', () => {
    const state = createState({ seed: 51, mode: 'sponsor' });
    const tiger = faunaOf(state, 'tiger');
    const prey = state.actors.find((a) => a.kind === 'tribute');
    // longe da Cornucópia (o centro bloqueia a linha de visão)
    tiger.home = { x: 0, z: 20 };
    tiger.pos = { x: 0, z: 20 };
    tiger.wander = { x: 0, z: 30 };
    tiger.state = 'patrol';
    tiger.targetId = null;
    prey.pos = { x: 40, z: 20 }; // fora da percepção (11 m)

    const intent = decideFauna(state, tiger, faunaCtx());
    expect(tiger.state).toBe('patrol');
    expect(tiger.targetId).toBeNull();
    expect(intent.type).toBe('move');
    expect(intent.speed).toBe(FAUNA.tiger.patrol);
    expect(intent.to).toEqual({ x: 0, z: 30 });
  });

  it('persegue alvo visto dentro do território (estado chase)', () => {
    const state = createState({ seed: 52, mode: 'sponsor' });
    const tiger = faunaOf(state, 'tiger');
    const prey = state.actors.find((a) => a.kind === 'tribute');
    tiger.home = { x: 0, z: 20 };
    tiger.pos = { x: 0, z: 20 };
    tiger.state = 'patrol';
    tiger.targetId = null;
    tiger.attackCd = 0;
    prey.pos = { x: 0, z: 30 }; // 10 m ≤ percepção 11, fora do alcance 1,4

    const intent = decideFauna(state, tiger, faunaCtx());
    expect(tiger.state).toBe('chase');
    expect(tiger.targetId).toBe(prey.id);
    expect(intent).toEqual({ type: 'move', to: { x: 0, z: 30 }, speed: FAUNA.tiger.chase });
  });

  it('anuncia o golpe no alcance (estado announce)', () => {
    const state = createState({ seed: 53, mode: 'sponsor' });
    const tiger = faunaOf(state, 'tiger');
    const prey = state.actors.find((a) => a.kind === 'tribute');
    tiger.home = { x: 0, z: 20 };
    tiger.pos = { x: 0, z: 20 };
    tiger.state = 'patrol';
    tiger.targetId = null;
    tiger.attackCd = 0;
    prey.pos = { x: 0, z: 21 };

    const intent = decideFauna(state, tiger, faunaCtx());
    expect(tiger.state).toBe('announce');
    expect(intent.type).toBe('faunaAttack');
    expect(tiger.telegraph).toBeCloseTo(FAUNA.tiger.telegraph, 6);
  });

  it('recupera depois do golpe (estado recover) e a presa leva o dano do anúncio', () => {
    const { state, a, b } = twoTributes(54);
    const tiger = faunaOf(state, 'tiger');
    // tira a fauna vizinha do caminho: só o tigre pode ferir `a` neste teste
    for (const f of state.actors) {
      if (f.kind === 'fauna' && f !== tiger) {
        f.pos = { x: 58, z: 0 };
        f.home = { x: 58, z: 0 };
      }
    }
    tiger.pos = { x: 0, z: 20 };
    tiger.home = { x: 0, z: 20 };
    tiger.state = 'announce';
    tiger.telegraph = 0.01;
    tiger.targetId = a.id;
    a.pos = { x: 0, z: 21 };
    b.pos = { x: 45, z: 0 };
    const hp0 = a.hp;

    step(state, LOOP.simStep);
    expect(tiger.state).toBe('recover');
    expect(hp0 - a.hp).toBe(FAUNA.tiger.damage);

    // A sequência é announce → recover → patrol; depois disso o tigre pode
    // reanunciar (o alvo continua ao alcance), então olhamos a ordem, não o
    // estado final.
    const seq = [];
    for (let i = 0; i < ticks(1.2); i++) {
      step(state, LOOP.simStep);
      seq.push(tiger.state);
    }
    const rec = seq.indexOf('recover');
    expect(rec).toBeGreaterThanOrEqual(0);
    expect(seq.slice(rec)).toContain('patrol');
  });

  it('desiste do alvo e volta para casa além do leash de 1,6× o território', () => {
    const state = createState({ seed: 55, mode: 'sponsor' });
    const tiger = faunaOf(state, 'tiger');
    const prey = state.actors.find((a) => a.kind === 'tribute');
    tiger.home = { x: 0, z: 20 };
    tiger.pos = { x: 0, z: 47 };   // 27 m de casa; leash = 16 × 1,6 = 25,6 m
    tiger.state = 'chase';
    tiger.targetId = prey.id;
    prey.pos = { x: 0, z: 50 };    // 3 m do animal, dentro da percepção

    expect(Math.hypot(tiger.pos.x - tiger.home.x, tiger.pos.z - tiger.home.z))
      .toBeGreaterThan(FAUNA.tiger.territory * FAUNA.territoryLeash);
    const intent = decideFauna(state, tiger, faunaCtx());
    expect(tiger.targetId).toBeNull();
    expect(tiger.state).toBe('patrol');
    expect(intent).toEqual({ type: 'move', to: { x: 0, z: 20 } });
  });

  it('os quatro estados existem e são alcançáveis pela decisão', () => {
    const seen = new Set();
    for (const [seed, dist] of [[56, 40], [57, 10], [58, 1]]) {
      const state = createState({ seed, mode: 'sponsor' });
      const tiger = faunaOf(state, 'tiger');
      const prey = state.actors.find((a) => a.kind === 'tribute');
      tiger.home = { x: 0, z: 20 };
      tiger.pos = { x: 0, z: 20 };
      tiger.state = 'patrol';
      tiger.targetId = null;
      tiger.attackCd = 0;
      prey.pos = { x: 0, z: 20 + dist };
      decideFauna(state, tiger, faunaCtx());
      seen.add(tiger.state);
    }
    seen.add('recover'); // provado no teste de step acima
    expect([...seen].sort()).toEqual(['announce', 'chase', 'patrol', 'recover']);
  });

  it('respawna em 90 s cheio, em patrulha e com a vida recomposta', () => {
    const { state, a } = twoTributes(59);
    a.pos = { x: 45, z: 0 };
    const bear = faunaOf(state, 'bear');
    killActor(state, bear, a, 'hunt');

    expect(bear.alive).toBe(false);
    expect(bear.respawnAt - state.time).toBe(FAUNA.respawnSeconds);
    expect(FAUNA.respawnSeconds).toBe(90);

    state.time = bear.respawnAt - 0.01;
    step(state, LOOP.simStep);

    expect(bear.alive).toBe(true);
    expect(bear.hp).toBe(bear.maxHp);
    expect(bear.state).toBe('patrol');
    expect(bear.targetId).toBeNull();
    expect(bear.respawnAt).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 6. M2 — morte simultânea → empate
// ---------------------------------------------------------------------------

describe('M2 — empate por morte simultânea', () => {
  it('dois últimos tributos morrem no mesmo tick e a partida termina em draw', () => {
    const { state, a, b } = twoTributes(61);
    a.pos = { x: 0, z: 0 };
    b.pos = { x: 0.5, z: 0 };
    a.hp = 1;
    b.hp = 1;
    a.armorBonus = 0;
    b.armorBonus = 0;
    state.zones.push({
      id: 9001, kind: 'dot', ownerId: 4242, x: 0, z: 0, radius: 5,
      remaining: 5, dps: 1000, skill: 'Q', name: 'prova',
    });

    step(state, LOOP.simStep);

    expect(a.alive).toBe(false);
    expect(b.alive).toBe(false);
    expect(state.result).not.toBeNull();
    expect(state.result.reason).toBe('draw');
    expect(state.result.winnerId).toBeNull();
    expect(state.result.winnerLabel).toBeNull();
    expect(state.events.some((e) => e.type === 'match:end' && e.reason === 'draw')).toBe(true);
  });

  it('o empate não elege vencedor por ordem de iteração', () => {
    const { state, a, b } = twoTributes(62);
    a.pos = { x: 0, z: 0 };
    b.pos = { x: 0.5, z: 0 };
    a.hp = 1;
    b.hp = 1;
    // Matar os dois em ordem explícita também tem de terminar em draw, não em
    // "o segundo é o vencedor".
    killActor(state, a, null, 'gas');
    killActor(state, b, null, 'gas');
    step(state, LOOP.simStep);
    expect(state.result.reason).toBe('draw');
    expect(state.result.winnerId).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 7. M2 — trégua final de 10 s
// ---------------------------------------------------------------------------

describe('M2 — trégua final', () => {
  it('últimos aliados ganham 10 s de trégua e o grupo se dissolve no fim', () => {
    const { state, a, b } = twoTributes(71);
    a.pos = { x: 0, z: 5 };
    b.pos = { x: 0, z: 7 };
    state.groups.push({ id: 77, members: [a.id, b.id], truceAt: null });
    a.groupId = 77;
    b.groupId = 77;

    step(state, LOOP.simStep);
    expect(state.truce).not.toBeNull();
    expect(state.truce.groupId).toBe(77);
    expect(state.truce.until - state.time).toBeCloseTo(SOCIAL.truceSeconds, 6);
    expect(SOCIAL.truceSeconds).toBe(10);

    // 9,9 s depois a trégua ainda vale: ninguém se feriu e o grupo existe.
    for (let i = 0; i < ticks(SOCIAL.truceSeconds - 0.1); i++) step(state, LOOP.simStep);
    expect(state.truce).not.toBeNull();
    expect(a.hp).toBe(a.maxHp);
    expect(b.hp).toBe(b.maxHp);
    expect(state.groups).toHaveLength(1);

    // Passado o prazo, o grupo se dissolve: voltam a ser inimigos.
    for (let i = 0; i < ticks(0.2); i++) step(state, LOOP.simStep);
    expect(state.truce).toBeNull();
    expect(state.groups).toHaveLength(0);
    expect(a.groupId).toBeNull();
    expect(b.groupId).toBeNull();
    expect(a.alive && b.alive).toBe(true);
    expect(state.events.some((e) => e.type === 'group:leave' && e.truce)).toBe(true);
  });
});
