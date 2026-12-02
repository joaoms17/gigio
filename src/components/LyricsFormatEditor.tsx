import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  FORMAT_COLOR_IDS, FORMAT_COLOR_LABELS, HIGHLIGHT_COLORS, TEXT_COLORS_DARK, TEXT_COLORS_LIGHT,
  applyFormat, clearFormat, docLines, editFormattedText, formatAt, parseLyricsFormat, segmentStyle,
  serializeLyricsFormat, type FormatColor, type FormatKind, type FormattedDoc,
} from '../lib/lyricsFormat'
import styles from './LyricsFormatEditor.module.css'

/**
 * Editor da letra com cor do texto e marcador (modo Editar).
 *
 * Uma <textarea> normal (cursor, teclado, seleção por toque e colar ficam
 * nativos — o mais robusto no Safari do iPad) com o texto transparente, e
 * por trás dela um espelho com o mesmo tipo de letra e quebras, onde as
 * cores se desenham. A textarea só tem o texto LIMPO; a marcação
 * ({c:pink}…{/c}, {h:yellow}…{/h}) vive no `value` gravado.
 */
export default function LyricsFormatEditor({ value, onChange, placeholder, ariaLabel }: {
  value: string
  onChange: (raw: string) => void
  placeholder?: string
  ariaLabel?: string
}) {
  const taRef = useRef<HTMLTextAreaElement>(null)
  const mirrorRef = useRef<HTMLDivElement>(null)
  const docRef = useRef<{ raw: string; doc: FormattedDoc } | null>(null)
  if (!docRef.current || docRef.current.raw !== value) {
    docRef.current = { raw: value, doc: parseLyricsFormat(value) }
  }
  const doc = docRef.current.doc
  const [sel, setSel] = useState<[number, number]>([0, 0])
  const selRef = useRef<[number, number]>([0, 0])
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme === 'dark')

  // Tema muda (Definições / sistema) → tinta certa no espelho
  useEffect(() => {
    const mo = new MutationObserver(() => setDark(document.documentElement.dataset.theme === 'dark'))
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => mo.disconnect()
  }, [])

  const commit = (next: FormattedDoc) => {
    const raw = serializeLyricsFormat(next)
    docRef.current = { raw, doc: next }
    onChange(raw)
  }

  const readSel = () => {
    const ta = taRef.current
    if (!ta) return
    const s: [number, number] = [ta.selectionStart ?? 0, ta.selectionEnd ?? 0]
    selRef.current = s
    setSel(prev => (prev[0] === s[0] && prev[1] === s[1] ? prev : s))
  }

  // iOS só avisa a seleção com selectionchange no documento
  useEffect(() => {
    const on = () => { if (document.activeElement === taRef.current) readSel() }
    document.addEventListener('selectionchange', on)
    return () => document.removeEventListener('selectionchange', on)
  }, [])

  // Espelho: mesma largura útil (sem a barra de scroll) e mesmo scroll
  const syncMirror = () => {
    const ta = taRef.current
    const m = mirrorRef.current
    if (!ta || !m) return
    m.style.width = `${ta.clientWidth}px`
    m.scrollTop = ta.scrollTop
  }
  useLayoutEffect(syncMirror)
  useEffect(() => {
    const ta = taRef.current
    if (!ta || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(syncMirror)
    ro.observe(ta)
    return () => ro.disconnect()
  }, [])

  const tone = dark ? 'dark' : 'light'
  const lines = useMemo(() => docLines(doc), [doc])
  const hasSel = sel[1] > sel[0]
  const curC = hasSel ? formatAt(doc, sel[0], sel[1], 'c') : null
  const curH = hasSel ? formatAt(doc, sel[0], sel[1], 'h') : null

  const apply = (fn: (d: FormattedDoc, a: number, b: number) => FormattedDoc) => {
    const [a, b] = selRef.current
    if (b <= a) return
    commit(fn(doc, a, b))
    // A seleção fica (para trocar de cor logo a seguir)
    requestAnimationFrame(() => {
      const ta = taRef.current
      if (!ta) return
      if (document.activeElement !== ta) ta.focus({ preventScroll: true })
      ta.setSelectionRange(a, b)
      readSel()
    })
  }
  const pick = (kind: FormatKind, c: FormatColor) => apply((d, a, b) => {
    const now = formatAt(d, a, b, kind)
    return applyFormat(d, a, b, kind, now === c ? null : c) // a mesma cor outra vez: tira
  })
  // Não roubar o foco nem a seleção à textarea (toque no iPad)
  const keep = (e: { preventDefault(): void }) => e.preventDefault()
  const textPal = dark ? TEXT_COLORS_DARK : TEXT_COLORS_LIGHT

  return (
    <div className={styles.root}>
      <div className={styles.strip} role="toolbar" aria-label="Formatação da letra">
        <div className={styles.group} role="group" aria-label="Cor do texto">
          <span className={styles.groupLabel} aria-hidden="true">Texto</span>
          {FORMAT_COLOR_IDS.map(id => {
            const on = curC === id
            const name = `Cor do texto ${FORMAT_COLOR_LABELS[id].toLowerCase()}`
            return (
              <button
                key={id}
                type="button"
                className={`${styles.swatchBtn} ${on ? styles.swatchOn : ''}`}
                onPointerDown={keep}
                onMouseDown={keep}
                onClick={() => pick('c', id)}
                disabled={!hasSel}
                aria-label={name}
                aria-pressed={on}
                title={name}
              >
                <span className={styles.textSwatch} style={{ color: textPal[id] }}>A</span>
              </button>
            )
          })}
        </div>
        <div className={styles.group} role="group" aria-label="Marcador">
          <span className={styles.groupLabel} aria-hidden="true">Marcador</span>
          {FORMAT_COLOR_IDS.map(id => {
            const on = curH === id
            const name = `Marcador ${FORMAT_COLOR_LABELS[id].toLowerCase()}`
            return (
              <button
                key={id}
                type="button"
                className={`${styles.swatchBtn} ${on ? styles.swatchOn : ''}`}
                onPointerDown={keep}
                onMouseDown={keep}
                onClick={() => pick('h', id)}
                disabled={!hasSel}
                aria-label={name}
                aria-pressed={on}
                title={name}
              >
                <span className={styles.hlSwatch} style={{ backgroundColor: HIGHLIGHT_COLORS[id] }} />
              </button>
            )
          })}
        </div>
        <div className={styles.group}>
          <button
            type="button"
            className={styles.clearBtn}
            onPointerDown={keep}
            onMouseDown={keep}
            onClick={() => apply(clearFormat)}
            disabled={!hasSel || (!curC && !curH && !rangeHasFormat(doc, sel[0], sel[1]))}
            aria-label="Limpar formatação"
            title="Limpar formatação"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 7V4h16v3" /><path d="M9 20h6" /><path d="M12 4v16" /><path d="M3 3l18 18" />
            </svg>
            <span>Limpar</span>
          </button>
        </div>
        {!hasSel && <span className={styles.hint}>Seleciona texto e escolhe uma cor</span>}
      </div>

      <div className={styles.field}>
        <div ref={mirrorRef} className={`${styles.text} ${styles.mirror}`} aria-hidden="true">
          {lines.map((segs, i) => (
            <div key={i} className={styles.mirrorLine}>
              {segs.length === 0 ? '​' : segs.map((sg, k) => {
                const st = segmentStyle(sg, tone)
                return st ? <span key={k} className={styles.seg} style={st}>{sg.text}</span> : sg.text
              })}
            </div>
          ))}
        </div>
        <textarea
          ref={taRef}
          className={`${styles.text} ${styles.input}`}
          value={doc.text}
          onChange={e => { commit(editFormattedText(doc, e.target.value)); readSel() }}
          onSelect={readSel}
          onKeyUp={readSel}
          onPointerUp={readSel}
          onScroll={syncMirror}
          onPaste={e => {
            // Colar entra como texto simples (a textarea já o faz; garante o \n)
            const t = e.clipboardData?.getData('text/plain')
            if (t == null) return
            e.preventDefault()
            const ta = e.currentTarget
            const a = ta.selectionStart ?? 0
            const b = ta.selectionEnd ?? 0
            const ins = t.replace(/\r\n?/g, '\n')
            const next = doc.text.slice(0, a) + ins + doc.text.slice(b)
            commit(editFormattedText(doc, next))
            requestAnimationFrame(() => { ta.setSelectionRange(a + ins.length, a + ins.length); readSel() })
          }}
          placeholder={placeholder}
          spellCheck={false}
          aria-label={ariaLabel}
        />
      </div>
    </div>
  )
}

function rangeHasFormat(doc: FormattedDoc, a: number, b: number): boolean {
  for (let i = a; i < b; i++) if (doc.color[i] || doc.hl[i]) return true
  return false
}
