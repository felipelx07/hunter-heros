// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import {
  ABILITY_KEYS,
  codeToAbility,
  codeToAction,
  commandForKey,
  controlRows,
  hudHints,
} from '../../src/ui/keymap.js';
import { KEYS } from '../../src/core/params.js';

describe('conversão de tecla', () => {
  it('mapeia Q/W/E/R na ordem de params.KEYS', () => {
    expect(ABILITY_KEYS).toEqual(['Q', 'W', 'E', 'R']);
    expect(codeToAbility('KeyQ')).toBe('Q');
    expect(codeToAbility('KeyW')).toBe('W');
    expect(codeToAbility('KeyE')).toBe('E');
    expect(codeToAbility('KeyR')).toBe('R');
    expect(codeToAbility('q')).toBe('Q');
    expect(codeToAbility('r')).toBe('R');
  });

  it('ignora teclas fora da barra e lixo', () => {
    expect(codeToAbility('Digit1')).toBeNull();
    expect(codeToAbility('KeyF')).toBeNull();
    expect(codeToAbility('')).toBeNull();
    expect(codeToAbility(null)).toBeNull();
    expect(codeToAbility(42)).toBeNull();
  });

  it('mapeia ações utilitárias', () => {
    expect(codeToAction('Digit1')).toBe('medkit');
    expect(codeToAction('KeyF')).toBe('social');
    expect(codeToAction('KeyS')).toBe('stop');
    expect(codeToAction('Tab')).toBe('scoreboard');
    expect(codeToAction('Escape')).toBe('pause');
    expect(codeToAction('Esc')).toBe('pause');
    expect(codeToAction('KeyQ')).toBeNull();
  });

  it('monta comando pronto', () => {
    expect(commandForKey('KeyE')).toEqual({ kind: 'skill', skill: 'E', key: 'E' });
    expect(commandForKey('Digit1')).toEqual({ kind: 'medkit' });
    expect(commandForKey('KeyF')).toEqual({ kind: 'social' });
    expect(commandForKey('Tab')).toBeNull();
  });

  it('documenta as mesmas teclas que o HUD usa', () => {
    const rows = controlRows();
    expect(rows.length).toBeGreaterThanOrEqual(8);
    const text = rows.map((r) => r.keys).join(' | ');
    expect(text).toContain('Q W E R');
    expect(text).toContain('Tab');
    expect(text).toContain('Esc');
  });

  it('as dicas do rodapé saem de KEYS: kit médico é a tecla 1', () => {
    const hints = hudHints();
    expect(hints).toHaveLength(5);
    expect(hints.map((h) => h.keys)).toEqual(['Tab', '1', 'F', 'S', 'F3']);
    const kit = hints.find((h) => h.label === 'kit médico');
    expect(kit.code).toBe(KEYS.medkit);
    expect(kit.keys).toBe('1');
    // o texto antigo dizia "I kit" (letra I); nada de "I" como tecla
    expect(hints.map((h) => `${h.keys} ${h.label}`).join(' · ')).not.toMatch(/\bI\b/);
  });

  it('a tela de controles usa a mesma tecla do kit', () => {
    const row = controlRows().find((r) => r.action.includes('kit médico'));
    expect(row.keys).toBe('1');
  });
});
