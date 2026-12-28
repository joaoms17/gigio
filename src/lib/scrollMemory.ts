/* ═══════════════════════════════════════════════════════════════
   Voltar ao sítio onde se estava numa lista (concerto, Repertório,
   projeto): ao abrir uma música guarda-se o scroll (da janela e da
   lista que rola por dentro) e a linha tocada; ao voltar, repõe-se e
   a linha de onde se saiu pisca uma vez ("estás aqui").
   Fica em sessionStorage (só neste separador, 30 min).
═══════════════════════════════════════════════════════════════ */

interface Saved { item?: string; inner?: number; win?: number; at: number }

const KEY = (k: string) => `gigio-scroll:${k}`
const MAX_AGE = 30 * 60 * 1000

export function rememberScroll(key: string, opts: { item?: string; inner?: HTMLElement | null }) {
  const saved: Saved = {
    item: opts.item,
    inner: opts.inner ? opts.inner.scrollTop : undefined,
    win: window.scrollY,
    at: Date.now(),
  }
  try { sessionStorage.setItem(KEY(key), JSON.stringify(saved)) } catch { /* sem storage */ }
}

function take(key: string): Saved | null {
  try {
    const raw = sessionStorage.getItem(KEY(key))
    if (!raw) return null
    sessionStorage.removeItem(KEY(key))
    const s = JSON.parse(raw) as Saved
    return Date.now() - (s.at ?? 0) < MAX_AGE ? s : null
  } catch { return null }
}

/** A linha guardada para esta lista, sem gastar a posição (para a selecionar antes de repor) */
export function peekScrollItem(key: string): string | null {
  try {
    const raw = sessionStorage.getItem(KEY(key))
    if (!raw) return null
    const s = JSON.parse(raw) as Saved
    return Date.now() - (s.at ?? 0) < MAX_AGE ? s.item ?? null : null
  } catch { return null }
}

/**
 * Repõe o scroll guardado e garante que a linha de onde se saiu está à vista.
 * `findItem` devolve o elemento da linha (ou null se já não está na lista).
 * Durante ~600ms volta a aplicar a posição se o layout ainda mexer (dados a
 * chegar, painel ao lado), a não ser que a pessoa já tenha mexido na lista.
 * Devolve o id da linha reposta ('' sem linha), ou null se não havia nada.
 */
export function restoreScroll(key: string, inner: HTMLElement | null, findItem: (id: string) => HTMLElement | null): string | null {
  const s = take(key)
  if (!s) return null
  let touched = false
  const stop = () => { touched = true }
  const opts = { passive: true, capture: true } as const
  ;['wheel', 'touchstart', 'keydown', 'pointerdown'].forEach(ev => window.addEventListener(ev, stop, opts))
  const apply = () => {
    if (touched) return
    const innerScrolls = !!inner && inner.isConnected && inner.scrollHeight > inner.clientHeight + 1
    if (inner && innerScrolls && s.inner != null && Math.abs(inner.scrollTop - s.inner) > 2) inner.scrollTop = s.inner
    if (s.win != null && Math.abs(window.scrollY - s.win) > 2) window.scrollTo(0, s.win)
    const el = s.item ? findItem(s.item) : null
    if (!el) return
    const r = el.getBoundingClientRect()
    const box = innerScrolls && inner ? inner.getBoundingClientRect() : { top: 0, bottom: window.innerHeight }
    if (r.top < box.top || r.bottom > box.bottom) el.scrollIntoView({ block: 'center' })
  }
  apply()
  ;[120, 300, 600].forEach(ms => setTimeout(apply, ms))
  setTimeout(() => ['wheel', 'touchstart', 'keydown', 'pointerdown'].forEach(ev => window.removeEventListener(ev, stop, opts)), 700)
  // "Estás aqui": atributo próprio (o React não o apaga ao voltar a desenhar a linha)
  const el = s.item ? findItem(s.item) : null
  if (el) {
    el.removeAttribute('data-return-flash')
    void el.offsetWidth
    el.setAttribute('data-return-flash', '')
    setTimeout(() => el.removeAttribute('data-return-flash'), 1000)
  }
  return s.item ?? ''
}
