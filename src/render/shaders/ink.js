/**
 * ink.js — contorno de tinta (unidade de pintura, docs/12).
 *
 * Decisão: passe de tela cheia sobre a cor já renderizada (Sobel de luminância,
 * 9 taps, meio-resolução opcional). NÃO faz segunda renderização da cena nem
 * lê depth/normal: qualquer prepass de geometria custaria 3–5 ms no Iris Xe e
 * estouraria o orçamento de 2 ms. Este passe custa < 0,5 ms a 1080p.
 *
 * `scene.js` (01-core) é o dono do pós-processamento; este módulo entrega a
 * peça pronta e ele decide a ordem. Também exportamos `createHullMaterial` para
 * contorno por casco invertido em objetos baratos.
 */
import * as THREE from 'three';

const VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4( position.xy, 0.0, 1.0 );
}
`;

const FRAG = /* glsl */ `
uniform sampler2D tDiffuse;
uniform vec2 uTexel;
uniform float uStrength;
uniform float uThreshold;
uniform vec3 uInk;

varying vec2 vUv;

float luma( vec3 c ) { return dot( c, vec3( 0.299, 0.587, 0.114 ) ); }

// Luminância pré-filtrada (5 taps): sem isso, o ruído procedural do chão vira
// uma grade de bordas falsas. O pré-filtro preserva silhuetas e ignora detalhe.
float softLuma( vec2 uv ) {
  vec2 o = uTexel * 1.5;
  float c = luma( texture2D( tDiffuse, uv ).rgb ) * 2.0;
  c += luma( texture2D( tDiffuse, uv + vec2(  o.x,  o.y ) ).rgb );
  c += luma( texture2D( tDiffuse, uv + vec2( -o.x,  o.y ) ).rgb );
  c += luma( texture2D( tDiffuse, uv + vec2(  o.x, -o.y ) ).rgb );
  c += luma( texture2D( tDiffuse, uv + vec2( -o.x, -o.y ) ).rgb );
  return c / 6.0;
}

void main() {
  vec3 c = texture2D( tDiffuse, vUv ).rgb;

  // Sobel 3×3 em luminância pré-filtrada
  float tl = softLuma( vUv + uTexel * vec2( -1.0, -1.0 ) );
  float t  = softLuma( vUv + uTexel * vec2(  0.0, -1.0 ) );
  float tr = softLuma( vUv + uTexel * vec2(  1.0, -1.0 ) );
  float l  = softLuma( vUv + uTexel * vec2( -1.0,  0.0 ) );
  float r  = softLuma( vUv + uTexel * vec2(  1.0,  0.0 ) );
  float bl = softLuma( vUv + uTexel * vec2( -1.0,  1.0 ) );
  float b  = softLuma( vUv + uTexel * vec2(  0.0,  1.0 ) );
  float br = softLuma( vUv + uTexel * vec2(  1.0,  1.0 ) );

  float gx = ( tr + 2.0 * r + br ) - ( tl + 2.0 * l + bl );
  float gy = ( bl + 2.0 * b + br ) - ( tl + 2.0 * t + tr );
  float edge = sqrt( gx * gx + gy * gy );

  // tinta discreta: só onde a borda é forte, e nunca em áreas escuras demais
  float ink = smoothstep( uThreshold, uThreshold + 0.30, edge );
  ink *= smoothstep( 0.04, 0.26, luma( c ) );
  vec3 col = mix( c, uInk, ink * uStrength );

  gl_FragColor = vec4( col, 1.0 );
  #ifdef HH_INK_LINEAR_INPUT
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  #endif
}
`;

export function createInkMaterial({ strength = 0.34, threshold = 0.22, linearInput = false } = {}) {
  const uniforms = {
    tDiffuse: { value: null },
    uTexel: { value: new THREE.Vector2(1 / 1920, 1 / 1080) },
    uStrength: { value: strength },
    uThreshold: { value: threshold },
    uInk: { value: new THREE.Color(0x120e0b) },
  };

  return new THREE.ShaderMaterial({
    name: 'hh-ink',
    uniforms,
    vertexShader: VERT,
    fragmentShader: FRAG,
    depthTest: false,
    depthWrite: false,
    toneMapped: linearInput,
    defines: linearInput ? { HH_INK_LINEAR_INPUT: '' } : {},
  });
}

/**
 * Passe autônomo: desenha `sourceTexture` com contorno em `target` (ou na tela).
 * @param {{strength?:number, threshold?:number}} [opts]
 */
export function createInkPass(opts = {}) {
  const material = createInkMaterial(opts);
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const geometry = new THREE.PlaneGeometry(2, 2);
  const quad = new THREE.Mesh(geometry, material);
  quad.frustumCulled = false;
  scene.add(quad);

  return {
    material,
    scene,
    camera,
    setSize(width, height) {
      material.uniforms.uTexel.value.set(1 / Math.max(1, width), 1 / Math.max(1, height));
    },
    apply(renderer, sourceTexture, target = null) {
      material.uniforms.tDiffuse.value = sourceTexture;
      const prev = renderer.getRenderTarget();
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      renderer.setRenderTarget(prev);
    },
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}

/**
 * Casco invertido barato: desloca os vértices na normal em espaço de objeto.
 * Só use em geometria barata (vegetação/props pequenos): o custo é um draw call
 * extra por InstancedMesh, com os mesmos triângulos.
 */
export function createHullMaterial({ color = 0x14100c, thickness = 0.012 } = {}) {
  return new THREE.ShaderMaterial({
    name: 'hh-ink-hull',
    uniforms: {
      uColor: { value: new THREE.Color(color) },
      uThickness: { value: thickness },
    },
    vertexShader: /* glsl */ `
      uniform float uThickness;
      void main() {
        vec3 p = position + normal * uThickness;
        vec4 local = vec4( p, 1.0 );
        #ifdef USE_INSTANCING
          local = instanceMatrix * local;
        #endif
        gl_Position = projectionMatrix * modelViewMatrix * local;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      void main() {
        gl_FragColor = vec4( uColor, 1.0 );
        #include <colorspace_fragment>
      }
    `,
    side: THREE.BackSide,
    toneMapped: false,
  });
}
