// Validaciones de cuentas (MOD-01): nombre, correo, teléfono, DNI y contraseña segura con medidor de fortaleza.
// Cada función devuelve { valor, error } con el valor ya normalizado; error = '' si es válido.

const LETRAS = /^[\p{L}]+(?: [\p{L}]+)+$/u;

/** Nombre completo: solo letras (con tildes/ñ) y espacios, al menos 2 palabras de 2+ letras, máx. 80. */
export function validarNombre(texto) {
  const valor = String(texto ?? '').trim().replace(/\s+/g, ' ');
  if (!valor) return { valor, error: 'Escribe tu nombre completo.' };
  if (/\d/.test(valor)) return { valor, error: 'El nombre no puede contener números.' };
  if (!LETRAS.test(valor)) {
    return { valor, error: valor.includes(' ') ? 'Usa solo letras y espacios (sin símbolos).' : 'Escribe nombre y apellido (mínimo 2 palabras).' };
  }
  if (valor.split(' ').some((p) => p.length < 2)) return { valor, error: 'Cada palabra debe tener al menos 2 letras.' };
  if (valor.length > 80) return { valor, error: 'El nombre no puede superar 80 caracteres.' };
  return { valor, error: '' };
}

/** Correo: formato usuario@dominio.tld, sin espacios ni puntos dobles, máx. 254; se guarda en minúsculas. */
export function validarCorreo(texto) {
  const valor = String(texto ?? '').trim().toLowerCase();
  if (!valor) return { valor, error: 'Escribe tu correo electrónico.' };
  const ok = valor.length <= 254
    && /^[a-z0-9](?:[a-z0-9._%+-]{0,62}[a-z0-9])?@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(valor)
    && !valor.includes('..');
  return { valor, error: ok ? '' : 'Correo no válido. Ejemplo: nombre@empresa.com' };
}

/**
 * Celular peruano: acepta espacios, guiones, paréntesis y el prefijo +51 (se limpian);
 * rechaza letras u otros símbolos. Resultado: 9 dígitos empezando en 9.
 */
export function validarTelefono(texto, { obligatorio = true } = {}) {
  const bruto = String(texto ?? '').trim();
  if (!bruto) return { valor: '', error: obligatorio ? 'Escribe tu número de celular.' : '' };
  if (/[^\d\s()+-]/.test(bruto)) return { valor: bruto, error: 'El teléfono solo puede tener números (sin letras ni símbolos).' };
  let valor = bruto.replace(/\D/g, '');
  if (/^51\d{9}$/.test(valor)) valor = valor.slice(2);
  if (!/^9\d{8}$/.test(valor)) return { valor, error: 'Celular inválido: 9 dígitos empezando en 9 (ej. 987 654 321).' };
  return { valor, error: '' };
}

/** DNI peruano: 8 dígitos. */
export function validarDNI(texto, { obligatorio = true } = {}) {
  const bruto = String(texto ?? '').trim();
  if (!bruto) return { valor: '', error: obligatorio ? 'Escribe tu DNI.' : '' };
  if (/[^\d\s]/.test(bruto)) return { valor: bruto, error: 'El DNI solo puede tener números.' };
  const valor = bruto.replace(/\s/g, '');
  return { valor, error: /^\d{8}$/.test(valor) ? '' : 'El DNI debe tener 8 dígitos.' };
}

/** Reglas de contraseña segura (RNF02). Se muestran como lista de verificación en el registro. */
export const REGLAS_CLAVE = [
  { id: 'largo', texto: 'Mínimo 8 caracteres', prueba: (c) => c.length >= 8 },
  { id: 'mayus', texto: 'Una letra mayúscula', prueba: (c) => /\p{Lu}/u.test(c) },
  { id: 'minus', texto: 'Una letra minúscula', prueba: (c) => /\p{Ll}/u.test(c) },
  { id: 'numero', texto: 'Un número', prueba: (c) => /\d/.test(c) },
  { id: 'simbolo', texto: 'Un símbolo (ej. ! @ # $ % & * ?)', prueba: (c) => /[^\p{L}\d\s]/u.test(c) },
  { id: 'espacios', texto: 'Sin espacios', prueba: (c) => c.length > 0 && !/\s/.test(c) },
];

const COMUNES = ['password', 'contraseña', 'contrasena', '12345678', 'qwerty', 'admin', 'logistica', 'abc123', '11111111'];

/**
 * Evalúa la contraseña. `datos` (nombre, correo) evita contraseñas que los contengan.
 * @returns {{ cumple: Record<string, boolean>, error: string, puntaje: 0|1|2|3|4, nivel: string }}
 */
export function evaluarClave(clave, datos = {}) {
  const c = String(clave ?? '');
  const cumple = Object.fromEntries(REGLAS_CLAVE.map((r) => [r.id, r.prueba(c)]));
  const baja = c.toLowerCase();
  const personales = [
    String(datos.correo ?? '').split('@')[0],
    ...String(datos.nombre ?? '').toLowerCase().split(/\s+/),
  ].filter((x) => x.length >= 4);
  const contienePersonal = personales.some((p) => baja.includes(p.toLowerCase()));
  const comun = COMUNES.some((p) => baja.includes(p));

  let error = '';
  const falta = REGLAS_CLAVE.find((r) => !cumple[r.id]);
  if (!c) error = 'Escribe una contraseña.';
  else if (falta) error = `La contraseña necesita: ${falta.texto.toLowerCase()}.`;
  else if (contienePersonal) error = 'La contraseña no debe contener tu nombre ni tu correo.';
  else if (comun) error = 'La contraseña es demasiado común. Elige otra.';

  // Puntaje 0–4: reglas cumplidas + longitud + variedad, penalizando lo predecible.
  const clases = ['mayus', 'minus', 'numero', 'simbolo'].filter((k) => cumple[k]).length;
  let puntaje = 0;
  if (c.length >= 8) puntaje++;
  if (c.length >= 12) puntaje++;
  if (clases >= 3) puntaje++;
  if (clases === 4 && c.length >= 10) puntaje++;
  if (/(.)\1{2,}/.test(c) || /(?:0123|1234|2345|3456|4567|5678|6789|abcd|qwer)/i.test(c)) puntaje--;
  if (error) puntaje = Math.min(puntaje, 1);
  puntaje = Math.max(0, Math.min(4, puntaje));
  const nivel = c ? ['Muy débil', 'Débil', 'Aceptable', 'Fuerte', 'Muy fuerte'][puntaje] : '';
  return { cumple, error, puntaje, nivel };
}
