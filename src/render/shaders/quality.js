/**
 * quality.js — chave única de custo visual (perfil alto/baixo).
 *
 * Nasceu na tarefa 05 porque cada passe de arte novo (sombra de contato, rim light,
 * folhagem com alpha, grade de cor) precisa poder ser desligado junto quando o alvo
 * é a Iris Xe. Não é `params.js`: não é número de gameplay, é orçamento de render.
 *
 * Uso:
 *   import { QUALITY, setQualityProfile } from './shaders/quality.js';
 *   if (QUALITY.contactShadow) ...
 *   setQualityProfile('low');   // desliga o que custa e é secundário
 *
 * O perfil pode vir da URL (`?quality=low`), o que permite medir os dois no mesmo build.
 */

export const QUALITY_PRESETS = Object.freeze({
  high: Object.freeze({
    post: true,            // grade de cor no tone mapping
    rimLight: true,        // contorno âmbar nos campeões
    contactShadow: true,   // mancha de contato sob os atores
    shadows: true,         // shadow map do sol
    foliageCards: true,    // planos de folhagem com alpha cutout
    detailTextures: true,  // textura pintada de chão
    // 1536 → 1024 na tarefa 07. O passe de sombra de ±34 m era o item mais caro do
    // frame depois do chão: a ablação mediu 3–4 ms em 1536² e ~0,5 ms em 1024²
    // (fill puro, o PCF da passagem principal não muda). Texel 6,6 cm a ±34 m
    // continua lendo sombra de corpo; 2048 custava ~1 ms a mais por nada visível.
    shadowMapSize: 1024,
    // 08: normal de detalhe derivado + roughness/AO no material de prop. Custou
    // ~0,2 ms no pior caso medido (1 amostra de textura em ~15% dos pixels).
    surfaceDetail: true,
  }),
  low: Object.freeze({
    post: false,
    rimLight: false,
    contactShadow: false,
    shadows: true,         // sombra do sol é leitura, não enfeite: fica nos dois perfis
    foliageCards: false,
    detailTextures: true,
    // 768 no perfil baixo para continuar sendo o barato dos dois (o alto já é 1024)
    shadowMapSize: 768,
    surfaceDetail: false,
  }),
});

function profileFromLocation() {
  try {
    const q = new URLSearchParams(globalThis.location?.search ?? '').get('quality');
    if (q === 'low' || q === 'high') return q;
  } catch { /* sem location (Node/testes) */ }
  return 'high';
}

/** Estado mutável: os módulos leem as chaves, nunca o preset inteiro. */
export const QUALITY = { ...QUALITY_PRESETS.high, profile: profileFromLocation() };

export function setQualityProfile(name) {
  const preset = QUALITY_PRESETS[name] ?? QUALITY_PRESETS.high;
  Object.assign(QUALITY, preset, { profile: QUALITY_PRESETS[name] ? name : 'high' });
  return QUALITY;
}

setQualityProfile(QUALITY.profile);

export default QUALITY;
