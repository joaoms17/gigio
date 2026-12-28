/* ═══════════════════════════════════════════════════════════════
   Criação de músicas no repertório — helper partilhado
   (importação de setlists, criação de concertos, pesquisa).
═══════════════════════════════════════════════════════════════ */
import { syncLinesToLyrics } from './lyricsTiming'
import { supabase } from './supabase'
import { getLrclibLyrics } from './lrclib'
import { getLyricsOvh } from './lyricsovh'
import type { LyricLine, SearchResult, Song } from '../types'

export interface SongOwner {
  /** Utilizador que cria (owner_id) */
  ownerId: string
  /** Projeto/banda (project_id); null = repertório pessoal */
  projectId: string | null
  /** Tom a guardar na música (performance_key), p.ex. o tom anotado na setlist importada */
  performanceKey?: string | null
}

export interface ResultLyrics {
  lyrics: string
  /** Linhas sincronizadas (LRC) quando existem */
  lines: LyricLine[] | null
  provider: 'lrclib' | 'lyricsovh'
}

/** Letra de um resultado de pesquisa: LRCLIB (com sync) ou lyrics.ovh (descoberta via Genius). */
export async function fetchResultLyrics(r: SearchResult): Promise<ResultLyrics> {
  if (r.source === 'lrclib') {
    const d = await getLrclibLyrics(r.external_id)
    return { lyrics: d.lyrics ?? '', lines: d.lines, provider: 'lrclib' }
  }
  const lyrics = await getLyricsOvh(r.artist, r.title)
  return { lyrics, lines: null, provider: 'lyricsovh' }
}

function baseRow(owner: SongOwner) {
  const row: Record<string, unknown> = {
    owner_id: owner.ownerId,
    project_id: owner.projectId ?? null,
    is_user_edited: false,
  }
  if (owner.performanceKey) row.performance_key = owner.performanceKey
  return row
}

/**
 * Cria uma música a partir de um resultado LRCLIB/Genius, com a letra e — quando há —
 * a sincronização (`lyric_syncs`). Se a letra não se conseguir obter (rede), a música é
 * criada na mesma com título/artista (a letra adiciona-se depois).
 * Lança erro só se a própria música não puder ser gravada.
 */
export async function createSongFromResult(
  result: SearchResult,
  owner: SongOwner,
  opts: { lyrics?: ResultLyrics } = {},
): Promise<Song> {
  let fetched: ResultLyrics
  try {
    fetched = opts.lyrics ?? await fetchResultLyrics(result)
  } catch {
    fetched = { lyrics: '', lines: null, provider: result.source === 'lrclib' ? 'lrclib' : 'lyricsovh' }
  }
  const lines = fetched.lines?.length ? fetched.lines : null
  // Só com a versão sincronizada (LRCLIB sem plainLyrics): a letra vem da sync
  const lyrics = (fetched.lyrics ?? '').trim() || syncLinesToLyrics(lines)
  const { data: song, error } = await supabase.from('songs').insert({
    ...baseRow(owner),
    title: result.title,
    artist: result.artist ?? '',
    lyrics,
    original_lyrics: lyrics,
    edited_lyrics: lyrics,
    source: result.source === 'lrclib' ? 'lrclib' : 'manual',
    source_provider: lyrics ? fetched.provider : 'manual',
    // Só passa a true DEPOIS de a sync estar gravada (uma falha a meio nunca deixa
    // has_sync=true sem linha em lyric_syncs)
    has_sync: false,
    duration_sec: result.duration_sec ? Math.round(result.duration_sec) : null,
  }).select().single()
  if (error) throw error
  if (!song) throw new Error('A música não foi criada.')
  if (lines) {
    const { error: syncErr } = await supabase.from('lyric_syncs').upsert({ song_id: song.id, lines }, { onConflict: 'song_id' })
    if (!syncErr) {
      const { error: flagErr } = await supabase.from('songs').update({ has_sync: true }).eq('id', song.id)
      // A sync ficou gravada mas a marca não: a música fica "sem sync" (a sync pode refazer-se)
      if (!flagErr) return { ...song, has_sync: true } as Song
    }
  }
  return song as Song
}

/** Cria uma música sem letra (a letra adiciona-se depois na página da música) — ou com a letra dada. */
export async function createEmptySong(
  title: string,
  artist: string,
  owner: SongOwner,
  opts: { durationSec?: number | null; lyrics?: string } = {},
): Promise<Song> {
  // Letra lida de um documento (PDF de letras): fica como original e como editada
  const lyrics = (opts.lyrics ?? '').replace(/\r/g, '').trim()
  const { data: song, error } = await supabase.from('songs').insert({
    ...baseRow(owner),
    title: title.trim(),
    artist: (artist ?? '').trim(),
    lyrics,
    original_lyrics: lyrics,
    edited_lyrics: lyrics,
    source: 'manual',
    source_provider: 'manual',
    has_sync: false,
    duration_sec: opts.durationSec ? Math.round(opts.durationSec) : null,
  }).select().single()
  if (error) throw error
  if (!song) throw new Error('A música não foi criada.')
  return song as Song
}
