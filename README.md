# Hunter Hero's — v2 (web, three.js)

Arena de sobrevivência em terceira pessoa para navegador: 24 tributos controlados por IA,
6 classes com 4 habilidades (Q/W/E/R), cúpula em 6 fases, fauna, suprimentos, alianças e
patrocínio. A simulação roda em JS puro (determinística, testável no Node) e a apresentação
em three.js.

**Sobre o jogo:** [`docs/o-jogo.md`](docs/o-jogo.md) — premissa, inspirações, como se joga, as
seis classes, combate, fauna, suprimentos, alianças, patrocínio, mapa, cúpula e direção de arte.
É o documento do jogo em si, sem detalhes técnicos.

## Rodar

```bash
npm install
npm run dev          # http://localhost:5173
```

Primeira visita abre na tela de abertura; para cair direto numa partida:

```
http://localhost:5173/?mode=arena&class=vanguarda&player=7
```

## Scripts

| comando | o que faz |
|---|---|
| `npm run dev` | servidor de desenvolvimento (Vite) |
| `npm run build` | build de produção em `dist/` |
| `npm run preview` | serve o build |
| `npm run test` | suíte vitest (lógica pura + UI em happy-dom) |
| `npm run bench -- --seeds 30` | 30 partidas IA×IA no Node: mediana de duração, timeouts |
| `npm run perf -- --ms 10000` | FPS, draw calls e triângulos do jogo rodando, via CDP |
| `npm run assets` | reconstrói `public/assets` a partir da árvore de arte (ver abaixo) |

## Estrutura

```
src/core/      simulação pura (params.js é a única fonte dos números de gameplay)
src/ai/        cérebro e pathfinding dos tributos
src/render/    cena, mundo, atores, shaders (three.js)
src/ui/        HUD, telas, minimapa, placar
src/audio/     mixer sintetizado (WebAudio)
tests/         vitest: core, render, ui
tools/         sim-bench, perf, build-assets, pipeline Blender
public/assets/ assets publicados do jogo (GLB, texturas, ícones, fontes)
docs/          o jogo em si: premissa, mecânica, classes, mapa e direção de arte
```

`src/core/params.js` concentra todos os números de gameplay; nenhum sistema inventa valor
próprio.

## Arte

Os **assets publicados** estão versionados em `public/assets/` (55 GLB + texturas + decoder
Draco), então o jogo roda sem nenhuma ferramenta externa. Densidade: props e vegetação em
20.000 triângulos por peça, fauna ~19,4k, campeões em LODs de 100k/24k/5k.

`tools/blender/` e `tools/build-assets.mjs` são o pipeline que gera esses arquivos a partir da
árvore de arte-fonte (modelos de alta densidade, biblioteca de animação e texturas pintadas).
Essa árvore **não** faz parte deste repositório; sem ela os scripts de pipeline não rodam, mas
o jogo não depende deles.

## Estado conhecido

- Suíte: 349 testes verdes.
- Ritmo: 30 seeds, mediana 1.486 s de partida, sem encerramento por tempo.
- Frame em 1920×1080 no hardware-alvo (Iris Xe): ~24 fps com ~11 M triângulos por frame — a
  densidade de arte foi priorizada sobre performance por decisão de projeto; LOD de cenário é
  o próximo passo.
