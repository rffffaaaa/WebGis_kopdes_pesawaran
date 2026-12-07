import {
  isConfigured,
  fetchAllTitik,
  fetchFallback,
  addTitik,
  deleteTitik,
  subscribeRealtime,
} from './api.js';

/* =====================================================================
   Helper kecil
   ===================================================================== */
const $ = (sel, root = document) => root.querySelector(sel);
const UNKNOWN = 'Tidak diketahui';
const COLORS = { sig: '#d90429', usulan: '#ffb703' };
const fmt = new Intl.NumberFormat('id-ID');

/** Buat elemen DOM dengan aman. Teks selalu lewat textContent, jadi input pengguna tidak bisa menyisipkan HTML (anti-XSS). */
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid === null || kid === undefined || kid === false) continue;
    n.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return n;
}

function toast(message, type = '') {
  const t = el('div', { class: `toast ${type}`, text: message });
  $('#toasts').append(t);
  setTimeout(() => t.remove(), 3800);
}

/* =====================================================================
   State
   ===================================================================== */
const state = {
  rows: new Map(), // id -> baris dari database
  filter: { q: '', kec: '', sig: true, usulan: true },
  addMode: false,
  boundary: null, // GeoJSON batas kecamatan (untuk deteksi kecamatan otomatis)
  live: false,
};

/* =====================================================================
   Peta
   ===================================================================== */
const map = L.map('map', { zoomControl: false, preferCanvas: true }).setView([-5.42, 105.08], 10);
L.control.zoom({ position: 'bottomright' }).addTo(map);

const basemaps = {
  light: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}', {
    attribution: 'Tiles &copy; Esri', maxZoom: 16,
  }),
  osm: L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '&copy; OpenStreetMap contributors', maxZoom: 19,
  }),
  sat: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
    attribution: 'Tiles &copy; Esri', maxZoom: 19,
  }),
};
let currentBase = basemaps.osm.addTo(map);

// Urutan penambahan = urutan gambar (batas paling bawah, titik paling atas)
const layerBatas = L.layerGroup().addTo(map);
const layerZona = L.layerGroup().addTo(map);
const cluster = L.markerClusterGroup({
  showCoverageOnHover: false,
  maxClusterRadius: 48,
  disableClusteringAtZoom: 15,
  chunkedLoading: true,
  iconCreateFunction(c) {
    const n = c.getChildCount();
    const size = n < 50 ? 'sm' : n < 300 ? 'md' : 'lg';
    return L.divIcon({ html: `<span>${n}</span>`, className: `cl cl-${size}`, iconSize: L.point(40, 40) });
  },
});
const plain = L.layerGroup(); // dipakai bila pengelompokan dimatikan
let titikOn = true;
let clusterOn = true;

function pointsLayer() { return clusterOn ? cluster : plain; }
function syncPointsVisibility() {
  for (const l of [cluster, plain]) if (map.hasLayer(l)) map.removeLayer(l);
  if (titikOn) pointsLayer().addTo(map);
}
syncPointsVisibility();

/* ---------- Lapisan statis: batas kecamatan & zona ---------- */
async function loadBoundary() {
  try {
    const res = await fetch('data/batas_kecamatan.geojson');
    state.boundary = await res.json();
    L.geoJSON(state.boundary, {
      style: { color: '#4f5d55', weight: 1.4, fillColor: '#2d6a4f', fillOpacity: 0.03, dashArray: '4 3' },
      onEachFeature(f, layer) {
        const p = f.properties || {};
        const tip = el('div', {}, p.WADMKC || p.NAMOBJ || 'Kecamatan');
        if (p.Kepadatan) tip.append(el('small', { text: `Kepadatan ${fmt.format(p.Kepadatan)} jiwa/km²` }));
        layer.bindTooltip(tip, { sticky: true, className: 'kec-tip' });
      },
    }).addTo(layerBatas);
  } catch (e) {
    console.warn('Batas kecamatan gagal dimuat', e);
  }
}

async function loadZona() {
  const note = $('#l-zona-state');
  note.textContent = '(memuat…)';
  try {
    const res = await fetch('data/zona_kopdes.geojson');
    const data = await res.json();
    L.geoJSON(data, {
      interactive: false,
      style: { color: '#1b4332', weight: 0.6, fillColor: '#2d6a4f', fillOpacity: 0.5 },
    }).addTo(layerZona);
    restack();
    note.textContent = '';
  } catch (e) {
    note.textContent = '(gagal dimuat)';
  }
}

/** Cari kecamatan dari koordinat (point-in-polygon) untuk mengisi form otomatis. */
function kecamatanAt(lat, lng) {
  if (!state.boundary) return '';
  const inRing = (ring) => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  };
  for (const f of state.boundary.features) {
    const g = f.geometry;
    const polys = g.type === 'MultiPolygon' ? g.coordinates : [g.coordinates];
    if (polys.some((p) => inRing(p[0]) && !p.slice(1).some(inRing))) return f.properties.WADMKC || f.properties.NAMOBJ || '';
  }
  return '';
}

/* =====================================================================
   Marker & popup
   ===================================================================== */
const isUsulan = (r) => r.sumber === 'usulan_web';

function makeMarker(r) {
  const usul = isUsulan(r);
  const m = L.circleMarker([r.lat, r.lng], {
    radius: usul ? 8 : 6,
    fillColor: usul ? COLORS.usulan : COLORS.sig,
    color: usul ? '#7a5400' : '#fff',
    weight: usul ? 2 : 1.5,
    fillOpacity: 0.95,
  });
  m.bindPopup(() => detailPopup(r), { closeButton: true, autoPanPadding: [30, 30] });
  return m;
}

function detailPopup(r) {
  const usul = isUsulan(r);
  const coord = `${r.lat.toFixed(5)}, ${r.lng.toFixed(5)}`;
  const rows = [
    ['Kecamatan', r.kecamatan || UNKNOWN],
    ['Status', r.status],
    ['Koordinat', coord],
  ];
  if (usul && r.created_at) rows.push(['Ditambahkan', new Date(r.created_at).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' })]);
  if (r.catatan) rows.push(['Catatan', r.catatan]);

  const actions = el('div', { class: 'pop-actions' },
    el('a', { class: 'btn btn-primary btn-sm', href: `https://www.google.com/maps?q=${r.lat},${r.lng}`, target: '_blank', rel: 'noopener', text: 'Buka di Google Maps' }),
    el('button', {
      class: 'btn btn-ghost btn-sm', type: 'button', text: 'Salin koordinat',
      onclick: async () => {
        try { await navigator.clipboard.writeText(coord); toast('Koordinat disalin', 'ok'); }
        catch { toast('Tidak bisa menyalin otomatis', 'error'); }
      },
    })
  );
  if (usul) {
    actions.append(el('button', {
      class: 'btn btn-danger btn-sm', type: 'button', text: 'Hapus',
      onclick: () => removePoint(r),
    }));
  }

  return el('div', { class: 'pop' },
    el('div', { class: 'pop-head' },
      el('span', { class: `badge ${usul ? 'badge-usul' : 'badge-sig'}`, text: usul ? 'Usulan lapangan' : 'Hasil analisis SIG' }),
      el('h3', { text: r.nama })
    ),
    el('dl', {}, rows.flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: v })])),
    actions
  );
}

/* =====================================================================
   Filter, render, statistik
   ===================================================================== */
function matchesNonKec(r) {
  const { q, sig, usulan } = state.filter;
  if (isUsulan(r) ? !usulan : !sig) return false;
  const needle = q.trim().toLowerCase();
  return !needle || `${r.nama} ${r.kecamatan || ''}`.toLowerCase().includes(needle);
}
const kecOf = (r) => r.kecamatan || UNKNOWN;

function visibleRows() {
  const { kec } = state.filter;
  return [...state.rows.values()].filter((r) => matchesNonKec(r) && (!kec || kecOf(r) === kec));
}

function render() {
  const rows = visibleRows();
  const markers = rows.map(makeMarker);
  cluster.clearLayers(); plain.clearLayers();
  cluster.addLayers(markers);
  markers.forEach((m) => plain.addLayer(m));
  renderStats(rows);
  renderKecOptions();
  renderBars();
  return rows;
}

function renderStats(visible) {
  const all = [...state.rows.values()];
  $('#st-total').textContent = fmt.format(all.length);
  $('#st-sig').textContent = fmt.format(all.filter((r) => !isUsulan(r)).length);
  $('#st-usul').textContent = fmt.format(all.filter(isUsulan).length);
  $('#st-kec').textContent = new Set(all.map((r) => r.kecamatan).filter(Boolean)).size;
  const f = state.filter;
  const filtered = f.q || f.kec || !f.sig || !f.usulan;
  $('#f-summary').textContent = filtered
    ? `Menampilkan ${fmt.format(visible.length)} dari ${fmt.format(all.length)} titik.`
    : `Menampilkan semua ${fmt.format(all.length)} titik.`;
}

function renderKecOptions() {
  const sel = $('#f-kec');
  const names = [...new Set([...state.rows.values()].map(kecOf))].sort((a, b) => a.localeCompare(b, 'id'));
  const sig = names.join('|');
  if (sel.dataset.sig !== sig) {
    sel.dataset.sig = sig;
    sel.replaceChildren(el('option', { value: '', text: 'Semua kecamatan' }), ...names.map((n) => el('option', { value: n, text: n })));
  }
  sel.value = state.filter.kec;
}

function renderBars() {
  const counts = new Map();
  for (const r of state.rows.values()) {
    if (!matchesNonKec(r)) continue;
    counts.set(kecOf(r), (counts.get(kecOf(r)) || 0) + 1);
  }
  const sorted = [...counts].sort((a, b) => b[1] - a[1]);
  const max = sorted[0]?.[1] || 1;
  $('#bars').replaceChildren(
    ...sorted.map(([name, n]) =>
      el('li', {},
        el('button', {
          class: `bar${state.filter.kec === name ? ' active' : ''}`, type: 'button',
          'aria-pressed': state.filter.kec === name ? 'true' : 'false',
          onclick: () => setKecamatan(state.filter.kec === name ? '' : name),
        },
          el('span', { class: 'bar-name', text: name }),
          el('span', { class: 'bar-count', text: fmt.format(n) }),
          el('span', { class: 'bar-track' }, el('span', { class: 'bar-fill', style: `width:${Math.max(3, (n / max) * 100)}%` }))
        )
      )
    )
  );
}

function fitToVisible(rows) {
  if (!rows.length) return;
  map.fitBounds(L.latLngBounds(rows.map((r) => [r.lat, r.lng])), { padding: [50, 50], maxZoom: 14 });
}

function setKecamatan(name) {
  state.filter.kec = name;
  fitToVisible(render());
}

/* =====================================================================
   Tambah & hapus titik
   ===================================================================== */
function setAddMode(on) {
  if (on && !isConfigured) {
    toast('Mode demo: hubungkan Supabase dulu agar titik bisa disimpan.', 'error');
    return;
  }
  state.addMode = on;
  $('#map').classList.toggle('adding', on);
  $('#add-hint').hidden = !on;
  const btn = $('#btn-add');
  btn.setAttribute('aria-pressed', String(on));
  $('#btn-add-text').textContent = on ? 'Batalkan tambah titik' : 'Tambah titik';
  if (on) { document.body.classList.remove('panel-open'); map.closePopup(); }
}

map.on('click', (e) => {
  if (!state.addMode) return;
  openAddForm(e.latlng);
});

function openAddForm(latlng) {
  const { lat, lng } = latlng;
  const kecNames = [...new Set([...(state.boundary?.features || []).map((f) => f.properties.WADMKC || f.properties.NAMOBJ), ...[...state.rows.values()].map((r) => r.kecamatan)].filter(Boolean))].sort();
  const detected = kecamatanAt(lat, lng);

  const nama = el('input', { type: 'text', maxlength: '100', required: true, placeholder: 'Contoh: Desa Sukamaju', autocomplete: 'off' });
  const kec = el('select', {}, el('option', { value: '', text: '– pilih kecamatan –' }), ...kecNames.map((n) => el('option', { value: n, text: n })));
  kec.value = detected;
  const status = el('select', {},
    el('option', { value: 'Sangat Sesuai', text: 'Sangat Sesuai' }),
    el('option', { value: 'Perlu Verifikasi Lahan', text: 'Perlu Verifikasi Lahan' })
  );
  const catatan = el('textarea', { maxlength: '300', placeholder: 'Opsional, misalnya kondisi lahan atau akses jalan' });
  const save = el('button', { class: 'btn btn-primary', type: 'submit', text: 'Simpan titik' });
  const cancel = el('button', { class: 'btn btn-ghost', type: 'button', text: 'Batal', onclick: () => map.closePopup(popup) });

  const form = el('form', { class: 'pop pop-form' },
    el('div', { class: 'pop-head' }, el('span', { class: 'badge badge-usul', text: 'Titik usulan baru' })),
    el('p', { class: 'coords', text: `${lat.toFixed(5)}, ${lng.toFixed(5)}` }),
    el('label', {}, 'Nama lokasi / desa', nama),
    el('label', {}, 'Kecamatan', kec),
    el('label', {}, 'Status', status),
    el('label', {}, 'Catatan', catatan),
    el('div', { class: 'row' }, save, cancel)
  );
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    save.disabled = true; save.textContent = 'Menyimpan…';
    try {
      const row = await addTitik({ nama: nama.value.trim(), kecamatan: kec.value, status: status.value, catatan: catatan.value.trim(), lat, lng });
      state.rows.set(row.id, row);
      render();
      map.closePopup(popup);
      setAddMode(false);
      toast('Titik tersimpan ke database', 'ok');
    } catch (err) {
      console.error(err);
      toast(`Gagal menyimpan: ${err.message || err}`, 'error');
      save.disabled = false; save.textContent = 'Simpan titik';
    }
  });

  const popup = L.popup({ closeOnClick: false, autoPanPadding: [30, 30] }).setLatLng(latlng).setContent(form).openOn(map);
  setTimeout(() => nama.focus(), 50);
}

async function removePoint(r) {
  if (!confirm(`Hapus titik “${r.nama}” dari database?`)) return;
  try {
    await deleteTitik(r.id);
    state.rows.delete(r.id);
    render();
    map.closePopup();
    toast('Titik dihapus', 'ok');
  } catch (err) {
    toast(`Gagal menghapus: ${err.message || err}`, 'error');
  }
}

/* =====================================================================
   Export GeoJSON (sesuai filter yang aktif)
   ===================================================================== */
function exportGeoJSON() {
  const rows = visibleRows();
  if (!rows.length) { toast('Tidak ada titik untuk diunduh', 'error'); return; }
  const gj = {
    type: 'FeatureCollection',
    features: rows.map((r) => ({
      type: 'Feature',
      properties: { id: r.id, fid: r.fid, nama: r.nama, kecamatan: r.kecamatan, status: r.status, sumber: r.sumber, catatan: r.catatan },
      geometry: { type: 'Point', coordinates: [r.lng, r.lat] },
    })),
  };
  const url = URL.createObjectURL(new Blob([JSON.stringify(gj, null, 2)], { type: 'application/geo+json' }));
  const a = el('a', { href: url, download: `titik_kopdes_pesawaran_${new Date().toISOString().slice(0, 10)}.geojson` });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast(`${fmt.format(rows.length)} titik diunduh`, 'ok');
}

/* =====================================================================
   Status koneksi & pemuatan data
   ===================================================================== */
function setStatus(kind, text) {
  const s = $('#conn-status');
  s.className = `status status-${kind}`;
  $('#conn-text').textContent = text;
}

async function loadData({ initial = false } = {}) {
  setStatus('loading', 'Menghubungkan ke database…');
  try {
    const rows = await fetchAllTitik();
    state.rows = new Map(rows.map((r) => [r.id, r]));
    if (isConfigured) setStatus('live', state.live ? 'Terhubung ke Supabase · pembaruan langsung aktif' : 'Terhubung ke Supabase');
    else setStatus('demo', 'Mode demo: data statis, Supabase belum diisi');
  } catch (err) {
    console.error(err);
    const rows = await fetchFallback().catch(() => []);
    state.rows = new Map(rows.map((r) => [r.id, r]));
    setStatus('error', `Database tidak bisa diakses (${err.message || 'error'}). Menampilkan data cadangan.`);
  }
  const visible = render();
  if (initial) fitToVisible(visible);
}

function startRealtime() {
  if (!isConfigured) return;
  subscribeRealtime({
    onInsert(row) { if (!state.rows.has(row.id)) { state.rows.set(row.id, row); render(); } },
    onDelete(old) { if (state.rows.delete(old.id)) render(); },
    onStatus(s) {
      state.live = s === 'SUBSCRIBED';
      if ($('#conn-status').classList.contains('status-error')) return;
      setStatus('live', state.live ? 'Terhubung ke Supabase · pembaruan langsung aktif' : 'Terhubung ke Supabase');
    },
  });
}

/* =====================================================================
   Event UI
   ===================================================================== */
let qTimer;
$('#f-q').addEventListener('input', (e) => {
  clearTimeout(qTimer);
  qTimer = setTimeout(() => { state.filter.q = e.target.value; fitToVisible(render()); }, 250);
});
$('#f-kec').addEventListener('change', (e) => setKecamatan(e.target.value));
$('#f-sig').addEventListener('change', (e) => { state.filter.sig = e.target.checked; render(); });
$('#f-usul').addEventListener('change', (e) => { state.filter.usulan = e.target.checked; render(); });

$('#l-titik').addEventListener('change', (e) => { titikOn = e.target.checked; syncPointsVisibility(); });
$('#l-cluster').addEventListener('change', (e) => { clusterOn = e.target.checked; syncPointsVisibility(); });
/** Setelah lapisan dinyalakan ulang, kembalikan urutan gambar: zona paling bawah, lalu batas, titik di atas. */
function restack() {
  layerBatas.eachLayer((l) => l.bringToBack());
  layerZona.eachLayer((l) => l.bringToBack());
}
$('#l-zona').addEventListener('change', (e) => { if (e.target.checked) { layerZona.addTo(map); restack(); } else map.removeLayer(layerZona); });
$('#l-batas').addEventListener('change', (e) => { if (e.target.checked) { layerBatas.addTo(map); restack(); } else map.removeLayer(layerBatas); });
document.querySelectorAll('input[name="base"]').forEach((r) =>
  r.addEventListener('change', () => {
    map.removeLayer(currentBase);
    currentBase = basemaps[r.value].addTo(map);
    currentBase.bringToBack();
  })
);

$('#btn-add').addEventListener('click', () => setAddMode(!state.addMode));
$('#btn-add-cancel').addEventListener('click', () => setAddMode(false));
$('#btn-export').addEventListener('click', exportGeoJSON);
$('#btn-refresh').addEventListener('click', async () => { await loadData(); toast('Data dimuat ulang', 'ok'); });
$('#btn-panel').addEventListener('click', () => document.body.classList.add('panel-open'));
$('#btn-close-panel').addEventListener('click', () => document.body.classList.remove('panel-open'));
document.addEventListener('click', (e) => {
  if (document.body.classList.contains('panel-open') && !e.target.closest('#sidebar') && !e.target.closest('#btn-panel')) document.body.classList.remove('panel-open');
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && state.addMode) setAddMode(false); });

/* =====================================================================
   Mulai
   ===================================================================== */
(async function init() {
  await loadBoundary();
  await loadData({ initial: true });
  $('#loading').classList.add('done');
  startRealtime();
  loadZona(); // file paling besar, dimuat belakangan agar titik tampil lebih dulu
})();
