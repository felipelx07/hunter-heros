/**
 * contactShadow.js — mancha de contato barata sob os atores (tarefa 05).
 *
 * O problema da captura "antes": o campeão parecia flutuar porque nada ancorava o corpo
 * no chão (o shadow map não pega bem um corpo pequeno e o fog escurece a base). A solução
 * é um decal radial escuro, em UM InstancedMesh para todos os atores: 1 draw call, sem
 * textura (o gradiente é analítico no fragment), sem sorting (profundidade desligada).
 *
 * Custo: 2 triângulos por ator + 1 draw call total. Não depende do tamanho do shadow map.
 */
import * as THREE from 'three';

const VERT = /* glsl */ `
attribute float aStrength;
varying vec2 vUv;
varying float vStrength;
void main() {
  vUv = uv;
  // 0 = mancha de tributo comum, 1 = campeão do jogador (tarefa 08: mais densa e
  // mais larga, é ela que dá o "poço" escuro onde a silhueta encosta no chão)
  vStrength = aStrength;
  vec3 local = position;
  #ifdef USE_INSTANCING
    local = ( instanceMatrix * vec4( local, 1.0 ) ).xyz;
  #endif
  gl_Position = projectionMatrix * modelViewMatrix * vec4( local, 1.0 );
}
`;

const FRAG = /* glsl */ `
varying vec2 vUv;
varying float vStrength;
uniform float uOpacity;
uniform vec3 uTint;

void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float d = length( p );
  // núcleo denso + queda longa: lê como contato, não como adesivo redondo.
  // Tarefa 08: o platô foi de 0.18 para 0.30 e a potência de 1.6 para 1.3 — com o
  // anel fora, a mancha é o que dá o "poço" de valor em volta dos pés, e a curva
  // antiga entregava só ~50% de escurecimento na faixa onde a silhueta encosta.
  float a = 1.0 - smoothstep( 0.30, 1.0, d );
  a = pow( a, 1.3 );
  if ( a <= 0.003 ) discard;
  gl_FragColor = vec4( uTint, a * uOpacity * ( 1.0 + vStrength ) );
}
`;

/**
 * @param {THREE.Scene} scene
 * @param {{max?: number, opacity?: number, tint?: number}} [opts]
 */
export function createContactShadowPool(scene, { max = 96, opacity = 0.55, tint = 0x0a0806 } = {}) {
  const geo = new THREE.PlaneGeometry(1, 1);
  geo.rotateX(-Math.PI / 2);
  const material = new THREE.ShaderMaterial({
    name: 'hh-contact-shadow',
    uniforms: {
      uOpacity: { value: opacity },
      uTint: { value: new THREE.Color(tint) },
    },
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const mesh = new THREE.InstancedMesh(geo, material, max);
  mesh.name = 'hh-contact-shadow';
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;      // depois do chão, antes da água (a água é 2; ver world.js)
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  scene?.add?.(mesh);

  // `aStrength` por instância: 0 nos tributos comuns, 1 no campeão do jogador. Um
  // atributo a mais no mesmo InstancedMesh custa 0 draw calls (tarefa 08).
  const strength = new THREE.InstancedBufferAttribute(new Float32Array(max), 1);
  strength.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('aStrength', strength);

  const dummy = new THREE.Object3D();
  let used = 0;

  return {
    mesh,
    material,
    /** Zera o pool para o frame; `add` reescreve as matrizes. */
    begin() {
      used = 0;
    },
    /**
     * @param {number} x
     * @param {number} z
     * @param {number} radius raio visual da mancha (m)
     * @param {number} [strength] 0..1 extra de opacidade (jogador = 1)
     */
    add(x, z, radius, strengthValue = 0) {
      if (used >= max) return;
      dummy.position.set(x, 0.026, z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(radius * 2, 1, radius * 2);
      dummy.updateMatrix();
      mesh.setMatrixAt(used, dummy.matrix);
      strength.setX(used, strengthValue);
      used += 1;
    },
    end() {
      mesh.count = used;
      if (used > 0) {
        mesh.instanceMatrix.needsUpdate = true;
        strength.needsUpdate = true;
      }
      mesh.visible = used > 0;
    },
    setOpacity(value) {
      material.uniforms.uOpacity.value = value;
    },
    dispose() {
      scene?.remove?.(mesh);
      geo.dispose();
      material.dispose();
    },
  };
}

export default { createContactShadowPool };
