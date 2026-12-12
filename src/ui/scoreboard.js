/**
 * scoreboard.js — placar dos 24 (Tab) e cartão do tributo.
 *
 * Ordem: vivos primeiro, por abates ↓, nível ↓, vida relativa ↓, id ↑.
 * Mortos por último, também por abates ↓ e id ↑. É determinística e testável.
 */
import { CLASSES, MATCH, ROSTER } from '../core/params.js';
import { el, setBar, setClass, setText } from './dom.js';
import { formatPct, formatTime, ptNumber, xpProgress } from './format.js';
import { className } from './abilities.js';

const STATUS_TEXT = { stun: 'atordoado', slow: 'lento', invisible: 'invisível', shield: 'escudo', poison: 'veneno', rooted: 'preso' };

/** @param {any} a @param {string} key */
function killCount(a) {
  return Number.isFinite(a?.kills) ? a.kills : 0;
}

/**
 * @param {any[]} actors
 * @param {number} [playerId]
 */
export function sortScoreboard(actors, playerId) {
  const list = Array.isArray(actors) ? actors.filter((a) => a && a.id <= MATCH.tributes) : [];
  const copy = list.slice();
  copy.sort((a, b) => {
    const aliveDiff = (b.alive ? 1 : 0) - (a.alive ? 1 : 0);
    if (aliveDiff !== 0) return aliveDiff;
    const kills = killCount(b) - killCount(a);
    if (kills !== 0) return kills;
    const level = (b.level ?? 1) - (a.level ?? 1);
    if (level !== 0) return level;
    if (a.alive && b.alive) {
      const ra = a.maxHp > 0 ? a.hp / a.maxHp : 0;
      const rb = b.maxHp > 0 ? b.hp / b.maxHp : 0;
      if (Math.abs(rb - ra) > 0.001) return rb - ra;
    }
    if (a.id === playerId) return -1;
    if (b.id === playerId) return 1;
    return a.id - b.id;
  });
  return copy;
}

function rosterOf(actor) {
  return ROSTER.find((r) => r.id === actor?.id) ?? null;
}

function tagOf(actor) {
  return rosterOf(actor)?.short ?? (actor?.classId ? className(actor.classId).slice(0, 3).toUpperCase() : '—');
}

export class Scoreboard {
  /**
   * @param {(id:number)=>void} [onSelect]
   * @param {()=>void} [onClose]
   */
  constructor(onSelect, onClose) {
    this.onSelect = onSelect;
    this.onClose = onClose;
    this.orderKey = '';
    this.rows = new Map();
    this.selectedId = null;

    this.count = el('span', { class: 'score__count', text: '24 / 24' });
    this.hint = el('span', { class: 'score__hint', text: 'TAB fecha · clique num tributo para ver o cartão' });
    this.colA = el('div', { class: 'score__col' });
    this.colB = el('div', { class: 'score__col' });
    this.card = el('aside', { class: 'tribute-card', attrs: { 'aria-live': 'polite' } });

    this.el = el('section', { class: 'screen screen--score', attrs: { 'data-screen': 'scoreboard' } }, [
      el('div', { class: 'screen__inner screen__inner--score' }, [
        el('header', { class: 'screen__head' }, [
          el('div', {}, [
            el('p', { class: 'screen__kicker', text: 'HUNTER HERO’S // ARENA #04' }),
            el('h2', { class: 'screen__title', text: 'PLACAR DOS 24' }),
          ]),
          el('div', { class: 'score__meta' }, [
            this.count,
            this.hint,
            el('button', {
              class: 'btn btn--ghost',
              attrs: { type: 'button' },
              text: 'FECHAR',
              on: { click: () => this.onClose?.() },
            }),
          ]),
        ]),
        el('div', { class: 'score__body' }, [this.colA, this.colB, this.card]),
      ]),
    ]);

    for (let id = 1; id <= MATCH.tributes; id += 1) {
      const num = el('span', { class: 'score__num', text: `#${String(id).padStart(2, '0')}` });
      const tag = el('span', { class: 'score__tag', text: '—' });
      const name = el('span', { class: 'score__name', text: '—' });
      const hp = el('i', { class: 'score__hp' });
      const lvl = el('span', { class: 'score__lvl', text: '1' });
      const kills = el('span', { class: 'score__kills', text: '0' });
      const status = el('span', { class: 'score__status', text: 'VIVO' });
      const row = el(
        'button',
        {
          class: 'score__row',
          attrs: { type: 'button', 'data-id': String(id) },
          on: { click: () => this.select(id) },
        },
        [num, tag, name, el('span', { class: 'score__bar' }, [hp]), lvl, kills, status],
      );
      this.rows.set(id, { row, num, tag, name, hp, lvl, kills, status, data: null });
      (id <= 12 ? this.colA : this.colB).append(row);
    }
    this.renderCard(null);
  }

  select(id) {
    this.selectedId = id;
    const entry = this.rows.get(id);
    this.renderCard(entry?.data ?? null);
    for (const [rowId, item] of this.rows) setClass(item.row, 'is-selected', rowId === id);
    this.onSelect?.(id);
  }

  /** @param {any[]} actors @param {any} view */
  update(actors, view) {
    const sorted = sortScoreboard(actors, view?.player?.id);
    this.count.textContent = `${view?.alive ?? 0} / ${view?.total ?? MATCH.tributes}`;
    const key = sorted.map((a) => `${a.id}:${a.alive ? 1 : 0}:${killCount(a)}:${a.level ?? 1}`).join('|');
    if (key !== this.orderKey) {
      this.orderKey = key;
      // reposiciona os nós já criados; nenhum elemento novo
      const half = Math.ceil(sorted.length / 2);
      const colA = sorted.slice(0, half);
      const colB = sorted.slice(half);
      for (const a of colA) this.colA.append(this.rows.get(a.id).row);
      for (const a of colB) this.colB.append(this.rows.get(a.id).row);
    }
    for (const a of sorted) {
      const item = this.rows.get(a.id);
      if (!item) continue;
      item.data = a;
      const cs = CLASSES[a.classId] ?? null;
      setText(item.num, `#${String(a.id).padStart(2, '0')}`);
      setText(item.tag, tagOf(a));
      setText(item.name, a.label ?? `Tributo #${a.id}`);
      setText(item.lvl, `N${a.level ?? 1}`);
      setText(item.kills, String(killCount(a)));
      setText(item.status, a.alive ? 'VIVO' : 'CAÍDO');
      setBar(item.hp, a.maxHp > 0 ? a.hp / a.maxHp : 0);
      setClass(item.row, 'is-dead', !a.alive);
      setClass(item.row, 'is-player', a.id === view?.player?.id);
      item.row.title = cs ? `${cs.name} · ${Math.round(a.hp)}/${Math.round(a.maxHp)} de vida` : '';
    }
    if (this.selectedId != null) {
      const entry = this.rows.get(this.selectedId);
      if (entry) this.renderCard(entry.data);
    }
  }

  renderCard(actor) {
    const host = this.card;
    host.textContent = '';
    if (!actor) {
      host.append(
        el('p', { class: 'tribute-card__empty', text: 'Clique num tributo para ver o cartão completo.' }),
      );
      return;
    }
    const cs = CLASSES[actor.classId] ?? null;
    const xp = xpProgress(actor.xp ?? 0, actor.level ?? 1);
    const status = Object.entries(actor.status ?? {})
      .filter(([, v]) => v)
      .map(([k, v]) => `${STATUS_TEXT[k] ?? k} ${ptNumber(v, 1)}s`);
    host.append(
      el('header', { class: 'tribute-card__head' }, [
        el('span', { class: 'tribute-card__id', text: `#${String(actor.id).padStart(2, '0')}` }),
        el('div', {}, [
          el('h3', { class: 'tribute-card__name', text: actor.label ?? `Tributo #${actor.id}` }),
          el('p', { class: 'tribute-card__class', text: cs ? `${cs.name} · ${cs.key}` : 'sem classe' }),
        ]),
        el('span', { class: `tribute-card__state ${actor.alive ? 'is-alive' : 'is-dead'}`, text: actor.alive ? 'VIVO' : 'CAÍDO' }),
      ]),
      el('dl', { class: 'tribute-card__grid' }, [
        stat('Vida', `${Math.round(actor.hp ?? 0)} / ${Math.round(actor.maxHp ?? 0)}`),
        stat('Nível', `${actor.level ?? 1} · ${xp.maxed ? 'máx.' : `${xp.into}/${xp.need} XP`}`),
        stat('Abates', String(killCount(actor))),
        stat('Grupo', actor.groupId != null ? `#${actor.groupId}` : 'sozinho'),
        stat('Arma', actor.weapon?.name ?? 'desarmado'),
        stat('Armadura', formatPct(actor.armor ?? 0)),
      ]),
      el('div', { class: 'tribute-card__xp' }, [
        el('span', { class: 'label', text: 'XP' }),
        el('span', { class: 'meter' }, [el('i', { class: 'meter__fill', style: { '--bar': `${(xp.pct * 100).toFixed(1)}%` } })]),
      ]),
      status.length
        ? el('p', { class: 'tribute-card__status', text: status.join(' · ') })
        : null,
      cs
        ? el('ul', { class: 'tribute-card__stats' }, [
            el('li', { text: `Vida base ${cs.hp}` }),
            el('li', { text: `Vel. ${ptNumber(cs.speed, 1)} m/s` }),
            el('li', { text: `Dano ${cs.damage}` }),
            el('li', { text: `Alcance ${ptNumber(cs.range, 1)} m` }),
            el('li', { text: `Recarga ${ptNumber(cs.cooldown, 2)} s` }),
            el('li', { text: `Visão ${ptNumber(cs.vision, 1)} m` }),
          ])
        : null,
    );
  }
}

function stat(label, value) {
  return el('div', { class: 'stat' }, [
    el('dt', { class: 'stat__label', text: label }),
    el('dd', { class: 'stat__value', text: value }),
  ]);
}

/** Resumo de fim de partida a partir dos atores. */
export function matchSummary(actors, playerId, clock) {
  const list = (actors ?? []).filter((a) => a && a.id <= MATCH.tributes);
  const alive = list.filter((a) => a.alive);
  const player = list.find((a) => a.id === playerId) ?? null;
  const mvp = list.slice().sort((a, b) => killCount(b) - killCount(a) || (b.level ?? 1) - (a.level ?? 1))[0] ?? null;
  return {
    winnerId: alive.length === 1 ? alive[0].id : null,
    winner: alive.length === 1 ? alive[0] : null,
    alive: alive.length,
    total: MATCH.tributes,
    player,
    mvp,
    time: clock,
    timeText: formatTime(clock ?? 0),
  };
}
