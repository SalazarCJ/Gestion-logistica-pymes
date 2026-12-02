// MOD-01 · Gestión de Usuarios y Roles (coordinador / administrador): aprobar solicitudes, asignar o cambiar roles,
// suspender y reactivar cuentas, vincular fichas de repartidor y consultar la bitácora de seguridad.
import * as store from '../store.js';
import { ROLES, ESTADOS_CUENTA } from '../data.js';
import { esc, icon, toast, fmtFechaHora, normalizar } from '../utils.js';

const VEHICULOS = ['Motocicleta', 'Furgoneta', 'Bicicleta de carga'];
const FILTROS = [
  { id: 'pendiente_aprobacion', texto: 'Pendientes' },
  { id: 'activo', texto: 'Activas' },
  { id: 'suspendido', texto: 'Suspendidas' },
  { id: 'todas', texto: 'Todas' },
];
const ACCIONES = {
  REGISTRO_USUARIO: 'Solicitud de cuenta', ALTA_ADMINISTRADOR_INICIAL: 'Alta de administrador inicial',
  APROBAR_USUARIO: 'Cuenta aprobada', SUSPENDER_USUARIO: 'Cuenta suspendida', REACTIVAR_USUARIO: 'Cuenta reactivada',
  CAMBIAR_ESTADO_USUARIO: 'Cambio de estado', CAMBIAR_ROL: 'Cambio de rol',
  INICIO_SESION: 'Inicio de sesión', CIERRE_SESION: 'Cierre de sesión', CIERRE_INACTIVIDAD: 'Cierre por inactividad',
  ACCESO_DENEGADO: 'Acceso denegado (cuenta no activa)', CAMBIO_CLAVE: 'Cambio de contraseña', RESTAURAR_DEMO: 'Datos demo restaurados',
  INSERT: 'Alta', UPDATE: 'Modificación', DELETE: 'Eliminación',
};
const TABLAS_TXT = {
  perfiles_usuario: 'Cuentas', 'auth.sessions': 'Sesiones', tpedido: 'Pedidos', truta: 'Rutas', tcliente: 'Clientes',
  trepartidor: 'Repartidores', tentrega: 'Entregas', tincidencia: 'Incidencias',
};

/** Estado de la vista que se conserva entre re-pintados. */
const vista = { filtro: null, q: '', soloCuentas: true };

export function renderUsuarios(el, ctx) {
  const yo = ctx.perfil;
  const soyAdmin = ctx.permite('usuarios.asignar_administrador');
  const asignables = Object.keys(ROLES).filter((r) => r !== 'administrador' || soyAdmin);
  // Al entrar al módulo, si hay solicitudes por revisar se muestran primero.
  vista.filtro = store.contarPendientes() ? 'pendiente_aprobacion' : (vista.filtro ?? 'activo');

  el.innerHTML = `
    <div class="page-head">
      <span class="mod-code">MOD-01</span>
      <h1>Gestión de Usuarios y Roles</h1>
      <p class="muted">Aprueba solicitudes, asigna roles y controla qué cuentas pueden acceder al sistema.
        ${soyAdmin ? '' : 'Las cuentas de administrador solo las gestiona un administrador.'}</p>
    </div>
    <section class="resumen-usuarios" id="u-resumen" aria-label="Resumen de cuentas"></section>
    <section class="card">
      <div class="card-head usuarios-toolbar">
        <div class="segmented" role="group" aria-label="Filtrar por estado" id="u-filtros"></div>
        <input type="search" id="u-q" placeholder="Buscar por nombre, correo, DNI o teléfono" aria-label="Buscar usuarios" value="${esc(vista.q)}">
      </div>
      <div id="u-lista" class="usuarios-lista" aria-live="polite"></div>
    </section>
    <section class="card">
      <div class="card-head">
        <h2>${icon('shield')} Bitácora de seguridad</h2>
        <label class="check-inline"><input type="checkbox" id="u-solo-cuentas" ${vista.soloCuentas ? 'checked' : ''}> Solo cuentas y sesiones</label>
      </div>
      <div id="u-bitacora" class="table-wrap"><p class="muted small">Cargando…</p></div>
    </section>
    <dialog class="sheet" id="u-dlg" aria-labelledby="u-dlg-titulo"></dialog>`;

  const $ = (s) => el.querySelector(s);
  const dlg = $('#u-dlg');

  // ───────────── Pintado ─────────────

  function pintar() {
    const todos = store.usuarios();
    const n = (e) => todos.filter((u) => u.estado === e).length;
    $('#u-resumen').innerHTML = [
      ['pendiente_aprobacion', 'Pendientes', 'clock'], ['activo', 'Activas', 'check'], ['suspendido', 'Suspendidas', 'lock'],
    ].map(([e, t, i]) => `
      <button type="button" class="resumen-u ${ESTADOS_CUENTA[e].clase} ${vista.filtro === e ? 'activo' : ''}" data-filtro="${e}">
        ${icon(i)}<span><b>${n(e)}</b> ${t}</span>
      </button>`).join('') + `<span class="resumen-u neutro">${icon('users')}<span><b>${todos.length}</b> cuentas</span></span>`;

    $('#u-filtros').innerHTML = FILTROS.map((f) => `
      <button type="button" data-filtro="${f.id}" aria-pressed="${vista.filtro === f.id}">${f.texto}${f.id === 'pendiente_aprobacion' && n(f.id) ? ` <span class="nav-badge">${n(f.id)}</span>` : ''}</button>`).join('');

    const q = normalizar(vista.q);
    const lista = todos
      .filter((u) => vista.filtro === 'todas' || u.estado === vista.filtro)
      .filter((u) => !q || [u.nombre_completo, u.email, u.dni, u.telefono].some((x) => normalizar(x).includes(q)))
      .sort((a, b) => (a.estado === 'pendiente_aprobacion' ? new Date(a.creado_en) - new Date(b.creado_en) : 0)
        || a.nombre_completo.localeCompare(b.nombre_completo, 'es'));

    $('#u-lista').innerHTML = lista.length ? lista.map(htmlUsuario).join('') : `
      <div class="empty-box">${icon('users', 'lg')}
        <p><strong>${vista.filtro === 'pendiente_aprobacion' && !q ? 'No hay solicitudes pendientes' : 'Sin resultados'}</strong></p>
        <p class="muted small">${vista.filtro === 'pendiente_aprobacion' && !q ? 'Las cuentas nuevas aparecerán aquí para su revisión.' : 'Prueba con otro filtro o búsqueda.'}</p>
      </div>`;
  }

  const iniciales = (nombre) => nombre.split(' ').slice(0, 2).map((p) => p[0]).join('').toUpperCase();

  /** ¿Puede el usuario actual modificar esta cuenta? Devuelve el motivo si no. */
  function bloqueo(u) {
    if (u.id === yo.id) return 'Tu cuenta';
    if (u.rol === 'administrador' && !soyAdmin) return 'Solo un administrador puede modificarla';
    return '';
  }

  function htmlUsuario(u) {
    const est = ESTADOS_CUENTA[u.estado];
    const ficha = store.repartidorDeCuenta(u.id);
    const pendiente = u.estado === 'pendiente_aprobacion';
    const rolMostrado = pendiente ? (u.rol_solicitado ?? u.rol) : u.rol;
    const motivoBloqueo = bloqueo(u);
    const dato = (t, v) => `<div><dt>${t}</dt><dd>${v}</dd></div>`;
    const acciones = motivoBloqueo ? `<span class="chip">${icon(u.id === yo.id ? 'user' : 'lock')} ${esc(motivoBloqueo)}</span>` : pendiente ? `
        <button class="btn sm danger-ghost" type="button" data-accion="rechazar" data-id="${u.id}">${icon('x')} Rechazar</button>
        <button class="btn sm primary" type="button" data-accion="aprobar" data-id="${u.id}">${icon('check')} Aprobar…</button>` : u.estado === 'activo' ? `
        ${u.rol === 'repartidor' ? `<button class="btn sm" type="button" data-accion="ficha" data-id="${u.id}">${icon('truck')} Ficha…</button>` : ''}
        <button class="btn sm danger-ghost" type="button" data-accion="suspender" data-id="${u.id}">${icon('lock')} Suspender…</button>
        <button class="btn sm" type="button" data-accion="rol" data-id="${u.id}">${icon('users')} Cambiar rol…</button>` : `
        <button class="btn sm" type="button" data-accion="rol" data-id="${u.id}">${icon('users')} Cambiar rol…</button>
        <button class="btn sm primary" type="button" data-accion="reactivar" data-id="${u.id}">${icon('refresh')} Reactivar</button>`;
    return `
      <article class="usuario-card estado-${est.clase}" aria-label="${esc(u.nombre_completo)}">
        <header>
          <span class="avatar" aria-hidden="true">${esc(iniciales(u.nombre_completo))}</span>
          <div class="usuario-id">
            <strong>${esc(u.nombre_completo)}</strong>
            <span class="muted small">${esc(u.email ?? '')}</span>
          </div>
          <span class="badge estado-${est.clase}">${esc(est.nombre)}</span>
        </header>
        <dl class="usuario-datos">
          ${dato(pendiente ? 'Rol solicitado' : 'Rol', `${icon(ROLES[rolMostrado]?.icono ?? 'user')} ${esc(ROLES[rolMostrado]?.nombre ?? rolMostrado)}`)}
          ${dato('Celular', u.telefono ? `<a href="tel:${esc(u.telefono)}">${esc(u.telefono)}</a>` : '<span class="muted">—</span>')}
          ${u.dni || rolMostrado === 'repartidor' ? dato('DNI', u.dni ? esc(u.dni) : '<span class="muted">—</span>') : ''}
          ${rolMostrado === 'repartidor' ? dato('Ficha de repartidor', ficha
            ? `${esc(ficha.nombre)} <span class="muted">· ${esc(ficha.vehiculo)}${ficha.dni ? ` · DNI ${esc(ficha.dni)}` : ''}</span>${ficha.dni && u.dni && ficha.dni !== u.dni ? ` <span class="badge estado-warn">DNI distinto</span>` : ''}`
            : '<span class="txt-err">Sin vincular</span>') : ''}
          ${dato(pendiente ? 'Solicitada' : 'Último acceso', pendiente ? fmtFechaHora(u.creado_en) : (u.ultimo_acceso ? fmtFechaHora(u.ultimo_acceso) : '<span class="muted">Nunca</span>'))}
          ${u.estado === 'suspendido' && u.motivo_estado ? dato('Motivo', esc(u.motivo_estado)) : ''}
        </dl>
        <footer class="usuario-acciones">${acciones}</footer>
      </article>`;
  }

  async function pintarBitacora() {
    const cont = $('#u-bitacora');
    try {
      const filas = await store.listarAuditoria({ limite: 50, soloCuentas: vista.soloCuentas });
      if (!cont.isConnected) return;
      cont.innerHTML = filas.length ? `
        <table class="rep-table bitacora">
          <thead><tr><th>Fecha y hora</th><th>Acción</th><th>Realizada por</th><th>Registro</th><th>Detalle</th></tr></thead>
          <tbody>${filas.map((f) => `
            <tr>
              <td class="nowrap">${fmtFechaHora(f.fecha_hora)}</td>
              <td><span class="badge accion-${/DENEGADO|SUSPENDER|DELETE/.test(f.accion) ? 'err' : /APROBAR|REACTIVAR|INICIO/.test(f.accion) ? 'ok' : 'neutro'}">${esc(ACCIONES[f.accion] ?? f.accion)}</span></td>
              <td>${esc(f.usuario ?? 'Sistema')}</td>
              <td>${esc(TABLAS_TXT[f.tabla] ?? f.tabla ?? '')} <span class="mono small">${esc(f.registro ?? '')}</span></td>
              <td class="small">${esc(resumenDetalle(f))}</td>
            </tr>`).join('')}</tbody>
        </table>` : '<p class="muted small">Sin registros.</p>';
    } catch (e) {
      if (cont.isConnected) cont.innerHTML = `<p class="txt-err small">${esc(e.message)}</p>`;
    }
  }

  function resumenDetalle(f) {
    const d = f.detalle ?? {};
    if (f.tabla === 'perfiles_usuario') {
      const partes = [];
      if (d.rol_antes && d.rol_antes !== d.rol) partes.push(`Rol: ${ROLES[d.rol_antes]?.nombre ?? d.rol_antes} → ${ROLES[d.rol]?.nombre ?? d.rol}`);
      else if (d.rol) partes.push(`Rol: ${ROLES[d.rol]?.nombre ?? d.rol}`);
      if (d.estado_antes && d.estado_antes !== d.estado) partes.push(`${ESTADOS_CUENTA[d.estado_antes]?.nombre ?? d.estado_antes} → ${ESTADOS_CUENTA[d.estado]?.nombre ?? d.estado}`);
      if (d.motivo) partes.push(`Motivo: ${d.motivo}`);
      return partes.join(' · ');
    }
    if (f.tabla === 'auth.sessions') return [d.dispositivo, d.estado_cuenta && d.estado_cuenta !== 'activo' ? ESTADOS_CUENTA[d.estado_cuenta]?.nombre : ''].filter(Boolean).join(' · ');
    if (f.accion === 'UPDATE') {
      return Object.entries(d).slice(0, 3).map(([k, v]) => `${k}: ${fmtValor(v?.antes)} → ${fmtValor(v?.despues)}`).join(' · ');
    }
    if (f.accion === 'RESTAURAR_DEMO') return `${d.pedidos ?? '?'} pedidos · ${d.rutas ?? '?'} rutas`;
    return d.codigo ?? d.nombre ?? '';
  }
  const fmtValor = (v) => (v == null ? '∅' : String(v).length > 24 ? `${String(v).slice(0, 22)}…` : String(v));

  // ───────────── Diálogos ─────────────

  function abrir(html) {
    dlg.innerHTML = html;
    dlg.showModal();
    dlg.querySelector('select, textarea, input')?.focus();
  }

  const cabecera = (u, titulo) => `
    <header class="sheet-head">
      <div>
        <p class="eyebrow">${titulo}</p>
        <h2 id="u-dlg-titulo">${esc(u.nombre_completo)}</h2>
        <p class="muted small">${esc(u.email ?? '')}${u.telefono ? ` · ${esc(u.telefono)}` : ''}${u.dni ? ` · DNI ${esc(u.dni)}` : ''}</p>
      </div>
      <button type="button" class="icon-btn" data-cerrar aria-label="Cerrar">${icon('x')}</button>
    </header>`;

  /** Selector de ficha: libres + la vinculada + crear nueva. Prioriza la que coincide por DNI/teléfono. */
  function htmlFicha(u) {
    const actual = store.repartidorDeCuenta(u.id);
    const libres = store.tabla('Trepartidor').filter((r) => !r.id_usuario || r.id_usuario === u.id);
    const coincide = (r) => (u.dni && r.dni === u.dni) || (u.telefono && r.telefono === u.telefono);
    const sugerida = actual ?? libres.find(coincide);
    return `
      <fieldset class="ficha-fieldset" id="u-ficha">
        <legend>Ficha de repartidor</legend>
        <div class="field">
          <label for="u-id-rep">Vincular con</label>
          <select id="u-id-rep">
            ${libres.map((r) => `<option value="${r.id_repartidor}" ${r === sugerida ? 'selected' : ''}>${esc(r.nombre)} · ${esc(r.vehiculo)}${r.dni ? ` · DNI ${esc(r.dni)}` : ''}${coincide(r) ? ' ✓ coincide' : ''}${r.id_usuario === u.id ? ' (actual)' : ''}</option>`).join('')}
            <option value="nueva" ${sugerida ? '' : 'selected'}>➕ Crear ficha nueva con los datos de la cuenta</option>
          </select>
          <p class="hint">Verifica que el DNI y el teléfono coincidan con la ficha antes de aprobar.</p>
        </div>
        <div class="form-grid" id="u-nueva-ficha" ${sugerida ? 'hidden' : ''}>
          <div class="field"><label for="u-vehiculo">Vehículo</label>
            <select id="u-vehiculo">${VEHICULOS.map((v) => `<option>${v}</option>`).join('')}</select></div>
          <div class="field"><label for="u-placa">Placa <span class="muted">(opcional)</span></label>
            <input id="u-placa" maxlength="10" autocomplete="off" placeholder="ABC-123"></div>
        </div>
      </fieldset>`;
  }

  function leerFicha() {
    const sel = dlg.querySelector('#u-id-rep');
    if (!sel) return {};
    if (sel.value === 'nueva') {
      const placa = dlg.querySelector('#u-placa').value.trim().toUpperCase();
      if (placa && !/^[A-Z0-9-]{5,10}$/.test(placa)) throw new Error('Placa no válida (letras, números y guion).');
      return { nueva_ficha: { vehiculo: dlg.querySelector('#u-vehiculo').value, placa } };
    }
    return { id_repartidor: Number(sel.value) };
  }

  /** Aprobar o cambiar rol: rol + (si es repartidor) ficha. */
  function dialogoRol(u, aprobar) {
    const rolInicial = aprobar ? (u.rol_solicitado ?? u.rol) : u.rol;
    abrir(`
      <form class="sheet-form" novalidate>
        ${cabecera(u, aprobar ? 'Aprobar solicitud' : 'Cambiar rol')}
        <div class="field">
          <label for="u-rol">Rol ${aprobar ? 'que tendrá la cuenta' : 'nuevo'}</label>
          <select id="u-rol">
            ${asignables.map((r) => `<option value="${r}" ${r === rolInicial ? 'selected' : ''}>${esc(ROLES[r].nombre)}${aprobar && r === u.rol_solicitado ? ' (solicitado)' : ''}</option>`).join('')}
          </select>
          <p class="hint" id="u-rol-desc">${esc(ROLES[rolInicial]?.descripcion ?? '')}</p>
        </div>
        <div id="u-ficha-wrap">${rolInicial === 'repartidor' ? htmlFicha(u) : ''}</div>
        ${aprobar ? '' : '<p class="muted small">El cambio se aplica de inmediato: si el usuario está conectado, su menú y permisos se actualizan.</p>'}
        <p class="field-error" id="u-err" role="alert"></p>
        <footer class="sheet-foot form-actions">
          <button class="btn" type="button" data-cerrar>Cancelar</button>
          <button class="btn primary" type="submit">${icon('check')} ${aprobar ? 'Aprobar y activar' : 'Guardar rol'}</button>
        </footer>
      </form>`);
    const selRol = dlg.querySelector('#u-rol');
    selRol.addEventListener('change', () => {
      dlg.querySelector('#u-rol-desc').textContent = ROLES[selRol.value]?.descripcion ?? '';
      dlg.querySelector('#u-ficha-wrap').innerHTML = selRol.value === 'repartidor' ? htmlFicha(u) : '';
    });
    enviar(async () => {
      const cambios = { rol: selRol.value, ...(selRol.value === 'repartidor' ? leerFicha() : {}) };
      if (aprobar) cambios.estado = 'activo';
      if (selRol.value === 'administrador' && !confirm(`¿Dar rol de ADMINISTRADOR a ${u.nombre_completo}? Tendrá control total del sistema.`)) return false;
      await store.gestionarUsuario(u.id, cambios);
      toast(aprobar ? `Cuenta de ${u.nombre_completo} aprobada como ${ROLES[selRol.value].nombre}.` : `Rol actualizado: ${ROLES[selRol.value].nombre}.`);
      return true;
    });
  }

  function dialogoFicha(u) {
    abrir(`
      <form class="sheet-form" novalidate>
        ${cabecera(u, 'Ficha de repartidor')}
        ${htmlFicha(u)}
        <p class="field-error" id="u-err" role="alert"></p>
        <footer class="sheet-foot form-actions">
          <button class="btn" type="button" data-cerrar>Cancelar</button>
          <button class="btn primary" type="submit">${icon('check')} Guardar vínculo</button>
        </footer>
      </form>`);
    enviar(async () => {
      await store.gestionarUsuario(u.id, leerFicha());
      toast('Ficha de repartidor vinculada.');
      return true;
    });
  }

  /** Suspender una cuenta activa o rechazar una solicitud: exige motivo. */
  function dialogoSuspender(u, rechazar) {
    abrir(`
      <form class="sheet-form" novalidate>
        ${cabecera(u, rechazar ? 'Rechazar solicitud' : 'Suspender cuenta')}
        <div class="field">
          <label for="u-motivo">Motivo <span class="req" aria-hidden="true">*</span></label>
          <textarea id="u-motivo" maxlength="200" rows="3" placeholder="${rechazar ? 'Ej. No pertenece a la empresa.' : 'Ej. Fin de contrato.'}"></textarea>
          <p class="hint">El usuario verá este motivo al intentar ingresar. Queda registrado en la bitácora.</p>
        </div>
        <p class="field-error" id="u-err" role="alert"></p>
        <footer class="sheet-foot form-actions">
          <button class="btn" type="button" data-cerrar>Cancelar</button>
          <button class="btn danger" type="submit">${icon('lock')} ${rechazar ? 'Rechazar' : 'Suspender'}</button>
        </footer>
      </form>`);
    enviar(async () => {
      const motivo = dlg.querySelector('#u-motivo').value.trim().replace(/\s+/g, ' ');
      if (motivo.length < 5) throw new Error('Escribe el motivo (mínimo 5 caracteres).');
      await store.gestionarUsuario(u.id, { estado: 'suspendido', motivo: rechazar ? `Solicitud rechazada: ${motivo}` : motivo });
      toast(rechazar ? 'Solicitud rechazada.' : `Cuenta de ${u.nombre_completo} suspendida.`);
      return true;
    });
  }

  /** Envío del diálogo: un solo envío a la vez, errores dentro del diálogo. */
  function enviar(tarea) {
    const form = dlg.querySelector('form');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (form.dataset.enviando) return;
      form.dataset.enviando = '1';
      const btn = form.querySelector('[type="submit"]');
      const texto = btn.innerHTML;
      btn.disabled = true;
      btn.textContent = 'Guardando…';
      dlg.querySelector('#u-err').textContent = '';
      try {
        if (await tarea()) {
          dlg.close();
          pintar();
          pintarBitacora();
        }
      } catch (err) {
        dlg.querySelector('#u-err').textContent = err.message;
      } finally {
        delete form.dataset.enviando;
        btn.disabled = false;
        btn.innerHTML = texto;
      }
    });
  }

  // ───────────── Eventos ─────────────

  dlg.addEventListener('click', (e) => {
    if (e.target === dlg || e.target.closest('[data-cerrar]')) dlg.close();
  });
  dlg.addEventListener('change', (e) => {
    if (e.target.id === 'u-id-rep') dlg.querySelector('#u-nueva-ficha').hidden = e.target.value !== 'nueva';
  });

  el.addEventListener('click', async (e) => {
    const f = e.target.closest('[data-filtro]');
    if (f) {
      vista.filtro = f.dataset.filtro;
      pintar();
      return;
    }
    const b = e.target.closest('[data-accion][data-id]');
    if (!b) return;
    const u = store.usuarios().find((x) => x.id === b.dataset.id);
    if (!u || bloqueo(u)) return;
    const accion = b.dataset.accion;
    if (accion === 'aprobar') dialogoRol(u, true);
    else if (accion === 'rol') dialogoRol(u, false);
    else if (accion === 'ficha') dialogoFicha(u);
    else if (accion === 'suspender') dialogoSuspender(u, false);
    else if (accion === 'rechazar') dialogoSuspender(u, true);
    else if (accion === 'reactivar') {
      b.disabled = true;
      try {
        await store.gestionarUsuario(u.id, { estado: 'activo' });
        toast(`Cuenta de ${u.nombre_completo} reactivada.`);
        pintar();
        pintarBitacora();
      } catch (err) {
        toast(err.message, 'error', 6000);
        b.disabled = false;
      }
    }
  });
  $('#u-q').addEventListener('input', (e) => {
    vista.q = e.target.value;
    pintar();
  });
  $('#u-solo-cuentas').addEventListener('change', (e) => {
    vista.soloCuentas = e.target.checked;
    pintarBitacora();
  });

  pintar();
  pintarBitacora();

  // Cambios remotos (nuevas solicitudes, otro gestor aprobó…): se actualiza la lista sin cerrar nada.
  return {
    alActualizar() {
      pintar();
      pintarBitacora();
    },
  };
}
