/* ═══════════════════════════════════════════════════════════════
   Formatação da letra: cor do texto e marcador (modo Editar)
   ───────────────────────────────────────────────────────────────
   A letra continua a ser TEXTO, com uma marcação leve e legível:
     {c:pink}palavras{/c}     → cor do texto (rosa)
     {h:yellow}palavras{/h}   → marcador amarelo
     {u}palavras{/u}          → sublinhado (na cor do próprio texto)
   As cores são ids da paleta (não hex) — cada sítio (folha clara,
   tema escuro, palco, PDF) escolhe o tom certo.
   Regras:
   - os dois tipos são independentes (podem sobrepor-se);
   - a marcação nunca atravessa uma quebra de linha: fecha antes do
     \n e reabre depois (a estrutura das linhas fica intacta);
   - etiquetas desconhecidas ficam como texto; fechos soltos caem;
     aberturas sem fecho valem até ao fim da linha.
   Tudo o que mostra / compara a letra usa stripLyricsFormat().
   Módulo puro (sem DOM): testes em scripts/test-lyrics-format.mjs
═══════════════════════════════════════════════════════════════ */

export const FORMAT_COLOR_IDS = ['red', 'yellow', 'green', 'pink', 'blue', 'orange'] as const
export type FormatColor = typeof FORMAT_COLOR_IDS[number]
export type FormatKind = 'c' | 'h'

export const FORMAT_COLOR_LABELS: Record<FormatColor, string> = {
  red: 'Vermelho', yellow: 'Amarelo', green: 'Verde', pink: 'Rosa', blue: 'Azul', orange: 'Laranja',
}
/** Tinta do texto sobre fundo claro (folha do Ensaio / Editar, PDF) */
export const TEXT_COLORS_LIGHT: Record<FormatColor, string> = {
  red: '#DC2626', yellow: '#B08A00', green: '#17901F', pink: '#D62C80', blue: '#1478C2', orange: '#D96F00',
}
/** Tinta do texto sobre fundo escuro (tema escuro, palco escuro) */
export const TEXT_COLORS_DARK: Record<FormatColor, string> = {
  red: '#FF4A4A', yellow: '#FFE01A', green: '#5CE65C', pink: '#FF5FAF', blue: '#3DB8FF', orange: '#FF9A1F',
}
/** Marcador — cor viva opaca; a translucidez aplica-se por cima (como nas anotações) */
export const HIGHLIGHT_COLORS: Record<FormatColor, string> = {
  red: '#FF4A4A', yellow: '#FFE01A', green: '#5CE65C', pink: '#FF5FAF', blue: '#3DB8FF', orange: '#FF9A1F',
}

export function isFormatColor(v: unknown): v is FormatColor {
  return typeof v === 'string' && (FORMAT_COLOR_IDS as readonly string[]).indexOf(v) >= 0
}

/** Letra decomposta: texto limpo + cor / marcador por carácter */
export interface FormattedDoc {
  text: string
  color: (FormatColor | null)[]
  hl: (FormatColor | null)[]
  /** Sublinhado (na cor do texto) */
  u: boolean[]
}

const TAG_RE = /\{(?:([ch]):([a-z]+)|\/([chu])|(u))\}/g

/** Tem marcação? (atalho barato) */
export function hasLyricsFormat(raw: string | null | undefined): boolean {
  if (!raw || raw.indexOf('{') < 0) return false
  TAG_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = TAG_RE.exec(raw))) {
    if (m[3] || m[4] || isFormatColor(m[2])) return true
  }
  return false
}

export function parseLyricsFormat(raw: string | null | undefined): FormattedDoc {
  const src = String(raw ?? '')
  const doc: FormattedDoc = { text: '', color: [], hl: [], u: [] }
  if (!hasLyricsFormat(src)) {
    doc.text = src
    doc.color = new Array(src.length).fill(null)
    doc.hl = new Array(src.length).fill(null)
    doc.u = new Array(src.length).fill(false)
    return doc
  }
  const stacks: Record<FormatKind, FormatColor[]> = { c: [], h: [] }
  let uDepth = 0
  let text = ''
  const push = (chunk: string) => {
    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i]
      text += ch
      if (ch === '\n') {
        // A marcação nunca passa de uma linha para a outra
        stacks.c.length = 0
        stacks.h.length = 0
        uDepth = 0
        doc.color.push(null)
        doc.hl.push(null)
        doc.u.push(false)
      } else {
        doc.color.push(stacks.c.length ? stacks.c[stacks.c.length - 1] : null)
        doc.hl.push(stacks.h.length ? stacks.h[stacks.h.length - 1] : null)
        doc.u.push(uDepth > 0)
      }
    }
  }
  TAG_RE.lastIndex = 0
  let last = 0
  let m: RegExpExecArray | null
  while ((m = TAG_RE.exec(src))) {
    if (m[1] && !isFormatColor(m[2])) continue // etiqueta desconhecida: fica como texto
    push(src.slice(last, m.index))
    last = m.index + m[0].length
    if (m[4]) uDepth++
    else if (m[3] === 'u') uDepth = Math.max(0, uDepth - 1)
    else if (m[3]) stacks[m[3] as FormatKind].pop()
    else stacks[m[1] as FormatKind].push(m[2] as FormatColor)
  }
  push(src.slice(last))
  doc.text = text
  return doc
}

/** Letra sem marcação — o que se mostra, compara, sincroniza e ancora */
export function stripLyricsFormat(raw: string | null | undefined): string {
  const s = String(raw ?? '')
  return hasLyricsFormat(s) ? parseLyricsFormat(s).text : s
}

export function serializeLyricsFormat(doc: FormattedDoc): string {
  let out = ''
  let c: FormatColor | null = null
  let h: FormatColor | null = null
  let u = false
  const t = doc.text
  for (let i = 0; i <= t.length; i++) {
    const ch = i < t.length ? t[i] : '\n'
    const nl = ch === '\n'
    const nc = nl ? null : doc.color[i] ?? null
    const nh = nl ? null : doc.hl[i] ?? null
    const nu = nl ? false : !!doc.u?.[i]
    if (c !== nc && c) out += '{/c}'
    if (u !== nu && u) out += '{/u}'
    if (h !== nh && h) out += '{/h}'
    if (h !== nh && nh) out += `{h:${nh}}`
    if (u !== nu && nu) out += '{u}'
    if (c !== nc && nc) out += `{c:${nc}}`
    c = nc; h = nh; u = nu
    if (i < t.length) out += ch
  }
  return out
}

/** Re-escreve a marcação na forma canónica (sem etiquetas vazias, aninhamentos, etc.) */
export function normalizeLyricsFormat(raw: string | null | undefined): string {
  return serializeLyricsFormat(parseLyricsFormat(raw))
}

function clampRange(doc: FormattedDoc, start: number, end: number): [number, number] {
  const a = Math.max(0, Math.min(doc.text.length, Math.min(start, end)))
  const b = Math.max(0, Math.min(doc.text.length, Math.max(start, end)))
  return [a, b]
}

/** Aplica (ou tira, com `color` null) cor de texto / marcador a [start, end) */
export function applyFormat(doc: FormattedDoc, start: number, end: number, kind: FormatKind, color: FormatColor | null): FormattedDoc {
  const [a, b] = clampRange(doc, start, end)
  const key = kind === 'c' ? 'color' : 'hl'
  const arr = doc[key].slice()
  for (let i = a; i < b; i++) arr[i] = doc.text[i] === '\n' ? null : color
  return { ...doc, [key]: arr }
}

/** Sublinhar (ou tirar o sublinhado de) [start, end) */
export function applyUnderline(doc: FormattedDoc, start: number, end: number, on: boolean): FormattedDoc {
  const [a, b] = clampRange(doc, start, end)
  const arr = (doc.u ?? new Array(doc.text.length).fill(false)).slice()
  for (let i = a; i < b; i++) arr[i] = doc.text[i] === '\n' ? false : on
  return { ...doc, u: arr }
}

/** Todo o texto (sem quebras) de [start, end) está sublinhado? */
export function underlinedAt(doc: FormattedDoc, start: number, end: number): boolean {
  const [a, b] = clampRange(doc, start, end)
  let any = false
  for (let i = a; i < b; i++) {
    if (doc.text[i] === '\n') continue
    if (!doc.u?.[i]) return false
    any = true
  }
  return any
}

/** Limpar formatação de [start, end) */
export function clearFormat(doc: FormattedDoc, start: number, end: number): FormattedDoc {
  return applyUnderline(applyFormat(applyFormat(doc, start, end, 'c', null), start, end, 'h', null), start, end, false)
}

/** Formatação comum a todo [start, end) (para marcar o botão ativo); null se mista / nenhuma */
export function formatAt(doc: FormattedDoc, start: number, end: number, kind: FormatKind): FormatColor | null {
  const [a, b] = clampRange(doc, start, end)
  const arr = kind === 'c' ? doc.color : doc.hl
  let v: FormatColor | null | undefined
  for (let i = a; i < b; i++) {
    if (doc.text[i] === '\n') continue
    if (v === undefined) v = arr[i]
    else if (v !== arr[i]) return null
  }
  return v ?? null
}

/**
 * O texto mudou no editor (só texto limpo): leva a formatação atrás. O que
 * se escreve herda a formatação do carácter antes do cursor (na mesma
 * linha) — escrever dentro / no fim de uma palavra colorida continua a cor.
 * Colar entra como texto e herda da mesma forma.
 */
export function editFormattedText(doc: FormattedDoc, next: string, ink?: FormatColor | null): FormattedDoc {
  const prev = doc.text
  if (prev === next) return doc
  let p = 0
  const max = Math.min(prev.length, next.length)
  while (p < max && prev[p] === next[p]) p++
  let s = 0
  while (s < max - p && prev[prev.length - 1 - s] === next[next.length - 1 - s]) s++
  const insLen = next.length - p - s
  const inheritFrom = p > 0 && prev[p - 1] !== '\n' ? p - 1 : -1
  // Com `ink` (a cor escolhida para escrever, null = a normal) o texto novo
  // leva essa cor e nenhum marcador; sem `ink`, herda do carácter anterior
  const ic = ink !== undefined ? ink : inheritFrom >= 0 ? doc.color[inheritFrom] : null
  const ih = ink !== undefined ? null : inheritFrom >= 0 ? doc.hl[inheritFrom] : null
  const iu = ink !== undefined ? false : inheritFrom >= 0 ? !!doc.u?.[inheritFrom] : false
  const mid = (v: FormatColor | null) => {
    const out: (FormatColor | null)[] = []
    for (let i = 0; i < insLen; i++) out.push(next[p + i] === '\n' ? null : v)
    return out
  }
  const midU: boolean[] = []
  for (let i = 0; i < insLen; i++) midU.push(next[p + i] === '\n' ? false : iu)
  const uArr = doc.u ?? new Array(prev.length).fill(false)
  return {
    text: next,
    color: doc.color.slice(0, p).concat(mid(ic), doc.color.slice(prev.length - s)),
    hl: doc.hl.slice(0, p).concat(mid(ih), doc.hl.slice(prev.length - s)),
    u: uArr.slice(0, p).concat(midU, uArr.slice(prev.length - s)),
  }
}

export interface FormatSegment { text: string; color: FormatColor | null; hl: FormatColor | null; u?: boolean }

/** Por linha (= stripLyricsFormat(raw).split('\n')), os pedaços com a mesma formatação */
export function formatLines(raw: string | null | undefined): FormatSegment[][] {
  return docLines(parseLyricsFormat(raw))
}

export function docLines(doc: FormattedDoc): FormatSegment[][] {
  const lines: FormatSegment[][] = [[]]
  let cur: FormatSegment | null = null
  for (let i = 0; i < doc.text.length; i++) {
    const ch = doc.text[i]
    if (ch === '\n') { lines.push([]); cur = null; continue }
    const c = doc.color[i] ?? null
    const h = doc.hl[i] ?? null
    const u = !!doc.u?.[i]
    if (cur && cur.color === c && cur.hl === h && !!cur.u === u) cur.text += ch
    else { cur = u ? { text: ch, color: c, hl: h, u } : { text: ch, color: c, hl: h }; lines[lines.length - 1].push(cur) }
  }
  return lines
}

/** Formatação de UMA linha (para quem já trabalha por linhas, ex.: palco) */
export function formatLine(rawLine: string): FormatSegment[] {
  return docLines(parseLyricsFormat(rawLine.replace(/\n/g, ' ')))[0]
}

/** Tom do fundo onde a letra é desenhada: escolhe a tinta clara ou escura */
export type FormatTone = 'light' | 'dark'

/** Opacidade por omissão do marcador da letra (folha clara / fundo escuro) */
export const HL_ALPHA_LIGHT = 0.45
export const HL_ALPHA_DARK = 0.38

function hexRgba(hex: string, a: number): string {
  const h = hex.replace('#', '')
  const n = (i: number) => parseInt(h.slice(i, i + 2), 16)
  return `rgba(${n(0)}, ${n(2)}, ${n(4)}, ${a})`
}

/** Estilo inline de um pedaço (cor do texto e/ou fundo do marcador) */
export function segmentStyle(
  seg: { color: FormatColor | null; hl: FormatColor | null; u?: boolean },
  tone: FormatTone,
  hlAlpha?: (hex: string) => number,
): { color?: string; backgroundColor?: string; textDecoration?: string; textDecorationThickness?: string; textUnderlineOffset?: string } | undefined {
  if (!seg.color && !seg.hl && !seg.u) return undefined
  const st: { color?: string; backgroundColor?: string; textDecoration?: string; textDecorationThickness?: string; textUnderlineOffset?: string } = {}
  if (seg.u) {
    // Sublinhado na cor do texto; offset/espessura em em (escala com o A+)
    st.textDecoration = 'underline'
    st.textDecorationThickness = '0.08em'
    st.textUnderlineOffset = '0.14em'
  }
  if (seg.color) st.color = (tone === 'dark' ? TEXT_COLORS_DARK : TEXT_COLORS_LIGHT)[seg.color]
  if (seg.hl) {
    const hex = HIGHLIGHT_COLORS[seg.hl]
    st.backgroundColor = hexRgba(hex, hlAlpha ? hlAlpha(hex) : tone === 'dark' ? HL_ALPHA_DARK : HL_ALPHA_LIGHT)
  }
  return st
}

/** O pedaço tem formatação visível (cor, marcador ou sublinhado)? */
export function isStyledSegment(sg: { color: FormatColor | null; hl: FormatColor | null; u?: boolean }): boolean {
  return !!(sg.color || sg.hl || sg.u)
}
