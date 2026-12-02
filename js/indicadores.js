// IU-05 · Cálculo de indicadores logísticos a partir de rutas, paradas, entregas e incidencias.
import * as store from './store.js';
import { TIPOS_INCIDENCIA } from './data.js';
import { aFecha, fechaLocal } from './rutas.js';

/** Minutos de tolerancia sobre la ETA planificada para considerar una entrega "a tiempo". */
export const TOLERANCIA_MIN = 15;

export const CLASES = [
  { id: 'aTiempo', etiqueta: 'A tiempo' },
  { id: 'retraso', etiqueta: 'Con retraso' },
  { id: 'fallido', etiqueta: 'Intento fallido' },
  { id: 'pendiente', etiqueta: 'Pendiente' },
];

const MIN = 60e3;
const porFecha = (a, b) => new Date(a.fecha_hora) - new Date(b.fecha_hora);
const promedio = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
const pct = (n, d) => (d ? (n / d) * 100 : null);

/** Suma días a una fecha AAAA-MM-DD. */
export function sumarDias(fecha, dias) {
  const d = new Date(`${fecha}T12:00:00`);
  d.setDate(d.getDate() + dias);
  return fechaLocal(d);
}

export const diasEntre = (desde, hasta) =>
  Math.round((new Date(`${hasta}T12:00:00`) - new Date(`${desde}T12:00:00`)) / 864e5) + 1;

/** Fechas de la primera y última ruta registradas (para "Todo" y el rango por defecto). */
export function rangoDatos() {
  const fechas = store.tabla('Truta').map((r) => r.fecha).sort();
  return fechas.length ? { min: fechas[0], max: fechas.at(-1) } : null;
}

/**
 * Hechos por parada (una fila por pedido visitado/planificado en cada ruta) dentro de los filtros.
 * @param {{ desde: string, hasta: string, zona?: string, idRepartidor?: number }} f
 */
function hechos(f) {
  const rutas = store.tabla('Truta').filter((r) =>
    r.fecha >= f.desde && r.fecha <= f.hasta &&
    (!f.zona || r.zona === f.zona) &&
    (!f.idRepartidor || r.id_repartidor === f.idRepartidor));
  const idsRuta = new Set(rutas.map((r) => r.id_ruta));

  const entregas = new Map();
  for (const e of [...store.tabla('Tentrega')].sort(porFecha)) {
    if (idsRuta.has(e.id_ruta)) entregas.set(`${e.id_ruta}:${e.id_pedido}`, e); // queda la última
  }
  const incidencias = store.tabla('Tincidencia').filter((i) => idsRuta.has(i.id_ruta));
  const incPorParada = new Map();
  for (const i of incidencias) {
    const k = `${i.id_ruta}:${i.id_pedido}`;
    incPorParada.set(k, (incPorParada.get(k) ?? 0) + 1);
  }

  const rutaPorId = new Map(rutas.map((r) => [r.id_ruta, r]));
  const paradas = store.tabla('Truta_parada')
    .filter((x) => idsRuta.has(x.id_ruta))
    .map((x) => {
      const ruta = rutaPorId.get(x.id_ruta);
      const pedido = store.pedidoPorId(x.id_pedido);
      const entrega = entregas.get(`${x.id_ruta}:${x.id_pedido}`) ?? null;
      const salida = ruta.fecha_inicio ? new Date(ruta.fecha_inicio) : aFecha(ruta.fecha, ruta.hora_inicio);
      const fh = entrega ? new Date(entrega.fecha_hora) : null;
      const desvio = fh && x.eta ? (fh - new Date(x.eta)) / MIN : null;
      let clase = 'pendiente';
      if (entrega?.resultado === 'Entregado') clase = desvio != null && desvio > TOLERANCIA_MIN ? 'retraso' : 'aTiempo';
      else if (entrega) clase = 'fallido';
      return {
        parada: x,
        ruta,
        pedido,
        entrega,
        clase,
        desvio_min: desvio,
        min_desde_salida: clase === 'aTiempo' || clase === 'retraso' ? (fh - salida) / MIN : null,
        horas_desde_registro: (clase === 'aTiempo' || clase === 'retraso') && pedido ? (fh - new Date(pedido.fecha_registro)) / 36e5 : null,
        incidencias: incPorParada.get(`${x.id_ruta}:${x.id_pedido}`) ?? 0,
      };
    });
  return { rutas, paradas, incidencias };
}

/** Agrega un conjunto de paradas en los indicadores del tablero. */
function agregar(paradas, incidencias) {
  const n = Object.fromEntries(CLASES.map((c) => [c.id, 0]));
  for (const p of paradas) n[p.clase]++;
  const entregadas = n.aTiempo + n.retraso;
  const cerradas = entregadas + n.fallido;
  const tiempos = paradas.map((p) => p.min_desde_salida).filter((x) => x != null);
  const lead = paradas.map((p) => p.horas_desde_registro).filter((x) => x != null);
  const retrasos = paradas.filter((p) => p.clase === 'retraso').map((p) => p.desvio_min);
  return {
    ...n,
    paradas: paradas.length,
    pedidos: new Set(paradas.map((p) => p.parada.id_pedido)).size,
    entregadas,
    cerradas,
    otd: pct(n.aTiempo, cerradas),
    incidencias: incidencias.length,
    tasaIncidencias: pct(paradas.filter((p) => p.incidencias).length, paradas.length),
    tiempoPromMin: promedio(tiempos),
    leadPromH: promedio(lead),
    retrasoPromMin: promedio(retrasos),
    km: paradas.reduce((s, p) => s + (p.parada.distancia_tramo_km ?? 0), 0),
  };
}

/**
 * Reporte completo para los filtros dados: KPIs (con el período anterior de igual duración),
 * cumplimiento por repartidor, distribución de incidencias y filas por ruta / por repartidor.
 */
export function calcularReporte(f) {
  const { rutas, paradas, incidencias } = hechos(f);
  const kpis = agregar(paradas, incidencias);

  const dias = diasEntre(f.desde, f.hasta);
  const previo = hechos({ ...f, desde: sumarDias(f.desde, -dias), hasta: sumarDias(f.desde, -1) });
  const anterior = previo.paradas.length ? agregar(previo.paradas, previo.incidencias) : null;

  const porRuta = rutas
    .map((r) => ({
      ruta: r,
      repartidor: store.repartidorPorId(r.id_repartidor),
      ...agregar(paradas.filter((p) => p.ruta === r), incidencias.filter((i) => i.id_ruta === r.id_ruta)),
      km: r.distancia_km ?? 0,
    }))
    .sort((a, b) => b.ruta.fecha.localeCompare(a.ruta.fecha) || b.ruta.codigo.localeCompare(a.ruta.codigo));

  const porRepartidor = store.tabla('Trepartidor')
    .map((rep) => {
      const propias = porRuta.filter((x) => x.ruta.id_repartidor === rep.id_repartidor);
      const ids = new Set(propias.map((x) => x.ruta.id_ruta));
      return {
        repartidor: rep,
        rutas: propias.length,
        ...agregar(paradas.filter((p) => ids.has(p.ruta.id_ruta)), incidencias.filter((i) => ids.has(i.id_ruta))),
        km: propias.reduce((s, x) => s + x.km, 0),
      };
    })
    .filter((x) => x.rutas);

  const porTipo = TIPOS_INCIDENCIA.map(({ tipo }) => {
    const lista = incidencias.filter((i) => i.tipo === tipo);
    return { tipo, total: lista.length, abiertas: lista.filter((i) => i.estado === 'Abierta').length };
  });
  const otros = incidencias.filter((i) => !TIPOS_INCIDENCIA.some((t) => t.tipo === i.tipo));
  if (otros.length) porTipo.push({ tipo: 'Otros', total: otros.length, abiertas: otros.filter((i) => i.estado === 'Abierta').length });

  return {
    filtros: f, dias, kpis: { ...kpis, km: porRuta.reduce((s, x) => s + x.km, 0) }, anterior,
    porRuta, porRepartidor, porTipo, paradas,
  };
}
