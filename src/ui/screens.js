/**
 * screens.js — telas de arte pintada.
 *
 * Abertura, escolha de modo, seleção de campeão, controles, pausa e fim de
 * partida. Cada tela tem uma camada de arte (`--art-bg`) pronta para receber a
 * imagem pintada, um scrim para contraste e o texto dinâmico em DOM por cima.
 * As áreas clicáveis são botões reais; não há nada dependente de imagem.
 */
import { ABILITIES, CLASSES, MATCH, ROSTER } from '../core/params.js';
import { el, button } from './dom.js';
import { formatPct, formatTime, ptNumber, xpProgress } from './format.js';
import { controlRows } from './keymap.js';
import { matchSummary } from './scoreboard.js';
import { className } from './abilities.js';

/** URLs de arte (nulas até a arte pintada ser recortada para o jogo). */
export const ART = {
  open: null,
  mode: null,
  select: null,
  end: null,
  controls: null,
  pause: null,
  scoreboard: null,
};

const CLASS_ORDER = Object.keys(CLASSES);

function screenEl(name, extraClass = '') {
  return el('section', {
    class: `screen screen--${name} ${extraClass}`.trim(),
    attrs: { 'data-screen': name, role: 'dialog', 'aria-modal': 'true' },
  }, [
    el('div', { class: 'screen__art', attrs: { 'aria-hidden': 'true' } }),
    el('div', { class: 'screen__scrim', attrs: { 'aria-hidden': 'true' } }),
  ]);
}

function abilityLine(classId) {
  const table = ABILITIES[classId] ?? {};
  return ['Q', 'W', 'E', 'R']
    .map((k) => (table[k] ? `${k} ${table[k].name}` : null))
    .filter(Boolean)
    .join(' · ');
}

function classCard(classId, onPick) {
  const cs = CLASSES[classId];
  const slots = ROSTER.filter((r) => r.class === classId);
  const slotButtons = slots.map((r) => {
    const node = el(
      'button',
      {
        class: 'slot',
        attrs: { type: 'button', 'data-id': String(r.id), 'aria-label': `${r.name}, ${cs.name}` },
        on: { click: () => onPick(r) },
      },
      [
        el('span', { class: 'slot__id', text: `#${String(r.id).padStart(2, '0')}` }),
        el('span', { class: 'slot__name', text: r.name }),
      ],
    );
    return { id: r.id, node };
  });
  const card = el('article', { class: 'class-card', attrs: { 'data-class': classId } }, [
    el('header', { class: 'class-card__head' }, [
      el('h3', { class: 'class-card__name', text: cs.name }),
      el('span', { class: 'class-card__key', text: cs.key }),
    ]),
    el('div', { class: 'class-card__silhouette' }, [el('span', { text: cs.silhouette })]),
    el('p', { class: 'class-card__stats', text: `vida ${cs.hp} · dano ${cs.damage} · alc. ${ptNumber(cs.range, 1)} m · vel. ${ptNumber(cs.speed, 1)}` }),
    el('p', { class: 'class-card__abilities', text: abilityLine(classId) }),
    el('div', { class: 'class-card__slots' }, slotButtons.map((s) => s.node)),
  ]);
  return { card, slots: slotButtons };
}

export class Screens {
  /**
   * @param {{ onAction:(action:object)=>void, onShow?:(name:string|null)=>void }} deps
   */
  constructor({ onAction, onShow }) {
    this.onAction = onAction;
    this.onShow = onShow;
    this.host = null;
    this.cache = new Map();
    this.extras = new Map();
    this.current = null;
    this.previous = null;
    this.selection = { mode: 'arena', playerId: 1 };
    this.nodes = {};
  }

  /** Monta o container uma vez; as telas entram sob demanda. */
  mount(host) {
    this.host = host;
    host.classList.add('screens');
  }

  /** Registra uma tela construída fora deste módulo (placar). */
  register(name, node) {
    this.extras.set(name, node);
  }

  setArt(name, url) {
    if (this.host) this.host.style.setProperty(`--art-${name}`, url ? `url("${url}")` : 'none');
  }

  /** @param {string|null} name @param {any} data */
  show(name, data) {
    if (!this.host) return;
    if (!name) {
      this.hide();
      return;
    }
    if (this.current && this.current !== name) this.previous = this.current;
    let node = this.extras.get(name) ?? this.cache.get(name);
    if (!node) {
      node = this.build(name, data);
      this.cache.set(name, node);
    } else if (typeof node.__refresh === 'function') {
      node.__refresh(data);
    }
    for (const child of Array.from(this.host.children)) child.hidden = child !== node;
    if (!node.parentNode) this.host.append(node);
    if (name === 'end' && typeof node.__refresh === 'function') node.__refresh(data);
    node.hidden = false;
    this.current = name;
    if (name === 'select') this.refreshSelection();
    this.onShow?.(name);
    if (name !== 'scoreboard') node.querySelector('button:not([disabled])')?.focus({ preventScroll: true });
  }

  hide() {
    if (this.host) for (const child of Array.from(this.host.children)) child.hidden = true;
    this.current = null;
    this.onShow?.(null);
  }

  build(name, data) {
    switch (name) {
      case 'open':
        return this.buildOpen();
      case 'mode':
        return this.buildMode(data);
      case 'select':
        return this.buildSelect(data);
      case 'end':
        return this.buildEnd();
      case 'controls':
        return this.buildControls();
      case 'pause':
        return this.buildPause();
      default:
        return el('section', { class: 'screen', text: `tela desconhecida: ${name}` });
    }
  }

  /** Liga a ação ao jogo e navega quando a tela é interna. */
  act(action) {
    this.onAction?.(action);
  }

  go(name, data) {
    this.show(name, data);
  }

  // ---------------------------------------------------------------- abertura
  buildOpen() {
    // A arte da abertura já traz dois botões pintados, mas eles não dizem o que cada modo
    // faz. Em vez de mandar para uma segunda tela que repete a escolha, os dois modos
    // viram painéis grandes aqui, sobre a própria key art.
    const panel = (modo, { tag, title, text, bullets, cta }) => el('button', {
      class: `mode-card open-panel open-panel--${modo}${modo === 'sponsor' ? ' mode-card--spectator' : ''}`,
      attrs: { type: 'button' },
      on: {
        click: () => (modo === 'arena'
          ? this.go('select', { mode: 'arena' })
          : this.act({ type: 'start', mode: 'sponsor', playerId: null })),
      },
    }, [
      el('span', { class: 'mode-card__tag', text: tag }),
      el('h2', { class: 'mode-card__title', text: title }),
      el('p', { class: 'mode-card__text', text }),
      el('ul', { class: 'mode-card__list' }, bullets.map((b) => el('li', { text: b }))),
      el('span', { class: 'mode-card__cta', text: cta }),
    ]);

    return el('section', {
      class: 'screen screen--open',
      attrs: { 'data-screen': 'open', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'open-title' },
    }, [
      el('h1', { class: 'logo__title visually-hidden', text: 'HUNTER HERO’S', attrs: { id: 'open-title' } }),
      el('div', { class: 'open-art' }, [
        el('div', { class: 'open-panels' }, [
          panel('arena', {
            tag: 'ENTRAR NA LUTA',
            title: 'JOGADOR DA ARENA',
            text: 'Lute pela sobrevivência contra outros 23 tributos. Escolha entre 6 classes, domine Q/W/E/R e sobreviva à cúpula.',
            bullets: ['Movimento no botão direito, habilidades Q W E R', 'Kit médico na tecla 1, aliança no F', 'Câmera em terceira pessoa, placar no Tab'],
            cta: 'ESCOLHER CAMPEÃO →',
          }),
          panel('sponsor', {
            tag: 'PLATEIA & CAOS',
            title: 'TELESPECTADOR & PATROCINADOR',
            text: 'Assista aos 24 tributos de IA, acompanhe o feed e gaste favor enviando suprimentos e armadilhas.',
            bullets: ['Câmera automática no combate mais relevante', 'Mesmo feed e placar do jogador', 'Patrocínio: kit, arma e boato'],
            cta: 'ASSISTIR AGORA →',
          }),
        ]),
      ]),
      el('footer', { class: 'open-footer' }, [button('CONTROLES', { onClick: () => this.go('controls') })]),
    ]);
  }

  // ------------------------------------------------------------ escolha modo
  buildMode(data) {
    const preselect = data?.mode ?? null;
    const mode = el('section', { class: 'screen screen--mode', attrs: { 'data-screen': 'mode' } }, [
      el('div', { class: 'screen__art', attrs: { 'aria-hidden': 'true' } }),
      el('div', { class: 'screen__scrim', attrs: { 'aria-hidden': 'true' } }),
      el('div', { class: 'screen__inner' }, [
        el('header', { class: 'screen__head' }, [
          el('div', {}, [
            el('p', { class: 'screen__kicker', text: 'HUNTER HERO’S // ARENA DE SOBREVIVÊNCIA' }),
            el('h2', { class: 'screen__title', text: 'ESCOLHA SEU MODO DE JOGO' }),
          ]),
          button('VOLTAR', { onClick: () => this.go('open') }),
        ]),
        el('div', { class: 'mode-grid' }, [
          el('button', {
            class: `mode-card ${preselect === 'arena' ? 'is-suggested' : ''}`,
            attrs: { type: 'button' },
            on: { click: () => this.go('select', { mode: 'arena' }) },
          }, [
            el('span', { class: 'mode-card__tag', text: 'ENTRAR NA LUTA' }),
            el('h3', { class: 'mode-card__title', text: 'JOGADOR DA ARENA' }),
            el('p', { class: 'mode-card__text', text: 'Lute pela sobrevivência contra outros 23 tributos. Escolha uma classe, domine Q/W/E/R e sobreviva à cúpula.' }),
            el('ul', { class: 'mode-card__list' }, [
              el('li', { text: 'Movimento no botão direito, habilidades Q W E R' }),
              el('li', { text: 'Kit médico na tecla 1, aliança no F, parar no S' }),
              el('li', { text: 'Placar completo no Tab, câmera em terceira pessoa' }),
            ]),
            el('span', { class: 'mode-card__cta', text: 'ESCOLHER CAMPEÃO →' }),
          ]),
          el('button', {
            class: `mode-card mode-card--spectator ${preselect === 'sponsor' ? 'is-suggested' : ''}`,
            attrs: { type: 'button' },
            on: { click: () => this.act({ type: 'start', mode: 'sponsor', playerId: null }) },
          }, [
            el('span', { class: 'mode-card__tag', text: 'PLATEIA & CAOS' }),
            el('h3', { class: 'mode-card__title', text: 'TELESPECTADOR & PATROCINADOR' }),
            el('p', { class: 'mode-card__text', text: 'Assista aos 24 tributos de IA, acompanhe o feed e gaste favor enviando suprimentos e armadilhas.' }),
            el('ul', { class: 'mode-card__list' }, [
              el('li', { text: 'Câmera automática no combate mais relevante' }),
              el('li', { text: 'Mesmo feed e placar do jogador' }),
              el('li', { text: 'Patrocínio: kit, arma, armadilha e boato' }),
            ]),
            el('span', { class: 'mode-card__cta', text: 'ASSISTIR AGORA →' }),
          ]),
        ]),
      ]),
    ]);
    return mode;
  }

  // --------------------------------------------------------- seleção campeão
  buildSelect(data) {
    const original = this.selection;
    this.selection = { mode: data?.mode ?? original.mode, playerId: data?.playerId ?? original.playerId };
    const grid = el('div', { class: 'select-grid' });
    this.nodes.slots = new Map();
    for (const classId of CLASS_ORDER) {
      const { card, slots } = classCard(classId, (r) => {
        this.selection.playerId = r.id;
        this.refreshSelection();
      });
      for (const s of slots) this.nodes.slots.set(s.id, s.node);
      grid.append(card);
    }
    this.nodes.classCards = Array.from(grid.children);

    this.nodes.rosterCount = el('span', { class: 'screen__pill', text: `${MATCH.tributes} / ${MATCH.tributes} TRIBUTOS PRONTOS` });
    this.nodes.detail = el('div', { class: 'select-detail' });
    this.nodes.confirm = button('CONFIRMAR TRIBUTO', {
      variant: 'primary',
      onClick: () => {
        const id = this.selection.playerId;
        const pick = ROSTER.find((r) => r.id === id);
        if (!pick) return;
        this.act({ type: 'start', mode: this.selection.mode, playerId: pick.id, classId: pick.class });
      },
    });

    const screen = el('section', { class: 'screen screen--select', attrs: { 'data-screen': 'select' } }, [
      el('div', { class: 'screen__art', attrs: { 'aria-hidden': 'true' } }),
      el('div', { class: 'screen__scrim', attrs: { 'aria-hidden': 'true' } }),
      el('div', { class: 'screen__inner' }, [
        el('header', { class: 'screen__head' }, [
          el('div', {}, [
            el('p', { class: 'screen__kicker', text: 'HUNTER HERO’S // ARENA #04' }),
            el('h2', { class: 'screen__title', text: 'SELEÇÃO DE CAMPEÃO' }),
            el('p', { class: 'screen__sub', text: '6 classes, 4 slots cada. O tributo escolhido luta com os atributos sorteados pela seed.' }),
          ]),
          el('div', { class: 'screen__headright' }, [
            this.nodes.rosterCount,
            button('VOLTAR', { onClick: () => this.go('mode', { mode: this.selection.mode }) }),
          ]),
        ]),
        grid,
        el('footer', { class: 'select-foot' }, [
          this.nodes.detail,
          el('div', { class: 'select-foot__buttons' }, [
            button('EQUIPAMENTO DE SUCATA', { disabled: true, hint: 'M1 não tem inventário' }),
            button('RECORDE DA ARENA', { disabled: true, hint: 'depende de persistência' }),
            button('CONTROLES', { onClick: () => this.go('controls') }),
            this.nodes.confirm,
          ]),
        ]),
      ]),
    ]);
    screen.__refresh = (data) => {
      if (data?.mode) this.selection.mode = data.mode;
      if (data?.playerId != null) this.selection.playerId = data.playerId;
      this.refreshSelection();
    };
    return screen;
  }

  refreshSelection() {
    const id = this.selection?.playerId;
    if (!this.nodes.slots) return;
    for (const [slotId, node] of this.nodes.slots) {
      const on = slotId === id;
      node.classList.toggle('is-selected', on);
      node.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    const pick = ROSTER.find((r) => r.id === id) ?? null;
    const host = this.nodes.detail;
    if (!host) return;
    host.textContent = '';
    if (!pick) {
      host.append(el('p', { class: 'select-detail__empty', text: 'Escolha um dos 24 tributos.' }));
      return;
    }
    const cs = CLASSES[pick.class];
    host.append(
      el('div', { class: 'select-detail__name' }, [
        el('strong', { text: `#${String(pick.id).padStart(2, '0')} · ${pick.name}` }),
        el('span', { class: 'tone--gold', text: ` ${cs.name}` }),
      ]),
      el('p', { class: 'select-detail__text', text: `vida ${cs.hp} · dano ${cs.damage} · vel. ${ptNumber(cs.speed, 1)} m/s · alcance ${ptNumber(cs.range, 1)} m · recarga ${ptNumber(cs.cooldown, 2)} s` }),
      el('p', { class: 'select-detail__text', text: abilityLine(pick.class) }),
    );
  }

  // ------------------------------------------------------------ fim de partida
  buildEnd() {
    const host = el('section', { class: 'screen screen--end', attrs: { 'data-screen': 'end' } }, [
      el('div', { class: 'screen__art', attrs: { 'aria-hidden': 'true' } }),
      el('div', { class: 'screen__scrim', attrs: { 'aria-hidden': 'true' } }),
    ]);
    const body = el('div', { class: 'screen__inner screen__inner--end' });
    host.append(body);
    host.__refresh = (data) => {
      const state = data?.state ?? null;
      const actors = state?.actors ?? state?.tributes ?? [];
      const playerId = state?.playerId ?? data?.playerId ?? 1;
      const summary = matchSummary(actors, playerId, state?.time ?? data?.time ?? 0);
      const player = summary.player;
      const win = summary.winnerId != null && summary.winnerId === playerId;
      let title = 'PARTIDA ENCERRADA';
      let tone = 'is-neutral';
      if (win) {
        title = 'VITÓRIA';
        tone = 'is-win';
      } else if (summary.winner) {
        title = 'DERROTA';
        tone = 'is-lose';
      } else if (summary.alive === 0) {
        title = 'SEM SOBREVIVENTES';
        tone = 'is-lose';
      }
      const sub = summary.winner
        ? `#${String(summary.winner.id).padStart(2, '0')} ${summary.winner.label} foi o último de ${summary.total} tributos`
        : `A cúpula fechou com ${summary.alive} de ${summary.total} vivos`;
      body.textContent = '';
      body.append(
        el('p', { class: 'end__kicker', text: 'FIM DA ARENA' }),
        el('h2', { class: `end__title ${tone}`, text: title }),
        el('p', { class: 'end__sub', text: sub }),
        el('div', { class: 'end__stats' }, [
          cardStat('Duração', summary.timeText),
          cardStat('Abates do jogador', String(player?.kills ?? 0)),
          cardStat('Nível final', `N${player?.level ?? 1}`),
          cardStat('Vida restante', player ? `${Math.round(player.hp)}/${Math.round(player.maxHp)}` : '—'),
        ]),
        summary.mvp
          ? el('p', { class: 'end__mvp', text: `MVP: #${String(summary.mvp.id).padStart(2, '0')} ${summary.mvp.label} · ${summary.mvp.kills ?? 0} abates` })
          : null,
        el('div', { class: 'end__buttons' }, [
          button('JOGAR NOVAMENTE', { variant: 'primary', onClick: () => this.act({ type: 'restart' }) }),
          button('PLACAR', { onClick: () => this.go('scoreboard') }),
          button('MENU', { onClick: () => this.act({ type: 'menu' }) }),
        ]),
      );
    };
    host.__refresh(null);
    return host;
  }

  // -------------------------------------------------------------- controles
  buildControls() {
    const rows = controlRows().map((r) =>
      el('div', { class: 'keys__row' }, [
        el('span', { class: 'keys__keys', text: r.keys }),
        el('span', { class: 'keys__action', text: r.action }),
      ]),
    );
    return el('section', { class: 'screen screen--controls', attrs: { 'data-screen': 'controls' } }, [
      el('div', { class: 'screen__art', attrs: { 'aria-hidden': 'true' } }),
      el('div', { class: 'screen__scrim', attrs: { 'aria-hidden': 'true' } }),
      el('div', { class: 'screen__inner screen__inner--narrow' }, [
        el('header', { class: 'screen__head' }, [
          el('div', {}, [
            el('p', { class: 'screen__kicker', text: 'HUNTER HERO’S // CONTROLES' }),
            el('h2', { class: 'screen__title', text: 'TECLAS DA ARENA' }),
          ]),
          button('VOLTAR', { onClick: () => this.go(this.previous && this.previous !== this.current ? this.previous : 'open') }),
        ]),
        el('div', { class: 'keys' }, rows),
        el('p', { class: 'keys__note', text: 'Acessibilidade: textos em rem, contraste mínimo 4,5:1 sobre o painel e cores de estado com rótulo escrito (VIVO/CAÍDO) para não depender só de cor.' }),
      ]),
    ]);
  }

  // ------------------------------------------------------------------ pausa
  buildPause() {
    const volume = el('input', {
      class: 'slider',
      attrs: { type: 'range', min: '0', max: '100', step: '5', value: '70', 'aria-label': 'Volume geral' },
      on: { input: (e) => this.act({ type: 'volume', value: Number(e.target.value) / 100 }) },
    });
    return el('section', { class: 'screen screen--pause', attrs: { 'data-screen': 'pause' } }, [
      el('div', { class: 'screen__scrim', attrs: { 'aria-hidden': 'true' } }),
      el('div', { class: 'screen__inner screen__inner--narrow' }, [
        el('header', { class: 'screen__head' }, [
          el('div', {}, [
            el('p', { class: 'screen__kicker', text: 'PARTIDA PAUSADA' }),
            el('h2', { class: 'screen__title', text: 'PAUSA' }),
          ]),
          button('RETOMAR', { variant: 'primary', onClick: () => this.act({ type: 'resume' }) }),
        ]),
        el('div', { class: 'pause__row' }, [el('span', { text: 'Volume geral' }), volume]),
        el('div', { class: 'pause__row' }, [el('span', { text: 'Teclas e modos' }), button('CONTROLES', { onClick: () => this.go('controls') })]),
        el('div', { class: 'pause__row' }, [el('span', { text: 'Sair da partida' }), button('ABANDONAR', { variant: 'danger', onClick: () => this.act({ type: 'quit' }) })]),
      ]),
    ]);
  }

  /** Atualiza o resumo de fim de partida quando a tela já existe. */
  refreshEnd(state) {
    const node = this.cache.get('end');
    if (node?.__refresh) node.__refresh({ state });
  }
}

function cardStat(label, value) {
  return el('div', { class: 'end__stat' }, [
    el('span', { class: 'end__stat-label', text: label }),
    el('strong', { class: 'end__stat-value', text: value }),
  ]);
}

export { className, formatPct, formatTime, xpProgress };
