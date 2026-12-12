/**
 * main.js — bootstrap e o único requestAnimationFrame do jogo.
 *
 * Ordem por frame (CONTRACTS.md): sim → scene (câmera) → world → views → fog
 * → fx → hud → devtools. A sim roda em passo fixo de LOOP.simStep com no
 * máximo LOOP.maxCatchUpSteps ticks por frame.
 *
 * Os módulos de 03-world e 04-hud podem não existir ainda: entram por import
 * opcional e o jogo segue com a arena provisória. Nada aqui implementa regra
 * de jogo — só liga as peças e traduz input em `command()`.
 */
import {
  createScene, screenToGround, createPlaceholderArena,
} from './render/scene.js';
import { loadAssets } from './render/assets.js';
import { createActorViews } from './render/actorView.js';
import { createWorld } from './render/world.js';
import { createFog } from './render/fog.js';
import { createFx } from './render/fx.js';
import { createHud } from './ui/hud.js';
import { createAudio } from './audio/mixer.js';
import { createDevtools } from './debug/devtools.js';
import { createState, command, playerActor } from './core/gameState.js';
import { step } from './core/sim.js';
import { drainEvents } from './core/events.js';
import { LOOP, MATCH, KEYS, SOCIAL, DOME, VISION } from './core/params.js';

const canvas = document.getElementById('viewport');
const bootEl = document.getElementById('boot');
const bootFill = document.getElementById('boot-fill');
const bootLabel = document.getElementById('boot-label');

function setBoot(frac, label) {
  if (bootFill) bootFill.style.width = `${Math.round(Math.max(0, Math.min(1, frac)) * 100)}%`;
  if (bootLabel && label) bootLabel.textContent = label;
}

async function boot() {
  const params = new URLSearchParams(location.search);
  const seedParam = Number(params.get('seed'));
  const seed = Number.isFinite(seedParam) && seedParam > 0 ? seedParam : 1000;
  const playerClass = params.get('class') || 'vanguarda';
  // `mode` e `player` chegam das telas (abertura → seleção → partida).
  const mode = params.get('mode') === 'sponsor' ? 'sponsor' : 'arena';
  const playerSlotId = params.get('player');

  // Ações que a UI emite e o núcleo não conhece (telas). Elas trocam a URL e
  // recomeçam o boot: start fixa modo/classe/vaga, menu volta, restart sorteia
  // outra seed, volume passa direto para o mixer.
  function screenAction(action) {
    const q = new URLSearchParams(location.search);
    const go = () => location.assign(`${location.pathname}?${q.toString()}`);
    switch (action?.type) {
      case 'start':
        if (action.mode === 'sponsor') {
          q.set('mode', 'sponsor');
          q.delete('player');
        } else {
          q.set('mode', 'arena');
          if (action.classId) q.set('class', action.classId);
          if (action.playerId != null) q.set('player', String(action.playerId));
          else q.delete('player');
        }
        go();
        break;
      case 'restart':
        q.set('seed', String(Math.floor(Math.random() * 900000) + 1000));
        go();
        break;
      case 'menu':
      case 'quit':
        location.assign(location.pathname);
        break;
      case 'volume':
        if (audio && typeof audio.setVolume === 'function') audio.setVolume(action.value);
        break;
      default:
        break;
    }
  }

  const view = createScene(canvas);
  view.resize();
  window.addEventListener('resize', () => view.resize());

  setBoot(0.05, 'carregando modelos');
  const assets = await loadAssets((frac, label) => setBoot(0.05 + frac * 0.8, label));

  const state = createState({ seed, mode, playerClass, playerSlotId });
  const views = createActorViews(view.scene, assets);

  // Módulos dos outros donos. Se um deles falhar, o núcleo segue com a arena
  // provisória e sem o serviço — o boot nunca trava por causa de integração.
  let world = null;
  try {
    world = createWorld(view.scene, assets, { MATCH, DOME, VISION });
  } catch (err) {
    console.warn('[main] world falhou, usando arena provisória:', err.message);
  }
  const placeholder = world ? null : createPlaceholderArena(view.scene);

  let fog = null;
  try {
    if (world) fog = createFog(world, { MATCH, DOME, VISION });
  } catch (err) {
    console.warn('[main] fog falhou:', err.message);
  }

  let fx = null;
  try {
    fx = createFx(view.scene);
  } catch (err) {
    console.warn('[main] fx falhou:', err.message);
  }

  let hud = null;
  try {
    hud = createHud(
      { hud: document.getElementById('hud-root'), screen: document.getElementById('screen-root') },
      { state: () => state, onCommand: (cmd) => command(state, cmd), onScreenAction: screenAction, assets },
    );
  } catch (err) {
    console.warn('[main] hud falhou:', err.message);
  }

  let audio = null;
  try {
    audio = createAudio();
  } catch (err) {
    console.warn('[main] áudio falhou:', err.message);
  }

  let devtools = null;
  try {
    devtools = createDevtools({ scene: view.scene, state: () => state, setTimeScale: (n) => { timeScale = n; } });
  } catch (err) {
    console.warn('[main] devtools falhou:', err.message);
  }

  views.sync(state, 0, view.camera);
  if (import.meta.env?.DEV) {
    // Ponte de diagnóstico para o painel de devtools (04-hud) e para o QA.
    window.__hh = { state, scene: view.scene, camera: view.camera, views, assets };
    // Hook que o inspector do pack threejs-qa-release lê para devolver `renderBudget`.
    // Getter: o valor é sempre o do último frame renderizado, não o do boot.
    const renderInfo = () => {
      const info = view.renderer.info;
      return {
        calls: info.render.calls,
        triangles: info.render.triangles,
        geometries: info.memory.geometries,
        textures: info.memory.textures,
        programs: info.programs?.length ?? 0,
      };
    };
    window.__hh.diagnostics = renderInfo;
    window.__THREE_GAME_DIAGNOSTICS__ = {
      get renderer() { return renderInfo(); },
      get state() { return { mode: state.mode ?? null, time: state.time ?? 0, alive: state.actors?.filter((a) => a.alive).length ?? 0 }; },
    };
  }
  setBoot(1, 'pronto');
  setTimeout(() => {
    if (bootEl) bootEl.style.display = 'none';
  }, 350);

  // -------------------------------------------------------------------------
  // Input: mouse do jogo (docs/18)
  // -------------------------------------------------------------------------
  const ndc = { x: 0, y: 0 };
  const aim = { x: 0, z: 0 };
  let dragging = false;
  let lastPointer = { x: 0, y: 0 };
  let lastSocialAt = -Infinity;
  let socialTargetId = null;
  let paused = false;
  let timeScale = 1;

  // Primeira visita (URL sem modo/vaga/start): abre na abertura, com a arena
  // já renderizada atrás do menu e a simulação parada. As telas trocam a URL,
  // então "start" volta por aqui com os parâmetros e a partida começa.
  const veioDaAbertura = !params.has('mode') && !params.has('player') && !params.has('start');
  if (hud && veioDaAbertura) {
    hud.show('open');
    paused = true;
  }

  function updateAim(clientX, clientY) {
    ndc.x = (clientX / window.innerWidth) * 2 - 1;
    ndc.y = -(clientY / window.innerHeight) * 2 + 1;
    const p = screenToGround(view.camera, ndc);
    if (p) {
      aim.x = p.x;
      aim.z = p.z;
    }
    return p;
  }

  /** Tributo mais próximo do ponto mirado, dentro do raio de seleção. */
  function actorUnderAim() {
    let best = null;
    let bestD = MATCH.clickSelectRadius;
    for (const a of state.actors) {
      if (!a.alive || a.kind !== 'tribute') continue;
      if (a.id === state.playerId) continue;
      const d = Math.hypot(a.pos.x - aim.x, a.pos.z - aim.z);
      if (d <= bestD) {
        bestD = d;
        best = a;
      }
    }
    return best;
  }

  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  canvas.addEventListener('wheel', (e) => {
    view.cameraRig.zoom(e.deltaY);
  }, { passive: true });

  canvas.addEventListener('mousedown', (e) => {
    updateAim(e.clientX, e.clientY);
    if (e.button === 1) {
      e.preventDefault();
      dragging = true;
      lastPointer = { x: e.clientX, y: e.clientY };
      view.cameraRig.setDragging(true);
      return;
    }
    if (e.button === 0) {
      // Botão esquerdo só seleciona para a câmera (como docs/18 reserva o direito).
      const target = actorUnderAim();
      if (target) view.cameraRig.setTarget(target.id);
      return;
    }
    if (e.button !== 2) return;
    e.preventDefault();
    const target = actorUnderAim();
    if (target) {
      command(state, { kind: 'attack', targetId: target.id });
    } else {
      command(state, { kind: 'move', to: { x: aim.x, z: aim.z } });
    }
  });

  window.addEventListener('mouseup', (e) => {
    if (e.button === 1) {
      dragging = false;
      view.cameraRig.setDragging(false);
    }
  });

  window.addEventListener('mousemove', (e) => {
    if (dragging) {
      view.cameraRig.orbit(e.clientX - lastPointer.x, e.clientY - lastPointer.y);
      lastPointer = { x: e.clientX, y: e.clientY };
    }
    updateAim(e.clientX, e.clientY);
  });

  window.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    if (e.code === KEYS.pause) {
      paused = !paused;
      return;
    }
    if (e.code === KEYS.stop) {
      command(state, { kind: 'stop' });
      return;
    }
    if (e.code === KEYS.medkit) {
      command(state, { kind: 'medkit' });
      return;
    }
    if (e.code === KEYS.social) {
      const target = actorUnderAim();
      const now = performance.now();
      const doubleTap = now - lastSocialAt <= SOCIAL.doubleTapMs;
      if (doubleTap && socialTargetId != null) {
        // Duplo toque em F sai do grupo (docs/08).
        command(state, { kind: 'social' });
        socialTargetId = null;
        lastSocialAt = -Infinity;
      } else if (target && target.id !== state.playerId) {
        socialTargetId = target.id;
        lastSocialAt = now;
        command(state, { kind: 'social', targetId: target.id });
      }
      return;
    }
    const abilityIndex = KEYS.abilities.indexOf(e.code);
    if (abilityIndex >= 0) {
      const key = ['Q', 'W', 'E', 'R'][abilityIndex];
      command(state, { kind: 'skill', key, at: { x: aim.x, z: aim.z } });
    }
  });

  // -------------------------------------------------------------------------
  // Gancho de QA: permite ao harness (browser/CDP) mirar e acionar teclas sem
  // depender de ponteiro real. Só em DEV; não altera regra de jogo.
  // -------------------------------------------------------------------------
  if (import.meta.env?.DEV && window.__hh) {
    window.__hh.qa = {
      aim: () => ({ ...aim }),
      setAim: (x, z) => {
        aim.x = x;
        aim.z = z;
        return { ...aim };
      },
      actorUnderAim,
      press: (code) => {
        window.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true }));
        return code;
      },
      player: () => state.actors.find((a) => a.id === state.playerId) ?? null,
    };
  }

  // -------------------------------------------------------------------------
  // Loop
  // -------------------------------------------------------------------------
  let lastFrame = performance.now();
  let accumulator = 0;
  let fogAccumulator = 0;

  function frame(now) {
    requestAnimationFrame(frame);
    const raw = Math.min(LOOP.maxDeltaSeconds, (now - lastFrame) / 1000 || 0);
    lastFrame = now;

    if (!paused && !state.result) {
      accumulator += raw * timeScale;
      let steps = 0;
      while (accumulator >= LOOP.simStep && steps < LOOP.maxCatchUpSteps) {
        step(state, LOOP.simStep);
        accumulator -= LOOP.simStep;
        steps++;
      }
      if (steps === LOOP.maxCatchUpSteps) accumulator = 0;
    }

    // Eventos: consumidos uma vez por frame, na ordem em que a sim os gerou.
    const events = drainEvents(state);
    for (const ev of events) {
      views.playEvent(ev);
      if (ev.type === 'skill:cast' && fx) fx.ring({ x: ev.x, z: ev.z }, 1.2, 0x7dd3fc);
    }

    // Ordem contratual do frame.
    view.cameraRig.update(state, raw);
    if (world) world.update(state, raw);
    views.sync(state, raw, view.camera);

    fogAccumulator += raw;
    if (fog && fogAccumulator >= 1 / LOOP.fogUpdateHz) {
      fogAccumulator = 0;
      fog.update(state, raw);
    }
    if (fx) fx.update(raw);
    if (hud) hud.sync(state, raw);
    if (devtools) devtools.update();
    view.render();
  }

  window.addEventListener('beforeunload', () => {
    views.dispose();
    if (world) world.dispose?.();
    if (fog) fog.dispose?.();
    if (fx) fx.dispose?.();
    if (hud) hud.destroy?.();
    if (audio) audio.dispose?.();
    if (devtools) devtools.destroy?.();
    if (placeholder) placeholder.dispose();
    view.dispose();
  });

  // alvo inicial da câmera: o tributo do jogador
  const player = playerActor(state);
  if (player) view.cameraRig.setTarget(player.id);

  requestAnimationFrame(frame);
}

boot().catch((err) => {
  console.error(err);
  setBoot(1, `falhou: ${err.message}`);
  if (bootLabel) bootLabel.textContent = `falhou ao iniciar: ${err.message}`;
});
