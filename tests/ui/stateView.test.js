// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import {
  buildView,
  domeFromTime,
  readAlive,
  readDome,
  readGroup,
  tributesOf,
} from '../../src/ui/stateView.js';
import { makeState } from './_mockState.js';

describe('leitura do estado', () => {
  it('conta só tributos (ignora fauna) e vivos', () => {
    const state = makeState();
    expect(tributesOf(state)).toHaveLength(24);
    expect(readAlive(state)).toEqual({ alive: 23, total: 24 });
  });

  it('deriva a cúpula do relógio quando state.dome não existe', () => {
    const state = makeState({ time: 420 });
    const dome = readDome(state);
    expect(dome.phaseNumber).toBe(2);
    expect(dome.timeLeft).toBeCloseTo(180); // fase 2 começa em 360 s e espera 240 s
    expect(dome.radius).toBeCloseTo(48); // 80% do raio inicial
    expect(dome.gasDps).toBe(3);
    expect(dome.shrinking).toBe(false);
  });

  it('fase final fecha o raio em zero', () => {
    const dome = domeFromTime(1500);
    expect(dome.phaseNumber).toBe(6);
    expect(dome.radius).toBe(0);
    expect(dome.gasDps).toBe(20);
  });

  it('respeita state.dome quando o núcleo fornece', () => {
    const state = makeState({ dome: { phaseIndex: 2, radius: 27, timeLeft: 42, shrinking: true, gasDps: 5 } });
    const dome = readDome(state);
    expect(dome.phaseNumber).toBe(3);
    expect(dome.radius).toBe(27);
    expect(dome.timeLeft).toBe(42);
    expect(dome.shrinking).toBe(true);
  });

  it('monta o cartão do jogador com campos do contrato', () => {
    const view = buildView(makeState());
    expect(view.clock).toBe(120);
    expect(view.player.id).toBe(1);
    expect(view.player.label).toBe('Brasa');
    expect(view.player.classId).toBe('vanguarda');
    expect(view.player.kills).toBe(2);
    expect(view.player.kits).toBe(2);
    expect(view.player.weapon.name).toBe('Machado Rúnico');
    expect(view.player.armor).toBeCloseTo(0.2);
    expect(view.player.status.map((s) => s.key)).toEqual(['slow', 'shield']);
    expect(view.group).toEqual({ id: 1, size: 2, max: 3 });
  });

  it('tolera estado magro (sem dome, sem groups, sem kills)', () => {
    const state = makeState({ dome: undefined, groups: undefined, playerId: undefined, time: undefined });
    const view = buildView(state);
    expect(view.clock).toBeNull();
    expect(view.player.id).toBe(1);
    expect(view.dome.timeLeft).toBeNull();
    expect(view.group).toEqual({ id: 1, size: 2, max: 3 });
    expect(readGroup(state, null)).toBeNull();
  });

  it('aceita actor como fonte de grupo quando groups não existe', () => {
    const state = makeState({ groups: undefined });
    const view = buildView(state);
    expect(view.group).toEqual({ id: 1, size: 2, max: 3 });
  });

  it('lê abates da tabela do estado quando o ator não tem', () => {
    const state = makeState({ kills: { 1: 7 } });
    delete state.actors[0].kills;
    expect(buildView(state).player.kills).toBe(7);
  });

  it('aceita os campos do núcleo real (medkits, weaponBonus, armorBonus, status com durações)', () => {
    const state = makeState();
    const p = state.actors[0];
    delete p.kits;
    delete p.weapon;
    delete p.armor;
    p.medkits = 3;
    p.weaponBonus = 8;
    p.armorBonus = 0.2;
    p.status = { slow: 2, slowFactor: 0.4, shield: 35, shieldSeconds: 3.5, poison: 0, poisonDps: 0 };
    const view = buildView(state);
    expect(view.player.kits).toBe(3);
    expect(view.player.weapon.name).toBe('+8 de dano');
    expect(view.player.armor).toBeCloseTo(0.2);
    expect(view.player.status).toEqual([
      { key: 'slow', seconds: 2 },
      { key: 'shield', seconds: 3.5 },
    ]);
  });

  it('lê grupo no formato do núcleo (members) e resultado da partida', () => {
    const state = makeState({
      groups: [{ id: 77, members: [1, 5, 9] }],
      result: { reason: 'last-alive', winnerId: 5, winnerLabel: 'Doran', at: 900 },
    });
    const view = buildView(state);
    expect(view.group).toEqual({ id: 77, size: 3, max: 3 });
    expect(view.match.over).toBe(true);
    expect(view.match.winnerId).toBe(5);
    expect(view.match.winnerLabel).toBe('Doran');
    expect(view.match.reason).toBe('last-alive');
  });

  it('integra com o createState real do núcleo', async () => {
    const { createState } = await import('../../src/core/gameState.js');
    const { step } = await import('../../src/core/sim.js');
    const state = createState({ seed: 11, mode: 'arena', playerClass: 'cacadora' });
    const view = buildView(state);
    expect(view.alive).toBe(24);
    expect(view.player.id).toBe(2);
    expect(view.player.classId).toBe('cacadora');
    expect(view.player.maxHp).toBeGreaterThan(0);
    expect(view.dome.phaseNumber).toBe(1);
    expect(view.dome.timeLeft).toBeGreaterThan(0);
    for (let i = 0; i < 20 * 30; i += 1) step(state, 1 / 20);
    const later = buildView(state);
    expect(later.clock).toBeGreaterThan(29);
    expect(later.dome.timeLeft).toBeLessThan(view.dome.timeLeft);
    expect(later.player.kits).toBeGreaterThanOrEqual(0);
  });
});
