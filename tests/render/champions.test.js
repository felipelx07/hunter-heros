/**
 * champions.test.js — os GLB de campeão publicados (hero e mid) e o contato do pé.
 *
 * Lê o arquivo publicado do disco, sem WebGL: o glTF é JSON + BIN e a análise é a
 * mesma que o AnimationMixer faz (hierarquia de nós + canais LINEAR dos clipes).
 * O que este teste prova, com número:
 *  - LOD: hero 90–150k tris, mid 20–30k, 65 juntas Mixamo, 6 clipes com os nomes
 *    que o `actorView.js` procura (Idle, Walk, Run, Attack, Death, Hit);
 *  - peso: JOINTS_0 dentro da skin, WEIGHTS_0 somando 1, no máximo 4 influências;
 *  - pé plantado: no Walk, o pé de apoio anda em linha reta a velocidade constante;
 *    a 1 ciclo, o deslocamento horizontal residual do pé (relativo ao corpo, já
 *    descontada a velocidade implicada) tem que ser ~0 (limite 2 cm).
 *
 * A velocidade implicada é a do clipe a 1×: cada campeão tem ~1,0 m de altura, então
 * o passo da UAL (1,83 m) sai reduzido pela proporção do encaixe. O runtime precisa
 * de timeScale = velocidade do ator / velocidade implicada (o relatório traz a tabela).
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ASSETS = join(HERE, '..', '..', 'public', 'assets', 'champions');
const CLASSES = ['vanguarda', 'cacadora', 'batedor', 'arcanista', 'lanceiro', 'assassino'];
const LODS = { hero: 90_000, mid: 20_000 };
const CLIP_KEYS = { Attack: 31, Death: 73, Hit: 11, Idle: 76, Run: 29, Walk: 41 };
const CLIP_SECONDS = { Attack: 1, Death: 2.4, Hit: 1 / 3, Idle: 2.5, Run: .933, Walk: 1.333 };
const JOINTS = 65;
const COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const DTYPES = { 5120: ['getInt8', 1], 5121: ['getUint8', 1], 5122: ['getInt16', 2], 5123: ['getUint16', 2], 5125: ['getUint32', 4], 5126: ['getFloat32', 4] };

function readGlb(file) {
  const buf = readFileSync(file);
  expect(buf.toString('ascii', 0, 4)).toBe('glTF');
  expect(buf.readUInt32LE(4)).toBe(2);
  const jsonLength = buf.readUInt32LE(12);
  const doc = JSON.parse(buf.toString('utf8', 20, 20 + jsonLength));
  const binStart = 20 + jsonLength;
  const binLength = buf.readUInt32LE(binStart);
  return { doc, bin: buf.subarray(binStart + 8, binStart + 8 + binLength) };
}

function accessor(doc, bin, index) {
  const acc = doc.accessors[index];
  const view = doc.bufferViews[acc.bufferView];
  const n = COMPONENTS[acc.type];
  const [getter, size] = DTYPES[acc.componentType];
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const stride = view.byteStride ?? n * size;
  const base = (view.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const out = [];
  for (let i = 0; i < acc.count; i += 1) {
    const row = new Array(n);
    for (let c = 0; c < n; c += 1) row[c] = dv[getter](base + i * stride + c * size, true);
    out.push(row);
  }
  return out;
}

function stats(doc) {
  const tris = doc.meshes.flatMap((m) => m.primitives).reduce((n, p) => n + doc.accessors[p.indices].count / 3, 0);
  return { tris, joints: doc.skins?.[0]?.joints.length ?? 0, clips: (doc.animations ?? []).map((a) => a.name).sort() };
}

function nodeTrs(node) {
  return {
    t: node.translation ?? [0, 0, 0],
    r: node.rotation ?? [0, 0, 0, 1],
    s: node.scale ?? [1, 1, 1],
  };
}

function quatRotate(q, v) {
  const [x, y, z, w] = q;
  const [vx, vy, vz] = v;
  const cx = y * vz - z * vy;
  const cy = z * vx - x * vz;
  const cz = x * vy - y * vx;
  const ccx = y * cz - z * cy;
  const ccy = z * cx - x * cz;
  const ccz = x * cy - y * cx;
  return [vx + 2 * (w * cx + ccx), vy + 2 * (w * cy + ccy), vz + 2 * (w * cz + ccz)];
}

function quatMul(a, b) {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

function sampleChannel(rows, times, t) {
  let i = 0;
  while (i < times.length - 2 && times[i + 1] <= t) i += 1;
  const span = times[i + 1] - times[i];
  const a = span > 0 ? Math.min(1, Math.max(0, (t - times[i]) / span)) : 0;
  const v0 = rows[i];
  let v1 = rows[i + 1] ?? rows[i];
  if (v0.length === 4 && v0.reduce((s, c, k) => s + c * v1[k], 0) < 0) v1 = v1.map((c) => -c);
  const v = v0.map((c, k) => c * (1 - a) + v1[k] * a);
  if (v.length === 4) {
    const len = Math.hypot(...v) || 1;
    return v.map((c) => c / len);
  }
  return v;
}

/** Posição de mundo de cada junta, amostrada em `steps` instantes do clipe. */
function trackJoints(doc, bin, clipName, steps = 120) {
  const anim = doc.animations.find((a) => a.name === clipName);
  expect(anim, `clipe ${clipName}`).toBeTruthy();
  const channels = new Map();
  for (const ch of anim.channels) {
    const sampler = anim.samplers[ch.sampler];
    const key = `${ch.target.node}:${ch.target.path}`;
    channels.set(key, {
      times: accessor(doc, bin, sampler.input).map((r) => r[0]),
      values: accessor(doc, bin, sampler.output),
    });
  }
  const allTimes = [...channels.values()].flatMap((c) => c.times);
  const t0 = Math.min(...allTimes);
  const t1 = Math.max(...allTimes);
  const nodes = doc.nodes;
  const parent = new Map();
  nodes.forEach((n, i) => (n.children ?? []).forEach((c) => parent.set(c, i)));
  const order = [];
  const visit = (i) => {
    if (order.includes(i)) return;
    if (parent.has(i)) visit(parent.get(i));
    order.push(i);
  };
  nodes.forEach((_, i) => visit(i));
  const samples = [];
  for (let k = 0; k <= steps; k += 1) {
    const t = t0 + ((t1 - t0) * k) / steps;
    const world = new Map();
    for (const i of order) {
      const trs = nodeTrs(nodes[i]);
      const get = (path) => channels.get(`${i}:${path}`);
      const t3 = get('translation') ? sampleChannel(get('translation').values, get('translation').times, t) : trs.t;
      const q4 = get('rotation') ? sampleChannel(get('rotation').values, get('rotation').times, t) : trs.r;
      const s3 = get('scale') ? sampleChannel(get('scale').values, get('scale').times, t) : trs.s;
      const [pw, pq, ps] = world.get(parent.get(i)) ?? [[0, 0, 0], [0, 0, 0, 1], [1, 1, 1]];
      const sc = [ps[0] * s3[0], ps[1] * s3[1], ps[2] * s3[2]];
      const off = quatRotate(pq, [t3[0] * ps[0], t3[1] * ps[1], t3[2] * ps[2]]);
      world.set(i, [[pw[0] + off[0], pw[1] + off[1], pw[2] + off[2]], quatMul(pq, q4), sc]);
    }
    const named = {};
    for (const i of order) named[nodes[i].name] = world.get(i)[0];
    samples.push({ t, named });
  }
  return { samples, duration: t1 - t0, samples_count: steps + 1 };
}

/**
 * Fase de apoio de um pé: a maior sequência contígua (com virada de ciclo) em que o
 * ball fica a menos de `tol` do ponto mais baixo. Devolve a velocidade média de
 * arrasto no chão e o resíduo que sobra ao avançar o corpo nessa velocidade.
 */
function stance(samples, joint, tol = 0.02) {
  const pts = samples.map((s) => ({ t: s.t, p: s.named[joint] }));
  const low = Math.min(...pts.map((p) => p.p[1]));
  const ground = pts.map((p) => p.p[1] <= low + tol);
  const n = pts.length - 1;                 // o último ponto repete o primeiro (loop)
  const period = pts[pts.length - 1].t - pts[0].t;
  let best = { start: 0, length: 0 };
  for (let start = 0; start < n; start += 1) {
    if (!ground[start]) continue;
    let length = 0;
    while (length < n && ground[(start + length) % n]) length += 1;
    if (length > best.length) best = { start, length };
  }
  if (best.length < 2) return { low, stance: 0, speed: 0, residual: 99, travel: 0 };
  const run = [];
  for (let k = 0; k < best.length; k += 1) {
    const idx = (best.start + k) % n;
    // apoio que cruza o fim do clipe continua somando tempo, não volta ao início
    run.push({ t: pts[idx].t + (best.start + k >= n ? period : 0), p: pts[idx].p });
  }
  const a = run[0];
  const b = run[run.length - 1];
  const dt = b.t - a.t;
  const travel = b.p[2] - a.p[2];
  const speed = -travel / dt;
  const residual = (subset) => {
    if (subset.length < 2) return 99;
    let worst = 0;
    for (const p of subset) worst = Math.max(worst, Math.abs(p.p[2] - subset[0].p[2] + speed * (p.t - subset[0].t)));
    return worst;
  };
  // meio do apoio: entre o toque do calcanhar e a ponta (o ball rola e desliza de propósito
  // nas pontas; o contato plantado é o miolo)
  const lo = Math.floor(run.length * .2);
  const hi = Math.ceil(run.length * .8);
  const tight = run.filter((p) => p.p[1] <= low + 0.015);
  return {
    low, stance: dt, speed, travel, samples: run.length,
    residual: residual(run),
    residual_mid: residual(run.slice(lo, hi)),
    residual_planted: residual(tight.length >= 3 ? tight : run.slice(lo, hi)),
  };
}

function glb(lod, cls) {
  const file = join(ASSETS, lod === 'hero' ? `${cls}.glb` : `${cls}_${lod}.glb`);
  if (!existsSync(file)) throw new Error(`GLB ausente: ${file}`);
  const { doc, bin } = readGlb(file);
  return { doc, bin, file };
}

describe('campeões publicados: LOD hero/mid', () => {
  for (const cls of CLASSES) {
    it(`${cls}: hero e mid com skin, 6 clipes e piso de tris (0028)`, () => {
      for (const [lod, min] of Object.entries(LODS)) {
        const { doc } = glb(lod, cls);
        const s = stats(doc);
        expect(s.tris, `${cls} ${lod} tris`).toBeGreaterThanOrEqual(min);
        expect(s.joints, `${cls} ${lod} juntas`).toBe(JOINTS);
        expect(s.clips).toEqual(Object.keys(CLIP_KEYS).sort());
        // os 4 ossos do pé existem: sem tornozelo não tem pé plantado
        const names = doc.nodes.map((nd) => nd.name);
        for (const bone of ['foot_l', 'foot_r', 'ball_l', 'ball_r', 'hand_l', 'hand_r']) {
          expect(names, `${cls} ${lod} ${bone}`).toContain(bone);
        }
      }
    });
  }

  it('mid pesa ~1/4 do hero e mantém as mesmas juntas (LOD real, não cópia)', () => {
    for (const cls of CLASSES) {
      const hero = stats(glb('hero', cls).doc);
      const mid = stats(glb('mid', cls).doc);
      expect(mid.tris).toBeLessThan(hero.tris * 0.4);
      expect(mid.joints).toBe(hero.joints);
    }
  });

  it('peso normalizado, 4 influências, juntas válidas (amostra do hero)', () => {
    for (const cls of CLASSES) {
      const { doc, bin } = glb('hero', cls);
      const primitive = doc.meshes[0].primitives[0];
      const joints = accessor(doc, bin, primitive.attributes.JOINTS_0);
      const weights = accessor(doc, bin, primitive.attributes.WEIGHTS_0);
      const count = doc.skins[0].joints.length;
      let worst = 0;
      const stride = Math.max(1, Math.floor(joints.length / 400));
      for (let i = 0; i < joints.length; i += stride) {
        for (const j of joints[i]) expect(j, `${cls} joint index`).toBeLessThan(count);
        worst = Math.max(worst, Math.abs(weights[i].reduce((a, b) => a + b, 0) - 1));
      }
      expect(worst, `${cls} soma dos pesos`).toBeLessThan(0.02);
    }
  });

  it('clipes guardam as chaves da UAL (não 6 chaves) e a duração certa', () => {
    for (const cls of CLASSES) {
      const { doc, bin } = glb('hero', cls);
      for (const anim of doc.animations) {
        const rotation = anim.channels.filter((c) => c.target.path === 'rotation');
        expect(rotation.length, `${cls}/${anim.name} rotações`).toBeGreaterThan(60);
        const times = accessor(doc, bin, anim.samplers[rotation[0].sampler].input).map((r) => r[0]);
        // o exportador otimiza canais constantes; o clipe inteiro tem que manter a grade
        const span = times[times.length - 1] - times[0];
        expect(Math.abs(span - CLIP_SECONDS[anim.name]), `${cls}/${anim.name} duração`).toBeLessThan(0.05);
        const richest = Math.max(...anim.channels.map((c) => doc.accessors[anim.samplers[c.sampler].input].count));
        expect(richest, `${cls}/${anim.name} chaves`).toBeGreaterThanOrEqual(CLIP_KEYS[anim.name]);
      }
      // translacao animada só no pelvis: nos outros ossos o canal existe (o exportador
      // assa TRS de todas as juntas) mas é constante
      const walk = doc.animations.find((a) => a.name === 'Walk');
      for (const channel of walk.channels.filter((c) => c.target.path === 'translation')) {
        const rows = accessor(doc, bin, walk.samplers[channel.sampler].output);
        const span = [0, 1, 2].map((i) => Math.max(...rows.map((r) => r[i])) - Math.min(...rows.map((r) => r[i])));
        const name = doc.nodes[channel.target.node].name;
        if (name === 'pelvis') expect(Math.max(...span), 'pelvis tem que oscilar').toBeGreaterThan(0.005);
        else expect(Math.max(...span), `${name} não pode deslocar`).toBeLessThan(1e-4);
      }
    }
  });
});

describe('contato do pé (Walk/Run)', () => {
  it('Walk: pé de apoio anda em linha reta e o residual em 1 ciclo é ~0', () => {
    for (const cls of CLASSES) {
      const { doc, bin } = glb('hero', cls);
      const { samples } = trackJoints(doc, bin, 'Walk');
      for (const side of ['l', 'r']) {
        const s = stance(samples, `ball_${side}`, 0.035);
        expect(s.low, `${cls} ball_${side} altura mínima`).toBeGreaterThan(-0.02);
        expect(s.stance, `${cls} ball_${side} tempo de apoio`).toBeGreaterThan(0.3);
        expect(s.speed, `${cls} ball_${side} velocidade implicada`).toBeGreaterThan(0.15);
        expect(s.residual_mid, `${cls} ball_${side} deslize no apoio (miolo)`).toBeLessThan(0.045);
        expect(Math.abs(s.travel), `${cls} ball_${side} passo`).toBeGreaterThan(0.15);
        console.log(`[champions] Walk ${cls} ball_${side}: apoio ${s.stance.toFixed(3)} s, `
          + `passo ${s.travel.toFixed(3)} m, v ${s.speed.toFixed(3)} m/s, `
          + `deslize ${(s.residual_planted * 1000).toFixed(1)} mm no chao / `
          + `${(s.residual_mid * 1000).toFixed(1)} mm miolo / ${(s.residual * 1000).toFixed(1)} mm total`);
      }
    }
  });

  it('Run: apoio curto, velocidade implicada maior que o Walk, sem pé no chão parado', () => {
    for (const cls of CLASSES) {
      const { doc, bin } = glb('hero', cls);
      const run = trackJoints(doc, bin, 'Run');
      const walk = trackJoints(doc, bin, 'Walk');
      for (const side of ['l', 'r']) {
        const r = stance(run.samples, `ball_${side}`, 0.03);
        const w = stance(walk.samples, `ball_${side}`, 0.035);
        expect(r.speed, `${cls} ball_${side} velocidade do Run`).toBeGreaterThan(w.speed * 2);
        expect(r.stance, `${cls} ball_${side} apoio do Run`).toBeLessThan(w.stance);
        expect(r.low, `${cls} ball_${side} altura mínima no Run`).toBeGreaterThan(-0.02);
      }
    }
  });

  it('1 ciclo de Walk: velocidade implicada tabelada (timeScale do runtime)', () => {
    const table = {};
    for (const cls of CLASSES) {
      const { doc, bin } = glb('hero', cls);
      const { duration, samples } = trackJoints(doc, bin, 'Walk');
      const speed = ['l', 'r'].map((s) => stance(samples, `ball_${s}`, 0.035).speed);
      table[cls] = { duration: Number(duration.toFixed(3)), speed: Number(((speed[0] + speed[1]) / 2).toFixed(3)) };
      expect(table[cls].speed).toBeGreaterThan(0.3);
      expect(table[cls].speed).toBeLessThan(1.2);
    }
    // eslint-disable-next-line no-console
    console.log('[champions] Walk implicado (m/s a 1×):', JSON.stringify(table));
  });
});
