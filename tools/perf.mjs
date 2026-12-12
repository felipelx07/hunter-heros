#!/usr/bin/env node
/**
 * perf.mjs — mede FPS, draw calls e triângulos do jogo rodando, via Chrome DevTools Protocol.
 *
 * Pré-requisitos: `npm run dev` (ou `npm run preview`) de pé e um Chrome/Edge instalado.
 * O jogo precisa expor `window.__hhPerf.sample(ms)` (tarefa 04).
 *
 * Uso:  node tools/perf.mjs [--url http://localhost:5173] [--ms 10000] [--chrome "<path>"]
 *
 * Status: escrito e ainda NÃO exercitado contra o jogo — só roda depois que o M1 existir.
 * Quando rodar, grava `harness/reports/perf.json`.
 */
import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const getArg = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const url = getArg('--url', 'http://localhost:5173');
const ms = Number(getArg('--ms', 10000));
const chrome = getArg('--chrome', 'C:/Program Files/Google/Chrome/Application/chrome.exe');
const port = 9333;

if (!existsSync(chrome)) {
  console.error(`Chrome não encontrado em ${chrome}. Passe --chrome "<caminho>" ou use o navegador do harness.`);
  process.exit(2);
}

const child = spawn(chrome, [
  '--headless=new', `--remote-debugging-port=${port}`, '--disable-gpu-sandbox',
  '--window-size=1920,1080', '--no-first-run', '--user-data-dir=' + join(here, '..', '.chrome-perf'),
  'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitTarget() {
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    } catch { /* ainda subindo */ }
    await sleep(250);
  }
  throw new Error('CDP não respondeu');
}

const wsUrl = await waitTarget();
const ws = new WebSocket(wsUrl);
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

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url });
await sleep(4000);

const ready = await send('Runtime.evaluate', { expression: 'typeof window.__hhPerf?.sample', returnByValue: true });
if (ready.result?.result?.value !== 'function') {
  console.error('window.__hhPerf.sample não existe na página. O jogo não carregou ou a tarefa 04 não entregou.');
  child.kill(); process.exit(3);
}

const sampled = await send('Runtime.evaluate', {
  expression: `window.__hhPerf.sample(${ms}).then(r => JSON.stringify(r))`,
  awaitPromise: true, returnByValue: true,
});
const report = JSON.parse(sampled.result.result.value);
const out = join(here, '..', '..', 'harness', 'reports', 'perf.json');
writeFileSync(out, JSON.stringify({ url, ms, ...report, at: new Date().toISOString() }, null, 2));
console.log(JSON.stringify(report, null, 2));
console.log(`relatório: ${out}`);
child.kill();
process.exit(report.fpsAvg >= 55 ? 0 : 1);
