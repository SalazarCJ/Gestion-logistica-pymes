// IU-03 · Vista Móvil del Repartidor: ruta asignada, progreso, confirmación de entrega con evidencia
// (foto o firma + hora + GPS con respaldo) y registro de incidencias (Intento Fallido).
import * as store from '../store.js';
import { TIPOS_INCIDENCIA } from '../data.js';
import { ALMACEN, capturarUbicacion } from '../geo.js';
import { calcularRuta, aFecha, fmtHora, fmtKm, fmtDuracion } from '../rutas.js';
import { cargarLeaflet, crearMapa, marcador, marcadorAlmacen, mapaNoDisponible } from '../mapa.js';
import { crearFirma } from '../firma.js';
import { esc, icon, fmtMonto, fmtFechaHora, toast, badgeRuta, comprimirImagen } from '../utils.js';

/** Estado de la vista que se conserva entre re-renderizados. */
const estado = { idRuta: null, foco: null, mapaAbierto: false };
let mapaMovil = null;

const fmtDia = (fecha) => new Intl.DateTimeFormat('es-PE', { weekday: 'short', day: '2-digit', month: 'short' })
  .format(new Date(`${fecha}T12:00:00`));

export function renderRepartidor(el, ctx) {
  if (mapaMovil) {
    mapaMovil.remove();
    mapaMovil = null;
  }
  // La cuenta del repartidor está vinculada a su ficha en trepartidor (por teléfono al registrarse).
  const vinculado = store.repartidorDelUsuario();
  const idRep = vinculado?.id_repartidor ?? null;

  el.innerHTML = `
    <div class="movil">
      <div class="page-head">
        <span class="mod-code">IU-03</span>
        <h1>Mis entregas</h1>
      </div>
      <div class="movil-top card">
        <div class="field">
          <span class="field-label">Repartidor</span>
          <p class="rep-activo">${vinculado
            ? `${icon('truck')} <strong>${esc(vinculado.nombre)}</strong> <span class="muted">· ${esc(vinculado.vehiculo)}${vinculado.placa && vinculado.placa !== '—' ? ` · ${esc(vinculado.placa)}` : ''}</span>`
            : `<span class="muted">Cuenta sin vincular</span>`}</p>
        </div>
        <div class="field" id="wrap-ruta"></div>
      </div>
      <div id="m-cuerpo" class="movil-cuerpo"></div>
    </div>
    <dialog class="sheet" id="dlg" aria-labelledby="dlg-titulo"></dialog>`;

  const $ = (sel) => el.querySelector(sel);
  const dlg = $('#dlg');

  dlg.addEventListener('click', (e) => {
    if (e.target === dlg || e.target.closest('[data-cerrar]')) dlg.close();
  });

  // ───────────── Pintado ─────────────

  function pintar() {
    if (mapaMovil) {
      mapaMovil.remove();
      mapaMovil = null;
    }
    const rutas = idRep ? store.rutasDeRepartidor(idRep) : [];
    if (!rutas.some((r) => r.ruta.id_ruta === estado.idRuta)) estado.idRuta = rutas[0]?.ruta.id_ruta ?? null;

    $('#wrap-ruta').innerHTML = rutas.length > 1 ? `
      <label for="m-ruta">Ruta</label>
      <select id="m-ruta">
        ${rutas.map((r) => `<option value="${r.ruta.id_ruta}" ${r.ruta.id_ruta === estado.idRuta ? 'selected' : ''}>
          ${esc(r.ruta.codigo)} · ${esc(fmtDia(r.ruta.fecha))} · ${esc(r.ruta.estado)}</option>`).join('')}
      </select>` : '';

    const cuerpo = $('#m-cuerpo');
    const det = estado.idRuta ? store.detalleRuta(estado.idRuta) : null;
    if (!vinculado) {
      cuerpo.innerHTML = `
        <div class="card empty-box tall">${icon('user', 'lg')}
          <p><strong>Tu cuenta no está vinculada a un repartidor</strong></p>
          <p class="muted small">Pide al coordinador que registre tu ficha de repartidor con el teléfono de tu cuenta
            (${esc(ctx.perfil.telefono || 'sin teléfono')}).</p>
        </div>`;
      return;
    }
    if (!det) {
      cuerpo.innerHTML = `
        <div class="card empty-box tall">${icon('route', 'lg')}
          <p><strong>No tienes rutas asignadas</strong></p>
          <p class="muted small">Cuando el coordinador te asigne una ruta (IU-02) aparecerá aquí con sus paradas en orden.</p>
        </div>`;
      return;
    }

    const pendientes = det.paradas.filter((x) => !x.resultado);
    if (!pendientes.some((x) => x.id_pedido === estado.foco)) estado.foco = pendientes[0]?.id_pedido ?? null;
    const etas = etasActuales(det);
    const actual = pendientes.find((x) => x.id_pedido === estado.foco);

    cuerpo.innerHTML = `
      ${htmlResumen(det)}
      ${actual ? htmlParadaActual(det, actual, etas.get(actual.id_pedido), actual === pendientes[0]) : ''}
      <details class="card mapa-det" id="det-mapa" ${estado.mapaAbierto ? 'open' : ''}>
        <summary>${icon('map')} Mapa de la ruta</summary>
        <div class="mapa mapa-movil" id="m-mapa"></div>
      </details>
      <section class="card">
        <h2 class="section-title">Paradas <span class="count">${det.total}</span></h2>
        <ol class="stops">${det.paradas.map((x) => htmlStop(x, etas.get(x.id_pedido), det)).join('')}</ol>
      </section>`;

    if (estado.mapaAbierto) montarMapa(det);
  }

  /** ETA de las paradas pendientes recalculado desde la última parada cerrada y la hora actual. */
  function etasActuales(det) {
    const etas = new Map(det.paradas.map((x) => [x.id_pedido, new Date(x.eta)]));
    if (det.ruta.estado !== 'En curso') return etas;
    const cerradas = det.paradas.filter((x) => x.entrega).sort((a, b) => new Date(a.entrega.fecha_hora) - new Date(b.entrega.fecha_hora));
    const ultima = cerradas.at(-1);
    const origen = ultima
      ? { lat: ultima.entrega.lat ?? ultima.pedido.lat, lng: ultima.entrega.lng ?? ultima.pedido.lng }
      : ALMACEN;
    const inicio = new Date(Math.max(Date.now(), aFecha(det.ruta.fecha, det.ruta.hora_inicio).getTime()));
    const pend = det.paradas.filter((x) => !x.resultado).map((x) => ({ id: x.id_pedido, lat: x.pedido.lat, lng: x.pedido.lng }));
    calcularRuta(pend, { inicio, vehiculo: det.repartidor?.vehiculo, origen }).tramos.forEach((t) => etas.set(t.id, t.llegada));
    return etas;
  }

  function htmlResumen(det) {
    const { ruta, total, entregados, fallidos } = det;
    const hechos = entregados + fallidos;
    const pct = (n) => (total ? (n / total) * 100 : 0);
    return `
      <section class="card ruta-card">
        <div class="ruta-top">
          <div>
            <p class="eyebrow">Ruta asignada</p>
            <h2 class="mono">${esc(ruta.codigo)}</h2>
            <p class="muted small">${esc(ruta.zona)} · ${esc(fmtDia(ruta.fecha))} · salida ${esc(ruta.hora_inicio ?? '—')}
              ${ruta.distancia_km != null ? ` · ${fmtKm(ruta.distancia_km)}` : ''}${ruta.duracion_min ? ` · ${fmtDuracion(ruta.duracion_min)}` : ''}</p>
          </div>
          ${badgeRuta(ruta.estado)}
        </div>
        <div class="progreso-ruta">
          <div class="barra" role="progressbar" aria-label="Paradas completadas" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${hechos}">
            <span class="ok" style="width:${pct(entregados)}%"></span><span class="err" style="width:${pct(fallidos)}%"></span>
          </div>
          <div class="progreso-txt">
            <span><strong>${hechos} de ${total}</strong> paradas</span>
            <span class="conteos">
              <span class="txt-ok">${icon('check')} ${entregados}</span>
              <span class="txt-err">${icon('x')} ${fallidos}</span>
              <span class="muted">${icon('clock')} ${total - hechos}</span>
            </span>
          </div>
        </div>
        ${ruta.estado === 'Planificada' && ctx.permite('entregas.registrar') ? `
          <button class="btn primary lg block" type="button" data-accion="iniciar">${icon('play')} Iniciar ruta</button>
          <p class="muted small center">Al iniciar, los pedidos pasan a "En ruta" y se habilita la confirmación de entregas.</p>` : ''}
        ${ruta.estado === 'Completada' ? `
          <div class="alert alert-ok">${icon('check')}
            <div><strong>Ruta completada</strong>
              <p>${entregados} entregado${entregados === 1 ? '' : 's'}${fallidos ? ` y ${fallidos} intento${fallidos === 1 ? '' : 's'} fallido${fallidos === 1 ? '' : 's'} (quedan para reprogramar)` : ''}.
              ${ruta.fecha_fin ? `Cerrada ${fmtFechaHora(ruta.fecha_fin)}.` : ''}</p></div>
          </div>` : ''}
      </section>`;
  }

  function htmlParadaActual(det, x, eta, esSiguiente) {
    const p = x.pedido;
    const c = x.cliente;
    const planeada = new Date(x.eta);
    const retraso = det.ruta.estado === 'En curso' ? Math.round((eta - planeada) / 60e3) : 0;
    const habilitado = det.ruta.estado === 'En curso' && ctx.permite('entregas.registrar');
    return `
      <section class="card parada-actual" aria-label="Parada actual">
        <div class="pa-head">
          <span class="parada-num lg">${x.orden}</span>
          <div class="pa-titulo">
            <p class="eyebrow">${esSiguiente ? 'Siguiente parada' : 'Parada seleccionada'} · ${x.orden} de ${det.total}</p>
            <h2>${esc(c?.nombre)}</h2>
          </div>
          <div class="pa-eta"><strong>${fmtHora(eta)}</strong><small>ETA</small></div>
        </div>
        <p class="pa-dir">${icon('pin')} ${esc(p.direccion_entrega)}</p>
        <p class="muted small"><span class="mono">${esc(p.codigo)}</span> · ${fmtMonto(p.monto)}${retraso > 10 ? ` · <span class="txt-warn">${icon('clock')} +${retraso} min sobre lo planificado (${fmtHora(planeada)})</span>` : ''}</p>
        ${p.observaciones ? `<p class="nota warn">${icon('alert')} ${esc(p.observaciones)}</p>` : ''}
        ${x.incidencia?.estado === 'Abierta' ? `<p class="nota warn">${icon('alert')} Incidencia previa: ${esc(x.incidencia.tipo)}</p>` : ''}
        <div class="pa-links">
          ${c?.telefono ? `<a class="btn" href="tel:${esc(c.telefono)}">${icon('phone')} Llamar</a>` : ''}
          <a class="btn" href="https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}" target="_blank" rel="noopener">${icon('nav')} Cómo llegar</a>
        </div>
        <div class="pa-acciones">
          <button class="btn danger-ghost lg" type="button" data-accion="incidencia" ${habilitado ? '' : 'disabled'}>${icon('alert')} Incidencia</button>
          <button class="btn primary lg" type="button" data-accion="entregar" ${habilitado ? '' : 'disabled'}>${icon('check')} Entregado</button>
        </div>
        ${habilitado ? '' : '<p class="muted small center">Inicia la ruta para registrar entregas o incidencias.</p>'}
      </section>`;
  }

  function htmlStop(x, eta, det) {
    const c = x.cliente;
    const e = x.entrega;
    if (x.resultado) {
      const ok = x.resultado === 'Entregado';
      return `
        <li class="stop ${ok ? 'hecho' : 'fallido'}">
          <span class="stop-ico">${icon(ok ? 'check' : 'x')}</span>
          <span class="stop-info">
            <strong>${esc(c?.nombre)}</strong>
            <small class="muted">${esc(x.pedido.direccion_entrega)}</small>
            <small class="${ok ? 'txt-ok' : 'txt-err'}">${ok ? `Entregado ${fmtHora(e.fecha_hora)}${e.receptor ? ` · ${esc(e.receptor)}` : ''}` : `Intento fallido ${fmtHora(e.fecha_hora)} · ${esc(x.incidencia?.tipo ?? e.observacion)}`}</small>
          </span>
          <span class="stop-eta muted">${x.orden}</span>
        </li>`;
    }
    const activo = x.id_pedido === estado.foco;
    return `
      <li>
        <button type="button" class="stop ${activo ? 'activo' : ''}" data-foco="${x.id_pedido}" ${activo ? 'aria-current="true"' : ''}>
          <span class="stop-ico num">${x.orden}</span>
          <span class="stop-info">
            <strong>${esc(c?.nombre)}</strong>
            <small class="muted">${esc(x.pedido.direccion_entrega)}</small>
            <small class="muted mono">${esc(x.pedido.codigo)} · +${fmtKm(x.distancia_tramo_km ?? 0)}</small>
          </span>
          <span class="stop-eta"><strong>${fmtHora(eta)}</strong>${det.ruta.estado === 'En curso' ? '<small class="muted">ETA</small>' : '<small class="muted">plan</small>'}</span>
        </button>
      </li>`;
  }

  // ───────────── Mapa (bajo demanda) ─────────────

  function montarMapa(det) {
    cargarLeaflet().then((L) => {
      const cont = $('#m-mapa');
      if (!cont?.isConnected || mapaMovil) return;
      if (!L) return mapaNoDisponible(cont);
      const mapa = crearMapa(L, cont);
      mapaMovil = mapa;
      marcadorAlmacen(L).addTo(mapa);
      const ptos = det.paradas.map((x) => [x.pedido.lat, x.pedido.lng]);
      L.polyline([[ALMACEN.lat, ALMACEN.lng], ...ptos], { color: '#0e7490', weight: 4, opacity: 0.8, dashArray: '8 6' }).addTo(mapa);
      for (const x of det.paradas) {
        const clase = x.resultado === 'Entregado' ? 'mk-ok' : x.resultado ? 'mk-err' : x.id_pedido === estado.foco ? 'mk-sel mk-actual' : 'mk-sel';
        marcador(L, x.pedido, { texto: x.orden, clase, tam: 28 })
          .bindTooltip(`${x.orden}. ${esc(x.cliente?.nombre)}<br>${esc(x.pedido.direccion_entrega)}`)
          .on('click', () => {
            if (x.resultado) return;
            estado.foco = x.id_pedido;
            pintar();
            el.querySelector('.parada-actual')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          })
          .addTo(mapa);
      }
      mapa.fitBounds(L.latLngBounds([...ptos, [ALMACEN.lat, ALMACEN.lng]]), { padding: [28, 28], maxZoom: 15 });
      setTimeout(() => mapa.invalidateSize(), 50);
    });
  }

  // ───────────── Diálogos ─────────────

  function bloqueCaptura() {
    return `
      <div class="captura" aria-live="polite">
        <span>${icon('clock')} Hora de registro: <b data-reloj>${new Date().toLocaleTimeString('es-PE')}</b></span>
        <span data-gps>${icon('gps')} Obteniendo ubicación GPS…</span>
      </div>`;
  }

  /** Inicia reloj y GPS del diálogo. Devuelve la promesa de ubicación (nunca falla: usa respaldo). */
  function iniciarCaptura(pedido) {
    const reloj = dlg.querySelector('[data-reloj]');
    const timer = setInterval(() => { reloj.textContent = new Date().toLocaleTimeString('es-PE'); }, 1000);
    dlg.addEventListener('close', () => clearInterval(timer), { once: true });
    const promesa = capturarUbicacion(pedido);
    promesa.then((u) => {
      const gps = dlg.querySelector('[data-gps]');
      if (!gps) return;
      gps.className = u.origen === 'GPS' ? 'txt-ok' : 'txt-warn';
      gps.innerHTML = u.origen === 'GPS'
        ? `${icon('gps')} GPS: ${u.lat.toFixed(5)}, ${u.lng.toFixed(5)} (±${u.precision_m} m)`
        : `${icon('alert')} Sin GPS (${esc(u.motivo)}). Se registrará la ubicación de la dirección de entrega.`;
    });
    return promesa;
  }

  function abrirEntrega(x) {
    const c = x.cliente;
    dlg.innerHTML = `
      <form class="sheet-form" novalidate>
        <header class="sheet-head">
          <div>
            <p class="eyebrow">Confirmar entrega · parada ${x.orden}</p>
            <h2 id="dlg-titulo">${esc(c?.nombre)}</h2>
            <p class="muted small"><span class="mono">${esc(x.pedido.codigo)}</span> · ${fmtMonto(x.pedido.monto)}</p>
          </div>
          <button type="button" class="icon-btn" data-cerrar aria-label="Cerrar">${icon('x')}</button>
        </header>

        <div class="field">
          <label for="d-receptor">¿Quién recibe? <span class="req" aria-hidden="true">*</span></label>
          <input id="d-receptor" maxlength="80" autocomplete="off" placeholder="Nombre (y relación: vigilante, familiar…)" aria-describedby="err-receptor">
          ${c?.nombre ? `<div class="chips-rapidos"><button type="button" class="chip chip-btn" data-receptor="${esc(c.nombre)}">${icon('user')} El titular: ${esc(c.nombre)}</button></div>` : ''}
          <p class="field-error" id="err-receptor"></p>
        </div>

        <div class="field">
          <span class="label">Evidencia <span class="req" aria-hidden="true">*</span></span>
          <div class="segmented full" role="group" aria-label="Tipo de evidencia">
            <button type="button" data-ev="Foto" aria-pressed="true">${icon('camera')} Foto</button>
            <button type="button" data-ev="Firma" aria-pressed="false">${icon('pen')} Firma</button>
          </div>
          <div data-panel="Foto">
            <label class="foto-drop" id="foto-drop">
              <input type="file" accept="image/*" capture="environment" class="sr-only" id="d-foto">
              ${icon('camera', 'lg')}
              <strong>Tomar o subir foto</strong>
              <span class="muted small">Del paquete entregado o la fachada</span>
            </label>
            <div class="foto-prev" hidden>
              <img alt="Foto de evidencia">
              <button type="button" class="btn ghost sm" data-cambiar-foto>${icon('camera')} Cambiar foto</button>
            </div>
          </div>
          <div data-panel="Firma" hidden>
            <canvas class="firma" aria-label="Área de firma: firma con el dedo"></canvas>
            <div class="firma-foot">
              <span class="muted small" data-firma-estado>Pide al receptor que firme en el recuadro.</span>
              <button type="button" class="btn ghost xs" data-limpiar>Limpiar</button>
            </div>
          </div>
          <p class="field-error" id="err-evidencia"></p>
        </div>

        <div class="field">
          <label for="d-obs">Observación</label>
          <textarea id="d-obs" rows="2" maxlength="200" placeholder="Opcional: dejado en recepción, pagó en efectivo…"></textarea>
        </div>

        ${bloqueCaptura()}
        <p class="field-error" id="err-general" role="alert"></p>

        <footer class="sheet-foot">
          <button type="button" class="btn ghost lg" data-cerrar>Cancelar</button>
          <button type="submit" class="btn primary lg">${icon('check')} Confirmar entrega</button>
        </footer>
      </form>`;
    dlg.showModal();

    const form = dlg.querySelector('form');
    const inReceptor = form.querySelector('#d-receptor');
    const inFoto = form.querySelector('#d-foto');
    const prev = form.querySelector('.foto-prev');
    const drop = form.querySelector('#foto-drop');
    const firma = crearFirma(form.querySelector('.firma'));
    const ubicacion = iniciarCaptura(x.pedido);
    let modo = 'Foto';
    let foto = null;

    const error = (id, msg) => {
      form.querySelector(`#${id}`).textContent = msg;
    };

    form.querySelector('[data-receptor]')?.addEventListener('click', (e) => {
      inReceptor.value = e.currentTarget.dataset.receptor;
      error('err-receptor', '');
      inReceptor.removeAttribute('aria-invalid');
    });
    form.querySelector('.segmented').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-ev]');
      if (!btn) return;
      modo = btn.dataset.ev;
      form.querySelectorAll('[data-ev]').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
      form.querySelectorAll('[data-panel]').forEach((p) => { p.hidden = p.dataset.panel !== modo; });
      if (modo === 'Firma' && firma.vacia()) firma.preparar();
      error('err-evidencia', '');
    });
    form.querySelector('.firma').addEventListener('firma', () => {
      form.querySelector('[data-firma-estado]').textContent = firma.vacia() ? 'Pide al receptor que firme en el recuadro.' : 'Firma capturada.';
      if (!firma.vacia()) error('err-evidencia', '');
    });
    form.querySelector('[data-limpiar]').addEventListener('click', () => firma.limpiar());
    form.querySelector('[data-cambiar-foto]').addEventListener('click', () => inFoto.click());
    inFoto.addEventListener('change', async () => {
      const file = inFoto.files[0];
      if (!file) return;
      if (!file.type.startsWith('image/')) return error('err-evidencia', 'El archivo no es una imagen.');
      try {
        foto = await comprimirImagen(file);
      } catch (err) {
        foto = null;
        return error('err-evidencia', err.message);
      }
      prev.querySelector('img').src = foto;
      prev.hidden = false;
      drop.hidden = true;
      error('err-evidencia', '');
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const receptor = inReceptor.value.trim().replace(/\s+/g, ' ');
      let ok = true;
      if (receptor.length < 3) {
        error('err-receptor', 'Indica el nombre de quien recibe (mínimo 3 caracteres).');
        inReceptor.setAttribute('aria-invalid', 'true');
        ok = false;
      } else {
        error('err-receptor', '');
        inReceptor.removeAttribute('aria-invalid');
      }
      const evidencia = modo === 'Foto' ? foto : firma.vacia() ? null : firma.aDataURL();
      if (!evidencia) {
        error('err-evidencia', modo === 'Foto' ? 'Toma o sube una foto como evidencia.' : 'Falta la firma del receptor.');
        ok = false;
      }
      if (!ok) return;

      const btn = form.querySelector('[type="submit"]');
      btn.disabled = true;
      btn.textContent = 'Guardando…';
      const u = await ubicacion;
      try {
        btn.textContent = 'Guardando en la nube…';
        const r = await store.registrarEntrega(estado.idRuta, x.id_pedido, {
          receptor, observacion: form.querySelector('#d-obs').value.trim(), evidencia_tipo: modo, evidencia, ubicacion: u,
        });
        dlg.close();
        toast(`${x.pedido.codigo} entregado${u.origen === 'GPS' ? '' : ' (ubicación aproximada)'}.`);
        if (r.completada) toast('¡Ruta completada!');
        estado.foco = null;
        pintar();
      } catch (err) {
        btn.disabled = false;
        btn.innerHTML = `${icon('check')} Confirmar entrega`;
        error('err-general', err.message);
      }
    });
    inReceptor.focus();
  }

  function abrirIncidencia(x) {
    dlg.innerHTML = `
      <form class="sheet-form" novalidate>
        <header class="sheet-head">
          <div>
            <p class="eyebrow">Registrar incidencia · parada ${x.orden}</p>
            <h2 id="dlg-titulo">${esc(x.cliente?.nombre)}</h2>
            <p class="muted small"><span class="mono">${esc(x.pedido.codigo)}</span> · ${esc(x.pedido.direccion_entrega)}</p>
          </div>
          <button type="button" class="icon-btn" data-cerrar aria-label="Cerrar">${icon('x')}</button>
        </header>

        <fieldset class="field tipo-field">
          <legend class="label">Motivo <span class="req" aria-hidden="true">*</span></legend>
          <div class="tipo-grid">
            ${TIPOS_INCIDENCIA.map((t) => `
              <label class="tipo-opt">
                <input type="radio" name="tipo" value="${esc(t.tipo)}">
                <span><strong>${esc(t.tipo)}</strong><small class="muted">${esc(t.ayuda)}</small></span>
              </label>`).join('')}
          </div>
          <p class="field-error" id="err-tipo"></p>
        </fieldset>

        <div class="field">
          <label for="d-desc">Detalle</label>
          <textarea id="d-desc" rows="3" maxlength="250" placeholder="Describe lo ocurrido para que el coordinador pueda reprogramar."></textarea>
        </div>

        <p class="nota warn">${icon('alert')} El pedido pasará a <b>Intento Fallido</b> y quedará disponible para reprogramarse en una nueva ruta.</p>
        ${bloqueCaptura()}
        <p class="field-error" id="err-general" role="alert"></p>

        <footer class="sheet-foot">
          <button type="button" class="btn ghost lg" data-cerrar>Cancelar</button>
          <button type="submit" class="btn danger lg">${icon('x')} Registrar intento fallido</button>
        </footer>
      </form>`;
    dlg.showModal();

    const form = dlg.querySelector('form');
    const ubicacion = iniciarCaptura(x.pedido);
    const desc = form.querySelector('#d-desc');

    form.addEventListener('change', (e) => {
      if (e.target.name !== 'tipo') return;
      desc.placeholder = `Ej.: ${TIPOS_INCIDENCIA.find((t) => t.tipo === e.target.value)?.ejemplo ?? ''}`;
      form.querySelector('#err-tipo').textContent = '';
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const tipo = form.elements.tipo.value;
      if (!tipo) {
        form.querySelector('#err-tipo').textContent = 'Elige el motivo de la incidencia.';
        form.querySelector('[name="tipo"]').focus();
        return;
      }
      const btn = form.querySelector('[type="submit"]');
      btn.disabled = true;
      btn.textContent = 'Guardando…';
      const u = await ubicacion;
      try {
        btn.textContent = 'Guardando en la nube…';
        const r = await store.registrarIncidencia(estado.idRuta, x.id_pedido, {
          tipo, descripcion: desc.value.trim().replace(/\s+/g, ' '), ubicacion: u,
        });
        dlg.close();
        toast(`${x.pedido.codigo}: intento fallido (${tipo}).`, 'error');
        if (r.completada) toast('Ruta completada.');
        estado.foco = null;
        pintar();
      } catch (err) {
        btn.disabled = false;
        btn.innerHTML = `${icon('x')} Registrar intento fallido`;
        form.querySelector('#err-general').textContent = err.message;
      }
    });
  }

  // ───────────── Eventos ─────────────

  el.addEventListener('change', (e) => {
    if (e.target.id === 'm-ruta') {
      estado.idRuta = Number(e.target.value);
      estado.foco = null;
      pintar();
    }
  });

  el.addEventListener('toggle', (e) => {
    if (e.target.id !== 'det-mapa') return;
    estado.mapaAbierto = e.target.open;
    if (e.target.open && !mapaMovil) montarMapa(store.detalleRuta(estado.idRuta));
    else if (e.target.open) mapaMovil.invalidateSize();
  }, true);

  el.addEventListener('click', (e) => {
    const foco = e.target.closest('[data-foco]');
    if (foco) {
      estado.foco = Number(foco.dataset.foco);
      pintar();
      el.querySelector('.parada-actual')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    const accion = e.target.closest('[data-accion]')?.dataset.accion;
    if (!accion) return;
    const det = store.detalleRuta(estado.idRuta);
    const x = det?.paradas.find((p) => p.id_pedido === estado.foco);

    if (accion === 'iniciar') {
      const btn = e.target.closest('[data-accion]');
      btn.disabled = true;
      btn.textContent = 'Iniciando…';
      store.iniciarRuta(estado.idRuta)
        .then(() => toast(`Ruta ${det.ruta.codigo} iniciada.`))
        .catch((err) => toast(err.message, 'error'))
        .finally(pintar);
    } else if (accion === 'entregar' && x) abrirEntrega(x);
    else if (accion === 'incidencia' && x) abrirIncidencia(x);
  });

  pintar();
}
