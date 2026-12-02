// Punto de entrada: conexión con Supabase, control de sesión y de estado de cuenta (MOD-01), seguridad de sesión
// (inactividad, recuperación de contraseña), estructura (shell), permisos por rol y enrutamiento por hash.
import * as store from './store.js';
import { ROLES, permite } from './data.js';
import { obtenerCliente, ErrorConfiguracion } from './supabase-client.js';
import { cerrarSesion, registrarAcceso } from './auth.js';
import { vigilarInactividad, fmtEspera, INACTIVIDAD_MS } from './seguridad.js';
import { esc, icon, toast } from './utils.js';
import { renderAcceso, renderEstadoCuenta, consumirIngresoReciente } from './views/acceso.js';
import { renderPedidos } from './views/pedidos.js';
import { renderTrazabilidad } from './views/trazabilidad.js';
import { renderRutas } from './views/rutas.js';
import { renderRepartidor } from './views/repartidor.js';
import { renderReportes } from './views/reportes.js';
import { renderUsuarios } from './views/usuarios.js';

const MODULOS = {
  usuarios: { codigo: 'MOD-01', titulo: 'Gestión de Usuarios y Roles', corto: 'Usuarios', icono: 'users', render: renderUsuarios },
  pedidos: { codigo: 'IU-01', titulo: 'Gestión y Carga de Pedidos', corto: 'Pedidos', icono: 'box', render: renderPedidos },
  rutas: { codigo: 'IU-02', titulo: 'Planificación y Optimización de Rutas', corto: 'Rutas', icono: 'route', render: renderRutas },
  repartidor: { codigo: 'IU-03', titulo: 'Vista Móvil del Repartidor', corto: 'Mis entregas', icono: 'truck', render: renderRepartidor },
  trazabilidad: { codigo: 'IU-04', titulo: 'Trazabilidad y Consulta', corto: 'Trazabilidad', icono: 'search', render: renderTrazabilidad },
  reportes: { codigo: 'IU-05', titulo: 'Reportes e Indicadores', corto: 'Reportes', icono: 'chart', render: renderReportes },
};

const app = document.getElementById('app');

/** Sesión: id del usuario y su perfil ACTIVO (null mientras no haya sesión, se esté cargando o la cuenta no esté activa). */
let usuarioId; // undefined hasta el primer aviso de Supabase Auth
let ultimaSesion = null;
let perfil = null;
let cargandoId = null;
/** Se abrió la app desde el enlace "recuperar contraseña": se pide la nueva clave antes de entrar al panel. */
let modoRecuperacion = /type=recovery/.test(location.hash);
/** Lo que devolvió la vista al pintarse; si trae alActualizar(), los cambios remotos lo usan en vez de re-pintar todo. */
let vistaActual = null;
let vigilancia = null;

function leerHash() {
  const [ruta = '', qs = ''] = location.hash.replace(/^#+\/?/, '').split('?');
  return { ruta, params: new URLSearchParams(qs) };
}

function navegar(ruta, params = {}) {
  const qs = new URLSearchParams(params).toString();
  location.hash = `#/${ruta}${qs ? `?${qs}` : ''}`;
}

// ───────────── Pantallas de sistema ─────────────

function pantallaCarga(mensaje) {
  app.className = 'selector-rol';
  app.innerHTML = `
    <main class="pantalla-estado" aria-busy="true">
      <span class="brand-mark lg">${icon('truck')}</span>
      <span class="spinner" aria-hidden="true"></span>
      <p class="muted">${esc(mensaje)}</p>
    </main>`;
}

function pantallaError(error, { reintentar = true, salir = false } = {}) {
  const config = error instanceof ErrorConfiguracion;
  document.title = 'Error · Logística Urbana';
  app.className = 'selector-rol';
  app.innerHTML = `
    <main class="pantalla-estado">
      <span class="brand-mark lg">${icon('alert')}</span>
      <h1>${config ? 'Falta configurar Supabase' : 'No se pudo conectar con la nube'}</h1>
      <div class="alert alert-error"><div><p>${esc(error.message)}</p></div></div>
      ${config ? `<p class="muted small">Edita <code>js/config.js</code> con la URL y la anon key de tu proyecto
        (Supabase → Project Settings → API) y recarga la página.</p>` : ''}
      <div class="form-actions">
        ${reintentar ? `<button class="btn primary" id="btn-reintentar" type="button">${icon('refresh')} Reintentar</button>` : ''}
        ${salir ? `<button class="btn" id="btn-salir-error" type="button">Cerrar sesión</button>` : ''}
      </div>
    </main>`;
  app.querySelector('#btn-reintentar')?.addEventListener('click', () => location.reload());
  app.querySelector('#btn-salir-error')?.addEventListener('click', () => salirDeLaCuenta());
}

// ───────────── Sesión y estado de la cuenta ─────────────

async function alCambiarSesion(sesion) {
  ultimaSesion = sesion;
  const id = sesion?.user?.id ?? null;
  // Refresco de token u otro evento sin cambio de usuario (o una carga de ese usuario ya en curso).
  if (id === usuarioId && (perfil || !id || cargandoId === id)) return;
  usuarioId = id;
  perfil = null;
  detenerVigilancia();

  if (!id) {
    store.detener();
    vistaActual = null;
    if (!app.querySelector('.acceso')) renderAcceso(app);
    return;
  }
  if (modoRecuperacion) {
    renderAcceso(app, {
      modo: 'nueva-clave',
      alTerminar: () => {
        modoRecuperacion = false;
        usuarioId = undefined;
        toast('Contraseña actualizada.');
        alCambiarSesion(ultimaSesion);
      },
    });
    return;
  }

  pantallaCarga('Verificando tu cuenta…');
  cargandoId = id;
  try {
    const sb = await obtenerCliente();
    const p = await store.cargarPerfil(sb, sesion.user);
    if (usuarioId !== id) return; // cambió la sesión mientras cargaba
    const desdeFormulario = consumirIngresoReciente();

    // RNF01: una cuenta pendiente o suspendida no entra al panel (la base de datos tampoco le muestra datos).
    if (p.estado !== 'activo') {
      if (desdeFormulario) registrarAcceso('ACCESO_DENEGADO');
      store.detener();
      mostrarEstadoCuenta(p);
      return;
    }
    if (desdeFormulario) registrarAcceso('INICIO_SESION');
    pantallaCarga('Cargando datos desde la nube…');
    perfil = await store.iniciar(sb, p);
    if (usuarioId !== id) return;
    iniciarVigilancia();
    render();
  } catch (e) {
    if (usuarioId === id) pantallaError(e, { salir: true });
  } finally {
    if (cargandoId === id) cargandoId = null;
  }
}

function mostrarEstadoCuenta(p) {
  renderEstadoCuenta(app, p, {
    alSalir: () => salirDeLaCuenta(),
    alComprobar: () => {
      usuarioId = undefined;
      alCambiarSesion(ultimaSesion);
    },
  });
}

/** @param {'CIERRE_SESION'|'CIERRE_INACTIVIDAD'} motivo */
async function salirDeLaCuenta(motivo = 'CIERRE_SESION', aviso = '') {
  detenerVigilancia();
  await registrarAcceso(motivo);
  try {
    await cerrarSesion();
  } catch (e) {
    toast(e.message, 'error');
  }
  // onAuthStateChange(SIGNED_OUT) llega después; se adelanta la pantalla de acceso (también sin red).
  usuarioId = null;
  perfil = null;
  store.detener();
  vistaActual = null;
  history.replaceState(null, '', '#/');
  renderAcceso(app, aviso ? { aviso, tipoAviso: 'info' } : {});
}

// Un gestor cambió el rol o el estado de esta cuenta mientras estaba conectada.
store.alCambiarPerfil((p, antes) => {
  if (!perfil) return;
  if (p.estado !== 'activo') {
    detenerVigilancia();
    store.detener();
    perfil = null;
    toast(p.estado === 'suspendido' ? 'Tu cuenta fue suspendida.' : 'Tu cuenta ya no está activa.', 'error', 6000);
    mostrarEstadoCuenta(p);
  } else if (p.rol !== antes.rol) {
    toast(`Tu rol cambió a ${ROLES[p.rol]?.nombre ?? p.rol}.`, 'ok', 6000);
    usuarioId = undefined; // vuelve a cargar con los permisos y datos del nuevo rol
    alCambiarSesion(ultimaSesion);
  }
});

// ───────────── Cierre por inactividad ─────────────

function iniciarVigilancia() {
  detenerVigilancia();
  vigilancia = vigilarInactividad({
    alAvisar: mostrarAvisoInactividad,
    alReanudar: ocultarAvisoInactividad,
    alExpirar: () => {
      ocultarAvisoInactividad();
      salirDeLaCuenta('CIERRE_INACTIVIDAD',
        `Por seguridad, tu sesión se cerró tras ${Math.round(INACTIVIDAD_MS / 60000)} minutos de inactividad. Vuelve a iniciar sesión.`);
    },
  });
}

function detenerVigilancia() {
  vigilancia?.detener();
  vigilancia = null;
  ocultarAvisoInactividad();
}

function mostrarAvisoInactividad(msRestantes) {
  let dlg = document.getElementById('dlg-inactividad');
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.id = 'dlg-inactividad';
    dlg.className = 'dlg-aviso';
    dlg.setAttribute('aria-labelledby', 'dlg-inac-titulo');
    dlg.innerHTML = `
      <div class="dlg-aviso-cuerpo">
        <span class="role-icon">${icon('clock')}</span>
        <h2 id="dlg-inac-titulo">¿Sigues ahí?</h2>
        <p>Por seguridad, tu sesión se cerrará en <strong id="inac-cuenta"></strong> por inactividad.</p>
        <div class="form-actions">
          <button class="btn" type="button" data-inac="salir">${icon('logout')} Cerrar sesión</button>
          <button class="btn primary" type="button" data-inac="seguir">Seguir conectado</button>
        </div>
      </div>`;
    dlg.addEventListener('cancel', (e) => e.preventDefault()); // Esc no cuenta como "seguir"
    dlg.addEventListener('click', (e) => {
      const accion = e.target.closest('[data-inac]')?.dataset.inac;
      if (accion === 'seguir') vigilancia?.reanudar();
      else if (accion === 'salir') salirDeLaCuenta();
    });
    document.body.appendChild(dlg);
  }
  dlg.querySelector('#inac-cuenta').textContent = fmtEspera(msRestantes);
  if (!dlg.open) {
    dlg.showModal();
    dlg.querySelector('[data-inac="seguir"]').focus();
  }
}

function ocultarAvisoInactividad() {
  const dlg = document.getElementById('dlg-inactividad');
  if (dlg?.open) dlg.close();
}

// ───────────── Render ─────────────

function render() {
  if (!perfil || perfil.estado !== 'activo') return;
  const rolId = perfil.rol;
  const rol = ROLES[rolId];

  const { ruta, params } = leerHash();
  if (!rol.modulos.includes(ruta)) {
    if (ruta && MODULOS[ruta]) toast(`El rol ${rol.nombre} no tiene acceso a ${MODULOS[ruta].titulo}.`, 'error');
    history.replaceState(null, '', `#/${rol.modulos[0]}`);
    return render();
  }

  renderShell(rolId, ruta);
  const vista = document.getElementById('vista');
  vistaActual = MODULOS[ruta].render(vista, {
    rolId,
    rol,
    perfil,
    params,
    navegar,
    puede: (m) => rol.modulos.includes(m),
    permite: (accion) => permite(rolId, accion),
  }) ?? null;
  vista.focus({ preventScroll: true });
  pintarEstadoNube(store.estadoNube());
}

const ESTADOS_NUBE = {
  'en-linea': { clase: 'ok', texto: 'En la nube · sincronizado' },
  guardando: { clase: 'sync', texto: 'Guardando en la nube…' },
  conectando: { clase: 'warn', texto: 'Conectando…' },
  'sin-tiempo-real': { clase: 'warn', texto: 'Conectado · sin tiempo real' },
  'sin-conexion': { clase: 'err', texto: 'Sin conexión' },
  desconectado: { clase: 'err', texto: 'Desconectado' },
};

function pintarEstadoNube(e) {
  const clave = e.guardando ? 'guardando' : e.conexion;
  const info = ESTADOS_NUBE[clave] ?? ESTADOS_NUBE.desconectado;
  const hora = e.ultimaSync ? e.ultimaSync.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' }) : '—';
  const detalle = clave === 'sin-tiempo-real'
    ? `Los cambios de otros dispositivos se cargarán al volver a la pestaña o cada 2 min. Última sincronización: ${hora}.`
    : clave === 'sin-conexion'
      ? `Sin internet: no se pueden guardar cambios. Última sincronización: ${hora}.`
      : `Última sincronización: ${hora}.`;
  document.querySelectorAll('[data-estado-nube]').forEach((el) => {
    el.className = `estado-nube ${info.clase}`;
    el.title = detalle;
    el.querySelector('.estado-txt').textContent = info.texto;
  });
}
store.alCambiarEstado(pintarEstadoNube);

function renderShell(rolId, rutaActiva) {
  const rol = ROLES[rolId];
  const mod = MODULOS[rutaActiva];
  const pendientes = permite(rolId, 'usuarios.gestionar') ? store.contarPendientes() : 0;
  document.title = `${mod.titulo} · Logística Urbana`;
  app.className = 'shell';
  app.innerHTML = `
    <header class="topbar">
      <a class="brand" href="#/${rol.modulos[0]}">
        <span class="brand-mark">${icon('truck')}</span>
        <span class="brand-txt"><strong>Logística Urbana</strong><small>Gestión de envíos · PYMEs</small></span>
      </a>
      <div class="topbar-actions">
        <span class="estado-nube" data-estado-nube role="status" aria-live="polite">
          <span class="dot"></span><span class="estado-txt">Conectando…</span>
        </span>
        ${permite(rolId, 'demo.restaurar') ? `
          <button class="btn ghost sm" id="btn-restaurar" type="button" title="Restaurar datos demo en la nube">
            ${icon('refresh')}<span class="hide-sm">Restaurar demo</span>
          </button>` : ''}
        <span class="usuario-activo" title="${esc(perfil.email ?? '')}">
          ${icon(rolId === 'administrador' ? 'shield' : 'user')}
          <span class="usuario-txt"><strong>${esc(perfil.nombre_completo)}</strong><small>${esc(rol.nombre)}</small></span>
        </span>
        <button class="btn ghost sm" id="btn-salir" type="button" title="Cerrar sesión">
          ${icon('logout')}<span class="hide-sm">Salir</span>
        </button>
      </div>
    </header>
    <nav class="sidebar" aria-label="Módulos">
      <p class="nav-title">Módulos</p>
      ${rol.modulos.map((m) => `
        <a class="nav-link ${m === rutaActiva ? 'active' : ''}" href="#/${m}" ${m === rutaActiva ? 'aria-current="page"' : ''}>
          ${icon(MODULOS[m].icono)}
          <span><small>${MODULOS[m].codigo}</small>${esc(MODULOS[m].titulo)}</span>
          ${m === 'usuarios' && pendientes ? `<span class="nav-badge" title="${pendientes} solicitudes pendientes">${pendientes}<span class="sr-only"> pendientes</span></span>` : ''}
        </a>`).join('')}
      <div class="sidebar-foot">
        <span><strong>${esc(perfil.nombre_completo)}</strong><br>${esc(perfil.email ?? '')}</span>
        <span class="chip">${esc(rol.nombre)}</span>
        <button class="link-btn" id="btn-salir-2" type="button">Cerrar sesión</button>
      </div>
    </nav>
    <main id="vista" class="vista" tabindex="-1"></main>`;

  const salir = (e) => {
    e.currentTarget.disabled = true;
    salirDeLaCuenta();
  };
  document.getElementById('btn-salir').addEventListener('click', salir);
  document.getElementById('btn-salir-2').addEventListener('click', salir);
  document.getElementById('btn-restaurar')?.addEventListener('click', async (e) => {
    const ok = confirm('¿Restaurar los datos demo en la nube?\n\nSe borrarán TODOS los pedidos, rutas, entregas e incidencias '
      + 'para todos los usuarios. Las cuentas se conservan.');
    if (!ok) return;
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      await store.restaurarDemo();
      toast('Datos demo restaurados.');
      render();
    } catch (err) {
      toast(err.message, 'error');
      btn.disabled = false;
    }
  });
}

// ───────────── Cambios de otros dispositivos ─────────────
// No se re-pinta mientras el usuario escribe o tiene un diálogo abierto (se perdería lo que está haciendo);
// el re-pintado queda pendiente hasta que suelte el campo o cierre el diálogo.

let renderPendiente = false;

function ocupado() {
  if (app.querySelector('dialog[open]')) return true;
  const a = document.activeElement;
  if (!a || !app.contains(a)) return false;
  if (a.tagName === 'TEXTAREA' || a.isContentEditable) return true;
  return a.tagName === 'INPUT' && !['button', 'submit', 'checkbox', 'radio', 'file', 'range', 'reset'].includes(a.type);
}

function alCambiarDatosRemotos() {
  if (!perfil) return;
  if (ocupado()) {
    renderPendiente = true;
    return;
  }
  renderPendiente = false;
  if (vistaActual?.alActualizar) {
    vistaActual.alActualizar();
    actualizarInsignia();
  } else {
    const y = window.scrollY;
    render();
    window.scrollTo({ top: y });
  }
}

/** Actualiza el contador de solicitudes pendientes del menú sin re-pintar la vista. */
function actualizarInsignia() {
  const enlace = app.querySelector('.nav-link[href="#/usuarios"]');
  if (!enlace) return;
  const n = store.contarPendientes();
  enlace.querySelector('.nav-badge')?.remove();
  if (n) enlace.insertAdjacentHTML('beforeend', `<span class="nav-badge" title="${n} solicitudes pendientes">${n}<span class="sr-only"> pendientes</span></span>`);
}

const revisarPendiente = () => setTimeout(() => renderPendiente && alCambiarDatosRemotos(), 150);
document.addEventListener('focusout', revisarPendiente);
document.addEventListener('close', revisarPendiente, true);

store.alCambiarDatos(alCambiarDatosRemotos);
window.addEventListener('hashchange', render);

// ───────────── Arranque ─────────────

(async function arrancar() {
  pantallaCarga('Conectando con la nube…');
  let sb;
  try {
    sb = await obtenerCliente();
  } catch (e) {
    pantallaError(e, { reintentar: !(e instanceof ErrorConfiguracion) });
    return;
  }
  // Emite INITIAL_SESSION al suscribirse y luego SIGNED_IN / SIGNED_OUT / TOKEN_REFRESHED / PASSWORD_RECOVERY.
  // No se espera dentro del callback (recomendación de supabase-js para evitar bloqueos).
  sb.auth.onAuthStateChange((evento, sesion) => {
    if (evento === 'PASSWORD_RECOVERY') {
      modoRecuperacion = true;
      usuarioId = undefined;
    }
    setTimeout(() => alCambiarSesion(sesion), 0);
  });
})();
