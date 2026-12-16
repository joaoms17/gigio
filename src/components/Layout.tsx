import { useEffect, useState } from 'react'
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { signOut } from '../lib/auth'
import { useAuth } from '../hooks/useAuth'
import { useConfirm } from './ConfirmDialog'
import { useOnline } from '../hooks/useNetworkStatus'
import { listConcerts, onOfflineChange } from '../lib/offline/store'
import { unsentOrdersBeforeSignOut } from '../lib/offline/sync'
import { unsentOrdersText } from '../lib/offline/logic'
import styles from './Layout.module.css'
import { useSlidingIndicator } from '../lib/motion'
import Wordmark, { BrandMark } from './Wordmark'

interface Props { children?: React.ReactNode }

function initials(name: string) {
  const p = name.trim().split(/\s+/)
  return ((p[0]?.[0] ?? '') + (p[1]?.[0] ?? '')).toUpperCase() || '?'
}

/* Ícones v2: traço 1.8, cantos secos (miter/square), sempre currentColor */
const ICON_PROPS = {
  width: 22,
  height: 22,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.8,
  strokeLinecap: 'square' as const,
  strokeLinejoin: 'miter' as const,
  'aria-hidden': true,
}

const ICONS = {
  concertos: (
    <svg {...ICON_PROPS}>
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M3 10h18M8 3v4M16 3v4" />
    </svg>
  ),
  repertorio: (
    <svg {...ICON_PROPS}>
      <circle cx="7" cy="18" r="3" />
      <path d="M10 18V5l9-2v12" />
      <circle cx="16" cy="15" r="3" />
    </svg>
  ),
  projetos: (
    <svg {...ICON_PROPS}>
      <circle cx="9" cy="8" r="4" />
      <path d="M2 21c0-3.9 3.1-7 7-7s7 3.1 7 7" />
      <path d="M17 4.5c1.8.8 3 2.6 3 4.5s-1.2 3.7-3 4.5M19.5 14.6c1.6 1.3 2.5 3.2 2.5 5.4" />
    </svg>
  ),
  sair: (
    <svg {...ICON_PROPS} width={20} height={20}>
      <path d="M9 21H4V3h5M16 17l5-5-5-5M21 12H9" />
    </svg>
  ),
}

/* Um item de navegação acende em todas as rotas da sua secção:
   prefixo terminado em "/" = qualquer subrota; sem "/" = a rota exata ou filhas. */
function matchesSection(path: string, prefixes: string[]) {
  return prefixes.some(p =>
    p.endsWith('/') ? path.startsWith(p) : path === p || path.startsWith(p + '/'),
  )
}

type SectionKey = 'projetos' | 'concertos' | 'repertorio'

const NAV_ITEMS: { key: SectionKey; to: string; icon: React.ReactNode; label: string; match: string[] }[] = [
  { key: 'projetos', to: '/', icon: ICONS.projetos, label: 'Projetos', match: ['/projects'] },
  { key: 'concertos', to: '/setlists', icon: ICONS.concertos, label: 'Concertos', match: ['/setlists', '/setlist/', '/calendar', '/concertos/'] },
  { key: 'repertorio', to: '/library', icon: ICONS.repertorio, label: 'Repertório', match: ['/library', '/songs/', '/search'] },
]

/* Secção ativa da navegação. Música (/songs/:id) e Procurar (/search) são
   sub-rotas partilhadas: herdam a secção de onde se veio (?setlist= → Concertos,
   ?project= → Projetos), tal como a raiz das breadcrumbs dessas páginas — o item
   aceso no rail/tab bar e a 1.ª breadcrumb dizem sempre o mesmo. */
function activeSection(pathname: string, search: string): SectionKey | null {
  if (pathname === '/') return 'projetos'
  if (pathname.startsWith('/songs/') || pathname === '/search') {
    const q = new URLSearchParams(search)
    if (q.get('setlist')) return 'concertos'
    if (q.get('project')) return 'projetos'
  }
  return NAV_ITEMS.find(item => matchesSection(pathname, item.match))?.key ?? null
}

/* Partilhado com as páginas via <Outlet context>: as Breadcrumbs alinham a raiz
   com a secção ativa (sem exports extra neste módulo — fast refresh). */
export interface LayoutOutletContext {
  navSection: { label: string; to: string } | null
  navLabels: string[]
}

export default function Layout({ children }: Props) {
  const navigate = useNavigate()
  // O item ativo da navegação: o fundo desliza para o novo
  const railIndRef = useSlidingIndicator<HTMLElement>('soft')
  const tabIndRef = useSlidingIndicator<HTMLElement>('soft')
  const { pathname, search } = useLocation()
  const { user } = useAuth()
  const confirmDialog = useConfirm()
  // Sem rede: o browser diz que não há, ou um pedido acabou de falhar (Wi-Fi sem internet)
  const offline = !useOnline()
  const userId = user?.id
  // Concertos guardados neste aparelho — o aviso diz que esses funcionam
  const [savedCount, setSavedCount] = useState(0)
  useEffect(() => {
    if (!offline || !userId) return
    let alive = true
    const count = () => { listConcerts(userId).then(l => { if (alive) setSavedCount(l.length) }, () => {}) }
    count()
    const unsub = onOfflineChange(count)
    return () => { alive = false; unsub() }
  }, [offline, userId])
  // O aviso está no ecrã: os toasts sobem para não o taparem (Toast.module.css)
  useEffect(() => {
    if (!offline) return
    document.body.setAttribute('data-net-banner', '')
    return () => document.body.removeAttribute('data-net-banner')
  }, [offline])
  const displayName: string = user?.user_metadata?.display_name ?? user?.email?.split('@')[0] ?? ''

  async function handleSignOut() {
    // Uma ordem mudada sem rede ainda por enviar: tenta-se agora; se não for, o diálogo diz que se perde
    const unsent = userId ? await unsentOrdersBeforeSignOut(userId) : []
    const ok = await confirmDialog({
      title: 'Terminar sessão',
      message: `Terminar a sessão neste dispositivo? Os concertos guardados para usar sem rede são apagados.${unsentOrdersText(unsent)}`,
      confirmLabel: 'Sair',
      danger: true,
    })
    if (!ok) return
    await signOut(userId)
    // Recarrega: o cliente do Supabase arranca sem a sessão em memória
    window.location.href = '/auth'
  }

  const sectionKey = activeSection(pathname, search)
  const navItems = NAV_ITEMS.map(item => ({ ...item, active: item.key === sectionKey }))
  const section = NAV_ITEMS.find(item => item.key === sectionKey)
  const outletContext: LayoutOutletContext = {
    navSection: section ? { label: section.label, to: section.to } : null,
    navLabels: NAV_ITEMS.map(item => item.label),
  }
  const settingsActive = matchesSection(pathname, ['/settings'])
  /* Música: página de altura fixa (scroll interno) que gere a própria margem
     com os mesmos valores do contentor — fica fora da normalização */
  const bleed = pathname.startsWith('/songs/')

  return (
    <div className={styles.shell}>

      {offline && (
        <div className={styles.offlineBanner} role="status" aria-live="polite" data-offline-banner="">
          <span className={styles.offlineLed} aria-hidden="true" />
          <span className={styles.offlineLabel}>Sem ligação</span>
          {/* Telemóvel: a versão curta (cabe numa linha — o aviso fica fixo por cima do conteúdo) */}
          <span className={`${styles.offlineText} ${styles.offlineTextLong}`}>
            {savedCount > 0
              ? `${savedCount} ${savedCount === 1 ? 'concerto guardado funciona' : 'concertos guardados funcionam'} sem rede. Edições bloqueadas`
              : 'As alterações não são guardadas sem rede'}
          </span>
          <span className={`${styles.offlineText} ${styles.offlineTextShort}`}>
            {savedCount > 0
              ? `${savedCount} ${savedCount === 1 ? 'concerto funciona' : 'concertos funcionam'} sem rede`
              : 'Alterações não guardadas'}
          </span>
        </div>
      )}

      {/* ── RAIL (tablet + desktop) ── */}
      {/* O <aside> estica a toda a altura (fundo + hairline contínuos);
          o conteúdo interno fica colado ao viewport. */}
      <aside className={styles.rail}>
        <div className={styles.railInner}>
          <Link to="/" className={styles.brand} aria-label="gigio — Projetos">
            <BrandMark size={40} />
          </Link>

          <nav ref={railIndRef} className={styles.railNav} aria-label="Navegação principal">
            {navItems.map(item => (
              <Link
                key={item.to}
                to={item.to}
                aria-current={item.active ? 'page' : undefined}
                className={`${styles.railItem} ${item.active ? styles.railActive : ''}`}
              >
                <span className={styles.railIcon}>{item.icon}</span>
                <span className={styles.railLabel}>{item.label}</span>
              </Link>
            ))}
          </nav>

          <div className={styles.railBottom}>
            <Link
              to="/settings"
              aria-current={settingsActive ? 'page' : undefined}
              className={`${styles.railItem} ${styles.railAvatarItem} ${settingsActive ? styles.railActive : ''}`}
              title="Perfil e definições"
              aria-label="Perfil e definições"
            >
              <span className={styles.avatar}>{initials(displayName)}</span>
            </Link>
            <button className={styles.signOutBtn} onClick={handleSignOut} title="Terminar sessão" aria-label="Terminar sessão">
              {ICONS.sair}
            </button>
          </div>
        </div>
      </aside>

      {/* ── TOP BAR (telemóvel) ── */}
      <header className={styles.topbar}>
        <Wordmark size={27} />
        <button
          className={`${styles.topUser} ${settingsActive ? styles.topUserActive : ''}`}
          onClick={() => navigate('/settings')}
          aria-label="Perfil e definições"
          aria-current={settingsActive ? 'page' : undefined}
        >
          <span className={styles.avatar}>{initials(displayName)}</span>
        </button>
      </header>

      {/* ── CONTEÚDO ── */}
      {/* Com o aviso "Sem ligação" fixo em baixo, o fim da página sobe acima dele */}
      <main className={`${styles.main} ${bleed ? styles.mainBleed : ''} ${offline && !bleed ? styles.mainWithBanner : ''}`}>
        {children ?? <Outlet context={outletContext} />}
      </main>

      {/* ── TAB BAR (telemóvel) ── */}
      <nav ref={tabIndRef} className={styles.bottomNav} aria-label="Navegação principal">
        {navItems.map(item => (
          <Link
            key={item.to}
            to={item.to}
            aria-current={item.active ? 'page' : undefined}
            className={`${styles.tabItem} ${item.active ? styles.tabActive : ''}`}
          >
            <span className={styles.tabIcon}>{item.icon}</span>
            <span className={styles.tabLabel}>{item.label}</span>
          </Link>
        ))}
      </nav>

    </div>
  )
}
