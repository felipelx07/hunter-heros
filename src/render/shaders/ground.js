/**
 * ground.js — material pintado do chão.
 *
 * Decisão: MeshStandardMaterial + `onBeforeCompile` (e não ShaderMaterial) para
 * continuar recebendo as luzes de `scene.js` e o tone mapping do renderer.
 *
 * Duas camadas, na ordem em que o olho lê (tarefa 05):
 *  1. **Textura pintada** (`assets/textures/arena_ground.png`, recortada e reamostrada
 *     por `v2/tools/prepare-art-textures.py`): grão de terra/molho em tile espelhado,
 *     normalizado para multiplicar a cor do bioma sem escurecer o chão inteiro.
 *  2. **Procedimento** (ruído de valor): pinceladas grandes, trilha ocre em r≈30 e
 *     contraste tonal por bioma (`aBiome`), que é o que separa a clareira quente da
 *     mata escura e fria. O detalhe fino é atenuado por `fwidth` (sem isso, em ângulo
 *     rasante o ruído vira moiré/grade — achado da 03).
 *
 * A textura é opcional (`uGroundReady`): em Node/testes o material monta sem ela e a
 * pintura procedural continua valendo.
 */
import * as THREE from 'three';
import { GLSL_NOISE, PALETTE } from './common.js';
import { patchMaterialForFog } from './fog.js';

export const GROUND_TEXTURE_URL = '/assets/textures/arena_ground.jpg';

/**
 * Ganho único de albedo do chão (tarefa 07) — espelha `GROUND_ALBEDO_GAIN` de
 * `world.js`, que já multiplica as cores de vértice. Aqui ele levanta os TINTS do
 * shader (mata/ocre) junto, senão o mix para o tom de mata voltaria a puxar o chão
 * para o quase-preto justamente onde o bioma é fechado.
 */
export const GROUND_TINT_GAIN = 2.75;

// `vFogXZ` é injetado por patchMaterialForFog (shaders/fog.js) e carrega a
// posição de mundo em XZ — reaproveitada aqui para a pintura procedural.
const FRAG_PARS = /* glsl */ `
uniform float uTime;
uniform float uArenaRadius;
uniform vec3 uMossTint;
uniform vec3 uOcreTint;
uniform vec3 uCharTint;
uniform sampler2D uGroundMap;
uniform float uGroundReady;
uniform float uGroundScale;
varying vec3 vBiome;
`;

const VERT_BIOME_PARS = /* glsl */ `
attribute vec3 aBiome;
varying vec3 vBiome;
`;

const VERT_BIOME = /* glsl */ `
  vBiome = aBiome;
`;

const FRAG_COLOR = /* glsl */ `
#include <color_fragment>

{
  vec2 wp = vFogXZ;
  float r = length( wp );

  // Pegada de um pixel em metros (derivadas): decide se o grão fino ainda existe
  // na tela. TEM de ser calculado fora dos branches — derivada dentro de branch é
  // indefinida no GLSL ES.
  float detailFade = 1.0 - smoothstep( 0.04, 0.35, length( fwidth( wp ) ) );

  // pinceladas grandes em 2 oitavas: a terceira do hhFbm só acrescentava detalhe
  // de ~0,4 m, invisível a 1 m/texel, e custava 1 textura de ruído no chão inteiro
  // (tarefa 07 — o chão é o fragmento mais caro do frame, ver 07-art-fix.md).
  float broad = hhValueNoise( wp * 0.075 + vec2( 3.1, -1.7 ) ) * 0.58
              + hhValueNoise( wp * 0.152 + vec2( 5.7, -3.3 ) ) * 0.29;

  diffuseColor.rgb *= 0.72 + 0.58 * broad;
  diffuseColor.rgb = mix( diffuseColor.rgb, uMossTint, smoothstep( 0.50, 0.82, broad ) * 0.38 );

  // --- variação MACRO (tarefa 08) ------------------------------------------
  // A 0,075 ciclos/m o pincel mais largo é de 13 m: o chão lia um valor só em toda a
  // metade da tela. Esta oitava em 62 m (0,016) é o que dá "regiões" — um manchão de
  // terra batida, um de musgo — e é ela que faz o olho percorrer o piso em vez de
  // atravessá-lo. Custo: 1 chamada de ruído (a do anel de trilha foi reaproveitada,
  // então o total de ruído no chão NÃO subiu).
  float macro = hhValueNoise( wp * 0.016 + vec2( -2.3, 4.1 ) );
  diffuseColor.rgb *= 0.90 + 0.19 * macro;
  diffuseColor.rgb = mix(
    diffuseColor.rgb,
    uMossTint * 0.96,
    smoothstep( 0.56, 0.94, macro ) * 0.26
  );

  // --- grão fino + textura pintada: só perto -------------------------------
  // Em ângulo rasante o grão de 3,4 ciclos/m vira moiré, e a textura de 11 m vira
  // ruído de minificação: os dois só valem na pegada pequena. Antes isso era um
  // mix que ainda CALCULAVA tudo; agora é branch e o chão distante custa ~1/3.
  if ( detailFade > 0.02 ) {
    float fine = hhValueNoise( wp * 0.62 );
    float speck = hhValueNoise( wp * 3.4 + vec2( uTime * 0.01, 0.0 ) );
    diffuseColor.rgb *= mix( 1.0, 0.92 + 0.16 * fine, detailFade );
    diffuseColor.rgb *= mix( 1.0, 0.94 + 0.10 * speck, detailFade );

    if ( uGroundReady > 0.5 ) {
      vec2 uvA = wp * uGroundScale;
      vec2 uvB = wp * ( uGroundScale * 2.7 ) + vec2( 0.31, 0.17 );
      // a textura entra como sRGB (decodificação do hardware, sem pow no shader);
      // o ganho 11.0 normaliza o asset, que é escuro (média ~0,06 linear).
      vec3 tA = texture2D( uGroundMap, uvA ).rgb;
      vec3 tB = texture2D( uGroundMap, uvB ).rgb;
      vec3 paint = mix( tA, tB, 0.34 ) * 11.0;
      // dessatura a cor da textura para o matiz continuar sendo o do bioma
      float pL = dot( paint, vec3( 0.3333 ) );
      paint = mix( vec3( pL ), paint, 0.45 );
      paint = clamp( paint, vec3( 0.55 ), vec3( 1.45 ) );
      diffuseColor.rgb *= mix( vec3( 1.0 ), paint, 0.62 * detailFade );
    }
  }

  // --- contraste tonal por bioma (docs/12) ----------------------------------
  // aBiome = (mata, rocha, ruínas); o centro fica neutro e é tratado abaixo.
  diffuseColor.rgb *= mix( vec3( 1.0 ), vec3( 0.74, 0.82, 0.94 ), vBiome.x * 0.85 );
  diffuseColor.rgb *= mix( vec3( 1.0 ), vec3( 1.12, 1.07, 1.00 ), vBiome.y * 0.85 );
  diffuseColor.rgb *= mix( vec3( 1.0 ), vec3( 1.10, 1.02, 0.92 ), vBiome.z * 0.85 );

  // --- TRILHAS (tarefa 08): anel em r≈30 + 6 raios do centro à cerca ----------
  // Antes existia só o anel, quebrado por uma chamada de ruído própria. Agora o anel
  // e os raios se quebram pela MESMA oitava 'broad' (que já estava calculada), então
  // o sistema de trilhas custa 0 ruído novo e as quebras coincidem — o anel e os
  // raios se encontram, como caminho de gente e não como decalque.
  float pathR = 30.0;
  float ang = atan( wp.y, wp.x );
  float ringMask = 1.0 - smoothstep( 1.2, 3.2, abs( r - pathR ) );
  ringMask *= smoothstep( 0.24, 0.46, broad );

  // um raio por lado do hexágono; r*ângulo mede a distância ao raio em METROS,
  // então a trilha tem a mesma largura perto e longe do centro.
  float sector = ang * ( 3.0 / 3.14159265 );
  float spokeD = abs( fract( sector + 0.5 ) - 0.5 ) * ( 3.14159265 / 3.0 ) * r;
  float spokeMask = 1.0 - smoothstep( 1.1, 2.8, spokeD );
  spokeMask *= smoothstep( 5.0, 11.0, r )
             * ( 1.0 - smoothstep( uArenaRadius - 7.0, uArenaRadius - 1.5, r ) );
  spokeMask *= smoothstep( 0.34, 0.62, broad );

  float trail = max( ringMask, spokeMask );
  // Para caminho ler a 30-40 m o valor não serve (a 0,44 de mistura e +5% de valor a
  // inspeção não achava trilha; a 0,58 e +9% o quadro inteiro subia de 78,9 para
  // 83,1 de luma e as trilhas continuavam "mancha"). O que separa caminho de pasto é
  // SATURAÇÃO: a terra é ocre dessaturado, a grama não. Então a trilha puxa o ocre
  // para o cinza-terra e o valor fica quase no lugar.
  float trailL = dot( diffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
  vec3 trailCol = mix( uOcreTint * 0.86, vec3( trailL * 1.12 ), 0.55 );
  diffuseColor.rgb = mix( diffuseColor.rgb, trailCol, trail * 0.62 );
  diffuseColor.rgb *= 1.0 + 0.02 * trail;

  // --- HIERARQUIA ESPACIAL: praça clara → miolo neutro → borda escura ---------
  // O olho tem de cair na Cornucópia e depois subir pela trilha; a borda do hexágono
  // (onde fica a cerca) não pode competir. Três bandas de valor, não uma.
  // A borda da praça é deslocada pelo ruído (raio "torcido"): o disco tinha uma
  // circunferência perfeita de 13,5 m e lia como adesivo redondo no chão (achado da
  // inspeção da 08). Com o raio perturbado pelos dois ruídos já calculados, a
  // clareira ganha contorno irregular sem custar nenhuma chamada nova.
  float rPlaza = r + ( broad - 0.44 ) * 3.4 + ( macro - 0.5 ) * 5.0;
  float plaza = 1.0 - smoothstep( 6.5, 13.5, rPlaza );
  diffuseColor.rgb = mix( diffuseColor.rgb, uOcreTint * 0.92, plaza * 0.30 );
  diffuseColor.rgb *= mix( 0.88, 1.08, plaza );
  // respiro rebaixado entre a praça e o anel, para o anel de trilha ler como linha
  diffuseColor.rgb *= mix(
    1.0, 0.95,
    smoothstep( 15.0, 24.0, r ) * ( 1.0 - smoothstep( 26.0, 34.0, r ) )
  );
  diffuseColor.rgb *= mix( 1.0, 0.84, smoothstep( uArenaRadius - 16.0, uArenaRadius + 1.0, r ) );
  // Reequilíbrio das bandas: elas comiam ~15% do valor médio do piso (a luma central
  // caiu de 76 para 69) e o alvo da tarefa é 75–110. Isto devolve o valor médio SEM
  // achatar a hierarquia — as razões entre praça, miolo e borda continuam as mesmas.
  diffuseColor.rgb *= 1.16;

  // borda do hexágono: terra queimada/ferrugem, aviso visual do limite
  float edge = smoothstep( uArenaRadius - 1.2, uArenaRadius + 0.4, r ) * ( 1.0 - smoothstep( uArenaRadius + 1.2, uArenaRadius + 6.0, r ) );
  diffuseColor.rgb = mix( diffuseColor.rgb, uCharTint, edge * 0.55 );

  // fora da arena: mata escurece, exceto clareiras de água (tratadas pela água)
  float outside = smoothstep( uArenaRadius + 2.0, uArenaRadius + 26.0, r );
  diffuseColor.rgb *= mix( 1.0, 0.62, outside * 0.8 );
}
`;

/**
 * @param {object} opts
 * @param {ReturnType<import('./fog.js').createFogUniforms>} opts.fogUniforms
 * @param {number} opts.arenaRadius
 * @param {number} [opts.textureScale] ciclos por metro da textura pintada (1/7,1 m)
 */
export function createGroundMaterial({ fogUniforms, arenaRadius = 60, textureScale = 1 / 11 } = {}) {
  const uniforms = {
    uTime: { value: 0 },
    uArenaRadius: { value: arenaRadius },
    // tints do chão escalados pelo ganho de albedo da tarefa 07
    uMossTint: { value: new THREE.Color(PALETTE.moss).multiplyScalar(GROUND_TINT_GAIN) },
    uOcreTint: { value: new THREE.Color(PALETTE.ocre).multiplyScalar(GROUND_TINT_GAIN) },
    uCharTint: { value: new THREE.Color(0x241a13) },
    uGroundMap: { value: null },
    uGroundReady: { value: 0 },
    uGroundScale: { value: textureScale },
  };

  // Lambert (tarefa 07), não Standard: o chão é um plano quase perpendicular à
  // câmera, cobre ~1/3 da tela e é a superfície mais cara do frame. Com roughness
  // 0,96 e metalness 0 o termo especular do GGX era invisível e custava por pixel;
  // a ablação mediu −6 ms de frame time só por trocar o modelo de iluminação.
  const material = new THREE.MeshLambertMaterial({
    name: 'hh-ground',
    vertexColors: true,
  });

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uArenaRadius = uniforms.uArenaRadius;
    shader.uniforms.uMossTint = uniforms.uMossTint;
    shader.uniforms.uOcreTint = uniforms.uOcreTint;
    shader.uniforms.uCharTint = uniforms.uCharTint;
    shader.uniforms.uGroundMap = uniforms.uGroundMap;
    shader.uniforms.uGroundReady = uniforms.uGroundReady;
    shader.uniforms.uGroundScale = uniforms.uGroundScale;

    shader.vertexShader = VERT_BIOME_PARS + shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>\n${VERT_BIOME}`,
    );

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAG_PARS}\n${GLSL_NOISE}`)
      .replace('#include <color_fragment>', FRAG_COLOR);

    patchMaterialForFog(material, fogUniforms, shader);
  };
  material.customProgramCacheKey = () => 'hh-ground-v2';

  return { material, uniforms };
}

/**
 * Carrega a textura pintada e liga no material. Sem DOM/WebGL (testes) é no-op.
 * Tile espelhado: a fonte é um recorte do miolo do hexágono, então espelhar fecha a
 * costura sem virar grade.
 *
 * @param {ReturnType<typeof createGroundMaterial>['uniforms']} uniforms
 * @param {string} [url]
 * @param {(tex: THREE.Texture) => void} [onLoad]
 */
export function attachGroundTexture(uniforms, url = GROUND_TEXTURE_URL, onLoad = null) {
  if (!uniforms || typeof document === 'undefined' || typeof THREE.TextureLoader !== 'function') return null;
  const loader = new THREE.TextureLoader();
  let texture = null;
  try {
    texture = loader.load(url, (tex) => {
      tex.wrapS = THREE.MirroredRepeatWrapping;
      tex.wrapT = THREE.MirroredRepeatWrapping;
      // sRGB de verdade: o hardware decodifica na amostragem, o shader não faz pow
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 4;
      tex.needsUpdate = true;
      uniforms.uGroundMap.value = tex;
      uniforms.uGroundReady.value = 1;
      onLoad?.(tex);
    }, undefined, () => {
      // sem textura o chão continua pintado pelo procedimento: não é erro fatal
      uniforms.uGroundReady.value = 0;
    });
  } catch {
    return null;
  }
  return texture;
}
