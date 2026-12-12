/**
 * minimap.js — minimapa hexagonal da arena, desenhado a 10 Hz.
 *
 * O que aparece (tarefa 06): arena como hexágono, cúpula como hexágono
 * encolhendo, Cornucópia no centro, tributos como pontos, aliados do grupo em
 * dourado e o jogador com anel. Nada de criar nó por frame: o canvas é pintado
 * de uma vez e só quando o conteúdo muda (`minimapKey`).
 *
 * Custo: ~40 operações de canvas por redesenho, e o redesenho só acontece
 * quando alguém anda 0,5 m. Com o navegador sem contexto 2D (happy-dom) tudo
 * vira no-op silencioso, para os testes de DOM rodarem em Node.
 */
import { MATCH } from '../core/params.js';
import { clamp } from './format.js';

/** Tamanho em px CSS; o HUD dimensiona o canvas pelo CSS e o JS só acompanha. */
export const MINIMAP_SIZE = 168;

export const MARKER_TINT = Object.freeze({
  player: '#fff1cf',
  ally: '#f2c46b',
  tribute: '#c87a3c',
  dead: '#6f5748',
  dome: '#e56d2c',
  cornucopia: '#f7d489',
});

/**
 * Metros do plano (x,z) → pixel do minimapa. O centro da arena é o centro.
 * @param {number} x @param {number} z @param {number} size
 */
export function toPixel(x, z, size = MINIMAP_SIZE) {
  const half = size / 2;
  const k = half / (MATCH.arenaRadius * 1.04);
  return [half + (Number(x) || 0) * k, half + (Number(z) || 0) * k];
}

/** Pontos de um hexágono "pointy-top", o mesmo desenho da arena. */
export function hexPoints(cx, cy, r, steps = 6, phase = -Math.PI / 6) {
  const pts = [];
  for (let i = 0; i < steps; i += 1) {
    const a = (Math.PI * 2 * i) / steps + phase;
    pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  return pts;
}

/**
 * Marcadores do minimapa em unidades de mundo. É o contrato que o desenho
 * consome e que o teste verifica (jogador com anel, aliados em dourado etc.).
 * @param {any} state
 * @param {any} view buildView(state)
 */
export function collectMarkers(state, view) {
  const actors = (state?.actors ?? state?.tributes ?? []).filter((a) => a && a.kind !== 'fauna' && a.id <= MATCH.tributes);
  const playerId = view?.player?.id ?? null;
  const groupId = view?.group?.id ?? null;
  const player = [];
  const allies = [];
  const tributes = [];
  const dead = [];

  for (const a of actors) {
    const m = { id: a.id, x: Number(a.pos?.x) || 0, z: Number(a.pos?.z) || 0 };
    if (!a.alive) {
      dead.push({ ...m, kind: 'dead', tint: MARKER_TINT.dead });
      continue;
    }
    if (a.id === playerId) {
      player.push({ ...m, kind: 'player', tint: MARKER_TINT.player, ring: true });
    } else if (groupId != null && a.groupId != null && a.groupId === groupId) {
      allies.push({ ...m, kind: 'ally', tint: MARKER_TINT.ally });
    } else {
      tributes.push({ ...m, kind: 'tribute', tint: MARKER_TINT.tribute });
    }
  }

  const dome = view?.dome ?? null;
  return {
    size: MINIMAP_SIZE,
    arenaRadius: MATCH.arenaRadius,
    dome: dome && Number.isFinite(dome.radius)
      ? { kind: 'dome', cx: Number(dome.center?.x) || 0, cz: Number(dome.center?.z) || 0, r: Math.max(0, dome.radius) }
      : null,
    cornucopia: { kind: 'cornucopia', x: 0, z: 0, tint: MARKER_TINT.cornucopia },
    player,
    allies,
    tributes,
    dead,
    counts: { player: player.length, allies: allies.length, tributes: tributes.length, dead: dead.length },
  };
}

/** Chave barata: só redesenha quando alguém anda 0,5 m ou a cúpula muda. */
export function minimapKey(markers, size = MINIMAP_SIZE) {
  if (!markers) return '';
  const q = (v) => (Math.round((Number(v) || 0) * 2) / 2).toFixed(1);
  const pts = [...markers.player, ...markers.allies, ...markers.tributes].map((m) => `${m.kind[0]}${m.id}:${q(m.x)}:${q(m.z)}`);
  const dome = markers.dome ? `d${q(markers.dome.cx)}:${q(markers.dome.cz)}:${markers.dome.r.toFixed(2)}` : 'd-';
  return `${size}|${dome}|${pts.join('|')}`;
}

export class Minimap {
  /** @param {HTMLCanvasElement} canvas */
  constructor(canvas, { size = MINIMAP_SIZE } = {}) {
    this.canvas = canvas;
    this.size = size;
    this.ctx = typeof canvas?.getContext === 'function' ? canvas.getContext('2d') : null;
    this.dpr = typeof window !== 'undefined' && window.devicePixelRatio ? clamp(window.devicePixelRatio, 1, 2) : 1;
    this.lastKey = '';
    this.lastDrawMs = 0;
    this.drawCount = 0;
    this.markers = null;
    this.resize(size);
  }

  /** Acompanha o tamanho CSS do canvas (o HUD manda no layout). */
  resize(size = null, dpr = null) {
    const css = Number(size) || (this.canvas?.clientWidth ? this.canvas.clientWidth : this.size);
    this.size = Math.max(96, Math.round(css));
    if (dpr) this.dpr = clamp(dpr, 1, 2);
    const px = Math.round(this.size * this.dpr);
    if (this.canvas && (this.canvas.width !== px || this.canvas.height !== px)) {
      this.canvas.width = px;
      this.canvas.height = px;
    }
  }

  /**
   * @param {any} state
   * @param {any} view buildView(state)
   */
  update(state, view) {
    if (!this.ctx) return false;
    // O tamanho físico é fixo; o CSS escala o canvas junto com a moldura.
    // Não ler clientWidth aqui: o HUD acabou de escrever no DOM.
    const markers = collectMarkers(state, view);
    const key = minimapKey(markers, this.size);
    this.markers = markers;
    if (key === this.lastKey) return false;
    this.lastKey = key;
    const t0 = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
    this.draw(markers);
    const t1 = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
    this.lastDrawMs = t1 - t0;
    this.drawCount += 1;
    return true;
  }

  draw(markers = this.markers) {
    const ctx = this.ctx;
    if (!ctx || !markers) return;
    const S = this.size;
    const dpr = this.dpr;
    const k = S / 2 / (MATCH.arenaRadius * 1.04);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, S, S);

    // fundo de mapa + hexágono da arena
    const bg = ctx.createRadialGradient(S / 2, S / 2, 4, S / 2, S / 2, S / 2);
    bg.addColorStop(0, 'rgba(40,29,20,0.95)');
    bg.addColorStop(1, 'rgba(12,9,7,0.95)');
    ctx.fillStyle = bg;
    ctx.beginPath();
    this.hexPath(S / 2, S / 2, S / 2 - 4);
    ctx.fill();
    ctx.strokeStyle = 'rgba(242,196,107,0.5)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    this.hexPath(S / 2, S / 2, S / 2 - 4);
    ctx.stroke();

    // anéis de referência (raio de spawn e metade da arena)
    ctx.strokeStyle = 'rgba(242,196,107,0.12)';
    ctx.lineWidth = 1;
    for (const frac of [0.5, 0.766]) {
      ctx.beginPath();
      this.hexPath(S / 2, S / 2, (S / 2 - 4) * frac);
      ctx.stroke();
    }

    // cúpula: hexágono, mesma forma da arena, opacidade conforme fecha
    const dome = markers.dome;
    if (dome && dome.r > 0) {
      const [dx, dz] = toPixel(dome.cx, dome.cz, S);
      const r = dome.r * k;
      ctx.beginPath();
      this.hexPath(dx, dz, r);
      ctx.fillStyle = 'rgba(229,109,44,0.10)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(229,109,44,0.95)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      // borda interna tracejada = próximo anel
      ctx.setLineDash([2, 3]);
      ctx.strokeStyle = 'rgba(240,185,94,0.4)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      this.hexPath(dx, dz, Math.max(3, r * 0.82));
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Cornucópia no centro: losango dourado sobre um anel
    const [cx, cz] = toPixel(markers.cornucopia.x, markers.cornucopia.z, S);
    ctx.beginPath();
    ctx.arc(cx, cz, 5.5, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(247,212,137,0.55)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx, cz - 4);
    ctx.lineTo(cx + 4, cz);
    ctx.lineTo(cx, cz + 4);
    ctx.lineTo(cx - 4, cz);
    ctx.closePath();
    ctx.fillStyle = MARKER_TINT.cornucopia;
    ctx.fill();

    // mortos: cruzeta apagada
    ctx.strokeStyle = 'rgba(111,87,72,0.55)';
    ctx.lineWidth = 1;
    for (const m of markers.dead) {
      const [x, z] = toPixel(m.x, m.z, S);
      ctx.beginPath();
      ctx.moveTo(x - 1.6, z - 1.6);
      ctx.lineTo(x + 1.6, z + 1.6);
      ctx.moveTo(x + 1.6, z - 1.6);
      ctx.lineTo(x - 1.6, z + 1.6);
      ctx.stroke();
    }

    // tributos e aliados
    for (const m of markers.tributes) this.dot(m, 2.3);
    for (const m of markers.allies) this.dot(m, 3, true);
    for (const m of markers.player) this.player(m);

    // norte
    ctx.fillStyle = 'rgba(247,212,137,0.9)';
    ctx.font = '700 9px "Segoe UI", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', S / 2, 8);
  }

  dot(m, r, ring = false) {
    const ctx = this.ctx;
    const [x, z] = toPixel(m.x, m.z, this.size);
    ctx.beginPath();
    ctx.arc(x, z, r, 0, Math.PI * 2);
    ctx.fillStyle = m.tint ?? MARKER_TINT.tribute;
    ctx.fill();
    if (ring) {
      ctx.strokeStyle = 'rgba(12,9,6,0.85)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }

  /** Jogador: ponto claro + anel dourado (o "você está aqui" sem ambiguidade). */
  player(m) {
    const ctx = this.ctx;
    const [x, z] = toPixel(m.x, m.z, this.size);
    ctx.beginPath();
    ctx.arc(x, z, 3.4, 0, Math.PI * 2);
    ctx.fillStyle = MARKER_TINT.player;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, z, 6.4, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(247,212,137,0.95)';
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }

  hexPath(cx, cy, r) {
    const ctx = this.ctx;
    const pts = hexPoints(cx, cy, r);
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.closePath();
  }

  stats() {
    return { size: this.size, dpr: this.dpr, drawMs: this.lastDrawMs, draws: this.drawCount };
  }
}
