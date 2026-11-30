-- tap_orders diisi sync terus-menerus; tanpa vacuum sering, index-only scan jatuh ke heap dan kantor_progres() lewat batas 8 detik Aura.
alter table public.tap_orders set (autovacuum_vacuum_scale_factor = 0.02, autovacuum_vacuum_insert_scale_factor = 0.02, autovacuum_analyze_scale_factor = 0.02);
