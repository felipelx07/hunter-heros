#!/usr/bin/env node
/**
 * tone-probe.mjs — testa receitas de tom num enquadramento fixo, em lote.
 *
 * Uma sessão de Chrome, simulação congelada, e para cada receita: aplica um
 * snippet JS (uniform, luz, exposição), força um frame e captura o PNG. Serve
 * para ACHAR os números antes de escrevê-los no código — o número oficial do
 * relatório é sempre medido depois, com o código já alterado e `art-shot.mjs`.
 *
 * Uso:
 *   node tools/tone-probe.mjs --url "http://localhost:5173/?seed=1000" \
 *        --recipes ../harness/reports/07-recipes.json --dir ../harness/reports/07-probe --wait 9000
 *
 * Formato das receitas: [{ "name": "fog70", "js": "(() => {...})()" }, ...]
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const getArg = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};

const url = getArg('--url', 'http://localhost:5173/?seed=1000');
const recipesPath = resolve(getArg('--recipes', join(here, '..', '..', 'harness', 'reports', '07-recipes.json')));
const outDir = resolve(getArg('--dir', join(here, '..', '..', 'harness', 'reports', '07-probe')));
const waitMs = Number(getArg('--wait', 9000));
const chrome = getArg('--chrome', 'C:/Program Files/Google/Chrome/Application/chrome.exe');
const port = Number(getArg('--port', 9800 + Math.floor(Math.random() * 150)));
const width = 1920;
const height = 1080;
const profile = getArg('--profile', join(process.env.LOCALAPPDATA ?? here, 'Temp', `hh-tone-${port}`));

if (!existsSync(chrome)) { console.error(`Chrome não encontrado em ${chrome}`); process.exit(2); }
const recipes = JSON.parse(readFileSync(recipesPath, 'utf8'));
mkdirSync(outDir, { recursive: true });
const sleep = (t) => new Promise((r) => setTimeout(r, t));

const child = spawn(chrome, [
  '--headless=new', `--remote-debugging-port=${port}`, '--no-first-run',
  '--no-default-browser-check', '--disable-extensions', '--hide-scrollbars',
  '--disable-gpu-sandbox', '--enable-unsafe-swiftshader',
  `--window-size=${width},${height}`, `--user-data-dir=${profile}`, 'about:blank',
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

let ws;
const report = [];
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
    if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 300));
    return r.result?.result?.value;
  };

  await send('Page.enable');
  await send('Runtime.enable');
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
  if (!ready) throw new Error('jogo não carregou');
  await sleep(waitMs);
  // mesmo instante de partida e mesmo enquadramento em todas as receitas
  await evaluate('window.__hhDebug?.setTimeScale?.(0)');
  await sleep(400);

  const base = await evaluate('JSON.stringify({t: window.__hh?.state?.time, tris: window.__hhPerf?.snapshot?.().tris, dc: window.__hhPerf?.snapshot?.().drawCalls})');
  console.error(`base: ${base}`);

  for (const r of recipes) {
    const applied = await evaluate(r.js);
    await sleep(500);   // 2–3 frames mesmo com a sim congelada (o render continua)
    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    const b64 = shot.result?.data ?? shot.data;
    const file = join(outDir, `${r.name}.png`);
    writeFileSync(file, Buffer.from(b64, 'base64'));
    report.push({ name: r.name, file, applied: String(applied).slice(0, 200), note: r.note ?? null });
    console.error(`ok ${r.name}`);
  }

  writeFileSync(join(outDir, 'index.json'), JSON.stringify({ url, base: JSON.parse(base), recipes: report }, null, 2));
  console.log(JSON.stringify({ dir: outDir, count: report.length }, null, 2));
} catch (err) {
  console.error('tone-probe falhou:', err.message);
  process.exitCode = 1;
} finally {
  try { child.kill(); } catch { /* já morreu */ }
  try { ws?.close(); } catch { /* ignore */ }
}
