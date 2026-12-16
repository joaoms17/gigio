import { useEffect, useState, useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import Breadcrumbs from '../../components/Breadcrumbs'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../hooks/useAuth'
import { useOnline } from '../../hooks/useNetworkStatus'
import { useToast } from '../../components/Toast'
import { runQuery } from '../../lib/offline/net'
import { listConcerts } from '../../lib/offline/store'
import styles from './CalendarPage.module.css'
import { mapLegacyProjectColor } from '../../lib/projectColor'
import { concertWhen, type ConcertWhen } from '../../lib/concertWhen'

interface Setlist {
  id: string
  name: string
  date: string
  venue: string | null
  band_id?: string | null
  band: { name: string; color: string } | null
  setlist_songs?: { count: number }[]
}

/** Cabeçalho da grelha — segunda-feira primeiro. */
const WEEKDAYS = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom']
const MONTHS = ['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro','Outubro','Novembro','Dezembro']
/** Mês abreviado ("set"); maiúsculas via CSS quando é rótulo mono. */
const MONTHS_SHORT = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']
/** Dia da semana abreviado para o bloco de data ("sáb") — o mês já está no contexto. */
const WEEKDAYS_SHORT = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb']

/** Primeira amostra v2 — o que Projetos mostra para um projeto sem cor */
const DEFAULT_PROJECT_COLOR = '#4CC9F0'

/** Cor do projeto pronta a pintar no LED (null = concerto pessoal, sem projeto). */
function projectLedColor(band: { color?: string | null } | null | undefined): string | null {
  if (!band) return null
  const raw = band.color?.trim()
  if (!raw) return DEFAULT_PROJECT_COLOR
  return mapLegacyProjectColor(raw)
}

function toYMD(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function parseLocal(dateStr: string) {
  const [y, m, d] = dateStr.split('-').map(Number)
  return new Date(y, m - 1, d)
}

function monthShort(dateStr: string) {
  return MONTHS_SHORT[Number(dateStr.slice(5, 7)) - 1] ?? ''
}

function weekdayShort(dateStr: string) {
  return WEEKDAYS_SHORT[parseLocal(dateStr).getDay()] ?? ''
}

/** Concerto pessoal = sem projeto (band_id null). Sem a coluna, vale a ausência do projeto. */
function isPersonal(ev: Setlist): boolean {
  return ev.band_id === undefined ? !ev.band : ev.band_id === null
}

/** LED do projeto: quadrado na cor v2, ou contorno para concertos pessoais. */
function Led({ band, className }: { band: Setlist['band']; className: string }) {
  const color = projectLedColor(band)
  return (
    <span
      className={`${className} ${color ? '' : styles.ledOff}`}
      style={color ? { background: color } : undefined}
      title={band?.name ?? 'Pessoal'}
      aria-hidden="true"
    />
  )
}

/** "domingo, 4 de outubro de 2026" — tooltip do bloco de data. */
function longDate(dateStr: string) {
  return parseLocal(dateStr).toLocaleDateString('pt-PT', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
}

function buildCalendarDays(year: number, month: number) {
  const firstDay = new Date(year, month, 1)
  const lastDay = new Date(year, month + 1, 0)
  // Monday-first: Mon=0 … Sun=6
  const startOffset = (firstDay.getDay() + 6) % 7
  const total = Math.ceil((startOffset + lastDay.getDate()) / 7) * 7

  const days: Date[] = []
  for (let i = 0; i < total; i++) {
    days.push(new Date(year, month, 1 - startOffset + i))
  }
  return days
}

function concertCount(n: number) {
  return `${n} concerto${n !== 1 ? 's' : ''}`
}

/* ── Ícones SVG inline (stroke, currentColor) ── */

function IconChevronLeft() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="square" aria-hidden="true" focusable="false">
      <path d="M15 5l-7 7 7 7" />
    </svg>
  )
}

function IconChevronRight() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="square" aria-hidden="true" focusable="false">
      <path d="M9 5l7 7-7 7" />
    </svg>
  )
}

function IconPlus({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="square" aria-hidden="true" focusable="false">
      <path d="M12 5v14M5 12h14" />
    </svg>
  )
}

function IconPlay({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden="true" focusable="false">
      <path d="M8 5.5v13a1 1 0 0 0 1.53.85l10.2-6.5a1 1 0 0 0 0-1.7L9.53 4.65A1 1 0 0 0 8 5.5Z" />
    </svg>
  )
}

/** Chip do estado que a DATA diz: HOJE (acento cheio + LED a piscar) · AMANHÃ / EM N DIAS (acento suave) · REALIZADO (neutro). */
function WhenChip({ when }: { when: ConcertWhen }) {
  if (!when.label) return null
  return (
    <span className={styles.chip} data-when={when.kind}>
      {when.kind === 'today' && <span className={styles.liveLed} aria-hidden="true" />}
      {when.label}
    </span>
  )
}

function IconCalendar() {
  return (
    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <rect x="3.5" y="4.5" width="17" height="16" rx="1.5" />
      <path d="M8 2.5v4M16 2.5v4M3.5 10h17" />
    </svg>
  )
}

export default function CalendarPage() {
  const { user } = useAuth()
  const navigate = useNavigate()
  const todayStr = toYMD(new Date())

  const [year, setYear] = useState(() => new Date().getFullYear())
  const [month, setMonth] = useState(() => new Date().getMonth())
  const [selected, setSelected] = useState<string | null>(todayStr)
  const [events, setEvents] = useState<Setlist[]>([])
  const [loading, setLoading] = useState(true)
  // Sem rede: o calendário mostra os concertos guardados neste aparelho (nunca "0 concertos")
  const [offline, setOffline] = useState(false)
  const online = useOnline()
  const toast = useToast()

  useEffect(() => {
    if (!user) return
    loadEvents()
  }, [user])

  // A rede voltou: troca os guardados pelos verdadeiros
  useEffect(() => {
    if (online && offline && user) loadEvents()
  }, [online])

  /** Sem rede: os guardados neste aparelho (com data) */
  async function showSaved(userId: string) {
    const saved = await listConcerts(userId).catch(() => [])
    setEvents(saved.filter(e => !!e.date).map(e => ({
      id: e.setlistId,
      name: e.name,
      date: e.date as string,
      venue: e.venue,
      band_id: e.bandId,
      band: e.bandId ? { name: e.bandName ?? '', color: e.bandColor ?? '' } : null,
      setlist_songs: [{ count: e.songCount }],
    })))
    setOffline(true)
    setLoading(false)
  }

  async function loadEvents() {
    if (!user) return
    setLoading(true)
    // Sem rede responde logo (e com rede lenta desiste aos 8 s)
    const mem = await runQuery(supabase
      .from('band_members')
      .select('band_id')
      .eq('user_id', user.id), 8000)
    if (mem.network) { await showSaved(user.id); return }
    const memberships = mem.data as { band_id: string }[] | null

    const bandIds = (memberships ?? []).map(m => m.band_id)

    let query = supabase
      .from('setlists')
      .select('id, name, date, venue, band_id, band:bands(name, color), setlist_songs(count)')
      .not('date', 'is', null)
      .order('date', { ascending: true })

    if (bandIds.length > 0) {
      query = query.or(`owner_id.eq.${user.id},band_id.in.(${bandIds.join(',')})`)
    } else {
      query = query.eq('owner_id', user.id)
    }

    const r = await runQuery(query, 8000)
    if (r.network) { await showSaved(user.id); return }
    setEvents((r.data ?? []) as unknown as Setlist[])
    setOffline(false)
    setLoading(false)
  }

  const calDays = useMemo(() => buildCalendarDays(year, month), [year, month])

  const eventsByDate = useMemo(() => {
    const map: Record<string, Setlist[]> = {}
    for (const ev of events) {
      if (!map[ev.date]) map[ev.date] = []
      map[ev.date].push(ev)
    }
    return map
  }, [events])

  const selectedEvents = selected ? (eventsByDate[selected] ?? []) : []

  const monthStr = `${year}-${String(month + 1).padStart(2, '0')}`
  /* Ordem cronológica garantida no cliente (não depender só do ORDER BY da query) */
  const monthEvents = useMemo(
    () => events
      .filter(ev => ev.date.startsWith(monthStr))
      .sort((a, b) => a.date.localeCompare(b.date)),
    [events, monthStr]
  )

  function prevMonth() {
    if (month === 0) { setYear(y => y - 1); setMonth(11) }
    else setMonth(m => m - 1)
  }
  function nextMonth() {
    if (month === 11) { setYear(y => y + 1); setMonth(0) }
    else setMonth(m => m + 1)
  }
  function goToday() {
    const now = new Date()
    setYear(now.getFullYear())
    setMonth(now.getMonth())
    setSelected(todayStr)
  }

  /* Assistente de criação, com a data do dia selecionado pré-preenchida */
  function createOnSelectedDay() {
    if (!selected) return
    if (offline) { toast('Criar um concerto precisa de rede'); return }
    navigate(`/concertos/novo?date=${selected}`)
  }

  const now = new Date()
  const viewingCurrentMonth = year === now.getFullYear() && month === now.getMonth()

  /* Linha de concerto unificada (igual a Concertos / Palco / Dashboard):
     data "26 / SÁB" | LED + nome / meta | chips | ▶ fantasma */
  function renderRow(ev: Setlist) {
    const when = concertWhen(ev.date, now)
    const personal = isPersonal(ev)
    const isToday = when.kind === 'today'
    const isPast = when.kind === 'past'
    const hasChips = !!when.label || personal
    const songCount = ev.setlist_songs?.[0]?.count
    /* Campos curtos antes do local: a elipse corta o local, nunca a contagem */
    const rest = [songCount != null ? `${songCount} mús` : null, ev.venue].filter(Boolean).join(', ')
    const open = () => navigate(`/setlist/${ev.id}`)
    return (
      <div
        key={ev.id}
        className={[
          styles.row,
          isToday && styles.rowToday,
          !hasChips && styles.rowNoChips,
          isPast && styles.rowPast,
        ].filter(Boolean).join(' ')}
        role="button"
        tabIndex={0}
        onClick={open}
        onKeyDown={e => {
          if (e.target !== e.currentTarget) return
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open() }
        }}
      >
        <div className={styles.dateBlock} title={longDate(ev.date)}>
          <span className={`${styles.dateDay} ${isToday ? styles.dateToday : ''}`}>
            {ev.date.slice(8, 10)}
          </span>
          <span className={styles.dateWeekday}>{weekdayShort(ev.date)}</span>
        </div>

        <div className={styles.info}>
          <Led band={ev.band} className={styles.led} />
          <div className={styles.name}>{ev.name}</div>
          {/* No telemóvel e na coluna lateral o LED já identifica o projeto; pessoal → chip PESSOAL */}
          <div className={styles.meta}>
            {ev.band && <span className={styles.metaBand}>{ev.band.name}{rest ? ', ' : ''}</span>}
            {rest}
          </div>
        </div>

        {hasChips && (
          <div className={styles.chips}>
            <WhenChip when={when} />
            {personal && <span className={styles.chip}>Pessoal</span>}
          </div>
        )}

        {/* ▶ fantasma — atalho para o modo concerto (igual a Palco / Dashboard) */}
        <button
          type="button"
          className={styles.playBtn}
          aria-label={`Iniciar concerto ${ev.name}`}
          title="Iniciar concerto"
          onClick={e => { e.stopPropagation(); navigate(`/setlist/${ev.id}/concert`) }}
        >
          <IconPlay />
        </button>
      </div>
    )
  }

  const selectedDate = selected ? parseLocal(selected) : null
  const selectedIsToday = selected === todayStr

  return (
    <div className={styles.page}>

      {/* Calendário é uma vista de Concertos: breadcrumb + mês como título do ecrã */}
      <header className={styles.header}>
        <Breadcrumbs items={[
          { label: 'Concertos', to: '/setlists' },
          { label: 'Calendário' },
        ]} />
        <div className={styles.monthBar}>
          <h1 className={styles.monthLabel} aria-live="polite">
            <span className={styles.monthName}>{MONTHS[month]}</span>
            <span className={styles.monthMeta}>
              {year}
              <span className="sep-gap" aria-hidden="true" />
              {loading ? 'A carregar…' : concertCount(monthEvents.length)}
            </span>
          </h1>
          <div className={styles.keys} role="group" aria-label="Navegação de mês">
            <button className={`${styles.keyBtn} ${styles.keyIcon}`} onClick={prevMonth} aria-label="Mês anterior">
              <IconChevronLeft />
            </button>
            <button
              className={styles.keyBtn}
              onClick={goToday}
              disabled={viewingCurrentMonth && selected === todayStr}
            >
              Hoje
            </button>
            <button className={`${styles.keyBtn} ${styles.keyIcon}`} onClick={nextMonth} aria-label="Mês seguinte">
              <IconChevronRight />
            </button>
          </div>
        </div>
        {/* Sem rede: só os concertos guardados neste aparelho (os outros aparecem com rede) */}
        {offline && !loading && (
          <p className={styles.offlineNote} role="status" data-offline-calendar="">
            <span className={styles.offlineNoteLed} aria-hidden="true" />
            <span className={styles.offlineNoteMain}>Sem ligação</span>
            <span>Só os guardados neste aparelho</span>
          </p>
        )}
      </header>

      <div className={styles.body}>

        {/* ── Grelha do mês ── */}
        <section className={styles.calCol} aria-label="Grelha do mês">
          <div className={styles.calPanel} aria-busy={loading}>
            <div className={styles.weekRow} aria-hidden="true">
              {WEEKDAYS.map(d => <div key={d} className={styles.weekDay}>{d}</div>)}
            </div>

            <div className={styles.grid}>
              {calDays.map(date => {
                const dateStr = toYMD(date)
                const isCurrentMonth = date.getMonth() === month
                const isToday = dateStr === todayStr
                const isPast = dateStr < todayStr
                const isSelected = dateStr === selected
                const dayEvents = eventsByDate[dateStr] ?? []
                const hasEvent = dayEvents.length > 0
                const longLabel = date.toLocaleDateString('pt-PT', { weekday: 'long', day: 'numeric', month: 'long' })

                return (
                  <div
                    key={dateStr}
                    className={[
                      styles.cell,
                      !isCurrentMonth && styles.cellOtherMonth,
                      isToday && styles.cellToday,
                      isPast && hasEvent && styles.cellPast,
                      isSelected && styles.cellSelected,
                    ].filter(Boolean).join(' ')}
                    role="button"
                    tabIndex={0}
                    aria-pressed={isSelected}
                    aria-label={`${isToday ? 'Hoje, ' : ''}${longLabel}${hasEvent ? ` — ${concertCount(dayEvents.length)}` : ''}`}
                    onClick={() => setSelected(isSelected ? null : dateStr)}
                    onKeyDown={e => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        setSelected(isSelected ? null : dateStr)
                      }
                    }}
                  >
                    <span className={styles.cellNum}>
                      {date.getDate()}
                      {!isCurrentMonth && date.getDate() === 1 && (
                        <span className={styles.cellMonth}> {monthShort(dateStr)}</span>
                      )}
                    </span>

                    {hasEvent && (
                      <>
                        {/* Telemóvel / tablet retrato: quadrados-LED */}
                        <span className={styles.leds} aria-hidden="true">
                          {dayEvents.slice(0, 3).map(ev => (
                            <Led key={ev.id} band={ev.band} className={styles.led} />
                          ))}
                          {dayEvents.length > 3 && <span className={styles.more}>+{dayEvents.length - 3}</span>}
                        </span>

                        {/* ≥1024px: nome truncado */}
                        <span className={styles.names} aria-hidden="true">
                          {dayEvents.slice(0, 2).map(ev => (
                            <span key={ev.id} className={styles.nameLine}>
                              <Led band={ev.band} className={styles.led} />
                              <span className={styles.nameText}>{ev.name}</span>
                            </span>
                          ))}
                          {dayEvents.length > 2 && <span className={styles.more}>+{dayEvents.length - 2}</span>}
                        </span>
                      </>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        </section>

        {/* ── Painel do dia + lista do mês ── */}
        <aside className={styles.side}>
          {selected && selectedDate ? (
            <section key={selected} className={`${styles.dayPanel} mask-reveal`} aria-label={`Concertos a ${selectedDate.toLocaleDateString('pt-PT', { day: 'numeric', month: 'long' })}`}>
              <div className={styles.dayHead}>
                <h3 className={styles.dayTitle}>
                  {selectedDate.toLocaleDateString('pt-PT', { day: 'numeric', month: 'long' })}
                </h3>
                <span className="sub-line">
                  {selectedIsToday && <span className={styles.kickerToday}>Hoje,</span>}
                  {selectedDate.toLocaleDateString('pt-PT', { weekday: 'long' })}
                  {selectedDate.getFullYear() !== now.getFullYear() && ` ${selectedDate.getFullYear()}`}
                </span>
              </div>

              {selectedEvents.length === 0 ? (
                <p className={styles.noEvents}>Sem concertos neste dia.</p>
              ) : (
                <div className={styles.dayRows}>
                  {selectedEvents.map(renderRow)}
                </div>
              )}

              <div className={styles.dayFoot}>
                <button
                  className={`${styles.secondaryBtn} ${offline ? styles.isOff : ''}`}
                  onClick={createOnSelectedDay}
                  aria-disabled={offline || undefined}
                >
                  <IconPlus />
                  {`Criar concerto a ${selectedDate.getDate()} ${monthShort(selected)}`}
                </button>
              </div>
            </section>
          ) : (
            <section className={`${styles.dayPanel} ${styles.dayEmpty}`}>
              <span className={styles.dayEmptyIcon}><IconCalendar /></span>
              <p className={styles.dayEmptyText}>Toca num dia da grelha para ver os concertos.</p>
            </section>
          )}

          {!loading && monthEvents.length > 0 && (
            <section className={styles.monthList} aria-label={`Concertos em ${MONTHS[month]}`}>
              <h3 className={styles.sectionLabel}>
                <span>Concertos em {MONTHS[month]}{year !== now.getFullYear() ? ` ${year}` : ''}</span>
                <span className={styles.sectionCount}>{String(monthEvents.length).padStart(2, '0')}</span>
              </h3>
              <div className={styles.panel}>
                {monthEvents.map(renderRow)}
              </div>
            </section>
          )}
        </aside>

      </div>
    </div>
  )
}
