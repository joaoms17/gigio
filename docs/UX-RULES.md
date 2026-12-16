# Regras de UX/UI

Regras do dono do projeto para todo o trabalho de interface. Cada regra tem ao lado o sítio onde já está aplicada; o trabalho novo segue as mesmas regras.

## Evitar (sinais de "AI slop")

| Regra | Como está na app |
| --- | --- |
| Setas em todos os botões | Só onde a seta indica direção (voltar, avançar, música seguinte). |
| Pontinhos separadores entre palavras ("·") | Trocados por vírgulas, frases ou espaço (`.sep-gap` em `src/index.css`). Os parsers de importação continuam a aceitar "·" no texto que chega. |
| Abuso de eyebrows e pills por cima do título | Sem mini-títulos por cima dos títulos; a informação útil passa para uma linha por baixo (`.sub-line`). Os breadcrumbs não repetem o título da página. |
| Fundos creme e glows desfocados atrás do hero | Cinzentos neutros (`--bg #ECECEF`); sem glows. |
| Uma palavra em itálico no headline; Instrument Serif | Não usados. |
| Ícones de sparkle | Não usados. |
| Tudo dentro de cards; 3 cards com ícone em fila | "Novo concerto" sem ícones nem números nos cartões; a ajuda da Pesquisa é uma frase. |
| Bordas coloridas à esquerda | Linha ativa e selecionada com fundo tintado; avisos e toasts com contorno inteiro. |
| Secções numeradas | Sem 01/02/03 em passos e cartões (os números das músicas no alinhamento ficam: são a ordem). |
| Pontos verdes a pulsar | LEDs estáticos. No palco, só o metrónomo e a faixa do cue/pausa se mexem, porque são sinais de tempo. |
| Secções a fazer fade no scroll | Não usado. |
| Dithering | Não usado. |
| Copy: "quiet", "real", frases de duas palavras, estatísticas inventadas | Evitado. |

## Fazer: micro-interações

| Regra | Onde |
| --- | --- |
| Botão encolhe ao premir (scale 0.96) | Global, `src/index.css`. |
| Pequeno pulse a confirmar uma ação | `pulseOnce()` em `src/lib/motion.tsx`; etiqueta "OK" dos toasts de sucesso. |
| O indicador das tabs desliza (posição e largura juntas) | `useSlidingIndicator()`: tabs da música, ferramentas da letra, tabs do projeto, entrar/criar conta, barra lateral e barra de baixo. |
| Números contam até ao novo valor, em `tabular-nums` | `<CountUp>`: contagens do Repertório, do alinhamento, dos projetos, dos concertos e das linhas da letra. |
| Cards e detalhes expandem a partir do elemento clicado | Global (`src/lib/uxEffects.ts`): todos os `role="dialog"`/`menu` crescem do ponto tocado. |
| Ícones transformam-se (rotação, crossfade com blur, ~300ms) | `<IconSwap>`: play/pausa, mostrar password, selecionar, anotar/scroll, copiar link. |
| Botões compactos mostram o nome só em hover e `:focus-visible` | Global (`src/lib/uxEffects.ts`): botões só com ícone. |
| Passos: avançar entra pela direita, voltar pela esquerda | `useStepClass()`: "Novo concerto" e o importar lista. |
| Ordenar listas: cada linha anima até à nova posição | `useFlipList()`: Repertório. O alinhamento usa o dnd-kit. |
| Drag and drop: os outros itens abrem espaço | Alinhamento do concerto (dnd-kit sortable). |
| Animações interrompíveis | Transições CSS e animações WAAPI que partem do estado atual. |
| Apagar: o item sai, toast "Apagado — Anular", volta ao mesmo sítio | Repertório e página da música: só apaga quando o aviso sai (`src/lib/pendingDeletes.ts`); no alinhamento, "Anular" volta a pôr a música. |
| Scroll com efeito elástico | `useRubberBand()` com a roda do rato; no iPad e iPhone o Safari já o faz. |
| Revelar conteúdo com máscaras | `.mask-reveal`: painel do dia no calendário, sugestões de local, resultados da pesquisa, PDF pronto. |
| Só desktop: botão magnético (máx. 10px) e spotlight do rato | `data-magnetic` nos botões principais; `data-spotlight` nas linhas de concertos e projetos. |

## Fazer: princípios

- **Encenar o foco:** uma coisa principal por ecrã e o resto recua (por exemplo, "Iniciar concerto" no concerto).
- **Lei de Fitts:** alvos importantes grandes e perto do dedo; os alvos de toque têm pelo menos 44px.
- **Lei de Hick:** menos opções por ecrã. No concerto, os PDFs e o Duplicar ficam num só botão, "Exportar".
- **Limiar de Doherty:** feedback em menos de 400ms; se demorar mais, mostra-se um skeleton ou um estado de carregamento. As páginas carregam com skeleton, os botões dizem "A gerar…"/"A guardar…", e as remoções saem logo da lista, sem esperar pelo servidor.

## Regra geral

- Cada animação tem de ter um propósito: mostrar de onde vem, para onde vai, ou confirmar uma ação. Se for só decoração, sai. Por isso já não há a animação de entrada das páginas.
- No palco, as que ficam são sinais: o metrónomo, a faixa da 1.ª linha à espera de começar, a linha e o ▶ em pausa, o "estamos aqui" ao tocar numa linha e o aviso do ajuste da sync.
- As animações são curtas (até ~500ms) e discretas, e respeitam `prefers-reduced-motion`.
