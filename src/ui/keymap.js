/**
 * keymap.js — conversão de tecla física em ação do jogo.
 *
 * A tabela vem de `KEYS` (params.js). O HUD usa isto para a barra Q/W/E/R,
 * o placar (Tab) e a pausa (Esc); quem quiser input centralizado pode
 * desligar o teclado do HUD com `hud.setKeysEnabled(false)`.
 */
import { KEYS } from '../core/params.js';
import { keyLabel } from './format.js';

/** Ordem canônica das habilidades; `KEYS.abilities` segue a mesma ordem. */
export const ABILITY_KEYS = Object.freeze(['Q', 'W', 'E', 'R']);

const ACTIONS = Object.freeze({
  [KEYS.medkit]: 'medkit',
  [KEYS.social]: 'social',
  [KEYS.stop]: 'stop',
  [KEYS.scoreboard]: 'scoreboard',
  [KEYS.pause]: 'pause',
});

/** Aceita `event.code` ('KeyQ'), 'q' ou 'Q'. */
function normalizeCode(code) {
  if (typeof code !== 'string' || code.length === 0) return null;
  if (code.length === 1 && /[a-z]/i.test(code)) return `Key${code.toUpperCase()}`;
  if (code === 'Esc') return 'Escape';
  return code;
}

/**
 * @param {string} code `KeyboardEvent.code`
 * @returns {'Q'|'W'|'E'|'R'|null}
 */
export function codeToAbility(code) {
  const normalized = normalizeCode(code);
  if (!normalized) return null;
  const index = KEYS.abilities.indexOf(normalized);
  return index >= 0 ? ABILITY_KEYS[index] : null;
}

/**
 * @param {string} code
 * @returns {'medkit'|'social'|'stop'|'scoreboard'|'pause'|null}
 */
export function codeToAction(code) {
  const normalized = normalizeCode(code);
  if (!normalized) return null;
  return ACTIONS[normalized] ?? null;
}

/**
 * Comando pronto para `onCommand`. Habilidades viram `{kind:'skill', skill}`.
 * @param {string} code
 */
export function commandForKey(code) {
  const ability = codeToAbility(code);
  if (ability) return { kind: 'skill', skill: ability, key: ability };

  const action = codeToAction(code);
  if (action === 'medkit') return { kind: 'medkit' };
  if (action === 'social') return { kind: 'social' };
  if (action === 'stop') return { kind: 'stop' };
  return null;
}

/**
 * Atalhos mostrados no rodapé do HUD. A tecla vem sempre de `KEYS`
 * (`medkit: 'Digit1'` → "1"), então o texto não pode divergir do input.
 * @returns {Array<{code: string, keys: string, label: string}>}
 */
export function hudHints() {
  return [
    { code: KEYS.scoreboard, keys: keyLabel(KEYS.scoreboard), label: 'placar' },
    { code: KEYS.medkit, keys: keyLabel(KEYS.medkit), label: 'kit médico' },
    { code: KEYS.social, keys: keyLabel(KEYS.social), label: 'aliança' },
    { code: KEYS.stop, keys: keyLabel(KEYS.stop), label: 'parar' },
    { code: 'F3', keys: 'F3', label: 'debug' },
  ];
}

/** Teclas que o jogador pode usar durante a partida (tela de controles). */
export function controlRows() {
  return [
    { keys: 'Botão direito', action: 'mover e atacar (raio de 1,6 m)' },
    { keys: 'Q W E R', action: 'habilidades da classe, mira no cursor' },
    { keys: keyLabel(KEYS.medkit), action: 'usar kit médico' },
    { keys: keyLabel(KEYS.social), action: 'propor/aceitar aliança; duplo F sai do grupo' },
    { keys: keyLabel(KEYS.stop), action: 'parar o campeão' },
    { keys: keyLabel(KEYS.scoreboard), action: 'placar dos 24 (segure)' },
    { keys: 'Roda do mouse', action: 'zoom da câmera (7–14 m)' },
    { keys: 'Botão do meio', action: 'girar a câmera livremente' },
    { keys: keyLabel(KEYS.pause), action: 'pausa e configurações' },
    { keys: 'F3', action: 'painel de debug (FPS, draw calls, seed)' },
  ];
}
