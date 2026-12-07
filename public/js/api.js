/**
 * api.js — semua komunikasi dengan database Supabase ada di file ini.
 * app.js hanya memanggil fungsi-fungsi di bawah, tidak pernah menyentuh Supabase langsung.
 *
 * Tabel   : public.titik_kopdes   (lihat supabase/schema.sql)
 * Endpoint: {SUPABASE_URL}/rest/v1/titik_kopdes   (dibuat otomatis oleh Supabase / PostgREST)
 */

const cfg = window.APP_CONFIG || {};

/** true bila URL dan key Supabase sudah diisi (lewat config.js / env Vercel). */
export const isConfigured = Boolean(
  cfg.SUPABASE_URL &&
    cfg.SUPABASE_ANON_KEY &&
    window.supabase &&
    !/YOUR[-_]/i.test(cfg.SUPABASE_URL + cfg.SUPABASE_ANON_KEY)
);

const client = isConfigured
  ? window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
      auth: { persistSession: false },
    })
  : null;

const TABLE = 'titik_kopdes';
const COLUMNS = 'id,fid,nama,kecamatan,status,sumber,catatan,lat,lng,created_at';
const PAGE_SIZE = 1000; // batas default Supabase per request

/** Pastikan tipe data konsisten (lat/lng selalu number). */
function normalize(row) {
  return { ...row, lat: Number(row.lat), lng: Number(row.lng) };
}

/**
 * READ — ambil SEMUA titik. Supabase membatasi 1000 baris per request,
 * jadi diambil bertahap dengan .range() sampai habis.
 */
export async function fetchAllTitik() {
  if (!client) return fetchFallback();

  const all = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await client
      .from(TABLE)
      .select(COLUMNS)
      .order('id', { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    all.push(...data.map(normalize));
    if (data.length < PAGE_SIZE) break;
  }
  return all;
}

/** Data cadangan (statis) — dipakai saat Supabase belum dikonfigurasi atau gagal diakses. */
export async function fetchFallback() {
  const res = await fetch('data/titik_fallback.geojson');
  if (!res.ok) throw new Error('Data cadangan tidak ditemukan');
  const gj = await res.json();
  return gj.features.map((f) =>
    normalize({
      id: f.properties.fid,
      ...f.properties,
      lat: f.geometry.coordinates[1],
      lng: f.geometry.coordinates[0],
    })
  );
}

/** CREATE — simpan titik usulan baru dari peta. RLS hanya mengizinkan sumber = 'usulan_web'. */
export async function addTitik({ nama, kecamatan, status, catatan, lat, lng }) {
  if (!client) throw new Error('Supabase belum dikonfigurasi (mode demo).');
  const { data, error } = await client
    .from(TABLE)
    .insert({
      nama,
      kecamatan: kecamatan || null,
      status,
      catatan: catatan || null,
      lat: Number(lat.toFixed(6)),
      lng: Number(lng.toFixed(6)),
      sumber: 'usulan_web',
    })
    .select(COLUMNS)
    .single();
  if (error) throw error;
  return normalize(data);
}

/** DELETE — hapus titik usulan. Titik hasil analisis SIG dilindungi oleh RLS. */
export async function deleteTitik(id) {
  if (!client) throw new Error('Supabase belum dikonfigurasi (mode demo).');
  const { data, error } = await client.from(TABLE).delete().eq('id', id).select('id');
  if (error) throw error;
  // RLS yang menolak tidak menghasilkan error, hanya 0 baris terhapus
  if (!data || data.length === 0) throw new Error('Titik ini tidak boleh dihapus.');
}

/**
 * REALTIME — dengarkan perubahan tabel agar peta langsung ikut berubah
 * ketika orang lain menambah / menghapus titik. Mengembalikan fungsi untuk berhenti.
 */
export function subscribeRealtime({ onInsert, onDelete, onStatus }) {
  if (!client) return () => {};
  const channel = client
    .channel('titik_kopdes_changes')
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: TABLE }, (p) =>
      onInsert?.(normalize(p.new))
    )
    .on('postgres_changes', { event: 'DELETE', schema: 'public', table: TABLE }, (p) =>
      onDelete?.(p.old)
    )
    .subscribe((status) => onStatus?.(status));
  return () => client.removeChannel(channel);
}
