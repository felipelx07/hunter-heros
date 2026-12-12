#!/usr/bin/env node
/**
 * art-shot.mjs — captura 1920×1080 + medição de `window.__hhPerf.snapshot()` via CDP.
 *
 * Existe porque a tarefa 05 precisa comparar antes/depois com o MESMO enquadramento:
 * o script abre o jogo, espera o mesmo t, congela a sim (`__hhDebug.setTimeScale(0)`),
 * lê o snapshot e tira a foto. Sem `npm run dev` de pé, não roda.
 *
 * Uso:
 *   node tools/art-shot.mjs --url "http://127.0.0.1:5199/?seed=1000" \
 *        --out ../../harness/reports/05-depois.png --json ../../harness/reports/05-depois.json \
 *        [--wait 9000] [--chrome "C:/Program Files/Google/Chrome/Application/chrome.exe"]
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

const url = getArg('--url', 'http://127.0.0.1:5199/?seed=1000');
const outPng = resolve(getArg('--out', join(here, '..', 'shot.png')));
const outJson = resolve(getArg('--json', join(here, '..', 'shot.json')));
const waitMs = Number(getArg('--wait', 9000));
const chrome = getArg('--chrome', 'C:/Program Files/Google/Chrome/Application/chrome.exe');
const port = Number(getArg('--port', 9444 + Math.floor(Math.random() * 200)));
const width = Number(getArg('--width', 1920));
const height = Number(getArg('--height', 1080));
const profile = getArg('--profile', join(process.env.LOCALAPPDATA ?? here, 'Temp', `hh-art-shot-${port}`));

if (!existsSync(chrome)) {
  console.error(`Chrome não encontrado em ${chrome}. Passe --chrome "<caminho>".`);
  process.exit(2);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
  'about:blank',
], { stdio: 'ignore' });

async function cdpTarget() {
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    } catch { /* ainda subindo */ }
    await sleep(250);
  }
  throw new Error('CDP não respondeu');
}

let ws;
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

  // Erros de shader/console: sem isso um material quebrado só aparece como tela preta.
  const logs = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.method === 'Runtime.consoleAPICalled' && ['error', 'warning', 'log'].includes(msg.params?.type)) {
      logs.push(`${msg.params.type}: ${(msg.params.args ?? []).map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 400)}`);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      logs.push(`exception: ${msg.params?.exceptionDetails?.text ?? ''} ${msg.params?.exceptionDetails?.exception?.description ?? ''}`.slice(0, 400));
    }
  });

  const evaluate = async (expression, awaitPromise = false) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 500));
    return r.result?.result?.value;
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });

  // espera o jogo subir (assets + primeiro frame)
  let ready = false;
  for (let i = 0; i < 120; i++) {
    await sleep(250);
    try {
      ready = await evaluate('typeof window.__hhPerf?.snapshot === "function"');
    } catch { ready = false; }
    if (ready) break;
  }
  if (!ready) throw new Error('window.__hhPerf.snapshot não apareceu (jogo não carregou)');

  // `snapshot()` só devolve números enquanto o amostrador roda (o painel F3 liga o
  // modo contínuo). Sem isso ele devolve 0 — ligamos explicitamente.
  await evaluate('window.__hhPerf.setContinuous?.(true)');

  // Espera a partida andar. Se o dev server recarregar no meio (HMR/dep nova), o
  // `performance.now()` volta a zero — nesse caso espera de novo, senão a captura sai
  // de um instante diferente da outra.
  for (let round = 0; round < 3; round++) {
    await sleep(waitMs);
    const t = await evaluate('performance.now()');
    if (t > waitMs) break;
  }

  // enquadramento idêntico entre capturas: congela a simulação antes de medir/fotografar
  await evaluate('window.__hhDebug?.setTimeScale?.(0)');

  // HMR/reload do dev server pode zerar o amostrador: rearma e espera amostras reais
  let snap = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    await evaluate('window.__hhPerf?.setContinuous?.(true)');
    await sleep(1200);
    snap = await evaluate('JSON.stringify(window.__hhPerf?.snapshot?.() ?? { frames: 0 })');
    if (JSON.parse(snap).frames > 30) break;
  }

  const diag = await evaluate(`JSON.stringify((() => {
    const out = { snap: null, actors: null, buckets: {}, shadowCasters: 0, visibleTris: 0 };
    out.snap = window.__hhPerf?.snapshot?.() ?? null;
    const hh = window.__hh;
    if (hh?.state?.actors) {
      const tributes = hh.state.actors.filter((a) => a.kind === 'tribute' && a.alive).length;
      const fauna = hh.state.actors.filter((a) => a.kind === 'fauna' && a.alive).length;
      out.actors = { tributes, fauna };
    }
    const scene = hh?.scene;
    if (!scene) return out;
    const cam = hh?.camera;
    if (cam && hh.views) {
      // distribuição de atores por distância da câmera — decide os limiares de LOD
      const rows = [];
      for (const [id, v] of hh.views.views ?? hh.views) {
        let tris = 0;
        v.root.traverse((o) => {
          if (!(o.isMesh || o.isSkinnedMesh)) return;
          const g = o.geometry;
          if (!g?.attributes?.position) return;
          if (!o.visible) return;
          tris += (g.index ? g.index.count : g.attributes.position.count) / 3;
        });
        rows.push({
          kind: v.kind,
          d: Math.round(cam.position.distanceTo(v.root.position) * 10) / 10,
          tris: Math.round(tris),
        });
      }
      rows.sort((a, b) => a.d - b.d);
      out.actorRows = rows;
      out.actorTrisByThreshold = [15, 25, 35, 45, 60, 90].map((t) => ({
        t,
        actors: rows.filter((r) => r.d <= t).length,
        tris: rows.filter((r) => r.d <= t).reduce((s, r) => s + r.tris, 0),
      }));
    }
    const buckets = {};
    scene.traverse((o) => {
      if (!(o.isMesh || o.isSkinnedMesh || o.isInstancedMesh)) return;
      const g = o.geometry;
      if (!g || !g.attributes || !g.attributes.position) return;
      const tris = Math.round(((g.index ? g.index.count : g.attributes.position.count) / 3));
      const n = o.isInstancedMesh ? o.count : 1;
      const key = (o.name || o.type).replace(/[0-9]+/g, '#').slice(0, 40);
      const b = buckets[key] ?? (buckets[key] = { objs: 0, tris: 0, cast: 0, visible: 0 });
      b.objs += 1;
      b.cast += o.castShadow ? 1 : 0;
      if (o.visible) { b.visible += 1; b.tris += tris * n; out.visibleTris += tris * n; }
      if (o.castShadow && o.visible) out.shadowCasters += tris * n;
    });
    const top = Object.entries(buckets).sort((a, b) => b[1].tris - a[1].tris).slice(0, 22);
    out.buckets = Object.fromEntries(top);
    return out;
  })())`);

  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  const base64 = shot.result?.data ?? shot.data;
  mkdirSync(dirname(outPng), { recursive: true });
  writeFileSync(outPng, Buffer.from(base64, 'base64'));

  const report = { url, width, height, at: new Date().toISOString(), snapshot: JSON.parse(snap), diag: JSON.parse(diag) };
  mkdirSync(dirname(outJson), { recursive: true });
  writeFileSync(outJson, JSON.stringify(report, null, 2));

  console.log(JSON.stringify({ png: outPng, json: outJson, snapshot: report.snapshot, actors: report.diag.actors, visibleTrisScene: report.diag.visibleTris, shadowCastersTris: report.diag.shadowCasters, consoleErrors: logs.slice(0, 20) }, null, 2));
  console.log('buckets:');
  for (const [k, v] of Object.entries(report.diag.buckets)) console.log(`  ${k.padEnd(42)} objs=${String(v.objs).padStart(4)} tris=${String(v.tris).padStart(7)} cast=${v.cast}`);
} catch (err) {
  console.error('art-shot falhou:', err.message);
  process.exitCode = 1;
} finally {
  try { child.kill(); } catch { /* já morreu */ }
  try { ws?.close(); } catch { /* ignore */ }
}
