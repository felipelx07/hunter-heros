// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { matchSummary, sortScoreboard } from '../../src/ui/scoreboard.js';
import { makeState } from './_mockState.js';

describe('ordenação do placar', () => {
  it('vivos primeiro, por abates ↓, nível ↓ e id ↑', () => {
    const actors = [
      { id: 5, alive: true, kills: 1, level: 3, hp: 50, maxHp: 100 },
      { id: 2, alive: true, kills: 4, level: 2, hp: 10, maxHp: 100 },
      { id: 9, alive: true, kills: 4, level: 3, hp: 90, maxHp: 100 },
      { id: 1, alive: false, kills: 9, level: 5, hp: 0, maxHp: 100 },
    ];
    expect(sortScoreboard(actors).map((a) => a.id)).toEqual([9, 2, 5, 1]);
  });

  it('mortos vão para o fim mesmo com muitos abates', () => {
    const actors = makeState().actors;
    const order = sortScoreboard(actors);
    const deadIndex = order.findIndex((a) => !a.alive);
    const lastAlive = order.map((a) => a.alive).lastIndexOf(true);
    expect(deadIndex).toBeGreaterThan(lastAlive);
  });

  it('empate total cai no id e o jogador não muda de posição sozinho', () => {
    const actors = [
      { id: 8, alive: true, kills: 0, level: 1, hp: 10, maxHp: 10 },
      { id: 3, alive: true, kills: 0, level: 1, hp: 10, maxHp: 10 },
      { id: 4, alive: true, kills: 0, level: 1, hp: 10, maxHp: 10 },
    ];
    expect(sortScoreboard(actors).map((a) => a.id)).toEqual([3, 4, 8]);
    expect(sortScoreboard(actors, 8).map((a) => a.id)).toEqual([8, 3, 4]);
  });

  it('não mexe no array original', () => {
    const actors = makeState().actors;
    const before = actors.map((a) => a.id);
    sortScoreboard(actors);
    expect(actors.map((a) => a.id)).toEqual(before);
  });
});

describe('resumo de fim de partida', () => {
  it('identifica vencedor, MVP e duração', () => {
    const state = makeState();
    const actors = state.actors.map((a) => (a.id === 24 ? { ...a, alive: true, hp: 30 } : { ...a, alive: false }));
    const summary = matchSummary(actors, 1, 903);
    expect(summary.winnerId).toBe(24);
    expect(summary.alive).toBe(1);
    expect(summary.timeText).toBe('15:03');
    expect(summary.mvp).toBeTruthy();
  });

  it('sem sobrevivente único não inventa vencedor', () => {
    const actors = makeState().actors.map((a) => ({ ...a, alive: false }));
    const summary = matchSummary(actors, 1, 60);
    expect(summary.winnerId).toBeNull();
    expect(summary.alive).toBe(0);
  });
});
