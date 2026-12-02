/**
 * Medição do layout da letra no DOM → LayoutModel (ver anchor.ts).
 *
 * Lê os elementos [data-ln] de um LyricsView (linhas de texto e rótulos de
 * secção; as quebras não são âncoras) e mede o TEXTO com Range — a caixa do
 * conteúdo, não a line box — em px relativos a um elemento-base (a camada
 * onde os traços se desenham). Os dois retângulos vêm de
 * getBoundingClientRect, por isso o scroll de um contentor não conta.
 *
 * Cada medição é um retrato: as rows de todas as linhas medem-se logo (é
 * preciso para o índice de qualquer forma); os caracteres só quando o
 * cálculo os pede, com cache por (ln, c). Quando o layout muda mede-se de
 * novo e compara-se a assinatura (`sig`): igual → fica o retrato anterior e
 * os caches dele (nada a redesenhar, nenhum setState).
 */
import { mergeRowRects, pickCharRect, type Box, type LayoutModel } from './anchor'

/**
 * Cores por baixo e por cima do marcador, lidas do DOM (o tema da app no
 * Ensaio, o tema do concerto no palco) — ver markerPaint em view.ts
 */
export interface MarkerInk {
  /** Fundo opaco por trás da letra (o 1.º antepassado com fundo) */
  bg: string | null
  /** Cor e tamanho (px) da letra */
  text: string | null
  textPx: number
  /** Cor e tamanho (px) dos rótulos de secção */
  label: string | null
  labelPx: number
}

export interface MeasuredLayout extends LayoutModel {
  /** Geometria + texto (+ cores) medidos: dois retratos com a mesma assinatura são o mesmo layout */
  sig: string
  /** Tamanho do contentor medido (px) — a base {w, h} da cópia antiga dos traços */
  width: number
  height: number
  ink: MarkerInk
}

const EMPTY: readonly Box[] = []
const r2 = (v: number) => Math.round(v * 100) / 100

/**
 * O texto da linha: os nós de texto dela, por ordem (num rótulo de secção os
 * traços são ::before/::after). Normalmente um só, filho direto; com cor de
 * texto / marcador da letra (src/lib/lyricsFormat) são vários, dentro de
 * <span>s — os offsets contam no texto concatenado (= linha sem marcação).
 */
interface LineText { nodes: Text[]; starts: number[]; data: string }
function textNodeOf(el: Element): LineText | null {
  const nodes: Text[] = []
  const starts: number[] = []
  let data = ''
  const walk = (p: Node) => {
    for (let n = p.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3) {
        const t = (n as Text).data
        if (!t.length) continue
        nodes.push(n as Text); starts.push(data.length); data += t
      } else if (n.nodeType === 1) walk(n)
    }
  }
  walk(el)
  return nodes.length ? { nodes, starts, data } : null
}
/** Nó + offset do carácter `c` da linha */
function locate(t: LineText, c: number): [Text, number] {
  let i = t.nodes.length - 1
  while (i > 0 && t.starts[i] > c) i--
  return [t.nodes[i], c - t.starts[i]]
}

/** Alfa de uma cor calculada (rgb()/rgba()); 1 se não diz */
function alphaOf(color: string): number {
  const m = /^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\s*\)$/.exec(color.trim())
  return m ? Number(m[1]) : color.trim() === 'transparent' ? 0 : 1
}

/** Fundo opaco por trás de `el`: o do 1.º antepassado (ele incluído) com fundo pelo menos meio opaco */
function backgroundOf(el: Element | null): string | null {
  for (let n = el; n; n = n.parentElement) {
    const bg = getComputedStyle(n).backgroundColor
    if (bg && alphaOf(bg) >= 0.5) return bg
  }
  return null
}

function shifted(b: Box | null, ox: number, oy: number): Box | null {
  return b ? { left: b.left - ox, top: b.top - oy, right: b.right - ox, bottom: b.bottom - oy } : null
}

/**
 * Mede a letra dentro de `container` (a raiz de um LyricsView, ou um
 * elemento que a contenha) em coordenadas relativas a `base`.
 * null se algum dos dois não está no documento.
 */
export function measureLayout(container: HTMLElement | null, base: HTMLElement | null): MeasuredLayout | null {
  if (!container || !base || !container.isConnected || !base.isConnected) return null
  const baseRect = base.getBoundingClientRect()
  const ox = baseRect.left
  const oy = baseRect.top
  const cRect = container.getBoundingClientRect()
  const els = container.querySelectorAll<HTMLElement>('[data-ln]')
  // O bloco da letra é o pai das linhas (a raiz do LyricsView): o texto centra-se nele
  const block = els.length ? els[0].parentElement ?? container : container
  const bRect = block === container ? cRect : block.getBoundingClientRect()

  const range = document.createRange()
  const nodes = new Map<number, LineText>()
  const texts = new Map<number, string>()
  const rowMap = new Map<number, Box[]>()
  const lines: number[] = []
  const sections = new Set<number>()
  let em = 0
  let textEl: HTMLElement | null = null
  let secEl: HTMLElement | null = null
  for (let i = 0; i < els.length; i++) {
    const el = els[i]
    const ln = Number(el.getAttribute('data-ln'))
    if (!Number.isInteger(ln) || ln < 0 || nodes.has(ln)) continue
    const node = textNodeOf(el)
    if (!node) continue
    const lastNode = node.nodes[node.nodes.length - 1]
    range.setStart(node.nodes[0], 0)
    range.setEnd(lastNode, lastNode.data.length)
    // Uma caixa por linha de ecrã; as de largura 0 (espaços colapsados) saem
    const rows = mergeRowRects(range.getClientRects()).map(b => shifted(b, ox, oy) as Box)
    if (!rows.length) continue
    nodes.set(ln, node)
    texts.set(ln, node.data)
    rowMap.set(ln, rows)
    lines.push(ln)
    if (el.hasAttribute('data-sec')) {
      sections.add(ln)
      if (!secEl) secEl = el
    } else if (!textEl) {
      textEl = el
      // 1em = tamanho das linhas de texto (os rótulos de secção têm px fixos)
      const fs = parseFloat(getComputedStyle(el).fontSize)
      if (fs > 0) em = fs
    }
  }
  if (!em) em = parseFloat(getComputedStyle(block).fontSize) || 16

  // Cores por baixo e por cima do marcador (ver MarkerInk)
  const textCs = textEl ? getComputedStyle(textEl) : null
  const secCs = secEl ? getComputedStyle(secEl) : null
  const ink: MarkerInk = {
    bg: backgroundOf(container),
    text: textCs ? textCs.color : null,
    textPx: em,
    label: secCs ? secCs.color : null,
    labelPx: secCs ? parseFloat(secCs.fontSize) || 0 : 0,
  }

  // Altura máxima de uma row por linha: um carácter com uma caixa mais alta
  // do que isto apanhou duas linhas de ecrã (ver charRect)
  const rowH = new Map<number, number>()
  rowMap.forEach((rs, ln) => rowH.set(ln, Math.max(...rs.map(b => b.bottom - b.top))))

  const chars = new Map<number, Map<number, Box | null>>()
  function charRect(ln: number, c: number): Box | null {
    const node = nodes.get(ln)
    const len = texts.get(ln)?.length ?? 0
    if (!node || !Number.isInteger(c) || c < 0 || c >= len) return null
    let perLine = chars.get(ln)
    if (!perLine) chars.set(ln, (perLine = new Map()))
    const hit = perLine.get(c)
    if (hit !== undefined) return hit
    let box: Box | null = null
    try {
      const [sn, so] = locate(node, c)
      range.setStart(sn, so)
      if (so + 1 <= sn.data.length) range.setEnd(sn, so + 1)
      else { const [en, eo] = locate(node, c + 1); range.setEnd(en, eo) }
      // O normal: um carácter = uma caixa, e a união é essa caixa (mais
      // barato do que a lista). Mais alta do que uma row = duas caixas (ex.:
      // na quebra) → a lista, e fica a mais larga
      const b = range.getBoundingClientRect()
      const one = b.width > 0 && b.height > 0 && b.height <= (rowH.get(ln) ?? 0) * 1.25 + 1
      box = shifted(one ? b : pickCharRect(range.getClientRects()), ox, oy)
    } catch {
      // O nó mudou depois da medição (este retrato já vai ser substituído): sem caixa
    }
    perLine.set(c, box)
    return box
  }

  const blockLeft = bRect.left - ox
  const blockRight = bRect.right - ox
  const blockTop = bRect.top - oy
  const parts: (string | number)[] = [
    r2(em), r2(blockLeft), r2(blockRight), r2(blockTop), r2(cRect.width), r2(cRect.height),
    String(ink.bg), String(ink.text), String(ink.label), r2(ink.labelPx),
  ]
  for (const ln of lines) {
    parts.push('|', ln, texts.get(ln) as string)
    for (const b of rowMap.get(ln) as Box[]) parts.push(r2(b.left), r2(b.top), r2(b.right), r2(b.bottom))
  }

  return {
    em,
    blockLeft,
    blockRight,
    blockTop,
    centerX: (blockLeft + blockRight) / 2,
    lines,
    rows: ln => rowMap.get(ln) ?? EMPTY,
    text: ln => texts.get(ln) ?? '',
    charRect,
    section: ln => sections.has(ln),
    sig: parts.join(' '),
    width: cRect.width,
    height: cRect.height,
    ink,
  }
}

/**
 * `fn` quando as fontes da página estiverem carregadas (logo, se já
 * estiverem) e sempre que outra fonte acabar de carregar — o texto muda de
 * largura sem que o bloco mude de tamanho, e o ResizeObserver não vê.
 * Devolve a função que cancela.
 */
export function watchFonts(fn: () => void): () => void {
  const fonts = typeof document !== 'undefined' ? document.fonts : undefined
  if (!fonts) return () => {}
  let alive = true
  const run = () => { if (alive) fn() }
  fonts.ready.then(run, () => {})
  if (typeof fonts.addEventListener === 'function') fonts.addEventListener('loadingdone', run)
  return () => {
    alive = false
    if (typeof fonts.removeEventListener === 'function') fonts.removeEventListener('loadingdone', run)
  }
}

/** `fn` uma vez, quando as fontes estiverem prontas (já, se estiverem). Devolve a função que cancela. */
export function whenFontsReady(fn: () => void): () => void {
  const fonts = typeof document !== 'undefined' ? document.fonts : undefined
  let alive = true
  const run = () => { if (alive) fn() }
  if (!fonts || fonts.status === 'loaded') run()
  else fonts.ready.then(run, run)
  return () => { alive = false }
}
