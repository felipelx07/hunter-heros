/**
 * sim.js — o tick da partida.
 *
 * Passo fixo de LOOP.simStep (1/20 s). Tudo aqui é determinístico: a mesma seed
 * e a mesma sequência de comandos produzem o mesmo estado — o bench roda 24 IAs
 * em Node sem GPU e compara duração.
 *
 * Nada de three, nada de DOM. Eventos saem por state.events (events.js).
 */
import {
  MATCH, DOME, ATTRIBUTES, CLASSES, ABILITIES, PROGRESSION, FAUNA, HAZARD,
  SUPPLIES, SPONSORSHIP, SOCIAL, VISION, AI, LOOP, REGEN,
} from './params.js';
import { makeRng } from './rng.js';
import { emit, emitFeed } from './events.js';
import {
  maxHpOf, damageOf, speedOf, cooldownMultOf, visionOf, armorOf, isAlly,
  actorById, xpToNext, ABILITY_KEYS,
} from './gameState.js';
import {
  createNav, findPath, hasLineOfSight, resolveObstacles, hexDistance,
} from '../ai/pathfind.js';
import { decideTribute, decideFauna, canSee } from '../ai/brain.js';

// ---------------------------------------------------------------------------
// Grade de navegação (determinística, compartilhada; não vai no estado)
// ---------------------------------------------------------------------------
let sharedNav = null;
export function navOf() {
  if (!sharedNav) sharedNav = createNav();
  return sharedNav;
}

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const dist2 = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

function segPointDist(ax, az, bx, bz, px, pz) {
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz;
  if (len2 < 1e-9) return Math.hypot(px - ax, pz - az);
  let t = ((px - ax) * dx + (pz - az) * dz) / len2;
  t = clamp(t, 0, 1);
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
}

// ---------------------------------------------------------------------------
// Dano, cura, morte, XP
// ---------------------------------------------------------------------------

/**
 * Aplica dano. Ordem de docs/05: armadura → escudo → vida. Gás e veneno
 * passam por fora das duas (`ignoreArmor` + `ignoreShield`).
 * @returns {number} dano efetivo na vida (0 se absorvido/ inválido)
 */
export function dealDamage(state, attacker, target, amount, opts = {}) {
  if (!target || !target.alive || !(amount > 0)) return 0;
  if (attacker && attacker !== target && attacker.kind === 'tribute' && target.kind === 'tribute' && isAlly(attacker, target)) {
    return 0;
  }

  let dmg = amount;
  if (!opts.ignoreArmor) dmg *= 1 - armorOf(target);
  if (target.status.damageReduction > 0 && !opts.ignoreArmor) {
    dmg *= 1 - target.status.damageReduction;
  }
  if (opts.executeBelow != null && target.hp / target.maxHp <= opts.executeBelow) {
    dmg = target.hp + 1;
  }

  // Escudo absorve antes da vida (docs/05), salvo gás/veneno.
  if (!opts.ignoreShield && target.status.shield > 0) {
    const absorbed = Math.min(target.status.shield, dmg);
    target.status.shield -= absorbed;
    dmg -= absorbed;
  }

  // Dano fracionário é preservado: arredondar por chamada zerava DoT pequeno
  // (veneno 2,04 dps × 0,05 s = 0,102 → 0) e inflava o resto (12 dps → 20 dps).
  // O arredondamento existe só para leitura em evento/UI.
  const applied = Math.max(0, dmg);
  if (!(applied > 0)) {
    emit(state, 'hit', { attackerId: attacker?.id ?? null, targetId: target.id, amount: 0, absorbed: true, cause: opts.cause ?? 'hit' });
    return 0;
  }
  const shown = Math.max(1, Math.round(applied));

  target.hp -= applied;
  if (attacker && attacker.kind === 'tribute') attacker.damageDealt += applied;
  // Quem machuca um animal vira alvo dele (docs/07).
  if (target.kind === 'fauna' && attacker && attacker.kind === 'tribute') {
    target.targetId = attacker.id;
    if (target.state === 'patrol') target.state = 'chase';
  }
  // O primeiro golpe remove a camuflagem (docs/05).
  target.status.invisible = 0;

  emit(state, 'hit', {
    attackerId: attacker?.id ?? null,
    targetId: target.id,
    amount: shown,
    cause: opts.cause ?? 'hit',
    x: target.pos.x,
    z: target.pos.z,
    skill: opts.skill ?? null,
  });

  // Contra-ataque da Postura do Lanceiro (W).
  if (target.status.counter > 0 && target.status.counterDamage > 0 && attacker && attacker.alive && attacker !== target) {
    const cd = target.status.counterDamage;
    target.status.counterDamage = 0;
    dealDamage(state, target, attacker, cd, { cause: 'counter' });
  }

  if (target.hp <= 0) killActor(state, target, attacker, opts.cause ?? 'combat');
  return applied;
}

export function healActor(state, actor, amount) {
  if (!actor || !actor.alive) return 0;
  const before = actor.hp;
  actor.hp = Math.min(actor.maxHp, actor.hp + amount);
  return actor.hp - before;
}

/** XP com curva de docs/06 e ponto de atributo automático. */
export function grantXp(state, actor, amount) {
  if (!actor || !actor.alive || !(amount > 0)) return;
  if (actor.level >= PROGRESSION.maxLevel) return;
  actor.xp += amount;
  while (actor.level < PROGRESSION.maxLevel && actor.xp >= actor.xpNext) {
    actor.xp -= actor.xpNext;
    actor.level++;
    actor.xpNext = xpToNext(actor.level) ?? actor.xpNext;
    levelUpAttribute(state, actor);
    emit(state, 'levelup', { actorId: actor.id, label: actor.label, level: actor.level, x: actor.pos.x, z: actor.pos.z });
    emitFeed(state, `${actor.label} chegou ao nível ${actor.level}`);
  }
  actor.maxHp = maxHpOf(actor);
  if (actor.hp > actor.maxHp) actor.hp = actor.maxHp;
}

/**
 * Ganho por nível (docs/06): menor atributo que ainda pode crescer; empate
 * desempata pela chave da classe. Tetos: +3 sobre o sorteado e 8 absoluto.
 */
function levelUpAttribute(state, actor) {
  const key = CLASSES[actor.classId].key;
  let best = null;
  for (const k of ['FOR', 'AGI', 'PER', 'CAR']) {
    if (actor.growth[k] >= ATTRIBUTES.growthCap) continue;
    if (actor.attrs[k] >= ATTRIBUTES.absoluteCap) continue;
    if (!best || actor.attrs[k] < actor.attrs[best] || (actor.attrs[k] === actor.attrs[best] && k === key)) {
      best = k;
    }
  }
  if (!best) return;
  actor.attrs[best]++;
  actor.growth[best]++;
}

export function killActor(state, victim, killer, cause) {
  if (!victim || !victim.alive) return;
  victim.alive = false;
  victim.hp = 0;
  const byTribute = killer && killer !== victim && killer.kind === 'tribute' && killer.alive;

  if (victim.kind === 'tribute') {
    victim.deaths++;
    if (byTribute) {
      killer.kills++;
      state.stats.kills++;
      grantXp(state, killer, PROGRESSION.xpTribute);
    }
    emit(state, 'kill', {
      killerId: killer?.id ?? null,
      killerLabel: byTribute ? killer.label : null,
      victimId: victim.id,
      label: victim.label,
      cause,
      x: victim.pos.x,
      z: victim.pos.z,
    });
    emit(state, 'death', { actorId: victim.id, label: victim.label, cause, x: victim.pos.x, z: victim.pos.z });
    emitFeed(state, byTribute ? `${killer.label} eliminou ${victim.label}` : `${victim.label} caiu para ${cause}`);
    if (cause === 'gas') state.stats.gasDeaths++;
    // Grupo perde o membro; grupo com menos de 2 se dissolve (docs/08).
    if (victim.groupId != null) removeFromGroup(state, victim, false);
    return;
  }

  if (victim.kind === 'fauna') {
    victim.alive = false;
    victim.respawnAt = state.time + FAUNA.respawnSeconds;
    victim.targetId = null;
    if (byTribute) grantXp(state, killer, victim.xp);
    state.stats.faunaKills++;
    emit(state, 'death', { actorId: victim.id, label: victim.label, cause: cause ?? 'hunt', kind: 'fauna', x: victim.pos.x, z: victim.pos.z });
    emitFeed(state, `${victim.label} abatido${byTribute ? ` por ${killer.label}` : ''}`);
  }
}

// ---------------------------------------------------------------------------
// Grupos
// ---------------------------------------------------------------------------

function groupById(state, id) {
  return state.groups.find((g) => g.id === id) ?? null;
}

function groupMembers(state, groupId) {
  return state.actors.filter((a) => a.kind === 'tribute' && a.alive && a.groupId === groupId);
}

function createGroup(state, a, b) {
  const group = { id: state.nextId++, members: [a.id, b.id], truceAt: null };
  state.groups.push(group);
  a.groupId = group.id;
  b.groupId = group.id;
  return group;
}

export function removeFromGroup(state, actor, announce = true) {
  const group = actor.groupId != null ? groupById(state, actor.groupId) : null;
  actor.groupId = null;
  if (announce) {
    emit(state, 'group:leave', { actorId: actor.id, label: actor.label });
    emitFeed(state, `${actor.label} saiu do grupo`);
  }
  if (!group) return;
  group.members = group.members.filter((id) => id !== actor.id);
  if (group.members.length < 2) {
    for (const id of group.members) {
      const other = actorById(state, id);
      if (other) other.groupId = null;
    }
    state.groups = state.groups.filter((g) => g.id !== group.id);
  }
}

/** Resolve pedido de aliança (F). A IA aceita conforme carisma (docs/08). */
export function resolveSocial(state, actor, req, rng) {
  if (!actor || !actor.alive) return false;
  if (req.leave) {
    if (actor.groupId != null) {
      removeFromGroup(state, actor, true);
      return true;
    }
    return false;
  }
  const target = actorById(state, req.targetId);
  if (!target || !target.alive || target.kind !== 'tribute') return false;
  if (target.id === actor.id || isAlly(actor, target)) return false;
  if (dist2(actor.pos, target.pos) > SOCIAL.inviteRange) return false;
  if (!canSee(state, actor, target, navOf())) return false;
  if (target.rumor && target.rumor.kind === 'traitor') return false; // boato de traidor (docs/09)

  const charisma = (actor.attrs.CAR ?? 1) / 5;
  const acceptance = clamp(AI.groupChance * (0.4 + charisma), 0.05, 0.95);
  if (!rng.chance(acceptance)) return false;
  if (target.groupId != null) {
    const group = groupById(state, target.groupId);
    if (!group || group.members.length >= SOCIAL.groupSize) return false;
    actor.groupId = group.id;
    group.members.push(actor.id);
    emit(state, 'group:join', { actorId: actor.id, label: actor.label, leaderLabel: target.label });
    emitFeed(state, `${actor.label} entrou no grupo de ${target.label}`);
    state.stats.groupJoins++;
    return true;
  }
  if (actor.groupId != null) {
    const group = groupById(state, actor.groupId);
    if (!group || group.members.length >= SOCIAL.groupSize) return false;
    target.groupId = group.id;
    group.members.push(target.id);
    emit(state, 'group:join', { actorId: target.id, label: target.label, leaderLabel: actor.label });
    emitFeed(state, `${target.label} entrou no grupo de ${actor.label}`);
    state.stats.groupJoins++;
    return true;
  }
  createGroup(state, actor, target);
  emit(state, 'group:join', { actorId: target.id, label: target.label, leaderLabel: actor.label });
  emitFeed(state, `${actor.label} e ${target.label} formaram um grupo`);
  state.stats.groupJoins++;
  return true;
}

/** Trégua final: só aliados vivos → 10 s anunciados, depois o grupo se dissolve. */
function updateTruce(state) {
  const alive = state.actors.filter((a) => a.kind === 'tribute' && a.alive);
  const allAllied = alive.length > 1 && alive.every((a) => a.groupId != null && a.groupId === alive[0].groupId);

  if (state.truce) {
    if (!allAllied) {
      state.truce = null;
      return;
    }
    if (state.time >= state.truce.until) {
      const group = groupById(state, state.truce.groupId);
      state.truce = null;
      if (group) {
        for (const id of group.members) {
          const a = actorById(state, id);
          if (a) {
            a.groupId = null;
            emit(state, 'group:leave', { actorId: a.id, label: a.label, truce: true });
          }
        }
        state.groups = state.groups.filter((g) => g.id !== group.id);
        emitFeed(state, 'A trégua acabou. Só um sai da arena.');
      }
    }
    return;
  }

  if (allAllied && alive[0].groupId != null) {
    state.truce = { groupId: alive[0].groupId, until: state.time + SOCIAL.truceSeconds };
    emitFeed(state, `Trégua final: ${SOCIAL.truceSeconds} s antes do confronto`);
  }
}

// ---------------------------------------------------------------------------
// Cúpula e gás
// ---------------------------------------------------------------------------

export function domeTimeline() {
  let t = 0;
  return DOME.phases.map((p, i) => {
    const start = t;
    const waitEnd = t + p.wait;
    const shrinkEnd = waitEnd + p.shrink;
    t = shrinkEnd;
    return { phase: i + 1, start, waitEnd, shrinkEnd, radius: DOME.startRadius * p.radius, gas: p.gas };
  });
}

export function advanceDome(state, dt, rng) {
  const d = state.dome;
  const phases = DOME.phases;
  const phase = phases[Math.min(d.phase, phases.length - 1)];

  if (!d.finished && !d.shrinking) {
    d.timer += dt;
    if (d.timer >= phase.wait && d.phase < phases.length) {
      d.shrinking = true;
      d.timer = 0;
      d.fromRadius = d.radius;
      d.targetRadius = DOME.startRadius * phase.radius;
      d.fromCenter = { ...d.center };
      // Centro pode andar até DOME.maxCenterDrift da diferença de raio (docs/03).
      const drift = Math.abs(d.fromRadius - d.targetRadius) * DOME.maxCenterDrift;
      const ang = rng.float(0, Math.PI * 2);
      const rad = rng.float(0, drift);
      d.targetCenter = {
        x: clamp(d.center.x + Math.cos(ang) * rad, -DOME.startRadius, DOME.startRadius),
        z: clamp(d.center.z + Math.sin(ang) * rad, -DOME.startRadius, DOME.startRadius),
      };
      emit(state, 'zone:shrink', {
        phase: d.phase + 1,
        fromRadius: d.fromRadius,
        toRadius: d.targetRadius,
        seconds: phase.shrink,
      });
      emitFeed(state, `A cúpula encolhe (fase ${d.phase + 1})`);
    }
  } else if (!d.finished) {
    d.timer += dt;
    const k = clamp(d.timer / phase.shrink, 0, 1);
    d.radius = d.fromRadius + (d.targetRadius - d.fromRadius) * k;
    d.center.x = d.fromCenter.x + (d.targetCenter.x - d.fromCenter.x) * k;
    d.center.z = d.fromCenter.z + (d.targetCenter.z - d.fromCenter.z) * k;
    if (k >= 1) {
      d.radius = d.targetRadius;
      d.center = { ...d.targetCenter };
      d.shrinking = false;
      d.timer = 0;
      if (d.phase >= phases.length - 1) {
        d.finished = true;
        d.gasRate = phases[phases.length - 1].gas;
      } else {
        d.phase++;
        d.gasRate = phases[d.phase].gas;
      }
    }
  }

  // Gás em pulsos de 1 s, ignorando armadura e escudo.
  d.gasTimer += dt;
  while (d.gasTimer >= DOME.gasTickSeconds) {
    d.gasTimer -= DOME.gasTickSeconds;
    const gas = phases[Math.min(d.phase, phases.length - 1)].gas;
    const outside = [];
    for (const a of state.actors) {
      if (a.kind !== 'tribute' || !a.alive) continue;
      const hd = hexDistance(a.pos.x - d.center.x, a.pos.z - d.center.z);
      if (hd > d.radius) outside.push(a);
    }
    if (outside.length) {
      emit(state, 'zone:gas', { count: outside.length, gas, radius: d.radius });
      for (const a of outside) {
        dealDamage(state, null, a, gas * DOME.gasTickSeconds, { ignoreArmor: true, ignoreShield: true, cause: 'gas' });
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Habilidades
// ---------------------------------------------------------------------------

function aimPoint(actor, ability, aim, target) {
  if (ability.aim === 'self' && !aim) return { x: actor.pos.x, z: actor.pos.z };
  if (ability.aim === 'target' && target) return { x: target.pos.x, z: target.pos.z };
  return aim ? { x: aim.x, z: aim.z } : { x: actor.pos.x + Math.sin(actor.yaw) * 5, z: actor.pos.z + Math.cos(actor.yaw) * 5 };
}

function moveActor(state, actor, x, z) {
  const nav = navOf();
  const resolved = resolveObstacles(nav, x, z, MATCH.tributeRadius);
  const moved = Math.hypot(resolved.x - actor.pos.x, resolved.z - actor.pos.z);
  actor.pos.x = resolved.x;
  actor.pos.z = resolved.z;
  return moved;
}

function dashTo(state, actor, to, range) {
  const dx = to.x - actor.pos.x;
  const dz = to.z - actor.pos.z;
  const d = Math.hypot(dx, dz) || 1;
  const step = Math.min(d, range);
  actor.yaw = Math.atan2(dx, dz);
  moveActor(state, actor, actor.pos.x + (dx / d) * step, actor.pos.z + (dz / d) * step);
}

function applySlow(actor, factor, seconds) {
  actor.status.slow = Math.max(actor.status.slow, seconds);
  actor.status.slowFactor = Math.max(actor.status.slowFactor, factor);
}

function enemiesInRadius(state, actor, x, z, radius) {
  const out = [];
  for (const other of state.actors) {
    if (!other.alive || other.id === actor.id) continue;
    if (other.kind !== 'tribute' && other.kind !== 'fauna') continue;
    if (other.kind === 'tribute' && isAlly(actor, other)) continue;
    if (Math.hypot(other.pos.x - x, other.pos.z - z) <= radius) out.push(other);
  }
  return out;
}

/**
 * Executa uma habilidade. Exportada para testes e para o comando do jogador.
 * @returns {boolean} se conjurou
 */
export function castSkill(state, actor, key, aim = null, targetId = null) {
  if (!actor || !actor.alive) return false;
  if (actor.status.stun > 0 || actor.status.root > 0) return false;
  const ability = ABILITIES[actor.classId]?.[key];
  if (!ability) return false;
  if (actor.cooldowns[key] > 0) return false;

  const target = targetId != null ? actorById(state, targetId) : null;
  const at = aimPoint(actor, ability, aim, target);
  const dx = at.x - actor.pos.x;
  const dz = at.z - actor.pos.z;
  const dist = Math.hypot(dx, dz) || 1;
  const nx = dx / dist;
  const nz = dz / dist;
  const range = ability.range ?? 0;
  const clamped = range > 0 ? Math.min(dist, range) : 0;
  const tx = actor.pos.x + nx * clamped;
  const tz = actor.pos.z + nz * clamped;
  if (range > 0) actor.yaw = Math.atan2(nx, nz);

  actor.cooldowns[key] = ability.cooldown * cooldownMultOf(actor);
  actor.status.invisible = 0; // conjurar revela (docs/05)
  emit(state, 'skill:cast', {
    actorId: actor.id,
    classId: actor.classId,
    key,
    name: ability.name,
    x: actor.pos.x,
    z: actor.pos.z,
    aimX: tx,
    aimZ: tz,
  });

  const type = ability.type;

  if (type === 'dash') {
    const from = { ...actor.pos };
    dashTo(state, actor, { x: tx, z: tz }, range);
    if (ability.damage) {
      const hits = enemiesInRadius(state, actor, actor.pos.x, actor.pos.z, ability.radius ?? 1.2)
        .filter((e) => Math.hypot(e.pos.x - from.x, e.pos.z - from.z) <= range + (ability.radius ?? 1.2));
      for (const e of hits) {
        dealDamage(state, actor, e, ability.damage, { cause: ability.name, skill: key });
        if (ability.stun) e.status.stun = Math.max(e.status.stun, ability.stun);
      }
      emit(state, 'skill:impact', { actorId: actor.id, key, x: actor.pos.x, z: actor.pos.z });
    }
    return true;
  }

  if (type === 'self') {
    if (ability.shield) {
      actor.status.shield = ability.shield;
      actor.status.shieldSeconds = ability.duration ?? 4;
    }
    if (ability.speedBonus) {
      actor.status.speedBuff = ability.duration ?? 3;
      actor.status.speedBonus = ability.speedBonus;
    }
    if (ability.damageReduction) {
      actor.status.reductionSeconds = ability.duration ?? 2;
      actor.status.damageReduction = ability.damageReduction;
      if (ability.counterDamage) {
        actor.status.counter = ability.duration ?? 2;
        actor.status.counterDamage = ability.counterDamage;
      }
    }
    if (ability.invisible) actor.status.invisible = ability.invisible;
    if (ability.slow) {
      for (const e of enemiesInRadius(state, actor, actor.pos.x, actor.pos.z, ability.radius ?? 3)) {
        applySlow(e, ability.slow, ability.slowSeconds ?? 1);
      }
    }
    // Adaga / Execução: golpe instantâneo no alvo mais próximo do alcance.
    if (ability.damage) {
      let best = null;
      let bestD = (ability.range ?? 1.6) + MATCH.tributeRadius * 2;
      for (const e of state.actors) {
        if (!e.alive || e.id === actor.id || e.kind !== 'tribute' && e.kind !== 'fauna') continue;
        if (e.kind === 'tribute' && isAlly(actor, e)) continue;
        const d = dist2(actor.pos, e.pos);
        if (d <= bestD) {
          bestD = d;
          best = e;
        }
      }
      if (!best) return true;
      const belowExecute = ability.executeBelow != null && best.hp / best.maxHp <= ability.executeBelow;
      const hit = belowExecute && ability.executeDamage ? ability.executeDamage : ability.damage;
      dealDamage(state, actor, best, hit, { cause: ability.name, skill: key });
      emit(state, 'skill:impact', { actorId: actor.id, key, x: best.pos.x, z: best.pos.z });
    }
    return true;
  }

  if (type === 'projectile') {
    state.projectiles.push({
      id: state.nextId++,
      ownerId: actor.id,
      x: actor.pos.x + nx * 0.9,
      z: actor.pos.z + nz * 0.9,
      vx: nx * ability.speed,
      vz: nz * ability.speed,
      traveled: 0,
      maxDist: range,
      damage: ability.damage,
      hitRadius: ability.hitRadius ?? MATCH.tributeRadius,
      slow: ability.slow ?? 0,
      slowSeconds: ability.slowSeconds ?? 0,
      skill: key,
      name: ability.name,
    });
    return true;
  }

  if (type === 'line') {
    const width = (ability.width ?? 0.8) / 2;
    for (const e of state.actors) {
      if (!e.alive || e.id === actor.id) continue;
      if (e.kind !== 'tribute' && e.kind !== 'fauna') continue;
      if (e.kind === 'tribute' && isAlly(actor, e)) continue;
      const d = segPointDist(actor.pos.x, actor.pos.z, tx, tz, e.pos.x, e.pos.z);
      if (d > width + MATCH.tributeRadius) continue;
      dealDamage(state, actor, e, ability.damage, {
        cause: ability.name,
        skill: key,
        executeBelow: ability.executeBelow,
      });
    }
    emit(state, 'skill:impact', { actorId: actor.id, key, x: tx, z: tz });
    return true;
  }

  if (type === 'area') {
    const delay = ability.delay ?? 0;
    if (delay > 0) {
      state.zones.push({
        id: state.nextId++,
        kind: 'delayed',
        ownerId: actor.id,
        x: tx,
        z: tz,
        radius: ability.radius ?? 3,
        remaining: delay,
        total: delay,
        damage: ability.damage ?? 0,
        dps: ability.damagePerSecond ?? 0,
        duration: ability.duration ?? 0,
        stun: ability.stun ?? 0,
        skill: key,
        name: ability.name,
        executeBelow: ability.executeBelow,
      });
    } else if (ability.damagePerSecond) {
      state.zones.push({
        id: state.nextId++,
        kind: 'dot',
        ownerId: actor.id,
        x: tx,
        z: tz,
        radius: ability.radius ?? 3,
        remaining: ability.duration ?? 3,
        dps: ability.damagePerSecond,
        skill: key,
        name: ability.name,
      });
    } else {
      for (const e of enemiesInRadius(state, actor, tx, tz, ability.radius ?? 3)) {
        dealDamage(state, actor, e, ability.damage, { cause: ability.name, skill: key });
        if (ability.stun) e.status.stun = Math.max(e.status.stun, ability.stun);
      }
      emit(state, 'skill:impact', { actorId: actor.id, key, x: tx, z: tz });
    }
    return true;
  }

  if (type === 'ground') {
    if (ability.blocksVision) {
      state.zones.push({
        id: state.nextId++,
        kind: 'smoke',
        ownerId: actor.id,
        x: tx,
        z: tz,
        radius: ability.radius ?? 4,
        remaining: ability.duration ?? 4,
        skill: key,
        name: ability.name,
      });
      return true;
    }
    if (ability.radius && ability.duration && ability.name === 'Revelar') {
      state.reveals.push({ id: state.nextId++, x: tx, z: tz, radius: ability.radius, remaining: ability.duration });
      emit(state, 'skill:impact', { actorId: actor.id, key, x: tx, z: tz, radius: ability.radius });
      return true;
    }
    // Rastreio: marca o inimigo mais próximo dentro do alcance.
    let best = null;
    let bestD = range;
    for (const e of state.actors) {
      if (!e.alive || e.id === actor.id || e.kind !== 'tribute' || isAlly(actor, e)) continue;
      const d = dist2(actor.pos, e.pos);
      if (d <= bestD) {
        bestD = d;
        best = e;
      }
    }
    if (best) {
      best.status.marked = ability.duration ?? VISION.revealDuration;
      emit(state, 'skill:impact', { actorId: actor.id, key, targetId: best.id });
    }
    return true;
  }

  if (type === 'trap') {
    state.traps.push({
      id: state.nextId++,
      kind: 'abilityTrap',
      ownerId: actor.id,
      x: tx,
      z: tz,
      radius: ability.radius ?? 1.4,
      armIn: 0,
      rootSeconds: ability.rootSeconds ?? 0,
      slowFactor: ability.slow ?? 0,
      slowSeconds: ability.slowSeconds ?? 0,
      spent: false,
      name: ability.name,
      skill: key,
    });
    return true;
  }

  if (type === 'aura') {
    actor.status.speedBuff = ability.duration ?? 5;
    actor.status.speedBonus = ability.speedBonus ?? 0;
    for (const e of enemiesInRadius(state, actor, actor.pos.x, actor.pos.z, ability.radius ?? 40)) {
      if (e.kind === 'tribute') e.status.marked = ability.duration ?? 5;
    }
    emit(state, 'skill:impact', { actorId: actor.id, key, x: actor.pos.x, z: actor.pos.z });
    return true;
  }

  return true;
}

// ---------------------------------------------------------------------------
// Movimento, ataque básico
// ---------------------------------------------------------------------------

function ensurePath(state, actor) {
  if (!actor.moveTo) {
    actor.path.length = 0;
    return;
  }
  if (actor.path.length > 0) return;
  if (!actor.isPlayer) {
    if (actor.pathBudget <= 0) return;
    actor.pathBudget--;
  }
  const p = findPath(navOf(), actor.pos, actor.moveTo, 900);
  actor.path = p ?? [];
  actor.pathIndex = 0;
  if (!p) actor.moveTo = null;
}

function followPath(state, actor, dt) {
  if (actor.path.length === 0) {
    if (!actor.moveTo) return 0;
    const dx = actor.moveTo.x - actor.pos.x;
    const dz = actor.moveTo.z - actor.pos.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.25) {
      actor.moveTo = null;
      return 0;
    }
    const speed = speedOf(actor) * dt;
    actor.yaw = Math.atan2(dx, dz);
    return moveActor(state, actor, actor.pos.x + (dx / d) * Math.min(speed, d), actor.pos.z + (dz / d) * Math.min(speed, d));
  }

  let remaining = speedOf(actor) * dt;
  let moved = 0;
  let guard = 0;
  while (remaining > 1e-4 && guard++ < 6) {
    const wp = actor.path[actor.pathIndex];
    if (!wp) {
      actor.path.length = 0;
      actor.pathIndex = 0;
      break;
    }
    const dx = wp.x - actor.pos.x;
    const dz = wp.z - actor.pos.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.6) {
      actor.pathIndex++;
      if (actor.pathIndex >= actor.path.length) {
        actor.path.length = 0;
        actor.pathIndex = 0;
        actor.moveTo = null;
        break;
      }
      continue;
    }
    actor.yaw = Math.atan2(dx, dz);
    const step = Math.min(remaining, d);
    moved += moveActor(state, actor, actor.pos.x + (dx / d) * step, actor.pos.z + (dz / d) * step);
    remaining -= step;
    if (step >= d - 1e-6) actor.pathIndex++;
  }
  return moved;
}

function attackReach(actor) {
  return CLASSES[actor.classId].range + MATCH.tributeRadius * 2;
}

function tryBasicAttack(state, actor, target) {
  if (!target || !target.alive) return false;
  if (actor.attackCd > 0 || actor.status.stun > 0 || actor.status.root > 0) return false;
  const reach = attackReach(actor) + (target.kind === 'fauna' ? MATCH.tributeRadius : 0);
  if (dist2(actor.pos, target.pos) > reach) return false;
  if (!hasLineOfSight(navOf(), actor.pos, target.pos)) return false;

  actor.yaw = Math.atan2(target.pos.x - actor.pos.x, target.pos.z - actor.pos.z);
  actor.attackCd = CLASSES[actor.classId].cooldown * cooldownMultOf(actor);
  emit(state, 'skill:cast', { actorId: actor.id, key: 'AA', name: 'Ataque básico', x: actor.pos.x, z: actor.pos.z, aimX: target.pos.x, aimZ: target.pos.z });
  dealDamage(state, actor, target, damageOf(actor), { cause: 'ataque básico' });
  return true;
}

function pickupNearby(state, actor) {
  for (const item of state.supplies) {
    if (item.taken) continue;
    if (dist2(actor.pos, item.pos) > SUPPLIES.pickupRadius) continue;
    item.taken = true;
    if (item.kind === 'medkit') {
      actor.medkits = Math.min(SUPPLIES.medkit.max, actor.medkits + 1);
    } else if (item.kind === 'weapon') {
      actor.weaponBonus = Math.min(SUPPLIES.weapon.maxBonus, actor.weaponBonus + SUPPLIES.weapon.damage);
    } else if (item.kind === 'armor') {
      actor.armorBonus = Math.min(SUPPLIES.armor.max, actor.armorBonus + SUPPLIES.armor.reduction);
    }
    emit(state, 'pickup', { actorId: actor.id, label: actor.label, item: item.kind, x: item.pos.x, z: item.pos.z });
  }
}

// ---------------------------------------------------------------------------
// Tick de um tributo
// ---------------------------------------------------------------------------

function tickTimers(actor, dt, state) {
  for (const key of ABILITY_KEYS) {
    if (actor.cooldowns[key] > 0) actor.cooldowns[key] = Math.max(0, actor.cooldowns[key] - dt);
  }
  if (actor.attackCd > 0) actor.attackCd = Math.max(0, actor.attackCd - dt);
  if (actor.socialCd > 0) actor.socialCd = Math.max(0, actor.socialCd - dt);
  if (actor.aiTimer > 0) actor.aiTimer -= dt;

  const s = actor.status;
  if (s.stun > 0) s.stun = Math.max(0, s.stun - dt);
  if (s.root > 0) s.root = Math.max(0, s.root - dt);
  if (s.slow > 0) {
    s.slow = Math.max(0, s.slow - dt);
    if (s.slow <= 0) s.slowFactor = 0;
  }
  if (s.invisible > 0) s.invisible = Math.max(0, s.invisible - dt);
  if (s.marked > 0) s.marked = Math.max(0, s.marked - dt);
  if (s.speedBuff > 0) {
    s.speedBuff = Math.max(0, s.speedBuff - dt);
    if (s.speedBuff <= 0) s.speedBonus = 0;
  }
  if (s.reductionSeconds > 0) {
    s.reductionSeconds = Math.max(0, s.reductionSeconds - dt);
    if (s.reductionSeconds <= 0) s.damageReduction = 0;
  }
  if (s.counter > 0) {
    s.counter = Math.max(0, s.counter - dt);
    if (s.counter <= 0) s.counterDamage = 0;
  }
  if (s.shieldSeconds > 0) {
    s.shieldSeconds = Math.max(0, s.shieldSeconds - dt);
    if (s.shieldSeconds <= 0) s.shield = 0;
  }
  if (s.poison > 0) {
    const dps = s.poisonDps;
    s.poison = Math.max(0, s.poison - dt);
    if (dps > 0) {
      dealDamage(state, null, actor, dps * dt, { ignoreArmor: true, ignoreShield: true, cause: 'poison' });
    }
    if (s.poison <= 0) s.poisonDps = 0;
  }
}

function updateTribute(state, actor, dt, rng) {
  tickTimers(actor, dt, state);
  if (!actor.alive) return;

  // Regeneração passiva (protótipo 2546). Sem ela, qualquer troca de golpe é
  // permanente e a partida termina por combate muito antes da cúpula fechar.
  actor.hp = Math.min(actor.maxHp, actor.hp + (REGEN.hpBase + (actor.attrs.FOR ?? 1) * REGEN.hpPerFOR) * dt);

  actor.pathBudget = actor.pathBudget ?? 0;

  // Comandos pendentes do jogador (ou de um teste) têm prioridade.
  if (actor.pendingCast) {
    const cast = actor.pendingCast;
    actor.pendingCast = null;
    castSkill(state, actor, cast.key, cast.at, cast.targetId);
  }
  if (actor.medkitRequest) {
    actor.medkitRequest = false;
    if (actor.medkits > 0 && actor.hp < actor.maxHp) {
      actor.medkits--;
      const healed = healActor(state, actor, SUPPLIES.medkit.heal);
      emit(state, 'pickup', { actorId: actor.id, label: actor.label, item: 'medkit-use', amount: healed });
    }
  }
  if (actor.groupRequest) {
    const req = actor.groupRequest;
    actor.groupRequest = null;
    resolveSocial(state, actor, req, rng);
  }

  if (actor.status.stun > 0) return;

  // IA: decide em intervalos de thinkMin..thinkMax.
  if (!actor.isPlayer) {
    if (actor.aiTimer <= 0) {
      actor.aiTimer = rng.float(AI.thinkMin, AI.thinkMax);
      actor.pathBudget = AI.pathBudgetPerTick;
      const intent = decideTribute(state, actor, { nav: navOf(), rng });
      applyIntent(state, actor, intent, rng);
    }
    followPath(state, actor, dt);
  } else {
    // O jogador também anda por A*: a ordem é um ponto, não uma linha reta.
    ensurePath(state, actor);
    followPath(state, actor, dt);
  }

  // Ataque automático: a ordem persiste enquanto houver alvo no alcance.
  if (actor.attackTarget != null) {
    const target = actorById(state, actor.attackTarget);
    if (!target || !target.alive || !canSee(state, actor, target, navOf())) {
      actor.attackTarget = null;
    } else {
      tryBasicAttack(state, actor, target);
    }
  }

  pickupNearby(state, actor);
}

function applyIntent(state, actor, intent, rng) {
  if (!intent) return;
  switch (intent.type) {
    case 'move':
      actor.moveTo = intent.to ? { x: intent.to.x, z: intent.to.z } : null;
      actor.path.length = 0;
      actor.pathIndex = 0;
      if (intent.urgent) actor.pathBudget = AI.pathBudgetPerTick;
      ensurePath(state, actor);
      break;
    case 'attack':
      actor.attackTarget = intent.targetId ?? null;
      if (intent.targetId != null) {
        const t = actorById(state, intent.targetId);
        const needsChase = intent.approach || (t && dist2(actor.pos, t.pos) > attackReach(actor));
        if (t && needsChase) {
          actor.moveTo = { x: t.pos.x, z: t.pos.z };
          actor.path.length = 0;
          actor.pathIndex = 0;
        } else if (!t || dist2(actor.pos, t.pos) <= attackReach(actor)) {
          actor.moveTo = null;
          actor.path.length = 0;
        }
      }
      break;
    case 'skill':
      castSkill(state, actor, intent.key, intent.at, intent.targetId ?? null);
      break;
    case 'heal':
      if (actor.medkits > 0) {
        actor.medkits--;
        healActor(state, actor, SUPPLIES.medkit.heal);
        emit(state, 'pickup', { actorId: actor.id, label: actor.label, item: 'medkit-use' });
      }
      break;
    case 'social':
      if (intent.targetId != null && actor.socialCd <= 0) {
        resolveSocial(state, actor, { targetId: intent.targetId }, rng);
        actor.socialCd = SOCIAL.inviteSeconds;
      }
      break;
    default:
      break;
  }
}

// ---------------------------------------------------------------------------
// Fauna
// ---------------------------------------------------------------------------

function updateFauna(state, animal, dt, rng) {
  if (!animal.alive) {
    if (animal.respawnAt > 0 && state.time >= animal.respawnAt) respawnFauna(state, animal, rng);
    return;
  }
  if (animal.attackCd > 0) animal.attackCd = Math.max(0, animal.attackCd - dt);

  // Anúncio: o golpe só acerta depois do aviso (docs/07).
  if (animal.state === 'announce') {
    animal.telegraph = Math.max(0, (animal.telegraph ?? 0) - dt);
    if (animal.telegraph <= 0) {
      const target = actorById(state, animal.targetId);
      if (target && target.alive) {
        const reach = (animal.range ?? 0) + MATCH.tributeRadius * 2;
        if (dist2(animal.pos, target.pos) <= reach + 0.5) {
          dealDamage(state, animal, target, animal.damage, { cause: animal.label });
          if (target.alive) target.threatId = animal.id;
        }
      }
      animal.state = 'recover';
      animal.stateTimer = 0.6;
      return;
    }
    return;
  }
  if (animal.state === 'recover') {
    animal.stateTimer = (animal.stateTimer ?? 0) - dt;
    if (animal.stateTimer <= 0) animal.state = 'patrol';
    return;
  }

  animal.aiTimer = (animal.aiTimer ?? 0) - dt;
  if (animal.aiTimer > 0) {
    if (animal.moveTo) followFauna(state, animal, dt);
    return;
  }
  animal.aiTimer = rng.float(0.4, 0.8);

  const intent = decideFauna(state, animal, { nav: navOf(), rng });
  if (intent.type === 'faunaAttack') {
    animal.targetId = intent.targetId;
    return;
  }
  if (intent.type === 'move') {
    animal.moveTo = intent.to ? { x: intent.to.x, z: intent.to.z } : null;
    animal.speedOverride = intent.speed ?? null;
  } else {
    animal.moveTo = null;
  }
  followFauna(state, animal, dt);
}

function followFauna(state, animal, dt) {
  if (!animal.moveTo) return;
  const speed = animal.speedOverride ?? animal.patrol ?? 0;
  if (speed <= 0) return;
  const dx = animal.moveTo.x - animal.pos.x;
  const dz = animal.moveTo.z - animal.pos.z;
  const d = Math.hypot(dx, dz);
  if (d < 0.4) {
    animal.moveTo = null;
    return;
  }
  const step = Math.min(speed * dt, d);
  animal.yaw = Math.atan2(dx, dz);
  const p = resolveObstacles(navOf(), animal.pos.x + (dx / d) * step, animal.pos.z + (dz / d) * step, MATCH.tributeRadius);
  animal.pos.x = p.x;
  animal.pos.z = p.z;
}

function respawnFauna(state, animal, rng) {
  const angle = rng.float(0, Math.PI * 2);
  const radius = rng.float(14, MATCH.arenaRadius - 8);
  animal.pos = { x: Math.cos(angle) * radius, z: Math.sin(angle) * radius };
  animal.home = { ...animal.pos };
  animal.hp = animal.maxHp;
  animal.alive = true;
  animal.state = 'patrol';
  animal.targetId = null;
  animal.attackCd = 0;
  animal.respawnAt = 0;
  emitFeed(state, `${animal.label} voltou à arena`);
}

// ---------------------------------------------------------------------------
// Zonas, projéteis, armadilhas, plantas, suprimentos, patrocínio
// ---------------------------------------------------------------------------

function updateZones(state, dt) {
  for (let i = state.zones.length - 1; i >= 0; i--) {
    const zone = state.zones[i];
    zone.remaining -= dt;

    if (zone.kind === 'delayed' && zone.remaining <= 0) {
      const owner = actorById(state, zone.ownerId);
      if (zone.damage > 0) {
        for (const e of state.actors) {
          if (!e.alive || e.id === zone.ownerId) continue;
          if (e.kind !== 'tribute' && e.kind !== 'fauna') continue;
          if (e.kind === 'tribute' && owner && isAlly(owner, e)) continue;
          if (Math.hypot(e.pos.x - zone.x, e.pos.z - zone.z) > zone.radius) continue;
          dealDamage(state, owner, e, zone.damage, { cause: zone.name, skill: zone.skill, executeBelow: zone.executeBelow });
          if (zone.stun) e.status.stun = Math.max(e.status.stun, zone.stun);
        }
      }
      emit(state, 'skill:impact', { actorId: zone.ownerId, key: zone.skill, x: zone.x, z: zone.z, radius: zone.radius });
      state.zones.splice(i, 1);
      if (zone.dps > 0) {
        state.zones.push({
          id: state.nextId++,
          kind: 'dot',
          ownerId: zone.ownerId,
          x: zone.x,
          z: zone.z,
          radius: zone.radius,
          remaining: zone.duration ?? 3,
          dps: zone.dps,
          skill: zone.skill,
          name: zone.name,
        });
      }
      continue;
    }

    if (zone.kind === 'dot') {
      const owner = actorById(state, zone.ownerId);
      for (const e of state.actors) {
        if (!e.alive || e.id === zone.ownerId) continue;
        if (e.kind !== 'tribute' && e.kind !== 'fauna') continue;
        if (e.kind === 'tribute' && owner && isAlly(owner, e)) continue;
        if (Math.hypot(e.pos.x - zone.x, e.pos.z - zone.z) > zone.radius) continue;
        dealDamage(state, owner, e, zone.dps * dt, { cause: zone.name, skill: zone.skill });
      }
    }

    if (zone.remaining <= 0) state.zones.splice(i, 1);
  }

  for (let i = state.reveals.length - 1; i >= 0; i--) {
    state.reveals[i].remaining -= dt;
    if (state.reveals[i].remaining <= 0) state.reveals.splice(i, 1);
  }
}

function updateProjectiles(state, dt) {
  for (let i = state.projectiles.length - 1; i >= 0; i--) {
    const p = state.projectiles[i];
    const step = Math.hypot(p.vx, p.vz) * dt;
    p.x += p.vx * dt;
    p.z += p.vz * dt;
    p.traveled += step;
    const owner = actorById(state, p.ownerId);

    let remove = p.traveled >= p.maxDist;
    if (!remove) {
      for (const e of state.actors) {
        if (!e.alive || e.id === p.ownerId) continue;
        if (e.kind !== 'tribute' && e.kind !== 'fauna') continue;
        if (e.kind === 'tribute' && owner && isAlly(owner, e)) continue;
        if (Math.hypot(e.pos.x - p.x, e.pos.z - p.z) > p.hitRadius + MATCH.tributeRadius) continue;
        dealDamage(state, owner, e, p.damage, { cause: p.name, skill: p.skill });
        if (p.slow > 0 && e.alive) applySlow(e, p.slow, p.slowSeconds);
        remove = true;
        break;
      }
    }
    if (remove) {
      emit(state, 'skill:impact', { actorId: p.ownerId, key: p.skill, x: p.x, z: p.z });
      state.projectiles.splice(i, 1);
    }
  }
}

function updateTraps(state, dt) {
  for (let i = state.traps.length - 1; i >= 0; i--) {
    const trap = state.traps[i];
    if (trap.armIn > 0) {
      trap.armIn -= dt;
      continue;
    }
    if (trap.spent) {
      state.traps.splice(i, 1);
      continue;
    }
    for (const a of state.actors) {
      if (!a.alive || a.kind !== 'tribute' || a.id === trap.ownerId) continue;
      if (Math.hypot(a.pos.x - trap.x, a.pos.z - trap.z) > trap.radius) continue;
      if (trap.damage) {
        const owner = actorById(state, trap.ownerId);
        dealDamage(state, owner, a, trap.damage, { cause: trap.name ?? 'Armadilha' });
      }
      if (trap.rootSeconds) a.status.root = Math.max(a.status.root, trap.rootSeconds);
      if (trap.slowFactor) applySlow(a, trap.slowFactor, trap.slowSeconds);
      trap.spent = true;
      emit(state, 'skill:impact', { actorId: trap.ownerId, key: trap.skill ?? 'trap', x: trap.x, z: trap.z });
      break;
    }
    if (trap.spent) state.traps.splice(i, 1);
  }

  for (const plant of state.plants) {
    if (!plant.armed) {
      if (plant.respawnAt > 0 && state.time >= plant.respawnAt) {
        plant.armed = true;
        plant.respawnAt = 0;
      }
      continue;
    }
    for (const a of state.actors) {
      if (!a.alive || a.kind !== 'tribute') continue;
      if (Math.hypot(a.pos.x - plant.pos.x, a.pos.z - plant.pos.z) > HAZARD.triggerRadius + MATCH.tributeRadius) continue;
      // Não empilha: pisar de novo renova a duração (docs/07).
      a.status.slow = Math.max(a.status.slow, HAZARD.slowSeconds);
      a.status.slowFactor = Math.max(a.status.slowFactor, HAZARD.slow);
      a.status.poison = HAZARD.damageSeconds;
      a.status.poisonDps = (a.maxHp * HAZARD.damagePercent) / HAZARD.damageSeconds;
      plant.armed = false;
      plant.respawnAt = state.time + HAZARD.respawnSeconds;
      state.stats.plants++;
      emit(state, 'hazard:poison', { actorId: a.id, label: a.label, x: plant.pos.x, z: plant.pos.z });
      break;
    }
  }
}

function updateDropsAndSponsor(state, dt, rng) {
  state.sponsor.favor += SPONSORSHIP.favorPerSecond * dt;

  // Patrocinador virtual: item a cada 30 s, peso CAR^1.5 (docs/09).
  const virtual = state.mode !== 'arena';
  if (virtual) {
    state.sponsor.virtualTimer -= dt;
    if (state.sponsor.virtualTimer <= 0) {
      state.sponsor.virtualTimer = SPONSORSHIP.virtualSponsorInterval;
      const pool = state.actors.filter((a) => a.kind === 'tribute' && a.alive);
      if (pool.length) {
        let total = 0;
        const weights = pool.map((a) => {
          const w = Math.pow(Math.max(1, a.attrs.CAR ?? 1), 1.5);
          total += w;
          return w;
        });
        let roll = rng.float(0, total);
        let chosen = pool[pool.length - 1];
        for (let i = 0; i < pool.length; i++) {
          roll -= weights[i];
          if (roll <= 0) {
            chosen = pool[i];
            break;
          }
        }
        const itemRoll = rng.next();
        const item = itemRoll < SUPPLIES.roll.medkit
          ? 'medkit'
          : itemRoll < SUPPLIES.roll.medkit + SUPPLIES.roll.weapon ? 'weapon' : 'armor';
        state.drops.push({
          id: state.nextId++,
          kind: 'supply',
          item,
          targetId: chosen.id,
          x: chosen.pos.x,
          z: chosen.pos.z,
          remaining: SPONSORSHIP.supplyDropDelay,
        });
        state.sponsor.drops++;
        emit(state, 'sponsor:drop', { targetId: chosen.id, label: chosen.label, item });
        emitFeed(state, `Patrocínio: ${item} cai perto de ${chosen.label}`);
      }
    }
  }

  for (let i = state.drops.length - 1; i >= 0; i--) {
    const drop = state.drops[i];
    drop.remaining -= dt;
    if (drop.remaining > 0) continue;
    state.supplies.push({ id: state.nextId++, kind: drop.item, pos: { x: drop.x, z: drop.z }, taken: false });
    state.drops.splice(i, 1);
  }
}

function resolveSeparation(state) {
  const bodies = state.actors.filter((a) => a.alive && (a.kind === 'tribute' || a.kind === 'fauna'));
  const minDist = MATCH.bodySeparation;
  for (let i = 0; i < bodies.length; i++) {
    const a = bodies[i];
    for (let j = i + 1; j < bodies.length; j++) {
      const b = bodies[j];
      const dx = b.pos.x - a.pos.x;
      const dz = b.pos.z - a.pos.z;
      const d = Math.hypot(dx, dz);
      if (d >= minDist) continue;
      const nx = d < 0.001 ? 1 : dx / d;
      const nz = d < 0.001 ? 0 : dz / d;
      const push = (minDist - d) * 0.5;
      const ra = resolveObstacles(navOf(), a.pos.x - nx * push, a.pos.z - nz * push, MATCH.tributeRadius);
      const rb = resolveObstacles(navOf(), b.pos.x + nx * push, b.pos.z + nz * push, MATCH.tributeRadius);
      a.pos.x = ra.x;
      a.pos.z = ra.z;
      b.pos.x = rb.x;
      b.pos.z = rb.z;
    }
  }
}

// ---------------------------------------------------------------------------
// Fim de partida
// ---------------------------------------------------------------------------

function checkEnd(state) {
  if (state.result) return;
  const alive = state.actors.filter((a) => a.kind === 'tribute' && a.alive);

  if (alive.length <= 1) {
    const winner = alive[0] ?? null;
    state.result = {
      reason: winner ? 'last-alive' : 'draw',
      winnerId: winner?.id ?? null,
      winnerLabel: winner?.label ?? null,
      at: state.time,
    };
    emit(state, 'match:end', { ...state.result });
    emitFeed(state, winner ? `${winner.label} venceu a arena` : 'A arena não deixou sobreviventes');
    return;
  }

  if (state.time >= MATCH.limitSeconds) {
    state.result = { reason: 'timeout', winnerId: null, winnerLabel: null, at: state.time };
    emit(state, 'match:end', { ...state.result });
    emitFeed(state, 'Tempo limite: a arena fechou sem vencedor');
  }
}

// ---------------------------------------------------------------------------
// Passo
// ---------------------------------------------------------------------------

/**
 * Avança a partida em dt segundos (um tick de LOOP.simStep).
 * @param {object} state
 * @param {number} dt
 */
export function step(state, dt) {
  if (!state || state.result) return;
  if (!(dt > 0)) return;

  state.time += dt;
  state.tick++;

  // Gongo: ninguém se move (docs/03).
  if (!state.started) {
    state.gong -= dt;
    if (state.gong > 0) return;
    state.started = true;
    state.gong = 0;
    emit(state, 'match:start', {});
    emitFeed(state, 'O gongo tocou. Que a arena decida.');
    return;
  }

  const rng = makeRng(state.rngState);

  advanceDome(state, dt, rng);
  updateZones(state, dt);
  updateProjectiles(state, dt);
  updateTraps(state, dt);
  updateDropsAndSponsor(state, dt, rng);

  const tributes = state.actors.filter((a) => a.kind === 'tribute' && a.alive);
  for (const actor of tributes) updateTribute(state, actor, dt, rng);

  for (const animal of state.actors) {
    if (animal.kind === 'fauna') updateFauna(state, animal, dt, rng);
  }

  resolveSeparation(state);
  updateTruce(state);
  checkEnd(state);

  state.rngState = rng.getState();
}

export default { step, castSkill, dealDamage, healActor, grantXp, killActor, domeTimeline, navOf };
