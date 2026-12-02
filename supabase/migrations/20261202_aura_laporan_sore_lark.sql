-- 2 Des 2026 (disetujui skp): laporan sore Aura jam 17.00 WIB dikirim ke chat pribadi Lark skp & Gabriella (app_config aura_rekap_penerima).
-- Job 33 sekarang memanggil aura-tugas {"jenis":"sore"} (sebelumnya "rekap" yang hanya membaca tugas resmi).
select cron.alter_job(33, command := $c$ select net.http_post(url := 'https://ovfwbjeotrhkzjaxpuwq.supabase.co/functions/v1/aura-tugas', headers := jsonb_build_object('content-type','application/json','x-kantor-kunci',(select decrypted_secret from vault.decrypted_secrets where name='kantor_olah_secret')), body := '{"jenis":"sore"}'::jsonb, timeout_milliseconds := 150000); $c$);
-- Dipensiunkan: laporan sore lama Gantara (job 22) dan ide konten Dante (job 21 + sapaan pagi ke Bu Gabriella).
select cron.unschedule(22);
select cron.unschedule(21);
update app_config set value = '[]' where key = 'kantor_sapa_penerima';
