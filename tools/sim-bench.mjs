#!/usr/bin/env node
/**
 * sim-bench.mjs — roda partidas IA×IA sem GPU, em Node, e mede o ritmo.
 *
 * Critério de aceite do projeto: mediana ~1.506 s em 30 seeds, sem encerramento por tempo.
 *
 * Uso:  node tools/sim-bench.mjs --seeds 30 [--json out.json]
 */
import { pathToFileURL } from 'node:url';
import { join, dirname, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, '..', 'src');
const repoRoot = join(here, '..', '..');
const args = process.argv.slice(2);
const seeds = Number(args[args.indexOf('--seeds') + 1]) || 3;
const jsonIdx = args.indexOf('--json');
// Caminhos relativos de saída são resolvidos a partir da RAIZ do repo, não do cwd:
// `--json harness/reports/x.json` funciona de qualquer diretório.
let jsonOut = jsonIdx >= 0 ? args[jsonIdx + 1] : null;
if (jsonOut && !isAbsolute(jsonOut)) jsonOut = join(repoRoot, jsonOut);

async function load(rel) {
  try {
    return await import(pathToFileURL(join(src, rel)).href);
  } catch (err) {
    console.error(`não consegui importar src/${rel}: ${err.message}`);
    console.error('A tarefa 01-core ainda não entregou o núcleo? Rode quando existir.');
    process.exit(2);
  }
}

const { createState } = await load('core/gameState.js');
const { step } = await load('core/sim.js');
const params = await load('core/params.js');

const STEP = params.LOOP.simStep;
const results = [];

for (let i = 0; i < seeds; i++) {
  const seed = 1000 + i;
  const state = createState({ seed, mode: 'sponsor' });
  let t = 0;
  const started = Date.now();
  while (t < params.MATCH.limitSeconds && state.result == null) {
    step(state, STEP);
    t += STEP;
  }
  const ms = Date.now() - started;
  const alive = (state.actors ?? []).filter((a) => a.kind === 'tribute' && a.alive).length;
  results.push({
    seed,
    duration: +t.toFixed(2),
    endReason: state.result?.reason ?? (t >= params.MATCH.limitSeconds ? 'timeout' : 'unknown'),
    winnerId: state.result?.winnerId ?? null,
    survivors: alive,
    simMs: ms,
  });
  process.stdout.write(`seed ${seed}: ${t.toFixed(1)} s, ${results.at(-1).endReason}, ${alive} vivo(s)\n`);
}

const durations = results.map((r) => r.duration).sort((a, b) => a - b);
const median = durations[Math.floor(durations.length / 2)];
const summary = {
  seeds,
  median,
  min: durations[0],
  max: durations.at(-1),
  timeouts: results.filter((r) => r.endReason === 'timeout').length,
  targetMedian: params.MATCH.targetSeconds,
  results,
};

console.log(JSON.stringify(summary, null, 2));
if (jsonOut) {
  writeFileSync(jsonOut, JSON.stringify(summary, null, 2));
  console.log(`relatório: ${jsonOut}`);
}
if (summary.timeouts > 0) process.exitCode = 1;
