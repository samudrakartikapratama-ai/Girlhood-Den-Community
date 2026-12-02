-- Catat token dari cache (murah) dan token yang ditulis ke cache, supaya biaya Aura bisa diukur
alter table public.kantor_chat add column if not exists cache_baca int, add column if not exists cache_tulis int;
