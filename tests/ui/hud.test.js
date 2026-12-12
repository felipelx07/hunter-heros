// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHud } from '../../src/ui/hud.js';
import { killEvent, makeState } from './_mockState.js';

function mount() {
  document.body.innerHTML = '<div id="hud-root"></div><div id="screen-root"></div>';
  return {
    hud: document.getElementById('hud-root'),
    screen: document.getElementById('screen-root'),
  };
}

function press(code, type = 'keydown') {
  window.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true, cancelable: true }));
}

describe('createHud', () => {
  let roots;
  let state;
  let commands;
  let hud;

  beforeEach(() => {
    roots = mount();
    state = makeState();
    commands = [];
    hud = createHud(roots, { state: () => state, onCommand: (cmd) => commands.push(cmd) });
    hud.setKeysEnabled(true); // nos testes de HUD ele é o único consumidor de input
  });

  afterEach(() => {
    hud?.destroy();
    hud = null;
    document.body.innerHTML = '';
  });

  it('monta uma vez: vivos, cúpula, relógio e cartão', () => {
    hud.sync(state);
    expect(roots.hud.querySelector('.hud__alive').textContent).toBe('23');
    expect(roots.hud.querySelector('.hud__alive-total').textContent).toBe('/24');
    expect(roots.hud.querySelector('.dome__phase').textContent).toBe('CÚPULA · FASE 1/6');
    expect(roots.hud.querySelector('.dome__clock').textContent).toBe('02:00');
    expect(roots.hud.querySelector('.dome__timer').textContent).toBe('03:00');
    expect(roots.hud.querySelector('.card__name').textContent).toBe('Brasa');
    expect(roots.hud.querySelector('.card__class').textContent).toBe('Vanguarda');
    expect(roots.hud.querySelector('.card__kills').textContent).toBe('2');
    expect(roots.hud.querySelector('.hud__group').textContent).toBe('GRUPO #1 · 2/3');
    expect(roots.hud.querySelectorAll('.ability')).toHaveLength(4);
  });

  it('mantém dano residual separado do escudo e sinaliza vida abaixo de 30%', () => {
    hud.sync(state);
    const card = roots.hud.querySelector('.card');
    const power = (selector) => card.querySelector(selector)?.style.getPropertyValue('--bar');
    expect(power('.card__shield-fill')).toBe('29.2%');
    state.actors[0].hp = 30;
    hud.sync(state);
    expect(power('.card__hp-fill')).toBe('25.0%');
    expect(power('.card__hp-ghost')).toBe('60.0%');
    expect(card.classList.contains('is-low')).toBe(true);
    state.time += 1;
    state.actors[0].status.shieldSeconds = 0;
    hud.sync(state);
    expect(power('.card__hp-ghost')).toBe('25.0%');
    expect(power('.card__shield-fill')).toBe('0.0%');
  });

  it('sincroniza a 10 Hz, não a cada frame', () => {
    hud.sync(state);
    state.actors[0].hp = 10;
    hud.sync(state, 0.05);
    expect(roots.hud.querySelector('.card__hp-text').textContent).not.toBe('10 / 120');
    hud.sync(state, 0.05);
    expect(roots.hud.querySelector('.card__hp-text').textContent).toBe('10 / 120');
  });

  it('não cria nós por sincronização (pool fixo)', () => {
    hud.sync(state);
    const before = roots.hud.querySelectorAll('*').length;
    for (let i = 0; i < 60; i += 1) hud.sync(state, 0.1);
    const after = roots.hud.querySelectorAll('*').length;
    expect(after).toBe(before);
  });

  it('custo médio do sync fica abaixo de 5 ms no mock', () => {
    hud.sync(state);
    const t0 = performance.now();
    for (let i = 0; i < 400; i += 1) hud.sync(state, 0.1);
    const per = (performance.now() - t0) / 400;
    // eslint-disable-next-line no-console
    console.info(`[hud] sync médio ${per.toFixed(3)} ms (10 Hz, happy-dom)`);
    expect(per).toBeLessThan(5);
  });

  it('mostra recarga da habilidade e deixa pronta a que não tem espera', () => {
    hud.sync(state);
    const q = roots.hud.querySelector('.ability[data-skill="Q"]');
    const w = roots.hud.querySelector('.ability[data-skill="W"]');
    expect(q.classList.contains('is-cooling')).toBe(true);
    expect(q.querySelector('.ability__cd').textContent).toBe('4,5s');
    expect(q.querySelector('.ability__veil').style.getPropertyValue('--bar')).toBe('50.0%');
    expect(w.classList.contains('is-ready')).toBe(true);
    expect(w.querySelector('.ability__cd').textContent).toBe('');
  });

  it('clique na habilidade e tecla Q/W/E/R viram comando de skill', () => {
    hud.sync(state);
    roots.hud.querySelector('.ability[data-skill="E"]').click();
    expect(commands.at(-1)).toMatchObject({ kind: 'skill', skill: 'E' });
    press('KeyR');
    expect(commands.at(-1)).toMatchObject({ kind: 'skill', skill: 'R', source: 'key' });
  });

  it('teclas de jogo ficam desligadas por padrão para não duplicar o main', () => {
    hud.destroy();
    hud = createHud(roots, { state: () => state, onCommand: (cmd) => commands.push(cmd) });
    press('KeyQ');
    press('Digit1');
    expect(commands).toHaveLength(0);
    press('Tab');
    expect(roots.screen.querySelector('.screen--score').hidden).toBe(false);
    press('Tab', 'keyup');
    hud.setKeysEnabled(true);
    press('KeyQ');
    expect(commands.at(-1)).toMatchObject({ kind: 'skill', skill: 'Q', key: 'Q' });
  });

  it('tecla 1 usa kit e F aciona social', () => {
    press('Digit1');
    press('KeyF');
    expect(commands.map((c) => c.kind)).toEqual(['medkit', 'social']);
  });

  it('Tab abre e fecha o placar dos 24', () => {
    hud.sync(state);
    press('Tab');
    const score = roots.screen.querySelector('.screen--score');
    expect(score).toBeTruthy();
    expect(score.hidden).toBe(false);
    expect(score.querySelectorAll('.score__row')).toHaveLength(24);
    const rows = Array.from(score.querySelectorAll('.score__row'));
    expect(rows.at(-1).classList.contains('is-dead')).toBe(true);
    press('Tab', 'keyup');
    expect(score.hidden).toBe(true);
  });

  it('feed consome cada evento uma vez', () => {
    state.events.push(killEvent(120, 1, 2));
    hud.sync(state);
    hud.sync(state, 0.1);
    hud.sync(state, 0.1);
    const visible = Array.from(roots.hud.querySelectorAll('.feed__row')).filter((r) => !r.hidden);
    expect(visible).toHaveLength(1);
    expect(visible[0].textContent).toContain('Brasa');
    expect(visible[0].textContent).toContain('abateu');
    expect(visible[0].textContent).toContain('Lira');
  });

  it('pushEvents alimenta o feed e o áudio quando o main já drenou a fila', () => {
    const audio = { playEvent: vi.fn() };
    hud.bindAudio(audio);
    state.events.length = 0;
    const events = [
      { type: 'kill', at: 120, killerId: 1, killerLabel: 'Brasa', label: 'Lira' },
      { type: 'feed', at: 121, text: 'A cúpula encolhe (fase 2)' },
    ];
    expect(hud.pushEvents(events)).toBe(2);
    expect(hud.pushEvents(events)).toBe(0); // mesma fila não repete
    expect(audio.playEvent).toHaveBeenCalledTimes(4);
    hud.sync(state);
    const visible = Array.from(roots.hud.querySelectorAll('.feed__row')).filter((r) => !r.hidden);
    const killRow = visible.find((r) => r.textContent.includes('Brasa'));
    expect(killRow).toBeTruthy();
    expect(killRow.textContent).toContain('abateu');
    expect(killRow.textContent).toContain('Lira');
    expect(visible.some((r) => r.textContent.includes('A cúpula encolhe'))).toBe(true);
  });

  it('Esc abre a pausa e Esc de novo fecha', () => {
    press('Escape');
    const pause = roots.screen.querySelector('.screen--pause');
    expect(pause.hidden).toBe(false);
    expect(roots.hud.classList.contains('hud--muted')).toBe(true);
    press('Escape');
    expect(pause.hidden).toBe(true);
    expect(roots.hud.classList.contains('hud--muted')).toBe(false);
  });

  it('showScreen esconde o HUD nas telas cheias', () => {
    hud.showScreen('select', { mode: 'arena' });
    expect(roots.hud.classList.contains('hud--hidden')).toBe(true);
    expect(roots.screen.querySelector('.screen--select')).toBeTruthy();
    hud.showScreen(null);
    expect(roots.hud.classList.contains('hud--hidden')).toBe(false);
  });

  it('destroy limpa raízes e listeners', () => {
    hud.sync(state);
    hud.destroy();
    hud = null;
    expect(roots.hud.children).toHaveLength(0);
    expect(roots.screen.children).toHaveLength(0);
    state.actors[0].hp = 1;
    press('KeyQ');
    expect(commands).toHaveLength(0);
  });

  it('mede o relógio em 25:00 de limite', () => {
    state.time = 1560;
    hud.sync(state);
    expect(roots.hud.querySelector('.dome__clock').textContent).toBe('26:00');
    expect(roots.hud.querySelector('.dome__total').textContent).toBe('/ 26:00');
  });

  // ------------------------------------------------------------ polimento 06
  it('armadura sai como valor + unidade, não como "0X"', () => {
    hud.sync(state);
    expect(roots.hud.querySelector('.card__armor').textContent).toBe('20');
    expect(roots.hud.querySelector('.card__unit').textContent).toBe('%');
    const cell = roots.hud.querySelector('.card__armor').closest('.card__stat');
    expect(cell.textContent).toBe('armadura20%');
    expect(cell.querySelector('.card__stat-label').textContent).toBe('armadura');
  });

  it('armadura zero continua legível (0 + % em nós separados)', () => {
    state.actors[0].armor = 0;
    hud.sync(state);
    expect(roots.hud.querySelector('.card__armor').textContent).toBe('0');
    expect(roots.hud.querySelector('.card__unit').textContent).toBe('%');
  });

  it('topo central tem hierarquia: fase de contexto, relógio dominante, contagem subordinada', () => {
    hud.sync(state);
    const dome = roots.hud.querySelector('.dome');
    expect(dome.querySelector('.dome__head .dome__phase').textContent).toBe('CÚPULA · FASE 1/6');
    expect(dome.querySelector('.dome__primary .dome__clock').textContent).toBe('02:00');
    expect(dome.querySelector('.dome__primary .dome__total').textContent).toBe('/ 26:00');
    // a barra fica entre o relógio e a contagem: uma linha, não três empilhadas
    expect(Array.from(dome.children).map((n) => n.className)).toEqual([
      'dome__head',
      'dome__primary',
      'dome__bar',
      'dome__next',
      'dome__warn',
    ]);
    expect(dome.querySelector('.dome__warn').hidden).toBe(true);
    expect(dome.querySelector('.dome__next .dome__timer').textContent).toBe('03:00');
  });

  it('as dicas usam a tecla 1 do kit e viram cápsulas legíveis', () => {
    const hints = Array.from(roots.hud.querySelectorAll('.hint')).map((h) => [
      h.querySelector('.hint__key').textContent,
      h.querySelector('.hint__label').textContent,
    ]);
    expect(hints).toEqual([
      ['Tab', 'placar'],
      ['1', 'kit médico'],
      ['F', 'aliança'],
      ['S', 'parar'],
      ['F3', 'debug'],
    ]);
    const keys = roots.hud.querySelector('.hud__keys');
    expect(keys.textContent).not.toMatch(/\bI kit\b/);
    expect(keys.querySelectorAll('.hint__key')).toHaveLength(5);
  });

  it('minimapa tem legenda de jogador, aliado, tributo e cúpula', () => {
    const legend = roots.hud.querySelector('.minimap__legend');
    expect(Array.from(legend.querySelectorAll('.legend__label')).map((n) => n.textContent)).toEqual([
      'você',
      'aliado',
      'tributo',
      'cúpula',
    ]);
    expect(legend.querySelectorAll('.legend__dot')).toHaveLength(4);
    expect(roots.hud.querySelector('.minimap__cap').textContent).toContain('ARENA');
  });

  it('cada habilidade tem ícone SVG próprio, não um glifo de texto', () => {
    hud.sync(state);
    const icons = Array.from(roots.hud.querySelectorAll('.ability__icon svg'));
    expect(icons).toHaveLength(4);
    const formas = icons.map((svg) => Array.from(svg.children).map((n) => n.getAttribute('d')).join('|'));
    expect(new Set(formas).size).toBe(4);
  });

  it('feed mostra ícone por tipo e tempo relativo que anda com o relógio', () => {
    state.events.push(killEvent(120, 1, 2));
    hud.sync(state);
    const row = Array.from(roots.hud.querySelectorAll('.feed__row')).find((r) => !r.hidden);
    expect(row.querySelector('.feed__icon')).toBeTruthy();
    expect(row.querySelector('.feed__ago').textContent).toBe('agora');
    state.time = 126;
    hud.sync(state);
    expect(row.querySelector('.feed__ago').textContent).toBe('6s');
  });
});
