/**
 * format.js — formatação e matemática de leitura do HUD.
 *
 * Tudo aqui é função pura (testável em Node) e sem número de gameplay novo:
 * a curva de XP vem de `PROGRESSION` em params.js.
 */
import { PROGRESSION } from '../core/params.js';

/** @param {number} v @param {number} lo @param {number} hi */
export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Número no formato pt-BR (vírgula decimal). */
export function ptNumber(value, digits = 1) {
  const n = Number.isFinite(value) ? value : 0;
  return n.toFixed(digits).replace('.', ',');
}

/**
 * Cronômetro MM:SS. Negativo vira 00:00; NaN vira 00:00.
 * @param {number} seconds
 * @returns {string}
 */
export function formatTime(seconds) {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/** Mesmo formato, para durações longas (usado no fim de partida). */
export function formatDuration(seconds) {
  return formatTime(seconds);
}

/**
 * Texto curto de recarga.
 * @param {number} remaining segundos restantes
 * @returns {string}
 */
export function formatCooldown(remaining) {
  if (!(remaining > 0)) return 'pronta';
  if (remaining >= 10) return `${Math.ceil(remaining)}s`;
  return `${ptNumber(remaining, 1)}s`;
}

/** Porcentagem inteira para barras e textos. */
export function formatPct(ratio, digits = 0) {
  const r = Number.isFinite(ratio) ? clamp(ratio, 0, 1) : 0;
  return `${(r * 100).toFixed(digits).replace('.', ',')}%`;
}

/**
 * Porcentagem em partes, para o HUD desenhar `valor` e `%` em pesos
 * diferentes (o `%` em monoespaçada de 11 px lê como "X" a 1080p).
 * @param {number} ratio 0..1
 * @param {number} [digits]
 * @returns {{value: string, unit: string}}
 */
export function formatPctParts(ratio, digits = 0) {
  const r = Number.isFinite(ratio) ? clamp(ratio, 0, 1) : 0;
  return { value: (r * 100).toFixed(digits).replace('.', ','), unit: '%' };
}

/**
 * Tempo relativo curto para o feed: "agora", "7s", "2m", "12m".
 * Negativo e NaN caem em "agora".
 * @param {number} seconds diferença já em segundos
 */
export function formatAgo(seconds) {
  const s = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  if (s < 1) return 'agora';
  if (s < 60) return `${Math.floor(s)}s`;
  return `${Math.floor(s / 60)}m`;
}

/** Rótulo de tecla legível a partir de `KeyboardEvent.code` ('Digit1' → '1'). */
export function keyLabel(code) {
  const raw = String(code ?? '');
  if (!raw) return '—';
  if (raw === 'Escape' || raw === 'Esc') return 'Esc';
  if (raw.startsWith('Digit')) return raw.slice(5);
  if (raw.startsWith('Key')) return raw.slice(3);
  if (raw.startsWith('Numpad')) return raw.slice(6);
  if (raw === 'ArrowUp') return '↑';
  if (raw === 'ArrowDown') return '↓';
  if (raw === 'ArrowLeft') return '←';
  if (raw === 'ArrowRight') return '→';
  return raw;
}

/**
 * Estado visual de recarga de uma habilidade.
 * `fraction` é a fatia AINDA em recarga (1 = acabou de usar, 0 = pronta).
 *
 * @param {number} remaining
 * @param {number} total
 */
export function cooldownState(remaining, total) {
  const t = Number.isFinite(total) && total > 0 ? total : 0;
  const r = clamp(Number.isFinite(remaining) ? remaining : 0, 0, t || Number.MAX_SAFE_INTEGER);
  return {
    remaining: r,
    total: t,
    fraction: t > 0 ? clamp(r / t, 0, 1) : 0,
    ready: r <= 0,
  };
}

/**
 * XP necessária para sair do nível `level` (docs/06: X(L) = round(4 × 1,15^(L−1))).
 * @param {number} level
 */
export function xpToNext(level) {
  const l = Math.max(1, Math.floor(Number.isFinite(level) ? level : 1));
  if (l >= PROGRESSION.maxLevel) return 0;
  return Math.round(PROGRESSION.curveBase * PROGRESSION.curveGrowth ** (l - 1));
}

/** XP acumulada necessária para chegar ao nível `level` (nível 1 = 0). */
export function xpFloorForLevel(level) {
  const l = Math.max(1, Math.floor(Number.isFinite(level) ? level : 1));
  let sum = 0;
  for (let i = 1; i < l; i += 1) sum += xpToNext(i);
  return sum;
}

/**
 * Progresso de XP do ator, tolerante a estado que guarda XP total.
 * @param {number} xp XP acumulada na partida
 * @param {number} level
 */
export function xpProgress(xp, level) {
  const lvl = Math.max(1, Math.min(PROGRESSION.maxLevel, Math.floor(level || 1)));
  const total = Math.max(0, Number.isFinite(xp) ? xp : 0);
  const floor = xpFloorForLevel(lvl);
  const need = xpToNext(lvl);
  const into = Math.max(0, total - floor);
  const maxed = lvl >= PROGRESSION.maxLevel;
  return {
    level: lvl,
    xp: total,
    into: maxed ? need : Math.min(into, need),
    need,
    maxed,
    pct: maxed || need <= 0 ? 1 : clamp(into / need, 0, 1),
  };
}

/** "01:18" → 78 (para teclas/seed digitados, não usado no HUD ainda). */
export function parseTime(text) {
  const m = /^(\d{1,3}):([0-5]\d)$/.exec(String(text || '').trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}
