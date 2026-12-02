// MOD-01 · Autenticación con Supabase Auth: inicio de sesión, registro (solicitud de cuenta), recuperación de
// contraseña, cierre de sesión y registro de accesos en la bitácora (tauditoria).
// El perfil (perfiles_usuario) lo crea un trigger de la base a partir de los datos enviados en signUp; la cuenta
// queda 'pendiente_aprobacion' hasta que un coordinador o administrador la apruebe.
import { obtenerCliente } from './supabase-client.js';

/** Credenciales rechazadas (cuenta para el bloqueo por intentos fallidos). */
export class ErrorCredenciales extends Error {}

const MENSAJES = [
  [/invalid login credentials|invalid_credentials/i, 'Correo o contraseña incorrectos.'],
  [/email not confirmed/i, 'Tu correo aún no está confirmado. Abre el enlace que te enviamos por correo y vuelve a intentarlo.'],
  [/user already registered|already been registered/i, 'Ya existe una cuenta con ese correo. Inicia sesión o recupera tu contraseña.'],
  [/should be different from the old password|same_password/i, 'La nueva contraseña debe ser distinta de la anterior.'],
  [/password should (be at least|contain)|weak password|weak_password/i,
    'La contraseña no cumple la política de seguridad: mínimo 8 caracteres con mayúsculas, minúsculas, números y símbolos.'],
  [/unable to validate email|invalid email|email address .* is invalid/i, 'El correo no es válido.'],
  [/rate limit|too many requests|security purposes|over_email_send_rate_limit/i,
    'Demasiadas solicitudes seguidas. Espera unos minutos y vuelve a intentarlo.'],
  [/signups not allowed|signup is disabled/i, 'El registro de cuentas está desactivado. Pide una cuenta al administrador.'],
  [/database error saving new user/i, 'La base de datos rechazó el registro. Verifica que ejecutaste supabase/schema.sql.'],
  [/auth session missing|session.*expired|invalid jwt|jwt expired/i, 'El enlace o la sesión expiró. Solicita uno nuevo.'],
  [/failed to fetch|networkerror|load failed/i, 'Sin conexión con la nube. Revisa tu internet.'],
];

function traducir(error) {
  const msg = error?.message ?? '';
  const encontrado = MENSAJES.find(([patron]) => patron.test(msg) || patron.test(error?.code ?? ''));
  const texto = encontrado ? encontrado[1] : msg || 'No se pudo completar la operación.';
  return /invalid login credentials|invalid_credentials/i.test(`${msg} ${error?.code ?? ''}`)
    ? new ErrorCredenciales(texto)
    : new Error(texto);
}

const urlDeRetorno = () => `${location.origin}${location.pathname}`;

export async function iniciarSesion(email, password) {
  const sb = await obtenerCliente();
  const { error } = await sb.auth.signInWithPassword({ email, password });
  if (error) throw traducir(error);
}

/**
 * Solicita una cuenta. Nombre, rol solicitado, teléfono y DNI viajan como metadatos; el trigger de la base los
 * valida y guarda en perfiles_usuario con estado 'pendiente_aprobacion'.
 * @returns {Promise<{ requiereConfirmacion: boolean }>}
 */
export async function registrarse({ nombre, email, password, rol, telefono, dni }) {
  const sb = await obtenerCliente();
  const { data, error } = await sb.auth.signUp({
    email,
    password,
    options: {
      data: { nombre_completo: nombre, rol, telefono: telefono || null, dni: dni || null },
      emailRedirectTo: urlDeRetorno(),
    },
  });
  if (error) throw traducir(error);
  // Con "Confirm email" activo y un correo ya registrado, Supabase devuelve un usuario sin identidades.
  if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
    throw new Error('Ya existe una cuenta con ese correo. Inicia sesión o recupera tu contraseña.');
  }
  return { requiereConfirmacion: !data.session };
}

/** Envía el correo de recuperación. No revela si el correo existe (misma respuesta en ambos casos). */
export async function recuperarClave(email) {
  const sb = await obtenerCliente();
  const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: urlDeRetorno() });
  if (error && !/user not found/i.test(error.message)) throw traducir(error);
}

/** Cambia la contraseña de la sesión actual (tras abrir el enlace de recuperación). */
export async function actualizarClave(password) {
  const sb = await obtenerCliente();
  const { error } = await sb.auth.updateUser({ password });
  if (error) throw traducir(error);
}

/**
 * Deja constancia de un evento de sesión en la bitácora. Nunca bloquea el flujo: si falla, se ignora.
 * @param {'INICIO_SESION'|'CIERRE_SESION'|'CIERRE_INACTIVIDAD'|'ACCESO_DENEGADO'|'CAMBIO_CLAVE'} evento
 */
export async function registrarAcceso(evento, detalle = {}) {
  try {
    const sb = await obtenerCliente();
    await sb.rpc('registrar_acceso', {
      p_evento: evento,
      p_detalle: { ...detalle, dispositivo: /Mobi|Android|iPhone/i.test(navigator.userAgent) ? 'móvil' : 'escritorio' },
    });
  } catch {
    /* la bitácora no debe impedir entrar o salir */
  }
}

export async function cerrarSesion() {
  const sb = await obtenerCliente();
  // scope 'local': cierra esta sesión; si no hay red, igual se borra la sesión del navegador.
  const { error } = await sb.auth.signOut({ scope: 'local' });
  if (error && !/session.*missing/i.test(error.message)) throw traducir(error);
}
