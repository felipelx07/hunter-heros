/**
 * aim.js — último ponto do chão sob o cursor.
 *
 * Necessário porque clicar num botão do HUD tira o cursor do campo: a mira
 * válida é a última posição do mouse sobre o canvas, não a posição do botão.
 *
 * `three` é permitido na camada de apresentação; o núcleo continua sem ele.
 * Quem já tem a mira pronta (main.js) pode passar `ctx.getAim` e este módulo
 * nem é usado.
 */
import { Plane, Raycaster, Vector2, Vector3 } from 'three';

const GROUND = new Plane(new Vector3(0, 1, 0), 0);

/**
 * @param {{ canvas?: HTMLCanvasElement|null, getCamera?: () => any }} deps
 */
export function createAimTracker({ canvas = null, getCamera } = {}) {
  const ndc = new Vector2();
  const ray = new Raycaster();
  const hit = new Vector3();
  const point = { x: 0, z: 0 };
  let hasPoint = false;

  function update(clientX, clientY) {
    const camera = getCamera?.();
    if (!canvas || !camera) return null;
    const rect = canvas.getBoundingClientRect ? canvas.getBoundingClientRect() : { left: 0, top: 0, width: innerWidth, height: innerHeight };
    if (!rect.width || !rect.height) return null;
    ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    ray.setFromCamera(ndc, camera);
    const p = ray.ray.intersectPlane(GROUND, hit);
    if (!p) return null;
    point.x = p.x;
    point.z = p.z;
    hasPoint = true;
    return { x: point.x, z: point.z };
  }

  const onMove = (event) => update(event.clientX, event.clientY);
  if (canvas && typeof canvas.addEventListener === 'function') {
    canvas.addEventListener('pointermove', onMove, { passive: true });
  }

  return {
    update,
    get() {
      return hasPoint ? { x: point.x, z: point.z } : null;
    },
    dispose() {
      canvas?.removeEventListener?.('pointermove', onMove);
    },
  };
}
