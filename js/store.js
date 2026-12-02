// Capa de datos en la nube: base `bd_logistica_urbana` en Supabase (PostgreSQL) + operaciones de negocio.
//
// · Lectura: al iniciar sesión se descargan las tablas a una caché en memoria (`db`). Las vistas la consultan
//   de forma síncrona con las funciones de este módulo, igual que antes.
// · Escritura: cada operación llama a una función RPC de supabase/schema.sql (transacción atómica que valida
//   rol y reglas), y luego vuelve a leer las tablas afectadas.
// · Sincronización: Supabase Realtime envía los cambios de otros dispositivos; se aplican a la caché y se
//   avisa a la aplicación para que vuelva a pintar. Además se reconcilia todo periódicamente y al recuperar
//   la conexión o volver a la pestaña.
import { TABLAS as TABLAS_OPERATIVAS, ESQUEMA, ESTADOS_PLANIFICABLES, ROLES, permite } from './data.js';
import { normalizar } from './utils.js';
import { geocodificar } from './geo.js';
import { calcularRuta, aFecha } from './rutas.js';

/** Cuentas de usuario (MOD-01): solo se descargan para coordinador/administrador (RLS solo les muestra todas). */
const TABLA_PERFILES = 'Tperfil';
const COLUMNAS_PERFIL = ['id', 'nombre_completo', 'email', 'telefono', 'dni', 'rol', 'rol_solicitado', 'estado', 'motivo_estado',
  'aprobado_por', 'aprobado_en', 'ultimo_acceso', 'creado_en'];
const TODAS = [...TABLAS_OPERATIVAS, TABLA_PERFILES];

const PK = {
  Tcliente: 'id_cliente', Tpedido: 'id_pedido', Truta: 'id_ruta', Truta_parada: 'id_parada',
  Trepartidor: 'id_repartidor', Tentrega: 'id_entrega', Tincidencia: 'id_incidencia', Tevento_pedido: 'id_evento',
  [TABLA_PERFILES]: 'id',
};
const TABLA_SQL = { ...Object.fromEntries(TABLAS_OPERATIVAS.map((t) => [t, t.toLowerCase()])), [TABLA_PERFILES]: 'perfiles_usuario' };
const TABLA_JS = Object.fromEntries(Object.entries(TABLA_SQL).map(([js, sql]) => [sql, js]));

/** Columnas que se descargan: todas menos la evidencia (data URL pesada), que se pide bajo demanda. */
const CAMPOS = {
  ...Object.fromEntries(TABLAS_OPERATIVAS.map((t) => [t, ESQUEMA[t].map((c) => c.split(' ')[0]).filter((c) => c !== 'evidencia')])),
  [TABLA_PERFILES]: COLUMNAS_PERFIL,
};
const COLUMNAS = Object.fromEntries(Object.entries(CAMPOS).map(([t, c]) => [t, c.join(',')]));

/** Tablas que corresponden al usuario según su rol. */
const tablasDelUsuario = () => (esGestor() ? TODAS : TABLAS_OPERATIVAS);
const esGestor = () => !!perfil && permite(perfil.rol, 'usuarios.gestionar');
const NUMERICOS = new Set(['monto', 'distancia_km', 'distancia_tramo_km', 'lat', 'lng', 'precision_m', 'duracion_min', 'orden']);
const PAGINA = 1000; // límite de filas por consulta de la API de Supabase
const RECONCILIAR_MS = 120000;

let sb = null;
let canal = null;
let perfil = null;
let db = vacia();
let temporizador = null;
let generacion = 0; // cambia en cada inicio/cierre de sesión: invalida cargas que quedaron a medias
const oyentesDatos = new Set();
const oyentesEstado = new Set();
const oyentesPerfil = new Set();

/** Estado de la conexión con la nube que muestra la barra superior. */
const estado = { conexion: 'desconectado', guardando: 0, ultimaSync: null };

function vacia() {
  return Object.fromEntries(TODAS.map((t) => [t, []]));
}

// ───────────── Estado y avisos ─────────────

export const estadoNube = () => ({ ...estado });
export function alCambiarEstado(fn) {
  oyentesEstado.add(fn);
  return () => oyentesEstado.delete(fn);
}
function fijarEstado(cambios) {
  Object.assign(estado, cambios);
  oyentesEstado.forEach((fn) => fn(estadoNube()));
}

/**
 * Cambios en el perfil del propio usuario hechos por un gestor (rol, estado: aprobación/suspensión).
 * app.js reacciona expulsando la sesión si la cuenta deja de estar activa o re-pintando si cambió el rol.
 */
export function alCambiarPerfil(fn) {
  oyentesPerfil.add(fn);
  return () => oyentesPerfil.delete(fn);
}
function actualizarPerfilPropio(fila) {
  if (!perfil || !fila || fila.id !== perfil.id) return;
  const antes = { rol: perfil.rol, estado: perfil.estado };
  perfil = { ...perfil, ...Object.fromEntries(COLUMNAS_PERFIL.filter((c) => c in fila).map((c) => [c, fila[c]])) };
  if (perfil.rol !== antes.rol || perfil.estado !== antes.estado) oyentesPerfil.forEach((fn) => fn({ ...perfil }, antes));
}

/** La aplicación se suscribe aquí para volver a pintar cuando llegan cambios de otros dispositivos. */
export function alCambiarDatos(fn) {
  oyentesDatos.add(fn);
  return () => oyentesDatos.delete(fn);
}
let avisoPendiente = null;
function avisarCambio() {
  clearTimeout(avisoPendiente);
  avisoPendiente = setTimeout(() => oyentesDatos.forEach((fn) => fn()), 250);
}

// ───────────── Errores ─────────────

const sinRed = (e) => !navigator.onLine || /failed to fetch|networkerror|load failed|network request failed|fetch failed/i.test(e?.message ?? '');

/** Convierte un error de Supabase en un mensaje claro para el usuario. */
function traducir(e) {
  if (!e) return new Error('Error desconocido.');
  if (sinRed(e)) return new Error('Sin conexión con la nube. Revisa tu internet e inténtalo de nuevo; no se guardó nada.');
  if (e.code === 'PGRST301' || /jwt expired|invalid jwt/i.test(e.message)) return new Error('Tu sesión expiró. Vuelve a iniciar sesión.');
  if (e.code === '42501' && !/[áéíóúñ]/i.test(e.message)) return new Error('No tienes permiso para realizar esta acción (o tu cuenta ya no está activa).');
  if (e.code === 'PGRST202') return new Error('Falta una función en la base de datos. Ejecuta supabase/schema.sql en tu proyecto.');
  if (e.code === '42P01' || e.code === 'PGRST205') return new Error('Faltan tablas en la base de datos. Ejecuta supabase/schema.sql en tu proyecto.');
  return new Error(e.message || 'No se pudo completar la operación.');
}

// ───────────── Normalización y comparación de filas ─────────────

function normalizarFila(fila, tabla) {
  // Solo las columnas que usa la app (descarta updated_at y otras que llegan por Realtime).
  const f = tabla ? Object.fromEntries(Object.entries(fila).filter(([k]) => k === 'evidencia' || CAMPOS[tabla].includes(k))) : { ...fila };
  for (const k of Object.keys(f)) if (NUMERICOS.has(k) && f[k] !== null && f[k] !== '') f[k] = Number(f[k]);
  return f;
}

/** Igualdad tolerante (Realtime y la API pueden formatear distinto fechas y números). */
function mismoValor(a, b) {
  if (a === b || (a == null && b == null)) return true;
  if (a == null || b == null) return false;
  if (typeof a === 'number' || typeof b === 'number') return Number(a) === Number(b);
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  return /\d{4}-\d{2}-\d{2}T/.test(a) && !Number.isNaN(ta) && ta === tb;
}
function filasIguales(a, b) {
  for (const k of Object.keys(b)) if (k !== 'evidencia' && !mismoValor(a[k], b[k])) return false;
  return true;
}

/** Inserta o actualiza una fila en la caché. Devuelve true si cambió algo. */
function aplicarFila(tabla, fila) {
  const pk = PK[tabla];
  const lista = db[tabla];
  const nueva = normalizarFila(fila, tabla);
  const i = lista.findIndex((x) => x[pk] === nueva[pk]);
  if (i < 0) {
    lista.push(nueva);
    return true;
  }
  if (filasIguales(lista[i], nueva)) return false;
  lista[i] = { ...lista[i], ...nueva };
  return true;
}

/** Reemplaza una tabla de la caché conservando las evidencias ya descargadas. Devuelve true si cambió. */
function reemplazarTabla(tabla, filas) {
  const pk = PK[tabla];
  const previas = new Map(db[tabla].map((x) => [x[pk], x]));
  const nuevas = filas.map((f) => normalizarFila(f, tabla));
  let cambio = nuevas.length !== previas.size;
  for (const f of nuevas) {
    const p = previas.get(f[pk]);
    if (!p || !filasIguales(p, f)) cambio = true;
    if (p?.evidencia !== undefined) f.evidencia = p.evidencia;
  }
  db[tabla] = nuevas;
  return cambio;
}

// ───────────── Descarga ─────────────

async function descargarTabla(tabla) {
  const filas = [];
  for (let desde = 0; ; desde += PAGINA) {
    const { data, error } = await sb.from(TABLA_SQL[tabla]).select(COLUMNAS[tabla])
      .order(PK[tabla]).range(desde, desde + PAGINA - 1);
    if (error) throw traducir(error);
    filas.push(...data);
    if (data.length < PAGINA) return filas;
  }
}

/** Vuelve a leer tablas de la nube. Devuelve true si algo cambió respecto de la caché. */
async function recargar(tablas = tablasDelUsuario()) {
  const mia = generacion;
  const resultados = await Promise.all(tablas.map(descargarTabla));
  if (mia !== generacion) return false; // se cerró la sesión mientras se descargaba
  let cambio = false;
  tablas.forEach((t, i) => { cambio = reemplazarTabla(t, resultados[i]) || cambio; });
  fijarEstado({ ultimaSync: new Date() });
  return cambio;
}

/** Reconciliación completa en segundo plano (no lanza errores; actualiza el indicador). */
async function reconciliar() {
  if (!sb || !perfil || estado.guardando) return;
  try {
    const { data } = await sb.from('perfiles_usuario').select(COLUMNAS_PERFIL.join(',')).eq('id', perfil.id).maybeSingle();
    if (data) actualizarPerfilPropio(data);
    if (perfil?.estado !== 'activo') return;
    const cambio = await recargar();
    if (estado.conexion !== 'en-linea') fijarEstado({ conexion: canal?.state === 'joined' ? 'en-linea' : 'sin-tiempo-real' });
    if (cambio) avisarCambio();
  } catch (e) {
    if (sinRed(e)) fijarEstado({ conexion: 'sin-conexion' });
  }
}

// ───────────── Tiempo real ─────────────

let escribiendo = 0;
const enEspera = [];

function alRecibirCambio(payload) {
  if (escribiendo) {
    enEspera.push(payload);
    return;
  }
  if (procesarCambio(payload)) avisarCambio();
}

function procesarCambio({ table, eventType, new: nueva, old, errors }) {
  const tabla = TABLA_JS[table];
  if (!tabla) return false;
  if (tabla === TABLA_PERFILES) {
    actualizarPerfilPropio(nueva);
    if (!esGestor()) return false;
  }
  if (errors?.length) {
    // Fila demasiado grande para Realtime (p. ej. una foto): se lee la tabla completa.
    recargar([tabla]).then((c) => c && avisarCambio()).catch(() => {});
    return false;
  }
  if (eventType === 'DELETE') {
    const pk = PK[tabla];
    const antes = db[tabla].length;
    db[tabla] = db[tabla].filter((x) => x[pk] !== old?.[pk]);
    return db[tabla].length !== antes;
  }
  return aplicarFila(tabla, nueva);
}

function suscribir() {
  canal = sb.channel('bd_logistica_urbana')
    .on('postgres_changes', { event: '*', schema: 'public' }, alRecibirCambio)
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        const veniaDeError = estado.conexion !== 'en-linea' && estado.conexion !== 'conectando';
        fijarEstado({ conexion: 'en-linea' });
        if (veniaDeError) reconciliar(); // recupera lo que pasó mientras estuvo desconectado
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        if (perfil) fijarEstado({ conexion: navigator.onLine ? 'sin-tiempo-real' : 'sin-conexion' });
      }
    });
}

const alVolverEnLinea = () => {
  fijarEstado({ conexion: canal?.state === 'joined' ? 'en-linea' : 'conectando' });
  reconciliar();
};
const alPerderRed = () => fijarEstado({ conexion: 'sin-conexion' });
const alVolverAPestana = () => {
  if (document.visibilityState === 'visible' && Date.now() - (estado.ultimaSync?.getTime() ?? 0) > 30000) reconciliar();
};

// ───────────── Sesión ─────────────

/**
 * Lee el perfil del usuario autenticado (con su estado de cuenta). No descarga datos operativos.
 * @returns {Promise<object>} perfil ({ id, nombre_completo, email, telefono, dni, rol, rol_solicitado, estado, … })
 */
export async function cargarPerfil(cliente, usuario) {
  const { data, error } = await cliente.from('perfiles_usuario').select(COLUMNAS_PERFIL.join(',')).eq('id', usuario.id).maybeSingle();
  if (error) throw traducir(error);
  if (!data) throw new Error('Tu cuenta no tiene perfil en perfiles_usuario. Ejecuta supabase/schema.sql (crea los perfiles que falten) y vuelve a entrar.');
  if (!ROLES[data.rol]) throw new Error(`El rol "${data.rol}" no es válido.`);
  return { ...data, email: data.email ?? usuario.email };
}

/**
 * Activa la sesión de una cuenta ACTIVA: descarga las tablas que su rol puede ver y empieza a sincronizar.
 * @returns {Promise<object>} perfil
 */
export async function iniciar(cliente, perfilActivo) {
  detener();
  const mia = generacion;
  sb = cliente;
  if (perfilActivo.estado !== 'activo') throw new Error('La cuenta no está activa.');
  fijarEstado({ conexion: 'conectando' });
  perfil = { ...perfilActivo };
  await recargar();
  if (mia !== generacion) throw new Error('La sesión cambió durante la carga.');
  suscribir();
  window.addEventListener('online', alVolverEnLinea);
  window.addEventListener('offline', alPerderRed);
  document.addEventListener('visibilitychange', alVolverAPestana);
  temporizador = setInterval(() => document.visibilityState === 'visible' && reconciliar(), RECONCILIAR_MS);
  return { ...perfil };
}

/** Corta la sincronización y vacía la caché (al cerrar sesión). */
export function detener() {
  generacion++;
  if (canal) sb?.removeChannel(canal);
  canal = null;
  clearInterval(temporizador);
  window.removeEventListener('online', alVolverEnLinea);
  window.removeEventListener('offline', alPerderRed);
  document.removeEventListener('visibilitychange', alVolverAPestana);
  perfil = null;
  db = vacia();
  fijarEstado({ conexion: 'desconectado', guardando: 0, ultimaSync: null });
}

export const perfilActual = () => (perfil ? { ...perfil } : null);

/** Comprueba en el cliente el permiso de una acción (la base de datos lo vuelve a comprobar). */
function exigir(accion) {
  if (!perfil || perfil.estado !== 'activo') throw new Error('Tu sesión no está activa. Vuelve a iniciar sesión.');
  if (!permite(perfil.rol, accion)) throw new Error(`Tu rol (${ROLES[perfil.rol]?.nombre ?? perfil.rol}) no tiene permiso para esta acción.`);
}

/** Repartidor vinculado a la cuenta (rol repartidor). */
export const repartidorDelUsuario = () => (perfil ? db.Trepartidor.find((r) => r.id_usuario === perfil.id) ?? null : null);

/**
 * Ejecuta una escritura en la nube: marca "guardando", retiene los avisos de Realtime mientras dura,
 * vuelve a leer las tablas afectadas y después aplica lo retenido (que ya no cambia nada).
 */
async function escribir(tablas, operacion) {
  escribiendo++;
  fijarEstado({ guardando: estado.guardando + 1 });
  try {
    const resultado = await operacion();
    try {
      await recargar(tablas);
    } catch {
      /* la escritura ya se guardó; la próxima reconciliación pondrá la caché al día */
    }
    return resultado;
  } catch (e) {
    throw e instanceof Error && !sinRed(e) ? e : traducir(e);
  } finally {
    escribiendo--;
    fijarEstado({ guardando: estado.guardando - 1 });
    if (!escribiendo) {
      let cambio = false;
      for (const p of enEspera.splice(0)) cambio = procesarCambio(p) || cambio;
      if (cambio) avisarCambio();
    }
  }
}

async function rpc(nombre, args) {
  const { data, error } = await sb.rpc(nombre, args);
  if (error) throw traducir(error);
  return data;
}

/** Restaura los datos demo en la nube (solo coordinador). Afecta a todos los usuarios. */
export async function restaurarDemo() {
  exigir('demo.restaurar');
  await escribir(tablasDelUsuario(), () => rpc('cargar_datos_demo'));
}

// ───────────── MOD-01: gestión de usuarios y roles ─────────────

export const usuarios = () => db[TABLA_PERFILES];
export const contarPendientes = () => db[TABLA_PERFILES].filter((u) => u.estado === 'pendiente_aprobacion').length;
export const repartidorDeCuenta = (idUsuario) => db.Trepartidor.find((r) => r.id_usuario === idUsuario) ?? null;

/**
 * Aprueba, cambia rol, suspende/reactiva o vincula la ficha de repartidor de una cuenta (RPC admin_gestionar_usuario,
 * que aplica las reglas: no autoasignarse, solo el administrador gestiona administradores, motivo de suspensión…).
 * @param {string} idUsuario
 * @param {{ rol?, estado?, motivo?, id_repartidor?: number|null, nueva_ficha?: { vehiculo, placa } }} cambios
 */
export async function gestionarUsuario(idUsuario, cambios) {
  exigir('usuarios.gestionar');
  if (cambios.rol === 'administrador' || db[TABLA_PERFILES].find((u) => u.id === idUsuario)?.rol === 'administrador') {
    exigir('usuarios.asignar_administrador');
  }
  if (idUsuario === perfil.id && ('rol' in cambios || 'estado' in cambios)) throw new Error('No puedes cambiar tu propio rol ni el estado de tu cuenta.');
  const fila = await escribir([TABLA_PERFILES, 'Trepartidor'], () => rpc('admin_gestionar_usuario', { p_id: idUsuario, p_cambios: cambios }));
  avisarCambio(); // actualiza el contador de pendientes del menú
  return normalizarFila(fila, TABLA_PERFILES);
}

/** Últimos registros de la bitácora de auditoría (solo gestores). */
export async function listarAuditoria({ limite = 60, soloCuentas = false } = {}) {
  exigir('usuarios.gestionar');
  let q = sb.from('tauditoria').select('id_auditoria,fecha_hora,usuario,accion,tabla,registro,detalle')
    .order('id_auditoria', { ascending: false }).limit(limite);
  if (soloCuentas) q = q.in('tabla', ['perfiles_usuario', 'auth.sessions']);
  const { data, error } = await q;
  if (error) throw traducir(error);
  return data;
}

// ───────────── Utilidades de tabla ─────────────

export const tabla = (nombre) => db[nombre];
export const clientePorId = (id) => db.Tcliente.find((c) => c.id_cliente === id);
export const pedidoPorId = (id) => db.Tpedido.find((p) => p.id_pedido === id);
export const rutaPorId = (id) => db.Truta.find((r) => r.id_ruta === id);
export const repartidorPorId = (id) => db.Trepartidor.find((r) => r.id_repartidor === id);

/** Vista previa del próximo código (el definitivo lo asigna la base de datos al guardar). */
export function siguienteCodigoPedido(fecha = new Date()) {
  const prefijo = `PED-${fecha.getFullYear()}-`;
  const max = db.Tpedido
    .filter((p) => p.codigo.startsWith(prefijo))
    .reduce((m, p) => Math.max(m, parseInt(p.codigo.slice(prefijo.length), 10) || 0), 0);
  return prefijo + String(max + 1).padStart(3, '0');
}

/** Evidencia (data URL) de una entrega; se descarga solo cuando se consulta. */
export async function cargarEvidencia(idEntrega) {
  const fila = db.Tentrega.find((e) => e.id_entrega === idEntrega);
  if (fila?.evidencia !== undefined) return fila.evidencia;
  const { data, error } = await sb.from('tentrega').select('evidencia').eq('id_entrega', idEntrega).maybeSingle();
  if (error) throw traducir(error);
  const actual = db.Tentrega.find((e) => e.id_entrega === idEntrega);
  if (actual) actual.evidencia = data?.evidencia ?? null;
  return data?.evidencia ?? null;
}

// ───────────── IU-01: registro de pedidos ─────────────

const TABLAS_PEDIDO = ['Tcliente', 'Tpedido', 'Tevento_pedido'];

function paraEnviar(v) {
  const existente = db.Tcliente.find((c) => c.telefono === v.telefono && normalizar(c.nombre) === normalizar(v.cliente));
  return {
    cliente: v.cliente,
    telefono: v.telefono,
    direccion: v.direccion,
    zona: v.zona,
    monto: Math.round(v.monto * 100) / 100,
    observaciones: v.observaciones ?? '',
    ...geocodificar(v.direccion, v.zona),
    ...(existente ? { id_cliente: existente.id_cliente } : {}),
  };
}

export async function registrarPedido(valores) {
  exigir('pedidos.registrar');
  const [p] = await escribir(TABLAS_PEDIDO, () =>
    rpc('registrar_pedidos', { p_pedidos: [paraEnviar(valores)], p_origen: 'Individual', p_archivo: null }));
  return normalizarFila(p, 'Tpedido');
}

export async function registrarPedidosMasivo(listaValores, archivo) {
  exigir('pedidos.registrar');
  const creados = await escribir(TABLAS_PEDIDO, () =>
    rpc('registrar_pedidos', { p_pedidos: listaValores.map(paraEnviar), p_origen: 'CSV', p_archivo: archivo ?? null }));
  return creados.map((p) => normalizarFila(p, 'Tpedido'));
}

export function listarPedidos() {
  return db.Tpedido
    .map((p) => ({ ...p, cliente: clientePorId(p.id_cliente) }))
    .sort((a, b) => b.id_pedido - a.id_pedido);
}

// ───────────── IU-04: trazabilidad ─────────────

export function buscarPedidos(texto) {
  const q = normalizar(texto);
  if (!q) return [];
  return listarPedidos().filter(
    (p) => normalizar(p.codigo).includes(q) || normalizar(p.cliente?.nombre).includes(q),
  );
}

export function detallePedido(id) {
  const pedido = pedidoPorId(id);
  if (!pedido) return null;
  const ruta = pedido.id_ruta ? rutaPorId(pedido.id_ruta) : null;
  const porFecha = (a, b) => new Date(a.fecha_hora) - new Date(b.fecha_hora);
  return {
    pedido,
    cliente: clientePorId(pedido.id_cliente),
    ruta,
    repartidor: ruta ? repartidorPorId(ruta.id_repartidor) : null,
    parada: ruta ? db.Truta_parada.find((x) => x.id_ruta === ruta.id_ruta && x.id_pedido === id) ?? null : null,
    totalParadas: ruta ? db.Truta_parada.filter((x) => x.id_ruta === ruta.id_ruta).length : 0,
    entrega: db.Tentrega.filter((e) => e.id_pedido === id).sort(porFecha).at(-1) ?? null,
    incidencias: db.Tincidencia.filter((i) => i.id_pedido === id).sort(porFecha),
    eventos: db.Tevento_pedido.filter((e) => e.id_pedido === id).sort(porFecha),
  };
}

// ───────────── IU-02: planificación de rutas ─────────────

export function pedidosPlanificables(zona) {
  return db.Tpedido
    .filter((p) => ESTADOS_PLANIFICABLES.includes(p.estado) && (!zona || p.zona === zona))
    .map((p) => ({ ...p, cliente: clientePorId(p.id_cliente) }))
    .sort((a, b) => a.id_pedido - b.id_pedido);
}

export function contarPlanificablesPorZona() {
  const conteo = {};
  for (const p of db.Tpedido) if (ESTADOS_PLANIFICABLES.includes(p.estado)) conteo[p.zona] = (conteo[p.zona] ?? 0) + 1;
  return conteo;
}

/**
 * Corrige la ubicación de un pedido (arrastrando su marcador en el mapa). Se aplica al instante en la
 * caché y se guarda con un UPDATE directo (RLS: solo coordinador, solo lat/lng/geo_origen); si falla, se revierte.
 */
export async function actualizarUbicacion(idPedido, lat, lng) {
  exigir('rutas.corregir_ubicacion');
  const p = pedidoPorId(idPedido);
  if (!p) return;
  const antes = { lat: p.lat, lng: p.lng, geo_origen: p.geo_origen };
  const cambios = { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6, geo_origen: 'Manual' };
  Object.assign(p, cambios);
  try {
    await escribir(['Tpedido'], async () => {
      const { data, error } = await sb.from('tpedido').update(cambios).eq('id_pedido', idPedido).select('id_pedido');
      if (error) throw traducir(error);
      if (!data?.length) throw new Error('No tienes permiso para corregir la ubicación de este pedido.');
    });
  } catch (e) {
    Object.assign(pedidoPorId(idPedido) ?? {}, antes);
    throw e;
  }
}

const rutaActiva = (r) => r.estado === 'Planificada' || r.estado === 'En curso';

/** Repartidores con su disponibilidad para una fecha (sin otra ruta activa ese día ni una en curso). */
export function repartidoresConDisponibilidad(fecha) {
  return db.Trepartidor.map((r) => {
    const propias = db.Truta.filter((x) => x.id_repartidor === r.id_repartidor);
    const bloqueo = propias.find((x) => x.estado === 'En curso') ?? propias.find((x) => x.fecha === fecha && rutaActiva(x));
    let motivo = '';
    if (r.estado === 'Inactivo') motivo = 'Inactivo';
    else if (bloqueo) motivo = `${bloqueo.codigo} ${bloqueo.estado === 'En curso' ? 'en curso' : `planificada${bloqueo.fecha === fecha ? '' : ` (${bloqueo.fecha})`}`}`;
    return { ...r, disponible: !motivo, motivo };
  });
}

/**
 * Crea la ruta con su secuencia y asigna los pedidos. Las ETA se calculan aquí; la base valida de nuevo
 * disponibilidad y estados dentro de una transacción (por si otro coordinador asignó lo mismo a la vez).
 * @param {{ zona, fecha, hora_inicio, id_repartidor, optimizacion, secuencia: number[] }} plan
 */
export async function crearRuta(plan) {
  exigir('rutas.planificar');
  const rep = repartidorPorId(plan.id_repartidor);
  if (!rep) throw new Error('Selecciona un repartidor.');
  if (!repartidoresConDisponibilidad(plan.fecha).find((r) => r.id_repartidor === rep.id_repartidor)?.disponible)
    throw new Error(`${rep.nombre} ya no está disponible para esa fecha.`);
  if (!plan.secuencia.length) throw new Error('La ruta no tiene paradas.');

  const pedidos = plan.secuencia.map((id) => pedidoPorId(id));
  const noDisponible = pedidos.find((p) => !p || !ESTADOS_PLANIFICABLES.includes(p.estado));
  if (noDisponible !== undefined) throw new Error(`El pedido ${noDisponible?.codigo ?? ''} ya fue asignado a otra ruta. Actualiza la selección.`);

  const calc = calcularRuta(pedidos.map((p) => ({ id: p.id_pedido, lat: p.lat, lng: p.lng })), {
    inicio: aFecha(plan.fecha, plan.hora_inicio), vehiculo: rep.vehiculo,
  });
  const ruta = await escribir(['Truta', 'Truta_parada', 'Tpedido', 'Tevento_pedido'], () => rpc('crear_ruta', {
    p_ruta: {
      zona: plan.zona,
      fecha: plan.fecha,
      hora_inicio: plan.hora_inicio,
      id_repartidor: rep.id_repartidor,
      optimizacion: plan.optimizacion,
      distancia_km: Math.round(calc.distancia_km * 10) / 10,
      duracion_min: calc.duracion_min,
      paradas: calc.tramos.map((t) => ({
        id_pedido: t.id, eta: t.llegada.toISOString(), distancia_tramo_km: Math.round(t.distancia_km * 100) / 100,
      })),
    },
  }));
  return { ruta: normalizarFila(ruta, 'Truta'), repartidor: rep, calc };
}

export function rutasPorFecha(fecha) {
  return db.Truta
    .filter((r) => r.fecha === fecha)
    .map((r) => resumenRuta(r))
    .sort((a, b) => a.ruta.codigo.localeCompare(b.ruta.codigo));
}

function resumenRuta(r) {
  const paradas = db.Truta_parada.filter((x) => x.id_ruta === r.id_ruta);
  const resultados = paradas.map((x) => resultadoParada(r.id_ruta, x.id_pedido)?.resultado);
  return {
    ruta: r,
    repartidor: repartidorPorId(r.id_repartidor),
    total: paradas.length,
    entregados: resultados.filter((x) => x === 'Entregado').length,
    fallidos: resultados.filter((x) => x === 'Intento Fallido').length,
    fin: paradas.length ? new Date(new Date(paradas.reduce((a, b) => (a.orden > b.orden ? a : b)).eta).getTime()) : null,
  };
}

// ───────────── IU-03: vista del repartidor ─────────────

const resultadoParada = (idRuta, idPedido) =>
  db.Tentrega
    .filter((e) => e.id_ruta === idRuta && e.id_pedido === idPedido)
    .sort((a, b) => new Date(a.fecha_hora) - new Date(b.fecha_hora))
    .at(-1) ?? null;

/** Rutas del repartidor: en curso primero, luego planificadas (más próximas), luego completadas (recientes). */
export function rutasDeRepartidor(idRepartidor) {
  const peso = { 'En curso': 0, Planificada: 1, Completada: 2 };
  return db.Truta
    .filter((r) => r.id_repartidor === idRepartidor)
    .sort((a, b) => (peso[a.estado] ?? 3) - (peso[b.estado] ?? 3) ||
      (a.estado === 'Completada' ? b.fecha.localeCompare(a.fecha) : a.fecha.localeCompare(b.fecha)) ||
      a.id_ruta - b.id_ruta)
    .map(resumenRuta);
}

export function detalleRuta(idRuta) {
  const ruta = rutaPorId(idRuta);
  if (!ruta) return null;
  const paradas = db.Truta_parada
    .filter((x) => x.id_ruta === idRuta)
    .sort((a, b) => a.orden - b.orden)
    .map((x) => {
      const pedido = pedidoPorId(x.id_pedido);
      const entrega = resultadoParada(idRuta, x.id_pedido);
      return {
        ...x,
        pedido,
        cliente: pedido ? clientePorId(pedido.id_cliente) : null,
        entrega,
        incidencia: db.Tincidencia.filter((i) => i.id_pedido === x.id_pedido && i.id_ruta === idRuta).at(-1) ?? null,
        resultado: entrega?.resultado ?? null,
      };
    });
  return { ...resumenRuta(ruta), paradas };
}

const TABLAS_PARADA = ['Tentrega', 'Tincidencia', 'Tpedido', 'Truta', 'Tevento_pedido'];

export async function iniciarRuta(idRuta) {
  exigir('entregas.registrar');
  const ruta = rutaPorId(idRuta);
  if (!ruta || ruta.estado !== 'Planificada') throw new Error('La ruta no está pendiente de inicio.');
  const enCurso = db.Truta.find((r) => r.id_repartidor === ruta.id_repartidor && r.estado === 'En curso');
  if (enCurso) throw new Error(`Primero termina la ruta ${enCurso.codigo}.`);
  await escribir(['Truta', 'Tpedido', 'Tevento_pedido'], () => rpc('iniciar_ruta', { p_id_ruta: idRuta }));
}

const ubicacionParaEnviar = (u) => ({
  lat: u.lat, lng: u.lng, precision_m: u.precision_m ?? null, origen: u.origen, motivo: u.motivo ?? '',
});

/**
 * Confirma una entrega con evidencia (foto o firma), hora y ubicación.
 * @param {{ receptor, observacion, evidencia_tipo: 'Foto'|'Firma', evidencia: string, ubicacion }} datos
 * @returns {Promise<{ completada: boolean }>}
 */
export async function registrarEntrega(idRuta, idPedido, datos) {
  exigir('entregas.registrar');
  if (!datos.evidencia) throw new Error('Falta la evidencia de entrega.');
  return escribir(TABLAS_PARADA, () => rpc('registrar_entrega', {
    p_id_ruta: idRuta,
    p_id_pedido: idPedido,
    p_datos: {
      receptor: datos.receptor,
      observacion: datos.observacion ?? '',
      evidencia_tipo: datos.evidencia_tipo,
      evidencia: datos.evidencia,
      ubicacion: ubicacionParaEnviar(datos.ubicacion),
    },
  }));
}

/** Registra una incidencia en la parada: el pedido pasa a "Intento Fallido" y queda listo para reprogramar. */
export async function registrarIncidencia(idRuta, idPedido, { tipo, descripcion, ubicacion }) {
  exigir('entregas.registrar');
  return escribir(TABLAS_PARADA, () => rpc('registrar_incidencia', {
    p_id_ruta: idRuta,
    p_id_pedido: idPedido,
    p_datos: { tipo, descripcion, ubicacion: ubicacionParaEnviar(ubicacion) },
  }));
}
