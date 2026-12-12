// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { AUDIO_NAMES, createAudio, eventSound } from '../../src/audio/mixer.js';

class FakeParam {
  constructor(value = 0) {
    this.value = value;
    this.events = [];
  }
  setValueAtTime(v) {
    this.value = v;
    this.events.push(['set', v]);
    return this;
  }
  linearRampToValueAtTime(v) {
    this.value = v;
    return this;
  }
  exponentialRampToValueAtTime(v) {
    if (v <= 0) throw new Error('exponentialRamp com 0');
    this.value = v;
    return this;
  }
  cancelScheduledValues() {
    return this;
  }
  setTargetAtTime(v) {
    this.value = v;
    return this;
  }
}

class FakeNode {
  constructor(kind) {
    this.kind = kind;
    this.gain = new FakeParam(1);
    this.frequency = new FakeParam(440);
    this.Q = new FakeParam(1);
    this.threshold = new FakeParam(-20);
    this.knee = new FakeParam(10);
    this.ratio = new FakeParam(4);
    this.attack = new FakeParam(0.003);
    this.release = new FakeParam(0.25);
    this.pan = new FakeParam(0);
    this.buffer = null;
    this.loop = false;
    this.onended = null;
    this.started = false;
    this.stopped = false;
    this.connections = [];
  }
  connect(target) {
    this.connections.push(target);
    return target;
  }
  start() {
    this.started = true;
  }
  stop() {
    this.stopped = true;
  }
  disconnect() {}
}

class FakeCtx {
  constructor() {
    this.sampleRate = 48000;
    this.currentTime = 0;
    this.state = 'suspended';
    this.destination = new FakeNode('destination');
    this.nodes = [];
  }
  make(kind) {
    const n = new FakeNode(kind);
    this.nodes.push(n);
    return n;
  }
  createGain() { return this.make('gain'); }
  createOscillator() { return this.make('osc'); }
  createBufferSource() { return this.make('source'); }
  createBiquadFilter() { return this.make('filter'); }
  createStereoPanner() { return this.make('panner'); }
  createDynamicsCompressor() { return this.make('compressor'); }
  createBuffer(channels, length, rate) {
    const data = new Float32Array(length);
    return { getChannelData: () => data, length, sampleRate: rate, numberOfChannels: channels };
  }
  resume() {
    this.state = 'running';
    return Promise.resolve();
  }
  close() {
    this.state = 'closed';
    return Promise.resolve();
  }
}

describe('createAudio', () => {
  it('não toca nada antes do unlock', () => {
    const ctx = new FakeCtx();
    const audio = createAudio({ context: ctx });
    expect(audio.ready).toBe(false);
    expect(audio.play('impact')).toBe(false);
    expect(ctx.nodes).toHaveLength(0);
  });

  it('unlock cria o grafo uma vez e liga o leito ambiente', async () => {
    const ctx = new FakeCtx();
    const audio = createAudio({ context: ctx });
    await audio.unlock();
    expect(ctx.state).toBe('running');
    expect(audio.ready).toBe(true);
    expect(audio.supported).toBe(true);
    const count = ctx.nodes.length;
    await audio.unlock();
    expect(ctx.nodes.length).toBe(count);
    const sources = ctx.nodes.filter((n) => n.kind === 'source');
    expect(sources.length).toBeGreaterThanOrEqual(1);
    expect(sources.some((s) => s.loop)).toBe(true);
    audio.dispose();
  });

  it('toca os nomes do contrato e ignora desconhecido', async () => {
    const ctx = new FakeCtx();
    const audio = createAudio({ context: ctx });
    await audio.unlock();
    for (const name of ['hit', 'skill:cast', 'skill:impact', 'kill', 'death', 'zone:gas', 'pickup', 'levelup', 'zone:shrink', 'hud', 'match:start']) {
      expect(audio.play(name), name).toBe(true);
    }
    expect(audio.play('nada')).toBe(false);
    expect(audio.play(undefined)).toBe(false);
    audio.dispose();
  });

  it('respeita o limite de vozes simultâneas', async () => {
    const ctx = new FakeCtx();
    const audio = createAudio({ context: ctx });
    await audio.unlock();
    for (let i = 0; i < 30; i += 1) audio.play('impact');
    expect(audio.voices).toBeLessThanOrEqual(12);
    audio.dispose();
  });

  it('volume é clampado e mute zera o master', async () => {
    const ctx = new FakeCtx();
    const audio = createAudio({ context: ctx, volume: 0.5 });
    await audio.unlock();
    expect(audio.volume).toBe(0.5);
    audio.setVolume(2);
    expect(audio.volume).toBe(1);
    audio.setVolume(-3);
    expect(audio.volume).toBe(0);
    audio.setMuted(true);
    expect(audio.play('impact')).toBe(false);
    audio.setMuted(false);
    expect(audio.play('impact')).toBe(true);
    audio.dispose();
  });

  it('panorama e distância usam a posição do sim', async () => {
    const ctx = new FakeCtx();
    const audio = createAudio({ context: ctx });
    await audio.unlock();
    expect(audio.play('hit', { pos: { x: 40, z: 0 }, volume: 0.5 })).toBe(true);
    const panners = ctx.nodes.filter((n) => n.kind === 'panner');
    expect(panners.length).toBeGreaterThan(0);
    expect(Math.abs(panners[0].pan.value)).toBeLessThanOrEqual(1);
    audio.setListener({ x: 0, z: 0 });
    audio.dispose();
  });

  it('dispose para tudo e desliga o play', async () => {
    const ctx = new FakeCtx();
    const audio = createAudio({ context: ctx });
    await audio.unlock();
    audio.play('death');
    audio.dispose();
    expect(audio.ready).toBe(false);
    expect(audio.play('impact')).toBe(false);
    expect(audio.voices).toBe(0);
    expect(ctx.state).toBe('closed');
  });

  it('sem AudioContext no ambiente, unlock não quebra', async () => {
    const audio = createAudio({ AudioContext: null });
    await audio.unlock();
    expect(audio.ready).toBe(false);
    expect(audio.play('impact')).toBe(false);
  });

  it('playEvent mapeia eventos da sim e usa a posição do evento', async () => {
    const ctx = new FakeCtx();
    const audio = createAudio({ context: ctx });
    await audio.unlock();
    expect(audio.playEvent({ type: 'hit', x: 10, z: 3 })).toBe(true);
    expect(audio.playEvent({ type: 'kill', x: 0, z: 0 })).toBe(true);
    expect(audio.playEvent({ type: 'match:start' })).toBe(true);
    expect(audio.playEvent({ type: 'feed', text: 'oi' })).toBe(false);
    expect(audio.playEvent(null)).toBe(false);
    const panners = ctx.nodes.filter((n) => n.kind === 'panner');
    expect(panners.length).toBeGreaterThan(0);
    audio.dispose();
  });

  it('eventSound cobre a lista fechada sem inventar som', () => {
    expect(eventSound('hit')).toBe('impact');
    expect(eventSound('skill:impact')).toBe('impact');
    expect(eventSound('skill:cast')).toBe('cast');
    expect(eventSound('zone:gas')).toBe('gas');
    expect(eventSound('hazard:poison')).toBe('gas');
    expect(eventSound('zone:shrink')).toBe('shrink');
    expect(eventSound('kill')).toBe('kill');
    expect(eventSound('death')).toBe('death');
    expect(eventSound('pickup')).toBe('pickup');
    expect(eventSound('levelup')).toBe('levelup');
    expect(eventSound('match:start')).toBe('stinger');
    expect(eventSound('feed')).toBeNull();
    expect(eventSound('group:join')).toBeNull();
  });

  it('lista de nomes sintetizados cobre os entregáveis', () => {
    for (const name of ['impact', 'death', 'gas', 'pickup', 'levelup', 'cast']) {
      expect(AUDIO_NAMES).toContain(name);
    }
  });

  it('erro em uma voz não derruba a mixagem', async () => {
    const ctx = new FakeCtx();
    const audio = createAudio({ context: ctx });
    await audio.unlock();
    const bad = vi.spyOn(ctx, 'createOscillator').mockImplementation(() => {
      throw new Error('sem oscilador');
    });
    expect(audio.play('levelup')).toBe(false);
    bad.mockRestore();
    expect(audio.play('pickup')).toBe(true);
    audio.dispose();
  });
});
