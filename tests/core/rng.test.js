import { describe, expect, it } from 'vitest';
import { makeRng } from '../../src/core/rng.js';

describe('makeRng', () => {
  it('é determinística para a mesma seed', () => {
    const a = makeRng(42);
    const b = makeRng(42);
    for (let i = 0; i < 100; i++) expect(a.next()).toBe(b.next());
  });

  it('muda com a seed', () => {
    expect(makeRng(1).next()).not.toBe(makeRng(2).next());
  });

  it('respeita faixas de int e float', () => {
    const rng = makeRng(7);
    for (let i = 0; i < 500; i++) {
      const n = rng.int(3, 5);
      expect(n).toBeGreaterThanOrEqual(3);
      expect(n).toBeLessThanOrEqual(5);
      expect(Number.isInteger(n)).toBe(true);
      const f = rng.float(-2, 2);
      expect(f).toBeGreaterThanOrEqual(-2);
      expect(f).toBeLessThan(2);
    }
  });

  it('pick e chance funcionam em casos de borda', () => {
    const rng = makeRng(3);
    expect(rng.pick([])).toBeUndefined();
    expect(rng.pick(['a'])).toBe('a');
    expect(rng.chance(0)).toBe(false);
    expect(rng.chance(1)).toBe(true);
  });

  it('getState/setState retomam a sequência', () => {
    const a = makeRng(99);
    a.next();
    const saved = a.getState();
    const expected = [a.next(), a.next()];
    const b = makeRng(1);
    b.setState(saved);
    expect([b.next(), b.next()]).toEqual(expected);
  });
});
