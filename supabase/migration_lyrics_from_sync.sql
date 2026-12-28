-- ============================================================
-- GIGIO — Letra a partir da sincronização (músicas só com sync)
-- Colar em: Supabase > SQL Editor > New query > Run (idempotente)
--
-- Problema: músicas que vieram do LRCLIB só com a versão
-- sincronizada ficaram com a letra vazia. O palco mostrava as
-- linhas da sync, mas a página da música (Editar) não tinha letra.
-- Isto escreve a letra a partir das linhas da sync (uma linha da
-- sync = uma linha da letra), só nas músicas SEM letra nenhuma.
-- ============================================================

with from_sync as (
  select ls.song_id,
         string_agg(rtrim(coalesce(e.line ->> 'text', '')), E'\n' order by e.ord) as txt
  from public.lyric_syncs ls
  cross join lateral jsonb_array_elements(ls.lines) with ordinality as e(line, ord)
  group by ls.song_id
)
update public.songs s
set lyrics = f.txt,
    original_lyrics = f.txt,
    edited_lyrics = f.txt
from from_sync f
where f.song_id = s.id
  and btrim(f.txt) <> ''
  and coalesce(btrim(s.lyrics), '') = ''
  and coalesce(btrim(s.edited_lyrics), '') = '';

-- Quantas ficaram com letra:
-- select count(*) from public.songs s join public.lyric_syncs l on l.song_id = s.id
--  where coalesce(btrim(s.edited_lyrics), '') <> '';
