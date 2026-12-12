import { describe, expect, it } from 'vitest';
import { createState, command, rollAttributes } from '../../src/core/gameState.js';
import { makeRng } from '../../src/core/rng.js';
import { ATTRIBUTES, CLASSES, MATCH, ROSTER } from '../../src/core/params.js';

describe('createState', () => {
  const state = createState({ seed: 1000, mode: 'sponsor' });

  it('monta 24 tributos, 4 por classe', () => {
    const tributes = state.actors.filter((a) => a.kind === 'tribute');
    expect(tributes).toHaveLength(MATCH.tributes);
    for (const classId of Object.keys(CLASSES)) {
      expect(tributes.filter((a) => a.classId === classId)).toHaveLength(MATCH.slotsPerClass);
    }
    expect(new Set(tributes.map((a) => a.id)).size).toBe(24);
    expect(tributes.map((a) => a.id).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 24 }, (_, i) => i + 1),
    );
  });

  it('respeita orçamento 12, escala 1–5 e chave >= 3', () => {
    for (const actor of state.actors.filter((a) => a.kind === 'tribute')) {
      const values = Object.values(actor.attrs);
      expect(values.reduce((sum, v) => sum + v, 0)).toBe(ATTRIBUTES.budget);
      for (const v of values) {
        expect(v).toBeGreaterThanOrEqual(ATTRIBUTES.scale[0]);
        expect(v).toBeLessThanOrEqual(ATTRIBUTES.scale[1]);
        expect(Number.isInteger(v)).toBe(true);
      }
      const key = CLASSES[actor.classId].key;
      expect(actor.attrs[key]).toBeGreaterThanOrEqual(ATTRIBUTES.keyMin);
    }
  });

  it('sorteia atributos determinísticos por seed', () => {
    const a = createState({ seed: 77, mode: 'sponsor' });
    const b = createState({ seed: 77, mode: 'sponsor' });
    const c = createState({ seed: 78, mode: 'sponsor' });
    const attrs = (s) => s.actors.filter((x) => x.kind === 'tribute').map((x) => x.attrs);
    expect(attrs(a)).toEqual(attrs(b));
    expect(attrs(a)).not.toEqual(attrs(c));
  });

  it('respeita a chave mínima em muitos sorteios', () => {
    const rng = makeRng(5);
    for (let i = 0; i < 200; i++) {
      for (const slot of ROSTER) {
        const attrs = rollAttributes(rng, slot.class);
        expect(attrs[CLASSES[slot.class].key]).toBeGreaterThanOrEqual(3);
        expect(Object.values(attrs).reduce((s, v) => s + v, 0)).toBe(12);
      }
    }
  });

  it('devolve estado serializável em JSON', () => {
    const json = JSON.stringify(state);
    expect(json.length).toBeGreaterThan(1000);
    const parsed = JSON.parse(json);
    expect(parsed.actors.filter((a) => a.kind === 'tribute')).toHaveLength(24);
    expect(parsed).not.toHaveProperty('_rng');
  });

  it('coloca o jogador no menor id da classe escolhida', () => {
    const s = createState({ seed: 3, mode: 'arena', playerClass: 'cacadora' });
    const player = s.actors.find((a) => a.id === s.playerId);
    expect(player.classId).toBe('cacadora');
    expect(player.isPlayer).toBe(true);
    expect(player.id).toBe(2);
  });

  it('spawn em anel de 46 m e dentro da arena', () => {
    for (const actor of state.actors.filter((a) => a.kind === 'tribute')) {
      const r = Math.hypot(actor.pos.x, actor.pos.z);
      expect(r).toBeGreaterThan(43);
      expect(r).toBeLessThan(49);
    }
  });
});

describe('command', () => {
  it('não aceita comando antes do gongo', () => {
    const state = createState({ seed: 1, mode: 'arena', playerClass: 'vanguarda' });
    expect(command(state, { kind: 'move', to: { x: 0, z: 0 } })).toBe(false);
  });

  it('move, ataca, para e usa kit', () => {
    const state = createState({ seed: 1, mode: 'arena', playerClass: 'vanguarda' });
    state.started = true;
    const player = state.actors.find((a) => a.id === state.playerId);
    player.medkits = 1;

    expect(command(state, { kind: 'move', to: { x: 10, z: 10 } })).toBe(true);
    expect(player.moveTo).toEqual({ x: 10, z: 10 });

    expect(command(state, { kind: 'skill', key: 'q', at: { x: 5, z: 5 } })).toBe(true);
    expect(player.pendingCast.key).toBe('Q');

    expect(command(state, { kind: 'stop' })).toBe(true);
    expect(player.moveTo).toBeNull();
    expect(player.pendingCast).toBeNull();

    expect(command(state, { kind: 'medkit' })).toBe(true);
    expect(player.medkitRequest).toBe(true);
  });
});
