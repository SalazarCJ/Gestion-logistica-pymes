// Cliente único de Supabase (Auth + PostgreSQL + Realtime). El SDK oficial v2 se carga como módulo ES
// desde CDN, así que no hace falta bundler. Las credenciales salen de js/config.js (no versionado).
const SDK_URL = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.0/+esm';

/** Falta js/config.js o tiene los valores de ejemplo. */
export class ErrorConfiguracion extends Error {}

let cliente = null;

export async function obtenerCliente() {
  if (cliente) return cliente;

  let config;
  try {
    config = await import('./config.js');
  } catch {
    throw new ErrorConfiguracion('No se encontró js/config.js. Copia js/config.example.js como js/config.js y coloca tus credenciales de Supabase.');
  }
  const url = String(config.SUPABASE_URL ?? '').trim();
  const clave = String(config.SUPABASE_ANON_KEY ?? '').trim();
  if (!/^https?:\/\/.+/.test(url) || url.includes('TU-PROYECTO') || !clave || clave.startsWith('TU-')) {
    throw new ErrorConfiguracion('js/config.js todavía tiene los valores de ejemplo. Coloca la URL y la anon key de tu proyecto de Supabase.');
  }

  let sdk;
  try {
    sdk = await import(SDK_URL);
  } catch {
    throw new Error('No se pudo descargar el SDK de Supabase. Revisa tu conexión a internet y vuelve a intentarlo.');
  }
  cliente = sdk.createClient(url, clave, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });
  return cliente;
}
