-- Menu Event ditutup sementara sampai semua tim masuk (keputusan skp 19 Des 2026).
-- Buka lagi: update app_config set value = 'on' where key = 'event_buka';
insert into app_config(key, value) values ('event_buka', 'off') on conflict (key) do update set value = 'off';

create or replace function public.internal_hk_simpan(p_brand text, p jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
begin
  if not public.is_internal() then raise exception 'Hanya internal'; end if;
  if coalesce(public.hk_cfg('event_buka'), 'off') <> 'on' then raise exception 'HK_INVALID: Menu Event masih ditutup.'; end if;
  return public._hk_simpan(p_brand, p, true);
end $$;

create or replace function public.internal_hk_atur_poin(p_id uuid, p_kali int)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_internal() then raise exception 'Hanya internal'; end if;
  if coalesce(public.hk_cfg('event_buka'), 'off') <> 'on' then raise exception 'HK_INVALID: Menu Event masih ditutup.'; end if;
  if p_kali not in (1, 2) then raise exception 'HK_INVALID: Pilihan poin tidak valid.'; end if;
  update hk_campaign set poin_kali = p_kali, updated_at = now() where id = p_id and status in ('menunggu','tayang','ditolak');
  if not found then raise exception 'HK_INVALID: Event ini sudah selesai, poinnya tidak bisa diubah.'; end if;
end $$;
