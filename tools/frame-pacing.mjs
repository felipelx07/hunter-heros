#!/usr/bin/env node
/**
 * frame-pacing.mjs — caça o frame que custa o dobro (tarefa 07).
 *
 * O `__hhPerf.sample(8000)` diz *quanto* o p95 cai; não diz *de quem* é a culpa.
 * Este tool mede a distribuição de frames com um rAF próprio (independente do
 * sampler do jogo) e roda a MESMA medição em variantes que desligam um suspeito
 * por vez — mais um perfil de CPU (`Profiler.start/stop`) para atribuir o custo
 * por função. Tudo por CDP, em 1920×1080, com a simulação RODANDO (o
 * `art-shot.mjs` congela a sim, e sim congelada esconde hitch periódico).
 *
 * Uso:
 *   node tools/frame-pacing.mjs --url "http://localhost:5173/?seed=1000" \
 *        --phases baseline,noMap,noHud,lod,profile --ms 6000 --warmup 12000 \
 *        --json ../harness/reports/07-pacing.json
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const getArg = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};

const url = getArg('--url', 'http://localhost:5173/?seed=1000');
const ms = Number(getArg('--ms', 6000));
const warmup = Number(getArg('--warmup', 12000));
const phases = String(getArg('--phases', 'baseline,noMap,noHud,lod')).split(',').map((s) => s.trim()).filter(Boolean);
const outJson = resolve(getArg('--json', join(here, '..', '..', 'harness', 'reports', '07-pacing.json')));
const chrome = getArg('--chrome', 'C:/Program Files/Google/Chrome/Application/chrome.exe');
const port = Number(getArg('--port', 9600 + Math.floor(Math.random() * 200)));
const width = 1920;
const height = 1080;
const profile = getArg('--profile', join(process.env.LOCALAPPDATA ?? here, 'Temp', `hh-pacing-${port}`));
// `--uncapped`: tira o vsync do Chrome. Sem isso o frame time é quantizado em 16,7/33,4 ms
// e não se vê o custo real — só se ele passou ou não do limite. Serve para ABLAR (onde
// estão os ms), não para o número oficial, que é sempre com vsync.
const uncapped = args.includes('--uncapped');

if (!existsSync(chrome)) {
  console.error(`Chrome não encontrado em ${chrome}`);
  process.exit(2);
}
const sleep = (t) => new Promise((r) => setTimeout(r, t));

const child = spawn(chrome, [
  '--headless=new',
  `--remote-debugging-port=${port}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-extensions',
  '--hide-scrollbars',
  '--disable-gpu-sandbox',
  '--enable-unsafe-swiftshader',
  `--window-size=${width},${height}`,
  `--user-data-dir=${profile}`,
  ...(uncapped ? ['--disable-frame-rate-limit', '--disable-gpu-vsync', '--disable-features=CalculateNativeWinOcclusion'] : []),
  'about:blank',
], { stdio: 'ignore' });

async function cdpTarget() {
  for (let i = 0; i < 80; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    } catch { /* ainda subindo */ }
    await sleep(250);
  }
  throw new Error('CDP não respondeu');
}

// ---------------------------------------------------------------- variantes
// Cada variante mexe só no que o jogo expõe em tempo de execução (sem tocar
// código): o objetivo é isolar um suspeito, não consertar.
const VARIANTS = {
  // descarte: a primeira fase medida de cada sessão é sistematicamente mais lenta
  // (compilação de programas/termal). Nunca reporte a primeira — use `warm` antes.
  warm: { apply: 'true', restore: 'true', note: 'fase de descarte (não reportada)' },
  // linha de base: jogo como está
  baseline: { apply: 'true', note: 'jogo como está' },
  // minimapa: para de redesenhar (o desenho é canvas 2D a 10 Hz)
  noMap: {
    apply: `(() => {
      window.__hhMapProbe = window.__hhMapProbe || {};
      const c = document.querySelector('.minimap__canvas');
      if (!c) return 'sem canvas';
      if (!window.__hhMapProbe.patched) {
        const proto = Object.getPrototypeOf(c.getContext('2d'));
        const names = ['clearRect','fillRect','beginPath','arc','fill','stroke','moveTo','lineTo','closePath','setLineDash','fillText','createRadialGradient','setTransform','strokeRect'];
        window.__hhMapProbe.orig = {};
        for (const n of names) {
          window.__hhMapProbe.orig[n] = proto[n];
          proto[n] = function () {};
        }
        // gradient stub precisa devolver algo com addColorStop
        proto.createRadialGradient = function () { return { addColorStop() {} }; };
        window.__hhMapProbe.patched = true;
      }
      return 'minimapa mudo';
    })()`,
    restore: `(() => {
      const p = window.__hhMapProbe;
      if (!p?.patched) return 'nada a restaurar';
      const proto = Object.getPrototypeOf(document.querySelector('.minimap__canvas').getContext('2d'));
      for (const [n, fn] of Object.entries(p.orig)) proto[n] = fn;
      p.patched = false;
      return 'minimapa restaurado';
    })()`,
  },
  // HUD inteiro fora do layout (sem tirar o sync do JS)
  noHud: {
    apply: `(() => { const r = document.getElementById('hud-root'); if (!r) return 'sem hud'; r.dataset.prevStyle = r.getAttribute('style') || ''; r.style.display = 'none'; return 'hud display:none'; })()`,
    restore: `(() => { const r = document.getElementById('hud-root'); if (!r) return; r.style.display = ''; })()`,
    note: 'HUD display:none (sync do JS continua rodando)',
  },
  // ablação do render (não é hipótese de pacing: é para saber onde estão os ms)
  noShadow: {
    apply: `(() => { const r = window.__hhRender?.renderer; if (!r) return 'sem renderer'; r.shadowMap.enabled = false; return 'shadowMap off'; })()`,
    restore: `(() => { const r = window.__hhRender?.renderer; if (r) r.shadowMap.enabled = true; })()`,
    note: 'ablacão: shadow map desligado (custo do passe)',
  },
  noFoliage: {
    apply: `(() => { const o = window.__hh?.scene?.getObjectByName('hh-foliage-cards'); if (!o) return 'sem folhagem'; o.visible = false; return 'folhagem oculta'; })()`,
    restore: `(() => { const o = window.__hh?.scene?.getObjectByName('hh-foliage-cards'); if (o) o.visible = true; })()`,
    note: 'ablacão: cartões de folhagem ocultos (alpha test)',
  },
  shadow1024: {
    apply: `(() => {
      const sun = window.__hhRender?.scene?.children?.find((o) => o.isDirectionalLight);
      if (!sun) return 'sem sol';
      sun.shadow.mapSize.set(1024, 1024);
      if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
      return 'shadow ' + sun.shadow.mapSize.x;
    })()`,
    restore: `(() => {
      const sun = window.__hhRender?.scene?.children?.find((o) => o.isDirectionalLight);
      if (!sun) return;
      sun.shadow.mapSize.set(1536, 1536);
      if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
    })()`,
    note: 'ablacão: shadow map 1024² (fill do passe de sombra)',
  },
  shadow1280: {
    apply: `(() => {
      const sun = window.__hhRender?.scene?.children?.find((o) => o.isDirectionalLight);
      if (!sun) return 'sem sol';
      sun.shadow.mapSize.set(1280, 1280);
      if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
      return 'shadow ' + sun.shadow.mapSize.x;
    })()`,
    restore: `(() => {
      const sun = window.__hhRender?.scene?.children?.find((o) => o.isDirectionalLight);
      if (!sun) return;
      sun.shadow.mapSize.set(1536, 1536);
      if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
    })()`,
    note: 'ablacão: shadow map 1280² (meio-termo)',
  },
  noGround: {
    apply: `(() => { const o = window.__hh?.scene?.getObjectByName('hh-ground'); if (!o) return 'sem chão'; o.visible = false; return 'chão oculto'; })()`,
    restore: `(() => { const o = window.__hh?.scene?.getObjectByName('hh-ground'); if (o) o.visible = true; })()`,
    note: 'ablacão: chão oculto (shader procedural + textura em tela cheia)',
  },
  noWater: {
    apply: `(() => { const o = window.__hh?.scene?.getObjectByName('hh-water'); if (!o) return 'sem água'; o.visible = false; return 'água oculta'; })()`,
    restore: `(() => { const o = window.__hh?.scene?.getObjectByName('hh-water'); if (o) o.visible = true; })()`,
    note: 'ablacão: água oculta',
  },
  noSky: {
    apply: `(() => { const o = window.__hh?.scene?.getObjectByName('hh-sky'); if (!o) return 'sem céu'; o.visible = false; return 'céu oculto'; })()`,
    restore: `(() => { const o = window.__hh?.scene?.getObjectByName('hh-sky'); if (o) o.visible = true; })()`,
    note: 'ablacão: céu oculto (domo de 340 m)',
  },
  // LOD: congela a classificação por distância trocando a câmera de lugar? Não dá.
  // Em vez disso, mede com o sampler contínuo do próprio jogo desligado, para
  // provar se o medidor é parte do custo.
  lod: {
    apply: `(() => {
      // congela a simulação (o mundo para de reclassificar LOD/animar):
      window.__hhDebug?.setTimeScale?.(0);
      return 'sim congelada';
    })()`,
    restore: '(() => { window.__hhDebug?.setTimeScale?.(1); return "sim retomada"; })()',
    note: 'simulação congelada (controle: sem LOD, sem animação, sem minimapa novo)',
  },
};

let ws;
const results = [];

try {
  ws = new WebSocket(await cdpTarget());
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  });
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  const send = (method, params = {}) => new Promise((res) => {
    const mid = ++id;
    pending.set(mid, res);
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
  const evaluate = async (expression, awaitPromise = false) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 400));
    return r.result?.result?.value;
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Profiler.enable');
  await send('Performance.enable');
  const getMetrics = async () => {
    const r = await send('Performance.getMetrics');
    const out = {};
    for (const m of r.result?.metrics ?? []) out[m.name] = m.value;
    return out;
  };
  const diffMetrics = (a, b) => {
    const keys = ['TaskDuration', 'ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration', 'LayoutCount', 'RecalcStyleCount', 'JSHeapUsedSize', 'Nodes', 'Frames'];
    const out = {};
    for (const k of keys) {
      if (a?.[k] == null || b?.[k] == null) continue;
      const d = b[k] - a[k];
      out[k] = k.endsWith('Duration') ? Math.round(d * 10000) / 10 : Math.round(d * 10) / 10; // ms com 1 decimal (segundos → ms; contagens cruas)
    }
    return out;
  };
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
  await send('Page.navigate', { url });
  await send('Page.bringToFront').catch(() => {});

  let ready = false;
  for (let i = 0; i < 160; i++) {
    await sleep(250);
    try { ready = await evaluate('typeof window.__hhPerf?.snapshot === "function"'); } catch { ready = false; }
    if (ready) break;
  }
  if (!ready) throw new Error('jogo não carregou (__hhPerf ausente)');

  // aquece e mantém o sampler contínuo ligado (é o que o painel F3 faz)
  await evaluate('window.__hhPerf.setContinuous?.(true)');
  // `--timescale N`: acelera a partida para medir em outro ponto do jogo (meio da
  // partida tem cúpula menor, mais fx e mais combate que o t=12 s do aceite).
  const timeScale = Number(getArg('--timescale', 1));
  if (timeScale !== 1) await evaluate(`window.__hhDebug?.setTimeScale?.(${timeScale})`);
  await sleep(warmup);

  // gravador de frames independente: rAF próprio, guarda cada dt.
  // `jit` = performance.now() - ts no meu callback: como o loop do jogo registrou o
  // rAF dele antes do meu, isso é o trabalho de main thread do tick. Separar
  // hitch-de-CPU de hitch-de-GPU/vsync é o que evita consertar o lado errado.
  const installRecorder = `(() => {
    if (window.__hhRec?.stop) window.__hhRec.stop();
    const rec = { t: [], jit: [], cost: [], started: performance.now() };
    let last = performance.now();
    let raf = 0;
    const tick = (ts) => {
      const dt = ts - last; last = ts;
      if (dt > 0 && dt < 2000) {
        rec.t.push(Math.round(dt * 100) / 100);
        rec.jit.push(Math.round((performance.now() - ts) * 100) / 100);
        const c = window.__hhCost;
        rec.cost.push(c ? [Math.round(c.render * 100) / 100, Math.round(c.sync * 100) / 100] : [0, 0]);
        if (c) { c.render = 0; c.sync = 0; }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    rec.stop = () => cancelAnimationFrame(raf);
    window.__hhRec = rec;
    return true;
  })()`;

  // custo por subsistema: envolve renderer.render e views.sync (os dois pontos que
  // o `__hh` expõe) sem alterar comportamento.
  const installCost = `(() => {
    const cost = window.__hhCost = { render: 0, sync: 0, patched: true };
    const r = window.__hhRender?.renderer;
    if (r && !r.__wrapped) {
      const orig = r.render.bind(r);
      r.render = (s, c) => { const t0 = performance.now(); const out = orig(s, c); cost.render += performance.now() - t0; return out; };
      r.__wrapped = true;
    }
    const v = window.__hh?.views;
    if (v && !v.__wrapped) {
      const origS = v.sync;
      v.sync = (...a) => { const t0 = performance.now(); const out = origS(...a); cost.sync += performance.now() - t0; return out; };
      v.__wrapped = true;
    }
    return true;
  })()`;

  const summarize = (rec, label, meta) => {
    const frames = rec.t ?? [];
    const jit = rec.jit ?? [];
    const cost = rec.cost ?? [];
    const n = frames.length;
    if (!n) return { label, frames: 0 };
    const sorted = frames.slice().sort((a, b) => a - b);
    const pct = (p) => sorted[Math.min(n - 1, Math.max(0, Math.ceil((p / 100) * n) - 1))];
    const avg = frames.reduce((s, v) => s + v, 0) / n;
    const mean = (arr) => (arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : 0);
    // hitch = frame que custa >= 1,5× a mediana e passa de 22 ms (perdeu o vsync)
    const med = pct(50);
    const idx = frames.map((t, i) => [i, t]).filter(([, t]) => t > Math.max(22, med * 1.5));
    const hitchIdx = new Set(idx.map(([i]) => i));
    const normalJit = jit.filter((_, i) => !hitchIdx.has(i));
    const hitchJit = jit.filter((_, i) => hitchIdx.has(i));
    const normalCost = cost.filter((_, i) => !hitchIdx.has(i));
    const hitchCost = cost.filter((_, i) => hitchIdx.has(i));
    const col = (rows, c) => (rows.length ? mean(rows.map((r) => r[c] ?? 0)) : 0);
    // espaçamento entre hitches, em frames (a periodicidade aponta o suspeito)
    const gaps = [];
    for (let i = 1; i < idx.length; i += 1) gaps.push(idx[i][0] - idx[i - 1][0]);
    const gapHist = {};
    for (const g of gaps) {
      const bucket = g <= 3 ? String(g) : g <= 6 ? '4-6' : g <= 12 ? '7-12' : g <= 30 ? '13-30' : '30+';
      gapHist[bucket] = (gapHist[bucket] ?? 0) + 1;
    }
    return {
      label,
      frames: n,
      avgMs: Math.round(avg * 100) / 100,
      fpsAvg: Math.round((1000 / avg) * 10) / 10,
      p50: Math.round(med * 100) / 100,
      p95Ms: Math.round(pct(95) * 100) / 100,
      fpsP95: Math.round((1000 / pct(95)) * 10) / 10,
      p99Ms: Math.round(pct(99) * 100) / 100,
      maxMs: Math.round(sorted[n - 1] * 100) / 100,
      hitchCount: idx.length,
      hitchShare: Math.round((idx.length / n) * 1000) / 10,
      hitchGapHist: gapHist,
      hitchMsAvg: idx.length ? Math.round(mean(idx.map(([, t]) => t)) * 100) / 100 : 0,
      // atribuição: se o jit dos frames ruins é igual ao dos bons, o gargalo é
      // fora da main thread (GPU/compositor/vsync); se é maior, é JS.
      jitNormalMs: Math.round(mean(normalJit) * 100) / 100,
      jitHitchMs: Math.round(mean(hitchJit) * 100) / 100,
      renderNormalMs: Math.round(col(normalCost, 0) * 100) / 100,
      renderHitchMs: Math.round(col(hitchCost, 0) * 100) / 100,
      syncNormalMs: Math.round(col(normalCost, 1) * 100) / 100,
      syncHitchMs: Math.round(col(hitchCost, 1) * 100) / 100,
      meta: meta ?? null,
    };
  };

  // perfil de CPU: atribui o custo por função (self time)
  const runProfile = async (durationMs) => {
    await send('Profiler.setSamplingInterval', { interval: 200 });
    await send('Profiler.start');
    await sleep(durationMs);
    const { result } = await send('Profiler.stop');
    const prof = result.profile;
    if (!prof) return null;
    const byId = new Map(prof.nodes.map((n) => [n.id, n]));
    const self = new Map();
    const total = prof.samples.length || 1;
    for (const s of prof.samples) {
      const n = byId.get(s);
      if (!n) continue;
      const cf = n.callFrame;
      const key = `${cf.functionName || '(anon)'} @ ${(cf.url || '').split('/').slice(-1)[0]}:${cf.lineNumber}`;
      self.set(key, (self.get(key) ?? 0) + 1);
    }
    const rows = [...self.entries()]
      .map(([k, v]) => ({ fn: k, pct: Math.round((v / total) * 1000) / 10 }))
      .sort((a, b) => b.pct - a.pct)
      .slice(0, 25);
    return { samples: prof.samples.length, rows };
  };

  for (const phase of phases) {
    if (phase === 'profile') {
      const prof = await runProfile(ms);
      results.push({ phase: 'profile', profile: prof });
      console.error(`profile: ${prof?.samples ?? 0} amostras`);
      continue;
    }
    const variant = VARIANTS[phase];
    if (!variant) { console.error(`fase desconhecida: ${phase}`); continue; }
    const applied = await evaluate(variant.apply);
    if (variant.apply !== 'true') await sleep(600); // deixa a mudança assentar
    await evaluate(installCost);
    await evaluate(installRecorder);
    const before = await evaluate('JSON.stringify(window.__hhHud?.stats?.() ?? {})');
    const m0 = await getMetrics();
    const snapPromise = evaluate(`window.__hhPerf.sample(${ms}).then(r => JSON.stringify(r))`, true);
    await sleep(ms + 900);
    const m1 = await getMetrics();
    const rec = JSON.parse(await evaluate(
      'JSON.stringify({ t: window.__hhRec?.t ?? [], jit: window.__hhRec?.jit ?? [], cost: window.__hhRec?.cost ?? [] })',
    ));
    const after = await evaluate('JSON.stringify(window.__hhHud?.stats?.() ?? {})');
    const snap = await snapPromise;
    const row = summarize(rec, phase, {
      applied: String(applied).slice(0, 120),
      note: variant.note,
      perf: diffMetrics(m0, m1),
      hudBefore: JSON.parse(before),
      hudAfter: JSON.parse(after),
      sampler: JSON.parse(snap ?? '{}'),
    });
    await evaluate('window.__hhRec?.stop?.()');
    if (variant.restore) await evaluate(variant.restore);
    if (phase === 'lod') await evaluate('window.__hhDebug?.setTimeScale?.(1)');
    results.push({ phase, ...row });
    console.error(`${phase.padEnd(9)} fpsAvg=${row.fpsAvg} p95=${row.fpsP95} hitches=${row.hitchCount}/${row.frames} (${row.hitchShare}%) gaps=${JSON.stringify(row.hitchGapHist)}`);
  }

  const report = {
    url, width, height, ms, warmup,
    at: new Date().toISOString(),
    phases: results,
  };
  mkdirSync(dirname(outJson), { recursive: true });
  writeFileSync(outJson, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  console.log(`relatório: ${outJson}`);
} catch (err) {
  console.error('frame-pacing falhou:', err.message);
  process.exitCode = 1;
} finally {
  try { child.kill(); } catch { /* já morreu */ }
  try { ws?.close(); } catch { /* ignore */ }
}
