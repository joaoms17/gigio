import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useParams, useNavigate, useLocation } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../hooks/useAuth'
import { useOnline } from '../../hooks/useNetworkStatus'
import { transposeChordsText } from '../../lib/transpose'
import AnnotatedLyrics from '../../components/AnnotatedLyrics'
import { fetchAnnotations, loadAnnotations } from '../../lib/annotations/storage'
import { markerAlpha, payloadHasVisible, readPayload } from '../../lib/annotations/anchor'
import { isLikelyOffline, runQuery } from '../../lib/offline/net'
import { applyPendingOrder, savedAtLabel, type OfflineAnnotation, type OfflineConcert } from '../../lib/offline/logic'
import {
  getPendingOrder, loadTheme, onOfflineChange, patchConcert, peekConcert, readConcert, setPendingOrder, touchConcert,
} from '../../lib/offline/store'
import { fetchConcert, fetchTheme, sendOrder } from '../../lib/offline/sync'
import { useConfirm } from '../../components/ConfirmDialog'
import { useToast } from '../../components/Toast'
import { parseRgb, withAlpha, toneOfBg } from '../../components/LyricsView'
import { segmentStyle, stripLyricsFormat } from '../../lib/lyricsFormat'
import type { SetlistSong, Song, ConcertTheme, LyricLine } from '../../types'
import styles from './ConcertPage.module.css'
import { DEFAULT_CONCERT_THEME, normalizeConcertTheme } from '../../lib/concertTheme'
import {
  parseStageLines, stageLyricsText, resolveStageTiming, activeLineAt, lineStartMs,
  nextLyricLine, prevLyricLine, type StageLine,
} from '../../lib/lyricsTiming'

type Row = SetlistSong & { song: Song }
type ContentView = 'lyrics' | 'chords' | 'annotations'

/** Confirmação não-bloqueante no topo da letra ("SINCRONIZADO · 1:24", …) */
type Chip = {
  n: number
  label: string
  value?: string
  suffix?: string
  /** LED aceso = relógio a correr; apagado = parado */
  live: boolean
  ms: number
}

/** Coluna de alinhamento aberta/recolhida (≥1024px) — por dispositivo */
const SIDEBAR_KEY = 'gigio-concert-sidebar'
/**
 * Limiares por media query (e não por innerWidth): o CSS usa exatamente as
 * mesmas, por isso coluna/folha e escala da letra nunca divergem (zoom com
 * larguras fracionárias, pinch-zoom do iOS)
 */
const WIDE_QUERY = '(min-width: 1024px)'
const TABLET_QUERY = '(min-width: 768px)'
/** Voltar a uma música há menos disto retoma onde estava (toque/swipe acidental) */
const RESUME_WINDOW_MS = 2 * 60 * 1000
/** Uma música que arrancou, ou que esteve aberta este tempo, conta como tocada */
const PLAYED_MIN_MS = 45 * 1000
/** LINHA › logo depois de o relógio acender uma linha = confirmar essa linha */
const LINE_GRACE_MS = 800
/** Uma linha ancorada por nós (toque, ‹ ›) conta como a atual durante isto (›› e ‹‹ rápidos) */
const ANCHOR_HOLD_MS = 1500
/** Janela do 2.º toque que confirma mudar de música pelo pedal/setas */
const ARM_MS = 2000
/** Janela do 2.º toque numa linha da coluna com a música a tocar */
const ARM_ROW_MS = 2500
/**
 * Posição no concerto também em localStorage (com hora): se o iOS fechar a
 * app em segundo plano, o sessionStorage pode perder-se e o concerto voltava
 * à 1.ª música. Vale durante isto.
 */
const POS_KEY = (setlistId: string) => `gigio-concert-pos-${setlistId}`
const POS_TTL_MS = 12 * 60 * 60 * 1000

interface SavedPos { rowId: string | null; idx: number; played: string[]; at: number }

/** Linha onde começar quando o palco se abre a partir de uma música (-1 = não está) */
function findStartRow(rows: Row[], at: { row: string | null; song: string | null }): number {
  if (at.row) {
    const i = rows.findIndex(r => r.id === at.row)
    if (i >= 0) return i
  }
  return at.song ? rows.findIndex(r => r.song_id === at.song) : -1
}

function readSavedPos(setlistId: string | undefined): SavedPos | null {
  if (!setlistId) return null
  try {
    const raw = JSON.parse(localStorage.getItem(POS_KEY(setlistId)) ?? 'null')
    if (!raw || typeof raw.at !== 'number' || Date.now() - raw.at > POS_TTL_MS) return null
    return {
      rowId: typeof raw.rowId === 'string' ? raw.rowId : null,
      idx: Number.isInteger(raw.idx) && raw.idx >= 0 ? raw.idx : 0,
      played: Array.isArray(raw.played) ? raw.played.filter((x: unknown): x is string => typeof x === 'string') : [],
      at: raw.at,
    }
  } catch { return null }
}

function fmtTime(secs: number) {
  const s = Math.max(0, Math.floor(secs))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** Posição de setlist sempre com 2 dígitos: 01, 02… (assinatura v2) */
function pad2(n: number) {
  return String(n).padStart(2, '0')
}

/** Tempo (ms) da última linha com tempo; -1 se não houver */
function lastTimeMs(times: readonly (number | null)[] | null) {
  let last = -1
  if (times) for (const t of times) if (t != null && t > last) last = t
  return last
}

/** matchMedia com o evento change (addListener no Safari antigo) */
function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() => {
    try { return window.matchMedia(query).matches } catch { return false }
  })
  useEffect(() => {
    let mql: MediaQueryList
    try { mql = window.matchMedia(query) } catch { return }
    const onChange = () => setMatches(mql.matches)
    onChange()
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', onChange)
      return () => mql.removeEventListener('change', onChange)
    }
    mql.addListener(onChange)
    return () => mql.removeListener(onChange)
  }, [query])
  return matches
}

// Inline stroke icons — replace the old Unicode glyphs (✕ ✎ ✏ ♩ ◉ ≡ ▶ ‹ › ▲ ▼ ↩)
const sp = {
  fill: 'none', stroke: 'currentColor', strokeWidth: 2,
  strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const,
  'aria-hidden': true,
}
const ICONS = {
  close: (
    <svg width="20" height="20" viewBox="0 0 24 24" {...sp}>
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  ),
  pen: (
    <svg width="20" height="20" viewBox="0 0 24 24" {...sp}>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
    </svg>
  ),
  note: (
    <svg width="20" height="20" viewBox="0 0 24 24" {...sp}>
      <circle cx="8" cy="18" r="4" />
      <path d="M12 18V3l7 4" />
    </svg>
  ),
  metronome: (
    <svg width="20" height="20" viewBox="0 0 24 24" {...sp}>
      <path d="M10 3.5h4L17.5 20a0.6 0.6 0 0 1-.6.7H7.1a0.6 0.6 0 0 1-.6-.7L10 3.5z" />
      <path d="M12 14.5 18.5 5" />
    </svg>
  ),
  list: (
    <svg width="20" height="20" viewBox="0 0 24 24" {...sp}>
      <path d="M4 6h16M4 12h16M4 18h16" />
    </svg>
  ),
  prev: (
    <svg width="26" height="26" viewBox="0 0 24 24" {...sp} strokeWidth={2.5}>
      <path d="M15 18l-6-6 6-6" />
    </svg>
  ),
  next: (
    <svg width="26" height="26" viewBox="0 0 24 24" {...sp} strokeWidth={2.5}>
      <path d="M9 6l6 6-6 6" />
    </svg>
  ),
  // |‹  ›| — saltar uma LINHA de letra (as ‹ › dos cantos são para mudar de música)
  lineBack: (
    <svg width="22" height="22" viewBox="0 0 24 24" {...sp} strokeWidth={2.25}>
      <path d="M6 5v14" />
      <path d="M17 6l-6 6 6 6" />
    </svg>
  ),
  lineNext: (
    <svg width="22" height="22" viewBox="0 0 24 24" {...sp} strokeWidth={2.25}>
      <path d="M18 5v14" />
      <path d="M7 6l6 6-6 6" />
    </svg>
  ),
  play: (
    <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M7.5 4.5v15L19.5 12z" />
    </svg>
  ),
  playSmall: (
    <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M6 3.5v17L21 12z" />
    </svg>
  ),
  pause: (
    <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="6" y="5" width="4.5" height="14" rx="0.8" />
      <rect x="13.5" y="5" width="4.5" height="14" rx="0.8" />
    </svg>
  ),
  pauseSmall: (
    <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="5" y="4" width="5" height="16" rx="1" />
      <rect x="14" y="4" width="5" height="16" rx="1" />
    </svg>
  ),
  up: (
    <svg width="20" height="20" viewBox="0 0 24 24" {...sp}>
      <path d="M6 15l6-6 6 6" />
    </svg>
  ),
  down: (
    <svg width="20" height="20" viewBox="0 0 24 24" {...sp}>
      <path d="M6 9l6 6 6-6" />
    </svg>
  ),
  follow: (
    <svg width="18" height="18" viewBox="0 0 24 24" {...sp}>
      <circle cx="12" cy="12" r="7" />
      <circle cx="12" cy="12" r="2" />
      <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
    </svg>
  ),
}

export default function ConcertPage() {
  const { id } = useParams<{ id: string }>()
  const { user } = useAuth()
  // String estável: o objeto `user` muda a cada renovação do token (e ao
  // voltar ao primeiro plano) — depender dele parava o relógio a meio. E
  // fixa: uma sessão terminada a meio do concerto (recusada pelo servidor —
  // o AuthGuard mantém o palco) não pode desmontar nada nem largar a cópia;
  // só outro utilizador a entrar a muda
  const [stageUserId, setStageUserId] = useState(user?.id)
  if (user?.id && user.id !== stageUserId) setStageUserId(user.id)
  const userId = stageUserId
  const sessionGone = !user && !!userId
  const navigate = useNavigate()
  const location = useLocation()
  const confirmDialog = useConfirm()
  const toast = useToast()

  // Cópia guardada neste aparelho já lida nesta sessão (ex.: vindo da página
  // do concerto): o 1.º render já tem as músicas — sem "a carregar"
  const [peeked] = useState<OfflineConcert | null>(() => (id && userId ? peekConcert(userId, id) : null))
  const [songs, setSongs] = useState<Row[]>(() => (peeked?.rows ?? []) as Row[])
  // De onde vêm os dados: a cópia local aparece logo, a rede substitui-a;
  // 'missing' = sem rede e sem cópia (nunca um spinner infinito); 'gone' =
  // o servidor diz que não existe / sem acesso, e não há cópia
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'missing' | 'gone' | 'error'>(peeked ? 'ready' : 'loading')
  // Hora da cópia que está no ecrã (null = veio da rede agora ou ainda não há)
  const [copySavedAt, setCopySavedAt] = useState<number | null>(peeked?.savedAt ?? null)
  // Anotações do utilizador na cloud, guardadas com o concerto (sem rede são estas)
  const [cloudAnn, setCloudAnn] = useState<Record<string, OfflineAnnotation>>(() => peeked?.annotations ?? {})
  // A ordem mudada aqui sem rede ainda não chegou ao servidor (etiqueta no alinhamento)
  const [orderPending, setOrderPending] = useState(false)
  // Volta a ler o concerto (a rede voltou com o palco vazio)
  const [reloadKey, setReloadKey] = useState(0)
  // Restore the position in this setlist (kept per concert in sessionStorage,
  // so exiting to fix a lyric mid-show doesn't send us back to song 1; and in
  // localStorage for 12 h, in case iOS closes the app in the background)
  const [sessionPos] = useState(() => {
    try {
      const raw = sessionStorage.getItem(`concert-pos-${id}`)
      const saved = Number(raw)
      return raw !== null && Number.isInteger(saved) && saved >= 0 ? saved : null
    } catch { return null }
  })
  // Só quando esta sessão do browser não tem posição (a app foi fechada)
  const [savedPos] = useState(() => (sessionPos === null ? readSavedPos(id) : null))
  // Aberto a partir de uma música (página da música, detalhes da linha):
  // ?row=<linha do alinhamento> ou ?song=<música> começa nessa música, por
  // cima da posição guardada. Lido uma vez; o URL fica limpo logo a seguir
  // (recarregar ou voltar a entrar retoma onde se ia)
  const [startAt] = useState(() => {
    const q = new URLSearchParams(location.search)
    const row = q.get('row')
    const song = q.get('song')
    return row || song ? { row, song } : null
  })
  const [songIdx, setSongIdx] = useState(() => {
    const i = startAt ? findStartRow((peeked?.rows ?? []) as Row[], startAt) : -1
    return i >= 0 ? i : sessionPos ?? savedPos?.idx ?? 0
  })
  useEffect(() => {
    if (startAt) navigate(location.pathname, { replace: true })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const [lineIdx, setLineIdx] = useState(0)
  const [theme, setTheme] = useState<ConcertTheme>(DEFAULT_CONCERT_THEME)
  const [concertName, setConcertName] = useState<string | null>(peeked?.setlist.name ?? null)
  // Linhas sincronizadas por música (da cópia local e depois da rede, para
  // todo o alinhamento; uma resposta atrasada nunca cai noutra música)
  const [syncById, setSyncById] = useState<Record<string, LyricLine[]>>(() => peeked?.syncs ?? {})
  // Músicas com has_sync cuja sincronização não se conseguiu obter
  const [syncMissing, setSyncMissing] = useState<Record<string, true>>({})
  const [viewMode, setViewMode] = useState<'semi' | 'manual'>('semi')
  const [elapsed, setElapsed] = useState(0)
  const [playing, setPlaying] = useState(false)
  // O timer já arrancou nesta música? Enquanto não, a música está em "cue"
  const [started, setStarted] = useState(false)
  const [scrollFollowing, setScrollFollowing] = useState(true)
  const [contentView, setContentView] = useState<ContentView>('lyrics')
  // Vista que o cantor escolheu: por defeito as anotações do Ensaio; mantém-se
  // ao trocar de música (cai na letra só nas músicas sem anotações/acordes)
  const [viewPref, setViewPref] = useState<ContentView>('annotations')
  const [metronomeOn, setMetronomeOn] = useState(false)
  // Há anotações visíveis na cloud para esta música? (por música; só quando a cloud respondeu)
  const [annNet, setAnnNet] = useState<Record<string, boolean>>({})
  const [sidebarOpen, setSidebarOpen] = useState(() => {
    try { return localStorage.getItem(SIDEBAR_KEY) !== '0' } catch { return true }
  })
  const [sheetOpen, setSheetOpen] = useState(false)
  const [editOrder, setEditOrder] = useState(false)
  // Confirmação de sincronização: flash na linha + chip "SINCRONIZADO · 1:24"
  const [flash, setFlash] = useState<{ idx: number; n: number } | null>(null)
  const [chip, setChip] = useState<Chip | null>(null)
  // Sem sync: nenhuma linha acesa até o cantor tocar numa (marcador manual)
  const [tapMarked, setTapMarked] = useState(false)
  // Coluna com a música a tocar: 1.º toque arma, 2.º salta
  const [armedRow, setArmedRow] = useState<string | null>(null)
  // Linhas do alinhamento já tocadas (não "tudo o que está antes da atual")
  const [played, setPlayed] = useState<Set<string>>(() => {
    try {
      const raw = sessionStorage.getItem(`concert-played-${id}`)
      if (raw) {
        const arr: unknown = JSON.parse(raw)
        return new Set(Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : [])
      }
    } catch { /* */ }
    return new Set(savedPos?.played ?? [])
  })
  // Rede (o browser diz que há E nenhum pedido falhou há pouco)
  const online = useOnline()

  // Viewport — escala da letra (≥768) e coluna de alinhamento (≥1024)
  const isTablet = useMediaQuery(TABLET_QUERY)
  const isWide = useMediaQuery(WIDE_QUERY)
  const displayFontSize = isTablet ? Math.round(theme.font_size * 1.45) : theme.font_size
  const displayLineHeight = theme.line_height ?? 1.6

  const timerRef              = useRef<ReturnType<typeof setInterval> | null>(null)
  const startRef              = useRef<number>(0)
  // Espelhos síncronos do estado — o estado só muda no próximo render, por
  // isso quem precisa do valor AGORA (startTimer logo a seguir a um seek,
  // atalhos de teclado, o setInterval) lê daqui e nunca de uma closure antiga
  const elapsedRef            = useRef(0)
  const startedRef            = useRef(false)
  const activeLineRef         = useRef<HTMLDivElement>(null)
  const lyricsScrollRef       = useRef<HTMLDivElement>(null)
  const lyricsAreaRef         = useRef<HTMLDivElement>(null)
  const topSpacerRef          = useRef<HTMLDivElement>(null)
  const cueSpacerHRef         = useRef<number | null>(null)
  const touchStartRef         = useRef<{ x: number; y: number } | null>(null)
  const touchActiveRef        = useRef(false)
  const touchMovedRef         = useRef(false)
  const tapStartRef           = useRef<{ x: number; y: number; duringScroll: boolean } | null>(null)
  const lastUserScrollRef     = useRef(0)
  const programmaticScrollRef = useRef(false)
  const scrollTimerRef        = useRef<ReturnType<typeof setTimeout> | null>(null)
  const flashTimerRef         = useRef<ReturnType<typeof setTimeout> | null>(null)
  const chipTimerRef          = useRef<ReturnType<typeof setTimeout> | null>(null)
  const armRowTimerRef        = useRef<ReturnType<typeof setTimeout> | null>(null)
  const seqRef                = useRef(0)
  // Linhas desenhadas (a letra) e o tempo de cada uma (null = sem sync utilizável)
  const stageLinesRef         = useRef<StageLine[]>([])
  const lineTimesRef          = useRef<(number | null)[] | null>(null)
  const currentRowIdRef       = useRef<string | undefined>(undefined)
  const progressTrackRef      = useRef<HTMLDivElement>(null)
  const scrubRef              = useRef<{ x: number; active: boolean; seeked: boolean } | null>(null)
  const setlistListRef        = useRef<HTMLOListElement>(null)
  const footerRef             = useRef<HTMLElement>(null)
  const keyHandlerRef         = useRef<(e: KeyboardEvent) => void>(() => {})
  // Última modalidade de input: um botão focado por TOQUE nunca rouba o
  // Espaço/Enter do pedal (só um foco dado por Tab ativa o botão)
  const inputModalityRef      = useRef<'pointer' | 'keyboard'>('pointer')
  // Última linha ancorada por nós (toque, ‹ ›) — para a janela de graça de ›
  const anchorRef             = useRef<{ idx: number; at: number } | null>(null)
  // Pedal ← / PageUp mantido = pausa/retoma (desfaz o recuo do 1.º toque)
  const holdRef               = useRef<{ key: string; pre: number; at: number; wasPlaying: boolean; done: boolean } | null>(null)
  // Mudança de música pelo pedal/setas à espera do 2.º toque
  const songArmRef            = useRef<{ target: number; until: number } | null>(null)
  // Posição de cada música ao sair dela (retoma se voltar em < 2 min)
  const posMemoryRef          = useRef(new Map<string, { t: number; playing: boolean; at: number }>())
  // Linha do alinhamento cujo estado (relógio, cue) está carregado agora
  const loadedRowRef          = useRef<{ id: string; since: number } | null>(null)
  // Reordenar: gravações em série, só a ordem mais recente
  const orderSaveTimerRef     = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingOrderRef       = useRef<{ setlistId: string; order: Row[] } | null>(null)
  const orderChainRef         = useRef<Promise<unknown>>(Promise.resolve())
  // Aviso "a ordem fica neste aparelho" só uma vez por concerto
  const orderOfflineToldRef   = useRef(false)
  // A posição guardada (por linha do alinhamento) já foi aplicada às músicas
  const posRestoredRef        = useRef(false)
  // Última ordem mudada aqui (▲▼): fica por cima de uma resposta da rede que
  // tenha partido antes dela
  const localOrderRef         = useRef<string[] | null>(null)
  // Funções do render mais recente (para listeners registados uma só vez)
  const latestRef = useRef<{
    recenter: (behavior: ScrollBehavior) => void
    scrollToActive: (behavior: ScrollBehavior) => void
    flushOrder: () => void
  }>({ recenter: () => {}, scrollToActive: () => {}, flushOrder: () => {} })

  // ── Current song + sync lines (derived early: effects below need them) ──
  const currentRow   = songs[songIdx]
  const currentSong  = currentRow?.song
  const currentRowId = currentRow?.id
  currentRowIdRef.current = currentRowId
  // Da cópia local (instantâneo e offline); a rede substitui quando chega
  const syncLines: LyricLine[] | null =
    (currentSong?.has_sync ? syncById[currentSong.id] : undefined) ?? null
  // O palco desenha SEMPRE a letra, tal como foi escrita (vazias, [Secções],
  // indentação). A sincronização só lhe dá tempos: cada entrada é
  // emparelhada com a sua linha pelo texto — nunca se desenham as linhas do
  // sync (sem vazias, sem as secções não marcadas, texto antigo).
  // Exceção: sem letra escrita mas com sync (LRCLIB só com syncedLyrics),
  // desenham-se as linhas do sync — antes "Sem letra" com a sync carregada.
  const lyricsText = stageLyricsText(currentSong?.edited_lyrics ?? currentSong?.lyrics, syncLines)
  const stageLines = useMemo(() => parseStageLines(lyricsText), [lyricsText])
  // Cor do texto / marcador escritos no Editar: tinta clara ou escura conforme
  // o fundo do palco; o marcador com a opacidade que mantém a letra legível
  const stageTone = toneOfBg(theme.bg) ?? 'dark'
  const stageText = (line: StageLine): ReactNode => {
    if (!line.segs) return line.text.trimStart()
    return line.segs.map((sg, k) => {
      const st = segmentStyle(sg, stageTone, hex => Math.max(0.22, markerAlpha(hex, theme.bg, theme.active_color, displayFontSize)))
      return st ? <span key={k} className={styles.fmtSeg} style={st}>{sg.text}</span> : sg.text
    })
  }
  const songDurMs = currentSong?.duration_sec ? currentSong.duration_sec * 1000 : undefined
  const timing = useMemo(
    () => resolveStageTiming(stageLines, syncLines, songDurMs),
    [stageLines, syncLines, songDurMs],
  )
  // Tempo de cada linha desenhada (as de letra todas com tempo, próprio ou
  // estimado); null = música tratada como sem sync (scroll manual)
  const lineTimes = timing.times
  const hasTiming = !!lineTimes
  // Há sync, mas foi feita para outra versão da letra. Sem letra não há o que
  // sincronizar: o deck diz "Sem letra" (voltar a sincronizar não resolveria).
  // Sem letra escrita e a sync ainda a chegar, o texto pode vir dela: "Sync a carregar"
  const syncPending = !!currentSong?.has_sync && !syncLines && !syncMissing[currentSong.id]
  const noLyrics = stageLines.length === 0 && !syncPending
  const syncStale = !!syncLines && !hasTiming && !noLyrics
  // Lidos pelo setInterval e pelos atalhos — sempre a versão deste render
  stageLinesRef.current = stageLines
  lineTimesRef.current = lineTimes

  // ── Persist position per setlist ──────────────────────────────────────────
  useEffect(() => {
    if (!id) return
    try { sessionStorage.setItem(`concert-pos-${id}`, String(songIdx)) } catch {}
  }, [id, songIdx])

  useEffect(() => {
    if (!id) return
    try { sessionStorage.setItem(`concert-played-${id}`, JSON.stringify(Array.from(played))) } catch {}
  }, [id, played])

  // Também com hora e pela linha do alinhamento (sobrevive a o iOS fechar a
  // app; a ordem pode ter mudado entretanto). Só depois de haver músicas
  useEffect(() => {
    if (!id || !currentRowId) return
    try {
      const pos: SavedPos = { rowId: currentRowId, idx: songIdx, played: Array.from(played), at: Date.now() }
      localStorage.setItem(POS_KEY(id), JSON.stringify(pos))
    } catch {}
  }, [id, currentRowId, songIdx, played])

  // Bounds-check a restored index once the songs arrive
  useEffect(() => {
    if (songs.length > 0 && songIdx >= songs.length) setSongIdx(songs.length - 1)
  }, [songs.length, songIdx])

  // ── Sidebar / sheet state ────────────────────────────────────────────────
  useEffect(() => {
    try { localStorage.setItem(SIDEBAR_KEY, sidebarOpen ? '1' : '0') } catch {}
  }, [sidebarOpen])

  // Rodar o iPad muda coluna ↔ folha: fecha a folha e sai da edição
  useEffect(() => {
    setSheetOpen(false)
    finishEditOrder()
    setArmedRow(null)
  }, [isWide])

  // ── Input modality (toque vs teclado) ────────────────────────────────────
  useEffect(() => {
    const onPointer = () => { inputModalityRef.current = 'pointer' }
    const onKeyCapture = (e: KeyboardEvent) => {
      if (e.key === 'Tab') inputModalityRef.current = 'keyboard'
    }
    window.addEventListener('pointerdown', onPointer, true)
    window.addEventListener('keydown', onKeyCapture, true)
    return () => {
      window.removeEventListener('pointerdown', onPointer, true)
      window.removeEventListener('keydown', onKeyCapture, true)
    }
  }, [])

  // ── Wake lock: o ecrã nunca apaga em palco ──────────────────────────────
  // Efeito próprio, só da montagem: nada do que muda a meio do concerto
  // (sessão terminada, rede, outra cópia) o larga
  useEffect(() => {
    let alive = true
    let wakeLock: WakeLockSentinel | null = null
    const acquire = () => {
      navigator.wakeLock?.request('screen').then(wl => {
        if (alive) wakeLock = wl
        else wl.release().catch(() => {})
      }).catch(() => {})
    }
    acquire()
    // O browser larga-o quando a app vai para segundo plano: volta a pedir
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') acquire()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      alive = false
      wakeLock?.release().catch(() => {})
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [])

  // Toasts em palco: logo ACIMA da barra de baixo e sem apanhar toques (ver
  // Toast.module.css) — nunca tapam o visor, o "A seguir", as teclas de
  // música nem o aviso de pausa no topo da letra. A altura da barra muda
  // (com/sem progresso, rodar o iPad): mede-se
  useEffect(() => {
    const body = document.body
    body.setAttribute('data-stage', '')
    const el = footerRef.current
    const place = () => {
      const top = el?.getBoundingClientRect().top
      if (top != null) body.style.setProperty('--stage-footer-h', `${Math.max(0, Math.round(window.innerHeight - top))}px`)
    }
    place()
    const ro = typeof ResizeObserver !== 'undefined' && el ? new ResizeObserver(place) : null
    if (ro && el) ro.observe(el)
    window.addEventListener('resize', place)
    return () => {
      ro?.disconnect()
      window.removeEventListener('resize', place)
      body.removeAttribute('data-stage')
      body.style.removeProperty('--stage-footer-h')
    }
  }, [])

  // ── Load: cópia local primeiro, rede depois ─────────────────────────────
  // A cópia guardada neste aparelho (IndexedDB) desenha o palco logo, sem
  // esperar pela rede; a rede, quando responde, substitui-a e grava a cópia
  // nova. Sem rede (ou com erro) fica a cópia — nunca um palco vazio ou um
  // "a carregar" sem fim: sem cópia nenhuma diz que o concerto não está
  // guardado neste aparelho. Com o IndexedDB ainda a abrir (arranque a frio
  // lento no iPad), "não guardado" só depois de ele abrir sem a cópia (ou de
  // desistir de esperar) — e uma cópia que apareça depois entra na mesma.
  useEffect(() => {
    if (!id || !userId) return
    let alive = true
    touchConcert(userId, id)

    let copy: 'pending' | 'none' | 'shown' = peekConcert(userId, id) ? 'shown' : 'pending'
    let net: 'pending' | 'ok' | 'failed' | 'gone' | 'error' = 'pending'
    let themeFromNet = false
    let shownCopy: OfflineConcert | null = peekConcert(userId, id)
    let unknownTimer: ReturnType<typeof setTimeout> | null = null
    let unsubReady: (() => void) | null = null
    // Sem rede e sem cópia: não está guardado neste aparelho
    const settle = () => {
      if (net === 'pending' || net === 'ok' || copy === 'pending') return
      const final = net === 'failed' ? 'missing' : net
      if (copy === 'none') setLoadState(l => (l === 'ready' ? l : final))
      // As sincronizações que a cópia não tem já não vão chegar
      if (shownCopy) markSyncsMissing(shownCopy)
    }
    const giveUpCopy = () => {
      if (copy !== 'pending') return
      copy = 'none'
      settle()
    }

    const readCopy = () => Promise.all([readConcert(userId, id), getPendingOrder(userId, id)]).then(([r, pending]) => {
      if (!alive || net === 'ok') return
      if (r.concert) {
        shownCopy = r.concert
        copy = 'shown'
        showConcert(r.concert, pending?.ids ?? null, 'copy')
        settle()
        return
      }
      if (copy !== 'pending') return
      if (r.checked) { giveUpCopy(); return }
      // O IndexedDB ainda não abriu: lê-se de novo quando abrir; "não guardado" só ao fim de 6 s
      if (!unsubReady) unsubReady = onOfflineChange(sid => { if (sid === null) readCopy() })
      if (!unknownTimer) unknownTimer = setTimeout(giveUpCopy, 6000)
    }, () => { if (alive) giveUpCopy() })
    readCopy()

    loadTheme(userId).then(t => {
      if (alive && t && !themeFromNet) setTheme(normalizeConcertTheme(t as Partial<ConcertTheme>))
    }, () => {})
    fetchConcert(userId, id, { used: true }).then(r => {
      if (!alive) return
      if (r.status === 'ok') {
        net = 'ok'
        showConcert(r.concert, null, 'network')
        markSyncsMissing(r.concert)
      } else {
        net = r.status === 'offline' ? 'failed' : r.status
        settle()
      }
    })
    fetchTheme(userId).then(t => {
      if (!alive || !t) return
      themeFromNet = true
      setTheme(normalizeConcertTheme(t as Partial<ConcertTheme>))
    })
    // Sem stopTimer() aqui: esta limpeza não é só de desmontagem
    return () => {
      alive = false
      if (unknownTimer) clearTimeout(unknownTimer)
      unsubReady?.()
    }
  }, [id, userId, reloadKey])

  // Palco vazio ("não guardado" / indisponível): não fica assim até se sair.
  // Uma cópia que entretanto ficou guardada (o guardar em segundo plano, o
  // IndexedDB que abriu tarde) entra logo; a rede de volta lê tudo de novo
  const emptyStage = songs.length === 0 && (loadState === 'missing' || loadState === 'error' || loadState === 'gone')
  useEffect(() => {
    if (!id || !userId || !emptyStage) return
    let alive = true
    const unsub = onOfflineChange(sid => {
      if (sid !== null && sid !== id) return
      Promise.all([readConcert(userId, id), getPendingOrder(userId, id)]).then(([r, pending]) => {
        if (alive && r.concert) showConcert(r.concert, pending?.ids ?? null, 'copy')
      }, () => {})
    })
    return () => { alive = false; unsub() }
  }, [id, userId, emptyStage])
  const wasOnlineRef = useRef(online)
  useEffect(() => {
    const back = online && !wasOnlineRef.current
    wasOnlineRef.current = online
    if (back && emptyStage && loadState !== 'gone') setReloadKey(k => k + 1)
  }, [online])

  // Ordem por enviar (mudada aqui sem rede): a etiqueta sai quando o servidor a aceitar
  useEffect(() => {
    if (!id || !userId) return
    let alive = true
    const check = () => { getPendingOrder(userId, id).then(p => { if (alive) setOrderPending(!!p) }, () => {}) }
    check()
    const unsub = onOfflineChange(sid => { if (sid === null || sid === id) check() })
    return () => { alive = false; unsub() }
  }, [id, userId])

  /**
   * Põe no palco uma cópia do concerto (local ou acabada de vir da rede),
   * com a ordem por enviar por cima. A música no ecrã continua a mesma,
   * mesmo que a rede traga outra ordem (alguém reordenou noutro aparelho).
   */
  function showConcert(c: OfflineConcert, pendingIds: string[] | null, source: 'copy' | 'network') {
    const rows = applyPendingOrder(c.rows as Row[], localOrderRef.current ?? pendingIds)
    let keepId = currentRowIdRef.current
    if (!posRestoredRef.current) {
      // 1.ª vez: aberto a partir de uma música → essa; senão a posição
      // guardada aponta para uma linha do alinhamento
      posRestoredRef.current = true
      const start = startAt ? findStartRow(rows, startAt) : -1
      if (start >= 0) keepId = rows[start].id
      else if (!keepId && savedPos?.rowId) keepId = savedPos.rowId
    }
    setSongs(rows)
    if (keepId) {
      const i = rows.findIndex(r => r.id === keepId)
      if (i >= 0) setSongIdx(i)
    }
    setConcertName(c.setlist.name || null)
    // Todo o alinhamento de uma vez: nenhuma música troca de letra simples
    // para sincronizada a meio
    setSyncById(m => ({ ...m, ...c.syncs }))
    setCloudAnn(c.annotations)
    setCopySavedAt(source === 'copy' ? c.savedAt : null)
    setLoadState('ready')
  }

  /** Músicas com sync que esta cópia não tem — a rede já respondeu ou não há rede */
  function markSyncsMissing(c: OfflineConcert) {
    const missing = c.rows.filter(r => r.song?.has_sync && !c.syncs[r.song.id]).map(r => r.song.id)
    if (missing.length === 0) return
    setSyncMissing(m => {
      const next = { ...m }
      for (const sid of missing) next[sid] = true
      return next
    })
  }

  // Pending timers die with the page (the running clock too — only here,
  // never in an effect that can re-run mid-show)
  useEffect(() => () => {
    if (timerRef.current) clearInterval(timerRef.current)
    if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current)
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current)
    if (chipTimerRef.current) clearTimeout(chipTimerRef.current)
    if (armRowTimerRef.current) clearTimeout(armRowTimerRef.current)
    // Uma ordem nova à espera do debounce ainda é gravada
    latestRef.current.flushOrder()
  }, [])

  // ── Song change ─────────────────────────────────────────────────────────
  // Keyed on the setlist row id (not on `songs`): reordering the alinhamento
  // mid-song must not rewind or stop the song that is playing.
  // Layout effect: the reset lands before paint — never a frame of the new
  // lyrics with the previous song's clock (dimmed lines, 40vh spacer).
  useLayoutEffect(() => {
    const row = songs[songIdx]
    if (!row?.song) return
    const now = Date.now()

    // Sair da música anterior: guarda onde estava (um salto acidental — toque
    // na coluna, swipe, ↑/↓ — recupera-se voltando a ela)
    const prev = loadedRowRef.current
    if (prev && prev.id !== row.id) {
      if (startedRef.current) {
        posMemoryRef.current.set(prev.id, { t: currentTime(), playing: !!timerRef.current, at: now })
      }
      if (startedRef.current || now - prev.since >= PLAYED_MIN_MS) markPlayed(prev.id)
    }
    loadedRowRef.current = { id: row.id, since: now }

    if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null }
    cueSpacerHRef.current = null
    anchorRef.current = null
    holdRef.current = null
    songArmRef.current = null
    setArmedRow(null)
    setFlash(null)
    setChip(null)
    setEditOrder(false)
    setTapMarked(false)
    setScrollFollowing(true)
    // A vista escolhida (letra, anotações, acordes) mantém-se ao trocar de música

    // Voltou há pouco? Retoma (a tocar: onde a música vai agora)
    const mem = posMemoryRef.current.get(row.id)
    posMemoryRef.current.delete(row.id)
    const times = lineTimesRef.current
    let resumeAt: number | null = null
    if (mem && now - mem.at < RESUME_WINDOW_MS) {
      const t = mem.playing ? mem.t + (now - mem.at) / 1000 : mem.t
      const lastMs = lastTimeMs(times)
      const end = Math.max(row.song.duration_sec ?? 0, lastMs >= 0 ? lastMs / 1000 + 5 : 0)
      // Uma música que entretanto já teria acabado volta ao cue
      if (!(mem.playing && end > 0 && t >= end)) resumeAt = t
    }

    if (mem && resumeAt != null) {
      elapsedRef.current = resumeAt
      setElapsed(resumeAt)
      setLineIdx(times ? Math.max(0, activeLineAt(resumeAt * 1000, times)) : 0)
      startedRef.current = true
      setStarted(true)
      if (mem.playing) runClock(resumeAt)
      else setPlaying(false)
      showChip(mem.playing
        ? { label: 'Retomado', value: fmtTime(resumeAt), live: true, ms: 2000 }
        : { label: 'Retomado', value: fmtTime(resumeAt), suffix: 'Em pausa', live: false, ms: 2000 })
      // Depois do re-render síncrono (antes de pintar): centra a linha ativa
      requestAnimationFrame(() => latestRef.current.scrollToActive('auto'))
    } else {
      // Cue: parado em 0, à espera da entrada
      elapsedRef.current = 0
      setElapsed(0)
      setLineIdx(0)
      setPlaying(false)
      startedRef.current = false
      setStarted(false)
      if (lyricsScrollRef.current) {
        markProgrammatic()
        lyricsScrollRef.current.scrollTop = 0
      }
    }
  }, [currentRowId])

  // Song data: annotations (cloud) + this song's sync (the copy may not have it)
  useEffect(() => {
    const song = songs[songIdx]?.song
    if (!song) return
    let alive = true
    // Anotações: as deste aparelho e a cópia da cloud decidem logo (ver
    // hasAnnotations); com rede pergunta-se à cloud, que manda quando responde
    const songId = song.id
    const songLyrics = stripLyricsFormat(song.edited_lyrics ?? song.lyrics ?? '')
    if (userId && !payloadHasVisible(loadAnnotations(songId, userId), songLyrics) && !isLikelyOffline()) {
      fetchAnnotations(songId, userId).then(r => {
        if (alive && r.ok) setAnnNet(m => ({ ...m, [songId]: payloadHasVisible(r.payload, songLyrics) }))
      })
    }
    if (!song.has_sync || syncById[songId]) return () => { alive = false }
    const markMissing = () => setSyncMissing(m => (m[songId] ? m : { ...m, [songId]: true }))
    // Sem rede: a cópia não a tem e não vai chegar
    if (isLikelyOffline()) {
      markMissing()
      return () => { alive = false }
    }
    runQuery(supabase.from('lyric_syncs').select('lines').eq('song_id', songId).maybeSingle(), 10000)
      .then(({ data }) => {
        const lines = ((data as { lines?: unknown } | null)?.lines as LyricLine[] | undefined) ?? null
        if (Array.isArray(lines) && lines.length > 0) {
          // Guardado por música: uma resposta atrasada nunca aparece noutra
          setSyncById(m => ({ ...m, [songId]: lines }))
        } else markMissing()
      })
    return () => { alive = false }
  }, [currentRowId])

  // A sincronização chegou (ou mudou) com o relógio já a meio: a linha ativa
  // passa a vir dela, não do 0 com que a música abriu
  useEffect(() => {
    if (!lineTimes || !startedRef.current) return
    setLineIdx(Math.max(0, activeLineAt(currentTime() * 1000, lineTimes)))
  }, [lineTimes])

  function markPlayed(rowId: string) {
    setPlayed(s => (s.has(rowId) ? s : new Set(s).add(rowId)))
  }

  // ── Timer ────────────────────────────────────────────────────────────────
  // Everything the interval touches is a ref or a state setter, so the
  // callback can never read a stale render.
  function tick() {
    const secs = (Date.now() - startRef.current) / 1000
    elapsedRef.current = secs
    setElapsed(secs)
    const times = lineTimesRef.current
    if (times) setLineIdx(Math.max(0, activeLineAt(secs * 1000, times)))
  }

  /** Posição real agora (com o timer a correr, mais fresca que o último tick) */
  function currentTime() {
    return timerRef.current ? (Date.now() - startRef.current) / 1000 : elapsedRef.current
  }

  /** Relógio a correr a partir de `t` segundos (sem mexer no cue) */
  function runClock(t: number) {
    if (timerRef.current) clearInterval(timerRef.current)
    startRef.current = Date.now() - t * 1000
    elapsedRef.current = t
    timerRef.current = setInterval(tick, 80)
    setPlaying(true)
  }

  /** Sai do cue (a dica some, o espaçador cresce sem salto — ver [started]) */
  function leaveCue() {
    if (startedRef.current) return
    // O espaçador compacto vai crescer para 40vh — guarda a altura atual
    // para o scroll ser compensado sem salto (useLayoutEffect)
    if (cueSpacerHRef.current == null) {
      cueSpacerHRef.current = topSpacerRef.current?.offsetHeight ?? null
    }
    startedRef.current = true
    setStarted(true)
  }

  /** Arranca a partir de `from` segundos (por omissão, da posição atual) */
  function startTimer(from?: number) {
    const t = from ?? currentTime()
    leaveCue()
    runClock(t)
  }

  function stopTimer() {
    if (timerRef.current) {
      clearInterval(timerRef.current)
      timerRef.current = null
      const secs = (Date.now() - startRef.current) / 1000
      elapsedRef.current = secs
      setElapsed(secs)
      const times = lineTimesRef.current
      if (times) setLineIdx(Math.max(0, activeLineAt(secs * 1000, times)))
    }
    setPlaying(false)
  }

  function togglePlay() {
    if (timerRef.current) stopTimer()
    else startTimer()
  }

  /** De volta ao cue: parado em 0, dica visível, próxima entrada = toque/pedal */
  function backToCue() {
    if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null }
    setPlaying(false)
    elapsedRef.current = 0
    setElapsed(0)
    setLineIdx(0)
    cueSpacerHRef.current = null
    startedRef.current = false
    setStarted(false)
    anchorRef.current = null
    holdRef.current = null
    setFlash(null)
    setChip(null)
    setScrollFollowing(true)
    const sc = lyricsScrollRef.current
    if (sc) {
      markProgrammatic()
      requestAnimationFrame(() => { markProgrammatic(); sc.scrollTop = 0 })
    }
  }

  // ── Seek ─────────────────────────────────────────────────────────────────
  /**
   * Move o relógio para `time` (s) sem mexer no play/pausa; devolve o tempo
   * final. Sem limite superior: a duração da ficha é aproximada e a sync
   * pode ir além dela (só o scrub da barra fica dentro da duração).
   */
  function seekTo(time: number) {
    const t = Math.max(0, time)
    elapsedRef.current = t
    setElapsed(t)
    startRef.current = Date.now() - t * 1000
    const times = lineTimesRef.current
    if (times) setLineIdx(Math.max(0, activeLineAt(t * 1000, times)))
    return t
  }

  /**
   * "Estamos aqui": põe o relógio no início da linha `i` da letra (o tempo
   * da sync ou, numa linha que a sync não conhece, o estimado entre as
   * vizinhas). `start` arranca o timer se estiver parado (toque na letra);
   * os ajustes ‹ LINHA › não mexem no play/pausa.
   */
  function syncToLine(i: number, start: boolean) {
    const times = lineTimesRef.current
    // Uma folga mínima depois do tempo: a linha calculada a partir do
    // relógio cai nesta (arredondamentos), nunca na seguinte
    const ms = times ? lineStartMs(i, times) : null
    if (ms == null) return
    const t = seekTo(ms / 1000)
    setLineIdx(i)
    // O tempo vai explícito — nunca o `elapsed` do render anterior
    if (start && !timerRef.current) startTimer(t)
    else leaveCue()
    anchorRef.current = { idx: i, at: Date.now() }
    setScrollFollowing(true)
    flashLine(i)
    showPositionChip(t)
  }

  /**
   * ‹ LINHA / LINHA › — início da linha de letra anterior/seguinte.
   * `fromKey`: pedal/teclado (nos extremos arma a mudança de música; no ecrã
   * as teclas ficam apagadas e as ‹ › de música estão ao lado).
   */
  function stepLine(dir: 1 | -1, fromKey = false) {
    const times = lineTimesRef.current
    if (!times) return
    // Anda pelas linhas de LETRA desenhadas (secções e vazias não contam);
    // uma linha que a sync não conhece usa o tempo estimado
    const stage = stageLinesRef.current
    const nowMs = currentTime() * 1000
    const cur = activeLineAt(nowMs, times)
    const first = nextLyricLine(stage, -1)
    // Cue: parado em 0, à espera da entrada
    const inCueNow = !startedRef.current && !timerRef.current

    if (dir > 0) {
      // Cue: o 1.º avanço é SEMPRE a entrada — igual a tocar na 1.ª linha
      // (seek + arranca), seja a tecla do ecrã seja o pedal, e seja qual for
      // a linha que o relógio parado em 0 já acende (sync a começar a 0 ms)
      if (inCueNow && first >= 0) {
        syncToLine(first, true)
        return
      }
      // Janela de graça: o relógio acabou de acender esta linha e o cantor
      // carregou › ao entrar nela → confirma-a (re-ancora os ms) em vez de
      // fugir uma linha à frente. Não se aplica a uma linha que acabámos de
      // ancorar nós (›› rápidos continuam a avançar).
      const a = anchorRef.current
      const justAnchored = !!a && a.idx === cur && Date.now() - a.at < ANCHOR_HOLD_MS
      const curMs = cur >= 0 ? times[cur] : null
      if (timerRef.current && cur >= 0 && stage[cur]?.kind === 'lyric' && curMs != null &&
          nowMs - curMs < LINE_GRACE_MS && !justAnchored) {
        syncToLine(cur, false)
        return
      }
      const j = nextLyricLine(stage, cur)
      if (j >= 0) syncToLine(j, false)
      else if (fromKey) armOrGo(songIdx + 1, 'Pedal de novo')
      return
    }

    // Em cue já se está no início: ‹ só pode ser a música anterior (pedal)
    if (inCueNow) {
      if (fromKey) armOrGo(songIdx - 1, 'Pedal de novo')
      return
    }
    // ‹‹ rápidos continuam a recuar: a linha que acabámos de ancorar conta
    // como a atual, mesmo que o relógio já tenha acendido a seguinte (linhas
    // a 1 ms umas das outras nunca prendem o recuo)
    const a = anchorRef.current
    const from = a && a.idx < cur && Date.now() - a.at < ANCHOR_HOLD_MS ? a.idx : cur
    const j = prevLyricLine(stage, from)
    if (j >= 0) { syncToLine(j, false); return }
    // Na 1.ª linha (ou na intro): volta a esperar a entrada
    backToCue()
  }

  /** Pedal ← / PageUp mantido (auto-repeat): pausa ou retoma, uma vez por pressão */
  function holdBack(k: string) {
    const h = holdRef.current
    if (!h || h.key !== k || h.done) return
    h.done = true
    if (!startedRef.current || !lineTimesRef.current) return
    // O 1.º keydown já recuou uma linha — segurar não era "recuar"
    if (h.wasPlaying) {
      const t = seekTo(h.pre + (Date.now() - h.at) / 1000)
      stopTimer()
      showChip({ label: 'Em pausa', value: fmtTime(t), live: false, ms: 1400 })
    } else {
      const t = seekTo(h.pre)
      startTimer(t)
      showChip({ label: 'Retomado', value: fmtTime(t), live: true, ms: 1400 })
    }
    setFlash(null)
    setScrollFollowing(true)
  }

  /**
   * Mudar de música pelo pedal/setas: o 1.º toque só avisa (chip), o 2.º
   * dentro de 2 s muda. Um pedal a mais nunca atira para outra música.
   */
  function armOrGo(target: number, label: string) {
    if (target < 0 || target >= songs.length) return
    const a = songArmRef.current
    if (a && a.target === target && Date.now() < a.until) {
      songArmRef.current = null
      setSongIdx(target)
      return
    }
    songArmRef.current = { target, until: Date.now() + ARM_MS }
    const title = songs[target]?.song?.title
    showChip({
      label,
      value: `${target > songIdx ? '→' : '←'} ${pad2(target + 1)}${title ? ` · ${title}` : ''}`,
      live: true,
      ms: ARM_MS,
    })
  }

  function flashLine(i: number) {
    setFlash({ idx: i, n: ++seqRef.current })
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current)
    flashTimerRef.current = setTimeout(() => setFlash(null), 750)
  }

  function showChip(c: Omit<Chip, 'n'>) {
    setChip({ ...c, n: ++seqRef.current })
    if (chipTimerRef.current) clearTimeout(chipTimerRef.current)
    chipTimerRef.current = setTimeout(() => setChip(null), c.ms)
  }

  /** "SINCRONIZADO · 1:24" a tocar; "POSIÇÃO · 1:24 · EM PAUSA" parado */
  function showPositionChip(t: number) {
    showChip(timerRef.current
      ? { label: 'Sincronizado', value: fmtTime(t), live: true, ms: 1400 }
      : { label: 'Posição', value: fmtTime(t), suffix: 'Em pausa', live: false, ms: 1400 })
  }

  // ── Scroll following ─────────────────────────────────────────────────────
  function markProgrammatic() {
    programmaticScrollRef.current = true
    if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current)
    // Long smooth scrolls (compensation + centre) can run close to 1s
    scrollTimerRef.current = setTimeout(() => { programmaticScrollRef.current = false }, 1000)
  }

  /**
   * Scroll only the lyrics container (scrollIntoView could also move the
   * page/body). 'center' = teleponto; 'nearest' = só se estiver fora de vista.
   */
  function scrollLineIntoView(el: HTMLElement, behavior: ScrollBehavior, mode: 'center' | 'nearest') {
    const sc = lyricsScrollRef.current
    if (!sc) return
    const scR = sc.getBoundingClientRect()
    const r = el.getBoundingClientRect()
    let top: number
    if (mode === 'center') {
      top = sc.scrollTop + (r.top - scR.top) - (sc.clientHeight - r.height) / 2
    } else {
      const margin = 24
      if (r.top < scR.top + margin) top = sc.scrollTop + (r.top - scR.top) - margin
      else if (r.bottom > scR.bottom - margin) top = sc.scrollTop + (r.bottom - scR.bottom) + margin
      else return
    }
    markProgrammatic()
    sc.scrollTo({ top: Math.max(0, top), behavior })
  }

  /** Leva a linha ativa à vista (sem olhar para o seguimento automático) */
  function scrollToActive(behavior: ScrollBehavior) {
    if (viewMode !== 'semi' || contentView !== 'lyrics') return
    // Sem sync não há nada a seguir: a página fica onde o cantor a deixou
    // (o toque numa linha centra-a diretamente)
    if (!hasTiming) return
    const el = activeLineRef.current
    if (!el) return
    // Em cue a letra fica encostada ao topo — só se garante que se vê
    scrollLineIntoView(el, behavior, !started ? 'nearest' : 'center')
  }

  function recenterActiveLine(behavior: ScrollBehavior = 'smooth') {
    if (!scrollFollowing) return
    scrollToActive(behavior)
  }

  useEffect(() => {
    recenterActiveLine()
  }, [lineIdx, viewMode, scrollFollowing])

  // Fim do cue: o espaçador de topo cresce (compacto → 40vh). Compensa o
  // scroll ANTES de pintar (a letra não salta) e depois desliza suavemente
  // até centrar a linha ativa.
  useLayoutEffect(() => {
    const prev = cueSpacerHRef.current
    cueSpacerHRef.current = null
    if (!started || prev == null) return
    const spacer = topSpacerRef.current
    const sc = lyricsScrollRef.current
    if (spacer && sc) {
      const delta = spacer.offsetHeight - prev
      if (delta !== 0) {
        markProgrammatic()
        sc.scrollTop += delta
      }
    }
    recenterActiveLine('smooth')
  }, [started])

  // Switching views (lyrics/chords/annotations) → restore scroll-follow and
  // snap the lyrics view back to the active line
  useEffect(() => {
    setScrollFollowing(true)
    if (contentView !== 'lyrics') return
    requestAnimationFrame(() => latestRef.current.scrollToActive('auto'))
  }, [contentView])

  // Re-center when the tablet rotates / viewport resizes. The reflow/clamp
  // scroll events iOS fires are ours, not the singer's → marked programmatic
  // BEFORE they arrive, so following never switches off by itself.
  useEffect(() => {
    function onResize() {
      markProgrammatic()
      // iOS reflows the layout after the rotation animation — re-center a
      // couple of times so it lands centred whenever the reflow settles.
      requestAnimationFrame(() => latestRef.current.recenter('auto'))
      setTimeout(() => { markProgrammatic(); latestRef.current.recenter('auto') }, 350)
    }
    window.addEventListener('resize', onResize)
    window.addEventListener('orientationchange', onResize)
    return () => {
      window.removeEventListener('resize', onResize)
      window.removeEventListener('orientationchange', onResize)
    }
  }, [])

  // A largura da letra muda sem resize da janela (≡ recolhe/expande a
  // coluna): as frases re-partem-se e a linha ativa sairia de vista
  useEffect(() => {
    const el = lyricsAreaRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    let lastW = el.clientWidth
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth
      if (w === lastW) return
      lastW = w
      markProgrammatic()
      requestAnimationFrame(() => latestRef.current.recenter('auto'))
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // ── Keyboard / pedal Bluetooth ───────────────────────────────────────────
  // Page-turn pedals send PageDown/PageUp or arrows; some send Space/Enter.
  // One window listener for the page's lifetime that always calls the
  // handler from the LATEST render → no stale songIdx/playing/elapsed.
  function handleKey(e: KeyboardEvent) {
    if (e.metaKey || e.ctrlKey || e.altKey) return
    // A modal dialog (exit confirmation) owns the keyboard
    if (document.querySelector('[aria-modal="true"]')) return
    const target = e.target as HTMLElement | null
    if (target && (
      target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' ||
      target.tagName === 'SELECT' || target.isContentEditable
    )) return

    const k = e.key
    if (k === 'Escape') {
      if (sheetOpen) closeSheet()
      else if (editOrder) finishEditOrder()
      else exitConcert()
      return
    }

    const activate = k === ' ' || k === 'Spacebar' || k === 'Enter'
    const back = k === 'ArrowLeft' || k === 'PageUp'
    const fwd = k === 'ArrowRight' || k === 'PageDown'
    const vertical = k === 'ArrowUp' || k === 'ArrowDown'
    if (!activate && !back && !fwd && !vertical) return

    // Espaço/Enter num botão focado por TECLADO (Tab) ativa esse botão. Com o
    // foco deixado por um toque (Chrome foca botões ao toque) é o pedal que
    // manda: tira-se o foco para o browser não "carregar" no botão
    if (activate && target && target !== document.body) {
      const ctl = target.closest<HTMLElement>('button, a[href], [role="button"], [role="slider"]')
      if (ctl) {
        if (inputModalityRef.current === 'keyboard') return
        ctl.blur()
      }
    }
    e.preventDefault() // PageUp/PageDown/espaço nunca fazem scroll por baixo

    // Pedal mantido (auto-repeat do iPadOS): nunca dispara linhas/músicas em
    // série. Só ← / PageUp mantido tem significado: pausa/retoma.
    if (e.repeat) {
      if (back && viewMode === 'semi' && contentView !== 'chords') holdBack(k)
      return
    }
    holdRef.current = null

    if (vertical) {
      const to = k === 'ArrowUp' ? songIdx - 1 : songIdx + 1
      if (to < 0 || to >= songs.length) return
      // A tocar, ↑/↓ (pedais em modo setas) pedem confirmação
      if (timerRef.current) armOrGo(to, k === 'ArrowUp' ? '↑ de novo' : '↓ de novo')
      else setSongIdx(to)
      return
    }

    const dir: 1 | -1 = back ? -1 : 1
    // Acordes: não há transporte à vista — o pedal vira a página (espaço
    // incluído), nunca mexe num relógio escondido
    if (contentView === 'chords') { pageTurn(dir); return }

    if (viewMode === 'semi' && lineTimesRef.current) {
      if (activate) { togglePlay(); return }
      holdRef.current = back && startedRef.current
        ? { key: k, pre: currentTime(), at: Date.now(), wasPlaying: !!timerRef.current, done: false }
        : null
      stepLine(dir, true)
      return
    }
    // Manual (e semi sem sync): virar página
    pageTurn(dir)
  }
  useLayoutEffect(() => {
    keyHandlerRef.current = handleKey
    latestRef.current = { recenter: recenterActiveLine, scrollToActive, flushOrder }
  })
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keyHandlerRef.current(e)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  /**
   * Virar página no conteúdo visível (~70% do ecrã). Nos extremos, o pedal
   * arma a música seguinte/anterior (2.º toque muda) — como numa estante.
   */
  function pageTurn(dir: 1 | -1) {
    const sc = lyricsScrollRef.current
    if (!sc) return
    const max = sc.scrollHeight - sc.clientHeight
    if (dir > 0 && sc.scrollTop >= max - 4) { armOrGo(songIdx + 1, 'Pedal de novo'); return }
    if (dir < 0 && sc.scrollTop <= 4) { armOrGo(songIdx - 1, 'Pedal de novo'); return }
    // Scroll nosso: não desliga o seguimento nem faz aparecer "Seguir letra"
    markProgrammatic()
    sc.scrollBy({ top: dir * Math.round(sc.clientHeight * 0.7), behavior: 'smooth' })
  }

  // ── Scrubbing on the progress bar ────────────────────────────────────────
  // Um toque solto na barra (a mão a procurar o deck) não faz nada: o seek só
  // começa ao arrastar (>8px) ou quando o dedo pega no fader
  function scrubToClientX(clientX: number) {
    const track = progressTrackRef.current
    if (!track || duration <= 0) return
    const rect = track.getBoundingClientRect()
    const frac = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width))
    leaveCue()
    seekTo(frac * duration)
  }
  function handleScrubStart(e: React.PointerEvent<HTMLDivElement>) {
    const track = progressTrackRef.current
    if (!track || duration <= 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    const rect = track.getBoundingClientRect()
    const faderX = rect.left + rect.width * (progressPct / 100)
    scrubRef.current = { x: e.clientX, active: Math.abs(e.clientX - faderX) <= 24, seeked: false }
  }
  function handleScrubMove(e: React.PointerEvent<HTMLDivElement>) {
    const s = scrubRef.current
    if (!s) return
    if (!s.active) {
      if (Math.abs(e.clientX - s.x) <= 8) return
      s.active = true
    }
    if (!s.seeked) {
      s.seeked = true
      anchorRef.current = null
      setScrollFollowing(true)
    }
    scrubToClientX(e.clientX)
  }
  function handleScrubEnd() {
    const s = scrubRef.current
    scrubRef.current = null
    if (s?.seeked) showPositionChip(currentTime())
  }

  // ── Exit (with confirmation — a stray tap must never end the show) ──────
  async function exitConcert() {
    // Palco vazio (não guardado, indisponível): não há concerto a interromper
    if (songs.length === 0 && loadState !== 'loading') {
      navigate(`/setlist/${id}`)
      return
    }
    const ok = await confirmDialog({
      title: 'Sair do concerto',
      message: 'Queres sair do modo concerto? A posição na setlist fica guardada.',
      confirmLabel: 'Sair',
      cancelLabel: 'Continuar',
    })
    if (ok) navigate(`/setlist/${id}`)
  }

  // ── Swipe (horizontal = change song) + tap guard ────────────────────────
  function handleTouchStart(e: React.TouchEvent) {
    const t = e.touches[0]
    touchStartRef.current = { x: t.clientX, y: t.clientY }
    touchActiveRef.current = true
    touchMovedRef.current = false
  }
  function handleTouchMove(e: React.TouchEvent) {
    const s = touchStartRef.current
    if (!s || touchMovedRef.current) return
    const t = e.touches[0]
    if (Math.abs(t.clientX - s.x) > 8 || Math.abs(t.clientY - s.y) > 8) touchMovedRef.current = true
  }
  function handleTouchEnd(e: React.TouchEvent) {
    touchActiveRef.current = false
    if (!touchStartRef.current) return
    const t = e.changedTouches[0]
    const dx = t.clientX - touchStartRef.current.x
    const dy = t.clientY - touchStartRef.current.y
    const absDx = Math.abs(dx), absDy = Math.abs(dy)
    const total = absDx + absDy
    if (total > 60 && absDx / total >= 0.75) {
      if (dx < 0 && songIdx < songs.length - 1) setSongIdx(s => s + 1)
      else if (dx > 0 && songIdx > 0) setSongIdx(s => s - 1)
    }
    touchStartRef.current = null
  }
  function handleTouchCancel() {
    touchActiveRef.current = false
    touchStartRef.current = null
  }

  function handleLyricsPointerDown(e: React.PointerEvent) {
    if (e.pointerType !== 'touch') touchMovedRef.current = false
    tapStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      // A finger landing on a list that is still gliding only stops it
      duringScroll: performance.now() - lastUserScrollRef.current < 150,
    }
  }

  /** Um toque verdadeiro — nunca o fim de um scroll, de um swipe ou de um travão de inércia */
  function isRealTap(e: React.MouseEvent) {
    if (touchMovedRef.current) return false
    const g = tapStartRef.current
    if (!g) return true
    if (g.duringScroll) return false
    return Math.abs(e.clientX - g.x) <= 10 && Math.abs(e.clientY - g.y) <= 10
  }

  function handleScroll() {
    // Programmatic scrolls (follow, compensation) are ignored — unless a
    // finger is actually dragging the list right now
    if (programmaticScrollRef.current && !(touchActiveRef.current && touchMovedRef.current)) return
    lastUserScrollRef.current = performance.now()
    setScrollFollowing(false)
  }

  /** Toque numa linha (modo semi) */
  function tapLine(i: number, e: React.MouseEvent<HTMLElement>) {
    if (!isRealTap(e)) return
    const times = lineTimesRef.current
    if (times) {
      // "Estamos aqui": seek + arranca se estiver parado. Uma linha que a
      // sync não conhece tem o tempo estimado; uma [Secção] sem tempo
      // vale pela 1.ª linha dela
      const target = times[i] != null ? i : nextLyricLine(stageLinesRef.current, i)
      if (target >= 0) syncToLine(target, true)
      return
    }
    // Sem sync: marcador manual — acende e centra a linha tocada
    setLineIdx(i)
    setTapMarked(true)
    setScrollFollowing(true)
    scrollLineIntoView(e.currentTarget, 'smooth', 'center')
  }

  // ── Alinhamento (coluna ≥1024 / folha <1024) ────────────────────────────
  function toggleSetlist() {
    finishEditOrder()
    setArmedRow(null)
    if (isWide) setSidebarOpen(o => !o)
    else setSheetOpen(o => !o)
  }
  function closeSheet() {
    setSheetOpen(false)
    finishEditOrder()
  }
  function jumpToSong(i: number, fromSheet: boolean) {
    setArmedRow(null)
    setSongIdx(i)
    if (fromSheet) closeSheet()
  }
  /**
   * Toque numa linha do alinhamento. Na coluna fixa, com a música a tocar,
   * o 1.º toque só arma (uma mão a roçar a coluna não muda de música); a
   * folha abre-se de propósito, por isso lá salta logo.
   */
  function tapSetlistRow(i: number, rowId: string, inSheet: boolean) {
    if (!inSheet && timerRef.current && i !== songIdx && armedRow !== rowId) {
      setArmedRow(rowId)
      if (armRowTimerRef.current) clearTimeout(armRowTimerRef.current)
      armRowTimerRef.current = setTimeout(() => setArmedRow(null), ARM_ROW_MS)
      return
    }
    jumpToSong(i, inSheet)
  }

  // ── Reorder inside concert (Editar ordem ▲▼) ────────────────────────────
  // A ordem nova fica JÁ neste aparelho (cópia + "por enviar", sobrevive a
  // fechar a app) e é enviada depois de uma pausa. Sem rede fica pendente e
  // segue quando a rede voltar (OfflineSync) — nunca se perde em silêncio.
  function moveSong(from: number, to: number) {
    if (to < 0 || to >= songs.length) return
    const next = [...songs]
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    // Keep pointing at the same song
    let newIdx = songIdx
    if (songIdx === from) newIdx = to
    else if (from < songIdx && to >= songIdx) newIdx = songIdx - 1
    else if (from > songIdx && to <= songIdx) newIdx = songIdx + 1
    setSongs(next)
    setSongIdx(newIdx)
    if (!id || !userId) return
    const ids = next.map(r => r.id)
    localOrderRef.current = ids
    const setlistId = id
    const uid = userId
    orderChainRef.current = orderChainRef.current
      .then(() => setPendingOrder(uid, setlistId, ids))
      .then(() => patchConcert(uid, setlistId, c => ({ ...c, rows: applyPendingOrder(c.rows, ids) })))
      .catch(() => {})
    // ▲▼ rápidos: envia só a ordem mais recente, depois de uma pausa
    pendingOrderRef.current = { setlistId: id, order: next }
    if (orderSaveTimerRef.current) clearTimeout(orderSaveTimerRef.current)
    orderSaveTimerRef.current = setTimeout(flushOrder, 400)
  }

  /** Envia já a ordem pendente — em série, nunca dois envios em paralelo */
  function flushOrder() {
    if (orderSaveTimerRef.current) {
      clearTimeout(orderSaveTimerRef.current)
      orderSaveTimerRef.current = null
    }
    const pending = pendingOrderRef.current
    pendingOrderRef.current = null
    if (!pending || !userId) return
    const uid = userId
    const ids = pending.order.map(r => r.id)
    orderChainRef.current = orderChainRef.current
      .then(() => sendOrder(uid, pending.setlistId, ids))
      .then(result => afterSend(uid, pending.setlistId, result))
      .catch(() => {})
  }

  async function afterSend(uid: string, setlistId: string, result: string) {
    if (result === 'offline') {
      // Fica neste aparelho; o OfflineSync envia-a quando a rede voltar. A
      // etiqueta "Ordem por enviar" fica no alinhamento até lá; o aviso (em
      // cima, sem apanhar toques) só uma vez por concerto
      setOrderPending(true)
      if (!orderOfflineToldRef.current) {
        orderOfflineToldRef.current = true
        toast('Sem rede — a nova ordem fica neste aparelho e é enviada quando houver ligação')
      }
      return
    }
    if (result !== 'failed') return
    // Já há uma ordem mais recente na fila — essa grava por cima
    if (pendingOrderRef.current) return
    toast('Não foi possível guardar a nova ordem', { type: 'error' })
    // Nada de reverter para um instantâneo antigo: a verdade é a do servidor
    localOrderRef.current = null
    const r = await fetchConcert(uid, setlistId)
    if (r.status === 'ok' && !pendingOrderRef.current) showConcert(r.concert, null, 'network')
  }

  function finishEditOrder() {
    flushOrder()
    setEditOrder(false)
  }

  // ── Derived ───────────────────────────────────────────────────────────────
  const prevSong    = songs[songIdx - 1]?.song
  const nextSong    = songs[songIdx + 1]?.song
  const displayKey  = currentRow?.performance_key ?? currentSong?.performance_key ?? currentSong?.original_key

  // Chords (transposed to the display key when both keys are known)
  const rawChords = currentSong?.chords ?? ''
  const chordsText = (rawChords && displayKey && currentSong?.original_key && displayKey !== currentSong.original_key)
    ? transposeChordsText(rawChords, currentSong.original_key, displayKey)
    : rawChords
  const chordsTransposed = chordsText !== rawChords

  // Anotações desta música: as deste aparelho; senão o que a cloud disse
  // agora; sem resposta dela (sem rede), a cópia da cloud guardada com o
  // concerto. Os órfãos de uma letra editada não contam — estão escondidos
  const annLyrics = stripLyricsFormat(currentSong?.edited_lyrics ?? currentSong?.lyrics ?? '')
  const annLocal = useMemo(
    () => !!currentSong && payloadHasVisible(loadAnnotations(currentSong.id, userId), annLyrics),
    [currentSong?.id, annLyrics, userId],
  )
  const annCopyRaw = currentSong ? cloudAnn[currentSong.id]?.strokes : undefined
  const annCopy = useMemo(
    () => (annCopyRaw != null ? payloadHasVisible(readPayload(annCopyRaw), annLyrics) : false),
    [annCopyRaw, annLyrics],
  )
  const hasAnnotations = annLocal || (currentSong && currentSong.id in annNet ? annNet[currentSong.id] : annCopy)
  // Aplica a vista escolhida a cada música (e quando as anotações chegam)
  const viewAvail = viewPref === 'annotations' ? !!hasAnnotations : viewPref === 'chords' ? !!rawChords : true
  useEffect(() => {
    setContentView(viewAvail ? viewPref : 'lyrics')
  }, [currentRowId, viewPref, viewAvail])
  const bpm = currentSong?.bpm ?? null

  // Progress bar: song duration, falling back to the last timed line
  const songDur = currentSong?.duration_sec ?? 0
  const lastLineMs = lastTimeMs(lineTimes)
  const duration = songDur > 0 ? songDur : (lastLineMs >= 0 ? lastLineMs / 1000 + 5 : 0)
  const progressPct = duration > 0 ? Math.min(100, (elapsed / duration) * 100) : 0

  // Playback UI only makes sense with sync + semi mode (chords view hides it)
  const playbackContext = contentView !== 'chords' && viewMode === 'semi'
  const showProgress = playbackContext && hasTiming && duration > 0
  const hasTransport = playbackContext && hasTiming

  // Visor do transporte quando não há play: diz em que estado o palco está
  // (e nunca "sem sincronização" numa música que a tem e ainda está a chegar).
  // Uma sync feita para outra versão da letra não serve: scroll manual e aviso
  const noSongs = songs.length === 0
  const deckStatus = noSongs
    ? (loadState === 'loading' ? 'A carregar'
      : loadState === 'missing' ? 'Não guardado'
        : loadState === 'gone' || loadState === 'error' ? 'Indisponível' : 'Sem músicas')
    : playbackContext
    ? (noLyrics
        ? 'Sem letra'
        : syncStale
          ? 'Sync desatualizado'
          : currentSong?.has_sync
            ? (syncMissing[currentSong.id] ? 'Sync indisponível' : 'Sync a carregar')
            : 'Sem sincronização')
    : contentView === 'chords' ? 'Acordes' : 'Modo manual'
  const deckHint = noSongs
    ? (loadState === 'loading' ? 'Um momento' : loadState === 'missing' ? 'Sem ligação' : 'Sai do concerto')
    : playbackContext && noLyrics
    ? 'Acrescenta a letra'
    : playbackContext && syncStale ? 'Volta a sincronizar' : 'Usa o scroll'

  // Posição no relógio → cue, ‹ LINHA ›, linha ativa (índices da letra desenhada)
  const elapsedMs     = elapsed * 1000
  const curTimedIdx   = lineTimes ? activeLineAt(elapsedMs, lineTimes) : -1
  const prevLyricIdx  = lineTimes ? prevLyricLine(stageLines, curTimedIdx) : -1
  const nextLyricIdx  = lineTimes ? nextLyricLine(stageLines, curTimedIdx) : -1
  const firstLyricIdx = lineTimes ? nextLyricLine(stageLines, -1) : -1
  const firstLyricMs  = firstLyricIdx >= 0 ? (lineTimes?.[firstLyricIdx] ?? 0) : 0
  const semiSync      = viewMode === 'semi' && hasTiming
  // Cue: música ainda não arrancou — dica + letra encostada ao topo
  const inCue = semiSync && contentView === 'lyrics' && !started && stageLines.length > 0
  // Intro a tocar, antes da 1.ª linha de letra
  const preRoll = semiSync && started && firstLyricIdx >= 0 && elapsedMs < firstLyricMs
  // Em cue/intro: nada aceso, a 1.ª linha de letra pulsa (mesmo com sync a 0 ms)
  const cueLineIdx = (inCue || preRoll) ? firstLyricIdx : -1
  // Linha que o scroll segue (em cue/intro, a 1.ª linha que vai entrar)
  const anchorIdx = cueLineIdx >= 0 ? cueLineIdx : lineIdx
  // Parado a meio da música: tem de se ver (sem olhar para o footer)
  const pausedMidSong = semiSync && contentView !== 'chords' && started && !playing
  // ‹ LINHA na 1.ª linha = voltar a esperar a entrada
  const lineBackToCue = started && prevLyricIdx < 0

  // Linha ativa na vista de anotações: a mesma linha da letra (o LyricsView
  // parte o texto cru por '\n' — `src` é o índice nesse texto)
  let annActiveLine = -1
  if (contentView === 'annotations' && viewMode === 'semi' && lineTimes && started) {
    const line = stageLines[lineIdx]
    const t = lineTimes[lineIdx]
    if ((line?.kind === 'lyric' || line?.kind === 'mark') && t != null && elapsedMs >= t) annActiveLine = line.src
  }

  // Follow the active line in the annotations view — same semantics as the
  // lyrics view: manual scroll pauses following, "Seguir letra" resumes it
  useEffect(() => {
    if (contentView !== 'annotations' || viewMode !== 'semi' || !scrollFollowing) return
    if (annActiveLine < 0) return
    const el = document.querySelector('[data-activeline]')
    if (!el) return
    markProgrammatic()
    el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [annActiveLine, contentView, viewMode, scrollFollowing])

  // Alinhamento visível (coluna ou folha) → música atual centrada na lista
  // (scrollTop on the list only — never scroll the page container)
  const listVisible = isWide ? sidebarOpen : sheetOpen
  useEffect(() => {
    if (!listVisible) return
    const list = setlistListRef.current
    const row = list?.querySelector<HTMLElement>('[data-current]')
    if (!list || !row) return
    list.scrollTop = Math.max(0, row.offsetTop - list.clientHeight / 2 + row.offsetHeight / 2)
  }, [listVisible, isWide, songs.length > 0])

  // Mudou a música → mantém a atual (e a seguinte) à vista, suavemente
  useEffect(() => {
    if (!listVisible) return
    const list = setlistListRef.current
    const row = list?.querySelector<HTMLElement>('[data-current]')
    if (!list || !row) return
    const top = row.offsetTop
    const bottom = top + row.offsetHeight * 2
    if (top >= list.scrollTop && bottom <= list.scrollTop + list.clientHeight) return
    list.scrollTo({
      top: Math.max(0, top - list.clientHeight / 2 + row.offsetHeight / 2),
      behavior: 'smooth',
    })
  }, [songIdx])

  // Stage palette from the concert theme → CSS variables consumed by the
  // module (secondary inks are the user's ink with alpha, computed here in
  // JS because old iPadOS Safari can't mix colours in CSS). Tinted fills
  // never fall back to the opaque colour (it would hide the lyric).
  const accentRgb = parseRgb(theme.accent_color)
  const inkRgb = parseRgb(theme.active_color)
  // Acento ≈ tinta da letra (ex.: ambos amarelos): o flash precisa de mais corpo
  const accentNearInk = !!accentRgb && !!inkRgb && Math.hypot(
    accentRgb[0] - inkRgb[0], accentRgb[1] - inkRgb[1], accentRgb[2] - inkRgb[2],
  ) < 90
  const stageStyle = {
    background: theme.bg,
    '--stage-bg': theme.bg,
    '--stage-ink': theme.active_color,
    '--stage-ink-2': withAlpha(theme.active_color, 0.72),
    '--stage-ink-3': withAlpha(theme.active_color, 0.56),
    '--stage-accent': theme.accent_color,
    '--stage-accent-soft': withAlpha(theme.accent_color, 0.14, 'rgba(255, 255, 255, 0.10)'),
    '--stage-flash-soft': withAlpha(theme.accent_color, accentNearInk ? 0.28 : 0.14, 'rgba(255, 255, 255, 0.14)'),
  } as CSSProperties

  const lyricVars = {
    '--lyric-size': `${displayFontSize}px`,
    '--lyric-lh': displayLineHeight,
  } as CSSProperties

  // Duração total do alinhamento (micro-rótulo) — mesmo formato da setlist
  const totalMin = Math.floor(songs.reduce((acc, s) => acc + (s.song?.duration_sec ?? 0), 0) / 60)
  const totalLabel = totalMin <= 0 ? null
    : totalMin >= 60 ? `${Math.floor(totalMin / 60)}h${pad2(totalMin % 60)}` : `${totalMin} min`

  // Etiqueta OFFLINE: de quando é a cópia no ecrã (a que veio da rede antes
  // de a ligação cair está em memória e está completa)
  const offlineTitle = copySavedAt
    ? `Sem ligação — cópia guardada ${savedAtLabel(copySavedAt, new Date())}`
    : 'Sem ligação — o concerto está todo neste aparelho'

  const countNow   = songs.length > 0 ? pad2(songIdx + 1) : '--'
  const countTotal = songs.length > 0 ? pad2(songs.length) : '--'

  // Com a coluna aberta, a film strip do footer é redundante
  const showFilmStrip = !!nextSong && !(isWide && sidebarOpen)

  // Cada linha vazia escrita = um espaço de estrofe (duas seguidas = dois)
  const stanzaGap = `${Math.round(displayFontSize * 0.9)}px`
  // À esquerda (por omissão) a letra aparece como foi escrita
  const alignClass = theme.align === 'center' ? styles.alignCenter : styles.alignLeft
  // Indentação escrita → recuo da linha inteira (o CSS só a usa à esquerda;
  // ao centro descentrava a linha). O texto desenha-se sem ela: o recuo
  // pendente das quebras conta a partir do texto indentado, e um TAB vale
  // sempre as suas 4 colunas
  const indentVars = (line: StageLine) =>
    line.indent > 0 ? ({ '--indent-cols': line.indent } as CSSProperties) : undefined
  /** [Secção] tal como foi escrita (o CSS passa a maiúsculas) — sem traduzir nem separar números */
  const sectionText = (line: StageLine) => line.label ?? ''

  /** Cabeçalho + lista do alinhamento — partilhado pela coluna e pela folha */
  function renderSetlist(inSheet: boolean) {
    return (
      <>
        <div className={styles.panelHead}>
          <span className={styles.panelTitle}>
            Alinhamento
            <span aria-hidden="true"> · </span>
            {songs.length}<span className={styles.srOnly}> {songs.length === 1 ? 'música' : 'músicas'}</span>
            {totalLabel && <>
              <span aria-hidden="true"> · </span>
              {totalLabel}
            </>}
          </span>
          {songs.length > 1 && (
            <button
              type="button"
              className={`${styles.editBtn} ${editOrder ? styles.editBtnOn : ''}`}
              aria-pressed={editOrder}
              onClick={() => {
                if (editOrder) finishEditOrder()
                else { setArmedRow(null); setEditOrder(true) }
              }}
            >{editOrder ? 'Concluir' : 'Editar ordem'}</button>
          )}
        </div>
        {/* Ordem mudada sem rede: fica aqui até o servidor a aceitar */}
        {orderPending && (
          <div className={styles.orderPending} role="status" data-order-pending="">
            <span className={styles.orderPendingLed} aria-hidden="true" />
            <span className={styles.orderPendingMain}>Ordem por enviar</span>
            <span className={styles.orderPendingHint}>Segue quando houver rede</span>
          </div>
        )}
        <ol ref={setlistListRef} className={styles.setlist} aria-label="Alinhamento">
          {songs.map((ss, i) => {
            const isCurrent = i === songIdx
            const isNext = i === songIdx + 1
            const isArmed = !inSheet && !editOrder && armedRow === ss.id
            const title = ss.song?.title ?? ''
            const songKey = ss.performance_key ?? ss.song?.original_key
            const body = (
              <>
                <span className={styles.rowNum}>{pad2(i + 1)}</span>
                <span className={styles.rowText}>
                  {isArmed
                    ? <span className={styles.rowTag}>Toca de novo · saltar</span>
                    : isNext && <span className={styles.rowTag}>A seguir</span>}
                  <span className={styles.rowTitle}>{title}</span>
                </span>
                {songKey && <span className={styles.rowKey}>{songKey}</span>}
              </>
            )
            return (
              <li
                key={ss.id}
                data-current={isCurrent || undefined}
                className={[
                  styles.row,
                  isCurrent ? styles.rowCurrent : '',
                  !isCurrent && played.has(ss.id) ? styles.rowPast : '',
                  isArmed ? styles.rowArmed : '',
                ].join(' ')}
              >
                {editOrder ? (
                  // Em edição o toque não salta — só as teclas ▲▼ mexem
                  <div className={`${styles.rowMain} ${styles.rowMainStatic}`}>{body}</div>
                ) : (
                  <button
                    type="button"
                    className={styles.rowMain}
                    aria-current={isCurrent ? 'true' : undefined}
                    onClick={() => tapSetlistRow(i, ss.id, inSheet)}
                  >{body}</button>
                )}
                {editOrder && (
                  <span className={styles.reorderBtns}>
                    <button
                      type="button"
                      className={styles.reorderBtn}
                      disabled={i === 0}
                      onClick={() => moveSong(i, i - 1)}
                      title="Subir"
                      aria-label={`Subir ${title}`}
                    >{ICONS.up}</button>
                    <button
                      type="button"
                      className={styles.reorderBtn}
                      disabled={i === songs.length - 1}
                      onClick={() => moveSong(i, i + 1)}
                      title="Descer"
                      aria-label={`Descer ${title}`}
                    >{ICONS.down}</button>
                  </span>
                )}
              </li>
            )
          })}
        </ol>
      </>
    )
  }

  // Sem letra escrita e a sync ainda a chegar: o texto pode vir dela — nada
  // de "Sem letra" a piscar até lá (o deck diz "Sync a carregar").
  // Sem músicas: a carregar (a cópia local chega em milissegundos), não
  // guardado neste aparelho (sem rede), indisponível ou mesmo vazio
  const emptyCopy: [string, string] | null = songs.length > 0 ? null
    : loadState === 'loading' ? ['A carregar o concerto…', '']
      : loadState === 'missing' ? ['Concerto não guardado neste aparelho', 'Sem ligação — abre-o uma vez com rede para o teres offline']
        : loadState === 'gone' ? ['Concerto indisponível', 'Não existe ou já não tens acesso']
          : loadState === 'error' ? ['Concerto indisponível', 'Não foi possível abrir — tenta de novo daqui a pouco']
          : ['Concerto sem músicas', 'Acrescenta músicas na página do concerto']
  const emptyLyrics = emptyCopy ? (
    <div className={styles.emptyLyrics} data-stage-empty={loadState}>
      <span className={styles.emptyTitle}>{emptyCopy[0]}</span>
      {emptyCopy[1] && <span className={styles.emptyHint}>{emptyCopy[1]}</span>}
      {/* Caminho direto para os que funcionam (sem rede, a lista é a dos guardados) */}
      {(loadState === 'missing' || loadState === 'gone' || loadState === 'error') && (
        <button type="button" className={styles.emptyAction} onClick={() => navigate('/setlists')}>
          {loadState === 'missing' ? 'Ver concertos guardados' : 'Ver concertos'}
        </button>
      )}
    </div>
  ) : syncPending ? null : (
    <div className={styles.emptyLyrics}>
      <span className={styles.emptyTitle}>Sem letra disponível</span>
      <span className={styles.emptyHint}>Desliza ou usa as setas para mudar de música</span>
    </div>
  )

  return (
    <div className={styles.page} style={stageStyle}>

      {/* ── Header — exit · readout (07 / 22 + ao vivo) · title/sub · keys ── */}
      <header className={styles.header}>
        <button
          className={`${styles.key} ${styles.exitKey}`}
          title="Sair do concerto"
          aria-label="Sair do concerto"
          onClick={exitConcert}
        >{ICONS.close}</button>

        <div className={styles.readout}>
          <div className={styles.counter}>
            <span className={styles.counterNow}>{countNow}</span>
            <span className={styles.counterTotal}> / {countTotal}</span>
          </div>
          {/* Sem rede: OFFLINE (LED apagado) — o concerto está todo neste aparelho.
              Sessão terminada a meio (recusada pelo servidor): o palco fica, com aviso */}
          {sessionGone ? (
            <div
              className={`${styles.liveTag} ${styles.offlineTag}`}
              title="Sessão terminada — entra de novo depois do concerto"
              data-session-gone=""
            >
              <span className={styles.offlineLed} aria-hidden="true" />
              Sem sessão
              <span className={styles.srOnly}> — sessão terminada: entra de novo depois do concerto</span>
            </div>
          ) : online ? (
            <div className={styles.liveTag}>
              <span className={styles.liveLed} aria-hidden="true" />
              Ao vivo
            </div>
          ) : (
            <div className={`${styles.liveTag} ${styles.offlineTag}`} title={offlineTitle} data-offline-tag="">
              <span className={styles.offlineLed} aria-hidden="true" />
              Offline
              <span className={styles.srOnly}> — {offlineTitle}</span>
            </div>
          )}
        </div>

        <div className={styles.headerInfo}>
          <div className={styles.headerTitle}>
            {currentSong?.title ?? '—'}
          </div>
          {(displayKey || concertName) && (
            <div className={styles.headerSub}>
              {displayKey && <span>Tom <span className={styles.keyVal}>{displayKey}</span></span>}
              {displayKey && concertName && <span aria-hidden="true"> · </span>}
              {concertName && <span>{concertName}</span>}
            </div>
          )}
        </div>

        <div className={styles.headerActions}>
          {/* Teclas condicionais (anotações · acordes · metrónomo) só
              aparecem quando a música as tem — uma tecla apagada parecia
              avariada. Ficam ANTES das fixas e o grupo alinha à direita,
              por isso ✎ ≡ e SEMI/MANUAL nunca mudam de sítio entre músicas. */}
          {hasAnnotations && (
            <button
              className={`${styles.key} ${contentView === 'annotations' ? styles.keyOn : ''}`}
              onClick={() => { const v = contentView === 'annotations' ? 'lyrics' : 'annotations'; setViewPref(v); setContentView(v) }}
              title="Anotações de ensaio"
              aria-label="Anotações de ensaio"
              aria-pressed={contentView === 'annotations'}
            >{ICONS.pen}</button>
          )}
          {rawChords && (
            <button
              className={`${styles.key} ${contentView === 'chords' ? styles.keyOn : ''}`}
              onClick={() => { const v = contentView === 'chords' ? 'lyrics' : 'chords'; setViewPref(v); setContentView(v) }}
              title="Acordes"
              aria-label="Acordes"
              aria-pressed={contentView === 'chords'}
            >{ICONS.note}</button>
          )}
          {!!bpm && (
            <button
              className={`${styles.key} ${metronomeOn ? styles.keyOn : ''}`}
              onClick={() => setMetronomeOn(m => !m)}
              title={`Metrónomo visual — ${bpm} bpm`}
              aria-label={`Metrónomo visual — ${bpm} bpm`}
              aria-pressed={metronomeOn}
            >
              {metronomeOn ? (
                <span className={styles.metro} aria-hidden="true">
                  <span className={styles.metroLed} style={{ animationDuration: `${60 / bpm}s` }} />
                  <span className={styles.metroBpm}>{bpm}</span>
                </span>
              ) : ICONS.metronome}
            </button>
          )}
          {/* Sem "Editar letra" no palco: um toque enganado tirava o cantor do
              concerto. A letra edita-se fora dele (lista do concerto) */}
          {/* ≥1024: recolhe/expande a coluna; abaixo: abre a folha */}
          <button
            className={`${styles.key} ${listVisible ? styles.keyLatched : ''}`}
            onClick={toggleSetlist}
            title={(isWide ? (sidebarOpen ? 'Recolher alinhamento' : 'Mostrar alinhamento') : 'Alinhamento')
              + (orderPending ? ' — ordem por enviar' : '')}
            aria-label="Alinhamento"
            aria-expanded={listVisible}
            aria-controls="concert-setlist"
          >
            {ICONS.list}
            {/* Ordem por enviar: um ponto no ≡ (com a folha fechada também se vê) */}
            {orderPending && <span className={styles.keyDot} aria-hidden="true" data-order-dot="" />}
          </button>
          {/* Segmented control: both modes visible, active one lit */}
          <div className={styles.seg} role="group" aria-label="Modo de avanço">
            <button
              className={`${styles.segBtn} ${viewMode === 'semi' ? styles.segBtnOn : ''}`}
              aria-pressed={viewMode === 'semi'}
              onClick={() => setViewMode('semi')}
            >Semi</button>
            <button
              className={`${styles.segBtn} ${viewMode === 'manual' ? styles.segBtnOn : ''}`}
              aria-pressed={viewMode === 'manual'}
              onClick={() => setViewMode('manual')}
            >Manual</button>
          </div>
        </div>
      </header>

      <div className={styles.stageBody}>
        {/* ── Alinhamento sempre à mão (≥1024px) ── */}
        {isWide && sidebarOpen && (
          <aside id="concert-setlist" className={styles.sidebar} aria-label="Alinhamento">
            {renderSetlist(false)}
          </aside>
        )}

        <div className={styles.stageMain}>
          {/* ── Cue sheet: intro / notes / ending ── */}
          {(currentRow?.custom_intro || currentRow?.notes || currentRow?.custom_ending) && (
            <div className={styles.cueStack}>
              {currentRow?.custom_intro && (
                <div className={`${styles.cue} ${styles.cueIntro}`}>
                  <span className={styles.cueLabel}>Intro</span>
                  <span className={styles.cueText}>{currentRow.custom_intro}</span>
                </div>
              )}
              {currentRow?.notes && (
                <div className={styles.cue}>
                  <span className={styles.cueLabel}>Nota</span>
                  <span className={styles.cueText}>{currentRow.notes}</span>
                </div>
              )}
              {currentRow?.custom_ending && (
                <div className={styles.cue}>
                  <span className={styles.cueLabel}>Final</span>
                  <span className={styles.cueText}>{currentRow.custom_ending}</span>
                </div>
              )}
            </div>
          )}

          <div ref={lyricsAreaRef} className={styles.lyricsArea}>
            {/* ── Chords view ── */}
            {contentView === 'chords' ? (
              <div
                ref={lyricsScrollRef}
                className={styles.lyricsScroll}
                onTouchStart={handleTouchStart}
                onTouchMove={handleTouchMove}
                onTouchEnd={handleTouchEnd}
                onTouchCancel={handleTouchCancel}
              >
                {chordsTransposed && (
                  <div className={styles.transposeNote}>
                    Transposto <span className={styles.keyVal}>{currentSong?.original_key}</span>
                    {' → '}
                    <span className={styles.keyVal}>{displayKey}</span>
                  </div>
                )}
                <pre className={styles.chordsPre}>
                  {chordsText || 'Sem acordes'}
                </pre>
                <div style={{ height: '30vh' }} />
              </div>
            ) : contentView === 'annotations' ? (
              <div
                ref={lyricsScrollRef}
                className={styles.lyricsScroll}
                onScroll={handleScroll}
                onTouchStart={handleTouchStart}
                onTouchMove={handleTouchMove}
                onTouchEnd={handleTouchEnd}
                onTouchCancel={handleTouchCancel}
              >
                <div className={styles.annotationsWrap}>
                  {currentSong && (
                    <AnnotatedLyrics
                      key={currentSong.id}
                      songId={currentSong.id}
                      userId={userId}
                      cloudCopy={cloudAnn[currentSong.id]?.strokes ?? null}
                      lyrics={currentSong.edited_lyrics ?? currentSong.lyrics ?? ''}
                      bgColor={theme.bg}
                      textColor={theme.active_color}
                      activeLine={annActiveLine >= 0 ? annActiveLine : undefined}
                      accentColor={theme.accent_color}
                      fontSize={displayFontSize}
                      lineHeight={displayLineHeight}
                      noPadding
                    />
                  )}
                </div>
                <div style={{ height: '30vh' }} />
              </div>
            ) : viewMode === 'semi' ? (
              <div
                ref={lyricsScrollRef}
                className={`${styles.lyricsScroll} ${alignClass}`}
                style={lyricVars}
                onScroll={handleScroll}
                onPointerDown={handleLyricsPointerDown}
                onTouchStart={handleTouchStart}
                onTouchMove={handleTouchMove}
                onTouchEnd={handleTouchEnd}
                onTouchCancel={handleTouchCancel}
              >
                {/* Topo: em cue, a letra começa logo aqui (com a dica); a
                    tocar, 40vh deixam centrar as primeiras linhas */}
                {inCue ? (
                  <div ref={topSpacerRef} className={styles.cueSpacer}>
                    <div className={styles.cueHint}>
                      <span className={styles.cueHintLed} aria-hidden="true" />
                      <span>Toca na 1.ª linha quando entrares</span>
                      <span aria-hidden="true">·</span>
                      <span className={styles.cueHintPlay}>
                        ou {ICONS.playSmall}<span className={styles.srOnly}>Reproduzir</span>
                      </span>
                    </div>
                  </div>
                ) : (
                  <div ref={topSpacerRef} style={{ height: hasTiming ? '40vh' : '12px', flexShrink: 0 }} />
                )}
                {stageLines.length === 0 ? emptyLyrics : stageLines.map((line, i) => {
                  if (line.kind === 'blank') {
                    // Stanza gap ≈ 0.9× the font — anything bigger reads as a page break.
                    // Pode ser a âncora: uma pausa marcada na sync (LRC) acende o intervalo
                    return (
                      <div
                        key={i}
                        ref={i === anchorIdx ? activeLineRef : null}
                        style={{ height: stanzaGap, flexShrink: 0 }}
                      />
                    )
                  }
                  // Com sync: só depois de arrancar e de o relógio chegar à
                  // entrada (em cue/intro nada fica aceso). Sem sync: só a
                  // linha que o cantor tocou (nunca a 1.ª "encravada").
                  const lineMs = lineTimes?.[i]
                  const active = lineTimes
                    ? started && i === lineIdx && lineMs != null && elapsedMs >= lineMs
                    : tapMarked && i === lineIdx
                  const flashEl = flash?.idx === i
                    ? <span key={flash.n} className={styles.flashRing} aria-hidden="true" />
                    : null
                  if (line.kind === 'section') return (
                    <div
                      key={i}
                      ref={i === anchorIdx ? activeLineRef : null}
                      className={`${styles.sectionLabel} ${i < lineIdx ? styles.past : ''}`}
                      onClick={e => tapLine(i, e)}
                    >
                      {sectionText(line)}
                      {flashEl}
                    </div>
                  )
                  // Letra e linhas só de símbolos ("—", "..."): desenhadas como
                  // foram escritas; os símbolos só acendem se a sync os marcou
                  return (
                    <div
                      key={i}
                      ref={i === anchorIdx ? activeLineRef : null}
                      className={[
                        styles.lyricLine,
                        active ? styles.lyricActive : '',
                        active && pausedMidSong ? styles.lyricPaused : '',
                        i < lineIdx ? styles.past : '',
                        i === cueLineIdx ? styles.lyricCue : '',
                      ].join(' ')}
                      style={indentVars(line)}
                      onClick={e => tapLine(i, e)}
                    >
                      {stageText(line)}
                      {flashEl}
                    </div>
                  )
                })}
                <div style={{ height: '50vh' }} />
              </div>
            ) : (
              <div
                ref={lyricsScrollRef}
                className={`${styles.lyricsScroll} ${alignClass}`}
                style={lyricVars}
                onTouchStart={handleTouchStart}
                onTouchMove={handleTouchMove}
                onTouchEnd={handleTouchEnd}
                onTouchCancel={handleTouchCancel}
              >
                {/* Manual: sem linha a centrar, a letra começa no topo */}
                <div style={{ height: '12px', flexShrink: 0 }} />
                {stageLines.length === 0 ? emptyLyrics : stageLines.map((line, i) => {
                  if (line.kind === 'blank') {
                    return <div key={i} style={{ height: stanzaGap, flexShrink: 0 }} />
                  }
                  if (line.kind === 'section') return (
                    <div key={i} className={`${styles.sectionLabel} ${styles.isStatic}`}>
                      {sectionText(line)}
                    </div>
                  )
                  return (
                    <div
                      key={i}
                      className={`${styles.lyricLine} ${styles.isStatic}`}
                      style={indentVars(line)}
                    >
                      {stageText(line)}
                    </div>
                  )
                })}
                <div style={{ height: '50vh' }} />
              </div>
            )}

            {/* Confirmação não-bloqueante ("SINCRONIZADO · 1:24", "PEDAL DE
                NOVO → 08 · …"); parado a meio da música, fica o aviso de pausa */}
            <div className={styles.chipSlot} role="status" aria-live="polite">
              {chip ? (
                <span
                  key={chip.n}
                  className={`${styles.syncChip} ${chip.live ? '' : styles.syncChipIdle}`}
                  style={{ animationDuration: `${chip.ms}ms` }}
                >
                  <span className={`${styles.syncChipLed} ${chip.live ? '' : styles.syncChipLedOff}`} aria-hidden="true" />
                  <span className={styles.syncChipLabel}>{chip.label}</span>
                  {chip.value && <>
                    <span aria-hidden="true">·</span>
                    <span className={styles.syncChipTime}>{chip.value}</span>
                  </>}
                  {chip.suffix && <>
                    <span aria-hidden="true">·</span>
                    <span className={styles.syncChipLabel}>{chip.suffix}</span>
                  </>}
                </span>
              ) : pausedMidSong ? (
                <span className={`${styles.syncChip} ${styles.pauseTag}`}>
                  {ICONS.pauseSmall}
                  <span>Em pausa</span>
                  <span aria-hidden="true">·</span>
                  <span>Toca na linha para retomar</span>
                </span>
              ) : null}
            </div>
          </div>

          {/* ── Re-sync button (só há o que seguir com sincronização) ── */}
          {contentView !== 'chords' && viewMode === 'semi' && hasTiming && !scrollFollowing && (
            <div className={styles.resyncWrap}>
              <button className={styles.resyncBtn} onClick={() => setScrollFollowing(true)}>
                {ICONS.follow}
                Seguir letra
              </button>
            </div>
          )}

          {/* ── Transport: fader progress (with sync) + keys + film strip ──
              Dentro da coluna do palco: com o alinhamento aberto (≥1024) a coluna
              desce até ao fundo e o deck fica centrado no eixo da letra */}
          <footer ref={footerRef} className={styles.footer}>
            {showProgress && (
              <div className={styles.progressRow}>
                <span className={styles.progressTime}>
                  {fmtTime(Math.min(elapsed, duration))}
                </span>
                <div
                  className={styles.progressHit}
                  onPointerDown={handleScrubStart}
                  onPointerMove={handleScrubMove}
                  onPointerUp={handleScrubEnd}
                  onPointerCancel={handleScrubEnd}
                  role="slider"
                  aria-label="Posição na música"
                  aria-valuemin={0}
                  aria-valuemax={Math.round(duration)}
                  aria-valuenow={Math.round(Math.min(elapsed, duration))}
                  aria-valuetext={`${fmtTime(elapsed)} de ${fmtTime(duration)}`}
                >
                  <div ref={progressTrackRef} className={styles.progressBg}>
                    <div className={styles.progressFill} style={{ width: `${progressPct}%` }} />
                    <div className={styles.fader} style={{ left: `${progressPct}%` }} />
                  </div>
                </div>
                <span className={`${styles.progressTime} ${styles.progressTimeEnd}`}>
                  {fmtTime(duration)}
                </span>
              </div>
            )}

            {/* ‹ · │ deck (‹ LINHA ▶ LINHA › ou estado) │ · A SEGUIR · ›
                As teclas de música ficam SEMPRE nos cantos, sem corpo (só
                contorno) e com o nº de destino — não se confundem com as de
                linha, que ficam agrupadas entre hairlines. Só a música
                seguinte: uma 2.ª ("Depois") confundia ao vivo. */}
            <div className={`${styles.controlsRow} ${hasTransport ? styles.hasTransport : ''}`}>
              <button
                className={`${styles.key} ${styles.navKey}`}
                onClick={() => prevSong && setSongIdx(s => s - 1)}
                disabled={!prevSong}
                title={prevSong ? `Anterior — ${prevSong.title}` : 'Sem música anterior'}
                aria-label={prevSong ? `Música anterior — ${pad2(songIdx)} ${prevSong.title}` : 'Música anterior'}
              >
                {ICONS.prev}
                <span className={styles.navKeyNum} aria-hidden="true">{prevSong ? pad2(songIdx) : '--'}</span>
              </button>

              {/* Deck: ajuste fino da letra com sync; senão, estado (LED apagado) */}
              <div className={styles.deck}>
                {hasTransport ? (
                  <div className={styles.transport} role="group" aria-label="Sincronização da letra">
                    <button
                      type="button"
                      className={`${styles.key} ${styles.lineKey}`}
                      onClick={backToCue}
                      disabled={!started}
                      title="Voltar ao início da música"
                      aria-label="Voltar ao início da música"
                    >
                      {ICONS.lineBack}
                      <span className={styles.lineKeyLabel} aria-hidden="true">Início</span>
                    </button>
                    <button
                      type="button"
                      className={`${styles.key} ${styles.lineKey}`}
                      onClick={() => stepLine(-1)}
                      disabled={prevLyricIdx < 0 && !lineBackToCue}
                      title={lineBackToCue ? 'Voltar à espera da entrada (← / PageUp)' : 'Linha anterior (← / PageUp)'}
                      aria-label={lineBackToCue ? 'Voltar à espera da entrada' : 'Linha anterior'}
                    >
                      {ICONS.lineBack}
                      <span className={styles.lineKeyLabel} aria-hidden="true">Linha</span>
                    </button>
                    <button
                      type="button"
                      className={`${styles.playKey} ${pausedMidSong ? styles.playKeyPaused : ''}`}
                      onClick={togglePlay}
                      title={playing ? 'Pausar (espaço)' : 'Reproduzir (espaço)'}
                      aria-label={playing ? 'Pausar' : 'Reproduzir'}
                    >
                      {playing ? ICONS.pause : ICONS.play}
                    </button>
                    <button
                      type="button"
                      className={`${styles.key} ${styles.lineKey}`}
                      onClick={() => stepLine(1)}
                      disabled={nextLyricIdx < 0 && !(!started && firstLyricIdx >= 0)}
                      title="Linha seguinte (→ / PageDown)"
                      aria-label="Linha seguinte"
                    >
                      {ICONS.lineNext}
                      <span className={styles.lineKeyLabel} aria-hidden="true">Linha</span>
                    </button>
                  </div>
                ) : (
                  <div className={`${styles.deckNote} ${playbackContext && syncStale ? styles.deckNoteWarn : ''}`}>
                    <span className={styles.deckMain}>
                      <span className={styles.deckLed} aria-hidden="true" />
                      <span className={styles.deckText}>{deckStatus}</span>
                    </span>
                    <span className={`${styles.deckText} ${styles.deckHint}`}>
                      <span className={styles.srOnly}> — </span>
                      {deckHint}
                    </span>
                  </div>
                )}
              </div>

              {/* Film strip: só a música seguinte — toque para saltar (escondida
                  no telemóvel, que tem a micro-linha, e com a coluna do
                  alinhamento aberta, que já diz "A seguir") */}
              {showFilmStrip && nextSong && (
                <div className={styles.filmStrip}>
                  <button
                    className={styles.stripCard}
                    onClick={() => setSongIdx(songIdx + 1)}
                  >
                    <span className={`${styles.stripLabel} ${styles.stripLabelNext}`}>
                      A seguir · {pad2(songIdx + 2)}
                    </span>
                    <span className={styles.stripTitle}>{nextSong.title}</span>
                  </button>
                </div>
              )}

              <button
                className={`${styles.key} ${styles.navKey}`}
                onClick={() => nextSong && setSongIdx(s => s + 1)}
                disabled={!nextSong}
                title={nextSong ? `Seguinte — ${nextSong.title}` : 'Sem música seguinte'}
                aria-label={nextSong ? `Música seguinte — ${pad2(songIdx + 2)} ${nextSong.title}` : 'Música seguinte'}
              >
                {ICONS.next}
                <span className={styles.navKeyNum} aria-hidden="true">{nextSong ? pad2(songIdx + 2) : '--'}</span>
              </button>
            </div>

            {/* Telemóvel (sem film strip): a seguinte numa micro-linha mono */}
            {nextSong && (
              <div className={styles.nextLine} aria-hidden="true">
                <span className={styles.nextLineTag}>A seguir</span>
                <span>·</span>
                <span>{pad2(songIdx + 2)}</span>
                <span>·</span>
                <span className={styles.nextLineTitle}>{nextSong.title}</span>
              </div>
            )}
          </footer>
        </div>
      </div>

      {/* ── Alinhamento em folha (<1024px) ── */}
      {!isWide && sheetOpen && (
        <div className={styles.sheetLayer}>
          <div className={styles.sheetBackdrop} onClick={closeSheet} aria-hidden="true" />
          <div id="concert-setlist" className={styles.sheet} role="dialog" aria-label="Alinhamento">
            <button
              type="button"
              className={styles.sheetGrip}
              onClick={closeSheet}
              aria-label="Fechar alinhamento"
            >
              <span className={styles.sheetGripBar} aria-hidden="true" />
            </button>
            {renderSetlist(true)}
          </div>
        </div>
      )}
    </div>
  )
}
