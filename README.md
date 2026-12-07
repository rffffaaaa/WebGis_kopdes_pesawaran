# WebGIS Rekomendasi Lokasi Kopdes Merah Putih — Kab. Pesawaran

Peta interaktif titik rekomendasi Koperasi Desa Merah Putih hasil analisis SIG (MCDA).
Data titik disimpan di **Supabase** dan dibaca lewat API, sehingga peta bersifat dinamis:
titik baru dari lapangan langsung tersimpan dan muncul di semua pengunjung (realtime).

**Teknologi:** HTML + JavaScript (tanpa framework) · Leaflet · Leaflet.markercluster · Supabase · Vercel

## Struktur proyek

```
public/                 <- semua yang dipublikasikan ke Vercel
  index.html
  config.js             <- URL + anon key Supabase (di Vercel dibuat otomatis dari env)
  css/style.css
  js/api.js             <- SEMUA pemanggilan API Supabase (read, insert, delete, realtime)
  js/app.js             <- logika peta, filter, statistik, tampilan
  data/                 <- batas kecamatan, zona sesuai, data cadangan (GeoJSON)
supabase/
  schema.sql            <- tabel + aturan keamanan (RLS) + realtime
  titik_kopdes.csv      <- 2.445 titik dari QGIS, siap diimpor
scripts/build.mjs       <- menulis config.js dari environment variables saat deploy
vercel.json
```

## Langkah 1 — Siapkan database Supabase

1. Buat project di <https://supabase.com> (gratis).
2. Buka **SQL Editor → New query**, tempel isi `supabase/schema.sql`, klik **Run**.
3. Buka **Table Editor → titik_kopdes → Insert → Import data from CSV**, pilih `supabase/titik_kopdes.csv`.
   Kolom `id` dan `created_at` biarkan kosong (terisi otomatis).
4. Buka **Project Settings → API** dan catat dua nilai:
   - **Project URL** (`https://xxxx.supabase.co`)
   - **anon / publishable key**

> Jangan pernah memakai `service_role` key di frontend. Anon key aman karena akses dibatasi
> oleh Row Level Security: semua orang boleh membaca; pengunjung hanya boleh menambah/menghapus
> titik berstatus *usulan_web*. Titik hasil analisis SIG tidak bisa diubah atau dihapus lewat web.

## Langkah 2 — Jalankan lokal

Isi `public/config.js`:

```js
window.APP_CONFIG = {
  SUPABASE_URL: "https://xxxx.supabase.co",
  SUPABASE_ANON_KEY: "isi-anon-key-anda",
};
```

Lalu jalankan `npm run dev` dan buka <http://localhost:3000>.
Bila `config.js` masih kosong, situs tampil dalam **mode demo** (data statis, tombol tambah titik nonaktif).

## Langkah 3 — Deploy ke Vercel

1. Push repo ke GitHub (kosongkan nilai asli di `config.js` bila tidak ingin ikut ter-commit).
2. Di <https://vercel.com> pilih **Add New → Project**, impor repo ini.
   Pengaturan build sudah dibaca dari `vercel.json` (Output Directory: `public`).
3. Di **Settings → Environment Variables** tambahkan:

   | Nama | Nilai |
   |---|---|
   | `SUPABASE_URL` | Project URL dari Supabase |
   | `SUPABASE_ANON_KEY` | anon / publishable key |

4. Klik **Deploy**. Setiap `git push` berikutnya otomatis ter-deploy ulang.

## Cara kerja API (untuk laporan / presentasi)

Supabase otomatis membuat REST API dari tabel (PostgREST). `js/api.js` memanggilnya lewat `supabase-js`:

| Fungsi | Operasi | Endpoint setara |
|---|---|---|
| `fetchAllTitik()` | Ambil semua titik (bertahap 1000 baris) | `GET /rest/v1/titik_kopdes?select=...` |
| `addTitik()` | Simpan titik usulan | `POST /rest/v1/titik_kopdes` |
| `deleteTitik(id)` | Hapus titik usulan | `DELETE /rest/v1/titik_kopdes?id=eq.{id}` |
| `subscribeRealtime()` | Peta ikut berubah saat data berubah | WebSocket Realtime |

## Fitur tampilan

- Ringkasan angka: total titik, hasil SIG, usulan lapangan, jumlah kecamatan
- Cari nama/kecamatan, filter kecamatan dan sumber data
- Grafik batang sebaran per kecamatan (klik untuk zoom)
- Titik berdekatan dikelompokkan (cluster) agar peta tidak penuh
- Lapisan zona sangat sesuai, batas kecamatan, pilihan peta dasar (terang / jalan / satelit)
- Tambah titik langsung dari peta, kecamatan terisi otomatis dari koordinat
- Unduh GeoJSON sesuai filter aktif
- Tampil baik di HP (panel samping menjadi menu geser)
