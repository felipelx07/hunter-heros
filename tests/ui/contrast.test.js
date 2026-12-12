/**
 * contrast.test.js — a regra da tarefa 06: todo texto do HUD com pelo menos
 * 4.5:1 sobre o pior fundo possível.
 *
 * O pior fundo é o painel semi-transparente sobre uma cena clara (grama/areia
 * ao sol): para cada parada do gradiente, o teste compõe a cor sobre branco e
 * guarda a menor razão de contraste. Se alguém escurecer o painel, aumentar a
 * transparência ou trocar uma cor de texto, este teste acusa.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../../src/ui/style.css', import.meta.url), 'utf8');

/** Bloco :root → mapa de variáveis (chave com o "--", como no CSS). */
function rootVars() {
  const start = css.indexOf(':root');
  const block = css.slice(start, css.indexOf('}', start));
  const vars = new Map();
  for (const m of block.matchAll(/--([\w-]+):\s*([^;]+);/g)) vars.set(`--${m[1]}`, m[2].trim());
  return vars;
}

const VARS = rootVars();

/** '#abc' | '#aabbcc' | 'rgb(a)' → [r, g, b, a]. */
function parseColor(value) {
  const raw = String(value).trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(raw);
  if (hex) {
    let h = hex[1];
    if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    const n = parseInt(h.slice(0, 6), 16);
    const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, a];
  }
  const rgb = /rgba?\(([^)]+)\)/i.exec(raw);
  if (rgb) {
    const parts = rgb[1].split(',').map((p) => Number(p.trim()));
    return [parts[0], parts[1], parts[2], parts[3] ?? 1];
  }
  return null;
}

/** Resolve 'var(--x)' e devolve a cor. */
function color(value) {
  const varRef = /^var\(--([\w-]+)\)$/.exec(String(value).trim());
  const raw = varRef ? VARS.get(`--${varRef[1]}`) : value;
  const parsed = parseColor(raw);
  if (!parsed) throw new Error(`cor não resolvida: ${value}`);
  return parsed;
}

/** Compõe uma cor com alfa sobre um fundo opaco. */
function over(fg, bg = [255, 255, 255]) {
  const a = fg[3] ?? 1;
  return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a)];
}

function luminance(rgb) {
  const [r, g, b] = rgb.slice(0, 3).map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const l1 = luminance(a);
  const l2 = luminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

/** Todas as cores rgba() de um valor de CSS (ex.: um gradiente). */
function stopsOf(value) {
  return Array.from(String(value).matchAll(/rgba?\([^)]+\)|#[0-9a-f]{3,8}/gi)).map((m) => parseColor(m[0]));
}

/** Pior contraste de um texto sobre as paradas de um gradiente, composto sobre branco. */
function worstOn(value, textColor) {
  const stops = stopsOf(value);
  if (stops.length === 0) return contrast(over(textColor), [255, 255, 255]);
  return Math.min(...stops.map((s) => contrast(over(textColor, over(s)), over(s))));
}

/** Regra CSS de um seletor simples (primeira ocorrência de `background:`). */
function ruleBackground(selector) {
  const re = new RegExp(`${selector.replace('.', '\\.')}\\s*\\{[^}]*\\}`, 'i');
  const rule = re.exec(css);
  if (!rule) throw new Error(`regra não encontrada: ${selector}`);
  const bg = /background:\s*([^;]+);/i.exec(rule[0]);
  if (!bg) throw new Error(`background não encontrado em ${selector}`);
  return bg[1];
}

const PLAQUE = VARS.get('--plaque');
const MENU_BED = VARS.get('--menu-bed');
const VITAL = PLAQUE;
const SHIELD = VARS.get('--shield-text');
const WARN = '#60241a';
const FEED = ruleBackground('.feed__row');
const KEYS = ruleBackground('.hud__keys');

describe('contraste da interface sobre a superfície de leitura', () => {
  const cases = [
    ['nome do cartão', 'var(--parchment)', PLAQUE],
    ['classe do cartão', 'var(--amber-2)', PLAQUE],
    ['nível na etiqueta dourada', '#1b120a', 'linear-gradient(180deg, #f7d489, #e0a13c)'],
    ['rótulo "arma"', 'var(--muted)', PLAQUE],
    ['arma', 'var(--text)', PLAQUE],
    ['XP do cartão', 'var(--text)', PLAQUE],
    ['vida sobre a placa', '#fff3e2', VITAL],
    ['escudo do cartão', SHIELD, VITAL],
    ['rótulo de estatística (kits/armadura/abates)', 'var(--muted)', PLAQUE],
    ['valor de estatística', 'var(--parchment)', PLAQUE],
    ['unidade % da armadura', 'var(--amber-2)', PLAQUE],
    ['rótulo "TRIBUTOS VIVOS"', 'var(--parchment)', PLAQUE],
    ['tributos vivos', 'var(--gold-2)', PLAQUE],
    ['total de tributos', 'var(--muted)', PLAQUE],
    ['rótulo "ALIANÇA"', 'var(--parchment)', PLAQUE],
    ['grupo aliado', 'var(--alive)', PLAQUE],
    ['fase da cúpula', 'var(--gold)', PLAQUE],
    ['gás por segundo', 'var(--gas-text)', PLAQUE],
    ['relógio da partida', '#fdf3e0', PLAQUE],
    ['total da partida (/ 26:00)', 'var(--muted)', PLAQUE],
    ['rótulo "partida"', 'rgba(194, 173, 142, 0.95)', PLAQUE],
    ['rótulo "fecha em"', 'var(--muted)', PLAQUE],
    ['contagem até a cúpula fechar', 'var(--amber-2)', PLAQUE],
    ['aviso de cúpula fechando', '#ffe9d2', WARN],
    ['título do minimapa', 'var(--amber-2)', VARS.get('--label-bed')],
    ['legenda do minimapa', 'var(--text)', VARS.get('--label-bed')],
    ['tecla da habilidade', 'var(--gold-2)', VARS.get('--label-bed')],
    ['nome da habilidade', 'var(--text)', VARS.get('--label-bed')],
    ['recarga da habilidade', '#ffe9cf', VARS.get('--label-bed')],
    ['tecla do atalho', '#1b1208', 'linear-gradient(180deg, #f7d489, #e0a13c)'],
    ['rótulo do atalho', '#f0e2ca', KEYS],
    ['texto do feed', 'var(--text)', FEED],
    ['tempo relativo do feed', 'var(--muted)', FEED],
    ['abate no feed', 'var(--danger-2)', FEED],
    ['gás no feed', 'var(--gas-text)', FEED],
    ['item no feed', '#d8c07a', FEED],
    ['aliança no feed', '#a9c78a', FEED],
    ['patrocínio no feed', '#d9a2c4', FEED],
    ['veneno no feed', '#a6c46a', FEED],
    ['morte no feed', '#d9b39c', FEED],
    ['aviso no feed', 'var(--amber-2)', FEED],
    ['título do menu', 'var(--gold-2)', MENU_BED],
    ['texto de menu', 'var(--text)', MENU_BED],
    ['texto secundário de menu', 'var(--muted)', MENU_BED],
    ['rótulo de item de menu', 'var(--amber-2)', MENU_BED],
    ['botão primário', '#1a1108', 'linear-gradient(180deg, #f7d489, #e0a13c 55%, #d6984d)'],
    ['botão dourado', '#241708', 'linear-gradient(180deg, #e8c07a, #dcab61 60%, #d09851)'],
    ['botão de perigo', '#ffe9df', 'linear-gradient(180deg, #8e2d1b, #591a0f)'],
    ['linha morta do placar', 'var(--dead)', '#20160f'],
    ['linha selecionada do placar', 'var(--parchment)', '#3a2515'],
  ];

  it.each(cases)('%s tem pelo menos 4.5:1', (_label, fg, bg) => {
    const ratio = worstOn(bg, color(fg));
    expect(ratio).toBeGreaterThanOrEqual(4.5);
  });

  it('usa a escala de cinco tamanhos nos textos dos painéis', () => {
    const sizes = [...css.matchAll(/--type-[a-z]+:\s*(\d+)px/g)].map((m) => Number(m[1]));
    expect(sizes).toEqual([11, 13, 16, 22, 34]);
  });

  it('a cápsula da tecla usa texto escuro sobre dourado (razoável nos dois extremos)', () => {
    for (const gold of ['#f7d489', '#e0a13c']) {
      expect(contrast(color('#1b1208'), color(gold))).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('as dicas ficam sobre placa pintada, não sobre a cena', () => {
    expect(KEYS).toMatch(/rgba\(/);
    const minAlpha = Math.min(...stopsOf(KEYS).map((s) => s[3]));
    expect(minAlpha).toBeGreaterThanOrEqual(0.9);
  });

  it('o feed também é placa opaca o bastante para o vermelho do abate', () => {
    const minAlpha = Math.min(...stopsOf(FEED).map((s) => s[3]));
    expect(minAlpha).toBeGreaterThanOrEqual(0.88);
  });
});
