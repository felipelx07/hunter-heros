/**
 * preview.js — página de prévia da UI (somente dev).
 *
 * Serve para revisar HUD e telas sem o main.js do núcleo (que é escrito em
 * paralelo). Não é importada pelo jogo e não entra no build: abra
 * /src/ui/preview.html#open, #mode, #select, #scoreboard, #pause, #end,
 * #controls ou sem hash para o HUD ao vivo. `#debug` abre o painel.
 */
import { ABILITIES, CLASSES, ROSTER } from '../core/params.js';
import { createDevtools } from '../debug/devtools.js';
import { createHud } from './hud.js';
import { ABILITY_ACCENTS, abilityIcon } from './icons.js';

const state = {
  seed: 2026,
  mode: 'arena',
  playerId: 1,
  time: 742,
  actors: [],
  groups: [{ id: 4, memberIds: [1, 3] }],
  events: [],
  dome: null,
  match: { state: 'live' },
};

const TAU = Math.PI * 2;
ROSTER.forEach((r, i) => {
  const cs = CLASSES[r.class];
  const dead = i % 7 === 5;
  state.actors.push({
    id: r.id,
    kind: 'tribute',
    label: r.name,
    classId: r.class,
    pos: { x: Math.cos((i / 24) * TAU) * (12 + (i % 5) * 5), z: Math.sin((i / 24) * TAU) * (12 + (i % 5) * 5) },
    yaw: 0,
    hp: dead ? 0 : Math.round(cs.hp * (0.35 + ((i * 13) % 60) / 100)),
    maxHp: cs.hp,
    level: 1 + (i % 8),
    xp: (i * 5) % 40,
    alive: !dead,
    groupId: r.id === 1 || r.id === 3 ? 4 : null,
    status: r.id === 1 ? { shield: 2.4 } : {},
    cooldowns: { Q: 0, W: 0, E: 0, R: 0 },
    kills: i % 4,
    kits: r.id === 1 ? 2 : 0,
    weapon: r.id === 1 ? 'Machado Rúnico' : null,
    armor: r.id === 1 ? 0.2 : 0,
  });
});

const player = state.actors[0];
player.cooldowns = { Q: 4.2, W: 0, E: 9.4, R: 41 };
const abilities = ABILITIES[player.classId];
let cooldowns = { ...player.cooldowns };

const hud = createHud(
  { hud: document.getElementById('hud-root'), screen: document.getElementById('screen-root') },
  {
    state: () => state,
    onCommand: (cmd) => {
      if (cmd.kind === 'skill') {
        const total = abilities[cmd.skill]?.cooldown ?? 0;
        cooldowns[cmd.skill] = total;
        hud.flashAbility(cmd.skill, 'ok');
      }
      // eslint-disable-next-line no-console
      console.info('[preview] comando', cmd);
    },
    onScreenAction: (action) => {
      // eslint-disable-next-line no-console
      console.info('[preview] tela', action);
      if (action.type === 'start' || action.type === 'restart') {
        hud.showScreen(null);
        pushEvent({ type: 'match:start', at: state.time });
      }
      if (action.type === 'quit') hud.showScreen('open');
    },
  },
);

// A prévia é o único consumidor de input da página: aqui o teclado do HUD vale.
hud.setKeysEnabled(true);

const devtools = createDevtools({
  scene: { renderer: { info: { render: { calls: 237, triangles: 186400 } } } },
  state: () => state,
  setTimeScale: (n) => {
    timeScale = n;
  },
  onRestart: ({ seed }) => {
    state.seed = seed;
    state.time = 0;
  },
  onFreeCamera: (on) => hud.setKeysEnabled(!on),
  onToggleHud: () => {
    const root = document.getElementById('hud-root');
    root.style.display = root.style.display === 'none' ? '' : 'none';
  },
});

let timeScale = 1;
let last = performance.now();
let eventClock = 0;

// feed já nasce com história, para a leitura de 3 s valer na captura
pushEvent({ type: 'kill', killer: 2, victim: 18, at: state.time - 5 });
pushEvent({ type: 'zone:shrink', phaseNumber: 3, at: state.time - 4 });
pushEvent({ type: 'pickup', actor: 4, item: 'armadura', at: state.time - 3 });
pushEvent({ type: 'levelup', actor: 1, level: 6, at: state.time - 2 });
pushEvent({ type: 'sponsor:drop', item: 'kit médico', actor: 7, at: state.time - 1 });

function pushEvent(ev) {
  state.events.push(ev);
  if (state.events.length > 30) state.events.splice(0, state.events.length - 30);
}

const DEMO_EVENTS = [
  { type: 'kill', killer: 2, victim: 18 },
  { type: 'zone:gas', actor: 9 },
  { type: 'pickup', actor: 4, item: 'armadura' },
  { type: 'levelup', actor: 1, level: 6 },
  { type: 'group:join', actor: 3 },
  { type: 'zone:shrink', phaseNumber: 3 },
  { type: 'kill', killer: 1, victim: 12 },
  { type: 'sponsor:drop', item: 'kit médico', actor: 7 },
];

function tick(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  const step = dt * timeScale;
  if (step > 0) {
    state.time += step;
    eventClock += step;
    for (const key of Object.keys(cooldowns)) {
      cooldowns[key] = Math.max(0, cooldowns[key] - step);
    }
    player.cooldowns = cooldowns;
    player.hp = Math.max(20, Math.min(player.maxHp, player.hp + Math.sin(state.time / 3) * 2));
    for (const a of state.actors) {
      if (!a.alive) continue;
      a.pos.x += Math.cos(a.id + state.time / 4) * step * 0.6;
      a.pos.z += Math.sin(a.id * 2 + state.time / 5) * step * 0.6;
    }
    if (eventClock > 5) {
      eventClock = 0;
      const ev = DEMO_EVENTS[Math.floor(state.time / 5) % DEMO_EVENTS.length];
      pushEvent({ ...ev, at: state.time });
    }
  }
  hud.sync(state, dt);
  devtools.update();
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

// --------------------------------------------------------------- roteamento
const SCREENS = new Set(['open', 'mode', 'select', 'scoreboard', 'pause', 'end', 'controls']);

// galeria de ícones (tarefa 06): as 24 habilidades desenhadas, para revisão e captura
let gallery = null;

function clearGallery() {
  if (gallery) {
    gallery.remove();
    gallery = null;
  }
}

function renderIconGallery() {
  clearGallery();
  const root = document.getElementById('screen-root');
  const section = document.createElement('section');
  section.className = 'screen screen--icons';
  section.dataset.screen = 'icons';

  const scrim = document.createElement('div');
  scrim.className = 'screen__scrim';
  scrim.setAttribute('aria-hidden', 'true');

  const inner = document.createElement('div');
  inner.className = 'screen__inner screen__inner--score';

  const head = document.createElement('header');
  head.className = 'screen__head';
  const titleWrap = document.createElement('div');
  const kicker = document.createElement('p');
  kicker.className = 'screen__kicker';
  kicker.textContent = 'TAREFA 06 · ÍCONES PROCEDURAIS (SVG INLINE)';
  const h2 = document.createElement('h2');
  h2.className = 'screen__title';
  h2.textContent = '24 HABILIDADES, 24 ÍCONES';
  titleWrap.append(kicker, h2);
  const pill = document.createElement('span');
  pill.className = 'screen__pill';
  pill.textContent = 'FORMA = TIPO · COR = CLASSE';
  head.append(titleWrap, pill);

  const grid = document.createElement('div');
  grid.className = 'icon-gallery';
  for (const [classId, table] of Object.entries(ABILITIES)) {
    const card = document.createElement('article');
    card.className = 'icon-lib';
    card.dataset.tint = classId;
    const name = document.createElement('h3');
    name.className = 'icon-lib__name';
    name.textContent = CLASSES[classId].name;
    const slots = document.createElement('div');
    slots.className = 'icon-lib__slots';
    for (const key of ['Q', 'W', 'E', 'R']) {
      const ability = table[key];
      const cell = document.createElement('figure');
      cell.className = 'icon-cell';
      cell.append(abilityIcon(classId, key, ability, { size: 56, title: ability.name }));
      const cap = document.createElement('figcaption');
      cap.className = 'icon-cell__cap';
      const k = document.createElement('b');
      k.textContent = key;
      const n = document.createElement('span');
      n.className = 'icon-cell__name';
      n.textContent = ability.name;
      const t = document.createElement('span');
      t.className = 'icon-cell__type';
      const accents = ABILITY_ACCENTS[classId]?.[key] ?? [];
      t.textContent = accents.length ? `${ability.type} · ${accents.join(' + ')}` : ability.type;
      cap.append(k, n, t);
      cell.append(cap);
      slots.append(cell);
    }
    card.append(name, slots);
    grid.append(card);
  }

  inner.append(head, grid);
  section.append(scrim, inner);
  root.append(section);
  gallery = section;
}

function applyHash() {
  clearGallery();
  const name = (location.hash || '').replace('#', '');
  if (name === 'debug') {
    hud.showScreen(null);
    devtools.toggle(true);
    return;
  }
  if (name === 'icons') {
    hud.showScreen(null);
    renderIconGallery();
    return;
  }
  devtools.toggle(false);
  if (!name) {
    hud.showScreen(null);
    return;
  }
  if (name === 'end') {
    state.actors.forEach((a) => {
      a.alive = a.id === 4;
      a.hp = a.alive ? a.maxHp * 0.4 : 0;
    });
    state.time = 903;
    state.match = { state: 'over', winnerId: 4 };
  }
  if (SCREENS.has(name)) hud.showScreen(name, { mode: 'arena' });
}

window.addEventListener('hashchange', applyHash);
applyHash();

// exposto para a captura de tela e para inspeção manual
window.__preview = { state, hud, devtools, cooldowns };
