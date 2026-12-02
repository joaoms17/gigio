import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  FORMAT_COLOR_IDS, FORMAT_COLOR_LABELS, TEXT_COLORS_DARK, TEXT_COLORS_LIGHT,
  applyFormat, applyUnderline, docLines, editFormattedText, formatAt, parseLyricsFormat, segmentStyle, underlinedAt,
  serializeLyricsFormat, type FormatColor, type FormattedDoc,
} from '../lib/lyricsFormat'
import styles from './LyricsFormatEditor.module.css'

const INK_KEY = 'gigio-lyrics-ink'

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
  // Cor com que se escreve (null = a cor normal da letra); lembrada no aparelho
  const [ink, setInk] = useState<FormatColor | null>(() => {
    try { const v = localStorage.getItem(INK_KEY); return v && (FORMAT_COLOR_IDS as readonly string[]).includes(v) ? v as FormatColor : null } catch { return null }
  })
  const chooseInk = (c: FormatColor | null) => {
    setInk(c)
    try { c ? localStorage.setItem(INK_KEY, c) : localStorage.removeItem(INK_KEY) } catch { /* sem storage */ }
    requestAnimationFrame(() => { const ta = taRef.current; if (ta && document.activeElement !== ta) ta.focus({ preventScroll: true }) })
  }
  // Desfazer: versões anteriores (a escrita seguida conta como um passo)
  const [history, setHistory] = useState<string[]>([])
  const lastPushRef = useRef(0)
  const pushHistory = (raw: string, coalesce: boolean) => {
    const now = Date.now()
    if (coalesce && now - lastPushRef.current < 800) { lastPushRef.current = now; return }
    lastPushRef.current = now
    setHistory(h => (h[h.length - 1] === raw ? h : h.concat(raw).slice(-100)))
  }
  const undo = () => {
    if (history.length === 0) return
    const prev = history[history.length - 1]
    setHistory(h => h.slice(0, -1))
    lastPushRef.current = 0
    docRef.current = { raw: prev, doc: parseLyricsFormat(prev) }
    onChange(prev)
  }
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme === 'dark')

  // Tema muda (Definições / sistema) → tinta certa no espelho
  useEffect(() => {
    const mo = new MutationObserver(() => setDark(document.documentElement.dataset.theme === 'dark'))
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => mo.disconnect()
  }, [])

  const commit = (next: FormattedDoc, coalesce = false) => {
    pushHistory(docRef.current?.raw ?? value, coalesce)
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

  // Com texto selecionado, as cores pintam a seleção (e o Sublinhar
  // sublinha-a); sem seleção, a cor é a tinta com que se escreve
  const hasSel = sel[1] > sel[0]
  const selColor = hasSel ? formatAt(doc, sel[0], sel[1], 'c') : null
  const selUnder = hasSel && underlinedAt(doc, sel[0], sel[1])
  const restoreSel = (a: number, b: number) => requestAnimationFrame(() => {
    const ta = taRef.current
    if (!ta) return
    if (document.activeElement !== ta) ta.focus({ preventScroll: true })
    ta.setSelectionRange(a, b)
    readSel()
  })
  const pickColor = (c: FormatColor | null) => {
    const [a, b] = selRef.current
    if (b > a) {
      commit(applyFormat(doc, a, b, 'c', c))
      restoreSel(a, b)
    } else chooseInk(c)
  }
  const toggleUnderline = () => {
    const [a, b] = selRef.current
    if (b <= a) return
    commit(applyUnderline(doc, a, b, !underlinedAt(doc, a, b)))
    restoreSel(a, b)
  }

  const tone = dark ? 'dark' : 'light'
  const lines = useMemo(() => docLines(doc), [doc])

  // Não roubar o foco nem a seleção à textarea (toque no iPad)
  const keep = (e: { preventDefault(): void }) => e.preventDefault()
  const textPal = dark ? TEXT_COLORS_DARK : TEXT_COLORS_LIGHT

  return (
    <div className={styles.root}>
      <div className={styles.strip} role="toolbar" aria-label="Cor da escrita">
        <div className={styles.group} role="group" aria-label="Cor com que escreves">
          <span className={styles.groupLabel} aria-hidden="true">{hasSel ? 'Pintar seleção' : 'Escrever a'}</span>
          {([null, ...FORMAT_COLOR_IDS] as (FormatColor | null)[]).map(id => {
            const name = id ? FORMAT_COLOR_LABELS[id] : (dark ? 'Branco' : 'Preto')
            const on = hasSel ? selColor === id : ink === id
            return (
              <button
                key={id ?? 'default'}
                type="button"
                className={`${styles.textBtn} ${on ? styles.btnOn : ''}`}
                onPointerDown={keep}
                onClick={() => pickColor(id)}
                aria-pressed={on}
                aria-label={hasSel ? `Pintar a ${name.toLowerCase()}` : `Escrever a ${name.toLowerCase()}`}
                title={name}
              >
                <span className={styles.textA} style={{ color: id ? textPal[id] : 'var(--text)' }}>A</span>
                <span className={styles.textBar} style={{ background: id ? textPal[id] : 'var(--text)' }} />
              </button>
            )
          })}
        </div>
        <div className={styles.group}>
          <button
            type="button"
            className={`${styles.clearBtn} ${selUnder ? styles.btnOn : ''}`}
            onPointerDown={keep}
            onClick={toggleUnderline}
            disabled={!hasSel}
            aria-pressed={selUnder}
            aria-label="Sublinhar"
            title={hasSel ? 'Sublinhar a seleção' : 'Seleciona texto para sublinhar'}
          >
            <span style={{ textDecoration: 'underline', textUnderlineOffset: '0.18em', fontWeight: 700 }} aria-hidden="true">S</span>
            <span>Sublinhar</span>
          </button>
        </div>
        <div className={`${styles.group} ${styles.groupEnd}`}>
          <button
            type="button"
            className={styles.clearBtn}
            onPointerDown={keep}
            onClick={undo}
            disabled={history.length === 0}
            aria-label="Desfazer"
            title="Desfazer"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5" /><path d="M4 9h11a5 5 0 0 1 0 10h-3" /></svg>
            <span>Desfazer</span>
          </button>
        </div>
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
          onChange={e => { commit(editFormattedText(doc, e.target.value, ink), true); readSel() }}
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
            commit(editFormattedText(doc, next, ink))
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

