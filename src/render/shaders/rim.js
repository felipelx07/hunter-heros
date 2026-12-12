/**
 * rim.js — luz de contorno (rim light) dos campeões e da fauna.
 *
 * Direção da arte (docs/12): "campeões saturados, com contorno mais forte e rim light,
 * para se destacarem do palco". O contorno é feito no material do personagem (sem passe
 * extra, sem draw call): um termo emissivo âmbar nas bordas da silhueta, ponderado por
 * uma direção de contraluz em espaço de visão.
 *
 * Por que fresnel × contraluz: só fresnel desenha um halo uniforme (parece brilho de
 * natal); só contraluz acende o lado de trás e some quando a câmera orbita. A multiplicação
 * mantém a borda acesa de qualquer ângulo e ainda sugere o sol baixo de trás (docs/12).
 */
import * as THREE from 'three';

/** Direção do sol em espaço de MUNDO — a mesma de `scene.js` (55, 45, 30). */
export const SUN_DIR_WORLD = new THREE.Vector3(55, 45, 30).normalize();

/** Uniformes compartilhados por todos os materiais com rim (mesmo programa). */
export function createRimUniforms({ color = 0xe8a33d, power = 2.6, feet = 0.55 } = {}) {
  return {
    uRimColor: { value: new THREE.Color(color) },
    // direção do sol em espaço de visão (preenchida por `setRimSun` a cada frame).
    // O fallback aponta para a câmera porque antes do primeiro sync não há câmera.
    uRimDirView: { value: new THREE.Vector3(0, 0.35, 0.94).normalize() },
    uRimPower: { value: power },
    // intensidade é por material (jogador > outros campeões > fauna), não global
    uRimStrength: { value: 0 },
    // multiplicador da luz indireta na base do corpo (1 = sem AO, 0.55 = contato)
    uRimFeet: { value: feet },
    // contraluz FRIO no lado oposto ao sol (a luz do céu, hemisfério azulado). É o
    // que separa o campeão do chão quente por MATIZ quando o valor já empatou: ouro
    // contra tan não lê por valor; ouro com fita azulada na sombra, sim.
    uRimCool: { value: new THREE.Color(0x8fb2cf) },
    uRimCoolWeight: { value: 0.34 },
  };
}

/**
 * Aponta todos os materiais de rim para o sol na câmera atual (tarefa 08).
 * Uma vez por frame em `actorView.sync`; sem câmera mantém o fallback.
 *
 * @param {THREE.Camera} camera
 * @param {Array<ReturnType<typeof createRimUniforms>>} sets
 */
export function setRimSun(camera, sets) {
  if (!camera || !sets || !sets.length) return;
  camera.updateMatrixWorld();
  const dir = SUN_DIR_WORLD.clone().transformDirection(camera.matrixWorldInverse);
  for (const s of sets) s.uRimDirView.value.copy(dir);
}

const RIM_PARS = /* glsl */ `
uniform vec3 uRimColor;
uniform vec3 uRimDirView;
uniform float uRimPower;
uniform float uRimStrength;
uniform float uRimFeet;
uniform vec3 uRimCool;
uniform float uRimCoolWeight;
varying float vRimHeight;
`;

const RIM_VERT = /* glsl */ `
#include <skinning_vertex>
{
  // altura de MUNDO do vértice (o root do ator fica em y=0): é a régua do AO de
  // contato, em metros, independente da escala do GLB.
  vRimHeight = ( modelMatrix * vec4( transformed, 1.0 ) ).y;
}
`;

const RIM_APPLY = /* glsl */ `
#include <emissivemap_fragment>
{
  vec3 hhViewDir = normalize( vViewPosition );
  float hhFres = pow( 1.0 - clamp( dot( normal, hhViewDir ), 0.0, 1.0 ), uRimPower );
  float hhKey = clamp( dot( normal, normalize( uRimDirView ) ), 0.0, 1.0 );
  // fita concentrada no lado do sol (tarefa 08); o lado oposto mantém 14%, só para a
  // silhueta não perder a borda quando a câmera orbita.
  float hhSide = 0.14 + 0.86 * hhKey;
  // a fita não desce até o chão: abaixo de ~0,55 m ela some, senão o pé brilha e o
  // corpo perde o contato com o solo — que era o trabalho do anel branco.
  float hhFootFade = smoothstep( 0.04, 0.55, vRimHeight );
  totalEmissiveRadiance += uRimColor * hhFres * hhSide * hhFootFade * uRimStrength;
  // ... e o lado que o sol não pega recebe a luz do céu (contraluz frio).
  float hhCoolSide = 1.0 - hhKey;
  totalEmissiveRadiance += uRimCool * hhFres * hhCoolSide * hhFootFade * uRimStrength * uRimCoolWeight;
}
`;

/**
 * Liga o rim num material que será compilado pelo renderer (Standard/Lambert).
 * Devolve o próprio material para encadear. Idempotente.
 *
 * @param {THREE.Material} material material clonado e exclusivo do ator/grupo
 * @param {ReturnType<typeof createRimUniforms>} uniforms
 * @param {number} strength 0 desliga o efeito sem trocar de programa
 */
export function attachRimLight(material, uniforms, strength = 1) {
  if (!material || !material.isMeshStandardMaterial) return material;
  uniforms.uRimStrength.value = strength;
  const prev = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    if (typeof prev === 'function') prev.call(material, shader, renderer);
    shader.uniforms.uRimColor = uniforms.uRimColor;
    shader.uniforms.uRimDirView = uniforms.uRimDirView;
    shader.uniforms.uRimPower = uniforms.uRimPower;
    shader.uniforms.uRimStrength = uniforms.uRimStrength;
    shader.uniforms.uRimFeet = uniforms.uRimFeet;
    shader.uniforms.uRimCool = uniforms.uRimCool;
    shader.uniforms.uRimCoolWeight = uniforms.uRimCoolWeight;

    shader.vertexShader = `varying float vRimHeight;\n${shader.vertexShader}`.replace(
      '#include <skinning_vertex>',
      RIM_VERT,
    );
    shader.fragmentShader = `${RIM_PARS}\n${shader.fragmentShader}`
      .replace('#include <emissivemap_fragment>', RIM_APPLY)
      // AO de contato na base (tarefa 08): só a luz INDIRETA, para o sol continuar
      // batendo cheio no alto do corpo. `aomap_fragment` é o ponto do chunk onde
      // `reflectedLight` já existe e ainda não virou `outgoingLight`.
      .replace(
        '#include <aomap_fragment>',
        `#include <aomap_fragment>
{
  float hhFootAO = mix( uRimFeet, 1.0, smoothstep( 0.10, 0.72, vRimHeight ) );
  reflectedLight.indirectDiffuse *= hhFootAO;
}`,
      );
  };
  material.customProgramCacheKey = () => `hh-rim-v2-${strength.toFixed(2)}-${uniforms.uRimFeet.value.toFixed(2)}`;
  material.needsUpdate = true;
  return material;
}

export default { createRimUniforms, attachRimLight, setRimSun, SUN_DIR_WORLD };
