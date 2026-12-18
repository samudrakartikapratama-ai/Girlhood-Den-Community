-- Pengingat di Aura (pengganti Lark): banner setor tugas 16.30 untuk staf, peringatan saldo Kalodata untuk pimpinan.
create or replace function public.aura_pengingat()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare sid uuid := public.aura_wajib(); hari date := (now() at time zone 'Asia/Jakarta')::date;
  pimpinan boolean := public.kantor_peran() in ('ceo','coo'); saldo numeric; total int; setor int;
begin
  select count(*), count(*) filter (where dilapor_at is not null) into total, setor from aura_tugas where staff_id = sid and tanggal = hari;
  if pimpinan then select saldo_sisa into saldo from kalo_tarik_log where saldo_sisa is not null order by dibuat_at desc limit 1; end if;
  return jsonb_build_object('tugas_total', total, 'tugas_setor', setor,
    'jam', to_char(now() at time zone 'Asia/Jakarta', 'HH24:MI'), 'pimpinan', pimpinan,
    'saldo_kalodata', saldo);
end $$;
revoke all on function public.aura_pengingat() from public, anon;
grant execute on function public.aura_pengingat() to authenticated;
