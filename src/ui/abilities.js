/**
 * abilities.js — barra Q/W/E/R.
 *
 * Nomes, alcance, recarga e efeito vêm de `ABILITIES` (params.js). O estado de
 * recarga vem do ator: `actor.cooldowns = {Q: segundos}`, `{Q: {remaining}}` ou
 * `{Q: {readyAt}}` (relógio da partida). Ausente = pronta.
 *
 * Custo: a v2 não tem mana/energia (params.ABILITIES não define custo); o slot
 * reserva `data-cost` e o tooltip mostra "—" até o número existir.
 */
import { ABILITIES, CLASSES } from '../core/params.js';
import { clamp, cooldownState, formatCooldown, ptNumber } from './format.js';
import { el, setBar, setClass, setText } from './dom.js';
import { abilityIcon, iconSpec, buildIcon } from './icons.js';
import { ABILITY_KEYS } from './keymap.js';

/** Ícone (SVG) da habilidade — forma pelo tipo, cor pela classe. */
export function iconFor(ability, classId = 'vanguarda', key = 'Q') {
  return buildIcon(iconSpec(classId, key, ability), { size: 32, plate: false });
}

/** Tipo do ícone, para teste e para o painel de debug. */
export function iconTypeOf(ability) {
  return iconSpec('vanguarda', 'Q', ability).type;
}

/** Uma linha por habilidade da classe, na ordem Q/W/E/R. */
export function abilityRows(classId) {
  const table = ABILITIES[classId];
  if (!table) return [];
  return ABILITY_KEYS.map((key) => {
    const ability = table[key] ?? null;
    return { key, ability, ...describe(ability) };
  });
}

/** Texto curto de efeito, sem inventar número. */
export function describe(ability) {
  if (!ability) return { range: '—', effect: 'sem habilidade', cost: null };
  const bits = [];
  if (ability.damage != null) bits.push(`${ability.damage} de dano`);
  if (ability.damagePerSecond != null) bits.push(`${ability.damagePerSecond}/s por ${ability.duration ?? '?'}s`);
  if (ability.heal != null) bits.push(`cura ${ability.heal}`);
  if (ability.shield != null) bits.push(`escudo ${ability.shield}`);
  if (ability.stun != null) bits.push(`atordoa ${ptNumber(ability.stun, 1)}s`);
  if (ability.slow != null) bits.push(`lentidão ${Math.round(ability.slow * 100)}%`);
  if (ability.rootSeconds != null) bits.push(`prende ${ptNumber(ability.rootSeconds, 1)}s`);
  if (ability.invisible != null) bits.push(`invisível ${ptNumber(ability.invisible, 1)}s`);
  if (ability.speedBonus != null) bits.push(`+${Math.round(ability.speedBonus * 100)}% velocidade`);
  if (ability.damageReduction != null) bits.push(`−${Math.round(ability.damageReduction * 100)}% dano recebido`);
  if (ability.blocksVision) bits.push('corta visão');
  if (ability.executeBelow != null) bits.push(`executa abaixo de ${Math.round(ability.executeBelow * 100)}%`);
  return {
    range: Number.isFinite(ability.range) && ability.range > 0 ? `${ability.range} m` : Number.isFinite(ability.radius) ? `raio ${ability.radius} m` : 'em si',
    effect: bits.join(', ') || 'efeito tático',
    cost: ability.cost ?? null,
  };
}

/** Recarga restante (segundos) para uma tecla. */
export function cooldownRemaining(actor, key, clock) {
  const raw = actor?.cooldowns?.[key] ?? actor?.cooldown?.[key] ?? 0;
  if (typeof raw === 'number') return Math.max(0, raw);
  if (raw && typeof raw === 'object') {
    if (Number.isFinite(raw.remaining)) return Math.max(0, raw.remaining);
    if (Number.isFinite(raw.readyAt) && Number.isFinite(clock)) return Math.max(0, raw.readyAt - clock);
    if (Number.isFinite(raw.readyAt)) return Math.max(0, raw.readyAt);
  }
  return 0;
}

/** Linha de recarga combinando ator + tabela de params. */
export function abilityStatus(classId, key, actor, clock) {
  const ability = ABILITIES[classId]?.[key] ?? null;
  const total = ability?.cooldown ?? 0;
  const remaining = cooldownRemaining(actor, key, clock);
  const state = cooldownState(remaining, total);
  return { ...state, label: formatCooldown(state.remaining), total };
}

export class AbilityBar {
  /** @param {HTMLElement} host @param {(cmd:object)=>void} onCommand */
  constructor(host, onCommand) {
    this.host = host;
    this.onCommand = onCommand;
    this.classId = null;
    this.slots = [];
    this.tooltip = el('div', { class: 'ability-tip', attrs: { role: 'tooltip' } });
    document.body.append(this.tooltip);
    this.tooltip.hidden = true;
  }

  /** Troca a classe das habilidades (no máximo uma vez por partida). */
  setClass(classId) {
    if (classId === this.classId) return;
    this.classId = classId;
    this.host.textContent = '';
    this.slots = [];
    const rows = abilityRows(classId);
    for (const row of rows) {
      const key = el('span', { class: 'ability__key', text: row.key });
      const iconWrap = el('span', { class: 'ability__icon' }, [
        abilityIcon(classId, row.key, row.ability, { size: 34, title: row.ability?.name ?? '' }),
      ]);
      const name = el('span', { class: 'ability__name', text: row.ability?.name ?? '—' });
      const cd = el('span', { class: 'ability__cd' });
      const veil = el('i', { class: 'ability__veil' });
      const slot = el(
        'button',
        {
          class: 'ability',
          attrs: {
            type: 'button',
            'aria-label': `${row.key}: ${row.ability?.name ?? 'sem habilidade'} — ${row.effect}`,
            title: `${row.key} · ${row.ability?.name ?? 'sem habilidade'} — ${row.range} · ${row.effect}`,
          },
          on: {
            click: () => this.onCommand?.({ kind: 'skill', skill: row.key, key: row.key, source: 'hud' }),
            pointerenter: (event) => this.showTip(event.currentTarget, row),
            pointerleave: () => this.hideTip(),
            focus: (event) => this.showTip(event.currentTarget, row),
            blur: () => this.hideTip(),
          },
        },
        [key, iconWrap, name, veil, cd],
      );
      slot.dataset.cost = row.cost != null ? String(row.cost) : '';
      if (row.ability) slot.dataset.type = row.ability.type;
      slot.dataset.skill = row.key;
      slot.dataset.tint = classId;
      this.host.append(slot);
      this.slots.push({ key: row.key, slot, cd, veil, icon: iconWrap.firstElementChild, row });
    }
  }

  showTip(slot, row) {
    if (!row?.ability) return;
    const d = describe(row.ability);
    this.tooltip.textContent = '';
    this.tooltip.append(
      el('strong', { class: 'ability-tip__name', text: `${row.key} · ${row.ability.name}` }),
      el('span', { class: 'ability-tip__meta', text: `${d.range} · recarga ${row.ability.cooldown}s · custo ${d.cost ?? '—'}` }),
      el('span', { class: 'ability-tip__effect', text: d.effect }),
    );
    const box = slot.getBoundingClientRect();
    this.tooltip.style.left = `${Math.round(box.left + box.width / 2)}px`;
    this.tooltip.style.top = `${Math.round(box.top - 8)}px`;
    this.tooltip.hidden = false;
  }

  hideTip() {
    this.tooltip.hidden = true;
  }

  /** Atualiza recarga e estado visual a 10 Hz. */
  update(actor, clock) {
    if (!this.classId) return;
    for (const item of this.slots) {
      const st = abilityStatus(this.classId, item.key, actor, clock);
      setClass(item.slot, 'is-cooling', !st.ready);
      setClass(item.slot, 'is-ready', st.ready);
      setBar(item.veil, st.fraction);
      setText(item.cd, st.ready ? '' : st.label);
      const remaining = st.remaining.toFixed(1);
      if (item.slot.dataset.remaining !== remaining) item.slot.dataset.remaining = remaining;
      const ready = st.ready ? '1' : '0';
      if (item.slot.dataset.ready !== ready) item.slot.dataset.ready = ready;
    }
  }

  /** Marca erro/indisponível (ex.: alvo inválido) por 240 ms. */
  flash(key, kind = 'deny') {
    const item = this.slots.find((s) => s.key === key);
    if (!item) return;
    item.slot.dataset.flash = kind;
    setTimeout(() => {
      if (item.slot) delete item.slot.dataset.flash;
    }, 240);
  }

  destroy() {
    this.hideTip();
    this.tooltip.remove();
  }
}

/** Nome da classe para exibição. */
export function className(classId) {
  return CLASSES[classId]?.name ?? 'Sem classe';
}

/** Custo agregado (para o painel de debug e teste). */
export function totalCost(classId) {
  const rows = abilityRows(classId);
  return rows.reduce((sum, r) => sum + (r.cost ?? 0), clamp(rows.length, 0, 4));
}

export { ABILITY_KEYS };
