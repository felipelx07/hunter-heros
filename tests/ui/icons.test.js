// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { ABILITIES, CLASSES } from '../../src/core/params.js';
import {
  ABILITY_ACCENTS,
  CLASS_TINT,
  EVENT_TONES,
  ICON_KEYS,
  TYPE_PATHS,
  allIconSpecs,
  buildEventSprite,
  buildIcon,
  eventIconSpec,
  eventIconUse,
  iconSpec,
  setIconHref,
} from '../../src/ui/icons.js';

const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]/u;
const specs = allIconSpecs(ABILITIES);

describe('ícones das 24 habilidades', () => {
  it('gera 24 ícones: 6 classes × Q/W/E/R', () => {
    expect(specs).toHaveLength(24);
    expect(Object.keys(CLASSES)).toHaveLength(6);
    for (const classId of Object.keys(CLASSES)) {
      const doTime = specs.filter((s) => s.classId === classId);
      expect(doTime.map((s) => s.key)).toEqual(ICON_KEYS);
    }
  });

  it('nenhum ícone é igual ao outro (assinatura de cor + formas)', () => {
    const sigs = new Set(specs.map((s) => s.signature));
    expect(sigs.size).toBe(24);
  });

  it('a forma vem do tipo declarado em params.ABILITIES', () => {
    for (const s of specs) {
      expect(s.type).toBe(ABILITIES[s.classId][s.key].type);
      expect(TYPE_PATHS[s.type]).toBeTruthy();
    }
  });

  it('as 8 formas de tipo são desenhos distintos', () => {
    const shapes = Object.values(TYPE_PATHS).map((paths) => paths.map((p) => p.d).join('|'));
    expect(new Set(shapes).size).toBe(8);
  });

  it('cobre todo tipo usado pelo jogo (dash, escudo, projétil, área, armadilha, rajada)', () => {
    const used = new Set(specs.map((s) => s.type));
    for (const type of ['dash', 'self', 'projectile', 'line', 'area', 'ground', 'trap', 'aura']) {
      expect(used.has(type)).toBe(true);
    }
  });

  it('a cor vem da classe e as 6 classes têm cores distintas', () => {
    for (const s of specs) expect(s.color).toBe(CLASS_TINT[s.classId]);
    expect(new Set(Object.values(CLASS_TINT)).size).toBe(6);
  });

  it('cada habilidade tem pelo menos um acento de efeito', () => {
    for (const classId of Object.keys(CLASSES)) {
      for (const key of ICON_KEYS) {
        expect(ABILITY_ACCENTS[classId][key].length).toBeGreaterThan(0);
      }
    }
  });

  it('nada de emoji, nada de caractere solto: só caminho SVG', () => {
    for (const s of specs) {
      const all = s.paths.map((p) => `${p.d}`).join('');
      expect(EMOJI.test(all)).toBe(false);
      expect(EMOJI.test(s.name)).toBe(false);
      for (const p of s.paths) {
        expect(p.d.startsWith('M')).toBe(true);
        expect(p.d).not.toMatch(/NaN|undefined/);
        expect(p.mode === 'fill' || p.mode === 'stroke').toBe(true);
      }
    }
  });

  it('classId desconhecido cai num ícone válido, sem quebrar', () => {
    const s = iconSpec('inexistente', 'Q', { type: 'area', name: 'Teste' });
    expect(s.color).toBe(CLASS_TINT.vanguarda);
    expect(s.paths.length).toBeGreaterThan(1);
  });
});

describe('buildIcon', () => {
  it('monta <svg> com placa hexagonal + formas, oculto do leitor de tela', () => {
    const svg = buildIcon(iconSpec('cacadora', 'E', ABILITIES.cacadora.E));
    expect(svg.tagName.toLowerCase()).toBe('svg');
    const paths = Array.from(svg.children).filter((n) => n.tagName.toLowerCase() === 'path');
    // placa + forma do tipo + acentos (armadilha tem root e slow)
    expect(paths.length).toBeGreaterThan(3);
    expect(svg.getAttribute('viewBox')).toBe('0 0 32 32');
    expect(svg.getAttribute('aria-hidden')).toBe('true');
    // a placa é o mesmo hexágono da cúpula
    expect(paths[0].getAttribute('d')).toBe(iconSpec('cacadora', 'E', ABILITIES.cacadora.E).plate);
  });

  it('usa a cor da classe nas formas', () => {
    const svg = buildIcon(iconSpec('arcanista', 'R', ABILITIES.arcanista.R));
    const strokes = Array.from(svg.children).map((n) => n.getAttribute('stroke') ?? n.getAttribute('fill'));
    expect(strokes).toContain(CLASS_TINT.arcanista);
  });

  it('respeita o tamanho pedido', () => {
    const svg = buildIcon(iconSpec('vanguarda', 'Q', ABILITIES.vanguarda.Q), { size: 34 });
    expect(svg.getAttribute('width')).toBe('34');
    expect(svg.getAttribute('height')).toBe('34');
  });
});

describe('ícones do feed', () => {
  it('tem desenho para todo tom usado pelas linhas', () => {
    for (const tone of EVENT_TONES) {
      const spec = eventIconSpec(tone);
      expect(spec.paths.length).toBeGreaterThan(0);
      expect(spec.color).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  it('tom desconhecido cai no ponto neutro', () => {
    expect(eventIconSpec('nao-existe').key).toBe('plain');
  });

  it('o sprite define um símbolo por tom, uma vez só', () => {
    const sprite = buildEventSprite();
    const defs = Array.from(sprite.children).find((n) => n.tagName.toLowerCase() === 'defs');
    const ids = Array.from(defs.children).map((n) => n.id);
    expect(ids).toEqual(EVENT_TONES.map((t) => `hh-events-${t}`));
  });

  it('<use> aponta para o símbolo e só reescreve quando o tom muda', () => {
    const icon = eventIconUse('kill');
    expect(icon.dataset.tone).toBe('kill');
    const use = icon.firstElementChild;
    expect(use.tagName.toLowerCase()).toBe('use');
    expect(use.getAttribute('href')).toBe('#hh-events-kill');
    expect(setIconHref(icon, 'kill')).toBe(false);
    expect(setIconHref(icon, 'gold')).toBe(true);
    expect(use.getAttribute('href')).toBe('#hh-events-gold');
    expect(icon.dataset.tone).toBe('gold');
  });
});
