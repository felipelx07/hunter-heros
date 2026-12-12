/**
 * rng.js — gerador determinístico (mulberry32).
 *
 * Regra do contrato: nada de Math.random() no sim. Toda variação (sorteio de
 * atributos, patrulha, propostas de aliança) sai daqui, e o estado do gerador
 * viaja dentro do State para que uma partida possa ser reexecutada em Node
 * (bench) e no browser com o mesmo resultado.
 */

/** @param {number} seed */
export function makeRng(seed) {
  let s = (Number(seed) >>> 0) || 0x9e3779b9;

  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  return {
    /** próximo float em [0,1) */
    next,
    /** inteiro em [min,max] (inclusivo) */
    int(min, max) {
      if (max <= min) return min;
      return min + Math.floor(next() * (max - min + 1));
    },
    /** float em [min,max) */
    float(min, max) {
      return min + next() * (max - min);
    },
    pick(array) {
      if (!array || array.length === 0) return undefined;
      return array[Math.floor(next() * array.length)];
    },
    chance(p) {
      return next() < p;
    },
    /** estado serializável (para guardar dentro do State) */
    getState() {
      return s >>> 0;
    },
    setState(value) {
      s = Number(value) >>> 0;
    },
  };
}

/**
 * Atalho para quem já tem um State: o RNG fica em state.rngState.
 * O objeto devolvido não é serializável por si; use saveRng para persistir.
 * @param {{rngState:number}} holder
 */
export function rngOf(holder) {
  return makeRng(holder.rngState);
}

/** Grava o estado de um RNG de volta no holder serializável. */
export function saveRng(holder, rng) {
  holder.rngState = rng.getState();
  return holder.rngState;
}

export default makeRng;
