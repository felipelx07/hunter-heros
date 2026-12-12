/**
 * _mockState.js — estado falso para os testes de UI.
 *
 * O núcleo é escrito em paralelo; aqui o HUD é exercitado contra a forma do
 * contrato (Actor + events), sem importar src/core/gameState.js.
 */
import { CLASSES, ROSTER } from '../../src/core/params.js';

/**
 * @param {Partial<any>} over
 */
export function makeState(over = {}) {
  const actors = ROSTER.map((r, i) => {
    const cs = CLASSES[r.class];
    const alive = i < 23;
    return {
      id: r.id,
      kind: 'tribute',
      label: r.name,
      classId: r.class,
      pos: { x: Math.cos((i / ROSTER.length) * Math.PI * 2) * 20, z: Math.sin((i / ROSTER.length) * Math.PI * 2) * 20 },
      yaw: 0,
      hp: alive ? Math.round(cs.hp * 0.6) : 0,
      maxHp: cs.hp,
      level: 1 + (i % 5),
      xp: (i % 5) * 4,
      alive,
      groupId: r.id <= 2 ? 1 : null,
      status: r.id === 1 ? { slow: 1.5, shield: 35, shieldSeconds: 3.2 } : {},
      cooldowns: r.id === 1 ? { Q: 4.5, W: 0, E: 3, R: 12 } : {},
      kills: r.id === 1 ? 2 : i % 3,
      kits: r.id === 1 ? 2 : 0,
      weapon: r.id === 1 ? 'Machado Rúnico' : null,
      armor: r.id === 1 ? 0.2 : 0,
    };
  });
  actors.push({
    id: 101,
    kind: 'fauna',
    label: 'Lobo mutt',
    classId: null,
    pos: { x: 4, z: 4 },
    yaw: 0,
    hp: 45,
    maxHp: 45,
    level: 1,
    xp: 0,
    alive: true,
    groupId: null,
    status: {},
    cooldowns: {},
    kills: 0,
  });

  return {
    seed: 4242,
    mode: 'arena',
    playerId: 1,
    time: 120,
    actors,
    groups: [{ id: 1, memberIds: [1, 2] }],
    events: [],
    match: { state: 'live' },
    ...over,
  };
}

/** Evento de abate para o feed. */
export function killEvent(at = 120, killer = 1, victim = 2) {
  return { type: 'kill', at, killer, victim };
}
