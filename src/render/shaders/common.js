/**
 * common.js — trechos de GLSL compartilhados pelos shaders do mundo.
 *
 * Regra de ouro: nenhum número de gameplay aqui. Estes shaders descrevem apenas
 * pintura (paleta de docs/12), animação de água/névoa e a máscara de visão.
 * Nada de `import` de `core/` além de `params.js` no JS que monta os uniforms.
 */

/** Ruído de valor 2D — barato e suficiente para pinceladas (Iris Xe). */
export const GLSL_NOISE = /* glsl */ `
float hhHash21( vec2 p ) {
  p = fract( p * vec2( 123.34, 456.21 ) );
  p += dot( p, p + 45.32 );
  return fract( p.x * p.y );
}

float hhValueNoise( vec2 p ) {
  vec2 i = floor( p );
  vec2 f = fract( p );
  f = f * f * ( 3.0 - 2.0 * f );
  float a = hhHash21( i );
  float b = hhHash21( i + vec2( 1.0, 0.0 ) );
  float c = hhHash21( i + vec2( 0.0, 1.0 ) );
  float d = hhHash21( i + vec2( 1.0, 1.0 ) );
  return mix( mix( a, b, f.x ), mix( c, d, f.x ), f.y );
}

float hhFbm( vec2 p ) {
  float v = 0.0;
  float a = 0.5;
  for ( int i = 0; i < 3; i ++ ) {
    v += a * hhValueNoise( p );
    p = p * 2.03 + vec2( 17.1, 9.7 );
    a *= 0.5;
  }
  return v;
}

float hhFbm4( vec2 p ) {
  float v = 0.0;
  float a = 0.5;
  for ( int i = 0; i < 4; i ++ ) {
    v += a * hhValueNoise( p );
    p = p * 2.01 + vec2( 11.3, 23.9 );
    a *= 0.5;
  }
  return v;
}
`;

/** Paleta do palco (docs/12): dessaturada, terrosa, com acentos âmbar. */
export const PALETTE = Object.freeze({
  // palco
  earth: 0x3a3329,
  earthLight: 0x54483a,
  moss: 0x4c5237,
  mossLight: 0x606a42,
  stone: 0x6b665c,
  stoneDark: 0x4a463f,
  rust: 0x6e4128,
  rustLight: 0x8a5533,
  ocre: 0x8a6a3d,
  // acentos
  orange: 0xe2701f,
  amber: 0xe8a33d,
  gold: 0xd9b25f,
  // cúpula tóxica (laranja, nunca verde-limão)
  toxicDeep: 0xff4a08,
  toxicMid: 0xff7a1e,
  toxicEdge: 0xffc066,
  // céu de fim de tarde poeirento
  skyZenith: 0x27313c,
  skyMid: 0x4a4a48,
  skyHorizon: 0xb1713c,
  skyHaze: 0x8a6a4e,
  sun: 0xffd79a,
  // água de rio/lago: azul-esverdeado com espuma
  // 08: dessaturada e puxada para o verde-oliva do palco (o lago era o único
  // elemento de matiz 180-190° num quadro de 60-90°). Continua azul-esverdeada.
  waterDeep: 0x21322f,
  waterShallow: 0x35534a,
  waterFoam: 0xd6d2bd,
  // névoa de guerra
  fogTint: 0x05070a,
});

/**
 * Céu e horizonte compartilham a mesma função: água e cúpula usam como
 * "reflexo" falso, mantendo a unidade de pintura sem environment map.
 */
export const GLSL_SKY_GRADIENT = /* glsl */ `
vec3 hhSkyGradient( vec3 dir ) {
  float y = clamp( dir.y * 0.5 + 0.5, 0.0, 1.0 );
  // Tarefa 08 — o horizonte era (0.694, 0.443, 0.235): matiz 27°, um ferrugem
  // saturado que não existe em nenhum outro lugar do palco (o chão mede 81° de
  // matiz). Depois de medir o céu visível (hue 26°, sat 0,55) e o chão (hue 81°,
  // sat 0,43), o horizonte foi para (0.545, 0.505, 0.255) — matiz 52° — e o céu
  // passou a pertencer à mesma família de cor do piso. O zênite continua frio: é o
  // contraste quente/frio de docs/12, e ele quase não aparece no enquadramento.
  vec3 zenith = vec3( 0.162, 0.190, 0.216 );
  vec3 mid    = vec3( 0.286, 0.288, 0.262 );
  vec3 horizon = vec3( 0.545, 0.505, 0.255 );
  vec3 below  = vec3( 0.150, 0.142, 0.108 );

  vec3 col = mix( mid, zenith, smoothstep( 0.52, 1.0, y ) );
  col = mix( horizon, col, smoothstep( 0.50, 0.62, y ) );
  col = mix( below, col, smoothstep( 0.40, 0.50, y ) );

  // poeira quente acumulada perto do horizonte (mesma família do horizonte novo)
  float haze = exp( -pow( ( y - 0.5 ) * 9.0, 2.0 ) );
  col = mix( col, vec3( 0.520, 0.470, 0.315 ), haze * 0.35 );
  return col;
}
`;
