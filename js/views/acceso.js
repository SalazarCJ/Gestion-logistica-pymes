// MOD-01 · Pantallas de acceso: Iniciar sesión, Solicitar cuenta (registro), Recuperar contraseña,
// Nueva contraseña (desde el enlace del correo) y aviso de cuenta pendiente/suspendida.
import { ROLES, ROLES_SOLICITABLES, ESTADOS_CUENTA } from '../data.js';
import { iniciarSesion, registrarse, recuperarClave, actualizarClave, registrarAcceso, ErrorCredenciales } from '../auth.js';
import { validarNombre, validarCorreo, validarTelefono, validarDNI, evaluarClave, REGLAS_CLAVE } from '../validacion.js';
import { esperaRestante, registrarFallo, registrarExito, fmtEspera, MAX_INTENTOS } from '../seguridad.js';
import { esc, icon } from '../utils.js';

const TITULOS = {
  ingresar: 'Iniciar sesión', registro: 'Solicitar cuenta', recuperar: 'Recuperar contraseña', 'nueva-clave': 'Nueva contraseña',
};

let temporizador = null;
/** El último inicio de sesión vino del formulario (app.js lo usa para registrarlo en la bitácora). */
let ingresoDesdeFormulario = false;
export function consumirIngresoReciente() {
  const v = ingresoDesdeFormulario;
  ingresoDesdeFormulario = false;
  return v;
}

/**
 * @param {HTMLElement} app
 * @param {{ modo?: keyof TITULOS, aviso?: string, tipoAviso?: 'ok'|'error'|'info', alTerminar?: () => void }} opciones
 */
export function renderAcceso(app, { modo = 'ingresar', aviso = '', tipoAviso = 'ok', alTerminar } = {}) {
  clearInterval(temporizador);
  document.title = `${TITULOS[modo]} · Logística Urbana`;
  app.className = 'selector-rol';
  const pestanas = modo === 'ingresar' || modo === 'registro';
  app.innerHTML = `
    <main class="acceso">
      <div class="role-picker-head">
        <span class="brand-mark lg">${icon('truck')}</span>
        <h1>Sistema de Gestión Inteligente de Envíos y Logística Urbana</h1>
        <p class="muted">Para PYMEs · Acceso seguro</p>
      </div>
      <section class="card acceso-card">
        ${pestanas ? `
          <div class="tabs" role="tablist" aria-label="Acceso">
            <button role="tab" type="button" data-modo="ingresar" aria-selected="${modo === 'ingresar'}">${icon('lock')} Iniciar sesión</button>
            <button role="tab" type="button" data-modo="registro" aria-selected="${modo === 'registro'}">${icon('plus')} Solicitar cuenta</button>
          </div>` : `<h2 class="acceso-titulo">${icon(modo === 'recuperar' ? 'mail' : 'lock')} ${TITULOS[modo]}</h2>`}
        <div id="acceso-aviso" aria-live="polite">${aviso ? alerta(tipoAviso, aviso) : ''}</div>
        ${{ ingresar: htmlIngreso, registro: htmlRegistro, recuperar: htmlRecuperar, 'nueva-clave': htmlNuevaClave }[modo]()}
      </section>
      <p class="muted small center">${icon('shield')} Acceso controlado por roles · Cada acción se valida también en la base de datos.</p>
    </main>`;

  app.querySelector('.tabs')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-modo]');
    if (b && b.dataset.modo !== modo) renderAcceso(app, { modo: b.dataset.modo });
  });
  app.querySelectorAll('[data-ir]').forEach((b) => b.addEventListener('click', () => renderAcceso(app, { modo: b.dataset.ir })));

  const form = app.querySelector('form');
  montarComunes(form);
  ({ ingresar: montarIngreso, registro: montarRegistro, recuperar: montarRecuperar, 'nueva-clave': montarNuevaClave }[modo])(app, form, alTerminar);
  form.querySelector('input:not([type="checkbox"])')?.focus();
}

/** Aviso para cuentas que no pueden entrar al panel (pendiente de aprobación o suspendida). */
export function renderEstadoCuenta(app, perfil, { alSalir, alComprobar }) {
  clearInterval(temporizador);
  const estado = ESTADOS_CUENTA[perfil.estado] ?? { nombre: perfil.estado, clase: 'warn' };
  const pendiente = perfil.estado === 'pendiente_aprobacion';
  document.title = `Cuenta ${estado.nombre.toLowerCase()} · Logística Urbana`;
  app.className = 'selector-rol';
  app.innerHTML = `
    <main class="pantalla-estado estado-cuenta">
      <span class="brand-mark lg ${pendiente ? '' : 'peligro'}">${icon(pendiente ? 'clock' : 'lock')}</span>
      <h1>${pendiente ? 'Tu cuenta está pendiente de aprobación' : 'Tu cuenta está suspendida'}</h1>
      <div class="card ficha-cuenta">
        <dl>
          <div><dt>Usuario</dt><dd>${esc(perfil.nombre_completo)}</dd></div>
          <div><dt>Correo</dt><dd>${esc(perfil.email ?? '')}</dd></div>
          <div><dt>Rol ${pendiente ? 'solicitado' : ''}</dt><dd>${esc(ROLES[perfil.rol_solicitado ?? perfil.rol]?.nombre ?? perfil.rol)}</dd></div>
          <div><dt>Estado</dt><dd><span class="badge estado-${estado.clase}">${esc(estado.nombre)}</span></dd></div>
          ${!pendiente && perfil.motivo_estado ? `<div><dt>Motivo</dt><dd>${esc(perfil.motivo_estado)}</dd></div>` : ''}
        </dl>
      </div>
      <p class="muted">${pendiente
        ? 'Un coordinador o administrador debe revisar y aprobar tu solicitud antes de que puedas acceder al sistema. '
          + (perfil.rol_solicitado === 'repartidor' ? 'Como repartidor, también validará tu ficha (DNI y teléfono). ' : '')
          + 'Vuelve a intentarlo más tarde.'
        : 'No puedes acceder al sistema mientras tu cuenta esté suspendida. Comunícate con el administrador.'}</p>
      <div class="form-actions">
        <button class="btn primary" type="button" id="btn-comprobar">${icon('refresh')} Volver a comprobar</button>
        <button class="btn" type="button" id="btn-salir-estado">${icon('logout')} Cerrar sesión</button>
      </div>
    </main>`;
  app.querySelector('#btn-comprobar').addEventListener('click', (e) => {
    e.currentTarget.disabled = true;
    alComprobar();
  });
  app.querySelector('#btn-salir-estado').addEventListener('click', (e) => {
    e.currentTarget.disabled = true;
    alSalir();
  });
}

// ───────────── Plantillas ─────────────

const alerta = (tipo, texto) => `
  <div class="alert alert-${tipo === 'info' ? 'info' : tipo}" role="${tipo === 'error' ? 'alert' : 'status'}">
    ${icon(tipo === 'error' ? 'alert' : tipo === 'info' ? 'clock' : 'check')}<div><p>${esc(texto)}</p></div>
  </div>`;

function campo(id, etiqueta, control, ayuda = '') {
  return `
    <div class="field" data-campo="${id}">
      <label for="${id}">${etiqueta}</label>
      ${control}
      ${ayuda ? `<p class="hint" id="h-${id}">${ayuda}</p>` : ''}
      <p class="field-error" id="e-${id}" aria-live="polite"></p>
    </div>`;
}

const inputClave = (id, autocomplete, extra = '') => `
  <div class="clave-wrap">
    <input id="${id}" name="${id}" type="password" autocomplete="${autocomplete}" maxlength="72" required
      aria-describedby="e-${id}${extra}" spellcheck="false" autocapitalize="off">
    <button type="button" class="ver-clave" data-ver="${id}" aria-label="Mostrar contraseña" aria-pressed="false">${icon('eye')}</button>
  </div>`;

const medidor = () => `
  <div class="medidor" aria-hidden="true"><span class="medidor-barra" id="medidor-barra"></span></div>
  <p class="medidor-txt small" id="medidor-txt" aria-live="polite"></p>
  <ul class="reglas-clave" id="reglas-clave" aria-label="Requisitos de la contraseña">
    ${REGLAS_CLAVE.map((r) => `<li data-regla="${r.id}">${icon('x')}<span>${r.texto}</span></li>`).join('')}
  </ul>`;

function htmlIngreso() {
  return `
    <form class="acceso-form" novalidate>
      ${campo('a-correo', 'Correo electrónico', '<input id="a-correo" name="correo" type="email" autocomplete="username" inputmode="email" maxlength="254" required>')}
      ${campo('a-clave', 'Contraseña', inputClave('a-clave', 'current-password'))}
      <div class="fila-acceso">
        <button type="button" class="link-btn" data-ir="recuperar">¿Olvidaste tu contraseña?</button>
      </div>
      <p class="field-error" id="e-general" role="alert"></p>
      <button class="btn primary lg block" type="submit">${icon('lock')} Iniciar sesión</button>
    </form>`;
}

function htmlRegistro() {
  return `
    <form class="acceso-form" novalidate>
      <div class="alert alert-info"><div><p>Tu solicitud quedará <strong>pendiente de aprobación</strong>. Los roles de Coordinador y
        Administrador solo los asigna un administrador.</p></div></div>
      ${campo('r-nombre', 'Nombre completo', '<input id="r-nombre" name="nombre" autocomplete="name" maxlength="80" required>', 'Nombres y apellidos, solo letras.')}
      ${campo('r-correo', 'Correo electrónico', '<input id="r-correo" name="correo" type="email" autocomplete="email" inputmode="email" maxlength="254" required>')}
      ${campo('r-telefono', 'Celular', '<input id="r-telefono" name="telefono" type="tel" autocomplete="tel" inputmode="numeric" maxlength="16" placeholder="987 654 321" required>', 'Se aceptan espacios y el prefijo +51.')}
      ${campo('r-rol', 'Rol solicitado', `
        <select id="r-rol" name="rol" required>
          <option value="">Selecciona…</option>
          ${ROLES_SOLICITABLES.map((id) => `<option value="${id}">${esc(ROLES[id].nombre)}</option>`).join('')}
        </select>`, '<span id="r-rol-desc">Define a qué módulos tendrás acceso una vez aprobado.</span>')}
      <div id="r-extra-repartidor" hidden>
        ${campo('r-dni', 'DNI', '<input id="r-dni" name="dni" inputmode="numeric" autocomplete="off" maxlength="8">',
          'Debe coincidir con tu ficha de repartidor registrada por la empresa.')}
      </div>
      ${campo('r-clave', 'Contraseña', inputClave('r-clave', 'new-password', ' medidor-txt') + medidor())}
      ${campo('r-clave2', 'Confirmar contraseña', inputClave('r-clave2', 'new-password'))}
      <label class="check-terminos">
        <input type="checkbox" id="r-terminos" name="terminos" required>
        <span>Acepto el tratamiento de mis datos personales para fines operativos de la empresa (Ley N.° 29733).</span>
      </label>
      <p class="field-error" id="e-r-terminos"></p>
      <p class="field-error" id="e-general" role="alert"></p>
      <button class="btn primary lg block" type="submit">Enviar solicitud</button>
    </form>`;
}

function htmlRecuperar() {
  return `
    <form class="acceso-form" novalidate>
      <p class="muted small">Escribe el correo de tu cuenta. Te enviaremos un enlace para crear una nueva contraseña.</p>
      ${campo('p-correo', 'Correo electrónico', '<input id="p-correo" name="correo" type="email" autocomplete="email" inputmode="email" maxlength="254" required>')}
      <p class="field-error" id="e-general" role="alert"></p>
      <button class="btn primary lg block" type="submit">${icon('mail')} Enviar enlace</button>
      <button type="button" class="link-btn center" data-ir="ingresar">Volver a iniciar sesión</button>
    </form>`;
}

function htmlNuevaClave() {
  return `
    <form class="acceso-form" novalidate>
      <p class="muted small">Crea una contraseña nueva para tu cuenta.</p>
      ${campo('r-clave', 'Nueva contraseña', inputClave('r-clave', 'new-password', ' medidor-txt') + medidor())}
      ${campo('r-clave2', 'Confirmar contraseña', inputClave('r-clave2', 'new-password'))}
      <p class="field-error" id="e-general" role="alert"></p>
      <button class="btn primary lg block" type="submit">Guardar contraseña</button>
    </form>`;
}

// ───────────── Comportamiento común ─────────────

function marcar(form, id, error) {
  const p = form.querySelector(`#e-${id}`);
  if (p) p.textContent = error;
  const input = form.querySelector(`#${id}`);
  if (input) {
    if (error) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }
}

/** Marca todos los errores; enfoca el primero. @returns {boolean} si no hay errores */
function marcarTodos(form, errores) {
  for (const [id, err] of Object.entries(errores)) marcar(form, id, err);
  const primero = Object.entries(errores).find(([id, err]) => err && id !== 'general');
  if (primero) form.querySelector(`#${primero[0]}`)?.focus();
  return !Object.values(errores).some(Boolean);
}

function montarComunes(form) {
  // Mostrar / ocultar contraseña
  form.addEventListener('click', (e) => {
    const b = e.target.closest('[data-ver]');
    if (!b) return;
    const input = form.querySelector(`#${b.dataset.ver}`);
    const ver = input.type === 'password';
    input.type = ver ? 'text' : 'password';
    b.setAttribute('aria-pressed', String(ver));
    b.setAttribute('aria-label', ver ? 'Ocultar contraseña' : 'Mostrar contraseña');
    b.innerHTML = icon(ver ? 'eye-off' : 'eye');
    input.focus();
  });
  // Al corregir un campo se borra su error (se vuelve a validar al salir del campo o al enviar).
  form.addEventListener('input', (e) => {
    if (e.target.id && e.target.getAttribute('aria-invalid')) marcar(form, e.target.id, '');
  });
}

/**
 * Ejecuta el envío una sola vez: desactiva el botón y el formulario mientras dura (evita envíos duplicados).
 * @returns {Promise<boolean>} true si terminó sin error
 */
async function enviando(form, texto, tarea) {
  if (form.dataset.enviando) return false;
  form.dataset.enviando = '1';
  const btn = form.querySelector('[type="submit"]');
  const original = btn.innerHTML;
  btn.disabled = true;
  btn.setAttribute('aria-busy', 'true');
  btn.innerHTML = `<span class="spinner sm" aria-hidden="true"></span> ${esc(texto)}`;
  try {
    await tarea();
    return true;
  } catch (e) {
    marcar(form, 'general', e.message);
    return false;
  } finally {
    delete form.dataset.enviando;
    if (btn.isConnected) {
      btn.disabled = false;
      btn.removeAttribute('aria-busy');
      btn.innerHTML = original;
    }
  }
}

/** Medidor de fortaleza + lista de requisitos + coincidencia de la confirmación. */
function montarClaveNueva(form, datosPersonales = () => ({})) {
  const clave = form.querySelector('#r-clave');
  const clave2 = form.querySelector('#r-clave2');
  const barra = form.querySelector('#medidor-barra');
  const txt = form.querySelector('#medidor-txt');
  const pintar = () => {
    const r = evaluarClave(clave.value, datosPersonales());
    barra.style.width = clave.value ? `${(r.puntaje + 1) * 20}%` : '0';
    barra.dataset.nivel = String(r.puntaje);
    txt.textContent = clave.value ? `Seguridad: ${r.nivel}` : '';
    for (const li of form.querySelectorAll('[data-regla]')) {
      const ok = r.cumple[li.dataset.regla];
      li.classList.toggle('ok', ok);
      li.querySelector('.ico').outerHTML = icon(ok ? 'check' : 'x');
    }
    if (clave2.value && clave2.getAttribute('aria-invalid')) validarConfirmacion();
    return r;
  };
  const validarConfirmacion = () => {
    const err = !clave2.value ? 'Repite la contraseña.' : clave2.value !== clave.value ? 'Las contraseñas no coinciden.' : '';
    marcar(form, 'r-clave2', err);
    return err;
  };
  clave.addEventListener('input', pintar);
  clave.addEventListener('blur', () => clave.value && marcar(form, 'r-clave', evaluarClave(clave.value, datosPersonales()).error));
  clave2.addEventListener('blur', () => clave2.value && validarConfirmacion());
  clave2.addEventListener('input', () => clave2.value.length >= clave.value.length && validarConfirmacion());
  return {
    errores: () => ({ 'r-clave': evaluarClave(clave.value, datosPersonales()).error, 'r-clave2': validarConfirmacion() }),
    valor: () => clave.value,
  };
}

// ───────────── Iniciar sesión (con bloqueo por intentos fallidos) ─────────────

function montarIngreso(app, form) {
  const btn = form.querySelector('[type="submit"]');
  const textoBtn = btn.innerHTML;

  const pintarBloqueo = () => {
    const ms = esperaRestante();
    if (ms > 0) {
      btn.disabled = true;
      btn.innerHTML = `${icon('clock')} Espera ${fmtEspera(ms)}`;
      marcar(form, 'general', `Demasiados intentos fallidos. Por seguridad, el inicio de sesión está bloqueado temporalmente (${fmtEspera(ms)}).`);
    } else if (btn.disabled && !form.dataset.enviando) {
      btn.disabled = false;
      btn.innerHTML = textoBtn;
      marcar(form, 'general', '');
      clearInterval(temporizador);
    }
  };
  if (esperaRestante() > 0) {
    pintarBloqueo();
    temporizador = setInterval(pintarBloqueo, 1000);
  }

  const correo = form.querySelector('#a-correo');
  correo.addEventListener('blur', () => correo.value && marcar(form, 'a-correo', validarCorreo(correo.value).error));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (esperaRestante() > 0) return pintarBloqueo();
    const c = validarCorreo(form.correo.value);
    const clave = form.querySelector('#a-clave').value;
    if (!marcarTodos(form, { 'a-correo': c.error, 'a-clave': clave ? '' : 'Escribe tu contraseña.', general: '' })) return;

    await enviando(form, 'Verificando…', async () => {
      try {
        ingresoDesdeFormulario = true;
        await iniciarSesion(c.valor, clave);
        registrarExito();
        // onAuthStateChange (app.js) cambia de pantalla.
      } catch (err) {
        ingresoDesdeFormulario = false;
        if (!(err instanceof ErrorCredenciales)) throw err;
        const { restantes, bloqueadoMs } = registrarFallo();
        form.querySelector('#a-clave').value = '';
        if (bloqueadoMs) {
          clearInterval(temporizador);
          temporizador = setInterval(pintarBloqueo, 1000);
          throw new Error(`Demasiados intentos fallidos. Inicio de sesión bloqueado por ${fmtEspera(bloqueadoMs)}.`);
        }
        throw new Error(`${err.message} Te quedan ${restantes} de ${MAX_INTENTOS} intentos antes del bloqueo temporal.`);
      }
    });
    if (esperaRestante() > 0) pintarBloqueo();
  });
}

// ───────────── Solicitar cuenta ─────────────

function montarRegistro(app, form) {
  const $ = (id) => form.querySelector(`#${id}`);
  const selRol = $('r-rol');
  const esRepartidor = () => selRol.value === 'repartidor';
  const clave = montarClaveNueva(form, () => ({ nombre: $('r-nombre').value, correo: $('r-correo').value }));

  const VALIDADORES = {
    'r-nombre': () => validarNombre($('r-nombre').value),
    'r-correo': () => validarCorreo($('r-correo').value),
    'r-telefono': () => validarTelefono($('r-telefono').value),
    'r-dni': () => (esRepartidor() ? validarDNI($('r-dni').value) : { valor: '', error: '' }),
    'r-rol': () => ({ valor: selRol.value, error: ROLES_SOLICITABLES.includes(selRol.value) ? '' : 'Elige el rol que solicitas.' }),
  };
  // Validación al salir de cada campo (con el valor normalizado a la vista: teléfono sin espacios, correo en minúsculas).
  for (const [id, validar] of Object.entries(VALIDADORES)) {
    $(id).addEventListener(id === 'r-rol' ? 'change' : 'blur', () => {
      if (!$(id).value) return;
      const r = validar();
      marcar(form, id, r.error);
      if (!r.error && id !== 'r-rol') $(id).value = r.valor;
    });
  }
  // Solo dígitos en DNI mientras se escribe.
  $('r-dni').addEventListener('input', (e) => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 8); });

  selRol.addEventListener('change', () => {
    $('r-extra-repartidor').hidden = !esRepartidor();
    $('r-rol-desc').textContent = ROLES[selRol.value]?.descripcion ?? 'Define a qué módulos tendrás acceso una vez aprobado.';
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const r = Object.fromEntries(Object.entries(VALIDADORES).map(([id, v]) => [id, v()]));
    const errores = {
      ...Object.fromEntries(Object.entries(r).map(([id, x]) => [id, x.error])),
      ...clave.errores(),
      'r-terminos': $('r-terminos').checked ? '' : 'Debes aceptar el tratamiento de datos para continuar.',
      general: '',
    };
    if (!marcarTodos(form, errores)) {
      marcar(form, 'general', 'Revisa los campos marcados.');
      return;
    }
    await enviando(form, 'Enviando solicitud…', async () => {
      const { requiereConfirmacion } = await registrarse({
        nombre: r['r-nombre'].valor,
        email: r['r-correo'].valor,
        password: clave.valor(),
        rol: selRol.value,
        telefono: r['r-telefono'].valor,
        dni: r['r-dni'].valor,
      });
      if (requiereConfirmacion) {
        renderAcceso(app, {
          modo: 'ingresar',
          tipoAviso: 'info',
          aviso: `Solicitud registrada. 1) Confirma tu correo con el enlace que enviamos a ${r['r-correo'].valor}. `
            + '2) Un coordinador o administrador aprobará tu cuenta; luego podrás iniciar sesión.',
        });
      }
      // Sin confirmación por correo, Supabase inicia sesión y app.js muestra el aviso "pendiente de aprobación".
    });
  });
}

// ───────────── Recuperar contraseña ─────────────

function montarRecuperar(app, form) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const c = validarCorreo(form.correo.value);
    if (!marcarTodos(form, { 'p-correo': c.error, general: '' })) return;
    const ok = await enviando(form, 'Enviando…', () => recuperarClave(c.valor));
    if (ok) {
      renderAcceso(app, {
        modo: 'ingresar',
        tipoAviso: 'info',
        aviso: 'Si el correo está registrado, recibirás un enlace para crear una nueva contraseña. Revisa también la carpeta de spam.',
      });
    }
  });
}

// ───────────── Nueva contraseña (enlace de recuperación) ─────────────

function montarNuevaClave(app, form, alTerminar) {
  const clave = montarClaveNueva(form);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!marcarTodos(form, { ...clave.errores(), general: '' })) return;
    const ok = await enviando(form, 'Guardando…', async () => {
      await actualizarClave(clave.valor());
      await registrarAcceso('CAMBIO_CLAVE');
    });
    if (ok) alTerminar?.();
  });
}
