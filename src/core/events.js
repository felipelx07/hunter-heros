/**
 * events.js — fila de eventos da simulação.
 *
 * A sim nunca importa apresentação. Ela empurra objetos simples em
 * `state.events`; main.js drena a fila uma vez por frame e distribui para
 * actorView, fx, hud e áudio. Tipos são uma lista fechada (CONTRACTS.md).
 */

/** Lista fechada de tipos de evento. */
export const EVENT_TYPES = Object.freeze([
  'hit',
  'kill',
  'death',
  'levelup',
  'skill:cast',
  'skill:impact',
  'pickup',
  'zone:gas',
  'zone:shrink',
  'group:invite',
  'group:join',
  'group:leave',
  'sponsor:drop',
  'hazard:poison',
  'match:start',
  'match:end',
  'feed',
]);

const TYPE_SET = new Set(EVENT_TYPES);

export function isEventType(type) {
  return TYPE_SET.has(type);
}

/**
 * Empurra um evento datado. `at` é o tempo de partida em segundos, para que a
 * apresentação consiga ordenar eventos mesmo se drenar a fila com atraso.
 * @param {object} state
 * @param {string} type
 * @param {object} [payload]
 */
export function emit(state, type, payload = {}) {
  const ev = { type, at: state.time ?? 0, ...payload };
  state.events.push(ev);
  return ev;
}

/** Texto de feed em PT-BR para os eventos que viram linha no HUD. */
export function feedText(ev) {
  switch (ev.type) {
    case 'kill':
      return ev.killerLabel
        ? `${ev.killerLabel} eliminou ${ev.label}`
        : `${ev.label} caiu para ${ev.cause ?? 'a arena'}`;
    case 'death':
      return `${ev.label} foi eliminado`;
    case 'levelup':
      return `${ev.label} chegou ao nível ${ev.level}`;
    case 'group:join':
      return `${ev.label} entrou no grupo de ${ev.leaderLabel ?? 'outro tributo'}`;
    case 'group:leave':
      return `${ev.label} saiu do grupo`;
    case 'sponsor:drop':
      return `Patrocínio: ${ev.item ?? 'suprimento'} para ${ev.label ?? 'a arena'}`;
    case 'match:start':
      return 'O gongo tocou. Que a arena decida.';
    case 'match:end':
      return ev.winnerLabel ? `${ev.winnerLabel} venceu a arena` : 'Fim da partida';
    default:
      return ev.text ?? '';
  }
}

/** Drena a fila inteira (consumo único). */
export function drainEvents(state) {
  const out = state.events;
  state.events = [];
  return out;
}

/**
 * Empurra um evento de feed já resolvido em texto. Mantém a decisão de
 * redação no sim (que conhece nomes e causas) e deixa o HUD só renderizar.
 */
export function emitFeed(state, text, extra = {}) {
  return emit(state, 'feed', { text, ...extra });
}

export default { EVENT_TYPES, emit, emitFeed, feedText, drainEvents, isEventType };
