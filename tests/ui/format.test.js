// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import {
  cooldownState,
  formatAgo,
  formatCooldown,
  formatPct,
  formatPctParts,
  formatTime,
  keyLabel,
  parseTime,
  ptNumber,
  xpFloorForLevel,
  xpProgress,
  xpToNext,
} from '../../src/ui/format.js';

describe('formatTime', () => {
  it('formata MM:SS com dois dígitos', () => {
    expect(formatTime(0)).toBe('00:00');
    expect(formatTime(9)).toBe('00:09');
    expect(formatTime(78)).toBe('01:18');
    expect(formatTime(1500)).toBe('25:00');
    expect(formatTime(1560)).toBe('26:00');
  });

  it('trata negativo, NaN e fração', () => {
    expect(formatTime(-5)).toBe('00:00');
    expect(formatTime(Number.NaN)).toBe('00:00');
    expect(formatTime(59.9)).toBe('00:59');
    expect(formatTime(undefined)).toBe('00:00');
  });
});

describe('parseTime', () => {
  it('aceita MM:SS válido e recusa o resto', () => {
    expect(parseTime('01:18')).toBe(78);
    expect(parseTime('25:00')).toBe(1500);
    expect(parseTime('1:7')).toBeNull();
    expect(parseTime('x')).toBeNull();
  });
});

describe('cooldown', () => {
  it('calcula fração restante e prontidão', () => {
    const mid = cooldownState(4.5, 9);
    expect(mid.ready).toBe(false);
    expect(mid.remaining).toBe(4.5);
    expect(mid.fraction).toBeCloseTo(0.5);
    expect(cooldownState(0, 9).ready).toBe(true);
    expect(cooldownState(0, 9).fraction).toBe(0);
    expect(cooldownState(99, 9).fraction).toBe(1);
    expect(cooldownState(4, 0).ready).toBe(false);
  });

  it('rótulo curto de recarga', () => {
    expect(formatCooldown(0)).toBe('pronta');
    expect(formatCooldown(0.4)).toBe('0,4s');
    expect(formatCooldown(9.2)).toBe('9,2s');
    expect(formatCooldown(12.2)).toBe('13s');
  });
});

describe('progressão', () => {
  it('curva de XP de docs/06 fecha em 97 no nível 12', () => {
    expect(xpToNext(1)).toBe(4);
    expect(xpToNext(2)).toBe(5);
    expect(xpToNext(8)).toBe(11);
    expect(xpToNext(11)).toBe(16);
    expect(xpToNext(12)).toBe(0);
    expect(xpFloorForLevel(12)).toBe(97);
  });

  it('progresso dentro do nível', () => {
    const p = xpProgress(14, 4);
    expect(p.level).toBe(4);
    expect(p.into).toBe(0);
    expect(p.need).toBe(6);
    expect(p.pct).toBe(0);
    const q = xpProgress(17, 4);
    expect(q.into).toBe(3);
    expect(q.pct).toBeCloseTo(0.5);
    const max = xpProgress(97, 12);
    expect(max.maxed).toBe(true);
    expect(max.pct).toBe(1);
  });
});

describe('números pt-BR', () => {
  it('usa vírgula decimal e porcentagem', () => {
    expect(ptNumber(1.55, 1)).toBe('1,6');
    expect(ptNumber(Number.NaN)).toBe('0,0');
    expect(formatPct(0.2)).toBe('20%');
    expect(formatPct(0.355, 1)).toBe('35,5%');
    expect(formatPct(2)).toBe('100%');
  });

  it('separa valor e unidade (o "%" ganha peso próprio no HUD)', () => {
    expect(formatPctParts(0)).toEqual({ value: '0', unit: '%' });
    expect(formatPctParts(0.2)).toEqual({ value: '20', unit: '%' });
    expect(formatPctParts(0.355, 1)).toEqual({ value: '35,5', unit: '%' });
    expect(formatPctParts(1)).toEqual({ value: '100', unit: '%' });
    expect(formatPctParts(Number.NaN)).toEqual({ value: '0', unit: '%' });
    expect(formatPctParts(-3)).toEqual({ value: '0', unit: '%' });
  });
});

describe('tempo relativo do feed', () => {
  it('usa agora, segundos e minutos', () => {
    expect(formatAgo(0)).toBe('agora');
    expect(formatAgo(0.4)).toBe('agora');
    expect(formatAgo(1)).toBe('1s');
    expect(formatAgo(7.9)).toBe('7s');
    expect(formatAgo(59)).toBe('59s');
    expect(formatAgo(60)).toBe('1m');
    expect(formatAgo(125)).toBe('2m');
  });

  it('não mostra tempo negativo nem NaN', () => {
    expect(formatAgo(-4)).toBe('agora');
    expect(formatAgo(Number.NaN)).toBe('agora');
  });
});

describe('rótulo de tecla', () => {
  it('traduz KeyboardEvent.code para o que está impresso na tecla', () => {
    expect(keyLabel('Digit1')).toBe('1');
    expect(keyLabel('KeyF')).toBe('F');
    expect(keyLabel('KeyS')).toBe('S');
    expect(keyLabel('Tab')).toBe('Tab');
    expect(keyLabel('Escape')).toBe('Esc');
    expect(keyLabel('F3')).toBe('F3');
    expect(keyLabel('Numpad2')).toBe('2');
    expect(keyLabel('')).toBe('—');
  });
});
