#!/usr/bin/env bash
# Tes aturan poin VT. Wajib lulus sebelum deploy perubahan poin.
# Butuh: psql dan DATABASE_URL (connection string Supabase). Data contoh selalu dibatalkan otomatis.
set -u
out=$(psql "$DATABASE_URL" -v ON_ERROR_STOP=0 -f "$(dirname "$0")/../supabase/tests/poin_vt.sql" 2>&1)
echo "$out" | grep -o "HASIL TES POIN:.*"
echo "$out" | grep -q "HASIL TES POIN: \([0-9]*\)/\1 LULUS$" || { echo "TES GAGAL"; exit 1; }
