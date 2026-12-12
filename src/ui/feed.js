/**
 * feed.js — feed de combate com pool fixo de linhas.
 *
 * Lê `state.events` (fila do tick) e, se o núcleo preferir, `state.feed`.
 * Cada evento é consumido uma vez: a chave `tipo|at|ids` evita repetição
 * quando outro módulo ainda não limpou a fila.
 */
import { el, setClass, setText } from './dom.js';
import { formatAgo, formatTime } from './format.js';
import { buildEventSprite, eventIconUse, setIconHref } from './icons.js';
import { findActor } from './stateView.js';

const MAX_ROWS = 5;
const LIFETIME = 9; // segundos na tela
const TONE_BY_TYPE = {
  kill: 'kill',
  death: 'death',
  'zone:gas': 'gas',
  'zone:shrink': 'warn',
  'skill:cast': 'plain',
  'skill:impact': 'plain',
  pickup: 'item',
  levelup: 'gold',
  'group:invite': 'social',
  'group:join': 'social',
  'group:leave': 'social',
  'sponsor:drop': 'sponsor',
  'hazard:poison': 'poison',
  'match:start': 'gold',
  'match:end': 'gold',
  feed: 'plain',
};

function labelOf(state, value, fallback = 'alguém') {
  if (value == null) return fallback;
  if (typeof value === 'object') return value.label ?? value.name ?? fallback;
  if (typeof value === 'string') {
    const actor = findActor(state, Number(value));
    return actor?.label ?? value;
  }
  const actor = findActor(state, value);
  return actor?.label ?? `#${String(value).padStart(2, '0')}`;
}

function skillName(state, ev) {
  return ev.name ?? ev.skillName ?? (ev.skill ? String(ev.skill) : 'habilidade');
}

/**
 * Converte um SimEvent em pedaços de texto. Desconhecido vira null (ignorado).
 * O núcleo manda `actorId`/`label`/`killerLabel`; o mock e o CONTRACTS usam
 * `actor`/`victim`. As duas formas são aceitas.
 * @param {any} state
 * @param {any} ev
 * @returns {{parts: Array<{text:string,tone?:string}>, tone: string}|null}
 */
export function eventToLine(state, ev) {
  if (!ev || typeof ev !== 'object') return null;
  const type = String(ev.type ?? '');
  const tone = TONE_BY_TYPE[type] ?? 'plain';
  const who = labelOf(state, ev.actor ?? ev.actorId ?? ev.tribute ?? ev.targetId ?? ev.actorLabel ?? ev.label);
  const killer = labelOf(state, ev.killer ?? ev.killerId ?? ev.by ?? ev.source ?? ev.killerLabel);
  const victim = labelOf(state, ev.victim ?? ev.target ?? ev.dead ?? ev.label);

  switch (type) {
    case 'kill':
      return { tone, parts: [{ text: killer, tone: 'gold' }, { text: ' abateu ' }, { text: victim, tone: 'plain' }] };
    case 'death':
      return {
        tone,
        parts: [{ text: victim, tone: 'plain' }, { text: ` morreu${ev.cause ? ` (${ev.cause})` : ''}` }],
      };
    case 'zone:gas':
      return {
        tone,
        parts: [{ text: 'Gás tóxico', tone: 'gas' }, { text: ` atingiu ${who}` }],
      };
    case 'zone:shrink':
      return {
        tone,
        parts: [
          { text: 'Cúpula', tone: 'warn' },
          { text: ` fechando${ev.phaseNumber ? ` — fase ${ev.phaseNumber}` : ev.phase != null ? ` — fase ${Number(ev.phase) + 1}` : ''}` },
        ],
      };
    case 'skill:cast':
      return {
        tone,
        parts: [{ text: who, tone: 'gold' }, { text: ` usou ${skillName(state, ev)}` }],
      };
    case 'skill:impact':
      return {
        tone,
        parts: [{ text: skillName(state, ev), tone: 'gold' }, { text: ` acertou ${victim}` }],
      };
    case 'pickup':
      return {
        tone,
        parts: [{ text: who, tone: 'gold' }, { text: ` pegou ${ev.item ?? ev.itemName ?? 'suprimento'}` }],
      };
    case 'levelup':
      return {
        tone,
        parts: [{ text: who, tone: 'gold' }, { text: ` chegou ao nível ${ev.level ?? ev.value ?? '?'}` }],
      };
    case 'group:invite':
      return {
        tone,
        parts: [{ text: who, tone: 'gold' }, { text: ' propôs aliança a ' }, { text: victim }],
      };
    case 'group:join':
      return { tone, parts: [{ text: who, tone: 'gold' }, { text: ' entrou no grupo' }] };
    case 'group:leave':
      return { tone, parts: [{ text: who, tone: 'gold' }, { text: ' saiu do grupo' }] };
    case 'sponsor:drop':
      return {
        tone,
        parts: [
          { text: 'Patrocínio', tone: 'sponsor' },
          { text: `: ${ev.item ?? ev.itemName ?? 'suprimento'} perto de ${who}` },
        ],
      };
    case 'hazard:poison':
      return { tone, parts: [{ text: who, tone: 'plain' }, { text: ' pisou em planta venenosa' }] };
    case 'match:start':
      return { tone, parts: [{ text: 'A arena abriu', tone: 'gold' }, { text: ': 24 tributos' }] };
    case 'match:end':
      return { tone, parts: [{ text: 'Fim da partida', tone: 'gold' }, { text: ev.winner ? ` — ${labelOf(state, ev.winner)} venceu` : '' }] };
    case 'feed':
      return { tone, parts: [{ text: String(ev.text ?? ev.message ?? ev.label ?? '') }] };
    default:
      return null;
  }
}

function keyOf(ev) {
  const ids = [ev.actor, ev.actorId, ev.killer, ev.killerId, ev.victim, ev.target, ev.source]
    .map((v) => (typeof v === 'object' ? v?.id : v) ?? '')
    .join(',');
  return `${ev.type}|${ev.at ?? ''}|${ids}|${ev.amount ?? ''}|${ev.level ?? ''}|${ev.text ?? ''}`;
}

export class Feed {
  /** @param {HTMLElement} host */
  constructor(host) {
    this.host = host;
    this.rows = [];
    this.seen = new Set();
    this.time = 0;
    this.entries = [];
    // Sprite único com os ícones de evento; cada linha usa <use> (sem criar nó por evento).
    this.sprite = buildEventSprite();
    host.append(this.sprite);
    for (let i = 0; i < MAX_ROWS; i += 1) {
      const spans = [
        el('span', { class: 'feed__part' }),
        el('span', { class: 'feed__part' }),
        el('span', { class: 'feed__part' }),
      ];
      const text = el('span', { class: 'feed__text' }, spans);
      const icon = eventIconUse('plain', { size: 13 });
      const ago = el('span', { class: 'feed__ago', text: '' });
      const row = el('div', { class: 'feed__row', attrs: { 'aria-hidden': 'true' } }, [icon, text, ago]);
      host.append(row);
      this.rows.push({ row, icon, text, spans, ago, born: -Infinity, line: null, tone: null });
    }
  }

  /** Consome eventos novos e expira linhas velhas. */
  update(state, view) {
    const raw = view.clock;
    if (Number.isFinite(raw)) {
      if (raw + 1 < this.time) this.clear(); // nova partida: relógio voltou
      this.time = raw;
    } else {
      this.time += 1 / 10; // sem relógio no estado: tempo local de HUD
    }
    const time = this.time;
    const events = Array.isArray(state?.events) ? state.events : [];
    for (const ev of events) this.accept(state, ev);
    if (this.seen.size > 400) this.seen.clear();

    let changed = false;
    for (const entry of this.rows) {
      // carimbo no futuro (evento do tick que o HUD leu antes do relógio) conta como agora
      const age = Math.max(0, time - entry.born);
      const alive = !!entry.line && age < LIFETIME;
      if (entry.row.hidden === alive) {
        entry.row.hidden = !alive;
        entry.row.setAttribute('aria-hidden', alive ? 'false' : 'true');
        changed = true;
      }
      if (alive) {
        // Sem esmaecer texto sobre o cenário: mantém o contraste até a linha expirar.
        setText(entry.ago, formatAgo(age));
      }
    }
    return changed;
  }

  push(line, time) {
    this.entries.push({ ...line, born: time });
    if (this.entries.length > MAX_ROWS) this.entries.shift();
    this.render();
  }

  /**
   * Aceita um evento de fora da fila do estado (main drena state.events antes
   * do HUD). Devolve true quando virou linha nova.
   */
  accept(state, ev) {
    if (!ev || typeof ev !== 'object') return false;
    const key = keyOf(ev);
    if (!key || this.seen.has(key)) return false;
    this.seen.add(key);
    const line = eventToLine(state, ev);
    if (!line) return false;
    // o carimbo é o `at` do evento quando existe (senão o relógio atual);
    // é isso que faz o tempo relativo do feed ser verdadeiro
    const clock = Number.isFinite(ev.at) ? ev.at : Number.isFinite(state?.time) ? state.time : this.time;
    this.time = Math.max(this.time, clock);
    this.push(line, clock);
    return true;
  }

  /** Redistribui as entradas no pool (mais nova no topo). */
  render() {
    const list = this.entries.slice(-MAX_ROWS).reverse();
    for (let i = 0; i < this.rows.length; i += 1) {
      const entry = this.rows[i];
      const data = list[i];
      if (!data) {
        entry.line = null;
        entry.row.hidden = true;
        setText(entry.spans[0], '');
        setText(entry.spans[1], '');
        setText(entry.spans[2], '');
        setText(entry.ago, '');
        continue;
      }
      entry.line = data;
      entry.born = data.born;
      entry.row.hidden = false;
      entry.row.dataset.tone = data.tone ?? 'plain';
      // o ícone vem do sprite por <use>: troca só o href, sem criar nó
      if (entry.tone !== (data.tone ?? 'plain')) {
        entry.tone = data.tone ?? 'plain';
        setIconHref(entry.icon, entry.tone);
      }
      const parts = data.parts.slice(0, 3);
      for (let p = 0; p < 3; p += 1) {
        const part = parts[p];
        setText(entry.spans[p], part?.text ?? '');
        entry.spans[p].className = `feed__part tone--${part?.tone ?? 'plain'}`;
      }
      setClass(entry.row, 'feed__row--stamp', false);
    }
  }

  /** Texto puro das linhas visíveis (usado em teste e no modo espectador). */
  lines() {
    return this.entries.map((e) => e.parts.map((p) => p.text).join(''));
  }

  clear() {
    this.entries = [];
    this.seen.clear();
    this.render();
  }
}

/** Hora do evento no feed (ex.: 12:40), para telas de resumo. */
export function stamp(seconds) {
  return formatTime(seconds);
}
