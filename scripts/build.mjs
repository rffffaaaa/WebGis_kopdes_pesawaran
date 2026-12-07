// Dijalankan Vercel saat build: menulis public/config.js dari Environment Variables.
import { writeFileSync } from 'node:fs';

const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const key =
  process.env.SUPABASE_ANON_KEY ||
  process.env.SUPABASE_PUBLISHABLE_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
  '';

if (!url || !key) {
  console.warn(
    '[build] SUPABASE_URL / SUPABASE_ANON_KEY belum diisi. public/config.js tidak diubah (situs berjalan dalam mode demo).'
  );
} else {
  const body = `window.APP_CONFIG = ${JSON.stringify({ SUPABASE_URL: url, SUPABASE_ANON_KEY: key }, null, 2)};\n`;
  writeFileSync(new URL('../public/config.js', import.meta.url), body);
  console.log('[build] public/config.js dibuat dari environment variables.');
}
