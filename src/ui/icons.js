/**
 * icons.js — ícones procedurais (SVG inline) das 24 habilidades e do feed.
 *
 * Regra da tarefa 06: nada de emoji, nada de arquivo externo. Cada habilidade
 * tem um ícone próprio, montado a partir de duas camadas:
 *
 *   1. FORMA DO TIPO (`type` de params.ABILITIES): dash, self, projectile,
 *      line, area, ground, trap, aura. É o que diz "isto é um avanço", "isto é
 *      uma área", "isto é uma armadilha".
 *   2. ACENTO DO EFEITO: escudo, atordoamento, cura, invisibilidade, chuva,
 *      execução... É o que diferencia Q de W da mesma classe sem precisar ler
 *      o nome.
 *
 * A cor vem da classe (`CLASS_TINT`), então o slot Q/W/E/R tem sempre a mesma
 * família de cor do campeão. A placa hexagonal é a mesma silhueta da cúpula.
 *
 * Tudo é dado puro (`iconSpec`) + um construtor de DOM (`buildIcon`), o que
 * deixa os testes verificarem forma, cor e unicidade sem layout.
 */

/** Paleta por classe (docs/12: ferrugem, âmbar, dourado, verde, azul, violeta). */
export const CLASS_TINT = Object.freeze({
  vanguarda: '#e2603b',
  cacadora: '#a8cf74',
  batedor: '#79c0dd',
  arcanista: '#b78ff0',
  lanceiro: '#f2c46b',
  assassino: '#e0648f',
});

/** Cores fixas por tipo de evento do feed (fundo escuro, tudo ≥ 4.5:1). */
export const EVENT_TINT = Object.freeze({
  kill: '#f06a45',
  death: '#c9a58f',
  gas: '#e56d2c',
  warn: '#f0b95e',
  item: '#e8cd8a',
  gold: '#f7d489',
  social: '#b7d69a',
  sponsor: '#e0a2c4',
  poison: '#b7d183',
  plain: '#d9c8ae',
});

const NS = 'http://www.w3.org/2000/svg';
/** Placa hexagonal de 32×32 (mesma silhueta da arena/cúpula). */
export const HEX_PLATE = 'M16 1.6 L27.9 8.5 L27.9 23.5 L16 30.4 L4.1 23.5 L4.1 8.5 Z';

const stroke = (d, w = 2, extra = null) => ({ d, mode: 'stroke', w, ...extra });
const fill = (d, extra = null) => ({ d, mode: 'fill', ...extra });
const dashed = (d, dash, w = 2) => ({ d, mode: 'stroke', w, dash });

/** Camada 1 — forma do tipo. Lida de longe, é o "o que isto faz". */
export const TYPE_PATHS = Object.freeze({
  dash: [stroke('M9 8 L17 16 L9 24', 2.2), stroke('M17 8 L25 16 L17 24', 2.2)],
  self: [stroke('M16 7.6 L23 11.7 L23 20.3 L16 24.4 L9 20.3 L9 11.7 Z', 2)],
  projectile: [stroke('M7.5 16 H19.5', 2), fill('M15 10 L23 16 L15 22 Z')],
  line: [fill('M8.6 9 L23.4 13.6 L23.4 18.4 L8.6 23 Z')],
  area: [stroke('M16 8.4 A7.6 7.6 0 1 1 15.99 8.4 Z', 2), stroke('M16 13 A3 3 0 1 1 15.99 13 Z', 1.6)],
  ground: [dashed('M16 8.4 A7.6 7.6 0 1 1 15.99 8.4 Z', '2 2.6', 2), fill('M16 16 m-1.4 0 a1.4 1.4 0 1 1 2.8 0 a1.4 1.4 0 1 1 -2.8 0')],
  trap: [stroke('M10.5 10.5 L21.5 21.5', 2.2), stroke('M21.5 10.5 L10.5 21.5', 2.2), stroke('M16 6.6 V9.4', 1.8), stroke('M16 22.6 V25.4', 1.8)],
  aura: [dashed('M16 16 m-9.6 0 a9.6 9.6 0 1 1 19.2 0', '1.6 2.4', 1.8), stroke('M16 16 m-6 0 a6 6 0 1 1 12 0', 1.8), stroke('M16 16 m-2.7 0 a2.7 2.7 0 1 1 5.4 0', 1.8)],
});

/** Camada 2 — acento do efeito. Sempre pequeno, no canto, para não poluir. */
const ACCENTS = Object.freeze({
  stun: [fill('M23.4 5.6 l1.15 2.35 2.5 .36 -1.85 1.8 .45 2.5 -2.25 -1.2 -2.25 1.2 .45 -2.5 -1.85 -1.8 2.5 -.36 z')],
  shield: [stroke('M7.4 18.4 L10.8 16.9 L10.8 22.4 L9.1 24.2 L7.4 22.4 Z', 1.4)],
  speed: [stroke('M5 11.8 H10.6', 1.6), stroke('M4.2 16 H9.6', 1.6), stroke('M5 20.2 H9.8', 1.6)],
  reduction: [fill('M7.2 11.4 A4.8 4.8 0 0 1 7.2 20.6 Z', { opacity: 0.9 })],
  quake: [stroke('M9.4 24.6 q 3.3 1.7 6.6 0 q 3.3 -1.7 6.6 0', 1.5), stroke('M11 27.2 q 2.5 1.2 5 0 q 2.5 -1.2 5 0', 1.2)],
  impact: [fill('M16 16 m-2.1 0 a2.1 2.1 0 1 1 4.2 0 a2.1 2.1 0 1 1 -4.2 0'), stroke('M16 10.6 V12.8', 1.6), stroke('M16 19.2 V21.4', 1.6), stroke('M10.6 16 H12.8', 1.6), stroke('M19.2 16 H21.4', 1.6)],
  leap: [stroke('M20.4 6.6 q 4.4 4.8 0 9.4', 1.6), stroke('M20.4 16 l-2.3 -2.3 M20.4 16 l2.3 -2.3', 1.5)],
  root: [stroke('M6.6 10 H11.4', 1.6), stroke('M6.6 15.2 H11.4', 1.6), stroke('M10.2 9.2 V16', 1.6)],
  slow: [stroke('M8.6 21.6 l1.4 2.8', 1.5), stroke('M12.6 21.6 l1.4 2.8', 1.5), stroke('M16.6 21.6 l1.4 2.8', 1.5)],
  dps: [stroke('M9.6 6.8 l-1.1 3.2', 1.5), stroke('M13.6 6.8 l-1.1 3.2', 1.5), stroke('M17.6 6.8 l-1.1 3.2', 1.5)],
  rain: [stroke('M23.4 6.4 l-2.1 3.8', 1.5), stroke('M26 9.6 l-2.1 3.8', 1.5), stroke('M23 13 l-2.1 3.8', 1.5)],
  eye: [stroke('M8.4 8.4 q 7.6 -4.4 15.2 0', 1.5), stroke('M8.4 8.4 q 7.6 4.4 15.2 0', 1.5), fill('M16 8.4 m-1.3 0 a1.3 1.3 0 1 1 2.6 0 a1.3 1.3 0 1 1 -2.6 0')],
  invisible: [dashed('M8.4 8.4 q 7.6 -4.4 15.2 0', '1.4 2', 1.5), dashed('M8.4 8.4 q 7.6 4.4 15.2 0', '1.4 2', 1.5)],
  scan: [stroke('M6.6 12.4 A4.4 4.4 0 0 1 6.6 4.4', 1.5), stroke('M9.8 12 q 2.2 -2 4.4 -4.4', 1.2)],
  ring: [dashed('M16 16 m-12 0 a12 12 0 1 1 24 0', '1.2 3', 1.4)],
  blast: [fill('M16 16 m-2.6 0 a2.6 2.6 0 1 1 5.2 0 a2.6 2.6 0 1 1 -5.2 0'), stroke('M16 9.4 l1.5 2.6 M22.6 16 l-2.6 1.5 M16 22.6 l-1.5 -2.6 M9.4 16 l2.6 -1.5', 1.4)],
  heal: [stroke('M9.2 8.6 H13.6', 1.8), stroke('M11.4 6.4 V10.8', 1.8)],
  cloud: [fill('M8 19.6 a2.4 2.4 0 0 1 .6 -4.7 a3.4 3.4 0 0 1 6.5 -.8 a2.6 2.6 0 0 1 .9 5.5 Z', { opacity: 0.85 })],
  channel: [stroke('M16 16 m-11 0 a11 11 0 1 1 22 0', 1.3, { dash: '0.9 2.6' })],
  counter: [stroke('M19.4 17 L22.6 15.6 L22.6 21 L21 22.6 L19.4 21 Z', 1.4), stroke('M18 24.6 L22.8 20.6', 1.3)],
  execute: [stroke('M10.6 22.4 l3 3 M13.6 22.4 l3 3', 1.6), stroke('M16 26.4 V21.6', 1.2)],
  shadow: [dashed('M7.4 20.6 L14.6 6.8', '1.6 2.2', 1.6)],
  blade: [fill('M20.6 20.8 L26.4 15 L24.6 13.2 L18.8 19 Z'), fill('M18.4 9.4 L23.2 14.2 L25 12.4 L20.2 7.6 Z')],
});

/**
 * Acentos por habilidade. A escolha segue o efeito real de params.ABILITIES:
 * stun vira estrela, shield vira escudo, invisibilidade vira olho tracejado.
 */
export const ABILITY_ACCENTS = Object.freeze({
  vanguarda: { Q: ['stun'], W: ['shield'], E: ['speed', 'reduction'], R: ['quake', 'stun'] },
  cacadora: { Q: ['impact'], W: ['leap'], E: ['root', 'slow'], R: ['rain', 'dps'] },
  batedor: { Q: ['eye'], W: ['invisible'], E: ['scan'], R: ['ring', 'eye'] },
  arcanista: { Q: ['blast'], W: ['heal'], E: ['cloud'], R: ['channel', 'dps'] },
  lanceiro: { Q: ['impact'], W: ['counter'], E: ['slow'], R: ['execute'] },
  assassino: { Q: ['impact'], W: ['shadow'], E: ['cloud', 'invisible'], R: ['execute', 'blade'] },
});

/** Ordem canônica dos slots. */
export const ICON_KEYS = Object.freeze(['Q', 'W', 'E', 'R']);

/**
 * Especificação de um ícone de habilidade.
 * @param {string} classId
 * @param {'Q'|'W'|'E'|'R'} key
 * @param {{type?: string, name?: string}} [ability]
 * @returns {{classId: string, key: string, type: string, color: string, name: string, plate: string, paths: Array<object>, signature: string}}
 */
export function iconSpec(classId, key, ability = null) {
  const type = ability?.type && TYPE_PATHS[ability.type] ? ability.type : 'self';
  const accents = (ABILITY_ACCENTS[classId]?.[key] ?? []).filter((a) => ACCENTS[a]);
  const paths = [...TYPE_PATHS[type], ...accents.flatMap((a) => ACCENTS[a])];
  const color = CLASS_TINT[classId] ?? CLASS_TINT.vanguarda;
  const spec = {
    classId,
    key,
    type,
    color,
    name: ability?.name ?? '—',
    plate: HEX_PLATE,
    paths,
    accents,
  };
  spec.signature = `${color}|${type}|${paths.map((p) => `${p.mode}:${p.d}`).join(';')}`;
  return spec;
}

/**
 * As 24 especificações, na ordem classe × Q/W/E/R.
 * @param {Record<string, any>} abilities ABILITIES de params.js
 */
export function allIconSpecs(abilities) {
  const out = [];
  for (const [classId, table] of Object.entries(abilities)) {
    for (const key of ICON_KEYS) out.push(iconSpec(classId, key, table?.[key] ?? null));
  }
  return out;
}

/** Cria um `<path>` de SVG. */
function svgPath(doc, spec, { color, opacity = 1, width = 2 } = {}) {
  const node = doc.createElementNS(NS, 'path');
  node.setAttribute('d', spec.d);
  if (spec.mode === 'fill') {
    node.setAttribute('fill', color);
    node.setAttribute('stroke', 'none');
  } else {
    node.setAttribute('fill', 'none');
    node.setAttribute('stroke', color);
    node.setAttribute('stroke-width', String(spec.w ?? width));
    node.setAttribute('stroke-linecap', 'round');
    node.setAttribute('stroke-linejoin', 'round');
  }
  if (spec.dash) node.setAttribute('stroke-dasharray', spec.dash);
  if (spec.opacity != null) node.setAttribute('fill-opacity', String(spec.opacity));
  if (opacity !== 1) node.setAttribute('opacity', String(opacity));
  return node;
}

/**
 * Monta o SVG de um ícone. Uma vez por slot (o HUD não recria por frame).
 * @param {object} spec saída de iconSpec/eventIconSpec
 * @param {{size?: number, plate?: boolean, title?: string}} [options]
 * @returns {SVGElement}
 */
export function buildIcon(spec, { size = 32, plate = true, title = '' } = {}) {
  const doc = document;
  const svg = doc.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 32 32');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('class', 'icon');
  svg.setAttribute('role', title ? 'img' : 'presentation');
  if (title) svg.setAttribute('aria-label', title);
  else svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');

  if (plate) {
    const plateNode = doc.createElementNS(NS, 'path');
    plateNode.setAttribute('d', HEX_PLATE);
    plateNode.setAttribute('fill', spec.color);
    plateNode.setAttribute('fill-opacity', '0.14');
    plateNode.setAttribute('stroke', spec.color);
    plateNode.setAttribute('stroke-opacity', '0.45');
    plateNode.setAttribute('stroke-width', '1');
    svg.append(plateNode);
  }
  for (const path of spec.paths) svg.append(svgPath(doc, path, { color: spec.color }));
  return svg;
}

/** Ícone de habilidade já montado (usa o `type` real da habilidade). */
export function abilityIcon(classId, key, ability, options) {
  return buildIcon(iconSpec(classId, key, ability), options);
}

// ---------------------------------------------------------------- feed -------

/** Ícones do feed: um por família de evento. Simples de ler a 12 px. */
const EVENT_PATHS = Object.freeze({
  kill: [stroke('M8 8 L24 24', 2.4), stroke('M24 8 L16.6 15.4', 2.4), stroke('M15 16.6 L11.2 20.4', 1.6, { dash: '2 1.6' })],
  death: [stroke('M11 26 V13.5 A5 5 0 0 1 21 13.5 V26', 2), stroke('M8.6 26 H23.4', 1.8), stroke('M14 17 H18', 1.6)],
  gas: [fill('M7 22.6 a3.4 3.4 0 0 1 .8 -6.6 a4.8 4.8 0 0 1 9.1 -1.2 a3.6 3.6 0 0 1 1.3 7.8 Z', { opacity: 0.9 }), stroke('M20 23.4 q 3 1.4 5 0', 1.6)],
  warn: [fill('M16 5.6 L28 26 H4 Z', { opacity: 0.9 }), stroke('M16 13 V19', 1.8), fill('M16 21.4 m-1 0 a1 1 0 1 1 2 0 a1 1 0 1 1 -2 0', { opacity: 0.85 })],
  item: [stroke('M6.6 13.4 L16 8 L25.4 13.4 V24 L16 28 L6.6 24 Z', 1.8), stroke('M6.6 13.4 L16 18.4 L25.4 13.4', 1.4), stroke('M16 18.4 V28', 1.2)],
  gold: [stroke('M16 6 L19 14 L27.2 14 L20.6 19 L23.2 27 L16 22 L8.8 27 L11.4 19 L4.8 14 L13 14 Z', 1.8)],
  social: [stroke('M11 16 m-4.4 0 a4.4 4.4 0 1 1 8.8 0', 1.8), stroke('M21 16 m-4.4 0 a4.4 4.4 0 1 1 8.8 0', 1.8)],
  sponsor: [stroke('M8 12 A8 5.4 0 0 1 24 12', 1.8), stroke('M16 12 V24', 1.4), stroke('M12.6 24 H19.4', 1.4), stroke('M16 12 L11 16.4 M16 12 L21 16.4', 1.2)],
  poison: [stroke('M16 27 V14', 1.8), fill('M16 15.6 q -7 -1 -8.4 -7.6 q 7.4 -.6 8.4 7.6 z'), fill('M16 19.8 q 7 -1 8.4 -7.6 q -7.4 -.6 -8.4 7.6 z')],
  plain: [fill('M16 16 m-2.6 0 a2.6 2.6 0 1 1 5.2 0 a2.6 2.6 0 1 1 -5.2 0')],
});

/**
 * Ícone de evento do feed (sem placa: fica sobre a linha já pintada).
 * @param {string} tone tom do evento ('kill', 'gas', 'gold', ...)
 */
export function eventIconSpec(tone) {
  const key = EVENT_PATHS[tone] ? tone : 'plain';
  const color = EVENT_TINT[key] ?? EVENT_TINT.plain;
  const paths = EVENT_PATHS[key];
  return { classId: 'event', key, type: key, color, name: key, plate: HEX_PLATE, paths, accents: [], signature: `event:${key}` };
}

/** Monta o ícone do feed. */
export function eventIcon(tone, options = { size: 12 }) {
  return buildIcon(eventIconSpec(tone), { plate: false, ...options });
}

/** Lista de tons que têm ícone próprio (ordem estável para o sprite). */
export const EVENT_TONES = Object.freeze(Object.keys(EVENT_PATHS));

/**
 * Sprite `<symbol>` com todos os ícones de evento. Montado uma vez no feed;
 * cada linha usa `<use href="#hh-ev-<tom>">`, então trocar de evento custa um
 * atributo, não um nó novo.
 * @param {{id?: string}} [options]
 */
export function buildEventSprite({ id = 'hh-events' } = {}) {
  const doc = document;
  const svg = doc.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'feed__sprite');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('width', '0');
  svg.setAttribute('height', '0');
  svg.dataset.sprite = id;
  const defs = doc.createElementNS(NS, 'defs');
  for (const tone of EVENT_TONES) {
    const spec = eventIconSpec(tone);
    const symbol = doc.createElementNS(NS, 'symbol');
    symbol.setAttribute('id', `${id}-${tone}`);
    symbol.setAttribute('viewBox', '0 0 32 32');
    for (const path of spec.paths) symbol.append(svgPath(doc, path, { color: spec.color }));
    defs.append(symbol);
  }
  svg.append(defs);
  return svg;
}

/**
 * `<svg><use>` apontando para um símbolo do sprite. O href é trocado por
 * `setIconHref` quando o tom do evento muda.
 */
export function eventIconUse(tone = 'plain', { size = 12, id = 'hh-events' } = {}) {
  const doc = document;
  const svg = doc.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'feed__icon');
  svg.setAttribute('viewBox', '0 0 32 32');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const use = doc.createElementNS(NS, 'use');
  use.setAttribute('href', `#${id}-${tone}`);
  use.setAttribute('xlink:href', `#${id}-${tone}`);
  svg.append(use);
  svg.dataset.tone = tone;
  return svg;
}

/** Troca o símbolo de um ícone `<use>` só quando o tom muda. */
export function setIconHref(svg, tone, id = 'hh-events') {
  if (!svg || svg.dataset.tone === tone) return false;
  const use = svg.firstElementChild;
  if (!use) return false;
  use.setAttribute('href', `#${id}-${tone}`);
  use.setAttribute('xlink:href', `#${id}-${tone}`);
  svg.dataset.tone = tone;
  return true;
}

export default { iconSpec, buildIcon, abilityIcon, eventIconSpec, eventIcon, allIconSpecs, buildEventSprite, eventIconUse, setIconHref };
