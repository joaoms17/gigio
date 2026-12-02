/**
 * PDF de UMA música tal como está no ecrã: a folha da letra com as anotações
 * (caneta, marcador), as cores e o sublinhado do texto.
 *
 * Em vez de refazer o layout (as anotações estão presas aos caracteres do
 * ecrã), copia-se a folha: o texto é redesenhado num <canvas> nas posições
 * medidas no DOM (Range por carácter), os traços das SVGs com Path2D, e cada
 * fatia da folha entra numa página A4. Sem foreignObject (o Safari do iPad
 * "suja" o canvas), por isso funciona no iPad e sem rede.
 */
import { jsPDF } from 'jspdf'

interface Run { text: string; x: number; top: number; h: number; font: string; color: string; under: boolean; bg: string | null }
interface Shape { path: Path2D; fill: string | null; stroke: string | null; width: number; alpha: number }

const TRANSPARENT = /^(transparent|rgba\(\s*0,\s*0,\s*0,\s*0\s*\))$/i

function solidBg(el: Element | null): string {
  for (let e = el; e; e = e.parentElement) {
    const bg = getComputedStyle(e).backgroundColor
    if (bg && !TRANSPARENT.test(bg)) return bg
  }
  return '#ffffff'
}

function cumulativeAlpha(el: Element, stop: Element): number {
  let a = 1
  for (let e: Element | null = el; e && e !== stop.parentElement; e = e.parentElement) {
    const o = parseFloat(getComputedStyle(e).opacity || '1')
    if (!isNaN(o)) a *= o
    const attr = e.getAttribute('opacity')
    // getComputedStyle já reflete o atributo de apresentação; não multiplicar duas vezes
    if (attr && isNaN(o)) a *= parseFloat(attr)
  }
  return a
}

function collectShapes(root: HTMLElement, rootRect: DOMRect, marker: boolean): Shape[] {
  const out: Shape[] = []
  root.querySelectorAll('svg').forEach(svg => {
    const isMarker = svg.getAttribute('data-ann') === 'marcador'
    if (isMarker !== marker) return
    const r = svg.getBoundingClientRect()
    const ox = r.left - rootRect.left
    const oy = r.top - rootRect.top
    svg.querySelectorAll('path, rect').forEach(node => {
      const el = node as SVGGraphicsElement
      // A cruz/anel da borracha não é anotação
      if (el.closest('[aria-hidden="true"]') && el.closest('g')?.getAttribute('class')?.includes('eraser')) return
      let d: string
      if (el.tagName.toLowerCase() === 'rect') {
        const x = +(el.getAttribute('x') ?? 0), y = +(el.getAttribute('y') ?? 0)
        const w = +(el.getAttribute('width') ?? 0), h = +(el.getAttribute('height') ?? 0)
        if (w <= 0 || h <= 0) return
        d = `M${x} ${y}h${w}v${h}h${-w}Z`
      } else {
        d = el.getAttribute('d') ?? ''
        if (!d) return
      }
      const cs = getComputedStyle(el)
      const fill = cs.fill && cs.fill !== 'none' ? cs.fill : null
      const stroke = cs.stroke && cs.stroke !== 'none' ? cs.stroke : null
      if (!fill && !stroke) return
      const path = new Path2D()
      path.addPath(new Path2D(d), new DOMMatrix().translate(ox, oy))
      out.push({
        path, fill, stroke,
        width: parseFloat(cs.strokeWidth || '1') || 1,
        alpha: cumulativeAlpha(el, svg) * (parseFloat(cs.fillOpacity || '1') || 1),
      })
    })
  })
  return out
}

function collectRuns(content: HTMLElement, rootRect: DOMRect): Run[] {
  const runs: Run[] = []
  const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    const parent = n.parentElement
    if (!parent || parent.closest('svg')) continue
    const cs = getComputedStyle(parent)
    if (cs.visibility === 'hidden' || cs.display === 'none') continue
    const font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`
    const under = /underline/.test(cs.textDecorationLine || cs.textDecoration || '')
    const bg = TRANSPARENT.test(cs.backgroundColor) ? null : cs.backgroundColor
    const s = n.data
    let cur: Run | null = null
    for (let i = 0; i < s.length; i++) {
      range.setStart(n, i); range.setEnd(n, i + 1)
      const rects = range.getClientRects()
      if (!rects.length) continue
      const rc = rects[0]
      const x = rc.left - rootRect.left
      const top = rc.top - rootRect.top
      if (cur && Math.abs(cur.top - top) < 2) cur.text += s[i]
      else if (!s[i].trim()) continue // um pedaço novo começa num carácter visível
      else {
        if (cur) runs.push(cur)
        cur = { text: s[i], x, top, h: rc.height, font, color: cs.color, under, bg }
      }
    }
    if (cur) runs.push(cur)
  }
  return runs.filter(r => r.text.trim())
}

function drawShapes(ctx: CanvasRenderingContext2D, shapes: Shape[]) {
  for (const s of shapes) {
    ctx.globalAlpha = s.alpha
    if (s.fill) { ctx.fillStyle = s.fill; ctx.fill(s.path) }
    if (s.stroke) {
      ctx.strokeStyle = s.stroke
      ctx.lineWidth = s.width
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      ctx.stroke(s.path)
    }
  }
  ctx.globalAlpha = 1
}

function drawRuns(ctx: CanvasRenderingContext2D, runs: Run[]) {
  ctx.textBaseline = 'alphabetic'
  for (const r of runs) {
    ctx.font = r.font
    const m = ctx.measureText(r.text)
    const asc = m.fontBoundingBoxAscent ?? m.actualBoundingBoxAscent
    const desc = m.fontBoundingBoxDescent ?? m.actualBoundingBoxDescent
    const base = r.top + (r.h - (asc + desc)) / 2 + asc
    const text = r.text.trimEnd()
    const x = r.x
    const w = ctx.measureText(text).width
    if (r.bg) { ctx.fillStyle = r.bg; ctx.fillRect(x, r.top, w, r.h) }
    ctx.fillStyle = r.color
    ctx.fillText(text, x, base)
    if (r.under) {
      const size = parseFloat(/(\d+(?:\.\d+)?)px/.exec(r.font)?.[1] ?? '16')
      ctx.fillRect(x, base + size * 0.14, w, Math.max(1, size * 0.08))
    }
  }
}

function safeName(s: string) {
  return s.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim() || 'Música'
}

/**
 * `root` = a folha (contém a letra e as camadas de anotação); `content` = o
 * bloco do texto da letra.
 */
export async function sheetToPdf(root: HTMLElement, content: HTMLElement, meta: { title: string; artist?: string }): Promise<File> {
  await document.fonts.ready
  const rootRect = root.getBoundingClientRect()
  const W = rootRect.width
  const markers = collectShapes(root, rootRect, true)
  const pens = collectShapes(root, rootRect, false)
  const runs = collectRuns(content, rootRect)
  const bg = solidBg(root)
  const ink = getComputedStyle(content).color

  // Altura útil: o texto e os traços (uma nota pode passar do fim da letra)
  let H = Math.max(content.getBoundingClientRect().bottom - rootRect.top, 1)
  root.querySelectorAll('svg').forEach(svg => {
    try {
      const b = (svg as SVGSVGElement).getBBox()
      const r = svg.getBoundingClientRect()
      H = Math.max(H, r.top - rootRect.top + b.y + b.height + 8)
    } catch { /* svg sem conteúdo */ }
  })

  const doc = new jsPDF({ unit: 'pt', format: 'a4', compress: true })
  const PW = doc.internal.pageSize.getWidth()
  const PH = doc.internal.pageSize.getHeight()
  const M = 36
  const s = (PW - 2 * M) / W // pt por px CSS

  const paintPage = () => {
    doc.setFillColor(bg)
    doc.rect(0, 0, PW, PH, 'F')
  }
  paintPage()
  doc.setTextColor(ink)
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(20)
  doc.text(meta.title, M, M + 16)
  let head = M + 26
  if (meta.artist) {
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(12)
    doc.text(meta.artist, M, head + 6)
    head += 18
  }
  head += 8

  // Cortes entre linhas (nunca a meio de uma linha de texto)
  const bottoms = [...new Set(runs.map(r => Math.ceil(r.top + r.h + 2)))].sort((a, b) => a - b)
  const k = Math.min(3, Math.sqrt(12_000_000 / Math.max(1, W * ((PH - 2 * M) / s))))
  let y0 = 0
  let top = head
  let first = true
  while (y0 < H - 1) {
    const avail = (PH - M - top) / s
    let y1 = Math.min(H, y0 + avail)
    if (y1 < H) {
      const cut = bottoms.filter(b => b > y0 + 20 && b <= y1).pop()
      if (cut) y1 = cut
    }
    const sliceH = y1 - y0
    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil(W * k)
    canvas.height = Math.ceil(sliceH * k)
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas indisponível')
    ctx.scale(k, k)
    ctx.fillStyle = bg
    ctx.fillRect(0, 0, W, sliceH)
    ctx.translate(0, -y0)
    drawShapes(ctx, markers)
    drawRuns(ctx, runs)
    drawShapes(ctx, pens)
    if (!first) { doc.addPage(); paintPage() }
    doc.addImage(canvas.toDataURL('image/png'), 'PNG', M, top, W * s, sliceH * s, undefined, 'FAST')
    canvas.width = canvas.height = 0
    first = false
    y0 = y1
    top = M
  }

  const blob = doc.output('blob')
  return new File([blob], `${safeName(meta.title)} — anotada.pdf`, { type: 'application/pdf' })
}
