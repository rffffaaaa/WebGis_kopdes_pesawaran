-- =====================================================================
-- WebGIS Kopdes Merah Putih - Kab. Pesawaran
-- Jalankan di Supabase: SQL Editor -> New query -> paste -> Run
-- =====================================================================

-- 1. Tabel titik rekomendasi -------------------------------------------
create table if not exists public.titik_kopdes (
  id          bigint generated always as identity primary key,
  fid         integer unique,                       -- id asli dari QGIS (null untuk titik usulan web)
  nama        text not null default 'Titik Rekomendasi Kopdes'
              check (char_length(nama) between 1 and 100),
  kecamatan   text check (char_length(kecamatan) <= 60),
  status      text not null default 'Sangat Sesuai'
              check (status in ('Sangat Sesuai', 'Perlu Verifikasi Lahan')),
  sumber      text not null default 'analisis_sig'
              check (sumber in ('analisis_sig', 'usulan_web')),
  catatan     text check (char_length(catatan) <= 300),
  lat         double precision not null check (lat between -6.5 and -4.5),
  lng         double precision not null check (lng between 104.5 and 106.0),
  created_at  timestamptz not null default now()
);

create index if not exists titik_kopdes_kecamatan_idx on public.titik_kopdes (kecamatan);
create index if not exists titik_kopdes_sumber_idx    on public.titik_kopdes (sumber);

-- 2. Row Level Security ------------------------------------------------
alter table public.titik_kopdes enable row level security;

-- Semua orang (anon) boleh MELIHAT data
drop policy if exists "baca publik" on public.titik_kopdes;
create policy "baca publik"
  on public.titik_kopdes for select
  to anon, authenticated
  using (true);

-- Pengunjung hanya boleh MENAMBAH titik usulan (bukan titik hasil analisis SIG)
drop policy if exists "tambah usulan" on public.titik_kopdes;
create policy "tambah usulan"
  on public.titik_kopdes for insert
  to anon, authenticated
  with check (sumber = 'usulan_web' and fid is null);

-- Pengunjung hanya boleh MENGHAPUS titik usulan (titik analisis SIG terlindungi)
drop policy if exists "hapus usulan" on public.titik_kopdes;
create policy "hapus usulan"
  on public.titik_kopdes for delete
  to anon, authenticated
  using (sumber = 'usulan_web');

-- Tidak ada policy UPDATE -> data tidak bisa diubah lewat API publik.

-- 3. Hak akses tabel untuk role API -------------------------------------
grant usage on schema public to anon, authenticated;
grant select, insert, delete on public.titik_kopdes to anon, authenticated;

-- 4. Aktifkan Realtime (peta ikut update tanpa refresh) -----------------
do $$
begin
  alter publication supabase_realtime add table public.titik_kopdes;
exception when duplicate_object then null;
end $$;

-- Agar event DELETE membawa id baris
alter table public.titik_kopdes replica identity full;
