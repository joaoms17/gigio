/* ═══════════════════════════════════════════════════════════════
   Efeitos globais de interação (instalados uma vez, em main.tsx)
   - Botões compactos (só ícone): o nome aparece em hover e em
     :focus-visible, junto ao botão — não com o atraso do title nativo
   - Janelas (role=dialog) expandem a partir do sítio tocado, para não
     se perder o lugar
   - Só desktop (rato): botões magnéticos ([data-magnetic], máx. 10px)
     e spotlight do rato em cartões ([data-spotlight])
═══════════════════════════════════════════════════════════════ */
import { reducedMotion } from './motion'

const finePointer = () => !!window.matchMedia?.('(hover: hover) and (pointer: fine)').matches

/* ── Nome dos botões compactos ─────────────────────────────────── */

function compactTarget(node: EventTarget | null): HTMLElement | null {
  const el = (node as Element | null)?.closest?.('button, a[href], [role="button"]') as HTMLElement | null
  if (!el || el.hasAttribute('data-no-label')) return null
  const name = el.getAttribute('aria-label') || el.getAttribute('title') || el.dataset.label
  if (!name) return null
  // Só os que não mostram texto (ícone sozinho, ou o texto está escondido)
  const visibleText = [...el.querySelectorAll<HTMLElement>('*'), el].some(n =>
    [...n.childNodes].some(c => c.nodeType === 3 && c.textContent!.trim()) && n.getClientRects().length > 0
    && getComputedStyle(n).visibility !== 'hidden' && !n.closest('[aria-hidden="true"]'),
  )
  return visibleText ? null : el
}

function installHoverLabels() {
  const tip = document.createElement('div')
  tip.className = 'hover-label'
  tip.setAttribute('role', 'tooltip')
  tip.setAttribute('aria-hidden', 'true')
  document.body.appendChild(tip)
  let current: HTMLElement | null = null
  let savedTitle: string | null = null
  let timer: ReturnType<typeof setTimeout> | null = null

  const hide = () => {
    if (timer) { clearTimeout(timer); timer = null }
    if (current && savedTitle != null) current.setAttribute('title', savedTitle)
    current = null; savedTitle = null
    tip.classList.remove('hover-label--on')
  }
  const show = (el: HTMLElement, delay: number) => {
    if (current === el) return
    hide()
    current = el
    const name = el.getAttribute('aria-label') || el.getAttribute('title') || el.dataset.label || ''
    // Sem tooltip nativo por cima do nosso
    if (el.hasAttribute('title')) { savedTitle = el.getAttribute('title'); el.removeAttribute('title') }
    timer = setTimeout(() => {
      if (current !== el || !el.isConnected) return
      tip.textContent = name
      const r = el.getBoundingClientRect()
      tip.style.left = '0px'; tip.style.top = '0px'
      tip.classList.add('hover-label--on')
      const tw = tip.offsetWidth, th = tip.offsetHeight
      let x = r.left + r.width / 2 - tw / 2
      x = Math.max(8, Math.min(window.innerWidth - tw - 8, x))
      let y = r.top - th - 8
      tip.dataset.side = 'top'
      if (y < 8) { y = r.bottom + 8; tip.dataset.side = 'bottom' }
      tip.style.left = `${Math.round(x)}px`
      tip.style.top = `${Math.round(y)}px`
    }, delay)
  }

  document.addEventListener('pointerover', e => {
    if (e.pointerType !== 'mouse' || !finePointer()) return
    const el = compactTarget(e.target)
    if (el) show(el, 220)
    else if (current && !current.contains(e.target as Node)) hide()
  })
  document.addEventListener('pointerout', e => {
    if (current && !current.contains(e.relatedTarget as Node)) hide()
  })
  document.addEventListener('focusin', e => {
    const el = compactTarget(e.target)
    if (el && el.matches(':focus-visible')) show(el, 0)
  })
  document.addEventListener('focusout', () => hide())
  document.addEventListener('pointerdown', () => hide(), true)
  window.addEventListener('scroll', () => hide(), true)
}

/* ── Janelas a expandir do elemento tocado ─────────────────────── */

function installDialogOrigin() {
  let last: { x: number; y: number; t: number } | null = null
  document.addEventListener('pointerdown', e => { last = { x: e.clientX, y: e.clientY, t: performance.now() } }, true)
  document.addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ') return
    const r = (document.activeElement as HTMLElement | null)?.getBoundingClientRect()
    if (r) last = { x: r.left + r.width / 2, y: r.top + r.height / 2, t: performance.now() }
  }, true)
  const seen = new WeakSet<Element>()
  const grow = (d: HTMLElement) => {
    if (seen.has(d) || reducedMotion()) return
    seen.add(d)
    if (!last || performance.now() - last.t > 1200) return
    const r = d.getBoundingClientRect()
    if (!r.width || !r.height) return
    const ox = Math.max(0, Math.min(r.width, last.x - r.left))
    const oy = Math.max(0, Math.min(r.height, last.y - r.top))
    d.style.transformOrigin = `${ox}px ${oy}px`
    d.getAnimations?.().forEach(a => a.cancel())
    d.animate(
      [{ transform: 'scale(0.88)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }],
      { duration: 260, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
    )
  }
  const scan = (root: ParentNode) => {
    root.querySelectorAll?.<HTMLElement>('[role="dialog"], [role="alertdialog"], [role="menu"]').forEach(grow)
  }
  new MutationObserver(muts => {
    for (const m of muts) m.addedNodes.forEach(n => {
      if (n.nodeType !== 1) return
      const el = n as HTMLElement
      if (el.matches('[role="dialog"], [role="alertdialog"], [role="menu"]')) grow(el)
      scan(el)
    })
  }).observe(document.body, { childList: true, subtree: true })
}

/* ── Desktop: magnético e spotlight ────────────────────────────── */

function installPointerEffects() {
  let mag: HTMLElement | null = null
  const release = () => {
    if (!mag) return
    mag.style.transition = 'transform 300ms cubic-bezier(0.2, 0.8, 0.2, 1)'
    mag.style.transform = ''
    mag = null
  }
  document.addEventListener('pointermove', e => {
    if (e.pointerType !== 'mouse' || !finePointer() || reducedMotion()) return
    const t = e.target as Element | null
    // Spotlight: posição do rato no cartão
    const card = t?.closest?.('[data-spotlight]') as HTMLElement | null
    if (card) {
      const r = card.getBoundingClientRect()
      card.style.setProperty('--mx', `${e.clientX - r.left}px`)
      card.style.setProperty('--my', `${e.clientY - r.top}px`)
    }
    // Magnético: o botão puxa-se para o rato, no máximo 10px
    const m = t?.closest?.('[data-magnetic]') as HTMLElement | null
    if (m !== mag) release()
    if (!m || (m as HTMLButtonElement).disabled) return
    mag = m
    const r = m.getBoundingClientRect()
    const dx = (e.clientX - (r.left + r.width / 2)) / (r.width / 2)
    const dy = (e.clientY - (r.top + r.height / 2)) / (r.height / 2)
    m.style.transition = 'transform 120ms ease-out'
    m.style.transform = `translate(${(dx * 10).toFixed(1)}px, ${(dy * 6).toFixed(1)}px)`
  })
  document.addEventListener('pointerleave', release)
  document.addEventListener('pointerdown', release, true)
}

let installed = false
export function installUxEffects() {
  if (installed || typeof document === 'undefined') return
  installed = true
  installHoverLabels()
  installDialogOrigin()
  installPointerEffects()
}
