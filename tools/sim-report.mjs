#!/usr/bin/env node
/**
 * sim-report.mjs — telemetria de partidas IA×IA (tarefa 09).
 *
 * Roda N partidas completas em Node (sem GPU), como o sim-bench, e mede o que
 * decide se o jogo está jogável: duração, motivo do fim, abates por classe,
 * mortes por causa (jogador, gás, fauna, planta), XP distribuído, nível do
 * vencedor, grupos formados/dissolvidos e itens coletados.
 *
 * Não altera regra nenhuma: só lê `state` e os eventos que o sim já emite.
 * O mesmo motor é importado por `tests/core/balance.test.js` para o teste de
 * sanidade — uma fonte só de telemetria, sem duplicar a conta.
 *
 * Uso:
 *   node tools/sim-report.mjs --seeds 30 [--mode sponsor] [--json harness/reports/balance.json]
 *   node tools/sim-report.mjs --seeds 10          # iteração rápida
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createState, xpTotalFor, CLASS_IDS } from '../src/core/gameState.js';
import { step } from '../src/core/sim.js';
import { LOOP, MATCH, CLASSES, PROGRESSION } from '../src/core/params.js';
import { drainEvents } from '../src/core/events.js';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');
export const STEP = LOOP.simStep;

/** Ids fixos de gameState: tributos 1..24, fauna 100..109, plantas 300..305. */
const FAUNA_ID_FIRST = 100;
const FAUNA_ID_LAST = 109;

export function classOfTribute(id) {
  const slot = Math.round(id);
  return slot >= 1 && slot <= 24 ? CLASS_IDS[(slot - 1) % 6] : null;
}

const isFaunaId = (id) => id != null && id >= FAUNA_ID_FIRST && id <= FAUNA_ID_LAST;

/**
 * Classifica a morte de um tributo em quatro baldes de docs/07–09.
 * A fonte é o evento `kill` (que já traz causa e matador), não um heurístico.
 */
export function classifyDeath(ev) {
  if (ev.cause === 'gas') return 'gas';
  if (ev.cause === 'poison') return 'plant';
  if (isFaunaId(ev.killerId)) return 'fauna';
  if (ev.killerId != null && !isFaunaId(ev.killerId)) return 'player';
  return 'other';
}

/**
 * Roda uma partida IA×IA e devolve a ficha de telemetria.
 * @param {number} seed
 * @param {{mode?:string, maxSeconds?:number}} [opts]
 */
export function runMatch(seed, opts = {}) {
  const mode = opts.mode ?? 'sponsor';
  const maxSeconds = opts.maxSeconds ?? MATCH.limitSeconds;
  const state = createState({ seed, mode });

  const killsByClass = Object.fromEntries(CLASS_IDS.map((c) => [c, 0]));
  const deathsByClass = Object.fromEntries(CLASS_IDS.map((c) => [c, 0]));
  const deathsByCause = { player: 0, gas: 0, fauna: 0, plant: 0, other: 0 };
  const items = { medkit: 0, weapon: 0, armor: 0, medkitUsed: 0, total: 0 };
  const seenGroups = new Set();
  let liveGroups = new Set();
  let groupsDissolved = 0;
  let maxConcurrentGroups = 0;
  let truces = 0;
  let levelups = 0;
  let lastTruceGroup = null;
  let faunaKills = 0;
  let poisonTriggers = 0;

  const started = Date.now();
  while (!state.result && state.time < maxSeconds) {
    step(state, STEP);
    if (state.events.length) {
      for (const ev of drainEvents(state)) {
        if (ev.type === 'kill') {
          const cause = classifyDeath(ev);
          deathsByCause[cause]++;
          const cls = classOfTribute(ev.victimId);
          if (cls) deathsByClass[cls]++;
        } else if (ev.type === 'pickup') {
          if (ev.item === 'medkit-use') items.medkitUsed++;
          else if (ev.item in items && ev.item !== 'total') {
            items[ev.item]++;
            items.total++;
          }
        } else if (ev.type === 'levelup') {
          levelups++;
        } else if (ev.type === 'death' && ev.kind === 'fauna') {
          faunaKills++;
        } else if (ev.type === 'hazard:poison') {
          poisonTriggers++;
        }
      }
    }

    const now = new Set();
    for (const g of state.groups) now.add(g.id);
    for (const id of now) seenGroups.add(id);
    for (const id of liveGroups) if (!now.has(id)) groupsDissolved++;
    liveGroups = now;
    if (now.size > maxConcurrentGroups) maxConcurrentGroups = now.size;

    // Trégua final: conta a transição null → grupo (docs/08), não cada tick.
    if (state.truce && state.truce.groupId !== lastTruceGroup) truces++;
    lastTruceGroup = state.truce ? state.truce.groupId : null;
  }
  if (state.events.length) drainEvents(state);

  const simMs = Date.now() - started;
  const tributes = state.actors.filter((a) => a.kind === 'tribute');
  for (const a of tributes) if (killsByClass[a.classId] != null) killsByClass[a.classId] += a.kills;

  const who = state.result?.winnerId != null ? tributes.find((a) => a.id === state.result.winnerId) : null;
  const xpEarned = tributes.map((a) => a.xp + xpTotalFor(a.level));
  const xpTotal = xpEarned.reduce((s, v) => s + v, 0);
  const maxLevel = tributes.reduce((m, a) => Math.max(m, a.level), 1);

  return {
    seed,
    mode,
    duration: +state.time.toFixed(2),
    endReason: state.result?.reason ?? (state.time >= maxSeconds ? 'timeout' : 'unknown'),
    survivors: tributes.filter((a) => a.alive).length,
    winner: who
      ? {
        id: who.id,
        label: who.label,
        classId: who.classId,
        level: who.level,
        kills: who.kills,
        xp: who.xp + xpTotalFor(who.level),
        hp: Math.round(who.hp),
        maxHp: who.maxHp,
        medkits: who.medkits,
        weaponBonus: who.weaponBonus,
        armorBonus: +who.armorBonus.toFixed(2),
      }
      : null,
    kills: tributes.reduce((s, a) => s + a.kills, 0),
    killsByClass,
    deathsByClass,
    deathsByCause,
    xp: {
      total: xpTotal,
      mean: +(xpTotal / tributes.length).toFixed(2),
      max: Math.max(...xpEarned),
      maxLevel,
      levelups,
    },
    groups: {
      formed: seenGroups.size,
      dissolved: groupsDissolved,
      liveAtEnd: state.groups.length,
      maxConcurrent: maxConcurrentGroups,
      joins: state.stats.groupJoins,
      truces,
    },
    items,
    faunaKills,
    plants: poisonTriggers,
    gasDeaths: state.stats.gasDeaths,
    damageDealt: tributes.reduce((s, a) => s + a.damageDealt, 0),
    simMs,
  };
}

/** Soma e distribuição por classe/causa, com as medianas que o teste usa. */
export function aggregate(matches) {
  const durations = matches.map((m) => m.duration).sort((a, b) => a - b);
  const median = durations[Math.floor(durations.length / 2)] ?? 0;
  const mean = durations.reduce((s, v) => s + v, 0) / (durations.length || 1);

  const sumCause = { player: 0, gas: 0, fauna: 0, plant: 0, other: 0 };
  const byClass = Object.fromEntries(CLASS_IDS.map((c) => [c, {
    kills: 0, deaths: 0, wins: 0, share: 0, deathShare: 0, levels: 0,
  }]));
  const items = { medkit: 0, weapon: 0, armor: 0, medkitUsed: 0, total: 0 };
  const groups = { formed: 0, dissolved: 0, liveAtEnd: 0, maxConcurrent: 0, joins: 0, truces: 0 };
  const xp = { total: 0, max: 0, maxLevel: 0, levelups: 0 };
  let kills = 0;
  let deaths = 0;
  let faunaKills = 0;
  let plants = 0;
  let damageDealt = 0;

  for (const m of matches) {
    kills += m.kills;
    faunaKills += m.faunaKills;
    plants += m.plants;
    damageDealt += m.damageDealt;
    for (const c of CLASS_IDS) {
      byClass[c].kills += m.killsByClass[c] ?? 0;
      byClass[c].deaths += m.deathsByClass[c] ?? 0;
    }
    for (const k of Object.keys(sumCause)) sumCause[k] += m.deathsByCause[k] ?? 0;
    for (const k of Object.keys(items)) items[k] += m.items[k] ?? 0;
    for (const k of Object.keys(groups)) {
      // pico é máximo entre partidas, não soma (29 grupos num tick seria impossível)
      groups[k] = k === 'maxConcurrent' ? Math.max(groups[k], m.groups[k] ?? 0) : groups[k] + (m.groups[k] ?? 0);
    }
    xp.total += m.xp.total;
    xp.max = Math.max(xp.max, m.xp.max);
    xp.maxLevel = Math.max(xp.maxLevel, m.xp.maxLevel);
    xp.levelups += m.xp.levelups;
    if (m.winner) {
      byClass[m.winner.classId].wins++;
      byClass[m.winner.classId].levels += m.winner.level;
    }
  }
  deaths = Object.values(sumCause).reduce((s, v) => s + v, 0);
  for (const c of CLASS_IDS) {
    byClass[c].share = kills ? byClass[c].kills / kills : 0;
    byClass[c].deathShare = deaths ? byClass[c].deaths / deaths : 0;
    byClass[c].meanWinnerLevel = byClass[c].wins ? +(byClass[c].levels / byClass[c].wins).toFixed(2) : null;
  }

  return {
    seeds: matches.length,
    duration: {
      median,
      mean: +mean.toFixed(2),
      min: durations[0] ?? 0,
      max: durations.at(-1) ?? 0,
      p10: durations[Math.floor(durations.length * 0.1)] ?? 0,
      p90: durations[Math.floor(durations.length * 0.9)] ?? 0,
      timeouts: matches.filter((m) => m.endReason === 'timeout').length,
      draws: matches.filter((m) => m.endReason === 'draw').length,
      lastAlive: matches.filter((m) => m.endReason === 'last-alive').length,
    },
    kills: { total: kills, mean: +(kills / (matches.length || 1)).toFixed(2), byClass },
    deaths: { total: deaths, byCause: sumCause, share: Object.fromEntries(Object.entries(sumCause).map(([k, v]) => [k, deaths ? +(v / deaths).toFixed(3) : 0])) },
    xp: {
      total: xp.total,
      meanPerMatch: +(xp.total / (matches.length || 1)).toFixed(1),
      meanPerTribute: +(xp.total / (matches.length * MATCH.tributes || 1)).toFixed(2),
      max: xp.max,
      maxLevel: xp.maxLevel,
      levelups: xp.levelups,
      winnerLevels: matches.filter((m) => m.winner).map((m) => m.winner.level),
    },
    groups,
    items,
    faunaKills,
    plants,
    damageDealt: Math.round(damageDealt),
  };
}

// ---------------------------------------------------------------------------
// Impressão
// ---------------------------------------------------------------------------

const BR = (v, d = 1) => Number(v).toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d });
const pad = (v, w) => String(v).padEnd(w);
const padr = (v, w) => String(v).padStart(w);
const pct = (v) => `${(v * 100).toFixed(1)}%`;

const CLASS_SHORT = Object.fromEntries(CLASS_IDS.map((c) => [c, CLASSES[c].short ?? CLASSES[c].name.slice(0, 3).toUpperCase()]));

export function printReport(matches, agg) {
  const lines = [];
  lines.push(`Partidas IA×IA — ${agg.seeds} seeds (mode ${matches[0]?.mode ?? '-'}, passo ${STEP.toFixed(3)} s, limite ${MATCH.limitSeconds} s)`);
  lines.push('');
  lines.push([
    padr('seed', 6), padr('dur(s)', 8), pad('fim', 11), padr('vivos', 6),
    pad('vencedor', 16), pad('classe', 10), padr('nv', 3), padr('abates', 7),
    padr('gás', 4), padr('fauna', 6), padr('planta', 7), padr('XP', 5),
    pad('grupos f/d', 12), pad('kits/arma/arm', 13),
  ].join(' '));
  lines.push('-'.repeat(118));
  for (const m of matches) {
    lines.push([
      padr(m.seed, 6), padr(BR(m.duration, 1), 8), pad(m.endReason, 11), padr(m.survivors, 6),
      pad(m.winner ? `${m.winner.label} (#${m.winner.id})` : '—', 16),
      pad(m.winner ? CLASS_SHORT[m.winner.classId] : '—', 10), padr(m.winner?.level ?? '—', 3),
      padr(m.kills, 7), padr(m.deathsByCause.gas, 4), padr(m.deathsByCause.fauna, 6),
      padr(m.deathsByCause.plant, 7), padr(m.xp.total, 5),
      pad(`${m.groups.formed}/${m.groups.dissolved}`, 12),
      pad(`${m.items.medkit}/${m.items.weapon}/${m.items.armor}`, 13),
    ].join(' '));
  }
  lines.push('-'.repeat(118));

  lines.push('');
  lines.push('Duração');
  lines.push(`  mediana ${BR(agg.duration.median)} s · média ${BR(agg.duration.mean)} s · min ${BR(agg.duration.min)} · max ${BR(agg.duration.max)} · p10 ${BR(agg.duration.p10)} · p90 ${BR(agg.duration.p90)}`);
  lines.push(`  alvo docs/13: ${MATCH.targetSeconds} s · limite ${MATCH.limitSeconds} s · last-alive ${agg.duration.lastAlive} · empates ${agg.duration.draws} · timeouts ${agg.duration.timeouts}`);

  lines.push('');
  lines.push('Abates por classe');
  lines.push(`  ${pad('classe', 12)}${padr('abates', 8)}${padr('share', 8)}${padr('mortes', 8)}${padr('share', 8)}${padr('vitórias', 10)}${padr('nv.venc.', 10)}`);
  for (const c of CLASS_IDS) {
    const b = agg.kills.byClass[c];
    lines.push(`  ${pad(CLASSES[c].name, 12)}${padr(b.kills, 8)}${padr(pct(b.share), 8)}${padr(b.deaths, 8)}${padr(pct(b.deathShare), 8)}${padr(b.wins, 10)}${padr(b.meanWinnerLevel ?? '—', 10)}`);
  }

  lines.push('');
  lines.push('Mortes de tributos por causa');
  lines.push(`  ${pad('causa', 14)}${padr('total', 8)}${padr('share', 8)}`);
  for (const [k, v] of Object.entries(agg.deaths.byCause)) {
    lines.push(`  ${pad(k, 14)}${padr(v, 8)}${padr(pct(agg.deaths.share[k]), 8)}`);
  }

  lines.push('');
  lines.push(`XP: ${agg.xp.total} total (${agg.xp.meanPerMatch}/partida, ${agg.xp.meanPerTribute}/tributo) · máximo ${agg.xp.max} · nível máx ${agg.xp.maxLevel} · ${agg.xp.levelups} level-ups`);
  lines.push(`Grupos: ${agg.groups.formed} formados, ${agg.groups.dissolved} dissolvidos, ${agg.groups.joins} entradas, pico ${agg.groups.maxConcurrent}, ${agg.groups.truces} tréguas finais`);
  lines.push(`Itens: ${agg.items.total} coletados (kit ${agg.items.medkit} · arma ${agg.items.weapon} · armadura ${agg.items.armor}) · ${agg.items.medkitUsed} kits usados`);
  lines.push(`Fauna: ${agg.faunaKills} abates · plantas disparadas: ${agg.plants} · dano total dos tributos: ${agg.damageDealt}`);
  return lines.join('\n');
}

/** Sanidade de balanceamento — os mesmos limites que o teste aplica. */
export const LIMITS = Object.freeze({
  maxClassKillShare: 0.40,   // 6 classes: 16,7% seria o equilíbrio; 40% é teto frouxo
  maxGasDeathShare: 0.60,    // gás é a pressão principal, mas não a única morte
  medianMin: 1400,           // docs/13: 1.506 ± 5%, com folga para 30 seeds
  medianMax: 1560,
});

export function checkLimits(agg) {
  const checks = [];
  for (const c of CLASS_IDS) {
    const share = agg.kills.byClass[c].share;
    checks.push({
      id: `kills:${c}`,
      ok: share <= LIMITS.maxClassKillShare,
      value: +(share * 100).toFixed(2),
      limit: `${LIMITS.maxClassKillShare * 100}% dos abates`,
      detail: `${CLASSES[c].name}: ${agg.kills.byClass[c].kills} de ${agg.kills.total} abates`,
    });
  }
  const gasShare = agg.deaths.share.gas ?? 0;
  checks.push({
    id: 'deaths:gas',
    ok: gasShare <= LIMITS.maxGasDeathShare,
    value: +(gasShare * 100).toFixed(2),
    limit: `${LIMITS.maxGasDeathShare * 100}% das mortes`,
    detail: `${agg.deaths.byCause.gas} de ${agg.deaths.total} mortes de tributo`,
  });
  checks.push({
    id: 'duration:median',
    ok: agg.duration.median >= LIMITS.medianMin && agg.duration.median <= LIMITS.medianMax,
    value: agg.duration.median,
    limit: `${LIMITS.medianMin}–${LIMITS.medianMax} s`,
    detail: `${agg.duration.median} s em ${agg.seeds} seeds`,
  });
  return checks;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function main(argv) {
  const args = argv.slice(2);
  const read = (flag, def) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : def;
  };
  const seeds = Number(read('--seeds', 30)) || 30;
  const mode = read('--mode', 'sponsor');
  let jsonOut = read('--json', 'harness/reports/balance.json');
  if (jsonOut && !isAbsolute(jsonOut)) jsonOut = join(repoRoot, jsonOut);
  const startSeed = Number(read('--start', 1000)) || 1000;

  const matches = [];
  const t0 = Date.now();
  for (let i = 0; i < seeds; i++) {
    const m = runMatch(startSeed + i, { mode });
    matches.push(m);
    if (matches.length % 10 === 0) process.stderr.write(`  ${matches.length}/${seeds} partidas…\n`);
  }
  const agg = aggregate(matches);
  console.log(printReport(matches, agg));

  const checks = checkLimits(agg);
  const failed = checks.filter((c) => !c.ok);
  console.log('');
  console.log(failed.length ? `Limites de sanidade: ${failed.length} fora` : 'Limites de sanidade: todos dentro');
  for (const c of checks) {
    console.log(`  ${c.ok ? 'ok  ' : 'FORA'} ${pad(c.id, 18)} ${padr(c.value, 9)} (limite ${c.limit}) — ${c.detail}`);
  }

  const out = {
    generatedAt: new Date().toISOString(),
    seeds,
    startSeed,
    mode,
    simStep: STEP,
    elapsedMs: Date.now() - t0,
    limits: LIMITS,
    checks,
    aggregate: agg,
    matches,
  };
  mkdirSync(dirname(jsonOut), { recursive: true });
  writeFileSync(jsonOut, `${JSON.stringify(out, null, 2)}\n`);
  console.log(`\nJSON: ${jsonOut}`);
  if (failed.length) process.exitCode = 1;
}

const invokedDirectly = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (invokedDirectly) main(process.argv);

export default { runMatch, aggregate, checkLimits, printReport, LIMITS };
