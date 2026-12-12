/**
 * params.js — fonte única de verdade numérica.
 *
 * Todo número de gameplay vem daqui. Ordem de precedência quando houver dúvida:
 *   docs/13-numeros-de-playtest.md  (protótipo, calibrado)
 *   docs/18-delta-v2.md             (v2: terceira pessoa, QWER, 6 classes)
 *   docs/03, 06, 07, 09, 10         (regras por sistema)
 *
 * Nada aqui importa three nem toca no DOM: este módulo roda em Node (testes e
 * simulação headless) e no browser.
 */

export const MATCH = Object.freeze({
  tributes: 24,
  slotsPerClass: 4,
  classes: 6,
  arenaRadius: 60,          // m, hexágono
  corridorRadius: 2.5,      // Cornucópia: não andável
  spawnRingRadius: 46,      // m
  gongSeconds: 6,
  limitSeconds: 1560,       // rede de segurança (docs/03)
  targetSeconds: 1506,      // mediana de 30 partidas no protótipo
  tributeRadius: 0.78,      // m, uso em colisão de corpos
  bodySeparation: 0.9,      // m, distância mínima entre dois corpos
  pickupRadius: 1,
  clickSelectRadius: 1.6,
});

export const DOME = Object.freeze({
  startRadius: 60,
  phases: Object.freeze([
    { wait: 300, shrink: 60, radius: 0.80, gas: 2 },
    { wait: 240, shrink: 60, radius: 0.62, gas: 3 },
    { wait: 240, shrink: 60, radius: 0.45, gas: 5 },
    { wait: 210, shrink: 60, radius: 0.28, gas: 8 },
    { wait: 150, shrink: 60, radius: 0.12, gas: 12 },
    { wait: 30, shrink: 30, radius: 0.00, gas: 20 },
  ]),
  maxCenterDrift: 0.5,      // fração da diferença de raio por fase
  gasTickSeconds: 1,
});

/** Efeito de cada ponto de atributo (docs/04). */
export const ATTRIBUTES = Object.freeze({
  FOR: { hp: 8, damage: 0.12 },
  AGI: { speed: 0.05, cooldown: 0.04, cooldownFloor: 0.5 },
  PER: { vision: 1.2 },
  CAR: { sponsorshipWeight: true },
  budget: 12,
  scale: [1, 5],
  keyMin: 3,
  levelCap: 12,
  growthCap: 3,
  absoluteCap: 8,
});

export const CLASSES = Object.freeze({
  vanguarda: {
    id: 'vanguarda', name: 'Vanguarda', key: 'FOR',
    hp: 120, speed: 4.2, damage: 10, range: 1.8, cooldown: 0.9, vision: 9.0,
    silhouette: 'escudo',
  },
  cacadora: {
    id: 'cacadora', name: 'Caçadora', key: 'AGI',
    hp: 90, speed: 4.8, damage: 8, range: 7.0, cooldown: 1.0, vision: 11.0,
    silhouette: 'arco',
  },
  batedor: {
    id: 'batedor', name: 'Batedor', key: 'PER',
    hp: 95, speed: 4.6, damage: 7, range: 5.0, cooldown: 0.8, vision: 12.0,
    silhouette: 'drone',
  },
  arcanista: {
    id: 'arcanista', name: 'Arcanista', key: 'CAR',
    hp: 85, speed: 4.3, damage: 7, range: 6.0, cooldown: 1.1, vision: 10.0,
    silhouette: 'manto',
  },
  lanceiro: {
    id: 'lanceiro', name: 'Lanceiro', key: 'FOR',
    hp: 105, speed: 4.4, damage: 9, range: 2.6, cooldown: 0.95, vision: 9.5,
    silhouette: 'lanca',
  },
  assassino: {
    id: 'assassino', name: 'Assassino', key: 'AGI',
    hp: 80, speed: 5.0, damage: 9, range: 1.6, cooldown: 0.7, vision: 10.0,
    silhouette: 'adagas',
  },
});

/**
 * 24 habilidades: 6 classes × Q/W/E/R.
 * type: dash | self | projectile | line | area | ground | trap | aura
 * aim:  cursor | self | target
 */
export const ABILITIES = Object.freeze({
  vanguarda: {
    Q: { name: 'Investida', type: 'dash', aim: 'cursor', range: 7, radius: 1.2, damage: 18, stun: 1.0, cooldown: 9 },
    W: { name: 'Escudo', type: 'self', aim: 'self', shield: 35, duration: 4, cooldown: 14 },
    E: { name: 'Ímpeto', type: 'self', aim: 'self', speedBonus: 0.3, damageReduction: 0.2, duration: 3, cooldown: 16 },
    R: { name: 'Terremoto', type: 'area', aim: 'cursor', range: 0, radius: 4, damage: 45, stun: 1.2, delay: 0.4, cooldown: 60 },
  },
  cacadora: {
    Q: { name: 'Disparo', type: 'projectile', aim: 'cursor', range: 14, speed: 34, damage: 22, cooldown: 6 },
    W: { name: 'Salto', type: 'dash', aim: 'cursor', range: 7, cooldown: 10 },
    E: { name: 'Armadilha', type: 'trap', aim: 'cursor', range: 8, radius: 1.4, rootSeconds: 1, slow: 0.4, slowSeconds: 2, cooldown: 14 },
    R: { name: 'Chuva de Flechas', type: 'area', aim: 'cursor', range: 12, radius: 6, damagePerSecond: 12, duration: 3, delay: 0.5, cooldown: 55 },
  },
  batedor: {
    Q: { name: 'Revelar', type: 'ground', aim: 'cursor', range: 18, radius: 7, duration: 5, cooldown: 15 },
    W: { name: 'Camuflagem', type: 'self', aim: 'self', invisible: 6, cooldown: 18 },
    E: { name: 'Rastreio', type: 'ground', aim: 'self', range: 25, duration: 8, cooldown: 12 },
    R: { name: 'Olho do Predador', type: 'aura', aim: 'self', radius: 40, duration: 5, speedBonus: 0.15, cooldown: 70 },
  },
  arcanista: {
    Q: { name: 'Explosão', type: 'area', aim: 'cursor', range: 12, radius: 3, damage: 30, delay: 1, cooldown: 10 },
    W: { name: 'Cura', type: 'area', aim: 'self', radius: 6, heal: 30, cooldown: 14 },
    E: { name: 'Véu de Névoa', type: 'ground', aim: 'cursor', range: 8, radius: 4, blocksVision: true, duration: 4, cooldown: 18 },
    R: { name: 'Tempestade Arcana', type: 'area', aim: 'cursor', range: 10, radius: 5, damagePerSecond: 20, duration: 3, channel: true, cooldown: 65 },
  },
  lanceiro: {
    Q: { name: 'Estocada', type: 'line', aim: 'cursor', range: 4.5, width: 0.8, damage: 20, cooldown: 8 },
    W: { name: 'Postura', type: 'self', aim: 'self', damageReduction: 0.5, counterDamage: 15, duration: 2, cooldown: 12 },
    E: { name: 'Arremesso', type: 'projectile', aim: 'cursor', range: 10, speed: 28, damage: 18, slow: 0.3, slowSeconds: 2, cooldown: 10 },
    R: { name: 'Lançada', type: 'line', aim: 'cursor', range: 12, width: 1.0, damage: 45, executeBelow: 0.2, cooldown: 60 },
  },
  assassino: {
    Q: { name: 'Adaga', type: 'self', aim: 'self', damage: 18, range: 1.6, cooldown: 0.7 },
    W: { name: 'Salto nas Sombras', type: 'dash', aim: 'target', range: 10, damage: 15, cooldown: 12 },
    E: { name: 'Fumaça', type: 'self', aim: 'self', radius: 3, invisible: 1.5, slow: 0.3, slowSeconds: 1.5, cooldown: 16 },
    R: { name: 'Execução', type: 'self', aim: 'self', damage: 30, executeBelow: 0.35, executeDamage: 60, range: 1.6, cooldown: 70 },
  },
});

/** Roster fixo: 24 nomes de docs/04 redistribuídos (docs/18). */
export const ROSTER = Object.freeze([
  { id: 1, name: 'Brasa', class: 'vanguarda', short: 'VAN' },
  { id: 2, name: 'Lira', class: 'cacadora', short: 'CAC' },
  { id: 3, name: 'Tito', class: 'batedor', short: 'BAT' },
  { id: 4, name: 'Iara', class: 'arcanista', short: 'ARC' },
  { id: 5, name: 'Doran', class: 'lanceiro', short: 'LAN' },
  { id: 6, name: 'Selva', class: 'assassino', short: 'ASS' },
  { id: 7, name: 'Nico', class: 'vanguarda', short: 'VAN' },
  { id: 8, name: 'Odete', class: 'cacadora', short: 'CAC' },
  { id: 9, name: 'Rurik', class: 'batedor', short: 'BAT' },
  { id: 10, name: 'Maia', class: 'arcanista', short: 'ARC' },
  { id: 11, name: 'Joca', class: 'lanceiro', short: 'LAN' },
  { id: 12, name: 'Vesna', class: 'assassino', short: 'ASS' },
  { id: 13, name: 'Bento', class: 'vanguarda', short: 'VAN' },
  { id: 14, name: 'Kaya', class: 'cacadora', short: 'CAC' },
  { id: 15, name: 'Ravi', class: 'batedor', short: 'BAT' },
  { id: 16, name: 'Zuri', class: 'arcanista', short: 'ARC' },
  { id: 17, name: 'Tavo', class: 'lanceiro', short: 'LAN' },
  { id: 18, name: 'Ilsa', class: 'assassino', short: 'ASS' },
  { id: 19, name: 'Davi', class: 'vanguarda', short: 'VAN' },
  { id: 20, name: 'Nara', class: 'cacadora', short: 'CAC' },
  { id: 21, name: 'Ulisses', class: 'batedor', short: 'BAT' },
  { id: 22, name: 'Pita', class: 'arcanista', short: 'ARC' },
  { id: 23, name: 'Caio', class: 'lanceiro', short: 'LAN' },
  { id: 24, name: 'Aurora', class: 'assassino', short: 'ASS' },
]);

export const PROGRESSION = Object.freeze({
  xpTribute: 3,
  xpFauna: Object.freeze({ wolf: 1, lizard: 2, tiger: 2, bear: 3, dragon: 20 }),
  curveBase: 4,
  curveGrowth: 1.15,
  maxLevel: 12,
  totalXpToMax: 97,
});

/** Fauna: docs/07. Campos [TBD] no documento ficam null até calibração. */
export const FAUNA = Object.freeze({
  wolf: { name: 'Lobo mutt', count: 2, hp: 45, damage: 5, xp: 1, tris: 19406, perception: null, chase: null, patrol: null, territory: null, telegraph: null, range: null, cooldown: null },
  lizard: { name: 'Lagarto mutt', count: 2, hp: 60, damage: 6, xp: 2, tris: 19736, perception: null, chase: null, patrol: null, territory: null, telegraph: null, range: null, cooldown: null },
  tiger: { name: 'Tigre', count: 3, hp: 70, damage: 7, xp: 2, tris: 19182, perception: 11, chase: 5.6, patrol: 2.2, territory: 16, telegraph: 0.35, range: 1.4, cooldown: 1.1 },
  bear: { name: 'Urso', count: 2, hp: 110, damage: 10, xp: 3, tris: 19706, perception: 9, chase: 4.4, patrol: 1.7, territory: 18, telegraph: 0.55, range: 1.6, cooldown: 1.8 },
  dragon: { name: 'Dragão', count: 1, hp: 600, damage: 30, xp: 20, tris: 19744, perception: null, chase: null, patrol: null, territory: null, telegraph: null, range: null, cooldown: null },
  respawnSeconds: 90,
  territoryLeash: 1.6,
});

export const HAZARD = Object.freeze({
  plants: 6,
  triggerRadius: 1.3,
  slow: 0.4,
  slowSeconds: 3,
  damagePercent: 0.12,
  damageSeconds: 8,
  respawnSeconds: 120,
});

export const SUPPLIES = Object.freeze({
  initialItems: 28,
  cornucopiaItems: 10,
  fieldItems: 18,
  cornucopiaRing: Object.freeze([3.5, 7]), // docs/09: itens da Cornucópia entre 3,5 e 7 m do centro
  pickupRadius: 1,
  medkit: { heal: 35, max: 3, key: '1' },
  weapon: { damage: 4, maxBonus: 12 },
  armor: { reduction: 0.10, max: 0.35 },
  roll: { medkit: 0.45, weapon: 0.30, armor: 0.25 },
});

export const SPONSORSHIP = Object.freeze({
  startFavor: 10,
  favorPerSecond: 1,
  supplyCost: 15,
  supplyDropDelay: 3,
  trapCost: 20,
  trapDamage: 15,
  trapSlow: 0.5,
  trapSlowSeconds: 3,
  trapRadius: 1.2,
  trapArmSeconds: 1,
  rumorCost: 10,
  rumorSeconds: 20,
  virtualSponsorInterval: 30,
});

export const SOCIAL = Object.freeze({
  groupSize: 3,
  inviteRange: 10,
  inviteSeconds: 10,
  doubleTapMs: 350,
  truceSeconds: 10,
});

export const VISION = Object.freeze({
  fogUnexploredAlpha: 0.92,
  fogExploredAlpha: 0.20,
  fogHz: 10,
  bushHideBeyond: 3,
  camouflageHideBeyond: 2,
  revealDuration: 5,
});

/** Câmera em terceira pessoa (docs/18). */
export const CAMERA = Object.freeze({
  distance: 10,
  distanceRange: [7, 14],
  height: 4,
  pitchDeg: 35,
  pitchRange: [25, 55],
  fov: 55,
  near: 0.1,
  far: 400,
  followLerp: 10,        // por segundo
  lookAhead: 1.5,        // m na direção do movimento
  zoomStep: 0.06,
});

/** Simulação e render desacoplados: sim em passo fixo, render livre. */
export const LOOP = Object.freeze({
  simStep: 1 / 20,
  maxCatchUpSteps: 5,
  fogUpdateHz: 10,
  maxDeltaSeconds: 0.25,
});

/** Teclas: docs/18. */
export const KEYS = Object.freeze({
  move: 'MouseRight',
  attack: 'MouseRight',
  stop: 'KeyS',
  medkit: 'Digit1',
  social: 'KeyF',
  scoreboard: 'Tab',
  pause: 'Escape',
  abilities: ['KeyQ', 'KeyW', 'KeyE', 'KeyR'],
});

/**
 * Orçamentos de arte/performance (docs/12).
 * Decisão 0028: não existe teto de triângulos. Piso de 20k por prop/vegetação/animal;
 * campeão em LODs de distância. Triângulo é medido e reportado, nunca usado como limite.
 */
export const BUDGET = Object.freeze({
  resolution: [1920, 1080],
  targetFps: 60,
  minFps: 30,
  drawCalls: 500,
  textureMax: 2048,
  minObjectTris: 20000,
});

/** Clips que o pipeline precisa entregar por personagem. */
export const CLIPS = Object.freeze(['Idle', 'Walk', 'Run', 'Attack', 'Hit', 'Death']);

/**
 * Passada dos clipes: velocidade que o clipe implica a 1× de timeScale, medida em
 * `harness/reports/12-champions.md` (seção "Contato do pé") e conferida por
 * `tests/render/champions.test.js`. O runtime usa `timeScale = velocidade do ator /
 * velocidade implicada`. Run = 3,16 m/s a 1× significa 1,33–1,58× nas velocidades de jogo
 * (4,2–5,0 m/s) — é a faixa em que a passada lê natural. Walk a 0,45 m/s só serve para
 * marcha lenta/apresentação.
 */
export const GAIT = Object.freeze({
  walk: 0.45,          // m/s implicado pelo Walk a 1× (0,444–0,463 nas 6 classes)
  run: 3.16,           // m/s implicado pelo Run a 1× (UAL escalada: Jog_Fwd_Loop)
  runThreshold: 2.2,   // acima disso o clipe é Run
  minScale: 0.5,
  maxScale: 2.2,
});

/**
 * Faixa visual do trailer, além do hexágono jogável (docs/10: "mata visual, não jogável").
 * Não é número de gameplay: a sim trata tudo além de MATCH.arenaRadius como intransponível.
 */
export const ARENA = Object.freeze({
  trailerRadius: 120,
});

/**
 * Personalidade e ritmo de decisão da IA.
 * Portado do protótipo onde indicado; o resto é a mesma leitura de docs/03, 07 e 08,
 * que descrevem a intenção ("foge", "revida", "caça") sem dar o número.
 * Todos são multiplicadores/limiares de decisão: não criam dano, recarga nem alcance novos.
 */
export const AI = Object.freeze({
  thinkMin: 0.7,            // protótipo 2592: aiTimer = 0.7 + rnd*0.55
  thinkMax: 1.25,
  pathBudgetPerTick: 6,     // protótipo 2493: seis A* por tick, no máximo
  healBelow: 0.48,          // protótipo 2725: usa kit médico abaixo de 48% da vida
  fleeBelow: 0.25,          // protótipo 2783: foge abaixo de 25%
  kiteBelow: 6.0,           // protótipo 2773: ranged recua quando o inimigo chega a 6 m
  huntChance: 0.35,         // docs/07 "chance proporcional à cobiça"; cobiça fica em [0,1]
  huntBelow: 0.6,           // docs/07: só caça fauna com vida >= 60%
  seekSupplyChance: 0.4,    // docs/09: itens valem desvio, mas não toda hora
  groupChance: 0.5,         // docs/08: aceita conforme carisma/sociabilidade
  betrayChance: 0.25,       // docs/08: trai "conforme personalidade"
  aggression: 0.65,         // fração do raio de visão em que a IA aceita entrar em combate
  engageHpAdvantage: 0.25,  // docs/07/08: "medo" e "revida" — só entra em luta com vantagem de vida
  disengageBelow: 0.6,      // abaixo disto a IA evita combate e recua
  forcedEngageRadius: 8,    // cúpula abaixo deste raio: não há mais para onde fugir, todos lutam
  gasMargin: 6,             // metros de recuo da parede da cúpula (implementação; docs não dão valor)
  exploreRadius: 12,        // protótipo 2798: primeiro patrulhamento perto do spawn
});

/**
 * Regeneração passiva de vida.
 * O protótipo regenera 0.45 + FOR*0.25 por segundo (linha 2546) e é isso que
 * sustenta o ritmo de 25 min; docs/13 não lista o valor, então fica registrado
 * como pendência de calibração no relatório da tarefa 01.
 */
export const REGEN = Object.freeze({
  hpBase: 0.45,
  hpPerFOR: 0.25,
});

export default {
  MATCH, DOME, ATTRIBUTES, CLASSES, ABILITIES, ROSTER, PROGRESSION, FAUNA,
  HAZARD, SUPPLIES, SPONSORSHIP, SOCIAL, VISION, CAMERA, LOOP, KEYS, BUDGET, CLIPS,
  ARENA, AI, REGEN,
};
