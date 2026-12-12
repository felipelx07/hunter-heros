/**
 * pathfind.js — grade de navegação, A* e linha de visão.
 *
 * Porte do protótipo (protótipo 1043–1204) para módulo puro: sem three, sem DOM.
 * A grade é quadrada e cobre o trailer visual (ARENA.trailerRadius); o que está
 * fora do hexágono jogável e o miolo da Cornucópia ficam bloqueados.
 */
import { MATCH, ARENA } from '../core/params.js';

const SQRT3_2 = Math.sqrt(3) / 2;
const AXES = Object.freeze([
  [0, 1],
  [SQRT3_2, 0.5],
  [-SQRT3_2, 0.5],
]);

/** Distância "hexagonal" em metros: igual ao raio circunscrito do hexágono. */
export function hexDistance(x, z) {
  let m = 0;
  for (const [ax, az] of AXES) {
    const d = Math.abs(x * ax + z * az);
    if (d > m) m = d;
  }
  return m / SQRT3_2;
}

export function insideArena(x, z, radius = MATCH.arenaRadius) {
  return hexDistance(x, z) <= radius;
}

export const DIRS_8 = Object.freeze([
  [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
  [1, 1, Math.SQRT2], [-1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, -1, Math.SQRT2],
]);

/** Obstáculos fixos da arena. A Cornucópia é o único bloqueio permanente (docs/10). */
export function defaultObstacles() {
  return [{ x: 0, z: 0, r: MATCH.corridorRadius, kind: 'cornucopia' }];
}

class MinHeap {
  constructor() {
    this.nodes = [];
    this.scores = [];
    this.n = 0;
  }

  clear() {
    this.nodes.length = 0;
    this.scores.length = 0;
    this.n = 0;
  }

  push(node, score) {
    let i = this.n++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.scores[p] <= score) break;
      this.nodes[i] = this.nodes[p];
      this.scores[i] = this.scores[p];
      i = p;
    }
    this.nodes[i] = node;
    this.scores[i] = score;
  }

  pop() {
    const top = this.nodes[0];
    const lastNode = this.nodes[--this.n];
    const lastScore = this.scores[this.n];
    if (this.n > 0) {
      let i = 0;
      while (true) {
        const l = i * 2 + 1;
        const r = l + 1;
        let sm = i;
        if (l < this.n && this.scores[l] < lastScore) sm = l;
        if (r < this.n && this.scores[r] < (sm === i ? lastScore : this.scores[l])) sm = r;
        if (sm === i) break;
        this.nodes[i] = this.nodes[sm];
        this.scores[i] = this.scores[sm];
        i = sm;
      }
      this.nodes[i] = lastNode;
      this.scores[i] = lastScore;
    }
    return top;
  }

  get size() {
    return this.n;
  }
}

/**
 * @param {number} [size] células por lado (padrão 160)
 * @param {{x:number,z:number,r:number}[]} [obstacles]
 */
export function createNav(size = 160, obstacles = defaultObstacles()) {
  const cell = (ARENA.trailerRadius * 2) / size;
  const half = ARENA.trailerRadius;
  const cells = size * size;
  const nav = {
    size,
    cell,
    half,
    walkable: new Uint8Array(cells), // 0 = andável, 1 = bloqueado
    g: new Float64Array(cells),
    f: new Float64Array(cells),
    parent: new Int32Array(cells),
    opened: new Uint32Array(cells),
    closed: new Uint32Array(cells),
    stamp: 0,
    heap: new MinHeap(cells),
    obstacles: obstacles.map((o) => ({ ...o })),
  };
  rebuild(nav);
  return nav;
}

export function worldToCell(nav, x) {
  return Math.max(0, Math.min(nav.size - 1, Math.floor((x + nav.half) / nav.cell)));
}

export function cellToWorld(nav, i) {
  return i * nav.cell - nav.half + nav.cell * 0.5;
}

export function cellIndex(nav, gx, gz) {
  return gz * nav.size + gx;
}

/** Marca células bloqueadas: borda do hexágono, trailer e obstáculos inflados. */
export function rebuild(nav) {
  nav.walkable.fill(0);
  const { size, cell, half } = nav;
  for (let gz = 0; gz < size; gz++) {
    const wz = cellToWorld(nav, gz);
    for (let gx = 0; gx < size; gx++) {
      const wx = cellToWorld(nav, gx);
      if (!insideArena(wx, wz, MATCH.arenaRadius - cell * 0.5)) {
        nav.walkable[cellIndex(nav, gx, gz)] = 1;
      }
    }
  }
  for (const obs of nav.obstacles) {
    const inflated = obs.r + MATCH.tributeRadius;
    const rCells = Math.ceil(inflated / cell) + 1;
    const cgx = worldToCell(nav, obs.x);
    const cgz = worldToCell(nav, obs.z);
    for (let dz = -rCells; dz <= rCells; dz++) {
      for (let dx = -rCells; dx <= rCells; dx++) {
        const gx = cgx + dx;
        const gz = cgz + dz;
        if (gx < 0 || gz < 0 || gx >= size || gz >= size) continue;
        const px = cellToWorld(nav, gx);
        const pz = cellToWorld(nav, gz);
        if (Math.hypot(px - obs.x, pz - obs.z) <= inflated) {
          nav.walkable[cellIndex(nav, gx, gz)] = 1;
        }
      }
    }
  }
  nav.half = half;
  return nav;
}

export function isWalkableCell(nav, gx, gz) {
  if (gx < 0 || gz < 0 || gx >= nav.size || gz >= nav.size) return false;
  return nav.walkable[cellIndex(nav, gx, gz)] === 0;
}

export function isWalkableAt(nav, x, z) {
  return isWalkableCell(nav, worldToCell(nav, x), worldToCell(nav, z));
}

export function findNearestWalkableCell(nav, gx, gz, maxR = 12) {
  if (isWalkableCell(nav, gx, gz)) return { gx, gz };
  for (let r = 1; r <= maxR; r++) {
    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.abs(dx) !== r && Math.abs(dz) !== r) continue;
        const nx = gx + dx;
        const nz = gz + dz;
        if (isWalkableCell(nav, nx, nz)) return { gx: nx, gz: nz };
      }
    }
  }
  return null;
}

function gridLos(nav, x0, z0, x1, z1) {
  let dx = Math.abs(x1 - x0);
  let dz = Math.abs(z1 - z0);
  const sx = x0 < x1 ? 1 : -1;
  const sz = z0 < z1 ? 1 : -1;
  let err = dx - dz;
  let cx = x0;
  let cz = z0;
  for (let guard = 0; guard < nav.size * 4; guard++) {
    if (!isWalkableCell(nav, cx, cz)) return false;
    if (cx === x1 && cz === z1) return true;
    const e2 = err * 2;
    if (e2 > -dz) {
      err -= dz;
      cx += sx;
    }
    if (e2 < dx) {
      err += dx;
      cz += sz;
    }
  }
  return false;
}

function nextStamp(nav) {
  nav.stamp++;
  if (nav.stamp > 4000000000) {
    nav.closed.fill(0);
    nav.opened.fill(0);
    nav.stamp = 1;
  }
  return nav.stamp;
}

const EMPTY_PATH = Object.freeze([]);

/**
 * A* em 8 direções com canto bloqueado, suavização por linha de visão e
 * recuo para a célula andável mais próxima do destino.
 * @returns {{x:number,z:number}[]|null}
 */
export function findPath(nav, from, to, maxIter = 1400) {
  if (!from || !to) return null;
  const start = findNearestWalkableCell(nav, worldToCell(nav, from.x), worldToCell(nav, from.z), 8);
  const goal = findNearestWalkableCell(nav, worldToCell(nav, to.x), worldToCell(nav, to.z), 10);
  if (!start || !goal) return null;

  const sIdx = cellIndex(nav, start.gx, start.gz);
  const gIdx = cellIndex(nav, goal.gx, goal.gz);
  if (sIdx === gIdx || gridLos(nav, start.gx, start.gz, goal.gx, goal.gz)) {
    return [{ x: cellToWorld(nav, goal.gx), z: cellToWorld(nav, goal.gz) }];
  }

  const stamp = nextStamp(nav);
  const heap = nav.heap;
  heap.clear();
  nav.g[sIdx] = 0;
  nav.f[sIdx] = Math.hypot(goal.gx - start.gx, goal.gz - start.gz);
  nav.parent[sIdx] = -1;
  nav.opened[sIdx] = stamp;
  heap.push(sIdx, nav.f[sIdx]);

  let iter = 0;
  let bestNode = sIdx;
  let bestDist = Infinity;
  let found = false;
  while (heap.size > 0 && iter < maxIter) {
    iter++;
    const cur = heap.pop();
    if (nav.closed[cur] === stamp) continue;
    nav.closed[cur] = stamp;
    if (cur === gIdx) {
      bestNode = gIdx;
      found = true;
      break;
    }
    const cx = cur % nav.size;
    const cz = (cur / nav.size) | 0;
    const dGoal = Math.hypot(goal.gx - cx, goal.gz - cz);
    if (dGoal < bestDist) {
      bestDist = dGoal;
      bestNode = cur;
    }
    const curG = nav.g[cur];
    for (let d = 0; d < 8; d++) {
      const dx = DIRS_8[d][0];
      const dz = DIRS_8[d][1];
      const nx = cx + dx;
      const nz = cz + dz;
      if (!isWalkableCell(nav, nx, nz)) continue;
      const nIdx = cellIndex(nav, nx, nz);
      if (nav.closed[nIdx] === stamp) continue;
      // não cortar quina entre duas células bloqueadas
      if (dx !== 0 && dz !== 0 &&
          (!isWalkableCell(nav, cx + dx, cz) || !isWalkableCell(nav, cx, cz + dz))) continue;
      const tentative = curG + DIRS_8[d][2];
      if (nav.opened[nIdx] !== stamp || tentative < nav.g[nIdx]) {
        nav.opened[nIdx] = stamp;
        nav.parent[nIdx] = cur;
        nav.g[nIdx] = tentative;
        nav.f[nIdx] = tentative + Math.hypot(goal.gx - nx, goal.gz - nz) * 1.08;
        heap.push(nIdx, nav.f[nIdx]);
      }
    }
  }

  if (!found && bestDist > 0 && bestNode === sIdx) return null;

  const raw = [];
  let cur = bestNode;
  let guard = 0;
  while (cur !== -1 && cur !== sIdx && guard++ < nav.size * nav.size) {
    raw.push({ gx: cur % nav.size, gz: (cur / nav.size) | 0 });
    cur = nav.parent[cur];
  }
  raw.reverse();
  if (raw.length === 0) return [{ x: cellToWorld(nav, goal.gx), z: cellToWorld(nav, goal.gz) }];

  // Suavização: pula para o ponto mais distante com linha de visão.
  const smooth = [];
  let anchor = { gx: start.gx, gz: start.gz };
  let i = 0;
  while (i < raw.length) {
    let far = i;
    for (let j = Math.min(raw.length - 1, i + 14); j > i; j--) {
      if (gridLos(nav, anchor.gx, anchor.gz, raw[j].gx, raw[j].gz)) {
        far = j;
        break;
      }
    }
    smooth.push({ x: cellToWorld(nav, raw[far].gx), z: cellToWorld(nav, raw[far].gz) });
    anchor = raw[far];
    i = far + 1;
  }
  return smooth.length ? smooth : EMPTY_PATH.slice();
}

/** Linha de visão em coordenadas de mundo (amostra a grade, como o protótipo). */
export function hasLineOfSight(nav, a, b) {
  if (!a || !b) return false;
  return gridLos(
    nav,
    worldToCell(nav, a.x),
    worldToCell(nav, a.z),
    worldToCell(nav, b.x),
    worldToCell(nav, b.z),
  );
}

/**
 * Empurra um corpo para fora de um obstáculo sólido (parede). Devolve a posição
 * resolvida — a sim usa isso em todo deslocamento, então ninguém atravessa a
 * Cornucópia nem sai do hexágono.
 */
export function resolveObstacles(nav, x, z, radius = MATCH.tributeRadius) {
  let nx = x;
  let nz = z;
  for (const obs of nav.obstacles) {
    const ox = nx - obs.x;
    const oz = nz - obs.z;
    const minD = obs.r + radius;
    const d = Math.hypot(ox, oz);
    if (d < minD && d > 0.0001) {
      nx += (ox / d) * (minD - d);
      nz += (oz / d) * (minD - d);
    } else if (d <= 0.0001) {
      nx += minD;
    }
  }
  // parede do hexágono: puxa de volta para dentro
  const hd = hexDistance(nx, nz);
  const limit = MATCH.arenaRadius - radius;
  if (hd > limit) {
    const k = limit / hd;
    nx *= k;
    nz *= k;
  }
  return { x: nx, z: nz };
}

export default { createNav, findPath, hasLineOfSight, rebuild, isWalkableAt, resolveObstacles };
