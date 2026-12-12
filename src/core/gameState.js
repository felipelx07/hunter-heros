/**
 * gameState.js — criação do estado e comandos.
 *
 * O estado é um objeto plano e serializável (JSON): nada de Set, Map, classe ou
 * função. A grade de navegação é derivada dos params e vive fora do estado, para
 * que salvar e recarregar uma partida não arraste 25 600 células.
 */
import {
  MATCH, DOME, ATTRIBUTES, CLASSES, ROSTER, PROGRESSION, FAUNA, HAZARD,
  SUPPLIES, SPONSORSHIP, SOCIAL, ABILITIES,
} from './params.js';
import { makeRng } from './rng.js';
import { emit, emitFeed } from './events.js';

export const CLASS_IDS = Object.freeze(['vanguarda', 'cacadora', 'batedor', 'arcanista', 'lanceiro', 'assassino']);
export const ABILITY_KEYS = Object.freeze(['Q', 'W', 'E', 'R']);

/** Cores por classe (direção visual, docs/12). Não é número de gameplay. */
export const CLASS_COLORS = Object.freeze({
  vanguarda: 0x3b82f6,
  cacadora: 0x10b981,
  batedor: 0x06b6d4,
  arcanista: 0xf43f5e,
  lanceiro: 0xf59e0b,
  assassino: 0xa855f7,
});

// ---------------------------------------------------------------------------
// Progressão (docs/06)
// ---------------------------------------------------------------------------

/** Custo de XP do nível `level` para `level + 1`; null no teto. */
export function xpToNext(level) {
  if (level >= PROGRESSION.maxLevel) return null;
  return Math.round(PROGRESSION.curveBase * Math.pow(PROGRESSION.curveGrowth, level - 1));
}

/** XP acumulado para chegar ao nível `level` (1 → 0). */
export function xpTotalFor(level) {
  let total = 0;
  for (let l = 1; l < level; l++) total += xpToNext(l) ?? 0;
  return total;
}

// ---------------------------------------------------------------------------
// Stats derivados
// ---------------------------------------------------------------------------

/**
 * Ponto de referência dos atributos: a chave mínima de docs/04/13 (3).
 * Um atributo igual a ele não altera a base da classe; cada ponto acima ou
 * abaixo vale o efeito de ATTRIBUTES.
 */
const ATTR_BASE = ATTRIBUTES.keyMin;

export function maxHpOf(actor) {
  return Math.round(
    CLASSES[actor.classId].hp + ATTRIBUTES.FOR.hp * ((actor.attrs.FOR ?? ATTR_BASE) - ATTR_BASE),
  );
}

export function damageOf(actor) {
  const base = CLASSES[actor.classId].damage + ATTRIBUTES.FOR.damage * ((actor.attrs.FOR ?? ATTR_BASE) - ATTR_BASE);
  return Math.max(1, base + (actor.weaponBonus ?? 0));
}

export function speedOf(actor) {
  let speed = CLASSES[actor.classId].speed + ATTRIBUTES.AGI.speed * ((actor.attrs.AGI ?? ATTR_BASE) - ATTR_BASE);
  if (actor.status.slow > 0) speed *= 1 - (actor.status.slowFactor || 0);
  if (actor.status.speedBuff > 0) speed *= 1 + (actor.status.speedBonus || 0);
  return speed;
}

export function cooldownMultOf(actor) {
  const agi = actor.attrs.AGI ?? ATTR_BASE;
  return Math.max(ATTRIBUTES.AGI.cooldownFloor, 1 - ATTRIBUTES.AGI.cooldown * (agi - ATTR_BASE));
}

export function visionOf(actor) {
  return CLASSES[actor.classId].vision + ATTRIBUTES.PER.vision * ((actor.attrs.PER ?? ATTR_BASE) - ATTR_BASE);
}

/** Dano básico já com armadura do alvo aplicada (gás/veneno passam por fora). */
export function armorOf(actor) {
  return Math.min(SUPPLIES.armor.max, actor.armorBonus ?? 0);
}

export function isAlly(a, b) {
  return a.groupId != null && a.groupId === b.groupId;
}

export function aliveTributes(state) {
  return state.actors.filter((a) => a.kind === 'tribute' && a.alive);
}

export function actorById(state, id) {
  return state.actors.find((a) => a.id === id) ?? null;
}

export function playerActor(state) {
  return state.actors.find((a) => a.id === state.playerId) ?? null;
}

// ---------------------------------------------------------------------------
// Sorteio de atributos: orçamento 12, escala 1–5, chave >= 3 (docs/04)
// ---------------------------------------------------------------------------

export function rollAttributes(rng, classId) {
  const keyAttr = CLASSES[classId].key;
  const attrs = { FOR: 1, AGI: 1, PER: 1, CAR: 1 };
  attrs[keyAttr] += 2; // chave mínima 3
  let remaining = ATTRIBUTES.budget - 4 - 2;

  while (remaining > 0) {
    // Peso maior para a chave: 3 contra 1 dos demais (docs/04 "favorece o perfil").
    const pool = [];
    for (const k of ['FOR', 'AGI', 'PER', 'CAR']) {
      if (attrs[k] >= ATTRIBUTES.scale[1]) continue;
      const weight = k === keyAttr ? 3 : 1;
      for (let i = 0; i < weight; i++) pool.push(k);
    }
    if (pool.length === 0) break;
    attrs[rng.pick(pool)]++;
    remaining--;
  }

  // Segurança: se o sorteio travou por teto, distribui o que faltar.
  while (remaining > 0) {
    const open = ['FOR', 'AGI', 'PER', 'CAR'].filter((k) => attrs[k] < ATTRIBUTES.scale[1]);
    if (open.length === 0) break;
    attrs[open[0]]++;
    remaining--;
  }
  return attrs;
}

// ---------------------------------------------------------------------------
// Estado
// ---------------------------------------------------------------------------

function spawnRingPoint(index, total, rng) {
  const angle = (index / total) * Math.PI * 2 + rng.float(-0.04, 0.04);
  const radius = MATCH.spawnRingRadius + rng.float(-1.5, 1.5);
  return { x: Math.cos(angle) * radius, z: Math.sin(angle) * radius };
}

function makeTribute(state, slot, attrs, isPlayer, rng) {
  const cls = CLASSES[slot.class];
  const pos = spawnRingPoint(slot.id - 1, MATCH.tributes, rng);
  const actor = {
    id: slot.id,
    kind: 'tribute',
    label: slot.name,
    short: slot.short,
    classId: slot.class,
    key: cls.key,
    isPlayer: !!isPlayer,
    pos,
    yaw: Math.atan2(-pos.x, -pos.z),
    hp: 1,
    maxHp: 1,
    level: 1,
    xp: 0,
    xpNext: xpToNext(1),
    attrs,
    baseAttrs: { ...attrs },
    growth: { FOR: 0, AGI: 0, PER: 0, CAR: 0 },
    alive: true,
    groupId: null,
    kills: 0,
    deaths: 0,
    damageDealt: 0,
    medkits: 0,
    weaponBonus: 0,
    armorBonus: 0,
    cooldowns: { Q: 0, W: 0, E: 0, R: 0 },
    attackCd: 0,
    moveTo: null,
    path: [],
    pathIndex: 0,
    attackTarget: null,
    lastKnown: null,
    pendingCast: null,
    medkitRequest: false,
    groupRequest: null,
    aiState: 'explore',
    aiTimer: 0,
    socialCd: 0,
    threatId: null,
    pathBudget: 0,
    home: { ...pos },
    status: {
      stun: 0,
      slow: 0,
      slowFactor: 0,
      shield: 0,
      shieldSeconds: 0,
      invisible: 0,
      root: 0,
      poison: 0,
      poisonDps: 0,
      marked: 0,
      speedBuff: 0,
      speedBonus: 0,
      reductionSeconds: 0,
      damageReduction: 0,
      counterDamage: 0,
      counter: 0,
    },
  };
  actor.maxHp = maxHpOf(actor);
  actor.hp = actor.maxHp;
  return actor;
}

function makeFauna(state, species, id, rng) {
  const def = FAUNA[species];
  const angle = rng.float(0, Math.PI * 2);
  const radius = rng.float(14, MATCH.arenaRadius - 8);
  const pos = { x: Math.cos(angle) * radius, z: Math.sin(angle) * radius };
  return {
    id,
    kind: 'fauna',
    species,
    label: def.name,
    pos,
    yaw: 0,
    hp: def.hp,
    maxHp: def.hp,
    damage: def.damage,
    xp: def.xp,
    alive: true,
    home: { ...pos },
    armorBonus: 0,
    groupId: null,
    status: {
      stun: 0,
      slow: 0,
      slowFactor: 0,
      shield: 0,
      shieldSeconds: 0,
      invisible: 0,
      root: 0,
      marked: 0,
      damageReduction: 0,
      counter: 0,
      counterDamage: 0,
    },
    state: 'patrol',
    targetId: null,
    attackCd: 0,
    telegraph: 0,
    respawnAt: 0,
    wander: { x: pos.x, z: pos.z, timer: rng.float(0, 2) },
    // Parâmetros [TBD] ficam null em params.js; o sim não inventa valor.
    perception: def.perception,
    chase: def.chase,
    patrol: def.patrol,
    territory: def.territory,
    range: def.range,
    attackInterval: def.cooldown,
    telegraphSeconds: def.telegraph,
  };
}

function makePlants(state, rng) {
  const plants = [];
  for (let i = 0; i < HAZARD.plants; i++) {
    const angle = (i / HAZARD.plants) * Math.PI * 2 + rng.float(-0.25, 0.25);
    const radius = rng.float(12, MATCH.arenaRadius - 10);
    plants.push({
      id: 300 + i,
      kind: 'plant',
      label: 'Planta venenosa',
      pos: { x: Math.cos(angle) * radius, z: Math.sin(angle) * radius },
      armed: true,
      respawnAt: 0,
    });
  }
  return plants;
}

function rollItem(rng) {
  const r = rng.next();
  if (r < SUPPLIES.roll.medkit) return 'medkit';
  if (r < SUPPLIES.roll.medkit + SUPPLIES.roll.weapon) return 'weapon';
  return 'armor';
}

function makeSupplies(state, rng) {
  const items = [];
  let id = 400;
  const place = (radiusMin, radiusMax) => {
    for (let tries = 0; tries < 40; tries++) {
      const angle = rng.float(0, Math.PI * 2);
      const radius = rng.float(radiusMin, radiusMax);
      const pos = { x: Math.cos(angle) * radius, z: Math.sin(angle) * radius };
      // não nascer dentro da Cornucópia
      if (Math.hypot(pos.x, pos.z) > MATCH.corridorRadius + 1) return pos;
    }
    return { x: radiusMax, z: 0 };
  };
  for (let i = 0; i < SUPPLIES.cornucopiaItems; i++) {
    items.push({ id: id++, kind: rollItem(rng), pos: place(SUPPLIES.cornucopiaRing[0], SUPPLIES.cornucopiaRing[1]), taken: false });
  }
  for (let i = 0; i < SUPPLIES.fieldItems; i++) {
    items.push({ id: id++, kind: rollItem(rng), pos: place(MATCH.corridorRadius + 4, MATCH.arenaRadius - 4), taken: false });
  }
  return items;
}

/** Cria a partida. Único ponto que sorteia roster e distribui o mapa. */
export function createState({ seed = 1, mode = 'arena', playerClass = null, playerSlotId = null } = {}) {
  const rng = makeRng(seed);
  const state = {
    seed,
    mode,
    tick: 0,
    time: 0,
    started: false,
    gong: MATCH.gongSeconds,
    rngState: 0,
    events: [],
    result: null,
    actors: [],
    supplies: [],
    projectiles: [],
    zones: [],
    traps: [],
    drops: [],
    groups: [],
    proposals: [],
    reveals: [],
    dome: {
      center: { x: 0, z: 0 },
      radius: MATCH.arenaRadius,
      fromRadius: MATCH.arenaRadius,
      targetRadius: MATCH.arenaRadius,
      fromCenter: { x: 0, z: 0 },
      targetCenter: { x: 0, z: 0 },
      phase: 0,
      shrinking: false,
      timer: 0,
      gasTimer: 0,
      gasRate: DOME.phases[0].gas,
    },
    sponsor: {
      favor: SPONSORSHIP.startFavor,
      virtualTimer: SPONSORSHIP.virtualSponsorInterval,
      drops: 0,
    },
    stats: {
      kills: 0,
      gasDeaths: 0,
      faunaKills: 0,
      plants: 0,
      groupJoins: 0,
    },
    truce: null,
    playerId: null,
    nextId: 1000,
  };

  // Roster: nomes de params, 4 slots por classe, ordem alternada.
  // O jogador pode escolher a vaga (tela de seleção) ou só a classe.
  let playerSlot = null;
  if (mode === 'arena') {
    if (playerSlotId != null) {
      playerSlot = ROSTER.find((s) => String(s.id) === String(playerSlotId)) ?? null;
    }
    if (!playerSlot && playerClass) {
      playerSlot = ROSTER.find((s) => s.class === playerClass) ?? null;
    }
  }

  for (const slot of ROSTER) {
    const attrs = rollAttributes(rng, slot.class);
    const isPlayer = playerSlot ? slot.id === playerSlot.id : false;
    if (isPlayer) state.playerId = slot.id;
    state.actors.push(makeTribute(state, slot, attrs, isPlayer, rng));
  }
  if (state.playerId == null) state.playerId = 1;

  // Fauna: contagem de docs/07.
  let faunaId = 100;
  for (const species of ['wolf', 'lizard', 'tiger', 'bear', 'dragon']) {
    for (let i = 0; i < FAUNA[species].count; i++) {
      state.actors.push(makeFauna(state, species, faunaId++, rng));
    }
  }

  state.plants = makePlants(state, rng);
  state.supplies = makeSupplies(state, rng);
  state.rngState = rng.getState();
  return state;
}

// ---------------------------------------------------------------------------
// Comandos
// ---------------------------------------------------------------------------

/**
 * Aplica um comando do jogador (ou de um teste) ao estado.
 * `actorId` opcional permite mandar em qualquer tributo — útil para bench e testes.
 *
 * @param {object} state
 * @param {{kind:string, [k:string]:any}} cmd
 */
export function command(state, cmd) {
  if (!cmd || !cmd.kind) return false;
  if (state.result) return false;
  const actor = cmd.actorId != null ? actorById(state, cmd.actorId) : playerActor(state);
  if (!actor || actor.kind !== 'tribute' || !actor.alive) return false;
  if (!state.started) return false;

  switch (cmd.kind) {
    case 'move': {
      if (!cmd.to) return false;
      actor.path = [];
      actor.pathIndex = 0;
      actor.moveTo = { x: cmd.to.x, z: cmd.to.z };
      actor.attackTarget = null;
      actor.aiState = 'ordered';
      return true;
    }
    case 'attack': {
      const target = actorById(state, cmd.targetId);
      if (!target || !target.alive) return false;
      actor.attackTarget = target.id;
      actor.moveTo = { x: target.pos.x, z: target.pos.z };
      actor.path = [];
      actor.pathIndex = 0;
      actor.aiState = 'ordered';
      return true;
    }
    case 'skill': {
      const key = String(cmd.key ?? '').toUpperCase();
      if (!ABILITY_KEYS.includes(key)) return false;
      actor.pendingCast = { key, at: cmd.at ? { x: cmd.at.x, z: cmd.at.z } : null, targetId: cmd.targetId ?? null };
      return true;
    }
    case 'stop': {
      actor.path = [];
      actor.pathIndex = 0;
      actor.moveTo = null;
      actor.attackTarget = null;
      actor.pendingCast = null;
      actor.aiState = 'idle';
      return true;
    }
    case 'medkit': {
      actor.medkitRequest = true;
      return true;
    }
    case 'social': {
      if (cmd.targetId == null) {
        // duplo toque: sai do grupo
        if (actor.groupId != null) {
          actor.groupRequest = { leave: true };
          return true;
        }
        return false;
      }
      actor.groupRequest = { targetId: cmd.targetId };
      return true;
    }
    case 'sponsor': {
      return sponsorCommand(state, cmd);
    }
    default:
      return false;
  }
}

function sponsorCommand(state, cmd) {
  const action = cmd.action;
  if (action === 'supply') {
    const target = actorById(state, cmd.targetId);
    if (!target || !target.alive) return false;
    if (state.sponsor.favor < SPONSORSHIP.supplyCost) return false;
    state.sponsor.favor -= SPONSORSHIP.supplyCost;
    state.drops.push({
      id: state.nextId++,
      kind: 'supply',
      item: cmd.item ?? 'medkit',
      targetId: target.id,
      x: target.pos.x,
      z: target.pos.z,
      remaining: SPONSORSHIP.supplyDropDelay,
    });
    state.sponsor.drops++;
    emit(state, 'sponsor:drop', { targetId: target.id, label: target.label, item: cmd.item ?? 'medkit' });
    emitFeed(state, `Patrocínio: ${cmd.item ?? 'kit médico'} a caminho de ${target.label}`);
    return true;
  }
  if (action === 'trap') {
    if (!cmd.at) return false;
    if (state.sponsor.favor < SPONSORSHIP.trapCost) return false;
    state.sponsor.favor -= SPONSORSHIP.trapCost;
    state.traps.push({
      id: state.nextId++,
      kind: 'trap',
      x: cmd.at.x,
      z: cmd.at.z,
      radius: SPONSORSHIP.trapRadius,
      armIn: SPONSORSHIP.trapArmSeconds,
      damage: SPONSORSHIP.trapDamage,
      slowFactor: SPONSORSHIP.trapSlow,
      slowSeconds: SPONSORSHIP.trapSlowSeconds,
      spent: false,
    });
    return true;
  }
  if (action === 'rumor') {
    const target = actorById(state, cmd.targetId);
    if (!target || !target.alive) return false;
    if (state.sponsor.favor < SPONSORSHIP.rumorCost) return false;
    state.sponsor.favor -= SPONSORSHIP.rumorCost;
    target.rumor = { kind: cmd.rumor ?? 'wounded', remaining: SPONSORSHIP.rumorSeconds };
    emitFeed(state, `Boato no ar sobre ${target.label}`);
    return true;
  }
  return false;
}

export default { createState, command, xpToNext, xpTotalFor, aliveTributes, playerActor, actorById };
