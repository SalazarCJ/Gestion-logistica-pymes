// Medidas de seguridad de sesión en el navegador (RNF02):
//  · Bloqueo temporal del inicio de sesión tras varios intentos fallidos (con espera creciente).
//  · Cierre de sesión automático por inactividad, con aviso previo y sincronizado entre pestañas.
// Son una capa de la interfaz: la protección de fondo la dan los límites de Supabase Auth y las políticas RLS.

export const MAX_INTENTOS = 5;
const BLOQUEO_BASE_MS = 2 * 60 * 1000;      // 2 min tras 5 fallos; se duplica en cada bloqueo seguido (máx. 30 min)
const BLOQUEO_MAX_MS = 30 * 60 * 1000;
export const INACTIVIDAD_MS = 15 * 60 * 1000; // cierre de sesión tras 15 min sin actividad…
export const AVISO_MS = 60 * 1000;            // …avisando 60 s antes

const CLAVE_INTENTOS = 'logistica_intentos_login';
const CLAVE_ACTIVIDAD = 'logistica_ultima_actividad';

// localStorage puede no estar disponible (modo privado, bloqueado): se usa memoria como respaldo.
const memoria = {};
function leer(clave) {
  try {
    return localStorage.getItem(clave) ?? memoria[clave] ?? null;
  } catch {
    return memoria[clave] ?? null;
  }
}
function escribir(clave, valor) {
  memoria[clave] = valor;
  try {
    localStorage.setItem(clave, valor);
  } catch {
    /* sin almacenamiento: queda en memoria */
  }
}

// ───────────── Intentos de inicio de sesión ─────────────

function estadoIntentos() {
  try {
    return { fallos: 0, bloqueos: 0, hasta: 0, ...JSON.parse(leer(CLAVE_INTENTOS) ?? '{}') };
  } catch {
    return { fallos: 0, bloqueos: 0, hasta: 0 };
  }
}

/** Milisegundos que faltan para poder volver a intentar (0 si no hay bloqueo). */
export function esperaRestante() {
  return Math.max(0, estadoIntentos().hasta - Date.now());
}

/** Registra un intento fallido. @returns {{ restantes: number, bloqueadoMs: number }} */
export function registrarFallo() {
  const e = estadoIntentos();
  e.fallos += 1;
  let bloqueadoMs = 0;
  if (e.fallos >= MAX_INTENTOS) {
    bloqueadoMs = Math.min(BLOQUEO_BASE_MS * 2 ** e.bloqueos, BLOQUEO_MAX_MS);
    e.hasta = Date.now() + bloqueadoMs;
    e.bloqueos += 1;
    e.fallos = 0;
  }
  escribir(CLAVE_INTENTOS, JSON.stringify(e));
  return { restantes: bloqueadoMs ? 0 : MAX_INTENTOS - e.fallos, bloqueadoMs };
}

export function registrarExito() {
  escribir(CLAVE_INTENTOS, JSON.stringify({ fallos: 0, bloqueos: 0, hasta: 0 }));
}

export function fmtEspera(ms) {
  const s = Math.ceil(ms / 1000);
  return s >= 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} min` : `${s} s`;
}

// ───────────── Inactividad ─────────────

const EVENTOS = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll'];

/**
 * Vigila la actividad del usuario. La última actividad se comparte entre pestañas (localStorage), así una
 * pestaña en uso mantiene viva la sesión de las demás.
 * @param {{ alAvisar: (msRestantes: number) => void, alReanudar: () => void, alExpirar: () => void }} cb
 * @returns {{ detener: () => void, reanudar: () => void }}
 */
export function vigilarInactividad({ alAvisar, alReanudar, alExpirar }) {
  let avisando = false;
  let ultimaEscritura = 0;
  const marcar = () => {
    const ahora = Date.now();
    if (avisando || ahora - ultimaEscritura < 5000) return; // con el aviso abierto solo cuenta "Seguir conectado"
    ultimaEscritura = ahora;
    escribir(CLAVE_ACTIVIDAD, String(ahora));
  };
  const reanudar = () => {
    avisando = false;
    ultimaEscritura = 0;
    marcar();
    alReanudar();
  };
  const revisar = () => {
    const ultima = Number(leer(CLAVE_ACTIVIDAD)) || Date.now();
    const inactivo = Date.now() - ultima;
    if (inactivo >= INACTIVIDAD_MS) {
      detener();
      alExpirar();
    } else if (inactivo >= INACTIVIDAD_MS - AVISO_MS) {
      avisando = true;
      alAvisar(INACTIVIDAD_MS - inactivo);
    } else if (avisando) {
      // Otra pestaña registró actividad: se retira el aviso.
      avisando = false;
      alReanudar();
    }
  };
  escribir(CLAVE_ACTIVIDAD, String(Date.now()));
  EVENTOS.forEach((ev) => window.addEventListener(ev, marcar, { passive: true, capture: true }));
  const timer = setInterval(revisar, 1000);
  function detener() {
    clearInterval(timer);
    EVENTOS.forEach((ev) => window.removeEventListener(ev, marcar, { capture: true }));
  }
  return { detener, reanudar };
}
