// IU-04 · Trazabilidad y Consulta: búsqueda por código o cliente, progreso de estados e historial.
import * as store from '../store.js';
import { esc, icon, fmtMonto, fmtFechaHora, fmtFechaCorta, fmtFecha, badgeEstado, normalizar, debounce } from '../utils.js';
import { fmtHora } from '../rutas.js';

const FALLIDO = 'Intento Fallido';

const PASOS = [
  { estado: 'Registrado', etiqueta: 'Registrado' },
  { estado: 'Asignado', etiqueta: 'Asignado a ruta' },
  { estado: 'En ruta', etiqueta: 'En ruta' },
  { estado: 'Entregado', etiqueta: 'Entregado' },
];

export function renderTrazabilidad(el, ctx) {
  let consulta = ctx.params.get('q') ?? '';
  let seleccion = Number(ctx.params.get('id')) || null;

  el.innerHTML = `
    <div class="page-head">
      <span class="mod-code">IU-04</span>
      <h1>Trazabilidad y Consulta</h1>
      <p class="muted">Busca un pedido por su código o por el nombre del cliente.</p>
    </div>
    <form class="card search-card" role="search" id="form-busqueda">
      <div class="search-box">
        ${icon('search')}
        <label for="q" class="sr-only">Código de pedido o nombre del cliente</label>
        <input id="q" type="search" autocomplete="off" placeholder="Ej. PED-2026-004 o Ferretería" value="${esc(consulta)}">
      </div>
      <button class="btn primary" type="submit">Buscar</button>
    </form>
    <div class="traz-layout">
      <aside class="traz-res" id="resultados" aria-label="Resultados"></aside>
      <section class="traz-det" id="detalle" aria-live="polite"></section>
    </div>`;

  const input = el.querySelector('#q');
  const resEl = el.querySelector('#resultados');
  const detEl = el.querySelector('#detalle');

  function sincronizarURL() {
    const p = new URLSearchParams();
    if (consulta.trim()) p.set('q', consulta.trim());
    if (seleccion) p.set('id', seleccion);
    const qs = p.toString();
    history.replaceState(null, '', `#/trazabilidad${qs ? `?${qs}` : ''}`);
  }

  function actualizar({ autoSeleccion = true } = {}) {
    const q = consulta.trim();
    const resultados = q ? store.buscarPedidos(q) : store.listarPedidos().slice(0, 6);

    if (q) {
      const exacto = resultados.find((p) => normalizar(p.codigo) === normalizar(q));
      if (autoSeleccion && exacto) seleccion = exacto.id_pedido;
      else if (autoSeleccion && resultados.length === 1) seleccion = resultados[0].id_pedido;
      else if (!resultados.some((p) => p.id_pedido === seleccion)) seleccion = null;
    }
    if (seleccion && !store.pedidoPorId(seleccion)) seleccion = null;

    pintarResultados(resultados, q);
    pintarDetalle();
    sincronizarURL();
  }

  function pintarResultados(lista, q) {
    resEl.innerHTML = `
      <p class="res-title">${q ? `${lista.length} resultado${lista.length === 1 ? '' : 's'} para “${esc(q)}”` : 'Pedidos recientes'}</p>
      ${lista.length ? `<ul class="res-list">
        ${lista.map((p) => `
          <li><button type="button" class="res-item ${p.id_pedido === seleccion ? 'active' : ''}" data-id="${p.id_pedido}" aria-pressed="${p.id_pedido === seleccion}">
            <span class="res-top"><strong class="mono">${esc(p.codigo)}</strong>${badgeEstado(p.estado)}</span>
            <span class="res-cli">${esc(p.cliente?.nombre)}</span>
            <span class="muted small">${esc(p.zona)} · ${fmtMonto(p.monto)}</span>
          </button></li>`).join('')}
      </ul>` : `
      <div class="empty-box">${icon('search', 'lg')}
        <p><strong>No se encontraron pedidos.</strong></p>
        <p class="muted small">Revisa el código (formato PED-2026-001) o escribe parte del nombre del cliente.</p>
      </div>`}`;
  }

  function pintarDetalle() {
    const d = seleccion ? store.detallePedido(seleccion) : null;
    // La evidencia (foto o firma) no se descarga con el resto de datos: se pide al abrir el pedido.
    if (d?.entrega?.evidencia_tipo && d.entrega.evidencia === undefined) {
      const id = seleccion;
      store.cargarEvidencia(d.entrega.id_entrega)
        .then(() => { if (seleccion === id && detEl.isConnected) pintarDetalle(); })
        .catch(() => {
          const aviso = detEl.querySelector('[data-evidencia]');
          if (aviso) aviso.textContent = 'No se pudo cargar la evidencia (sin conexión).';
        });
    }
    detEl.innerHTML = d ? htmlDetalle(d) : `
      <div class="card empty-box tall">${icon('box', 'lg')}
        <p><strong>Selecciona un pedido</strong></p>
        <p class="muted small">Verás su línea de progreso, los datos de entrega y el historial de eventos e incidencias.</p>
      </div>`;
  }

  resEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-id]');
    if (!b) return;
    seleccion = Number(b.dataset.id);
    actualizar({ autoSeleccion: false });
    if (window.matchMedia('(max-width: 1023px)').matches) detEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  input.addEventListener('input', debounce(() => {
    consulta = input.value;
    actualizar();
  }, 200));
  el.querySelector('#form-busqueda').addEventListener('submit', (e) => {
    e.preventDefault();
    consulta = input.value;
    actualizar();
  });

  actualizar({ autoSeleccion: !seleccion });
  if (!consulta) input.focus();
}

// ───────────────────────── Detalle ─────────────────────────

function htmlUbicacion(lat, lng, origen, precision) {
  if (lat == null || lng == null) return '';
  const txt = origen === 'GPS' ? `GPS ±${precision ?? '?'} m` : 'aproximada (sin GPS)';
  return `<a href="https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=18/${lat}/${lng}" target="_blank" rel="noopener">${icon('gps')} ${lat.toFixed(5)}, ${lng.toFixed(5)}</a> <span class="muted">· ${txt}</span>`;
}

function htmlDetalle({ pedido: p, cliente: c, ruta, repartidor, parada, totalParadas, entrega, incidencias, eventos }) {
  const abiertas = incidencias.filter((i) => i.estado === 'Abierta').length;
  const dato = (etiqueta, valor, ancho = false) =>
    `<div class="${ancho ? 'wide' : ''}"><dt>${etiqueta}</dt><dd>${valor || '<span class="muted">—</span>'}</dd></div>`;

  return `
    <article class="card detalle">
      <header class="detalle-head">
        <div>
          <p class="eyebrow">Pedido</p>
          <h2 class="mono">${esc(p.codigo)}</h2>
        </div>
        <div class="badges">
          ${badgeEstado(p.estado)}
          ${abiertas ? `<span class="badge badge-warn">${icon('alert')} ${abiertas} incidencia${abiertas > 1 ? 's' : ''} abierta${abiertas > 1 ? 's' : ''}</span>` : ''}
        </div>
      </header>

      ${htmlProgreso(p, eventos)}

      <dl class="info-grid">
        ${dato('Cliente', esc(c?.nombre))}
        ${dato('Teléfono', c?.telefono ? `<a href="tel:${esc(c.telefono)}">${esc(c.telefono)}</a>` : '')}
        ${dato('Dirección de entrega', `${icon('pin')} ${esc(p.direccion_entrega)}`, true)}
        ${dato('Zona urbana', esc(p.zona))}
        ${dato('Monto', `<strong>${fmtMonto(p.monto)}</strong>`)}
        ${dato('Registrado', `${fmtFechaHora(p.fecha_registro)} <span class="muted">(${esc(p.origen)})</span>`)}
        ${dato('Ruta', ruta ? `<span class="mono">${esc(ruta.codigo)}</span> · ${fmtFecha(`${ruta.fecha}T12:00:00-05:00`)} · ${esc(ruta.estado)}` : 'Sin asignar')}
        ${parada ? dato('Parada / ETA', `${parada.orden} de ${totalParadas} · ETA ${fmtHora(parada.eta)}`) : ''}
        ${dato('Repartidor', repartidor ? `${esc(repartidor.nombre)} <span class="muted">· ${esc(repartidor.vehiculo)} ${esc(repartidor.placa)}</span>` : '')}
        ${p.observaciones ? dato('Observaciones', esc(p.observaciones), true) : ''}
      </dl>

      ${entrega ? `
        <div class="alert ${entrega.resultado === 'Entregado' ? 'alert-ok' : 'alert-error'}">
          ${icon(entrega.resultado === 'Entregado' ? 'check' : 'x')}
          <div>
            <strong>${esc(entrega.resultado)} · ${fmtFechaHora(entrega.fecha_hora)}</strong>
            <p>${entrega.receptor ? `Recibió: ${esc(entrega.receptor)}. ` : ''}${esc(entrega.observacion)}</p>
            ${entrega.lat != null ? `<p class="small">Ubicación: ${htmlUbicacion(entrega.lat, entrega.lng, entrega.ubicacion_origen, entrega.precision_m)}</p>` : ''}
            ${entrega.evidencia && /^data:image\/(png|jpeg);base64,/.test(entrega.evidencia) ? `
              <figure class="evidencia">
                <img src="${entrega.evidencia}" alt="Evidencia de entrega (${esc(entrega.evidencia_tipo)})" loading="lazy">
                <figcaption class="muted small">${icon(entrega.evidencia_tipo === 'Firma' ? 'pen' : 'camera')} ${esc(entrega.evidencia_tipo)} del receptor</figcaption>
              </figure>` : entrega.evidencia_tipo && entrega.evidencia === undefined ? `
              <p class="muted small evidencia-cargando" data-evidencia="${entrega.id_entrega}">
                ${icon(entrega.evidencia_tipo === 'Firma' ? 'pen' : 'camera')} Cargando ${esc(entrega.evidencia_tipo.toLowerCase())} desde la nube…</p>` : ''}
          </div>
        </div>` : ''}

      ${incidencias.length ? `
        <h3 class="section-title">Incidencias <span class="count">${incidencias.length}</span></h3>
        <ul class="incidencias">
          ${incidencias.map((i) => `
            <li class="incidencia ${i.estado === 'Abierta' ? 'abierta' : 'resuelta'}">
              <div class="inc-top">
                <strong>${icon('alert')} ${esc(i.tipo)}</strong>
                <span class="badge ${i.estado === 'Abierta' ? 'badge-warn' : 'badge-ok'}">${esc(i.estado)}</span>
              </div>
              <p>${esc(i.descripcion)}</p>
              <p class="muted small">${fmtFechaHora(i.fecha_hora)} · ${esc(i.reportado_por)}</p>
              ${i.lat != null ? `<p class="small">${htmlUbicacion(i.lat, i.lng, i.ubicacion_origen, i.precision_m)}</p>` : ''}
              ${i.solucion ? `<p class="inc-sol"><b>Solución:</b> ${esc(i.solucion)}</p>` : ''}
            </li>`).join('')}
        </ul>` : ''}

      <h3 class="section-title">Historial de eventos</h3>
      ${htmlHistorial(eventos, incidencias)}
    </article>`;
}

function htmlProgreso(p, eventos) {
  const fallido = p.estado === FALLIDO;
  const actual = fallido ? PASOS.length - 1 : PASOS.findIndex((s) => s.estado === p.estado);

  return `
    <ol class="progreso" aria-label="Progreso del pedido">
      ${PASOS.map((paso, i) => {
        const esFinal = i === PASOS.length - 1;
        const estadoPaso = esFinal && fallido ? FALLIDO : paso.estado;
        const evento = eventos.findLast((e) => e.estado === estadoPaso);
        let cls = 'pendiente';
        if (i < actual || (i === actual && esFinal && !fallido)) cls = 'hecho';
        else if (i === actual) cls = fallido ? 'fallido' : 'actual';
        const marca = cls === 'fallido' ? icon('x') : cls === 'hecho' ? icon('check') : `<span>${i + 1}</span>`;
        return `
          <li class="paso ${cls}" ${i === actual ? 'aria-current="step"' : ''}>
            <span class="paso-dot">${marca}</span>
            <span class="paso-txt">
              <strong>${esFinal && fallido ? FALLIDO : paso.etiqueta}</strong>
              <small>${evento ? fmtFechaCorta(evento.fecha_hora) : 'Pendiente'}</small>
            </span>
          </li>`;
      }).join('')}
    </ol>`;
}

function htmlHistorial(eventos, incidencias) {
  const items = [
    ...eventos.map((e) => ({
      fecha: e.fecha_hora, tipo: `estado-${normalizar(e.estado).replace(/\s+/g, '-')}`, icono: e.estado === FALLIDO ? 'x' : 'check',
      titulo: e.estado, texto: e.descripcion, meta: e.usuario,
    })),
    ...incidencias.flatMap((i) => [
      { fecha: i.fecha_hora, tipo: 'incidencia', icono: 'alert', titulo: `Incidencia: ${i.tipo}`, texto: i.descripcion, meta: i.reportado_por },
      ...(i.fecha_resolucion ? [{
        fecha: i.fecha_resolucion, tipo: 'resolucion', icono: 'check', titulo: `Incidencia resuelta: ${i.tipo}`, texto: i.solucion, meta: '',
      }] : []),
    ]),
  ].sort((a, b) => new Date(b.fecha) - new Date(a.fecha));

  if (!items.length) return '<p class="muted">Sin eventos registrados.</p>';
  return `
    <ol class="timeline">
      ${items.map((it) => `
        <li class="tl-item tl-${it.tipo}">
          <span class="tl-dot">${icon(it.icono)}</span>
          <div class="tl-body">
            <div class="tl-top"><strong>${esc(it.titulo)}</strong><time class="muted small" datetime="${esc(it.fecha)}">${fmtFechaHora(it.fecha)}</time></div>
            ${it.texto ? `<p>${esc(it.texto)}</p>` : ''}
            ${it.meta ? `<p class="muted small">${esc(it.meta)}</p>` : ''}
          </div>
        </li>`).join('')}
    </ol>`;
}
