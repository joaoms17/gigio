import type { CSSProperties } from 'react'
import styles from './LyricsView.module.css'
import { formatLines, hasLyricsFormat, segmentStyle, type FormatTone } from '../lib/lyricsFormat'

const SECTION_MAP: Record<string, string> = {
  verse: 'VERSO',
  'pre-chorus': 'PRÉ-CHORUS',
  prechorus: 'PRÉ-CHORUS',
  'post-chorus': 'PÓS-CHORUS',
  chorus: 'CHORUS',
  bridge: 'PONTE',
  intro: 'INTRO',
  outro: 'OUTRO',
  hook: 'HOOK',
  refrain: 'REFRÃO',
  instrumental: 'INSTRUMENTAL',
  solo: 'SOLO',
  interlude: 'INTERLÚDIO',
}

export function fmtSection(raw: string) {
  const numMatch = raw.match(/(\d+)\s*$/)
  const num = numMatch ? ' ' + numMatch[1] : ''
  const key = raw.replace(/\d+\s*$/, '').replace(/[:]/g, '').trim().toLowerCase()
  const label = SECTION_MAP[key] ?? raw.replace(/\s*\d+\s*$/, '').toUpperCase()
  return label + num
}

/**
 * Cor → [r, g, b]. Aceita #rgb, #rgba, #rrggbb, #rrggbbaa e rgb()/rgba()
 * (dados antigos do concert_theme); devolve null para qualquer outro formato.
 */
export function parseRgb(color: unknown): [number, number, number] | null {
  // Tolerante a um concert_theme guardado incompleto (cor em falta) —
  // o modo palco nunca pode rebentar por causa de uma preferência
  if (typeof color !== 'string') return null
  const c = color.trim()
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(c)
  if (hex) {
    let h = hex[1]
    if (h.length <= 4) h = h.split('').map(ch => ch + ch).join('')
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]
  }
  const fn = /^rgba?\(\s*(\d{1,3}(?:\.\d+)?)[\s,]+(\d{1,3}(?:\.\d+)?)[\s,]+(\d{1,3}(?:\.\d+)?)/i.exec(c)
  if (fn) {
    const ch = (v: string) => Math.min(255, Math.round(Number(v)))
    return [ch(fn[1]), ch(fn[2]), ch(fn[3])]
  }
  return null
}

/**
 * Cor do utilizador (concert_theme) com transparência, calculada em JS —
 * o Safari do iPadOS antigo não mistura cores em CSS. Um formato que não
 * se reconhece devolve `fallback` (para fundos tintados: nunca a cor opaca,
 * que tapava a letra) ou, sem fallback, a cor tal como está (tintas de texto).
 */
export function withAlpha(color: string, alpha: number, fallback?: string): string {
  const rgb = parseRgb(color)
  if (!rgb) return fallback ?? color
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`
}

/** Tom de um fundo (para a cor do texto da letra); sem cor reconhecida → o tema da app */
export function toneOfBg(bg: string | null | undefined): FormatTone | undefined {
  const rgb = parseRgb(bg)
  if (!rgb) return undefined
  const [r, g, b] = rgb
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.5 ? 'dark' : 'light'
}

/** Medidas dos rótulos de secção: as do telemóvel (< 768px) ou as do tablet */
export type SectionMetrics = 'phone' | 'tablet'

export default function LyricsView({ lyrics: formatted, activeLine, accent, fontSize, lineHeight, metrics, gutter, tone, hlAlpha }: {
  /** A letra tal como está gravada — pode trazer marcação de cor (src/lib/lyricsFormat) */
  lyrics: string; activeLine?: number; accent?: string
  fontSize?: number; lineHeight?: number
  /**
   * Fixa as medidas dos rótulos de secção em vez de seguir o ecrã — o layout
   * de referência das anotações antigas reproduz o aparelho onde se desenhou
   */
  metrics?: SectionMetrics
  /** Calha lateral (px de cada lado): o texto quebra dentro dela (anotações de margem) */
  gutter?: number
  /** Tom do fundo (cor do texto clara / escura); por omissão o tema da app */
  tone?: FormatTone
  /** Opacidade do marcador da letra por cor (palco: markerAlpha) */
  hlAlpha?: (hex: string) => number
}) {
  // Com marcação: o texto desenhado é o LIMPO (as anotações ancoram aos
  // offsets dele); a cor vem em <span>s dentro da linha
  const fmt = hasLyricsFormat(formatted) ? formatLines(formatted) : null
  const lyrics = fmt ? fmt.map(l => l.map(sg => sg.text).join('')).join('\n') : formatted
  const toneUsed: FormatTone = tone ?? (typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light')
  if (!lyrics?.trim()) return <span className={styles.hint}>Sem letra</span>
  const vars: Record<string, string | number> = {}
  if (fontSize) vars['--lyric-size'] = `${fontSize}px`
  if (lineHeight) vars['--lyric-lh'] = lineHeight
  if (gutter && gutter > 0) {
    vars.paddingLeft = `${gutter}px`
    vars.paddingRight = `${gutter}px`
  }
  // Acento explícito (modo palco) — senão os rótulos usam o --accent-text da app
  if (accent) {
    vars['--lyric-accent'] = accent
    // Mesma faixa da linha ativa do palco (--stage-accent-soft, 0.14)
    vars['--lyric-accent-soft'] = withAlpha(accent, 0.14, 'transparent')
  }
  const rootStyle = Object.keys(vars).length ? (vars as CSSProperties) : undefined
  // data-ln = índice da linha no texto (lyrics.split('\n')): as anotações
  // ancoram cada ponto a um carácter dessa linha (src/lib/annotations).
  // O texto tem de continuar a ser filho direto — é esse nó que se mede.
  return (
    <div className={styles.root} style={rootStyle} data-metrics={metrics}>
      {lyrics.split('\n').map((line, i) => {
        const t = line.trim()
        const sec = t.match(/^\[(.+?)\]$/)
        if (sec) return <div key={i} data-ln={i} data-sec="" className={styles.section}>{fmtSection(sec[1])}</div>
        if (t === '') return <div key={i} className={styles.break} />
        const active = i === activeLine
        return (
          <div
            key={i}
            data-ln={i}
            data-activeline={active || undefined}
            // Destaque só de fundo + barra: pôr a negrito refazia o fluxo do
            // texto e desalinhava os traços das anotações desenhados por cima
            className={active ? `${styles.line} ${styles.lineActive}` : styles.line}
          >
            {fmt && fmt[i].some(sg => sg.color || sg.hl || sg.u)
              ? fmt[i].map((sg, k) => {
                  const st = segmentStyle(sg, toneUsed, hlAlpha)
                  return st ? <span key={k} className={styles.fmt} style={st}>{sg.text}</span> : sg.text
                })
              : line}
          </div>
        )
      })}
    </div>
  )
}
