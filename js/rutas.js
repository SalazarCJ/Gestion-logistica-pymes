// Optimización de secuencia de paradas y cálculo de distancia / ETA.
import { ALMACEN, MIN_SERVICIO, haversineKm, distanciaVialKm, velocidadVehiculo } from './geo.js';

/**
 * Ordena las paradas para minimizar la distancia de un recorrido abierto que sale del almacén:
 * vecino más cercano como solución inicial y luego mejora 2-opt hasta que no haya ganancia.
 * @param {Array<{id:number, lat:number, lng:number}>} puntos
 * @returns {number[]} ids en el orden propuesto
 */
export function optimizarSecuencia(puntos, origen = ALMACEN) {
  if (puntos.length <= 1) return puntos.map((p) => p.id);

  // Vecino más cercano
  const pendientes = [...puntos];
  const camino = [origen];
  while (pendientes.length) {
    const ultimo = camino.at(-1);
    let mejor = 0;
    for (let i = 1; i < pendientes.length; i++) {
      if (haversineKm(ultimo, pendientes[i]) < haversineKm(ultimo, pendientes[mejor])) mejor = i;
    }
    camino.push(pendientes.splice(mejor, 1)[0]);
  }

  // 2-opt sobre recorrido abierto (el origen queda fijo, el final es libre)
  const d = (a, b) => (a && b ? haversineKm(a, b) : 0);
  let mejora = true;
  for (let vuelta = 0; mejora && vuelta < 200; vuelta++) {
    mejora = false;
    for (let i = 1; i < camino.length - 1; i++) {
      for (let k = i + 1; k < camino.length; k++) {
        const antes = d(camino[i - 1], camino[i]) + d(camino[k], camino[k + 1]);
        const despues = d(camino[i - 1], camino[k]) + d(camino[i], camino[k + 1]);
        if (despues < antes - 1e-9) {
          const tramo = camino.slice(i, k + 1).reverse();
          camino.splice(i, tramo.length, ...tramo);
          mejora = true;
        }
      }
    }
  }
  return camino.slice(1).map((p) => p.id);
}

/**
 * Recorre las paradas en el orden dado y calcula distancia de cada tramo, hora de llegada y totales.
 * @param {Array<{id:number, lat:number, lng:number}>} paradas en orden
 * @param {{ inicio: Date, vehiculo?: string, origen?: {lat:number,lng:number} }} opciones
 */
export function calcularRuta(paradas, { inicio, vehiculo, origen = ALMACEN }) {
  const velocidad = velocidadVehiculo(vehiculo);
  let t = inicio.getTime();
  let previo = origen;
  let total = 0;
  const tramos = paradas.map((p) => {
    const km = distanciaVialKm(previo, p);
    total += km;
    t += (km / velocidad) * 3600e3;
    const llegada = new Date(t);
    t += MIN_SERVICIO * 60e3;
    previo = p;
    return { id: p.id, distancia_km: km, llegada };
  });
  return {
    tramos,
    distancia_km: total,
    duracion_min: Math.round((t - inicio.getTime()) / 60e3),
    fin: new Date(t),
    velocidad,
  };
}

/** Distancia total de un orden dado, sin calcular horarios. */
export function distanciaTotal(paradas, origen = ALMACEN) {
  let previo = origen;
  return paradas.reduce((suma, p) => {
    const km = distanciaVialKm(previo, p);
    previo = p;
    return suma + km;
  }, 0);
}

// ───────────── Fechas y formatos ─────────────

const dos = (n) => String(n).padStart(2, '0');

/** Fecha local en formato AAAA-MM-DD. */
export const fechaLocal = (d = new Date()) => `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}`;

/** Combina fecha (AAAA-MM-DD) y hora (HH:MM) en hora local. */
export const aFecha = (fecha, hora) => new Date(`${fecha}T${hora || '09:00'}:00`);

/** 09:00, o la próxima hora en punto/cuarto si ya pasó y la fecha es hoy. */
export function horaSugerida(fecha) {
  const ahora = new Date();
  if (fecha !== fechaLocal(ahora) || ahora.getHours() < 9) return '09:00';
  const m = Math.ceil((ahora.getHours() * 60 + ahora.getMinutes() + 5) / 15) * 15;
  return m >= 24 * 60 ? '23:45' : `${dos(Math.floor(m / 60))}:${dos(m % 60)}`;
}

export const fmtHora = (d) => (d ? `${dos(new Date(d).getHours())}:${dos(new Date(d).getMinutes())}` : '—');

const fmtDec = new Intl.NumberFormat('es-PE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
export const fmtKm = (km) => `${fmtDec.format(km)} km`;

export function fmtDuracion(min) {
  const m = Math.max(0, Math.round(min));
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
}
