import { describe, expect, it } from 'vitest';
import { createState } from '../../src/core/gameState.js';
import { ROSTER } from '../../src/core/params.js';

// A tela de seleção escolhe a vaga; o núcleo só precisa honrar o id escolhido.
describe('vaga do jogador', () => {
  it('usa a vaga pedida em playerSlotId', () => {
    const slot = ROSTER[5];
    const state = createState({ seed: 1000, mode: 'arena', playerSlotId: slot.id });
    expect(state.playerId).toBe(slot.id);
    const player = state.actors.find((a) => a.id === state.playerId);
    expect(player.isPlayer).toBe(true);
    expect(player.classId).toBe(slot.class);
    expect(state.actors.filter((a) => a.isPlayer)).toHaveLength(1);
  });

  it('vaga inexistente cai para a primeira da classe', () => {
    const estado = createState({ seed: 1000, mode: 'arena', playerClass: 'cacadora', playerSlotId: 99999 });
    const esperado = ROSTER.find((s) => s.class === 'cacadora');
    expect(estado.playerId).toBe(esperado.id);
  });

  it('sem vaga nem classe mantém o primeiro slot do roster', () => {
    const estado = createState({ seed: 1000, mode: 'arena' });
    expect(estado.playerId).toBe(ROSTER[0].id);
  });

  it('a vaga escolhida não muda a composição do roster', () => {
    const estado = createState({ seed: 1000, mode: 'arena', playerSlotId: ROSTER[9].id });
    const tributos = estado.actors.filter((a) => a.kind === 'tribute');
    expect(tributos).toHaveLength(24);
    expect(new Set(tributos.map((a) => a.id)).size).toBe(24);
  });

  it('patrocinador segue sem vaga de jogador', () => {
    const estado = createState({ seed: 1000, mode: 'sponsor' });
    expect(estado.actors.filter((a) => a.isPlayer)).toHaveLength(0);
  });
});
