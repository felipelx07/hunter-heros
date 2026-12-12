/**
 * hud.js — HUD em arte pintada + telas.
 *
 * Contrato (CONTRACTS.md):
 *   createHud({ hud: HTMLElement, screen: HTMLElement }, ctx)
 *     -> { sync(state, dt), showScreen(name, data), destroy() }
 *
 * Regras de custo:
 *   - HUD sincroniza a 10 Hz (HUD_SYNC_HZ); entre sincronizações, custo zero.
 *   - Nenhum nó criado por frame: o HUD é montado uma vez e só recebe
 *     textContent/estilo. Feed usa pool fixo de 7 linhas.
 *   - Texto só quando muda (setText); barra só quando muda (setBar).
 */
import { KEYS, MATCH } from '../core/params.js';
import { createAimTracker } from './aim.js';
import { AbilityBar, className } from './abilities.js';
import { el, setBar, setClass, setText } from './dom.js';
import { Feed } from './feed.js';
import { formatPctParts, formatTime, ptNumber, xpProgress } from './format.js';
import { codeToAbility, commandForKey, hudHints } from './keymap.js';
import { MARKER_TINT, Minimap } from './minimap.js';
import { Scoreboard } from './scoreboard.js';
import { Screens } from './screens.js';
import { buildView, tributesOf } from './stateView.js';

/** Célula de estatística do cartão: rótulo pequeno em cima, valor grande embaixo. */
function statCell(label, nodes) {
  return el('span', { class: 'card__stat' }, [
    el('span', { class: 'card__stat-label', text: label }),
    el('span', { class: 'card__stat-value' }, nodes),
  ]);
}

/** Item da legenda do minimapa (ponto colorido + rótulo). */
function legendItem(kind, label, tint) {
  return el('span', { class: `legend legend--${kind}` }, [
    el('i', { class: 'legend__dot', style: { '--dot': tint } }),
    el('span', { class: 'legend__label', text: label }),
  ]);
}

/** Cadência de leitura do estado (docs/11: leitura em 3 s, nada de polling caro). */
export const HUD_SYNC_HZ = 10;
const SYNC_PERIOD = 1 / HUD_SYNC_HZ;
const DAMAGE_HOLD_SECONDS = 0.45;

/** Telas em que o HUD fica escondido; nas outras ele escurece atrás. */
const FULL_SCREENS = new Set(['open', 'mode', 'select', 'end', 'controls']);

const STATUS_LABEL = {
  stun: 'atordoado',
  slow: 'lento',
  invisible: 'oculto',
  shield: 'escudo',
  poison: 'veneno',
  rooted: 'preso',
};

export function createHud(roots, ctx = {}) {
  const hudRoot = roots?.hud ?? null;
  const screenRoot = roots?.screen ?? null;
  const onCommand = typeof ctx.onCommand === 'function' ? ctx.onCommand : () => {};
  const stateOf = typeof ctx.state === 'function' ? ctx.state : () => null;

  if (!hudRoot || !screenRoot) {
    throw new Error('createHud: roots.hud e roots.screen são obrigatórios');
  }

  hudRoot.textContent = '';
  hudRoot.classList.add('hud-root');
  screenRoot.textContent = '';
  screenRoot.classList.add('screen-root');

  // ------------------------------------------------------------------ marcação
  const aliveCount = el('strong', { class: 'hud__alive' });
  const aliveTotal = el('span', { class: 'hud__alive-total', text: `/${MATCH.tributes}` });
  const groupBadge = el('span', { class: 'hud__group', text: 'Sem grupo' });

  // topo central: uma linha de contexto (fase + gás), o relógio como número
  // dominante e a contagem da cúpula como dado subordinado.
  const matchClock = el('span', { class: 'dome__clock', text: '00:00' });
  const matchTotal = el('span', { class: 'dome__total', text: `/ ${formatTime(MATCH.limitSeconds)}` });
  const domePhase = el('span', { class: 'dome__phase', text: 'CÚPULA' });
  const domeGas = el('span', { class: 'dome__gas', text: '' });
  const domeTimer = el('span', { class: 'dome__timer', text: '--:--' });
  const domeLabel = el('span', { class: 'dome__label', text: 'fecha em' });
  const domeFill = el('i', { class: 'dome__fill' });
  const domeWarn = el('span', { class: 'dome__warn', text: '' });
  domeWarn.hidden = true;

  const minimapCanvas = el('canvas', {
    class: 'minimap__canvas',
    attrs: { width: '336', height: '336', 'aria-label': 'Minimapa da arena: cúpula, tributos, aliados e jogador' },
  });
  const minimapCap = el('span', { class: 'minimap__cap', text: 'ARENA' });
  const minimapLegend = el('div', { class: 'minimap__legend' }, [
    legendItem('player', 'você', MARKER_TINT.player),
    legendItem('ally', 'aliado', MARKER_TINT.ally),
    legendItem('tribute', 'tributo', MARKER_TINT.tribute),
    legendItem('dome', 'cúpula', MARKER_TINT.dome),
  ]);
  const feedHost = el('div', { class: 'feed', attrs: { role: 'log', 'aria-live': 'off' } });

  const cardName = el('strong', { class: 'card__name', text: '—' });
  const cardClass = el('span', { class: 'card__class', text: '—' });
  const cardLevel = el('span', { class: 'card__level', text: 'N1' });
  const hpFill = el('i', { class: 'card__hp-fill' });
  const hpGhost = el('i', { class: 'card__hp-ghost' });
  const shieldFill = el('i', { class: 'card__shield-fill' });
  const shieldText = el('span', { class: 'card__shield-text' });
  const xpText = el('span', { class: 'card__xp-text' });
  const hpText = el('span', { class: 'card__hp-text', text: '0/0' });
  const xpFill = el('i', { class: 'card__xp-fill' });
  const kitsText = el('b', { class: 'card__kits', text: '0' });
  const weaponText = el('b', { class: 'card__weapon', text: '—' });
  const armorText = el('b', { class: 'card__armor', text: '0' });
  const armorUnit = el('span', { class: 'card__unit', text: '%' });
  const killsText = el('b', { class: 'card__kills', text: '0' });
  const statusHost = el('div', { class: 'card__status' });

  const abilityHost = el('div', { class: 'abilitybar' });
  const keysHint = el(
    'div',
    { class: 'hud__keys', attrs: { 'aria-label': 'Atalhos de combate' } },
    hudHints().map((hint) =>
      el('span', { class: 'hint', attrs: { 'data-action': hint.code } }, [
        el('kbd', { class: 'hint__key', text: hint.keys }),
        el('span', { class: 'hint__label', text: hint.label }),
      ]),
    ),
  );

  const card = el('article', { class: 'card', attrs: { 'aria-label': 'Cartão do jogador' } }, [
    el('div', { class: 'card__head' }, [cardName, cardClass, cardLevel]),
    el('div', { class: 'card__weaponline' }, [el('span', { class: 'card__weaponlabel', text: 'arma' }), weaponText]),
    el('div', { class: 'card__xp' }, [xpText, el('div', { class: 'bar bar--xp' }, [xpFill])]),
    el('div', { class: 'card__vitals' }, [hpText, shieldText]),
    el('div', { class: 'bar bar--hp', attrs: { 'aria-hidden': 'true' } }, [hpGhost, hpFill]),
    el('div', { class: 'bar bar--shield', attrs: { 'aria-hidden': 'true' } }, [shieldFill]),
    el('div', { class: 'card__meta' }, [
      statCell('kits', [kitsText]), statCell('armadura', [armorText, armorUnit]), statCell('abates', [killsText]),
    ]),
    statusHost,
  ]);

  const hud = el('div', { class: 'hud', attrs: { 'data-hud': 'live' } }, [
    el('div', { class: 'hud__top' }, [
      el('div', { class: 'hud__block hud__block--alive' }, [
        el('span', { class: 'hud__eyebrow', text: 'TRIBUTOS VIVOS' }),
        el('span', { class: 'hud__alive-wrap' }, [aliveCount, aliveTotal]),
      ]),
      el('div', { class: 'dome' }, [
        el('div', { class: 'dome__head' }, [domePhase, domeGas]),
        el('div', { class: 'dome__primary' }, [
          matchClock,
          matchTotal,
          el('span', { class: 'dome__clocklabel', text: 'partida' }),
        ]),
        el('div', { class: 'dome__bar' }, [domeFill]),
        el('div', { class: 'dome__next' }, [domeLabel, domeTimer]),
        domeWarn,
      ]),
      el('div', { class: 'hud__block hud__block--group' }, [
        el('span', { class: 'hud__eyebrow', text: 'ALIANÇA' }), groupBadge,
      ]),
    ]),
    el('div', { class: 'hud__block--right' }, [
      el('div', { class: 'minimap' }, [minimapCanvas, minimapCap, minimapLegend]),
      feedHost,
    ]),
    el('div', { class: 'hud__bottom' }, [
      card,
      abilityHost,
      keysHint,
    ]),
  ]);

  hudRoot.append(hud);

  // ------------------------------------------------------------------ módulos
  const aimCanvas = ctx.canvas ?? (typeof document !== 'undefined' ? document.getElementById('viewport') : null);
  const aimTracker = typeof ctx.getAim === 'function'
    ? null
    : createAimTracker({
        canvas: aimCanvas,
        getCamera: () => ctx.getCamera?.() ?? (typeof window !== 'undefined' ? window.__hh?.camera ?? null : null),
      });

  /** Mira do clique: `ctx.getAim` quando o main fornece; senão o último cursor no canvas. */
  function aimPoint() {
    if (typeof ctx.getAim === 'function') return ctx.getAim();
    return aimTracker?.get() ?? null;
  }

  /** Comando do HUD: habilidades recebem o ponto de mira atual. */
  function hudCommand(cmd) {
    if (!cmd || cmd.kind !== 'skill' || cmd.at) {
      lastCommand = cmd ?? null;
      return onCommand(cmd);
    }
    const at = aimPoint();
    lastCommand = at ? { ...cmd, at } : { ...cmd };
    return onCommand(lastCommand);
  }

  const abilityBar = new AbilityBar(abilityHost, hudCommand);
  const feed = new Feed(feedHost);
  const minimap = new Minimap(minimapCanvas);
  const scoreboard = new Scoreboard(null, () => showScreen(null));
  let audioRef = null;
  const screens = new Screens({
    onAction: (action) => {
      if (typeof ctx.onScreenAction === 'function') ctx.onScreenAction(action);
      else onCommand({ kind: 'ui', ...action });
      // Ponte para o main (que ainda só passa onCommand) e para QA.
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(new CustomEvent('hh:ui', { detail: action }));
      }
      // navegação interna que o jogo não precisa conhecer
      if (action.type === 'resume') showScreen(null);
      if (action.type === 'quit' || action.type === 'menu') showScreen('open');
    },
    onShow: (name) => {
      screenOpen = name;
      hudRoot.inert = !!name;
      setClass(hudRoot, 'hud--hidden', FULL_SCREENS.has(name));
      setClass(hudRoot, 'hud--muted', name === 'pause' || name === 'scoreboard');
      if (name === 'scoreboard') {
        const state = stateOf();
        scoreboard.update(tributesOf(state), buildView(state));
      }
      if (name === 'end') screens.refreshEnd(stateOf());
    },
  });
  screens.mount(screenRoot);
  screens.register('scoreboard', scoreboard.el);

  // ------------------------------------------------------------------ estado
  let acc = SYNC_PERIOD; // primeiro sync é imediato
  let lastSyncMs = 0;
  let lastSyncAt = 0;
  let syncCount = 0;
  let gameKeys = false;
  let lastCommand = null;
  let screenOpen = null;
  let lastClassId = null;
  let statusKey = '';
  let warnKey = '';
  let clockKey = '';
  let domeKey = '';
  const statusRows = [];
  let lastPlayerId = null;
  let previousHp = 0;
  let ghostRatio = 0;
  let ghostUntil = 0;

  function now() {
    return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
  }

  function showScreen(name, data) {
    screens.show(name ?? null, data);
  }

  function syncCard(view, clock) {
    const p = view.player;
    if (!p) {
      setText(cardName, 'sem jogador');
      return;
    }
    if (p.classId !== lastClassId) {
      lastClassId = p.classId;
      abilityBar.setClass(p.classId ?? 'vanguarda');
    }
    setText(cardName, p.label);
    setText(cardClass, className(p.classId));
    setText(cardLevel, `N${p.level}`);
    const maxHp = Math.max(1, p.maxHp || 1);
    const ratio = Math.max(0, Math.min(1, p.hp / maxHp));
    const t = clock ?? 0;
    if (lastPlayerId !== p.id || ratio >= ghostRatio || t >= ghostUntil) ghostRatio = ratio;
    if (lastPlayerId === p.id && ratio < previousHp) {
      ghostRatio = Math.max(ghostRatio, previousHp);
      ghostUntil = t + DAMAGE_HOLD_SECONDS;
    }
    lastPlayerId = p.id;
    previousHp = ratio;
    setBar(hpGhost, ghostRatio);
    setBar(hpFill, ratio);
    setBar(shieldFill, p.shield / maxHp);
    setText(shieldText, p.shield > 0 ? `Escudo +${Math.ceil(p.shield)}` : '');
    setClass(card, 'is-low', p.alive && ratio < 0.3);
    setText(hpText, `${Math.round(p.hp)} / ${Math.round(p.maxHp)}`);
    const xp = xpProgress(p.xp, p.level);
    setBar(xpFill, xp.pct);
    setText(xpText, `XP ${Math.round(xp.pct * 100)}%`);
    setText(kitsText, String(p.kits));
    setText(weaponText, p.weapon.name);
    const armor = formatPctParts(p.armor);
    setText(armorText, armor.value);
    setText(armorUnit, armor.unit);
    setText(killsText, String(p.kills));
    const key = (p.status ?? []).map((s) => s.key).join(',');
    if (key !== statusKey) {
      statusKey = key;
      statusHost.textContent = '';
      statusRows.length = 0;
      for (const s of p.status ?? []) {
        const chip = el('span', { class: `chip chip--${s.key}`, text: statusText(s) });
        statusHost.append(chip);
        statusRows.push(chip);
      }
    } else {
      for (let i = 0; i < statusRows.length; i += 1) setText(statusRows[i], statusText(p.status[i]));
    }
    abilityBar.update(p, clock);
  }

  function statusText(s) {
    return `${STATUS_LABEL[s.key] ?? s.key} ${ptNumber(s.seconds, 1)}s`;
  }

  function syncDome(view) {
    const d = view.dome;
    const phaseLine = `CÚPULA · FASE ${d.phaseNumber}/${d.phaseCount}`;
    if (phaseLine !== domeKey) {
      domeKey = phaseLine;
      setText(domePhase, phaseLine);
      setText(domeGas, `gás ${d.gasDps}/s`);
    }
    setText(domeTimer, d.timeLeft != null ? formatTime(d.timeLeft) : '--:--');
    const phaseSpan = d.phaseSpan > 0 ? d.phaseSpan : 0;
    const remaining = Number.isFinite(d.phaseRemaining) ? d.phaseRemaining : d.timeLeft;
    setBar(domeFill, phaseSpan > 0 && remaining != null ? Math.max(0, Math.min(1, remaining / phaseSpan)) : 1);
    setClass(domeTimer, 'is-shrinking', d.shrinking);

    const warn = d.shrinking ? 'CÚPULA FECHANDO' : d.timeLeft != null && d.timeLeft <= 30 ? `FECHANDO EM ${formatTime(d.timeLeft)}` : '';
    if (warn !== warnKey) {
      warnKey = warn;
      setText(domeWarn, warn);
      domeWarn.hidden = warn === '';
      setClass(hud, 'is-danger', warn !== '');
    }
  }

  function sync() {
    const t0 = now();
    const state = stateOf();
    if (!state) {
      lastSyncMs = 0;
      return;
    }
    const view = buildView(state);

    setText(aliveCount, String(view.alive));
    setClass(hud, 'is-final', view.alive <= 3);
    if (view.group) {
      setText(groupBadge, `GRUPO #${view.group.id} · ${view.group.size}/${view.group.max}`);
      groupBadge.title = `${view.group.size} de ${view.group.max} membros vivos no grupo`;
    } else {
      setText(groupBadge, 'Sem grupo');
      if (groupBadge.title) groupBadge.removeAttribute('title');
    }

    const clockLine = view.clock != null ? formatTime(view.clock) : '--:--';
    if (clockLine !== clockKey) {
      clockKey = clockLine;
      setText(matchClock, clockLine);
    }
    syncDome(view);
    syncCard(view, view.clock);
    feed.update(state, view);
    minimap.update(state, view);
    if (screenOpen === 'scoreboard') scoreboard.update(tributesOf(state), view);

    lastSyncAt = now();
    lastSyncMs = lastSyncAt - t0;
    syncCount += 1;
  }

  // -------------------------------------------------------------------- teclas
  function isTyping() {
    const active = document.activeElement;
    if (!active) return false;
    const tag = active.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || active.isContentEditable;
  }

  function leaveScreen() {
    if (screenOpen === 'controls') return showScreen(screens.previous ?? 'open');
    if (screenOpen === 'select') return showScreen('mode', { mode: screens.selection.mode });
    return showScreen(null);
  }

  function onKeyDown(event) {
    if (isTyping()) return;
    if (event.code === 'F3' || event.code === 'Backquote') {
      event.preventDefault();
      if (typeof ctx.onDebugToggle === 'function') ctx.onDebugToggle();
      return;
    }
    if (event.code === KEYS.scoreboard && (!screenOpen || screenOpen === 'scoreboard')) {
      event.preventDefault();
      if (!event.repeat && screenOpen !== 'scoreboard') {
        showScreen('scoreboard');
      }
      return;
    }
    if (event.code === KEYS.pause) {
      event.preventDefault();
      if (screenOpen === 'scoreboard') showScreen(screens.previous ?? null);
      else if (screenOpen === 'pause') {
        showScreen(null);
        if (typeof ctx.onScreenAction === 'function') ctx.onScreenAction({ type: 'resume' });
      } else if (screenOpen === 'open' || screenOpen === 'end') return;
      else if (screenOpen) leaveScreen();
      else showScreen('pause');
      return;
    }
    // Teclas de jogo: desligadas por padrão porque o main.js do núcleo já
    // traduz Q/W/E/R, 1, F e S em `command()`. Ligue só num consumidor único
    // de input (prévia de UI, espectador, teste) para não duplicar comando.
    if (!gameKeys || screenOpen) return;
    const ability = codeToAbility(event.code);
    if (ability) {
      event.preventDefault();
      hudCommand({ kind: 'skill', skill: ability, key: ability, source: 'key' });
      return;
    }
    const cmd = commandForKey(event.code);
    if (cmd) {
      event.preventDefault();
      hudCommand({ ...cmd, source: 'key' });
    }
  }

  function onKeyUp(event) {
    if (event.code === KEYS.scoreboard && screenOpen === 'scoreboard') {
      event.preventDefault();
      showScreen(screens.previous ?? null);
    }
  }

  // Tab muda o foco ao ser pressionado; o listener fica no window.
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);

  function destroy() {
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    aimTracker?.dispose();
    abilityBar.destroy();
    feed.clear();
    hudRoot.textContent = '';
    hudRoot.classList.remove('hud-root', 'hud--hidden', 'hud--muted', 'is-danger', 'is-final');
    screenRoot.textContent = '';
    screenRoot.classList.remove('screen-root');
    if (typeof window !== 'undefined' && window.__hhHud === api) delete window.__hhHud;
  }

  const api = {
    sync(state, dt) {
      if (Number.isFinite(dt) && dt > 0) {
        acc += dt;
        if (acc < SYNC_PERIOD) return;
        acc = acc % SYNC_PERIOD;
      } else {
        acc = 0;
      }
      sync();
    },
    showScreen,
    destroy,
    // extras de integração (não quebram o contrato)
    setArt(name, url) {
      screens.setArt(name, url);
    },
    setKeysEnabled(on) {
      gameKeys = !!on;
    },
    flashAbility(key, kind) {
      abilityBar.flash(key, kind);
    },
    /**
     * Eventos que o main já drenou (`drainEvents` roda antes de hud.sync).
     * Alimenta o feed e, se houver áudio ligado, os sons da partida.
     */
    pushEvents(events) {
      if (!Array.isArray(events) || events.length === 0) return 0;
      const state = stateOf();
      let added = 0;
      for (const ev of events) {
        if (feed.accept(state, ev)) added += 1;
        if (audioRef && typeof audioRef.playEvent === 'function') audioRef.playEvent(ev);
      }
      return added;
    },
    bindAudio(audio) {
      audioRef = audio ?? null;
    },
    /** Diagnóstico: último comando emitido pelo HUD e mira atual. */
    lastCommand() {
      return lastCommand;
    },
    aimPoint,
    get screen() {
      return screenOpen;
    },
    /** Abre (ou fecha, com null) uma tela por nome: abertura, pausa, fim... */
    show(name, data) {
      showScreen(name ?? null, data);
    },
    stats() {
      return { syncMs: lastSyncMs, at: lastSyncAt, count: syncCount, hz: HUD_SYNC_HZ, minimap: minimap.stats() };
    },
  };

  // Ponte de diagnóstico para o painel de debug e o QA (como window.__hh).
  if (typeof window !== 'undefined') window.__hhHud = api;
  return api;
}

export default createHud;
