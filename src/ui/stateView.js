/**
 * stateView.js — leitura do State para o HUD.
 *
 * O núcleo é escrito em paralelo; este módulo é a fronteira. Ele só lê campos
 * do contrato (Actor, events) e tolera nomes alternativos para o que ainda não
 * está fechado no State (dome, playerId, kills). Nenhuma escrita, nenhum
 * import de three, nenhum acesso ao DOM: dá para testar em Node com mock.
 *
 * Suposições documentadas em harness/reports/04-hud.md:
 *   state.time        segundos desde o gongo (relógio da partida)
 *   state.playerId    id do tributo controlado pelo jogador
 *   state.actors      todos os atores (tributos 1..24, fauna 100+, plantas)
 *   state.dome        { phase?, radius?, center?, timeLeft?, shrinking?, gasDps? }
 *   state.groups      [{ id, memberIds }]  (opcional)
 *   state.events      fila de SimEvent do tick
 */
import { DOME, MATCH } from '../core/params.js';
import { clamp } from './format.js';

/** @param {any} state */
export function tributesOf(state) {
  const actors = state?.actors ?? state?.tributes ?? [];
  if (!Array.isArray(actors)) return [];
  return actors.filter((a) => a && (a.kind === 'tribute' || a.kind == null) && a.id <= MATCH.tributes);
}

/** @param {any} state @param {number} id */
export function findActor(state, id) {
  const actors = state?.actors ?? state?.tributes ?? [];
  if (!Array.isArray(actors)) return null;
  return actors.find((a) => a && a.id === id) ?? null;
}

/** @param {any} state */
export function readAlive(state) {
  const tributes = tributesOf(state);
  return {
    alive: tributes.reduce((n, a) => n + (a.alive ? 1 : 0), 0),
    total: MATCH.tributes,
  };
}

/**
 * Relógio da partida em segundos, ou null se o estado não expõe nenhum.
 * @param {any} state
 */
export function readClock(state) {
  const candidates = [state?.time, state?.elapsed, state?.clock, state?.match?.time];
  for (const c of candidates) {
    if (Number.isFinite(c)) return Math.max(0, c);
  }
  return null;
}

/** Normaliza índice de fase (0-based) dentro das 6 fases. */
function normPhase(index) {
  const n = Number.isFinite(index) ? Math.floor(index) : 0;
  return clamp(n, 0, DOME.phases.length - 1);
}

/**
 * Deriva fase, raio e cronômetro só do relógio, usando `DOME.phases`.
 * É o caminho preferido: o sim é determinístico e a tabela é a mesma.
 * @param {number} time segundos
 */
export function domeFromTime(time) {
  const phases = DOME.phases;
  let cursor = 0;
  let prevFrac = 1;
  for (let i = 0; i < phases.length; i += 1) {
    const p = phases[i];
    const span = p.wait + p.shrink;
    if (time < cursor + span || i === phases.length - 1) {
      const local = clamp(time - cursor, 0, span);
      const shrinking = local >= p.wait;
      const waitLeft = Math.max(0, p.wait - local);
      const shrinkLeft = shrinking ? Math.max(0, p.shrink - (local - p.wait)) : p.shrink;
      const k = p.shrink > 0 ? clamp((local - p.wait) / p.shrink, 0, 1) : 1;
      return {
        phaseIndex: i,
        phaseNumber: i + 1,
        shrinking,
        timeLeft: Math.max(0, shrinking ? shrinkLeft : waitLeft),
        phaseSpan: span,
        phaseRemaining: waitLeft + shrinkLeft,
        radius: DOME.startRadius * (prevFrac + (p.radius - prevFrac) * k),
        gasDps: p.gas,
      };
    }
    cursor += span;
    prevFrac = p.radius;
  }
  const last = phases[phases.length - 1];
  return {
    phaseIndex: phases.length - 1,
    phaseNumber: phases.length,
    shrinking: false,
    timeLeft: 0,
    phaseSpan: last.wait + last.shrink,
    phaseRemaining: 0,
    radius: 0,
    gasDps: last.gas,
  };
}

/**
 * Cúpula: usa `state.dome` quando existe e completa com a derivação do relógio.
 * @param {any} state
 */
export function readDome(state) {
  const source = state?.dome ?? state?.zone ?? state?.cupula ?? null;
  const time = readClock(state);
  const derived = time != null ? domeFromTime(time) : null;
  const phaseIndex = normPhase(
    source?.phaseIndex ?? derived?.phaseIndex ?? (Number.isFinite(source?.phase) ? source.phase : 0),
  );
  const phase = DOME.phases[phaseIndex];
  const radius = Number.isFinite(source?.radius) ? source.radius : derived?.radius ?? DOME.startRadius;
  const shrinking = source?.shrinking ?? derived?.shrinking ?? false;

  // `source.timer` do núcleo conta PARA CIMA dentro da espera/encolhimento;
  // `timeLeft`/`nextShrinkIn` já seriam segundos restantes.
  let timeLeft = null;
  let phaseRemaining = null;
  if (Number.isFinite(source?.timeLeft)) timeLeft = source.timeLeft;
  else if (Number.isFinite(source?.nextShrinkIn)) timeLeft = source.nextShrinkIn;
  else if (Number.isFinite(source?.timer)) {
    const span = shrinking ? phase.shrink : phase.wait;
    timeLeft = Math.max(0, span - source.timer);
  } else if (derived) {
    timeLeft = derived.timeLeft;
  }
  if (Number.isFinite(source?.timer)) {
    phaseRemaining = shrinking ? timeLeft : timeLeft + phase.shrink;
  } else if (derived) {
    phaseRemaining = derived.phaseRemaining;
  }

  return {
    phaseIndex,
    phaseNumber: phaseIndex + 1,
    phaseCount: DOME.phases.length,
    radius,
    timeLeft,
    phaseSpan: phase.wait + phase.shrink,
    phaseRemaining,
    shrinking,
    gasDps: source?.gasDps ?? source?.gasRate ?? derived?.gasDps ?? phase.gas,
    center: source?.center ?? { x: 0, z: 0 },
  };
}

/** Id do tributo do jogador, com tolerância a formatos. */
export function readPlayerId(state) {
  const candidates = [state?.playerId, state?.player?.id, state?.playerActorId];
  for (const c of candidates) if (Number.isFinite(c)) return c;
  return 1;
}

function readWeapon(actor) {
  const bonus = Number(actor?.weaponBonus) || 0;
  const w = actor?.weapon ?? actor?.weaponName ?? null;
  if (w && typeof w === 'object') return { name: w.name ?? w.id ?? 'arma', bonus: Number(w.bonus ?? w.damage) || 0 };
  if (typeof w === 'string' && w.length) return { name: w, bonus: Number(actor?.weaponBonus) || 0 };
  if (bonus > 0) return { name: `+${bonus} de dano`, bonus };
  return { name: 'desarmado', bonus: 0 };
}

function readArmor(actor) {
  const a = actor?.armorBonus ?? actor?.armor ?? actor?.armorReduction ?? 0;
  if (typeof a === 'object' && a) return Number(a.reduction) || 0;
  return Number(a) || 0;
}

function readKills(state, actor) {
  const direct = actor?.kills ?? actor?.killsCount;
  if (Number.isFinite(direct)) return direct;
  const table = state?.kills ?? state?.killCounts;
  if (table && Number.isFinite(table[actor?.id])) return table[actor.id];
  return 0;
}

/** Kits médicos e itens: aceita número ou objeto de contagem. */
function readResources(state, actor) {
  const kits = actor?.kits ?? actor?.medkits ?? state?.player?.kits ?? 0;
  return {
    kits: typeof kits === 'number' ? kits : Number(kits?.count) || 0,
    weapon: readWeapon(actor),
    armor: readArmor(actor),
  };
}

/**
 * Efeitos ativos. O núcleo guarda durações em chaves próprias
 * (`shield` + `shieldSeconds`, `slow` + `slowFactor`); só entra no HUD quem tem
 * duração, nunca o fator numérico solto.
 */
const STATUS_SECONDS = {
  stun: 'stun',
  slow: 'slow',
  root: 'root',
  invisible: 'invisible',
  poison: 'poison',
  marked: 'marked',
  speedBuff: 'speedBuff',
  shield: 'shieldSeconds',
};

function readStatus(actor) {
  const status = actor?.status;
  if (!status || typeof status !== 'object') return [];
  const rows = [];
  for (const [key, secondsKey] of Object.entries(STATUS_SECONDS)) {
    const seconds = Number(status[secondsKey]) || 0;
    if (seconds > 0) rows.push({ key, seconds });
  }
  return rows;
}

/** Grupo do jogador: `{ id, size }` ou null. Aceita `memberIds` ou `members`. */
export function readGroup(state, player) {
  const groups = Array.isArray(state?.groups) ? state.groups : null;
  if (groups && player) {
    const group = groups.find((g) => {
      const ids = Array.isArray(g?.memberIds) ? g.memberIds : Array.isArray(g?.members) ? g.members : null;
      return ids ? ids.includes(player.id) : false;
    });
    if (group) {
      const ids = group.memberIds ?? group.members ?? [];
      return { id: group.id, size: ids.length, max: 3 };
    }
  }
  const gid = player?.groupId;
  if (gid != null) {
    const size = tributesOf(state).filter((a) => a.groupId === gid && a.alive).length;
    return { id: gid, size, max: 3 };
  }
  return null;
}

/** Fim de partida: vencedor e motivo, se o estado já sabe. */
export function readMatch(state) {
  const match = state?.match ?? {};
  const result = state?.result ?? match.result ?? null;
  const alive = readAlive(state);
  const winnerId = result?.winnerId ?? match.winnerId ?? state?.winnerId ?? null;
  const over = !!result || match.state === 'over' || match.over === true || state?.over === true || alive.alive <= 1;
  return {
    over,
    winnerId,
    winnerLabel: result?.winnerLabel ?? null,
    reason: result?.reason ?? null,
    mode: state?.mode ?? match.mode ?? 'arena',
    time: readClock(state),
  };
}

/**
 * ViewModel que o HUD consome. Tudo já normalizado, nada de gameplay inventado.
 * @param {any} state
 */
export function buildView(state) {
  const playerId = readPlayerId(state);
  const actor = findActor(state, playerId) ?? tributesOf(state)[0] ?? null;
  const alive = readAlive(state);
  const dome = readDome(state);
  const clock = readClock(state);
  const resources = readResources(state, actor);
  const xp = Number.isFinite(actor?.xp) ? actor.xp : 0;
  return {
    clock,
    mode: state?.mode ?? 'arena',
    alive: alive.alive,
    total: alive.total,
    player: actor
      ? {
          id: actor.id,
          label: actor.label ?? `Tributo #${actor.id}`,
          classId: actor.classId ?? null,
          hp: Number(actor.hp) || 0,
          maxHp: Number(actor.maxHp) || 0,
          shield: actor.status?.shieldSeconds > 0 ? Math.max(0, Number(actor.status.shield) || 0) : 0,
          level: Number(actor.level) || 1,
          xp,
          alive: actor.alive !== false,
          kills: readKills(state, actor),
          status: readStatus(actor),
          cooldowns: actor.cooldowns ?? actor.cooldown ?? {},
          ...resources,
        }
      : null,
    dome,
    group: readGroup(state, actor),
    match: readMatch(state),
  };
}
