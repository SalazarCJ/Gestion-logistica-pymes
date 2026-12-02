// Lectura, parseo y validación fila por fila de archivos CSV de pedidos.
import { LIMITES, validarPedido } from './data.js';
import { normalizar } from './utils.js';

export const COLUMNAS = ['cliente', 'telefono', 'direccion', 'zona', 'monto', 'observaciones'];
export const OBLIGATORIAS = ['cliente', 'telefono', 'direccion', 'zona', 'monto'];

const limpiarEncabezado = (s) => normalizar(s).replace(/[^a-z0-9]+/g, ' ').trim();

const ALIAS = Object.fromEntries(
  Object.entries({
    cliente: ['cliente', 'nombre', 'nombre cliente', 'nombre_cliente', 'razon social'],
    telefono: ['telefono', 'celular', 'tel', 'movil', 'telefono cliente'],
    direccion: ['direccion', 'direccion entrega', 'direccion_entrega', 'direccion de entrega', 'domicilio'],
    zona: ['zona', 'zona urbana', 'zona_urbana'],
    monto: ['monto', 'monto s', 'monto (s/)', 'importe', 'total'],
    observaciones: ['observaciones', 'observacion', 'obs', 'notas', 'comentarios'],
  }).map(([campo, lista]) => [campo, lista.map(limpiarEncabezado)]),
);

/** Lee el archivo como UTF-8; si detecta caracteres dañados, reintenta como Windows-1252 (Excel). */
export async function leerArchivo(file) {
  const buffer = await file.arrayBuffer();
  const utf8 = new TextDecoder('utf-8').decode(buffer);
  if (!utf8.includes('�')) return utf8;
  return new TextDecoder('windows-1252').decode(buffer);
}

/** Parser RFC 4180 (comillas, comillas escapadas, saltos de línea dentro de campos). */
export function parsearCSV(texto) {
  texto = texto.replace(/^﻿/, '');
  const primera = texto.split(/\r?\n/, 1)[0] ?? '';
  const delimitador = (primera.match(/;/g)?.length ?? 0) > (primera.match(/,/g)?.length ?? 0) ? ';' : ',';

  const registros = [];
  let campos = [];
  let campo = '';
  let enComillas = false;
  let linea = 1;
  let lineaInicio = 1;

  const cerrarRegistro = () => {
    campos.push(campo);
    registros.push({ linea: lineaInicio, campos });
    campos = [];
    campo = '';
  };

  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];
    if (enComillas) {
      if (c === '"') {
        if (texto[i + 1] === '"') {
          campo += '"';
          i++;
        } else enComillas = false;
      } else {
        if (c === '\n') linea++;
        campo += c;
      }
    } else if (c === '"') {
      enComillas = true;
    } else if (c === delimitador) {
      campos.push(campo);
      campo = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && texto[i + 1] === '\n') i++;
      cerrarRegistro();
      linea++;
      lineaInicio = linea;
    } else {
      campo += c;
    }
  }
  if (campo !== '' || campos.length) cerrarRegistro();

  return { delimitador, registros };
}

function mapearEncabezados(encabezados) {
  const mapa = {};
  encabezados.forEach((h, idx) => {
    const limpio = limpiarEncabezado(h);
    const campo = Object.keys(ALIAS).find((k) => ALIAS[k].includes(limpio));
    if (campo && !(campo in mapa)) mapa[campo] = idx;
  });
  return { mapa, faltantes: OBLIGATORIAS.filter((c) => !(c in mapa)) };
}

/**
 * Analiza el texto CSV y valida cada fila.
 * @returns {{ error: string } | { delimitador: string, filas: Array }}
 */
export function analizarCSV(texto) {
  const { delimitador, registros } = parsearCSV(texto);
  const noVacios = registros.filter((r) => r.campos.some((c) => c.trim() !== ''));
  if (!noVacios.length) return { error: 'El archivo está vacío.' };

  const [encabezado, ...datos] = noVacios;
  const { mapa, faltantes } = mapearEncabezados(encabezado.campos);
  if (faltantes.length) {
    return {
      error: `Faltan columnas obligatorias: ${faltantes.join(', ')}. ` +
        `Encabezados encontrados: ${encabezado.campos.map((c) => c.trim() || '(vacío)').join(', ')}.`,
    };
  }
  if (!datos.length) return { error: 'El archivo solo tiene encabezados; no contiene pedidos.' };
  if (datos.length > LIMITES.csvMaxFilas) {
    return { error: `El archivo tiene ${datos.length} filas. El máximo por carga es ${LIMITES.csvMaxFilas}.` };
  }

  const nCols = encabezado.campos.length;
  const vistos = new Map();

  const filas = datos.map((r) => {
    const raw = {};
    for (const campo of COLUMNAS) raw[campo] = campo in mapa ? (r.campos[mapa[campo]] ?? '').trim() : '';

    const v = validarPedido(raw);
    const errores = Object.entries(v.errores).map(([campo, mensaje]) => ({ campo, mensaje }));
    if (r.campos.length !== nCols) {
      errores.unshift({
        campo: null,
        mensaje: `La fila tiene ${r.campos.length} columnas y el encabezado ${nCols}. ` +
          'Si la dirección contiene comas, enciérrala entre comillas.',
      });
    }

    const advertencias = [];
    if (!errores.length) {
      const clave = `${v.valores.telefono}|${normalizar(v.valores.direccion)}|${v.valores.monto}`;
      if (vistos.has(clave)) advertencias.push(`Posible duplicado de la línea ${vistos.get(clave)}.`);
      else vistos.set(clave, r.linea);
    }

    return { linea: r.linea, raw, valores: v.valores, errores, advertencias, valida: errores.length === 0 };
  });

  return { delimitador, filas };
}
