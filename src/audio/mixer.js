/**
 * mixer.js — áudio 100% sintetizado em Web Audio, sem arquivo externo.
 *
 * Contrato (CONTRACTS.md): createAudio() -> { play, setVolume, unlock, dispose }
 *
 * Regras:
 *   - Nada toca antes de `unlock()` (chamado no gesto do usuário).
 *   - Três buses: `hud` (cliques de interface), `sfx` (mundo) e `ambience`.
 *   - Limite de vozes simultâneas; a voz mais antiga cede lugar.
 *   - Sem import de three: posição entra como {x, z} do sim.
 *
 * Os sons são sintetizados na hora (oscilador + ruído filtrado + envelope),
 * justamente porque a direção de áudio ainda é [TBD] em docs/12: trocar por
 * samples depois é substituir as funções de `VOICES`, não a mixagem.
 */
import { MATCH } from '../core/params.js';

const MAX_VOICES = 12;
const AMBIENCE_GAIN = 0.22;

/** Envelope percussivo: ataque curto, decaimento exponencial. */
function env(ctx, gainNode, t0, attack, decay, peak) {
  const g = gainNode.gain;
  g.cancelScheduledValues(t0);
  g.setValueAtTime(0.0001, t0);
  g.linearRampToValueAtTime(peak, t0 + attack);
  g.exponentialRampToValueAtTime(0.0001, t0 + attack + decay);
}

function panOf(ctx, node, x) {
  if (typeof ctx.createStereoPanner !== 'function') return node;
  const panner = ctx.createStereoPanner();
  panner.pan.value = Math.max(-1, Math.min(1, x / (MATCH.arenaRadius * 0.7)));
  node.connect(panner);
  return panner;
}

function distanceGain(pos, listener) {
  if (!pos || !listener) return 1;
  const dx = (pos.x ?? 0) - (listener.x ?? 0);
  const dz = (pos.z ?? 0) - (listener.z ?? 1);
  const d = Math.hypot(dx, dz);
  return Math.max(0.25, Math.min(1, 1 - d / (MATCH.arenaRadius * 1.6)));
}

/**
 * @param {{
 *   context?: any,
 *   AudioContext?: any,
 *   volume?: number,
 *   ambience?: boolean,
 * }} [options] injeção usada nos testes; em produção, tudo omitido.
 */
export function createAudio(options = {}) {
  const Ctor = options.AudioContext ?? globalThis.AudioContext ?? globalThis.webkitAudioContext ?? null;
  const volumeStart = Number.isFinite(options.volume) ? options.volume : 0.75;

  let ctx = null;
  let master = null;
  let comp = null;
  let noiseBuffer = null;
  let buses = null;
  let volume = volumeStart;
  let muted = false;
  let ready = false;
  let disposed = false;
  let unlocked = false;
  let ambience = null;
  let listener = { x: 0, z: 0 };
  const voices = [];
  let seq = 0;

  function makeNoise() {
    if (!ctx.createBuffer) return null;
    const length = Math.max(1, Math.floor((ctx.sampleRate ?? 44100) * 0.5));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate ?? 44100);
    const data = typeof buffer.getChannelData === 'function' ? buffer.getChannelData(0) : null;
    if (data) for (let i = 0; i < data.length; i += 1) data[i] = Math.random() * 2 - 1;
    return buffer;
  }

  function node(tag) {
    return ctx[tag] ? ctx[tag]() : null;
  }

  function connect(nodeIn, target) {
    if (!nodeIn || !target) return null;
    if (typeof nodeIn.connect === 'function') nodeIn.connect(target);
    return nodeIn;
  }

  function buildGraph() {
    master = node('createGain');
    comp = node('createDynamicsCompressor');
    if (comp) {
      const p = comp;
      if (p.threshold) p.threshold.value = -20;
      if (p.knee) p.knee.value = 14;
      if (p.ratio) p.ratio.value = 6;
      if (p.attack) p.attack.value = 0.003;
      if (p.release) p.release.value = 0.25;
    }
    if (master) master.gain.value = muted ? 0 : volume;
    if (master && comp) {
      connect(master, comp);
      connect(comp, ctx.destination);
    } else if (master) {
      connect(master, ctx.destination);
    }
    buses = {
      hud: node('createGain'),
      sfx: node('createGain'),
      ambience: node('createGain'),
    };
    if (buses.hud) buses.hud.gain.value = 0.55;
    if (buses.sfx) buses.sfx.gain.value = 0.95;
    if (buses.ambience) buses.ambience.gain.value = AMBIENCE_GAIN;
    for (const key of Object.keys(buses)) connect(buses[key], master);
    noiseBuffer = makeNoise();
  }

  function track(source, gain) {
    const voice = { id: (seq += 1), source, gain, started: ctx.currentTime ?? 0 };
    voices.push(voice);
    if (voices.length > MAX_VOICES) {
      const oldest = voices.shift();
      stopVoice(oldest, 0.05);
    }
    if (source && 'onended' in source) {
      source.onended = () => {
        const i = voices.indexOf(voice);
        if (i >= 0) voices.splice(i, 1);
      };
    }
    return voice;
  }

  function stopVoice(voice, fade = 0.03) {
    if (!voice?.source) return;
    try {
      if (voice.gain?.gain && ctx?.currentTime != null) {
        voice.gain.gain.cancelScheduledValues(ctx.currentTime);
        voice.gain.gain.setTargetAtTime(0.0001, ctx.currentTime, fade);
      }
      voice.source.stop((ctx?.currentTime ?? 0) + fade + 0.02);
    } catch {
      /* fonte já parada */
    }
  }

  function tone({ type = 'sine', freq, to, gain = 0.2, attack = 0.005, decay = 0.18, bus = 'sfx', pan = 0 }) {
    if (!ctx) return null;
    const t0 = ctx.currentTime ?? 0;
    const osc = node('createOscillator');
    const g = node('createGain');
    if (!osc || !g) return null;
    osc.type = type;
    if (osc.frequency) {
      osc.frequency.setValueAtTime(freq, t0);
      if (to) osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), t0 + attack + decay);
    }
    env(ctx, g, t0, attack, decay, gain);
    connect(osc, g);
    let tail = g;
    if (pan) tail = panOf(ctx, g, pan * MATCH.arenaRadius * 0.7);
    connect(tail, buses?.[bus] ?? master);
    track(osc, g);
    osc.start(t0);
    osc.stop(t0 + attack + decay + 0.05);
    return osc;
  }

  function noise({ duration = 0.2, freq = 1200, q = 0.9, gain = 0.3, type = 'bandpass', bus = 'sfx', pan = 0, sweep = null }) {
    if (!ctx || !noiseBuffer) return null;
    const t0 = ctx.currentTime ?? 0;
    const src = node('createBufferSource');
    const filter = node('createBiquadFilter');
    const g = node('createGain');
    if (!src || !filter || !g) return null;
    src.buffer = noiseBuffer;
    src.loop = true;
    filter.type = type;
    filter.frequency.setValueAtTime(freq, t0);
    if (sweep) filter.frequency.exponentialRampToValueAtTime(Math.max(40, sweep), t0 + duration);
    if (filter.Q) filter.Q.value = q;
    env(ctx, g, t0, Math.min(0.02, duration / 6), duration, gain);
    connect(src, filter);
    connect(filter, g);
    let tail = g;
    if (pan) tail = panOf(ctx, g, pan * MATCH.arenaRadius * 0.7);
    connect(tail, buses?.[bus] ?? master);
    track(src, g);
    src.start(t0);
    src.stop(t0 + duration + 0.05);
    return src;
  }

  const VOICES_FN = {
    impact(pan, vol) {
      noise({ duration: 0.12, freq: 1900, q: 1.1, gain: 0.28 * vol, pan });
      tone({ type: 'sine', freq: 140, to: 52, gain: 0.32 * vol, decay: 0.14, pan });
    },
    kill(pan, vol) {
      tone({ type: 'sawtooth', freq: 200, to: 60, gain: 0.22 * vol, decay: 0.4, pan });
      noise({ duration: 0.35, freq: 900, sweep: 220, gain: 0.18 * vol, pan });
    },
    death(pan, vol) {
      tone({ type: 'triangle', freq: 240, to: 48, gain: 0.26 * vol, decay: 0.7, pan });
      noise({ duration: 0.6, freq: 520, type: 'lowpass', gain: 0.16 * vol, pan });
    },
    cast(pan, vol) {
      tone({ type: 'sawtooth', freq: 260, to: 780, gain: 0.12 * vol, attack: 0.01, decay: 0.16, pan, bus: 'sfx' });
      tone({ type: 'triangle', freq: 880, to: 990, gain: 0.08 * vol, decay: 0.12, pan });
    },
    gas(pan, vol) {
      noise({ duration: 1.4, freq: 340, q: 0.7, gain: 0.14 * vol, pan, bus: 'sfx', sweep: 180 });
    },
    pickup(pan, vol) {
      tone({ type: 'triangle', freq: 740, gain: 0.16 * vol, decay: 0.07, pan, bus: 'hud' });
      const t = (ctx?.currentTime ?? 0) + 0.06;
      const osc = node('createOscillator');
      const g = node('createGain');
      if (osc && g) {
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(1180, t);
        env(ctx, g, t, 0.004, 0.1, 0.14 * vol);
        connect(osc, g);
        connect(g, buses?.hud ?? master);
        track(osc, g);
        osc.start(t);
        osc.stop(t + 0.16);
      }
    },
    levelup(pan, vol) {
      const notes = [523.25, 659.25, 783.99, 1046.5];
      const base = (ctx?.currentTime ?? 0);
      notes.forEach((freq, i) => {
        const t = base + i * 0.075;
        const osc = node('createOscillator');
        const g = node('createGain');
        if (!osc || !g) return;
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, t);
        env(ctx, g, t, 0.005, 0.16, 0.12 * vol);
        connect(osc, g);
        connect(g, buses?.hud ?? master);
        track(osc, g);
        osc.start(t);
        osc.stop(t + 0.22);
      });
    },
    shrink(pan, vol) {
      tone({ type: 'sine', freq: 70, to: 38, gain: 0.3 * vol, attack: 0.2, decay: 0.9, pan, bus: 'sfx' });
      noise({ duration: 1.1, freq: 220, type: 'lowpass', gain: 0.2 * vol, pan, sweep: 90 });
    },
    ui(pan, vol) {
      tone({ type: 'square', freq: 1250, gain: 0.05 * vol, decay: 0.035, bus: 'hud' });
      noise({ duration: 0.03, freq: 3200, q: 2, gain: 0.04 * vol, bus: 'hud' });
    },
    heal(pan, vol) {
      tone({ type: 'sine', freq: 440, to: 660, gain: 0.12 * vol, attack: 0.02, decay: 0.28, pan });
    },
    stinger(pan, vol) {
      [130.81, 196, 261.63].forEach((freq, i) => {
        const t = (ctx?.currentTime ?? 0) + i * 0.04;
        const osc = node('createOscillator');
        const g = node('createGain');
        if (!osc || !g) return;
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(freq, t);
        env(ctx, g, t, 0.02, 0.7, 0.1 * vol);
        connect(osc, g);
        connect(g, buses?.sfx ?? master);
        track(osc, g);
        osc.start(t);
        osc.stop(t + 0.8);
      });
    },
  };

  const ALIASES = {
    hit: 'impact',
    'skill:impact': 'impact',
    'skill:cast': 'cast',
    ability: 'cast',
    'zone:gas': 'gas',
    'zone:shrink': 'shrink',
    'hazard:poison': 'gas',
    pickup: 'pickup',
    'item:pickup': 'pickup',
    levelup: 'levelup',
    death: 'death',
    kill: 'kill',
    hud: 'ui',
    click: 'ui',
    'match:start': 'stinger',
    'match:end': 'stinger',
    heal: 'heal',
  };

  function startAmbience() {
    if (!ctx || ambience || options.ambience === false) return;
    const t0 = ctx.currentTime ?? 0;
    const drone = node('createGain');
    const wind = node('createGain');
    if (!drone || !wind) return;
    drone.gain.value = 0.5;
    wind.gain.value = 0.3;
    const oscA = node('createOscillator');
    const oscB = node('createOscillator');
    if (oscA && oscB) {
      oscA.type = 'sine';
      oscA.frequency.value = 55;
      oscB.type = 'sine';
      oscB.frequency.value = 82.5;
      connect(oscA, drone);
      connect(oscB, drone);
      oscA.start(t0);
      oscB.start(t0);
    }
    if (noiseBuffer) {
      const src = node('createBufferSource');
      const filter = node('createBiquadFilter');
      if (src && filter) {
        src.buffer = noiseBuffer;
        src.loop = true;
        filter.type = 'lowpass';
        filter.frequency.value = 420;
        connect(src, filter);
        connect(filter, wind);
        src.start(t0);
        ambience = { nodes: [oscA, oscB, src], gains: [drone, wind] };
      }
    }
    connect(drone, buses?.ambience ?? master);
    connect(wind, buses?.ambience ?? master);
    // respiração lenta do vento
    const lfo = node('createOscillator');
    const lfoGain = node('createGain');
    if (lfo && lfoGain && wind.gain) {
      lfo.frequency.value = 0.07;
      lfoGain.gain.value = 0.12;
      connect(lfo, lfoGain);
      connect(lfoGain, wind.gain);
      lfo.start(t0);
      if (ambience) ambience.nodes.push(lfo);
    }
  }

  async function unlock() {
    if (disposed) return;
    if (unlocked && ready) return;
    unlocked = true;
    try {
      if (!ctx) {
        if (options.context) ctx = options.context;
        else if (Ctor) ctx = new Ctor({ latencyHint: 'interactive' });
        else return;
        if (ctx && typeof ctx.resume === 'function' && ctx.state === 'suspended') await resumeWithTimeout(ctx);
        buildGraph();
        startAmbience();
      } else if (typeof ctx.resume === 'function' && ctx.state === 'suspended') {
        await resumeWithTimeout(ctx);
      }
      ready = !!ctx;
    } catch (error) {
      ready = false;
      if (typeof console !== 'undefined') console.warn('[audio] unlock falhou:', error?.message ?? error);
    }
  }

  /**
   * Alguns navegadores só liberam o contexto no gesto; fora do gesto a promise
   * de resume pode ficar pendente para sempre. Não travamos o boot por isso.
   */
  function resumeWithTimeout(context) {
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      setTimeout(finish, 700);
      try {
        const p = context.resume();
        if (p && typeof p.then === 'function') p.then(finish, finish);
        else finish();
      } catch {
        finish();
      }
    });
  }

  function play(name, opts = {}) {
    if (disposed || !ready || !ctx || muted) return false;
    const key = ALIASES[name] ?? name;
    const fn = VOICES_FN[key];
    if (!fn) return false;
    const x = opts.pos?.x ?? listener.x;
    const vol = Math.max(0, Math.min(1, (opts.volume ?? 1) * distanceGain(opts.pos, listener)));
    try {
      fn(x, vol);
      return true;
    } catch (error) {
      return false;
    }
  }

  function setVolume(value) {
    volume = Math.max(0, Math.min(1, Number(value) || 0));
    if (master?.gain) master.gain.setTargetAtTime(muted ? 0 : volume, ctx?.currentTime ?? 0, 0.02);
  }

  function setMuted(on) {
    muted = !!on;
    if (master?.gain) master.gain.setTargetAtTime(muted ? 0 : volume, ctx?.currentTime ?? 0, 0.02);
  }

  function setListener(pos) {
    if (pos) listener = { x: Number(pos.x) || 0, z: Number(pos.z) || 0 };
  }

  function dispose() {
    disposed = true;
    ready = false;
    for (const voice of voices.splice(0)) stopVoice(voice, 0.01);
    if (ambience) {
      for (const n of ambience.nodes) {
        try {
          n?.stop?.(ctx?.currentTime ?? 0);
        } catch {
          /* já parado */
        }
      }
      ambience = null;
    }
    try {
      ctx?.close?.();
    } catch {
      /* contexto já fechado */
    }
    ctx = null;
    buses = null;
  }

  return {
    play,
    setVolume,
    unlock,
    dispose,
    // extras de integração
    setMuted,
    setListener,
    /**
     * Toca o som de um SimEvent (main drena `state.events` antes do HUD, então
     * esta é a forma natural de ligar áudio aos eventos).
     */
    playEvent(ev) {
      if (!ev || typeof ev !== 'object') return false;
      const name = eventSound(ev.type);
      if (!name) return false;
      const pos = Number.isFinite(ev.x) && Number.isFinite(ev.z) ? { x: ev.x, z: ev.z } : undefined;
      return play(name, { pos });
    },
    get volume() {
      return volume;
    },
    get ready() {
      return ready;
    },
    get voices() {
      return voices.length;
    },
    get supported() {
      return !!(Ctor || options.context);
    },
  };
}

/** Mapeia tipo de evento da sim para um som do mixer (null = silencioso). */
export function eventSound(type) {
  switch (type) {
    case 'hit':
    case 'skill:impact':
      return 'impact';
    case 'skill:cast':
      return 'cast';
    case 'kill':
      return 'kill';
    case 'death':
      return 'death';
    case 'pickup':
      return 'pickup';
    case 'levelup':
      return 'levelup';
    case 'zone:gas':
    case 'hazard:poison':
      return 'gas';
    case 'zone:shrink':
      return 'shrink';
    case 'sponsor:drop':
      return 'pickup';
    case 'match:start':
    case 'match:end':
      return 'stinger';
    default:
      return null;
  }
}

export const AUDIO_NAMES = Object.freeze(Object.keys({
  impact: 1, kill: 1, death: 1, cast: 1, gas: 1, pickup: 1, levelup: 1, shrink: 1, ui: 1, heal: 1, stinger: 1,
}));

export default createAudio;
