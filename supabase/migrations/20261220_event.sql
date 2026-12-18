-- Event = Harta Karun yang diperluas (keputusan skp 18 Des 2026: "anggap saja project event").
-- Tambahan: harga normal + harga event per produk, ketentuan, poin dobel untuk peserta,
-- BD/internal bisa membuat event atas nama brand, dan kalender event untuk Aura.

alter table public.hk_campaign
  add column if not exists ketentuan text,
  add column if not exists poin_kali smallint not null default 1;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'hk_campaign_poin_kali_check') then
    alter table public.hk_campaign add constraint hk_campaign_poin_kali_check check (poin_kali in (1, 2)); end if;
  if not exists (select 1 from pg_constraint where conname = 'hk_campaign_ketentuan_check') then
    alter table public.hk_campaign add constraint hk_campaign_ketentuan_check check (ketentuan is null or length(ketentuan) <= 800); end if;
end $$;

alter table public.hk_produk
  add column if not exists harga_normal numeric,
  add column if not exists harga_event numeric;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'hk_produk_harga_check') then
    alter table public.hk_produk add constraint hk_produk_harga_check
      check (harga_event is null or (harga_event > 0 and (harga_normal is null or harga_event < harga_normal))); end if;
end $$;

-- Bonus poin event yang sudah dibagikan, supaya penetapan ulang tidak membuat poin dobel.
create table if not exists public.hk_bonus_poin (
  campaign_id uuid not null references public.hk_campaign(id) on delete cascade,
  member_id text not null references public.members(id) on delete cascade,
  poin int not null default 0,
  updated_at timestamptz not null default now(),
  primary key (campaign_id, member_id)
);
alter table public.hk_bonus_poin enable row level security;
grant select, insert, update, delete on public.hk_bonus_poin to service_role;

-- Inti simpan, dipakai brand dan internal.
create or replace function public._hk_simpan(v_brand text, p jsonb, v_internal boolean)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid := nullif(p->>'id','')::uuid; v_mulai date := (p->>'mulai')::date; v_selesai date := (p->>'selesai')::date;
  v_produk text[]; v_max_p int := coalesce(public.hk_cfg('hk_max_produk'),'3')::int; v_max_a int := coalesce(public.hk_cfg('hk_max_aktif'),'2')::int;
  v_n int; v_bentrok text; lv jsonb; v_nama_brand text; v_ket text := nullif(trim(coalesce(p->>'ketentuan','')), '');
  v_kali smallint; k text; h jsonb; v_normal numeric; v_event numeric;
begin
  if v_brand is null then raise exception 'HK_INVALID: Sesi brand tidak valid.'; end if;
  if not exists (select 1 from brands where id = v_brand and not coalesce(is_frozen,false)) then raise exception 'HK_INVALID: Brand tidak ditemukan atau sedang dibekukan.'; end if;
  select array_agg(distinct x) into v_produk from jsonb_array_elements_text(coalesce(p->'produk','[]')) x;
  if coalesce(array_length(v_produk,1),0) = 0 then raise exception 'HK_INVALID: Pilih minimal 1 produk.'; end if;
  if array_length(v_produk,1) > v_max_p then raise exception 'HK_INVALID: Maksimal % produk per event.', v_max_p; end if;
  if (select count(*) from brand_products where id = any(v_produk) and brand_id = v_brand and not coalesce(is_frozen,false)) <> array_length(v_produk,1) then
    raise exception 'HK_INVALID: Ada produk yang bukan milik brand ini atau sedang dibekukan.'; end if;
  if v_mulai is null or v_selesai is null or v_selesai < v_mulai then raise exception 'HK_INVALID: Periode tidak valid.'; end if;
  if v_selesai - v_mulai > 30 then raise exception 'HK_INVALID: Periode maksimal 31 hari.'; end if;
  if v_mulai < (now() at time zone 'Asia/Jakarta')::date then raise exception 'HK_INVALID: Tanggal mulai tidak boleh di masa lalu.'; end if;
  if coalesce(p->>'jalur','') not in ('video','live','keduanya') then raise exception 'HK_INVALID: Pilih lewat Video, Live, atau dua-duanya.'; end if;
  if coalesce(p->>'mode','') not in ('per_creator','gabungan') then raise exception 'HK_INVALID: Pilih target per creator atau gabungan.'; end if;
  if jsonb_typeof(p->'level') <> 'array' or jsonb_array_length(p->'level') = 0 then raise exception 'HK_INVALID: Isi minimal 1 target hadiah.'; end if;
  if jsonb_array_length(p->'level') > 5 then raise exception 'HK_INVALID: Maksimal 5 tingkat hadiah.'; end if;
  for lv in select * from jsonb_array_elements(p->'level') loop
    if coalesce((lv->>'target')::bigint,0) <= 0 or length(trim(coalesce(lv->>'hadiah',''))) < 2 or coalesce((lv->>'kuota')::int,0) <= 0 then
      raise exception 'HK_INVALID: Setiap tingkat wajib punya target GMV, hadiah, dan kuota pemenang.'; end if;
  end loop;
  if length(coalesce(v_ket,'')) > 800 then raise exception 'HK_INVALID: Ketentuan maksimal 800 huruf.'; end if;
  if jsonb_typeof(coalesce(p->'harga','{}')) <> 'object' then raise exception 'HK_INVALID: Format harga tidak valid.'; end if;
  for k, h in select * from jsonb_each(coalesce(p->'harga','{}')) loop
    v_normal := nullif(h->>'normal','')::numeric; v_event := nullif(h->>'event','')::numeric;
    if v_event is not null and (v_event <= 0 or (v_normal is not null and v_event >= v_normal)) then
      raise exception 'HK_INVALID: Harga event harus lebih murah dari harga normal.'; end if;
  end loop;
  if v_id is not null and not exists (select 1 from hk_campaign where id = v_id and brand_id = v_brand and status in ('menunggu','ditolak')) then
    raise exception 'HK_INVALID: Event ini sudah tayang dan terkunci.'; end if;
  select count(*) into v_n from hk_campaign where brand_id = v_brand and status in ('menunggu','tayang') and periode_selesai >= (now() at time zone 'Asia/Jakarta')::date and id is distinct from v_id;
  if v_n >= v_max_a then raise exception 'HK_INVALID: Maksimal % event aktif bersamaan per brand. Tunggu salah satu selesai dulu.', v_max_a; end if;
  select string_agg(distinct bp.nama_produk, ', ') into v_bentrok
  from hk_produk hp join hk_campaign c on c.id = hp.campaign_id join brand_products bp on bp.id = hp.brand_product_id
  where hp.brand_product_id = any(v_produk) and c.status in ('menunggu','tayang') and c.id is distinct from v_id
    and c.periode_mulai <= v_selesai and v_mulai <= c.periode_selesai;
  if v_bentrok is not null then raise exception 'HK_INVALID: Produk ini sudah ikut event lain di periode yang sama: %', v_bentrok; end if;
  -- poin dobel hanya bisa diatur internal
  v_kali := case when v_internal and (p->>'poin_kali') = '2' then 2 else 1 end;

  if v_id is null then
    insert into hk_campaign(brand_id, nama, periode_mulai, periode_selesai, khusus_payday, jalur, mode_target, tier_min, benefit, ketentuan, poin_kali)
    values (v_brand, trim(p->>'nama'), v_mulai, v_selesai, coalesce((p->>'payday')::boolean,false), p->>'jalur', p->>'mode',
      null::text, coalesce(array(select jsonb_array_elements_text(coalesce(p->'benefit','[]'))), '{}'), v_ket, v_kali)
    returning id into v_id;
  else
    update hk_campaign set nama = trim(p->>'nama'), periode_mulai = v_mulai, periode_selesai = v_selesai, khusus_payday = coalesce((p->>'payday')::boolean,false),
      jalur = p->>'jalur', mode_target = p->>'mode', tier_min = null::text,
      benefit = coalesce(array(select jsonb_array_elements_text(coalesce(p->'benefit','[]'))), '{}'), ketentuan = v_ket,
      poin_kali = case when v_internal then v_kali else poin_kali end,
      status = 'menunggu', catatan_ae = null, diputus_oleh = null, diputus_at = null, updated_at = now()
    where id = v_id;
    delete from hk_produk where campaign_id = v_id;
    delete from hk_level where campaign_id = v_id;
  end if;
  insert into hk_produk(campaign_id, brand_product_id, harga_normal, harga_event)
  select v_id, x, nullif(p->'harga'->x->>'normal','')::numeric, nullif(p->'harga'->x->>'event','')::numeric from unnest(v_produk) x;
  insert into hk_level(campaign_id, target_gmv, hadiah, kuota)
  select v_id, (x->>'target')::bigint, trim(x->>'hadiah'), (x->>'kuota')::int from jsonb_array_elements(p->'level') x;
  select nama_brand into v_nama_brand from brands where id = v_brand;
  insert into notifications(kategori, brand_id, detail_text, audience)
  values ('harta_karun', v_brand, case when v_internal then 'Event baru untuk ' || v_nama_brand || ': "' || trim(p->>'nama') || '" dibuat tim kami dan menunggu persetujuan.'
                                 else 'Event baru dari ' || v_nama_brand || ': "' || trim(p->>'nama') || '" menunggu persetujuan AE.' end,
          case when v_internal then array['brand','internal'] else array['internal'] end);
  return v_id;
end $$;
revoke all on function public._hk_simpan(text, jsonb, boolean) from public, anon, authenticated;

create or replace function public.brand_hk_simpan(p jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
begin
  return public._hk_simpan(public.my_brand_id(), p, false);
end $$;

create or replace function public.internal_hk_simpan(p_brand text, p jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
begin
  if not public.is_internal() then raise exception 'Hanya internal'; end if;
  return public._hk_simpan(p_brand, p, true);
end $$;
revoke all on function public.internal_hk_simpan(text, jsonb) from public, anon;
grant execute on function public.internal_hk_simpan(text, jsonb) to authenticated;

-- Internal menyalakan/mematikan poin dobel (juga untuk event yang dibuat brand). Terkunci setelah pemenang ditetapkan.
create or replace function public.internal_hk_atur_poin(p_id uuid, p_kali int)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_internal() then raise exception 'Hanya internal'; end if;
  if p_kali not in (1, 2) then raise exception 'HK_INVALID: Pilihan poin tidak valid.'; end if;
  update hk_campaign set poin_kali = p_kali, updated_at = now() where id = p_id and status in ('menunggu','tayang','ditolak');
  if not found then raise exception 'HK_INVALID: Event ini sudah selesai, poinnya tidak bisa diubah.'; end if;
end $$;
revoke all on function public.internal_hk_atur_poin(uuid, int) from public, anon;
grant execute on function public.internal_hk_atur_poin(uuid, int) to authenticated;

-- Ringkasan: tambah ketentuan, poin_kali, harga normal/event.
create or replace function public.hk_ringkas(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare c record; r jsonb;
begin
  if not public.hk_boleh_lihat(p_id) then raise exception 'HK_TIDAK_BOLEH'; end if;
  select hk.*, b.nama_brand into c from hk_campaign hk join brands b on b.id = hk.brand_id where hk.id = p_id;
  r := jsonb_build_object(
    'id', c.id, 'nama', c.nama, 'brand', c.nama_brand, 'brand_id', c.brand_id,
    'mulai', c.periode_mulai, 'selesai', c.periode_selesai, 'payday', c.khusus_payday, 'jalur', c.jalur,
    'mode', c.mode_target, 'tier_min', c.tier_min, 'benefit', to_jsonb(c.benefit), 'status', c.status,
    'ketentuan', c.ketentuan, 'poin_kali', c.poin_kali,
    'catatan_ae', c.catatan_ae, 'data_final', public.hk_data_final(c.id), 'data_sampai', public.hk_data_sampai(c.id), 'pemenang_at', c.pemenang_at, 'created_at', c.created_at,
    'produk', (select coalesce(jsonb_agg(jsonb_build_object('id', bp.id, 'nama', bp.nama_produk, 'foto', bp.foto_urls->>0,
                 'komisi', bp.komisi_percent, 'harga', bp.harga, 'harga_normal', coalesce(p.harga_normal, bp.harga), 'harga_event', p.harga_event,
                 'link', bp.link_affiliate, 'pid', coalesce(p.tiktok_product_id, bp.tiktok_product_id), 'sample_saya', public.hk_status_sample(public.my_member_id(), bp.id)) order by bp.nama_produk), '[]')
               from hk_produk p join brand_products bp on bp.id = p.brand_product_id where p.campaign_id = c.id),
    'level', (select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'target', l.target_gmv, 'hadiah', l.hadiah, 'kuota', l.kuota) order by l.target_gmv), '[]')
              from hk_level l where l.campaign_id = c.id),
    'peserta', (select count(*) from hk_peserta hp where hp.campaign_id = c.id),
    'total_gmv', (select coalesce(sum(g.gmv), 0) from public.hk_gmv(c.id) g),
    'total_gmv_peserta', (select coalesce(sum(g.gmv), 0) from public.hk_gmv(c.id) g where exists (select 1 from hk_peserta hp where hp.campaign_id = c.id and hp.member_id = g.member_id)),
    'saya_ikut', exists (select 1 from hk_peserta hp where hp.campaign_id = c.id and hp.member_id = public.my_member_id()),
    'gmv_saya', (select g.gmv from public.hk_gmv(c.id) g where g.member_id = public.my_member_id()),
    'pemenang', (select coalesce(jsonb_agg(jsonb_build_object('member_id', w.member_id, 'nama', m.nama, 'foto', m.foto_selfie_url, 'tier', m.tier,
                   'gmv', w.gmv, 'hadiah', l.hadiah, 'status', w.status_kirim) order by w.gmv desc), '[]')
                 from hk_pemenang w join members m on m.id = w.member_id join hk_level l on l.id = w.level_id where w.campaign_id = c.id)
  );
  return r;
end $$;

-- Penetapan pemenang + bonus poin event (poin dobel = poin penjualan biasa diberikan sekali lagi untuk GMV event).
create or replace function public.internal_hk_tetapkan_pemenang(p_id uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare c record; r record; l record; v_n int := 0; v_total bigint; sisa jsonb := '{}'; v_lama int; v_baru int;
begin
  if not public.is_internal() then raise exception 'Hanya internal'; end if;
  select * into c from hk_campaign where id = p_id;
  if c.id is null or c.status not in ('tayang','selesai') then raise exception 'HK_INVALID: Event belum tayang.'; end if;
  if c.periode_selesai >= (now() at time zone 'Asia/Jakarta')::date then raise exception 'HK_INVALID: Periode belum selesai.'; end if;
  if not public.hk_data_final(p_id) then
    raise exception 'HK_INVALID: Upload dulu file TAP khusus periode % – % di Upload GMV (mode Harta Karun, tanggal sampai akhir periode), supaya angka pemenang tepat.', to_char(c.periode_mulai,'DD Mon'), to_char(c.periode_selesai,'DD Mon YYYY');
  end if;
  delete from hk_pemenang where campaign_id = p_id;
  for l in select * from hk_level where campaign_id = p_id loop sisa := sisa || jsonb_build_object(l.id::text, l.kuota); end loop;
  if c.mode_target = 'per_creator' then
    for r in select g.member_id, g.gmv from public.hk_gmv(p_id) g
             join hk_peserta hp on hp.campaign_id = p_id and hp.member_id = g.member_id
             join members m on m.id = g.member_id and not coalesce(m.is_frozen,false)
             where g.gmv > 0 order by g.gmv desc loop
      for l in select * from hk_level where campaign_id = p_id and target_gmv <= r.gmv order by target_gmv desc loop
        if (sisa->>l.id::text)::int > 0 then
          insert into hk_pemenang(campaign_id, member_id, level_id, gmv) values (p_id, r.member_id, l.id, r.gmv);
          sisa := sisa || jsonb_build_object(l.id::text, (sisa->>l.id::text)::int - 1);
          v_n := v_n + 1; exit;
        end if;
      end loop;
    end loop;
  else
    select coalesce(sum(g.gmv),0) into v_total from public.hk_gmv(p_id) g join hk_peserta hp on hp.campaign_id = p_id and hp.member_id = g.member_id;
    select * into l from hk_level where campaign_id = p_id and target_gmv <= v_total order by target_gmv desc limit 1;
    if l.id is not null then
      insert into hk_pemenang(campaign_id, member_id, level_id, gmv)
      select p_id, g.member_id, l.id, g.gmv from public.hk_gmv(p_id) g
      join hk_peserta hp on hp.campaign_id = p_id and hp.member_id = g.member_id
      join members m on m.id = g.member_id and not coalesce(m.is_frozen,false)
      where g.gmv > 0 order by g.gmv desc limit l.kuota;
      get diagnostics v_n = row_count;
    end if;
  end if;

  -- bonus poin event untuk semua peserta yang menjual (bukan hanya pemenang); selisih saja kalau ditetapkan ulang
  for r in select hp.member_id, coalesce(g.gmv, 0) gmv from hk_peserta hp
           join members m on m.id = hp.member_id and not coalesce(m.is_frozen,false)
           left join public.hk_gmv(p_id) g on g.member_id = hp.member_id
           where hp.campaign_id = p_id loop
    v_baru := case when c.poin_kali > 1 then floor(r.gmv / 100000.0)::int * (c.poin_kali - 1) else 0 end;
    select poin into v_lama from hk_bonus_poin where campaign_id = p_id and member_id = r.member_id;
    v_lama := coalesce(v_lama, 0);
    if v_baru <> v_lama then
      insert into points_ledger(member_id, kategori, poin, deskripsi)
      values (r.member_id, 'event_bonus', v_baru - v_lama,
              case when v_lama = 0 then 'Bonus poin event "' else 'Koreksi bonus poin event "' end || c.nama || '" (GMV Rp' || to_char(r.gmv, 'FM999G999G999G999') || ')');
      if v_baru > v_lama then
        insert into notifications(kategori, member_id, detail_text)
        values ('poin', r.member_id, '+' || (v_baru - v_lama) || ' bonus poin dari event "' || c.nama || '". Makasih sudah ikut!');
      end if;
      insert into hk_bonus_poin(campaign_id, member_id, poin) values (p_id, r.member_id, v_baru)
      on conflict (campaign_id, member_id) do update set poin = excluded.poin, updated_at = now();
    end if;
  end loop;

  update hk_campaign set status = 'selesai', pemenang_at = now(), updated_at = now() where id = p_id;
  insert into notifications(kategori, brand_id, detail_text, audience)
  values ('status', c.brand_id, 'Pemenang event "' || c.nama || '" sudah ditetapkan: ' || v_n || ' creator.', array['brand','internal']);
  return v_n;
end $$;

-- Kalender event untuk Aura (BD memantau, Aura yang mengingatkan).
create or replace function public.aura_kalender_event()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare hari date := (now() at time zone 'Asia/Jakarta')::date;
begin
  perform public.aura_wajib(false);
  return coalesce((select jsonb_agg(x order by x.urut, x.mulai) from (
    select c.id, c.nama, b.nama_brand brand, c.periode_mulai mulai, c.periode_selesai selesai, c.status, c.poin_kali,
      (select count(*) from hk_peserta p where p.campaign_id = c.id) peserta,
      (select count(*) from sample_requests s where s.hk_campaign_id = c.id) sampel,
      (select count(*) from sample_requests s where s.hk_campaign_id = c.id and s.status = 'requested') sampel_menunggu,
      (select count(*) from hk_produk hp where hp.campaign_id = c.id and hp.harga_event is not null) produk_harga_event,
      c.periode_mulai - hari sisa_hari,
      case
        when c.status = 'menunggu' and c.periode_selesai < hari then 'Lewat tanggal tanpa disetujui: tolak supaya rapi'
        when c.status = 'menunggu' then 'Menunggu persetujuan AE'
        when c.status = 'tayang' and c.periode_selesai < hari then 'Selesai: upload GMV TAP lalu tetapkan pemenang'
        when c.status = 'tayang' and c.periode_mulai <= hari then 'Sedang berjalan'
        when c.periode_mulai - hari <= 3 then 'H-3: pastikan sampel terkirim dan peserta sudah posting'
        when c.periode_mulai - hari <= 7 then 'H-7: dorong creator ikut dan minta sampel'
        when c.periode_mulai - hari <= 14 then 'H-14: umumkan ke creator'
        else 'Terjadwal'
      end langkah,
      case when c.status = 'menunggu' then 0 when c.status = 'tayang' and c.periode_selesai < hari then 1 when c.periode_mulai <= hari then 3 else 2 end urut
    from hk_campaign c join brands b on b.id = c.brand_id
    where c.status in ('menunggu','tayang') and (c.periode_selesai >= hari - 60)
  ) x), '[]'::jsonb);
end $$;
revoke all on function public.aura_kalender_event() from public, anon;
grant execute on function public.aura_kalender_event() to authenticated;

-- Palette pasar: brand/produk yang sudah dibekukan (mis. Maybelline, Scarlett) ditandai "putus" (dibekukan di website), bukan "gabung".
create or replace function public.palette_pasar()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public.aura_wajib();
  return coalesce((select jsonb_agg(x order by x.peringkat) from (
    with g as materialized (select o.product_id, sum(o.gmv) gmv from tap_orders o
             where o.dibuat_at >= now() - interval '30 days' and o.fully_return is distinct from 'Yes'
               and o.product_id in (select product_id from kalo_produk) group by 1),
    pernah as materialized (select distinct o.product_id from tap_orders o where o.product_id in (select product_id from kalo_produk))
    select k.product_id, k.nama, k.seller_name, k.kategori, k.sub_kategori, k.revenue, k.growth, k.komisi, k.harga,
           k.rilis_baru, k.peringkat,
           case when coalesce(b.is_frozen, false) or coalesce(bp.is_frozen, false) then 'putus'
                when coalesce(g.gmv, 0) > 0 then 'laku'
                when bp.id is not null or pr.product_id is not null then 'gabung'
                else 'belum' end status,
           coalesce(g.gmv, 0) gmv_kita30,
           b.nama_brand brand_kita
    from kalo_produk k
    left join g on g.product_id = k.product_id
    left join pernah pr on pr.product_id = k.product_id
    left join lateral (select bp.id, bp.brand_id, bp.is_frozen from brand_products bp where bp.tiktok_product_id = k.product_id
                       order by bp.is_frozen nulls first limit 1) bp on true
    left join brands b on b.id = bp.brand_id
  ) x), '[]'::jsonb);
end $$;

-- Fungsi Harta Karun/Event hanya untuk pengguna yang sudah masuk (brand, creator, internal), bukan anon.
revoke execute on function public.brand_hk_simpan(jsonb) from anon, public;
revoke execute on function public.hk_ringkas(uuid) from anon, public;
revoke execute on function public.internal_hk_tetapkan_pemenang(uuid) from anon, public;
grant execute on function public.brand_hk_simpan(jsonb) to authenticated;
grant execute on function public.hk_ringkas(uuid) to authenticated;
grant execute on function public.internal_hk_tetapkan_pemenang(uuid) to authenticated;
