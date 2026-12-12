import { describe, expect, it } from 'vitest';
import { createState } from '../../src/core/gameState.js';
import { dealDamage } from '../../src/core/sim.js';
import { SUPPLIES } from '../../src/core/params.js';

function freshPair() {
  const state = createState({ seed: 21, mode: 'sponsor' });
  const tributes = state.actors.filter((a) => a.kind === 'tribute');
  const attacker = tributes[0];
  const target = tributes[1];
  attacker.pos = { x: -5, z: 0 };
  target.pos = { x: 5, z: 0 };
  target.hp = 200;
  target.maxHp = 200;
  target.status.shield = 0;
  target.armorBonus = 0;
  return { state, attacker, target };
}

describe('dano (docs/05)', () => {
  it('armadura reduz no máximo 35%', () => {
    const { state, attacker, target } = freshPair();
    target.armorBonus = 10; // pede 1000%, o teto é 35%
    dealDamage(state, attacker, target, 100, { cause: 'test' });
    expect(200 - target.hp).toBe(65);
  });

  it('armadura de 10% reduz 10', () => {
    const { state, attacker, target } = freshPair();
    target.armorBonus = SUPPLIES.armor.reduction;
    dealDamage(state, attacker, target, 100, { cause: 'test' });
    expect(200 - target.hp).toBe(90);
  });

  it('escudo absorve antes da vida', () => {
    const { state, attacker, target } = freshPair();
    target.status.shield = 20;
    target.status.shieldSeconds = 4;
    dealDamage(state, attacker, target, 50, { cause: 'test' });
    expect(target.status.shield).toBe(0);
    expect(200 - target.hp).toBe(30);
  });

  it('gás ignora armadura e escudo', () => {
    const { state, target } = freshPair();
    target.armorBonus = SUPPLIES.armor.max;
    target.status.shield = 80;
    dealDamage(state, null, target, 20, { ignoreArmor: true, ignoreShield: true, cause: 'gas' });
    expect(target.status.shield).toBe(80);
    expect(200 - target.hp).toBe(20);
  });

  it('veneno ignora armadura e escudo', () => {
    const { state, target } = freshPair();
    target.armorBonus = SUPPLIES.armor.max;
    target.status.shield = 40;
    dealDamage(state, null, target, 12, { ignoreArmor: true, ignoreShield: true, cause: 'poison' });
    expect(target.status.shield).toBe(40);
    expect(200 - target.hp).toBe(12);
  });

  it('aliados não se ferem', () => {
    const { state, attacker, target } = freshPair();
    attacker.groupId = 7;
    target.groupId = 7;
    dealDamage(state, attacker, target, 100, { cause: 'test' });
    expect(target.hp).toBe(200);
  });

  it('morte é registrada e dá XP ao assassino', () => {
    const { state, attacker, target } = freshPair();
    target.hp = 10;
    dealDamage(state, attacker, target, 100, { cause: 'test' });
    expect(target.alive).toBe(false);
    expect(attacker.kills).toBe(1);
    expect(attacker.xp).toBeGreaterThan(0);
    expect(state.events.some((e) => e.type === 'kill' && e.victimId === target.id)).toBe(true);
  });
});
