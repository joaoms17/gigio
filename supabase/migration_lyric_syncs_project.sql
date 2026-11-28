-- ============================================================
-- GIGIO — Sincronizações visíveis a todo o projeto
-- Colar em: Supabase > SQL Editor > New query > Run (idempotente)
--
-- Problema: lyric_syncs só deixava ler/gravar a quem CRIOU a música
-- (songs.owner_id). Num projeto, os outros membros viam a música com
-- "SYNC" mas o palco dizia "Sync indisponível" (a leitura vinha vazia).
-- Agora segue as mesmas regras das músicas:
--   ler    → dono ou qualquer membro do projeto da música
--   gravar → dono ou owner/admin/editor do projeto
-- ============================================================

drop policy if exists "lyric_syncs_select" on public.lyric_syncs;
create policy "lyric_syncs_select" on public.lyric_syncs for select
  using (exists (
    select 1 from public.songs s
    where s.id = lyric_syncs.song_id
      and (
        s.owner_id = auth.uid()
        or (s.project_id is not null and exists (
          select 1 from public.band_members m
          where m.band_id = s.project_id and m.user_id = auth.uid()
        ))
      )
  ));

drop policy if exists "lyric_syncs_upsert" on public.lyric_syncs;
create policy "lyric_syncs_upsert" on public.lyric_syncs for all
  using (exists (
    select 1 from public.songs s
    where s.id = lyric_syncs.song_id
      and (
        s.owner_id = auth.uid()
        or (s.project_id is not null and exists (
          select 1 from public.band_members m
          where m.band_id = s.project_id and m.user_id = auth.uid()
            and m.role in ('owner', 'admin', 'editor')
        ))
      )
  ))
  with check (exists (
    select 1 from public.songs s
    where s.id = lyric_syncs.song_id
      and (
        s.owner_id = auth.uid()
        or (s.project_id is not null and exists (
          select 1 from public.band_members m
          where m.band_id = s.project_id and m.user_id = auth.uid()
            and m.role in ('owner', 'admin', 'editor')
        ))
      )
  ));

notify pgrst, 'reload schema';
