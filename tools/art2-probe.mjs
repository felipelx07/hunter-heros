#!/usr/bin/env node
/**
 * art2-probe.mjs — captura de aceite + caixa de tela do campeão (tarefa 08).
 *
 * Existe porque a tarefa 08 precisa de uma métrica de LEITURA DO PERSONAGEM que não
 * dependa de olho: a "razão de borda" é (p90 da caixa do corpo) / (p10 da coroa de
 * chão imediatamente ao redor). Para medir isso em Python eu preciso da caixa exata
 * do corpo em pixels — e ela muda com o enquadramento, então não pode ser chumbada.
 *
 * O que este tool faz, numa sessão só (enquadramento idêntico entre as capturas):
 *   1. abre o jogo, espera o mesmo t e CONGELA a simulação (`setTimeScale(0)`);
 *   2. projeta a bounding box do corpo do jogador para pixels CSS (sem THREE global:
 *      a matemática de matriz 4x4 é feita aqui);
 *   3. tira a foto "com anel", esconde o anel (`__hh.views.setPlayerRing(false)`),
 *      espera dois frames e tira a foto "sem anel";
 *   4. grava um JSON com caixa, snapshot de perf e a pose do campeão.
 *
 * Uso:
 *   node tools/art2-probe.mjs --url "http://localhost:5173/?seed=1000" \
 *        --out ../../harness/reports/08-com-anel.png \
 *        --out2 ../../harness/reports/08-sem-anel.png \
 *        --json ../../harness/reports/08-probe.json [--wait 9000] [--ring 1]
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
const outA = resolve(getArg('--out', join(here, '..', '..', 'harness', 'reports', '08-com-anel.png')));
const outB = getArg('--out2', '') ? resolve(getArg('--out2')) : '';
const outJson = resolve(getArg('--json', join(here, '..', '..', 'harness', 'reports', '08-probe.json')));
const waitMs = Number(getArg('--wait', 9000));
const ringOn = getArg('--ring', '1') !== '0';
const chrome = getArg('--chrome', 'C:/Program Files/Google/Chrome/Application/chrome.exe');
const port = Number(getArg('--port', 9500 + Math.floor(Math.random() * 300)));
const width = Number(getArg('--width', 1920));
const height = Number(getArg('--height', 1080));
const profile = getArg('--profile', join(process.env.LOCALAPPDATA ?? here, 'Temp', `hh-art2-${port}`));

if (!existsSync(chrome)) {
  console.error(`Chrome não encontrado em ${chrome}. Passe --chrome "<caminho>".`);
  process.exit(2);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// JS que roda NA PÁGINA: projeta a bbox do corpo do jogador para pixels CSS.
// Sem `THREE` global — matrizes 4x4 na mão (coluna-maior, como o three guarda).
// ---------------------------------------------------------------------------
const BOX_JS = `(() => {
  const mul = (m, v) => [
    m[0] * v[0] + m[4] * v[1] + m[8] * v[2] + m[12] * v[3],
    m[1] * v[0] + m[5] * v[1] + m[9] * v[2] + m[13] * v[3],
    m[2] * v[0] + m[6] * v[1] + m[10] * v[2] + m[14] * v[3],
    m[3] * v[0] + m[7] * v[1] + m[11] * v[2] + m[15] * v[3],
  ];
  const hh = window.__hh;
  if (!hh || !hh.views || !hh.camera) return { error: 'sem __hh.views' };
  let view = null;
  for (const v of hh.views.views.values()) if (v.root?.userData?.isPlayer) view = v;
  if (!view) return { error: 'jogador não achado' };
  const cam = hh.camera;
  cam.updateMatrixWorld(true);
  const camW = cam.matrixWorldInverse.elements;
  const proj = cam.projectionMatrix.elements;
  let minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
  const rect = document.querySelector('canvas').getBoundingClientRect();
  let meshes = 0;
  view.body.traverse((o) => {
    if (!(o.isMesh || o.isSkinnedMesh)) return;
    const g = o.geometry;
    if (!g) return;
    if (!g.boundingBox) g.computeBoundingBox();
    const bb = g.boundingBox;
    if (!bb) return;
    meshes += 1;
    o.updateWorldMatrix(true, false);
    const w = o.matrixWorld.elements;
    for (let i = 0; i < 8; i++) {
      const x = i & 1 ? bb.max.x : bb.min.x;
      const y = i & 2 ? bb.max.y : bb.min.y;
      const z = i & 4 ? bb.max.z : bb.min.z;
      const world = mul(w, [x, y, z, 1]);
      const vv = mul(camW, world);
      const c = mul(proj, vv);
      if (c[3] <= 0.0001) continue;
      const ndcX = c[0] / c[3];
      const ndcY = c[1] / c[3];
      const px = (ndcX * 0.5 + 0.5) * rect.width;
      const py = (-ndcY * 0.5 + 0.5) * rect.height;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
  });
  if (!meshes) return { error: 'corpo sem malha', placeholder: view.placeholder };
  const player = hh.state.actors.find((a) => a.isPlayer);
  return {
    box: { x: Math.round(minX), y: Math.round(minY), w: Math.round(maxX - minX), h: Math.round(maxY - minY) },
    canvas: { w: rect.width, h: rect.height },
    meshes,
    placeholder: !!view.placeholder,
    ringVisible: view.ring ? view.ring.visible : null,
    ringRadius: view.ring ? [view.ring.geometry.parameters.innerRadius, view.ring.geometry.parameters.outerRadius] : null,
    player: player ? { x: Math.round(player.pos.x * 100) / 100, z: Math.round(player.pos.z * 100) / 100, classId: player.classId } : null,
    lod: view.lod,
  };
})()`;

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
let exited = false;
const finish = (code, payload) => {
  if (exited) return;
  exited = true;
  try { ws?.close(); } catch { /* noop */ }
  try { child.kill(); } catch { /* noop */ }
  if (payload) console.log(JSON.stringify(payload, null, 2));
  process.exit(code);
};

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

  const logs = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(msg.params?.type)) {
      logs.push(`${msg.params.type}: ${(msg.params.args ?? []).map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300)}`);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      logs.push(`exception: ${msg.params?.exceptionDetails?.text ?? ''}`.slice(0, 300));
    }
  });

  const evaluate = async (expression, awaitPromise = false) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 400));
    return r.result?.result?.value;
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });

  let ready = false;
  for (let i = 0; i < 140; i++) {
    await sleep(250);
    try {
      ready = await evaluate('typeof window.__hhPerf?.snapshot === "function" && !!window.__hh?.views');
    } catch { ready = false; }
    if (ready) break;
  }
  if (!ready) finish(1, { error: 'jogo não carregou', logs });

  await evaluate('window.__hhPerf.setContinuous?.(true)');
  for (let round = 0; round < 3; round++) {
    await sleep(waitMs);
    const t = await evaluate('performance.now()');
    if (t > waitMs) break;
  }
  // enquadramento idêntico entre capturas e entre rodadas
  await evaluate('window.__hhDebug?.setTimeScale?.(0)');
  await evaluate('window.__hh.views.setPlayerRing?.(' + (ringOn ? 'true' : 'false') + ')');

  // `--orbit dy`: arrasta com o botão do meio para inclinar a câmera (dy negativo =
  // olhar mais para o horizonte). É como se põe céu e cúpula no quadro para medi-los:
  // no enquadramento de aceite (pitch 35° para baixo) a parede da cúpula fica ACIMA
  // do topo do quadro e não existe um pixel dela para medir.
  const orbitDy = Number(getArg('--orbit', '0'));
  if (orbitDy) {
    await evaluate(`(() => {
      const c = document.querySelector('canvas');
      const fire = (type, x, y, extra = {}) => c.dispatchEvent(new PointerEvent(type, {
        bubbles: true, clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse', button: 1, ...extra,
      }));
      fire('pointerdown', 960, 540, { buttons: 4 });
      for (let i = 1; i <= 10; i++) fire('pointermove', 960, 540 + (${orbitDy} * i) / 10, { buttons: 4 });
      fire('pointerup', 960, 540, { buttons: 0 });
      return true;
    })()`);
    await sleep(700);
  }
  await sleep(400);

  // `--js "<expressão>"`: sonda de diagnóstico (roda depois de congelar a simulação).
  let probeJs = null;
  const jsExpr = getArg('--js', '');
  if (jsExpr) probeJs = await evaluate(`JSON.stringify((() => { ${jsExpr} })())`);

  // `--shaderscan`: intercepta `gl.shaderSource`, força recompilação de TODO material e
  // diz, por fonte, se ela recebeu o grade (`hhGradeColor`) e o tone mapping do three.
  // É como se prova — e não se supõe — que céu/água/cúpula entram no grade.
  let shaderScan = null;
  if (args.includes('--shaderscan')) {
    shaderScan = await evaluate(`new Promise((resolve) => {
      const r = window.__hhRender.renderer;
      const gl = r.getContext();
      const seen = [];
      const orig = gl.shaderSource.bind(gl);
      gl.shaderSource = (sh, src) => { seen.push(src); return orig(sh, src); };
      // needsUpdate sozinho NÃO recompila: o programa é reusado pelo cache key do
      // material. Então cada material é trocado por um clone com cache key única —
      // o renderer compila de novo, e o shaderSource passa pelo nosso gancho.
      const restore = [];
      let n = 0;
      window.__hh.scene.traverse((o) => {
        if (!o.material) return;
        const list = Array.isArray(o.material) ? o.material : [o.material];
        const cloned = list.map((m) => {
          const m2 = m.clone();
          m2.onBeforeCompile = m.onBeforeCompile;
          const tag = 'hh-scan-' + (n++);
          m2.customProgramCacheKey = () => tag;
          return m2;
        });
        restore.push([o, o.material]);
        o.material = Array.isArray(o.material) ? cloned : cloned[0];
      });
      const done = () => {
        gl.shaderSource = orig;
        const rows = seen.filter((s) => s.includes('void main')).map((s) => ({
          grade: s.includes('hhGradeColor('),
          toneMap: s.includes('#define TONE_MAPPING'),
          name: (s.match(/hh-[a-z-]+/i) || [''])[0],
          len: s.length,
        }));
        const frag = rows.filter((x) => x.grade || x.toneMap);
        resolve(JSON.stringify({
          sources: rows.length,
          withGrade: rows.filter((x) => x.grade).length,
          withToneMap: rows.filter((x) => x.toneMap).length,
          sample: frag.slice(-8).map((x) => ({ grade: x.grade, toneMap: x.toneMap, len: x.len })),
        }));
      };
      requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done)));
      window.__hhRestoreScan = () => { for (const [o, m] of restore) o.material = m; };
    })`, true);
    shaderScan = JSON.parse(shaderScan);
  }

  const snap = JSON.parse(await evaluate('JSON.stringify(window.__hhPerf?.snapshot?.() ?? { frames: 0 })'));
  const boxA = JSON.parse(await evaluate(`JSON.stringify(${BOX_JS})`));

  const shoot = async (path) => {
    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    const base64 = shot.result?.data ?? shot.data;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, Buffer.from(base64, 'base64'));
  };

  await shoot(outA);

  // `--masks name1,name2`: máscara exata de cada sistema por ABLAÇÃO (esconde o
  // objeto, fotografa, difere do frame base). Serve para medir cor/valor de céu,
  // água, cúpula e chão sem chutar caixa de tela.
  const maskNames = String(getArg('--masks', '')).split(',').map((s) => s.trim()).filter(Boolean);
  const maskShots = [];
  if (maskNames.length) {
    for (const name of maskNames) {
      const ok = await evaluate(`(() => {
        const o = window.__hh.scene.getObjectByName(${JSON.stringify(name)});
        if (!o) return false;
        o.visible = false;
        return true;
      })()`);
      await sleep(250);
      const path = outA.replace(/\.png$/, `-sem-${name}.png`);
      await shoot(path);
      await evaluate(`(() => {
        const o = window.__hh.scene.getObjectByName(${JSON.stringify(name)});
        if (o) o.visible = true;
      })()`);
      maskShots.push({ name, path, found: !!ok });
    }
    await sleep(250);
  }

  // `--isolate name1,name2`: fotografa cada sistema SOZINHO (esconde todo o resto da
  // cena, menos ele e seus ancestrais). É a única forma confiável de medir cor/valor
  // de céu, água e cúpula: por diferença de frames a máscara pega o ruído de
  // animação (névoa sem quadro, dithering) e vira sopa.
  const isolateNames = String(getArg('--isolate', '')).split(',').map((s) => s.trim()).filter(Boolean);
  const isolateShots = [];
  for (const name of isolateNames) {
    // Isolar por LUZ, não por visibilidade: apagar as luzes deixa todo material
    // iluminado (chão, props, atores) preto e só os ShaderMaterials sem luz — céu,
    // água, cúpula e feixe — continuam desenhando. Visibilidade não serve porque o
    // `update` do mundo reescreve `.visible` a cada frame (LOD por chunk).
    const ok = await evaluate(`(() => {
      const scene = window.__hh.scene;
      const target = scene.getObjectByName(${JSON.stringify(name)});
      if (!target) return false;
      window.__hhIso = [];
      scene.traverse((o) => {
        if (!o.isLight) return;
        window.__hhIso.push([o, 'intensity', o.intensity]);
        o.intensity = 0;
      });
      // além de apagar as luzes (que deixa todo material iluminado preto), esconde as
      // outras malhas sem luz — senão céu, água, cúpula e feixe aparecem juntos e a
      // medida é da UNIÃO, não do sistema.
      const inside = new Set();
      target.traverse((o) => inside.add(o));
      scene.traverse((o) => {
        if (!(o.isMesh || o.isLine || o.isPoints || o.isSprite)) return;
        if (inside.has(o)) return;
        window.__hhIso.push([o, 'visible', o.visible]);
        o.visible = false;
      });
      return true;
    })()`);
    await sleep(300);
    const path = outA.replace(/\.png$/, `-so-${name}.png`);
    await shoot(path);
    await evaluate('(() => { for (const [o, k, v] of window.__hhIso ?? []) o[k] = v; })()');
    isolateShots.push({ name, path, found: !!ok });
  }
  if (isolateShots.length) await sleep(250);

  let boxB = null;
  if (outB) {
    // `setPlayerRing` é a API da 08; se ainda não existir (estado "antes"), o anel sai
    // do grafo — o `sync` só mexe em `.visible`, então remover é definitivo.
    await evaluate(`(() => {
      const api = window.__hh.views;
      if (typeof api.setPlayerRing === 'function') { api.setPlayerRing(false); return 'api'; }
      for (const v of api.views.values()) if (v.ring) v.ring.parent?.remove(v.ring);
      return 'removido';
    })()`);
    await sleep(500);
    boxB = JSON.parse(await evaluate(`JSON.stringify(${BOX_JS})`));
    await shoot(outB);
  }

  const report = {
    url,
    at: new Date().toISOString(),
    snapshot: snap,
    ringOn,
    boxComAnel: boxA,
    boxSemAnel: boxB,
    drawCalls: snap.drawCalls,
    tris: snap.tris,
    logs: logs.slice(0, 12),
    probeJs: probeJs ? JSON.parse(probeJs) : null,
    shaderScan,
    maskShots,
    isolateShots,
  };
  mkdirSync(dirname(outJson), { recursive: true });
  writeFileSync(outJson, JSON.stringify(report, null, 2));
  finish(0, {
    json: outJson,
    png: outA,
    png2: outB || null,
    snapshot: snap,
    box: boxA,
    boxSemAnel: boxB,
    logs: logs.slice(0, 6),
  });
} catch (err) {
  finish(1, { error: String(err?.message ?? err) });
}
