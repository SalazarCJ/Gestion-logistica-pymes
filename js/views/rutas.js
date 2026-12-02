// IU-02 · Planificación y Optimización de Rutas: selección por zona, secuencia optimizada,
// distancia/ETA, mapa interactivo, reordenamiento manual y asignación a un repartidor.
import * as store from '../store.js';
import { ZONAS } from '../data.js';
import { ALMACEN, MIN_SERVICIO, VELOCIDAD_DEFECTO, velocidadVehiculo } from '../geo.js';
import { optimizarSecuencia, calcularRuta, distanciaTotal, fechaLocal, aFecha, horaSugerida, fmtHora, fmtKm, fmtDuracion } from '../rutas.js';
import { cargarLeaflet, crearMapa, marcador, marcadorAlmacen, mapaNoDisponible } from '../mapa.js';
import { esc, icon, fmtMonto, toast, badgeEstado, badgeRuta } from '../utils.js';

/** Borrador de planificación: sobrevive a re-renderizados (cambio de pestaña, sincronización). */
let borrador = null;
let mapaActual = null;

function nuevoBorrador() {
  const conteo = store.contarPlanificablesPorZona();
  const zona = ZONAS.reduce((a, b) => ((conteo[b] ?? 0) > (conteo[a] ?? 0) ? b : a), ZONAS[0]);
  const fecha = fechaLocal();
  return {
    zona, fecha, hora: horaSugerida(fecha),
    seleccion: new Set(), secuencia: null, modo: 'Optimizada', kmOptimo: null, kmSeleccion: null,
    idRepartidor: null, asignada: null,
  };
}

export function renderRutas(el, ctx) {
  if (mapaActual) {
    mapaActual.observador.disconnect();
    mapaActual.mapa.remove();
    mapaActual = null;
  }
  borrador ??= nuevoBorrador();
  const b = borrador;
  if (b.fecha < fechaLocal()) b.fecha = fechaLocal();

  el.innerHTML = `
    <div class="page-head">
      <span class="mod-code">IU-02</span>
      <h1>Planificación y Optimización de Rutas</h1>
      <p class="muted">Elige los pedidos pendientes de una zona, optimiza la secuencia y asígnala a un repartidor disponible.</p>
    </div>
    <div id="aviso-asignada"></div>
    <div class="plan-layout">
      <div class="plan-col">
        <section class="card">
          <div class="plan-config">
            <div class="field">
              <label for="p-zona">Zona urbana</label>
              <select id="p-zona"></select>
            </div>
            <div class="field">
              <label for="p-fecha">Fecha de reparto</label>
              <input id="p-fecha" type="date" min="${fechaLocal()}" value="${esc(b.fecha)}">
            </div>
            <div class="field">
              <label for="p-hora">Salida del almacén</label>
              <input id="p-hora" type="time" step="300" value="${esc(b.hora)}">
            </div>
          </div>
        </section>
        <section class="card" id="sec-pendientes"></section>
        <section class="card" id="sec-secuencia" hidden></section>
        <section class="card" id="sec-asignar" hidden></section>
      </div>
      <section class="card plan-mapa" aria-label="Mapa de la ruta">
        <div id="mapa" class="mapa"><div class="empty-box tall">${icon('map', 'lg')}<p class="muted small">Cargando mapa…</p></div></div>
        <div class="mapa-foot">
          <span class="leyenda"><span class="mk mk-almacen mini"></span>Almacén</span>
          <span class="leyenda"><span class="mk mk-libre mini"></span>Pendiente</span>
          <span class="leyenda"><span class="mk mini"></span>Seleccionado / parada</span>
          <span class="muted">Clic en un marcador para incluirlo o quitarlo · arrástralo para corregir su ubicación.</span>
        </div>
      </section>
    </div>
    <section class="card" id="sec-rutas-dia"></section>`;

  const $ = (sel) => el.querySelector(sel);
  const selZona = $('#p-zona');
  const inFecha = $('#p-fecha');
  const inHora = $('#p-hora');

  // ───────────── Cálculos ─────────────

  const pendientes = () => store.pedidosPlanificables(b.zona);
  const punto = (p) => ({ id: p.id_pedido, lat: p.lat, lng: p.lng });

  function repartidorElegido() {
    if (!b.idRepartidor) return null;
    const r = store.repartidoresConDisponibilidad(b.fecha).find((x) => x.id_repartidor === b.idRepartidor);
    return r?.disponible ? r : null;
  }

  /** Plan actual (secuencia + métricas) con la hora y el vehículo elegidos. */
  function plan() {
    if (!b.secuencia?.length) return null;
    const porId = new Map(pendientes().map((p) => [p.id_pedido, p]));
    const pedidos = b.secuencia.map((id) => porId.get(id)).filter(Boolean);
    const rep = repartidorElegido();
    const calc = calcularRuta(pedidos.map(punto), { inicio: aFecha(b.fecha, b.hora), vehiculo: rep?.vehiculo });
    return { pedidos, calc, rep };
  }

  /** Quita de la selección lo que ya no está pendiente (asignado en otra pestaña, por ejemplo). */
  function sanear() {
    const ids = new Set(pendientes().map((p) => p.id_pedido));
    for (const id of b.seleccion) if (!ids.has(id)) b.seleccion.delete(id);
    if (b.secuencia) {
      b.secuencia = b.secuencia.filter((id) => ids.has(id));
      if (!b.secuencia.length) b.secuencia = null;
    }
    if (b.idRepartidor && !repartidorElegido()) b.idRepartidor = null;
  }

  function optimizar() {
    const porId = new Map(pendientes().map((p) => [p.id_pedido, p]));
    const elegidos = [...b.seleccion].map((id) => porId.get(id)).filter(Boolean).map(punto);
    if (!elegidos.length) {
      b.secuencia = null;
      return;
    }
    b.secuencia = optimizarSecuencia(elegidos);
    b.modo = 'Optimizada';
    b.kmSeleccion = distanciaTotal(elegidos);
    b.kmOptimo = distanciaTotal(b.secuencia.map((id) => punto(porId.get(id))));
  }

  function cambiarSeleccion(id, activo) {
    if (activo) b.seleccion.add(id);
    else b.seleccion.delete(id);
    if (b.secuencia) {
      if (b.modo === 'Optimizada') optimizar();
      else {
        b.secuencia = activo ? [...b.secuencia.filter((x) => x !== id), id] : b.secuencia.filter((x) => x !== id);
        if (!b.secuencia.length) b.secuencia = null;
      }
    }
    b.asignada = null;
  }

  function mover(desde, hasta) {
    if (hasta < 0 || hasta >= b.secuencia.length || desde === hasta) return;
    const [id] = b.secuencia.splice(desde, 1);
    b.secuencia.splice(hasta, 0, id);
    b.modo = 'Manual';
  }

  // ───────────── Pintado ─────────────

  function pintarZonas() {
    const conteo = store.contarPlanificablesPorZona();
    selZona.innerHTML = ZONAS.map((z) =>
      `<option value="${esc(z)}" ${z === b.zona ? 'selected' : ''}>${esc(z)} (${conteo[z] ?? 0})</option>`).join('');
  }

  function pintarPendientes() {
    const lista = pendientes();
    const sec = $('#sec-pendientes');
    const n = b.seleccion.size;
    const scroll = sec.querySelector('.check-list')?.scrollTop ?? 0;
    const enfocado = document.activeElement?.closest?.('#sec-pendientes [data-id]')?.dataset.id;
    sec.innerHTML = `
      <div class="card-head">
        <h2>Pedidos pendientes <span class="count">${lista.length}</span></h2>
        ${lista.length ? `<div class="toolbar-actions">
          <button class="btn ghost xs" type="button" data-accion="todos">Seleccionar todos</button>
          <button class="btn ghost xs" type="button" data-accion="ninguno" ${n ? '' : 'disabled'}>Ninguno</button>
        </div>` : ''}
      </div>
      ${lista.length ? `
        <ul class="check-list">
          ${lista.map((p) => `
            <li><label class="check-item">
              <input type="checkbox" data-id="${p.id_pedido}" ${b.seleccion.has(p.id_pedido) ? 'checked' : ''}>
              <span class="check-body">
                <span class="res-top"><strong class="mono">${esc(p.codigo)}</strong>
                  ${p.estado === 'Intento Fallido' ? `<span class="badge estado-intento-fallido">${icon('refresh')} Reprogramar</span>` : ''}</span>
                <span class="res-cli">${esc(p.cliente?.nombre)}</span>
                <span class="muted small">${icon('pin')} ${esc(p.direccion_entrega)}</span>
                <span class="muted small">${fmtMonto(p.monto)}${p.geo_origen === 'Zona' ? ' · <span class="txt-warn">ubicación aproximada: revisa el marcador</span>' : p.geo_origen === 'Manual' ? ' · ubicación corregida' : ''}</span>
              </span>
            </label></li>`).join('')}
        </ul>
        <div class="card-foot">
          <span class="muted small">${n} de ${lista.length} seleccionado${n === 1 ? '' : 's'}</span>
          <button class="btn primary" type="button" data-accion="optimizar" ${n ? '' : 'disabled'}>
            ${icon('wand')} ${b.secuencia ? 'Volver a optimizar' : 'Optimizar ruta'}${n ? ` (${n})` : ''}
          </button>
        </div>` : `
        <div class="empty-box">${icon('box', 'lg')}
          <p><strong>No hay pedidos pendientes en ${esc(b.zona)}.</strong></p>
          <p class="muted small">Los pedidos en estado Registrado o Intento Fallido aparecen aquí.</p>
        </div>`}`;
    const ul = sec.querySelector('.check-list');
    if (ul) ul.scrollTop = scroll;
    if (enfocado) sec.querySelector(`[data-id="${enfocado}"]`)?.focus();
  }

  function pintarSecuencia() {
    const sec = $('#sec-secuencia');
    const pl = plan();
    sec.hidden = !pl;
    if (!pl) return;
    const { pedidos, calc, rep } = pl;
    const extra = b.modo === 'Manual' && b.kmOptimo != null ? calc.distancia_km - b.kmOptimo : 0;
    const ahorro = b.modo === 'Optimizada' && b.kmSeleccion != null ? b.kmSeleccion - calc.distancia_km : 0;

    sec.innerHTML = `
      <div class="card-head">
        <h2>Secuencia de paradas</h2>
        <div class="toolbar-actions">
          <span class="badge ${b.modo === 'Optimizada' ? 'badge-ok' : 'badge-warn'}">${icon(b.modo === 'Optimizada' ? 'wand' : 'grip')} ${b.modo === 'Optimizada' ? 'Optimizada' : 'Orden manual'}</span>
          ${b.modo === 'Manual' ? `<button class="btn ghost xs" type="button" data-accion="optimizar">${icon('wand')} Re-optimizar</button>` : ''}
        </div>
      </div>
      <div class="metricas">
        <div class="metrica"><small>Paradas</small><strong>${pedidos.length}</strong></div>
        <div class="metrica"><small>Distancia</small><strong>${fmtKm(calc.distancia_km)}</strong></div>
        <div class="metrica"><small>Tiempo total</small><strong>${fmtDuracion(calc.duracion_min)}</strong></div>
        <div class="metrica"><small>Fin estimado</small><strong>${fmtHora(calc.fin)}</strong></div>
      </div>
      ${ahorro > 0.05 ? `<p class="nota ok">${icon('check')} La secuencia optimizada ahorra <b>${fmtKm(ahorro)}</b> frente al orden en que se seleccionaron los pedidos.</p>` : ''}
      ${extra > 0.05 ? `<p class="nota warn">${icon('alert')} Este orden recorre <b>${fmtKm(extra)}</b> más que la secuencia optimizada.</p>` : ''}
      <p class="muted small">
        Velocidad ${rep ? `de ${esc(rep.vehiculo.toLowerCase())}: ${calc.velocidad} km/h` : `promedio: ${VELOCIDAD_DEFECTO} km/h (al elegir repartidor se usa la de su vehículo)`}
        · ${MIN_SERVICIO} min por parada · distancia vial estimada.
      </p>
      <ol class="paradas" id="lista-paradas">
        <li class="parada parada-almacen">
          <span class="grip"></span>
          <span class="parada-num almacen">${icon('home')}</span>
          <span class="parada-info"><strong>${esc(ALMACEN.nombre)}</strong><span class="muted small">${esc(ALMACEN.direccion)}</span></span>
          <span class="parada-eta"><strong>${esc(b.hora)}</strong><small class="muted">salida</small></span>
          <span class="parada-ctrl"></span>
        </li>
        ${pedidos.map((p, i) => {
          const t = calc.tramos[i];
          return `
          <li class="parada" draggable="true" data-idx="${i}">
            <span class="grip" title="Arrastrar para reordenar">${icon('grip')}</span>
            <span class="parada-num">${i + 1}</span>
            <span class="parada-info">
              <strong>${esc(p.cliente?.nombre)}</strong>
              <span class="muted small">${esc(p.direccion_entrega)}</span>
              <span class="muted small mono">${esc(p.codigo)}</span>
            </span>
            <span class="parada-eta"><strong>${fmtHora(t.llegada)}</strong><small class="muted">+${fmtKm(t.distancia_km)}</small></span>
            <span class="parada-ctrl">
              <button type="button" class="icon-btn" data-mover="-1" data-idx="${i}" ${i === 0 ? 'disabled' : ''} aria-label="Subir parada ${i + 1}">${icon('up')}</button>
              <button type="button" class="icon-btn" data-mover="1" data-idx="${i}" ${i === pedidos.length - 1 ? 'disabled' : ''} aria-label="Bajar parada ${i + 1}">${icon('down')}</button>
              <button type="button" class="icon-btn danger" data-quitar="${p.id_pedido}" aria-label="Quitar ${esc(p.codigo)} de la ruta">${icon('x')}</button>
            </span>
          </li>`;
        }).join('')}
      </ol>
      <p class="hint">Arrastra las paradas o usa las flechas para cambiar el orden: la distancia y los ETA se recalculan al instante.</p>`;
  }

  function pintarAsignar() {
    const sec = $('#sec-asignar');
    const pl = plan();
    sec.hidden = !pl;
    if (!pl) return;
    const reps = store.repartidoresConDisponibilidad(b.fecha);
    const disponibles = reps.filter((r) => r.disponible).length;
    sec.innerHTML = `
      <div class="card-head">
        <h2>Asignar repartidor</h2>
        <span class="muted small">${disponibles} disponible${disponibles === 1 ? '' : 's'} el ${esc(b.fecha.split('-').reverse().join('/'))}</span>
      </div>
      <div class="rep-list" role="radiogroup" aria-label="Repartidor">
        ${reps.map((r) => `
          <label class="rep-opt ${r.disponible ? '' : 'no-disp'}">
            <input type="radio" name="rep" value="${r.id_repartidor}" ${r.disponible ? '' : 'disabled'} ${r.id_repartidor === b.idRepartidor ? 'checked' : ''}>
            <span class="check-body">
              <strong>${esc(r.nombre)}</strong>
              <span class="muted small">${esc(r.vehiculo)}${r.placa && r.placa !== '—' ? ` · ${esc(r.placa)}` : ''} · ${velocidadVehiculo(r.vehiculo)} km/h</span>
              ${r.disponible ? '<span class="badge badge-ok">Disponible</span>' : `<span class="badge badge-err">No disponible · ${esc(r.motivo)}</span>`}
            </span>
          </label>`).join('')}
      </div>
      <div class="card-foot">
        <span class="muted small">${pl.rep ? `Fin estimado con ${esc(pl.rep.nombre.split(' ')[0])}: <b>${fmtHora(pl.calc.fin)}</b>` : 'Elige un repartidor para ajustar los ETA a su vehículo.'}</span>
        <button class="btn primary" type="button" data-accion="asignar" ${pl.rep ? '' : 'disabled'}>${icon('check')} Asignar ruta</button>
      </div>`;
  }

  function pintarAviso() {
    const cont = $('#aviso-asignada');
    const a = b.asignada;
    cont.innerHTML = a ? `
      <div class="alert alert-ok">${icon('check')}
        <div>
          <strong>Ruta <span class="mono">${esc(a.codigo)}</span> asignada a ${esc(a.repartidor)}</strong>
          <p>${a.paradas} paradas · ${fmtKm(a.km)} · salida ${esc(a.hora)} · fin estimado ${esc(a.fin)}. El repartidor ya la ve en su vista móvil (IU-03).</p>
        </div>
        <button class="btn sm" type="button" data-accion="cerrar-aviso">Entendido</button>
      </div>` : '';
  }

  function pintarRutasDia() {
    const lista = store.rutasPorFecha(b.fecha);
    $('#sec-rutas-dia').innerHTML = `
      <div class="card-head"><h2>Rutas del ${esc(b.fecha.split('-').reverse().join('/'))} <span class="count">${lista.length}</span></h2></div>
      ${lista.length ? `
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>Ruta</th><th>Zona</th><th>Repartidor</th><th>Avance</th><th class="num">Distancia</th><th>Horario</th><th>Estado</th></tr></thead>
            <tbody>
              ${lista.map((r) => `
                <tr>
                  <td class="mono nowrap"><strong>${esc(r.ruta.codigo)}</strong><br><small class="muted">${esc(r.ruta.optimizacion ?? '')}</small></td>
                  <td class="nowrap">${esc(r.ruta.zona)}</td>
                  <td>${esc(r.repartidor?.nombre)}<br><small class="muted">${esc(r.repartidor?.vehiculo)}</small></td>
                  <td class="nowrap">${r.entregados + r.fallidos}/${r.total}
                    ${r.fallidos ? `<small class="txt-err">(${r.fallidos} fallido${r.fallidos === 1 ? '' : 's'})</small>` : ''}</td>
                  <td class="num nowrap">${r.ruta.distancia_km != null ? fmtKm(r.ruta.distancia_km) : '—'}</td>
                  <td class="nowrap">${esc(r.ruta.hora_inicio ?? '—')} → ${fmtHora(r.fin)}</td>
                  <td>${badgeRuta(r.ruta.estado)}</td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>` : '<p class="muted">Aún no hay rutas para esta fecha.</p>'}`;
  }

  // ───────────── Mapa ─────────────

  let ajustarVista = true;

  function pintarMapa() {
    if (!mapaActual) return;
    const { L, mapa, capa } = mapaActual;
    capa.clearLayers();
    const lista = pendientes();
    const orden = new Map((b.secuencia ?? []).map((id, i) => [id, i + 1]));
    const pl = plan();

    marcadorAlmacen(L).addTo(capa);
    if (pl) {
      L.polyline([[ALMACEN.lat, ALMACEN.lng], ...pl.pedidos.map((p) => [p.lat, p.lng])], {
        color: getComputedStyle(document.documentElement).getPropertyValue('--primary').trim() || '#0e7490',
        weight: 4, opacity: 0.85, dashArray: '8 6',
      }).addTo(capa);
    }
    for (const p of lista) {
      const n = orden.get(p.id_pedido);
      const sel = b.seleccion.has(p.id_pedido);
      const m = marcador(L, p, {
        texto: n ?? '',
        clase: n ? 'mk-sel' : sel ? 'mk-sel mk-punto' : 'mk-libre mk-punto',
        tam: n ? 28 : 18,
        draggable: ctx.permite('rutas.corregir_ubicacion'),
        zIndexOffset: n ? 500 : 0,
      });
      const t = pl && n ? pl.calc.tramos[n - 1] : null;
      m.bindTooltip(`<strong>${esc(p.codigo)}</strong> · ${esc(p.cliente?.nombre)}<br>${esc(p.direccion_entrega)}` +
        (t ? `<br>Parada ${n} · ETA ${fmtHora(t.llegada)}` : `<br><em>${sel ? 'Seleccionado' : 'Clic para incluir'}</em>`));
      m.on('click', () => {
        cambiarSeleccion(p.id_pedido, !b.seleccion.has(p.id_pedido));
        refrescar();
      });
      m.on('dragend', async () => {
        const { lat, lng } = m.getLatLng();
        const guardado = store.actualizarUbicacion(p.id_pedido, lat, lng); // se aplica al instante en la caché
        if (b.secuencia && b.modo === 'Optimizada') optimizar();
        refrescar();
        try {
          await guardado;
          toast(`Ubicación de ${p.codigo} corregida.`);
        } catch (e) {
          toast(`${e.message} Se restauró la ubicación anterior.`, 'error');
          if (b.secuencia && b.modo === 'Optimizada') optimizar();
          refrescar();
        }
      });
      m.addTo(capa);
    }

    if (ajustarVista) {
      const puntos = (pl ? pl.pedidos : lista).map((p) => [p.lat, p.lng]);
      if (puntos.length) mapa.fitBounds(L.latLngBounds([...puntos, [ALMACEN.lat, ALMACEN.lng]]), { padding: [36, 36], maxZoom: 15 });
      else mapa.setView([ALMACEN.lat, ALMACEN.lng], 12);
      ajustarVista = false;
    }
  }

  cargarLeaflet().then((L) => {
    const cont = $('#mapa');
    if (!cont?.isConnected) return;
    if (!L) return mapaNoDisponible(cont);
    cont.innerHTML = '';
    const mapa = crearMapa(L, cont);
    // El contenedor puede cambiar de tamaño con el layout (grid / responsive)
    const observador = new ResizeObserver(() => cont.isConnected && mapa.invalidateSize());
    observador.observe(cont);
    mapaActual = { L, mapa, observador, capa: L.layerGroup().addTo(mapa) };
    ajustarVista = true;
    pintarMapa();
  });

  function refrescar() {
    sanear();
    pintarZonas();
    pintarPendientes();
    pintarSecuencia();
    pintarAsignar();
    pintarAviso();
    pintarRutasDia();
    pintarMapa();
  }

  // ───────────── Eventos ─────────────

  selZona.addEventListener('change', () => {
    b.zona = selZona.value;
    b.seleccion.clear();
    b.secuencia = null;
    b.asignada = null;
    ajustarVista = true;
    refrescar();
  });
  inFecha.addEventListener('change', () => {
    if (!inFecha.value || inFecha.value < fechaLocal()) {
      inFecha.value = b.fecha;
      return toast('La fecha de reparto no puede ser anterior a hoy.', 'error');
    }
    b.fecha = inFecha.value;
    refrescar();
  });
  inHora.addEventListener('change', () => {
    if (!inHora.value) return;
    b.hora = inHora.value;
    refrescar();
  });

  el.addEventListener('change', (e) => {
    if (e.target.matches('.check-list input[data-id]')) {
      cambiarSeleccion(Number(e.target.dataset.id), e.target.checked);
      refrescar();
    } else if (e.target.name === 'rep') {
      b.idRepartidor = Number(e.target.value);
      refrescar();
    }
  });

  el.addEventListener('click', (e) => {
    const accion = e.target.closest('[data-accion]')?.dataset.accion;
    const btnMover = e.target.closest('[data-mover]');
    const btnQuitar = e.target.closest('[data-quitar]');

    if (btnMover) {
      const i = Number(btnMover.dataset.idx);
      mover(i, i + Number(btnMover.dataset.mover));
      refrescar();
      el.querySelector(`[data-mover="${btnMover.dataset.mover}"][data-idx="${i + Number(btnMover.dataset.mover)}"]`)?.focus();
    } else if (btnQuitar) {
      cambiarSeleccion(Number(btnQuitar.dataset.quitar), false);
      refrescar();
    } else if (accion === 'todos') {
      pendientes().forEach((p) => b.seleccion.add(p.id_pedido));
      if (b.secuencia) optimizar();
      refrescar();
    } else if (accion === 'ninguno') {
      b.seleccion.clear();
      b.secuencia = null;
      refrescar();
    } else if (accion === 'optimizar') {
      optimizar();
      ajustarVista = true;
      refrescar();
      if (window.matchMedia('(max-width: 1100px)').matches) $('#sec-secuencia').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else if (accion === 'asignar') {
      asignar(e.target.closest('[data-accion]'));
    } else if (accion === 'cerrar-aviso') {
      b.asignada = null;
      pintarAviso();
    }
  });

  // Arrastrar y soltar (escritorio). En pantallas táctiles se usan las flechas.
  let arrastrando = null;
  el.addEventListener('dragstart', (e) => {
    const li = e.target.closest?.('.parada[data-idx]');
    if (!li) return;
    arrastrando = Number(li.dataset.idx);
    li.classList.add('arrastrando');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(arrastrando));
  });
  el.addEventListener('dragover', (e) => {
    const li = e.target.closest?.('.parada[data-idx]');
    if (arrastrando == null || !li) return;
    e.preventDefault();
    const r = li.getBoundingClientRect();
    const despues = e.clientY > r.top + r.height / 2;
    el.querySelectorAll('.drop-antes, .drop-despues').forEach((x) => x.classList.remove('drop-antes', 'drop-despues'));
    li.classList.add(despues ? 'drop-despues' : 'drop-antes');
  });
  el.addEventListener('drop', (e) => {
    const li = e.target.closest?.('.parada[data-idx]');
    if (arrastrando == null || !li) return;
    e.preventDefault();
    let destino = Number(li.dataset.idx) + (li.classList.contains('drop-despues') ? 1 : 0);
    if (destino > arrastrando) destino--;
    mover(arrastrando, destino);
    arrastrando = null;
    refrescar();
  });
  el.addEventListener('dragend', () => {
    arrastrando = null;
    el.querySelectorAll('.arrastrando, .drop-antes, .drop-despues').forEach((x) => x.classList.remove('arrastrando', 'drop-antes', 'drop-despues'));
  });

  let asignando = false;
  async function asignar(btn) {
    if (!ctx.permite('rutas.planificar')) return toast('Tu rol no tiene permiso para asignar rutas.', 'error');
    const pl = plan();
    if (!pl?.rep) return toast('Elige un repartidor disponible.', 'error');
    if (asignando) return;
    asignando = true;
    const textoBtn = btn?.innerHTML;
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Asignando…';
    }
    try {
      const { ruta, repartidor, calc } = await store.crearRuta({
        zona: b.zona, fecha: b.fecha, hora_inicio: b.hora, id_repartidor: pl.rep.id_repartidor,
        optimizacion: b.modo, secuencia: b.secuencia,
      });
      toast(`Ruta ${ruta.codigo} asignada a ${repartidor.nombre}.`);
      Object.assign(b, {
        seleccion: new Set(), secuencia: null, modo: 'Optimizada', kmOptimo: null, kmSeleccion: null, idRepartidor: null,
        asignada: {
          codigo: ruta.codigo, repartidor: repartidor.nombre, paradas: calc.tramos.length,
          km: calc.distancia_km, hora: b.hora, fin: fmtHora(calc.fin),
        },
      });
      ajustarVista = true;
      refrescar();
      $('#aviso-asignada').scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch (err) {
      toast(err.message, 'error');
      if (btn?.isConnected) {
        btn.disabled = false;
        btn.innerHTML = textoBtn;
      }
      refrescar();
    } finally {
      asignando = false;
    }
  }

  refrescar();
}
