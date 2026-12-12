/**
 * brain.js — decisões dos 24 tributos (e da fauna, quando tem números).
 *
 * O cérebro não escreve no estado: devolve uma intenção
 * (`{type:'move'|'attack'|'skill'|'heal'|'social'|'idle'}`) que sim.js aplica.
 * Assim o mesmo passo pode ser testado e o determinismo fica num lugar só.
 */
import { AI, FAUNA, VISION, MATCH, ABILITIES } from '../core/params.js';
import { visionOf, speedOf, isAlly } from '../core/gameState.js';
import { hasLineOfSight, hexDistance } from './pathfind.js';

/** Alvo pode ser visto? Camuflagem só esconde além de VISION.camouflageHideBeyond. */
export function canSee(state, observer, target, nav) {
  if (!observer || !target || !target.alive || !observer.alive) return false;
  if (observer.id === target.id) return true;
  if (observer.kind === 'tribute' && target.kind === 'tribute' && isAlly(observer, target)) return true;

  const dx = target.pos.x - observer.pos.x;
  const dz = target.pos.z - observer.pos.z;
  const dist = Math.hypot(dx, dz);
  const vision = observer.kind === 'tribute' ? visionOf(observer) : observer.perception;

  if (target.kind === 'tribute' && target.status.invisible > 0 && dist > VISION.camouflageHideBeyond) {
    // marcado ou dentro de revelação ainda é visto
    if (!(target.status.marked > 0) && !isRevealed(state, target)) return false;
  }
  if (target.status && target.status.marked > 0) return true;
  if (isRevealed(state, target)) return true;
  if (vision == null) return false;
  if (dist > vision) return false;
  return hasLineOfSight(nav, observer.pos, target.pos);
}

function isRevealed(state, actor) {
  for (const r of state.reveals) {
    if (r.remaining <= 0) continue;
    if (Math.hypot(actor.pos.x - r.x, actor.pos.z - r.z) <= r.radius) return true;
  }
  return false;
}

/** Raio do anel seguro: longe da parede, mas fora do miolo bloqueado da Cornucópia. */
export function safeRadiusOf(state) {
  const inner = MATCH.corridorRadius + MATCH.tributeRadius;
  const outer = Math.max(inner, state.dome.radius - MATCH.tributeRadius * 2);
  return Math.max(inner, Math.min(state.dome.radius - AI.gasMargin, outer));
}

/**
 * A IA só compra uma briga quando tem vantagem de vida, quando o corpo encosta
 * ou quando a cúpula já não deixa fugir (docs/03: a cúpula é a pressão principal).
 */
function shouldEngage(state, actor, foe) {
  // Cúpula fechando: não há mais como fugir, todo mundo briga (docs/03).
  if (state.dome.radius <= AI.forcedEngageRadius) return true;
  const own = actor.hp / actor.maxHp;
  const other = foe.hp / foe.maxHp;
  if (own < AI.disengageBelow) return false;
  return own - other >= AI.engageHpAdvantage;
}

/** Ponto seguro mais próximo: para onde correr quando o gás aperta. */
export function safePoint(state, actor) {
  const dome = state.dome;
  const r = safeRadiusOf(state);
  let dx = actor.pos.x - dome.center.x;
  let dz = actor.pos.z - dome.center.z;
  const d = Math.hypot(dx, dz);
  if (d < 0.001) {
    dx = 0;
    dz = 1;
  } else {
    dx /= d;
    dz /= d;
  }
  // `safeRadiusOf` é um raio na métrica hexagonal do gás. Andar `r` metros em linha
  // reta saía da cúpula nas direções dos eixos (hexDistance de 1 m euclidiano vale até
  // 1,1547) — a IA fugia para dentro do próprio gás. Como hexDistance é homogênea,
  // k = hexDistance(u) dá a escala exata para o destino cair a 97% do raio seguro.
  const k = hexDistance(dx, dz) || 1;
  const L = (r * 0.97) / k;
  return { x: dome.center.x + dx * L, z: dome.center.z + dz * L };
}

function nearest(state, actor, filter) {
  let best = null;
  let bestDist = Infinity;
  for (const other of state.actors) {
    if (other === actor || !other.alive) continue;
    if (!filter(other)) continue;
    const d = Math.hypot(other.pos.x - actor.pos.x, other.pos.z - actor.pos.z);
    if (d < bestDist) {
      bestDist = d;
      best = other;
    }
  }
  return best ? { actor: best, dist: bestDist } : null;
}

/** Habilidade ofensiva pronta para o alvo, na ordem R → Q → E → W (protótipo 2777). */
function pickOffensiveSkill(actor, target, dist) {
  const kit = ABILITIES[actor.classId];
  if (!kit) return null;
  for (const key of ['R', 'Q', 'E']) {
    const ability = kit[key];
    if (!ability || ability.type === 'self' || ability.type === 'aura') continue;
    if (actor.cooldowns[key] > 0) continue;
    const range = ability.range ?? 0;
    if (range > 0 && dist > range * 0.95) continue;
    return { key, ability };
  }
  return null;
}

/**
 * Uma decisão por chamada. O sim chama a cada `thinkMin..thinkMax` segundos.
 * @returns {{type:string, [k:string]:any}}
 */
export function decideTribute(state, actor, ctx) {
  const { nav, rng } = ctx;
  const hpFrac = actor.hp / actor.maxHp;
  const dome = state.dome;

  // 1. Sobrevivência: fora da cúpula, corre para dentro.
  const fromCenter = hexDistance(actor.pos.x - dome.center.x, actor.pos.z - dome.center.z);
  if (fromCenter > safeRadiusOf(state) + MATCH.tributeRadius) {
    const p = safePoint(state, actor);
    actor.aiState = 'fleeGas';
    return { type: 'move', to: p, urgent: true };
  }

  // 2. Cura.
  if (hpFrac < AI.healBelow && actor.medkits > 0) {
    actor.aiState = 'heal';
    return { type: 'heal' };
  }

  // 3. Ameaça animal em cima: foge ou revida.
  if (actor.threatId != null) {
    const threat = state.actors.find((a) => a.id === actor.threatId);
    if (threat && threat.alive) {
      const d = Math.hypot(threat.pos.x - actor.pos.x, threat.pos.z - actor.pos.z);
      if (hpFrac < AI.fleeBelow) {
        const dx = actor.pos.x - threat.pos.x;
        const dz = actor.pos.z - threat.pos.z;
        const len = Math.hypot(dx, dz) || 1;
        actor.aiState = 'flee';
        return { type: 'move', to: { x: actor.pos.x + (dx / len) * 18, z: actor.pos.z + (dz / len) * 18 }, urgent: true };
      }
      if (d <= (ABILITIES[actor.classId]?.Q?.range ?? 0) || d <= visionOf(actor)) {
        actor.aiState = 'fightFauna';
        return { type: 'attack', targetId: threat.id };
      }
    } else {
      actor.threatId = null;
    }
  }

  // 4. Inimigo visível.
  let target = actor.attackTarget != null ? state.actors.find((a) => a.id === actor.attackTarget) : null;
  if (target && (!target.alive || target.kind !== 'tribute' || !canSee(state, actor, target, nav))) target = null;

  let visibleFoe = null;
  if (!target) {
    visibleFoe = nearest(state, actor, (o) =>
      o.kind === 'tribute' && !isAlly(actor, o) && canSee(state, actor, o, nav));
    if (visibleFoe) {
      const engage = shouldEngage(state, actor, visibleFoe.actor);
      if (engage && visibleFoe.dist <= visionOf(actor) * AI.aggression) target = visibleFoe.actor;
      else if (!engage && visibleFoe.dist < AI.kiteBelow && actor.hp / actor.maxHp < AI.disengageBelow) {
        // "Medo" de docs/08: recua em vez de trocar golpe perdido.
        const dx = actor.pos.x - visibleFoe.actor.pos.x;
        const dz = actor.pos.z - visibleFoe.actor.pos.z;
        const len = Math.hypot(dx, dz) || 1;
        actor.aiState = 'avoid';
        return { type: 'move', to: { x: actor.pos.x + (dx / len) * 16, z: actor.pos.z + (dz / len) * 16 }, urgent: true };
      }
    }
  }

  if (target) {
    const dist = Math.hypot(target.pos.x - actor.pos.x, target.pos.z - actor.pos.z);

    // Ranged recua quando encosta (protótipo 2773), usando o W de mobilidade.
    if (dist < AI.kiteBelow && actor.classId === 'cacadora' && actor.cooldowns.W <= 0) {
      actor.aiState = 'kite';
      return { type: 'skill', key: 'W', at: { x: actor.pos.x * 2 - target.pos.x, z: actor.pos.z * 2 - target.pos.z } };
    }

    if (hpFrac < AI.fleeBelow && target.hp > actor.hp) {
      actor.aiState = 'flee';
      const dx = actor.pos.x - target.pos.x;
      const dz = actor.pos.z - target.pos.z;
      const len = Math.hypot(dx, dz) || 1;
      return { type: 'move', to: { x: actor.pos.x + (dx / len) * 20, z: actor.pos.z + (dz / len) * 20 }, urgent: true };
    }

    const skill = pickOffensiveSkill(actor, target, dist);
    if (skill) {
      actor.aiState = 'fight';
      return { type: 'skill', key: skill.key, at: { x: target.pos.x, z: target.pos.z }, targetId: target.id };
    }

    // Habilidades defensivas/de área em si quando o alvo está perto.
    const kit = ABILITIES[actor.classId];
    if (kit) {
      for (const key of ['W', 'E']) {
        const ability = kit[key];
        if (!ability || actor.cooldowns[key] > 0) continue;
        if ((ability.type === 'self' || ability.type === 'aura') && dist < (ability.radius ?? 3)) {
          actor.aiState = 'fight';
          return { type: 'skill', key, at: { x: actor.pos.x, z: actor.pos.z } };
        }
      }
    }

    actor.aiState = 'fight';
    return dist <= 12 ? { type: 'attack', targetId: target.id } : { type: 'attack', targetId: target.id, approach: true };
  }

  // 5. Fauna: caça se saudável e cobiçoso (docs/07).
  if (hpFrac >= AI.huntBelow) {
    const prey = nearest(state, actor, (o) =>
      o.kind === 'fauna' && o.alive && o.perception != null && canSee(state, actor, o, nav));
    if (prey && rng.chance(AI.huntChance * (0.5 + (actor.attrs.CAR ?? 1) / 10))) {
      actor.aiState = 'hunt';
      return { type: 'attack', targetId: prey.actor.id };
    }
  }

  // 6. Suprimento vale um desvio.
  if (rng.chance(AI.seekSupplyChance)) {
    let best = null;
    let bestD = visionOf(actor) * 1.5;
    for (const item of state.supplies) {
      if (item.taken) continue;
      const d = Math.hypot(item.pos.x - actor.pos.x, item.pos.z - actor.pos.z);
      if (d < bestD) {
        bestD = d;
        best = item;
      }
    }
    if (best) {
      actor.aiState = 'loot';
      return { type: 'move', to: { x: best.pos.x, z: best.pos.z } };
    }
  }

  // 7. Aliança: propõe a quem está perto e visível.
  if (actor.groupId == null && actor.socialCd <= 0 && rng.chance(AI.groupChance)) {
    const near = nearest(state, actor, (o) =>
      o.kind === 'tribute' && o.groupId == null && canSee(state, actor, o, nav));
    if (near && near.dist <= 10) {
      actor.aiState = 'social';
      return { type: 'social', targetId: near.actor.id };
    }
  }

  // 8. Explorar dentro da cúpula.
  if (!actor.moveTo || actor.path.length === 0) {
    const maxR = Math.max(6, Math.min(dome.radius - 8, MATCH.arenaRadius - 8));
    const ang = rng.float(0, Math.PI * 2);
    const rad = rng.float(AI.exploreRadius, maxR);
    actor.aiState = 'explore';
    return {
      type: 'move',
      to: {
        x: dome.center.x + Math.cos(ang) * rad,
        z: dome.center.z + Math.sin(ang) * rad,
      },
    };
  }
  return { type: 'idle' };
}

/**
 * Fauna: quatro estados (docs/07). Campos null em params = transição não existe;
 * o animal fica em patrulha, então lobo/lagarto/dragão ficam passivos até
 * serem atacados, e isso está registrado como pendência.
 */
export function decideFauna(state, animal, ctx) {
  const { nav, rng } = ctx;
  if (!animal.alive) return { type: 'idle' };
  const def = FAUNA[animal.species];
  const distHome = Math.hypot(animal.pos.x - animal.home.x, animal.pos.z - animal.home.z);
  const leash = def.territory != null ? def.territory * FAUNA.territoryLeash : 0;

  if (animal.state === 'announce') {
    return { type: 'idle' };
  }
  if (animal.state === 'recover') {
    return { type: 'idle' };
  }

  // Alvo: quem machucou, ou o tributo mais próximo dentro da percepção.
  let target = animal.targetId != null ? state.actors.find((a) => a.id === animal.targetId) : null;
  if (target && (!target.alive || target.kind !== 'tribute')) target = null;
  if (!target && animal.perception != null) {
    const found = nearest(state, animal, (o) => o.kind === 'tribute' && o.alive && canSee(state, animal, o, nav));
    if (found && found.dist <= animal.perception) target = found.actor;
  }
  if (target && animal.perception == null && target.kind === 'tribute') {
    // sem percepção definida, só reage a quem está encostando
    const d = Math.hypot(target.pos.x - animal.pos.x, target.pos.z - animal.pos.z);
    if (d > (animal.range ?? 0) + MATCH.tributeRadius * 2 + 1) target = null;
  }

  if (target) {
    animal.targetId = target.id;
    const d = Math.hypot(target.pos.x - animal.pos.x, target.pos.z - animal.pos.z);
    const reach = (animal.range ?? 0) + MATCH.tributeRadius * 2;

    if (distHome > leash && leash > 0) {
      animal.targetId = null;
      animal.state = 'patrol';
      return { type: 'move', to: { x: animal.home.x, z: animal.home.z } };
    }
    if (d <= reach) {
      if (animal.attackCd <= 0) {
        animal.state = 'announce';
        animal.telegraph = animal.telegraphSeconds ?? 0;
        animal.attackCd = animal.attackInterval ?? 0;
        return { type: 'faunaAttack', targetId: target.id };
      }
      animal.state = 'recover';
      return { type: 'idle' };
    }
    if (animal.chase != null) {
      animal.state = 'chase';
      return { type: 'move', to: { x: target.pos.x, z: target.pos.z }, speed: animal.chase };
    }
    animal.state = 'patrol';
    return { type: 'idle' };
  }

  animal.targetId = null;
  animal.state = 'patrol';
  if (def.territory == null || def.patrol == null) return { type: 'idle' };
  const dx = animal.wander.x - animal.pos.x;
  const dz = animal.wander.z - animal.pos.z;
  if (Math.hypot(dx, dz) < 1.2) {
    const ang = rng.float(0, Math.PI * 2);
    const rad = rng.float(0, def.territory);
    animal.wander = {
      x: animal.home.x + Math.cos(ang) * rad,
      z: animal.home.z + Math.sin(ang) * rad,
    };
    return { type: 'idle' };
  }
  return { type: 'move', to: { x: animal.wander.x, z: animal.wander.z }, speed: def.patrol };
}

export default { decideTribute, decideFauna, canSee, safePoint };
