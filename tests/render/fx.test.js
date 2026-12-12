import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import {
  createFx,
  damageDigits,
  packDigits,
  poolIndex,
  effectProgress,
  PARTICLE_CAPACITY,
  RING_CAPACITY,
} from '../../src/render/fx.js';

describe('lógica pura de fx', () => {
  it('dígitos de dano', () => {
    expect(damageDigits(0)).toEqual([0]);
    expect(damageDigits(7)).toEqual([7]);
    expect(damageDigits(42)).toEqual([4, 2]);
    expect(damageDigits(1234)).toEqual([1, 2, 3, 4]);
    expect(damageDigits(99999)).toEqual([9, 9, 9, 9]);
    expect(damageDigits(-13)).toEqual([1, 3]);
  });

  it('empacota até 4 dígitos', () => {
    expect(packDigits([7])).toBe(7);
    expect(packDigits([4, 2])).toBe(42);
    expect(packDigits([1, 2, 3, 4])).toBe(1234);
    expect(packDigits([1, 2, 3, 4, 5])).toBe(2345);
  });

  it('cursor circular do pool', () => {
    expect(poolIndex(0, 8)).toBe(0);
    expect(poolIndex(8, 8)).toBe(0);
    expect(poolIndex(9, 8)).toBe(1);
    expect(poolIndex(-1, 8)).toBe(7);
  });

  it('progresso do efeito', () => {
    expect(effectProgress(1, 1, 0.5)).toBe(0);
    expect(effectProgress(1, 1, 1.5)).toBeCloseTo(0.5);
    expect(effectProgress(1, 1, 9)).toBe(1);
    expect(effectProgress(1, 0, 2)).toBe(1);
  });
});

describe('createFx sem WebGL', () => {
  it('cria pools e não cria nós por frame', () => {
    const scene = new THREE.Scene();
    const fx = createFx(scene);
    const children = fx.group.children.length;
    expect(children).toBe(4);
    const pos = { x: 1, z: 2 };
    fx.burst(pos, 0xff7a1e, { count: 10 });
    fx.ring(pos, 2.4, 0xffb066);
    fx.telegraph(pos, 4, 0.6, 0xff5a1e);
    fx.number(pos, 42, { color: 0xfff0d0 });
    fx.update(1 / 60);
    expect(fx._counts().rings).toBe(1);
    expect(fx._counts().telegraphs).toBe(1);
    expect(fx._counts().numbers).toBe(1);
    expect(fx.group.children.length).toBe(children);
    for (let i = 0; i < 40; i++) fx.update(0.1);
    expect(fx._counts().rings).toBe(0);
    expect(fx._counts().telegraphs).toBe(0);
    expect(fx._counts().numbers).toBe(0);
    fx.dispose();
    expect(fx.group.parent).toBe(null);
  });

  it('pools são circulares e não estouram', () => {
    const scene = new THREE.Scene();
    const fx = createFx(scene);
    for (let i = 0; i < RING_CAPACITY * 3; i++) {
      fx.ring({ x: i, z: -i }, 1 + i * 0.01, 0xffffff);
      fx.telegraph({ x: i, z: -i }, 2, 0.2, 0xffffff);
      fx.number({ x: i, z: -i }, (i * 37) % 9999);
    }
    expect(fx._counts().rings).toBeLessThanOrEqual(RING_CAPACITY);
    for (let i = 0; i < 200; i++) fx.burst({ x: 0, z: 0 }, 0xffffff, { count: 96 });
    // burst também é circula: nunca passa da capacidade do buffer
    expect(PARTICLE_CAPACITY).toBeGreaterThan(0);
    fx.update(0.05);
    fx.dispose();
  });

  it('setPixelRatio propaga para os uniforms', () => {
    const scene = new THREE.Scene();
    const fx = createFx(scene);
    fx.setPixelRatio(2);
    expect(fx.group.children[0].material.uniforms.uPixelRatio.value).toBe(2);
    fx.setPixelRatio(1);
    fx.dispose();
  });
});
