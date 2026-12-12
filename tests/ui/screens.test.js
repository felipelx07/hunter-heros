// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHud } from '../../src/ui/hud.js';
import { makeState } from './_mockState.js';

function byText(root, selector, text) {
  return Array.from(root.querySelectorAll(selector)).find((n) => n.textContent.includes(text));
}

describe('telas', () => {
  let roots;
  let state;
  let actions;
  let commands;
  let hud;

  beforeEach(() => {
    document.body.innerHTML = '<div id="hud-root"></div><div id="screen-root"></div>';
    roots = { hud: document.getElementById('hud-root'), screen: document.getElementById('screen-root') };
    state = makeState();
    actions = [];
    commands = [];
    hud = createHud(roots, {
      state: () => state,
      onCommand: (cmd) => commands.push(cmd),
      onScreenAction: (action) => actions.push(action),
    });
  });

  afterEach(() => {
    hud?.destroy();
    hud = null;
    document.body.innerHTML = '';
  });

  it('abertura leva à seleção de campeão pelo painel do jogador', () => {
    hud.showScreen('open');
    const open = roots.screen.querySelector('.screen--open');
    expect(open).toBeTruthy();
    expect(open.querySelector('.logo__title').textContent).toBe('HUNTER HERO’S');
    byText(open, '.open-panel', 'JOGADOR DA ARENA').click();
    expect(roots.screen.querySelector('.screen--select').hidden).toBe(false);
    expect(open.hidden).toBe(true);
  });

  it('os dois painéis pintados são botões acessíveis no mesmo quadro da arte', () => {
    hud.showScreen('open');
    const stage = roots.screen.querySelector('.open-art');
    const hotspots = Array.from(stage?.querySelectorAll('button.open-panel') ?? []);
    expect(hotspots.map((b) => b.querySelector('.mode-card__title').textContent)).toEqual([
      'JOGADOR DA ARENA', 'TELESPECTADOR & PATROCINADOR',
    ]);
    // o painel do telespectador começa a partida de patrocínio direto, sem tela intermediária
    hotspots[1].click();
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ type: 'start', mode: 'sponsor' });
  });

  it('modo jogador leva à seleção com 6 classes e 4 slots cada', () => {
    hud.showScreen('mode', { mode: 'arena' });
    byText(roots.screen, '.mode-card', 'JOGADOR DA ARENA').click();
    const select = roots.screen.querySelector('.screen--select');
    expect(select.hidden).toBe(false);
    expect(select.querySelectorAll('.class-card')).toHaveLength(6);
    expect(select.querySelectorAll('.slot')).toHaveLength(24);
    expect(select.querySelector('.select-detail').textContent).toContain('Brasa');
    expect(select.querySelector('.select-detail').textContent).toContain('Investida');
  });

  it('escolher outro slot e confirmar emite start', () => {
    hud.showScreen('select', { mode: 'arena' });
    const select = roots.screen.querySelector('.screen--select');
    select.querySelector('.slot[data-id="5"]').click();
    expect(select.querySelector('.slot[data-id="5"]').classList.contains('is-selected')).toBe(true);
    expect(select.querySelector('.slot[data-id="1"]').classList.contains('is-selected')).toBe(false);
    select.querySelector('.btn--primary').click();
    expect(actions.at(-1)).toEqual({ type: 'start', mode: 'arena', playerId: 5, classId: 'lanceiro' });
  });

  it('telespectador começa sem escolher campeão', () => {
    hud.showScreen('mode', { mode: 'sponsor' });
    byText(roots.screen, '.mode-card', 'TELESPECTADOR').click();
    expect(actions.at(-1)).toEqual({ type: 'start', mode: 'sponsor', playerId: null });
  });

  it('controles listam as teclas e voltam', () => {
    hud.showScreen('controls');
    const controls = roots.screen.querySelector('.screen--controls');
    expect(controls.textContent).toContain('Q W E R');
    expect(controls.textContent).toContain('Tab');
    expect(controls.textContent).toContain('F3');
    byText(controls, '.btn', 'VOLTAR').click();
    expect(roots.screen.querySelector('.screen--open').hidden).toBe(false);
  });

  it('pausa controla volume e abandono', () => {
    hud.showScreen('pause');
    const pause = roots.screen.querySelector('.screen--pause');
    const slider = pause.querySelector('.slider');
    slider.value = '40';
    slider.dispatchEvent(new Event('input'));
    expect(actions.at(-1)).toEqual({ type: 'volume', value: 0.4 });
    byText(pause, '.btn', 'RETOMAR').click();
    expect(roots.screen.querySelector('.screen--pause').hidden).toBe(true);
    expect(actions.at(-1)).toEqual({ type: 'resume' });
    hud.showScreen('pause');
    byText(roots.screen.querySelector('.screen--pause'), '.btn', 'ABANDONAR').click();
    expect(actions.at(-1)).toEqual({ type: 'quit' });
    expect(roots.screen.querySelector('.screen--open').hidden).toBe(false);
  });

  it('fim de partida mostra vencedor e botões', () => {
    const winner = state.actors[3];
    state.actors.forEach((a) => {
      a.alive = a.id === winner.id;
      a.hp = a.id === winner.id ? 25 : 0;
    });
    state.time = 903;
    hud.showScreen('end');
    const end = roots.screen.querySelector('.screen--end');
    expect(end.querySelector('.end__title').textContent).toBe('DERROTA');
    expect(end.querySelector('.end__sub').textContent).toContain('Iara');
    expect(end.querySelector('.end__stat-value').textContent).toBe('15:03');
    byText(end, '.btn', 'JOGAR NOVAMENTE').click();
    expect(actions.at(-1)).toEqual({ type: 'restart' });
  });

  it('vitória muda o título', () => {
    state.actors.forEach((a) => {
      a.alive = a.id === 1;
      a.hp = a.id === 1 ? 50 : 0;
    });
    hud.showScreen('end');
    expect(roots.screen.querySelector('.screen--end .end__title').textContent).toBe('VITÓRIA');
  });

  it('fim por tempo com vários vivos não vira "sem sobreviventes"', () => {
    state.actors.forEach((a) => {
      a.alive = a.id <= 3;
      a.hp = a.alive ? 40 : 0;
    });
    hud.showScreen('end');
    const title = roots.screen.querySelector('.screen--end .end__title').textContent;
    expect(title).toBe('PARTIDA ENCERRADA');
    expect(roots.screen.querySelector('.end__sub').textContent).toContain('3 de 24');
  });

  it('art hook troca o CSS var da tela', () => {
    hud.setArt('open', '/assets/ui/01_abertura.jpg');
    expect(roots.screen.style.getPropertyValue('--art-open')).toContain('01_abertura.jpg');
    hud.setArt('open', null);
    expect(roots.screen.style.getPropertyValue('--art-open')).toBe('none');
  });
});
