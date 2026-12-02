// IU-05 · Dashboard de Reportes e Indicadores Logísticos: filtros, KPIs, gráficos, tabla y exportación.
import * as store from '../store.js';
import { ZONAS } from '../data.js';
import { calcularReporte, rangoDatos, sumarDias, diasEntre, CLASES, TOLERANCIA_MIN } from '../indicadores.js';
import { fechaLocal, fmtKm, fmtDuracion, fmtHora } from '../rutas.js';
import { esc, icon, aCSV, descargarArchivo, fmtFechaHora, badgeRuta, toast } from '../utils.js';

const dec1 = new Intl.NumberFormat('es-PE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const ent = new Intl.NumberFormat('es-PE', { maximumFractionDigits: 0 });
const fmtPct = (x) => (x == null ? '—' : `${dec1.format(x)} %`);
const fmtMin = (x) => (x == null ? '—' : fmtDuracion(x));
const fmtHoras = (h) => (h == null ? '—' : h < 48 ? `${dec1.format(h)} h` : `${dec1.format(h / 24)} días`);
const fmtDiaCorto = (f) => new Intl.DateTimeFormat('es-PE', { day: '2-digit', month: 'short' }).format(new Date(`${f}T12:00:00`));
const fmtRango = (a, b) => (a === b ? fmtDiaCorto(a) : `${fmtDiaCorto(a)} – ${fmtDiaCorto(b)}`);
const redondear = (x, d = 1) => (x == null ? '' : Math.round(x * 10 ** d) / 10 ** d);

const PRESETS = [
  { id: 'hoy', etiqueta: 'Hoy', dias: 1 },
  { id: '7', etiqueta: '7 días', dias: 7 },
  { id: '14', etiqueta: '14 días', dias: 14 },
  { id: '30', etiqueta: '30 días', dias: 30 },
  { id: 'todo', etiqueta: 'Todo' },
];

/** Rango por defecto: 7 días hasta hoy, o hasta la última ruta si no hubo actividad reciente. */
function rangoPorDefecto() {
  const hoy = fechaLocal();
  const datos = rangoDatos();
  const hasta = datos && (datos.max < sumarDias(hoy, -29) || datos.min > hoy) ? datos.max : hoy;
  return { desde: sumarDias(hasta, -6), hasta };
}

const esFecha = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s ?? '');

export function renderReportes(el, ctx) {
  const def = rangoPorDefecto();
  const f = {
    desde: esFecha(ctx.params.get('desde')) ? ctx.params.get('desde') : def.desde,
    hasta: esFecha(ctx.params.get('hasta')) ? ctx.params.get('hasta') : def.hasta,
    zona: ZONAS.includes(ctx.params.get('zona')) ? ctx.params.get('zona') : '',
    idRepartidor: Number(ctx.params.get('rep')) || 0,
  };
  if (f.desde > f.hasta) [f.desde, f.hasta] = [f.hasta, f.desde];
  if (!store.repartidorPorId(f.idRepartidor)) f.idRepartidor = 0;
  let vista = ctx.params.get('vista') === 'repartidor' ? 'repartidor' : 'ruta';
  const orden = { ruta: { clave: 'fecha', dir: -1 }, repartidor: { clave: 'otd', dir: -1 } };
  let reporte = null;

  const repartidores = store.tabla('Trepartidor');

  el.innerHTML = `
    <div class="page-head page-head-acciones">
      <div>
        <span class="mod-code">IU-05</span>
        <h1>Reportes e Indicadores Logísticos</h1>
        <p class="muted">Cumplimiento de entregas, incidencias y tiempos por ruta y repartidor.</p>
      </div>
      <div class="toolbar-actions no-print">
        ${ctx.permite('reportes.exportar') ? `
        <button class="btn" type="button" id="btn-csv">${icon('download')} Exportar CSV</button>
        <button class="btn primary" type="button" id="btn-imprimir">${icon('file')} Imprimir / PDF</button>` : ''}
      </div>
    </div>

    <form class="card filtros-rep no-print" id="filtros" aria-label="Filtros del reporte">
      <div class="field"><label for="f-desde">Desde</label><input type="date" id="f-desde" value="${f.desde}" required></div>
      <div class="field"><label for="f-hasta">Hasta</label><input type="date" id="f-hasta" value="${f.hasta}" required></div>
      <div class="field">
        <label for="f-zona">Zona operativa</label>
        <select id="f-zona">
          <option value="">Todas las zonas</option>
          ${ZONAS.map((z) => `<option ${z === f.zona ? 'selected' : ''}>${esc(z)}</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <label for="f-rep">Repartidor</label>
        <select id="f-rep">
          <option value="0">Todos los repartidores</option>
          ${repartidores.map((r) => `<option value="${r.id_repartidor}" ${r.id_repartidor === f.idRepartidor ? 'selected' : ''}>${esc(r.nombre)}</option>`).join('')}
        </select>
      </div>
      <div class="presets" role="group" aria-label="Rangos rápidos">
        ${PRESETS.map((p) => `<button type="button" class="chip chip-btn" data-preset="${p.id}">${p.etiqueta}</button>`).join('')}
        <button type="button" class="link-btn small" id="btn-limpiar">Limpiar filtros</button>
      </div>
    </form>

    <div class="print-only print-head">
      <strong>Reporte de indicadores logísticos</strong>
      <span id="print-filtros"></span>
    </div>

    <div id="rep-cuerpo" class="rep-cuerpo"></div>
    <div class="tip" id="tip" role="tooltip" hidden></div>`;

  const $ = (s) => el.querySelector(s);
  const cuerpo = $('#rep-cuerpo');

  function sincronizarURL() {
    const p = new URLSearchParams({ desde: f.desde, hasta: f.hasta });
    if (f.zona) p.set('zona', f.zona);
    if (f.idRepartidor) p.set('rep', f.idRepartidor);
    if (vista !== 'ruta') p.set('vista', vista);
    history.replaceState(null, '', `#/reportes?${p}`);
  }

  function textoFiltros() {
    const rep = f.idRepartidor ? store.repartidorPorId(f.idRepartidor)?.nombre : 'Todos los repartidores';
    return `${fmtRango(f.desde, f.hasta)} ${f.desde.slice(0, 4)} · ${f.zona || 'Todas las zonas'} · ${rep}`;
  }

  function actualizar() {
    reporte = calcularReporte(f);
    sincronizarURL();
    $('#print-filtros').textContent = `${textoFiltros()} · Generado ${fmtFechaHora(new Date().toISOString())}`;
    el.querySelectorAll('[data-preset]').forEach((b) => b.setAttribute('aria-pressed', String(presetActivo() === b.dataset.preset)));
    if ($('#btn-csv')) $('#btn-csv').disabled = !reporte.porRuta.length;

    if (!reporte.porRuta.length) {
      cuerpo.innerHTML = `
        <div class="card empty-box tall">${icon('search', 'lg')}
          <p><strong>No hay rutas en el período seleccionado</strong></p>
          <p class="muted small">${esc(textoFiltros())}. Amplía el rango de fechas o quita algún filtro.</p>
          ${rangoDatos() ? `<button type="button" class="btn sm" data-preset="todo">Ver todo el historial</button>` : ''}
        </div>`;
      return;
    }

    cuerpo.innerHTML = `
      ${htmlKpis(reporte)}
      <div class="rep-graficos">
        ${htmlCumplimiento(reporte)}
        ${htmlIncidencias(reporte)}
      </div>
      <section class="card rep-tabla" aria-labelledby="t-detalle">
        <div class="card-head">
          <h2 id="t-detalle">Detalle ${vista === 'ruta' ? 'por ruta' : 'por repartidor'} <span class="count">${vista === 'ruta' ? reporte.porRuta.length : reporte.porRepartidor.length}</span></h2>
          <div class="toolbar-actions no-print">
            <div class="segmented" role="group" aria-label="Agrupar por">
              <button type="button" data-vista="ruta" aria-pressed="${vista === 'ruta'}">Por ruta</button>
              <button type="button" data-vista="repartidor" aria-pressed="${vista === 'repartidor'}">Por repartidor</button>
            </div>
            ${ctx.permite('reportes.exportar') ? `<button type="button" class="btn sm ghost" id="btn-csv-paradas" title="Una fila por parada: ETA, hora real, desvío y resultado">${icon('download')} CSV por parada</button>` : ''}
          </div>
        </div>
        ${htmlTabla()}
      </section>
      <p class="muted small rep-nota">
        <b>Cómo se calcula.</b> Se consideran las paradas de las rutas cuya fecha está en el período.
        <b>OTD</b> = entregas dentro de la ETA planificada + ${TOLERANCIA_MIN} min ÷ visitas cerradas (entregadas + intentos fallidos).
        <b>Tasa de incidencias</b> = paradas con al menos una incidencia ÷ paradas.
        <b>Tiempo promedio de entrega</b> = desde la salida del almacén hasta la entrega confirmada; debajo, desde el registro del pedido.
        La comparación es con los ${reporte.dias} día${reporte.dias === 1 ? '' : 's'} anteriores.
      </p>`;
  }

  function presetActivo() {
    const datos = rangoDatos();
    if (datos && f.desde === datos.min && f.hasta === datos.max) return 'todo';
    if (f.hasta !== fechaLocal() && f.hasta !== rangoPorDefecto().hasta) return null;
    return PRESETS.find((p) => p.dias && diasEntre(f.desde, f.hasta) === p.dias)?.id ?? null;
  }

  // ───────────── Tabla ─────────────

  const COLUMNAS = {
    ruta: [
      { clave: 'codigo', etiqueta: 'Ruta', valor: (x) => x.ruta.codigo, html: (x) => `<span class="mono">${esc(x.ruta.codigo)}</span>` },
      { clave: 'fecha', etiqueta: 'Fecha', valor: (x) => x.ruta.fecha, html: (x) => fmtDiaCorto(x.ruta.fecha) },
      { clave: 'zona', etiqueta: 'Zona', valor: (x) => x.ruta.zona },
      { clave: 'repartidor', etiqueta: 'Repartidor', valor: (x) => x.repartidor?.nombre ?? '' },
      { clave: 'estado', etiqueta: 'Estado', valor: (x) => x.ruta.estado, html: (x) => badgeRuta(x.ruta.estado) },
      ...metricas(),
    ],
    repartidor: [
      { clave: 'repartidor', etiqueta: 'Repartidor', valor: (x) => x.repartidor.nombre, html: (x) => `<strong>${esc(x.repartidor.nombre)}</strong>` },
      { clave: 'vehiculo', etiqueta: 'Vehículo', valor: (x) => x.repartidor.vehiculo },
      { clave: 'rutas', etiqueta: 'Rutas', num: true, valor: (x) => x.rutas },
      ...metricas(),
    ],
  };

  function metricas() {
    return [
      { clave: 'paradas', etiqueta: 'Paradas', num: true, valor: (x) => x.paradas },
      { clave: 'aTiempo', etiqueta: 'A tiempo', num: true, valor: (x) => x.aTiempo },
      { clave: 'retraso', etiqueta: 'Con retraso', num: true, valor: (x) => x.retraso },
      { clave: 'fallido', etiqueta: 'Fallidas', num: true, valor: (x) => x.fallido },
      { clave: 'pendiente', etiqueta: 'Pendientes', num: true, valor: (x) => x.pendiente },
      { clave: 'otd', etiqueta: 'OTD %', num: true, valor: (x) => redondear(x.otd), html: (x) => `<strong>${fmtPct(x.otd)}</strong>` },
      { clave: 'incidencias', etiqueta: 'Incid.', num: true, valor: (x) => x.incidencias },
      { clave: 'tasaIncidencias', etiqueta: 'Tasa incid. %', num: true, valor: (x) => redondear(x.tasaIncidencias), html: (x) => fmtPct(x.tasaIncidencias) },
      { clave: 'retrasoProm', etiqueta: 'Retraso prom. (min)', num: true, valor: (x) => redondear(x.retrasoPromMin, 0), html: (x) => (x.retrasoPromMin == null ? '—' : `+${ent.format(x.retrasoPromMin)} min`) },
      { clave: 'tiempoProm', etiqueta: 'T. prom. entrega (min)', num: true, valor: (x) => redondear(x.tiempoPromMin, 0), html: (x) => fmtMin(x.tiempoPromMin) },
      { clave: 'km', etiqueta: 'Km', num: true, valor: (x) => redondear(x.km), html: (x) => dec1.format(x.km) },
    ];
  }

  function filasOrdenadas() {
    const cols = COLUMNAS[vista];
    const { clave, dir } = orden[vista];
    const col = cols.find((c) => c.clave === clave) ?? cols[0];
    const filas = [...(vista === 'ruta' ? reporte.porRuta : reporte.porRepartidor)];
    return filas.sort((a, b) => {
      const va = col.valor(a);
      const vb = col.valor(b);
      if (va === '' || va == null) return 1;
      if (vb === '' || vb == null) return -1;
      return (typeof va === 'number' ? va - vb : String(va).localeCompare(String(vb), 'es')) * dir;
    });
  }

  function htmlTabla() {
    const cols = COLUMNAS[vista];
    const { clave, dir } = orden[vista];
    const totales = { ...reporte.kpis, rutas: reporte.porRuta.length };
    return `
      <div class="table-wrap">
        <table class="table rep-table">
          <thead><tr>
            ${cols.map((c) => {
              const activo = c.clave === clave;
              return `<th class="${c.num ? 'num' : ''}" ${activo ? `aria-sort="${dir > 0 ? 'ascending' : 'descending'}"` : ''}>
                <button type="button" class="th-sort" data-orden="${c.clave}">${esc(c.etiqueta)}<span class="sort-ind" aria-hidden="true">${activo ? (dir > 0 ? '▲' : '▼') : ''}</span></button>
              </th>`;
            }).join('')}
          </tr></thead>
          <tbody>
            ${filasOrdenadas().map((x) => `<tr>${cols.map((c) => `<td class="${c.num ? 'num' : ''}">${c.html ? c.html(x) : esc(c.valor(x))}</td>`).join('')}</tr>`).join('')}
          </tbody>
          <tfoot><tr>
            ${cols.map((c, i) => {
              if (i === 0) return '<td><strong>Total</strong></td>';
              if (!c.num) return '<td></td>';
              return `<td class="num"><strong>${c.html ? c.html(totales) : esc(c.valor(totales))}</strong></td>`;
            }).join('')}
          </tr></tfoot>
        </table>
      </div>`;
  }

  // ───────────── Exportación ─────────────

  const sufijo = () => `${f.desde}_${f.hasta}${f.zona ? `_${f.zona.replace(/\s+/g, '-')}` : ''}${f.idRepartidor ? `_rep${f.idRepartidor}` : ''}`;

  function exportarTabla() {
    if (!ctx.permite('reportes.exportar')) return toast('Tu rol no tiene permiso para exportar.', 'error');
    const cols = COLUMNAS[vista];
    const filas = [cols.map((c) => c.etiqueta), ...filasOrdenadas().map((x) => cols.map((c) => c.valor(x)))];
    descargarArchivo(`reporte_${vista === 'ruta' ? 'rutas' : 'repartidores'}_${sufijo()}.csv`, aCSV(filas));
    toast(`CSV exportado: ${filas.length - 1} fila${filas.length === 2 ? '' : 's'}.`);
  }

  function exportarParadas() {
    if (!ctx.permite('reportes.exportar')) return toast('Tu rol no tiene permiso para exportar.', 'error');
    const etiqueta = Object.fromEntries(CLASES.map((c) => [c.id, c.etiqueta]));
    const filas = [
      ['Ruta', 'Fecha', 'Zona', 'Repartidor', 'Orden', 'Pedido', 'Cliente', 'Dirección', 'ETA', 'Hora real', 'Desvío (min)', 'Resultado', 'Incidencias', 'Min. desde salida'],
      ...[...reporte.paradas]
        .sort((a, b) => a.ruta.fecha.localeCompare(b.ruta.fecha) || a.ruta.codigo.localeCompare(b.ruta.codigo) || a.parada.orden - b.parada.orden)
        .map((p) => [
          p.ruta.codigo, p.ruta.fecha, p.ruta.zona, store.repartidorPorId(p.ruta.id_repartidor)?.nombre ?? '',
          p.parada.orden, p.pedido?.codigo ?? '', store.clientePorId(p.pedido?.id_cliente)?.nombre ?? '', p.pedido?.direccion_entrega ?? '',
          fmtHora(p.parada.eta), p.entrega ? fmtHora(p.entrega.fecha_hora) : '', redondear(p.desvio_min, 0),
          etiqueta[p.clase], p.incidencias, redondear(p.min_desde_salida, 0),
        ]),
    ];
    descargarArchivo(`reporte_paradas_${sufijo()}.csv`, aCSV(filas));
    toast(`CSV exportado: ${filas.length - 1} paradas.`);
  }

  // ───────────── Eventos ─────────────

  const form = $('#filtros');
  form.addEventListener('change', (e) => {
    const desde = $('#f-desde').value;
    const hasta = $('#f-hasta').value;
    if (!esFecha(desde) || !esFecha(hasta)) return;
    if (desde > hasta) {
      // Mantiene el rango válido moviendo el otro extremo.
      if (e.target.id === 'f-desde') $('#f-hasta').value = desde;
      else $('#f-desde').value = hasta;
    }
    f.desde = $('#f-desde').value;
    f.hasta = $('#f-hasta').value;
    f.zona = $('#f-zona').value;
    f.idRepartidor = Number($('#f-rep').value) || 0;
    actualizar();
  });
  form.addEventListener('submit', (e) => e.preventDefault());

  function aplicarPreset(id) {
    const p = PRESETS.find((x) => x.id === id);
    if (!p) return;
    if (p.id === 'todo') {
      const datos = rangoDatos();
      if (!datos) return;
      Object.assign(f, { desde: datos.min, hasta: datos.max });
    } else {
      const hasta = rangoPorDefecto().hasta;
      Object.assign(f, { desde: sumarDias(hasta, -(p.dias - 1)), hasta });
    }
    $('#f-desde').value = f.desde;
    $('#f-hasta').value = f.hasta;
    actualizar();
  }

  el.addEventListener('click', (e) => {
    const preset = e.target.closest('[data-preset]');
    if (preset) return aplicarPreset(preset.dataset.preset);
    const v = e.target.closest('[data-vista]');
    if (v && v.dataset.vista !== vista) {
      vista = v.dataset.vista;
      return actualizar();
    }
    const o = e.target.closest('[data-orden]');
    if (o) {
      const actual = orden[vista];
      const col = COLUMNAS[vista].find((c) => c.clave === o.dataset.orden);
      orden[vista] = actual.clave === col.clave ? { clave: col.clave, dir: -actual.dir } : { clave: col.clave, dir: col.num ? -1 : 1 };
      cuerpo.querySelector('.rep-tabla .table-wrap').outerHTML = htmlTabla();
      cuerpo.querySelector(`[data-orden="${col.clave}"]`)?.focus();
      return;
    }
    if (e.target.closest('#btn-csv-paradas')) return exportarParadas();
    const fila = e.target.closest('[data-filtrar-rep]');
    if (fila) {
      f.idRepartidor = Number(fila.dataset.filtrarRep);
      $('#f-rep').value = String(f.idRepartidor);
      actualizar();
    }
  });
  $('#btn-limpiar').addEventListener('click', () => {
    Object.assign(f, rangoPorDefecto(), { zona: '', idRepartidor: 0 });
    $('#f-desde').value = f.desde;
    $('#f-hasta').value = f.hasta;
    $('#f-zona').value = '';
    $('#f-rep').value = '0';
    actualizar();
  });
  $('#btn-csv')?.addEventListener('click', exportarTabla);
  $('#btn-imprimir')?.addEventListener('click', () => window.print());

  instalarTooltip(el, $('#tip'));
  actualizar();
}

// ───────────── KPIs ─────────────

/**
 * Variación frente al período anterior. `mejor` indica qué dirección es buena (+1 sube, -1 baja, 0 neutra).
 */
function htmlDelta(actual, previo, { mejor, unidad, formato }) {
  if (actual == null || previo == null) return '<span class="kpi-delta muted">Sin datos del período anterior</span>';
  const d = actual - previo;
  if (Math.abs(d) < 0.05) return '<span class="kpi-delta muted">= igual que el período anterior</span>';
  const bueno = mejor === 0 ? null : Math.sign(d) === mejor;
  const cls = bueno == null ? 'muted' : bueno ? 'txt-ok' : 'txt-err';
  return `<span class="kpi-delta ${cls}"><span aria-hidden="true">${d > 0 ? '▲' : '▼'}</span> ${d > 0 ? '+' : '−'}${formato(Math.abs(d))}${unidad} <span class="muted">vs. período anterior</span></span>`;
}

function htmlKpis({ kpis: k, anterior: a, porRuta }) {
  const tile = (etiqueta, valor, sub, delta, extra = '') => `
    <article class="kpi ${extra}">
      <p class="kpi-label">${etiqueta}</p>
      <p class="kpi-valor">${valor}</p>
      <p class="kpi-sub">${sub}</p>
      ${delta}
    </article>`;
  return `
    <section class="kpis" aria-label="Indicadores clave">
      ${tile('Total pedidos', ent.format(k.pedidos),
        `${ent.format(k.paradas)} paradas en ${porRuta.length} ruta${porRuta.length === 1 ? '' : 's'}${k.pendiente ? ` · ${k.pendiente} pendiente${k.pendiente === 1 ? '' : 's'}` : ''}`,
        htmlDelta(k.pedidos, a?.pedidos, { mejor: 0, unidad: '', formato: (x) => ent.format(x) }))}
      ${tile('Entregas a tiempo (OTD)', fmtPct(k.otd),
        `${k.aTiempo} de ${k.cerradas} visitas cerradas · ${k.retraso} con retraso`,
        htmlDelta(k.otd, a?.otd, { mejor: 1, unidad: ' pts', formato: (x) => dec1.format(x) }), 'kpi-hero')}
      ${tile('Tasa de incidencias', fmtPct(k.tasaIncidencias),
        `${k.incidencias} incidencia${k.incidencias === 1 ? '' : 's'} · ${k.fallido} intento${k.fallido === 1 ? '' : 's'} fallido${k.fallido === 1 ? '' : 's'}`,
        htmlDelta(k.tasaIncidencias, a?.tasaIncidencias, { mejor: -1, unidad: ' pts', formato: (x) => dec1.format(x) }))}
      ${tile('Tiempo promedio de entrega', fmtMin(k.tiempoPromMin),
        `desde la salida · ${fmtHoras(k.leadPromH)} desde el registro`,
        htmlDelta(k.tiempoPromMin, a?.tiempoPromMin, { mejor: -1, unidad: ' min', formato: (x) => ent.format(x) }))}
    </section>`;
}

// ───────────── Gráficos ─────────────

const SEGMENTOS = CLASES.map((c) => ({ ...c, cls: `seg-${c.id}` }));

function leyenda() {
  return `<ul class="leyenda-rep" aria-label="Leyenda">
    ${SEGMENTOS.map((s) => `<li><span class="sw ${s.cls}" aria-hidden="true"></span>${s.etiqueta}</li>`).join('')}
  </ul>`;
}

function htmlCumplimiento({ porRepartidor }) {
  const filas = [...porRepartidor].sort((a, b) => (b.otd ?? -1) - (a.otd ?? -1));
  return `
    <section class="card grafico" aria-labelledby="g-cumpl">
      <div class="card-head">
        <div>
          <h2 id="g-cumpl">Cumplimiento por repartidor</h2>
          <p class="muted small">Resultado de cada parada (% del total) · ordenado por OTD</p>
        </div>
      </div>
      ${leyenda()}
      <ul class="barras-apiladas">
        ${filas.map((x) => {
          const tip = [
            `${x.repartidor.nombre} · ${x.repartidor.vehiculo}`,
            `OTD ${fmtPct(x.otd)} · ${x.paradas} paradas en ${x.rutas} ruta${x.rutas === 1 ? '' : 's'}`,
            ...SEGMENTOS.map((s) => `${s.etiqueta}: ${x[s.id]}`),
            x.retrasoPromMin != null ? `Retraso promedio: +${ent.format(x.retrasoPromMin)} min` : '',
          ].filter(Boolean).join('\n');
          return `
            <li>
              <button type="button" class="barra-fila" data-tip="${esc(tip)}" data-filtrar-rep="${x.repartidor.id_repartidor}"
                aria-label="${esc(tip.replace(/\n/g, '. '))}. Filtrar por este repartidor.">
                <span class="barra-nombre">${esc(x.repartidor.nombre)}<small class="muted">${x.paradas} paradas</small></span>
                <span class="barra-pista">
                  ${SEGMENTOS.filter((s) => x[s.id]).map((s) => `<span class="seg ${s.cls}" style="flex-grow:${x[s.id]}"></span>`).join('')}
                </span>
                <span class="barra-valor">${fmtPct(x.otd)}</span>
              </button>
            </li>`;
        }).join('')}
      </ul>
      <p class="muted small grafico-pie">El porcentaje es el OTD. Pasa el cursor por una barra para ver el detalle; haz clic para filtrar por ese repartidor.</p>
    </section>`;
}

function htmlIncidencias({ porTipo, kpis }) {
  const total = porTipo.reduce((s, x) => s + x.total, 0);
  const max = Math.max(1, ...porTipo.map((x) => x.total));
  const abiertas = porTipo.reduce((s, x) => s + x.abiertas, 0);
  return `
    <section class="card grafico" aria-labelledby="g-inc">
      <div class="card-head">
        <div>
          <h2 id="g-inc">Distribución de incidencias</h2>
          <p class="muted small">${total} incidencia${total === 1 ? '' : 's'} por tipo · ${abiertas} abierta${abiertas === 1 ? '' : 's'}</p>
        </div>
      </div>
      ${total ? `
        <ul class="barras-h">
          ${porTipo.map((x) => {
            const tip = `${x.tipo}: ${x.total} (${fmtPct((x.total / total) * 100)})\nAbiertas: ${x.abiertas} · Resueltas: ${x.total - x.abiertas}`;
            return `
              <li class="barra-h" tabindex="0" data-tip="${esc(tip)}" aria-label="${esc(tip.replace(/\n/g, '. '))}">
                <span class="barra-nombre">${esc(x.tipo)}</span>
                <span class="barra-pista">${x.total ? `<span class="seg seg-inc" style="width:${(x.total / max) * 100}%"></span>` : ''}</span>
                <span class="barra-valor">${x.total}<small class="muted"> · ${fmtPct((x.total / total) * 100)}</small></span>
              </li>`;
          }).join('')}
        </ul>` : `
        <div class="empty-box">${icon('check', 'lg')}
          <p><strong>Sin incidencias en el período</strong></p>
          <p class="muted small">${kpis.paradas} paradas sin reportes de incidencias.</p>
        </div>`}
    </section>`;
}

// ───────────── Tooltip ─────────────

function instalarTooltip(raiz, tip) {
  let activo = null;
  const mostrar = (objetivo, x, y) => {
    activo = objetivo;
    tip.innerHTML = objetivo.dataset.tip.split('\n').map((l, i) => (i ? `<span>${esc(l)}</span>` : `<strong>${esc(l)}</strong>`)).join('');
    tip.hidden = false;
    const r = tip.getBoundingClientRect();
    const left = Math.min(Math.max(8, x + 14), window.innerWidth - r.width - 8);
    const top = y + 16 + r.height > window.innerHeight ? y - r.height - 12 : y + 16;
    tip.style.transform = `translate(${left}px, ${Math.max(8, top)}px)`;
  };
  const ocultar = () => {
    activo = null;
    tip.hidden = true;
  };
  raiz.addEventListener('pointermove', (e) => {
    const t = e.target.closest('[data-tip]');
    if (!t || e.pointerType === 'touch') return activo && ocultar();
    mostrar(t, e.clientX, e.clientY);
  });
  raiz.addEventListener('pointerleave', ocultar);
  raiz.addEventListener('focusin', (e) => {
    const t = e.target.closest('[data-tip]');
    if (!t || !t.matches(':focus-visible')) return ocultar();
    const r = t.getBoundingClientRect();
    mostrar(t, r.left + r.width / 2, r.bottom - 8);
  });
  raiz.addEventListener('focusout', ocultar);
}
