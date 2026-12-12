import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import {
  createWorld,
  createLayout,
  domeTargetFromState,
  heightAt,
  waterDepthAt,
  insideHex,
  hexRadiusAt,
  hexApothem,
  closestPointOnTriangle2D,
  biomeAt,
  TERRAIN_RADIUS,
} from '../../src/render/world.js';
import { MATCH, DOME } from '../../src/core/params.js';

const OLD = { MATCH, DOME, VISION: { fogUnexploredAlpha: 0.92, fogExploredAlpha: 0.2 } };

function makeWorld() {
  const scene = new THREE.Scene();
  const world = createWorld(scene, {}, OLD);
  return { scene, world };
}

function countVisible(world) {
  let n = 0;
  for (const chunk of world.chunks) {
    for (const mesh of chunk.meshes) if (mesh.visible) n++;
  }
  return n;
}

describe('matemática do hexágono', () => {
  it('circunraio e apótema', () => {
    expect(hexApothem(60)).toBeCloseTo(51.9615, 3);
    expect(hexRadiusAt(0, 60)).toBeCloseTo(60, 5);
    expect(hexRadiusAt(Math.PI / 6, 60)).toBeCloseTo(hexApothem(60), 5);
  });

  it('dentro/fora do hexágono', () => {
    expect(insideHex(0, 0, 60)).toBe(true);
    expect(insideHex(50, 0, 60)).toBe(true);
    expect(insideHex(59, 0, 60)).toBe(true);
    expect(insideHex(60.5, 0, 60)).toBe(false);
    expect(insideHex(42, 42, 60)).toBe(false);
  });

  it('terreno plano só dentro da arena', () => {
    expect(heightAt(0, 0)).toBe(0);
    expect(heightAt(20, -30)).toBe(0);
    expect(heightAt(0, 59)).toBe(0);
    expect(heightAt(110, 0)).toBeGreaterThan(0);
    expect(heightAt(TERRAIN_RADIUS - 2, 0)).toBeGreaterThan(8);
  });

  it('lagos e rio abaixo do nível do chão', () => {
    expect(waterDepthAt(-85, 50)).toBeGreaterThan(10);
    expect(waterDepthAt(0, 0)).toBe(0);
  });

  it('biomas por região', () => {
    expect(biomeAt(0, 0)).toBe('centro');
    expect(biomeAt(0, 40)).toBe('mata');
    expect(biomeAt(-40, 0)).toBe('rocha');
    expect(biomeAt(0, -40)).toBe('ruinas');
  });

  it('ponto mais próximo em triângulo 2D', () => {
    const c = closestPointOnTriangle2D(0, 0, -1, -1, 1, -1, 0, 1);
    expect(c.inside).toBe(true);
    expect(c.d2).toBe(0);
    const out = closestPointOnTriangle2D(5, 0, 0, -1, 0, 1, 1, 0);
    expect(out.d2).toBeGreaterThan(0);
    expect(out.d2).toBeCloseTo(16, 5);
  });
});

describe('layout', () => {
  it('é determinístico por seed', () => {
    const a = createLayout({ seed: 7 });
    const b = createLayout({ seed: 7 });
    const c = createLayout({ seed: 8 });
    expect(a.length).toBe(b.length);
    const key = (items) => items.map((i) => `${i.species}:${i.x.toFixed(2)}:${i.z.toFixed(2)}`).join('|');
    expect(key(a)).toBe(key(b));
    expect(key(a)).not.toBe(key(c));
  });

  it('respeita a contagem de instâncias por categoria', () => {
    const items = createLayout({ seed: 1 });
    expect(items.length).toBeGreaterThanOrEqual(500);
    expect(items.length).toBeLessThanOrEqual(700);
    const props = items.filter((i) => i.category === 'prop');
    expect(props.length).toBeGreaterThanOrEqual(20);
    expect(props.length).toBeLessThanOrEqual(60);
    expect(items.length - props.length).toBeLessThan(600);
  });

  it('não coloca nada jogável fora do hexágono nem sobre a Cornucópia', () => {
    for (const seed of [1, 2, 3]) {
      for (const item of createLayout({ seed })) {
        if (item.category === 'prop' && item.species === 'objetivo_cornucopia') continue;
        if (item.outside) continue;
        expect(insideHex(item.x, item.z, MATCH.arenaRadius)).toBe(true);
        const d = Math.hypot(item.x, item.z);
        expect(d).toBeGreaterThan(MATCH.corridorRadius + 3);
      }
    }
  });

  it('mantém o anel de largada livre de bloqueios', () => {
    for (const item of createLayout({ seed: 1 })) {
      if (!item.collider || item.category === 'prop') continue;
      const r = Math.hypot(item.x, item.z);
      expect(Math.abs(r - MATCH.spawnRingRadius)).toBeGreaterThan(2.5);
    }
  });
});

describe('cúpula: leitura defensiva do state', () => {
  it('aceita radius em metros', () => {
    const t = domeTargetFromState({ dome: { radius: 31.2, gas: 5 } }, OLD);
    expect(t.radius).toBeCloseTo(31.2);
    expect(t.gas).toBe(5);
  });

  it('aceita fração e fase', () => {
    const byFraction = domeTargetFromState({ dome: { fraction: 0.5 } }, OLD);
    expect(byFraction.radius).toBeCloseTo(30);
    const byPhase = domeTargetFromState({ dome: { phase: 5 } }, OLD);
    expect(byPhase.radius).toBeCloseTo(0);
    expect(byPhase.gas).toBe(20);
  });

  it('sem state, usa o raio inicial', () => {
    expect(domeTargetFromState({}, OLD).radius).toBe(DOME.startRadius);
  });
});

describe('createWorld', () => {
  it('monta cena, instancia e reporta orçamento', () => {
    const { scene, world } = makeWorld();
    expect(world.group.parent).toBe(scene);
    expect(world.stats.instancedMeshes).toBeGreaterThan(10);
    expect(world.stats.instances).toBeGreaterThan(450);
    // muitas instâncias, poucos draw calls
    expect(world.stats.instancedMeshes).toBeLessThan(world.stats.instances / 2);
    // Decisão 0028: sem teto de triângulos. Em teste sem WebGL o mundo monta com a
    // geometria de placeholder, então aqui se verifica que a contagem é reportada e
    // coerente — o piso de 20k por peça é validado no build (`build-assets.mjs`) e em
    // `champions.test.js`, que leem os GLB publicados do disco.
    expect(world.stats.triangles).toBeGreaterThan(0);
    expect(Number.isFinite(world.stats.triangles)).toBe(true);
    expect(world.stats.drawCalls).toBeLessThan(300);
    expect(world.layout.length).toBe(world.stats.instances);
    const instanced = [];
    world.group.traverse((o) => {
      if (o.isInstancedMesh) instanced.push(o);
    });
    expect(instanced.length).toBe(world.stats.instancedMeshes);
    // nenhuma malha comum de prop na cena (só céu, chão, água, cerca, cúpula)
    const plainMeshes = [];
    world.group.traverse((o) => {
      if (o.isMesh && !o.isInstancedMesh) plainMeshes.push(o.name);
    });
    expect(plainMeshes.length).toBeLessThanOrEqual(9);
    world.dispose();
    expect(world.group.parent).toBe(null);
  });

  it('divide as instâncias em chunks por setor para culling', () => {
    const { world } = makeWorld();
    expect(world.chunks.length).toBeGreaterThan(10);
    for (const chunk of world.chunks) {
      expect(chunk.sector).toBeGreaterThanOrEqual(0);
      expect(chunk.sector).toBeLessThan(4);
      expect(chunk.meshes.length).toBeGreaterThan(0);
      expect(chunk.maxDistance).toBeGreaterThan(0);
      // todos os meshes do chunk compartilham a mesma matriz de instância
      const first = chunk.meshes[0].instanceMatrix;
      for (const mesh of chunk.meshes) expect(mesh.instanceMatrix).toBe(first);
    }
    // soma dos triângulos por faixa não passa do total
    const bands = world.stats.trianglesByBand;
    const sum = bands.arena + bands.near + bands.far;
    expect(sum).toBeLessThanOrEqual(world.stats.triangles);
    expect(bands.arena).toBeGreaterThan(0);
    // densidade maior perto da arena do que no anel distante
    expect(world.stats.instancesByBand.arena).toBeGreaterThan(0);
    expect(world.stats.instancesByBand.near + world.stats.instancesByBand.far).toBeGreaterThan(0);
    world.dispose();
  });

  it('LOD por distância esconde chunks pequenos longe da câmera', () => {
    const { world } = makeWorld();
    const cam = new THREE.PerspectiveCamera();
    cam.position.set(0, 3, 0);
    world._setViewCamera(cam);
    const nearCount = countVisible(world);
    cam.position.set(400, 60, 400);
    world._setViewCamera(cam);
    const farCount = countVisible(world);
    expect(farCount).toBeLessThan(nearCount);
    world.dispose();
  });

  it('colisão: corpo não atravessa a Cornucópia', () => {
    const { world } = makeWorld();
    const r = MATCH.tributeRadius;
    let pos = { x: -7, z: 0 };
    for (let step = 0; step < 240; step++) {
      pos = world.collide({ x: pos.x + 0.08, z: pos.z }, r);
      const d = Math.hypot(pos.x, pos.z);
      expect(d).toBeGreaterThanOrEqual(MATCH.corridorRadius + r - 0.05);
    }
    // apesar do empurrão, o corpo andou para o outro lado ou parou na parede
    expect(Math.abs(pos.z)).toBeLessThan(2.5);
    world.dispose();
  });

  it('colisão: corpo não atravessa o anel externo', () => {
    const { world } = makeWorld();
    const r = MATCH.tributeRadius;
    let pos = { x: 0, z: 0 };
    for (let step = 0; step < 400; step++) {
      pos = world.collide({ x: pos.x + 0.25, z: pos.z + 0.02 }, r);
    }
    expect(insideHex(pos.x, pos.z, MATCH.arenaRadius)).toBe(true);
    expect(Math.hypot(pos.x, pos.z)).toBeLessThanOrEqual(hexApothem(MATCH.arenaRadius) - r + 0.05);
    world.dispose();
  });

  it('não realoca objetos de colisão entre ticks', () => {
    const { world } = makeWorld();
    const out = { x: 0, z: 0 };
    const a = world.collide({ x: 3, z: 3 }, 0.8, out);
    const b = world.collide({ x: 3.1, z: 3 }, 0.8, out);
    expect(a).toBe(b);
    expect(a).toBe(out);
    world.dispose();
  });

  it('linha de visão: Cornucópia bloqueia', () => {
    const { world } = makeWorld();
    expect(world.lineOfSight({ x: -8, z: 0 }, { x: 8, z: 0 })).toBe(false);
    expect(world.lineOfSight({ x: -8, z: -8 }, { x: -12, z: -12 })).toBe(true);
    world.dispose();
  });

  it('groundPoint devolve o plano do chão na arena', () => {
    const { world } = makeWorld();
    const raycaster = new THREE.Raycaster(new THREE.Vector3(10, 30, 4), new THREE.Vector3(0, -1, 0));
    const p = world.groundPoint(raycaster);
    expect(p).not.toBeNull();
    expect(p.y).toBeCloseTo(0, 2);
    expect(p.x).toBeCloseTo(10, 2);
    world.dispose();
  });

  it('update não recria instâncias e anima a cúpula', () => {
    const { world } = makeWorld();
    const before = world.stats.instancedMeshes;
    const meshes = [];
    world.group.traverse((o) => o.isInstancedMesh && meshes.push(o));
    const r0 = world.domeRadius;
    world.update({ dome: { radius: 12, phase: 4, gas: 8 } }, 1 / 60);
    expect(world.domeRadius).toBeLessThan(r0);
    world.update({ dome: { radius: 12, phase: 4, gas: 8 } }, 1);
    let r1 = world.domeRadius;
    for (let i = 0; i < 120; i++) world.update({ dome: { radius: 12, phase: 4, gas: 8 } }, 1 / 60);
    expect(world.domeRadius).toBeCloseTo(12, 0);
    expect(world.domeRadius).toBeLessThan(r0);
    expect(world.stats.instancedMeshes).toBe(before);
    const after = [];
    world.group.traverse((o) => o.isInstancedMesh && after.push(o));
    expect(after.every((m, i) => m === meshes[i])).toBe(true);
    world.dispose();
  });
});
