// IU-01 · Gestión y Carga de Pedidos: registro individual y carga masiva CSV.
import * as store from '../store.js';
import { ZONAS, ESTADOS_PEDIDO, LIMITES, validarPedido } from '../data.js';
import { analizarCSV, leerArchivo, COLUMNAS } from '../csv.js';
import { esc, icon, fmtMonto, fmtFechaHora, fmtFechaCorta, badgeEstado, toast, aCSV, descargarArchivo, normalizar, debounce } from '../utils.js';

const ETIQUETAS = {
  cliente: 'Cliente', telefono: 'Teléfono', direccion: 'Dirección', zona: 'Zona', monto: 'Monto', observaciones: 'Observaciones',
};

export function renderPedidos(el, ctx) {
  if (!ctx.permite('pedidos.registrar')) {
    el.innerHTML = `<div class="page-head"><span class="mod-code">IU-01</span><h1>Gestión y Carga de Pedidos</h1></div>
      <div class="alert alert-error">${icon('lock')}<div><p>Tu rol no tiene permiso para registrar pedidos.</p></div></div>`;
    return null;
  }
  el.innerHTML = `
    <div class="page-head">
      <span class="mod-code">IU-01</span>
      <h1>Gestión y Carga de Pedidos</h1>
      <p class="muted">Registra pedidos uno por uno o importa varios desde un archivo CSV.</p>
    </div>
    <div class="tabs" role="tablist" aria-label="Modo de registro">
      <button role="tab" type="button" data-tab="individual">${icon('plus')} Registro individual</button>
      <button role="tab" type="button" data-tab="masiva">${icon('upload')} Carga masiva CSV</button>
    </div>
    <section id="panel" role="tabpanel"></section>
    <section class="card" id="lista"></section>`;

  const panel = el.querySelector('#panel');
  const refrescarLista = montarLista(el.querySelector('#lista'), ctx);

  const mostrar = (tab) => {
    el.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
    history.replaceState(null, '', `#/pedidos${tab === 'masiva' ? '?tab=masiva' : ''}`);
    (tab === 'masiva' ? montarCargaMasiva : montarFormulario)(panel, ctx, refrescarLista);
  };
  el.querySelector('.tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]');
    if (b) mostrar(b.dataset.tab);
  });
  mostrar(ctx.params.get('tab') === 'masiva' ? 'masiva' : 'individual');

  // Cambios de otros dispositivos: solo se refrescan la lista y el código sugerido, sin perder el formulario
  // ni la vista previa de un CSV a medio importar.
  return {
    alActualizar() {
      refrescarLista();
      const prev = el.querySelector('#codigo-prev');
      if (prev) prev.textContent = store.siguienteCodigoPedido();
    },
  };
}

// ───────────────────────── Registro individual ─────────────────────────

function campo(nombre, etiqueta, control, { requerido = true, ancho = false, ayuda = '' } = {}) {
  return `
    <div class="field ${ancho ? 'wide' : ''}">
      <label for="f-${nombre}">${etiqueta}${requerido ? ' <span class="req" aria-hidden="true">*</span>' : ''}</label>
      ${control}
      ${ayuda ? `<p class="hint">${ayuda}</p>` : ''}
      <p class="field-error" id="e-${nombre}" data-error-for="${nombre}"></p>
    </div>`;
}

function montarFormulario(panel, ctx, alCambiar) {
  const clientes = store.tabla('Tcliente');
  panel.innerHTML = `
    <form class="card" id="form-pedido" novalidate>
      <div class="card-head">
        <h2>Nuevo pedido</h2>
        <span class="chip chip-code" title="Se genera automáticamente">Código <strong id="codigo-prev" class="mono">${esc(store.siguienteCodigoPedido())}</strong></span>
      </div>
      <div class="form-grid">
        ${campo('cliente', 'Cliente', `<input id="f-cliente" name="cliente" list="dl-clientes" maxlength="80" autocomplete="off" placeholder="Nombre o razón social" aria-describedby="e-cliente">`,
          { ayuda: 'Si el cliente ya existe, se autocompletan sus datos.' })}
        ${campo('telefono', 'Teléfono', `<input id="f-telefono" name="telefono" type="tel" inputmode="tel" maxlength="16" placeholder="987654321" aria-describedby="e-telefono">`,
          { ayuda: 'Celular de 9 dígitos o fijo de 7.' })}
        ${campo('direccion', 'Dirección de entrega', `<input id="f-direccion" name="direccion" maxlength="150" placeholder="Av. / Jr. / Calle, número, distrito" aria-describedby="e-direccion">`, { ancho: true })}
        ${campo('zona', 'Zona urbana', `
          <select id="f-zona" name="zona" aria-describedby="e-zona">
            <option value="">Selecciona una zona</option>
            ${ZONAS.map((z) => `<option>${esc(z)}</option>`).join('')}
          </select>`)}
        ${campo('monto', 'Monto', `
          <div class="input-prefix"><span>S/</span>
            <input id="f-monto" name="monto" inputmode="decimal" placeholder="0.00" autocomplete="off" aria-describedby="e-monto">
          </div>`)}
        ${campo('observaciones', 'Observaciones', `<textarea id="f-observaciones" name="observaciones" rows="2" maxlength="200" placeholder="Referencias, horario preferido, fragilidad…"></textarea>`,
          { requerido: false, ancho: true })}
      </div>
      <datalist id="dl-clientes">${clientes.map((c) => `<option value="${esc(c.nombre)}"></option>`).join('')}</datalist>
      <div class="form-actions">
        <button type="reset" class="btn ghost">Limpiar</button>
        <button type="submit" class="btn primary">${icon('check')} Registrar pedido</button>
      </div>
    </form>
    <div id="confirmacion"></div>`;

  const form = panel.querySelector('#form-pedido');
  const tocados = new Set();

  const pintarErrores = (errores, soloTocados) => {
    form.querySelectorAll('[data-error-for]').forEach((p) => {
      const nombre = p.dataset.errorFor;
      const msg = !soloTocados || tocados.has(nombre) ? errores[nombre] ?? '' : '';
      p.textContent = msg;
      form.elements[nombre]?.setAttribute('aria-invalid', msg ? 'true' : 'false');
    });
  };
  const validar = (soloTocados) => {
    const r = validarPedido(Object.fromEntries(new FormData(form)));
    pintarErrores(r.errores, soloTocados);
    return r;
  };

  form.addEventListener('focusout', (e) => {
    if (!e.target.name) return;
    tocados.add(e.target.name);
    validar(true);
  });
  form.addEventListener('input', (e) => {
    if (tocados.has(e.target.name)) validar(true);
  });

  // Autocompletar datos de un cliente existente
  form.elements.cliente.addEventListener('change', (e) => {
    const c = clientes.find((x) => normalizar(x.nombre) === normalizar(e.target.value));
    if (!c) return;
    for (const [campoForm, valor] of [['telefono', c.telefono], ['direccion', c.direccion], ['zona', c.zona]]) {
      if (!form.elements[campoForm].value) form.elements[campoForm].value = valor;
    }
    validar(true);
  });

  form.addEventListener('reset', () => {
    tocados.clear();
    setTimeout(() => pintarErrores({}, false));
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    Object.keys(ETIQUETAS).forEach((k) => tocados.add(k));
    const r = validar(false);
    if (!r.ok) {
      form.querySelector('[aria-invalid="true"]')?.focus();
      toast('Revisa los campos marcados.', 'error');
      return;
    }
    const btn = form.querySelector('[type="submit"]');
    const textoBtn = btn.innerHTML;
    btn.disabled = true;
    btn.textContent = 'Guardando en la nube…';
    let p;
    try {
      p = await store.registrarPedido(r.valores);
    } catch (err) {
      toast(err.message, 'error');
      return;
    } finally {
      btn.disabled = false;
      btn.innerHTML = textoBtn;
    }
    form.reset();
    form.querySelector('#codigo-prev').textContent = store.siguienteCodigoPedido();
    panel.querySelector('#confirmacion').innerHTML = `
      <div class="alert alert-ok">
        ${icon('check')}
        <div>
          <strong>Pedido <span class="mono">${esc(p.codigo)}</span> registrado</strong>
          <p>${esc(r.valores.cliente)} · ${esc(p.zona)} · ${fmtMonto(p.monto)}</p>
        </div>
        ${ctx.puede('trazabilidad') ? `<a class="btn sm" href="#/trazabilidad?q=${encodeURIComponent(p.codigo)}&id=${p.id_pedido}">Ver trazabilidad ${icon('arrow')}</a>` : ''}
      </div>`;
    toast(`Pedido ${p.codigo} registrado.`);
    form.elements.cliente.focus();
    alCambiar();
  });
}

// ───────────────────────── Carga masiva CSV ─────────────────────────

function montarCargaMasiva(panel, ctx, alCambiar) {
  let estado = null; // { archivo, filas, filtro, importados }

  panel.innerHTML = `
    <div class="card">
      <div class="card-head">
        <h2>Carga masiva de pedidos</h2>
        <button class="btn ghost sm" id="btn-plantilla" type="button">${icon('download')} Descargar plantilla</button>
      </div>
      <p class="muted">
        Columnas: <code>cliente</code>, <code>telefono</code>, <code>direccion</code>, <code>zona</code>, <code>monto</code>
        y opcional <code>observaciones</code>. Separador coma o punto y coma. Máximo ${LIMITES.csvMaxFilas} filas.
      </p>
      <label class="dropzone" id="dropzone">
        <input type="file" id="input-csv" accept=".csv,text/csv" class="sr-only">
        ${icon('upload', 'lg')}
        <strong>Arrastra tu archivo .CSV aquí</strong>
        <span class="muted">o haz clic para seleccionarlo</span>
      </label>
      <div id="resultado-csv"></div>
    </div>`;

  const input = panel.querySelector('#input-csv');
  const zona = panel.querySelector('#dropzone');
  const salida = panel.querySelector('#resultado-csv');

  panel.querySelector('#btn-plantilla').addEventListener('click', () => {
    descargarArchivo('plantilla_pedidos.csv', aCSV([
      COLUMNAS,
      ['Bodega San Martín', '987654321', 'Av. Brasil 1580, Pueblo Libre', 'Lima Moderna', '156.40', 'Entregar antes de las 12'],
      ['Juan Pérez Ríos', '912456789', 'Jr. Junín 455, Cercado de Lima', 'Lima Centro', '75.00', ''],
    ]));
  });

  input.addEventListener('change', () => input.files[0] && procesar(input.files[0]));
  ['dragenter', 'dragover'].forEach((ev) => zona.addEventListener(ev, (e) => {
    e.preventDefault();
    zona.classList.add('over');
  }));
  ['dragleave', 'drop'].forEach((ev) => zona.addEventListener(ev, () => zona.classList.remove('over')));
  zona.addEventListener('drop', (e) => {
    e.preventDefault();
    const f = e.dataTransfer.files[0];
    if (f) procesar(f);
  });

  async function procesar(file) {
    input.value = '';
    if (!/\.csv$/i.test(file.name)) return mostrarError(`"${file.name}" no es un archivo .CSV.`);
    if (file.size > LIMITES.csvMaxBytes) return mostrarError('El archivo supera el tamaño máximo de 1 MB.');
    let texto;
    try {
      texto = await leerArchivo(file);
    } catch {
      return mostrarError('No se pudo leer el archivo.');
    }
    const r = analizarCSV(texto);
    if (r.error) return mostrarError(r.error, file.name);
    estado = { archivo: file.name, filas: r.filas, delimitador: r.delimitador, filtro: 'todas', importados: null };
    pintar();
  }

  function mostrarError(msg, archivo = '') {
    estado = null;
    salida.innerHTML = `
      <div class="alert alert-error">${icon('alert')}
        <div><strong>No se pudo procesar ${archivo ? `"${esc(archivo)}"` : 'el archivo'}</strong><p>${esc(msg)}</p></div>
      </div>`;
  }

  function pintar() {
    const { filas, filtro, importados } = estado;
    const validas = filas.filter((f) => f.valida);
    const invalidas = filas.length - validas.length;
    const conAdv = validas.filter((f) => f.advertencias.length).length;
    const visibles = filas.filter((f) =>
      filtro === 'validas' ? f.valida : filtro === 'errores' ? !f.valida : true);

    salida.innerHTML = `
      <div class="csv-head">
        <div class="csv-file">${icon('file')}<span><strong>${esc(estado.archivo)}</strong>
          <small class="muted">${filas.length} filas · separador "${esc(estado.delimitador)}"</small></span></div>
        <div class="stats">
          <span class="stat"><b>${filas.length}</b> total</span>
          <span class="stat ok"><b>${validas.length}</b> válidas</span>
          <span class="stat err"><b>${invalidas}</b> con errores</span>
          ${conAdv ? `<span class="stat warn"><b>${conAdv}</b> advertencias</span>` : ''}
        </div>
      </div>

      ${importados ? `
        <div class="alert alert-ok">${icon('check')}
          <div><strong>Se importaron ${importados.length} pedidos</strong>
            <p>Códigos <span class="mono">${esc(importados[0].codigo)}</span> a <span class="mono">${esc(importados.at(-1).codigo)}</span>.
            ${invalidas ? `${invalidas} fila(s) con errores no se importaron.` : ''}</p></div>
        </div>` : ''}

      <div class="toolbar">
        <div class="segmented" role="group" aria-label="Filtrar filas">
          ${[['todas', 'Todas'], ['validas', 'Válidas'], ['errores', 'Con errores']].map(([k, t]) =>
            `<button type="button" data-filtro="${k}" aria-pressed="${filtro === k}">${t}</button>`).join('')}
        </div>
        <div class="toolbar-actions">
          ${invalidas ? `<button class="btn ghost sm" id="btn-reporte" type="button">${icon('download')} Reporte de errores</button>` : ''}
          <button class="btn ghost sm" id="btn-cancelar" type="button">${importados ? 'Cargar otro archivo' : 'Cancelar'}</button>
          ${importados ? '' : `<button class="btn primary sm" id="btn-importar" type="button" ${validas.length ? '' : 'disabled'}>
            ${icon('check')} Importar ${validas.length} válido${validas.length === 1 ? '' : 's'}</button>`}
        </div>
      </div>

      <div class="table-wrap">
        <table class="table preview">
          <thead><tr>
            <th>Línea</th><th>Estado</th><th>Cliente</th><th>Teléfono</th><th>Dirección</th><th>Zona</th><th class="num">Monto</th><th>Detalle</th>
          </tr></thead>
          <tbody>
            ${visibles.length ? visibles.map(filaPreview).join('') : '<tr><td colspan="8" class="empty">No hay filas para este filtro.</td></tr>'}
          </tbody>
        </table>
      </div>`;

    salida.querySelector('.segmented').addEventListener('click', (e) => {
      const b = e.target.closest('[data-filtro]');
      if (!b) return;
      estado.filtro = b.dataset.filtro;
      pintar();
    });
    salida.querySelector('#btn-cancelar').addEventListener('click', () => {
      estado = null;
      salida.innerHTML = '';
    });
    salida.querySelector('#btn-reporte')?.addEventListener('click', descargarReporte);
    salida.querySelector('#btn-importar')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const textoBtn = btn.innerHTML;
      btn.disabled = true;
      btn.textContent = `Importando ${validas.length} pedidos…`;
      try {
        const creados = await store.registrarPedidosMasivo(validas.map((f) => f.valores), estado.archivo);
        estado.importados = creados;
        toast(`${creados.length} pedidos importados.`);
        pintar();
        alCambiar();
      } catch (err) {
        // La carga es una sola transacción: si falla, no se guardó ningún pedido.
        toast(`${err.message} No se importó ningún pedido.`, 'error', 6000);
        btn.disabled = false;
        btn.innerHTML = textoBtn;
      }
    });
  }

  function filaPreview(f) {
    const err = new Set(f.errores.map((e) => e.campo));
    const celda = (campo, contenido, clase = '') =>
      `<td class="${clase} ${err.has(campo) ? 'cell-error' : ''}">${contenido || '<span class="muted">—</span>'}</td>`;
    const montoTxt = !err.has('monto') && f.raw.monto ? fmtMonto(f.valores.monto) : esc(f.raw.monto);
    const zonaTxt = !err.has('zona') && f.valores.zona ? esc(f.valores.zona) : esc(f.raw.zona);
    const estadoFila = !f.valida
      ? `<span class="badge badge-err">${icon('x')} Error</span>`
      : f.advertencias.length ? `<span class="badge badge-warn">${icon('alert')} Revisar</span>`
        : `<span class="badge badge-ok">${icon('check')} Válida</span>`;
    const detalle = [
      ...f.errores.map((e) => `<li class="err">${e.campo ? `<b>${ETIQUETAS[e.campo]}:</b> ` : ''}${esc(e.mensaje)}</li>`),
      ...f.advertencias.map((a) => `<li class="warn">${esc(a)}</li>`),
    ];
    return `
      <tr class="${f.valida ? '' : 'row-error'}">
        <td class="mono">${f.linea}</td>
        <td>${estadoFila}</td>
        ${celda('cliente', esc(f.raw.cliente))}
        ${celda('telefono', esc(f.raw.telefono), 'nowrap')}
        ${celda('direccion', esc(f.raw.direccion))}
        ${celda('zona', zonaTxt, 'nowrap')}
        ${celda('monto', montoTxt, 'num nowrap')}
        <td>${detalle.length ? `<ul class="issues">${detalle.join('')}</ul>` : '<span class="muted">OK</span>'}</td>
      </tr>`;
  }

  function descargarReporte() {
    const filas = estado.filas.filter((f) => !f.valida);
    descargarArchivo(
      `errores_${estado.archivo.replace(/\.csv$/i, '')}.csv`,
      aCSV([
        ['linea', ...COLUMNAS, 'errores'],
        ...filas.map((f) => [
          f.linea,
          ...COLUMNAS.map((c) => f.raw[c]),
          f.errores.map((e) => (e.campo ? `${ETIQUETAS[e.campo]}: ${e.mensaje}` : e.mensaje)).join(' | '),
        ]),
      ]),
    );
  }
}

// ───────────────────────── Listado ─────────────────────────

function montarLista(sec, ctx) {
  sec.innerHTML = `
    <div class="card-head">
      <h2>Pedidos registrados <span class="count" id="lp-count"></span></h2>
      <div class="filters">
        <input type="search" id="lp-q" placeholder="Filtrar por código, cliente o zona" aria-label="Filtrar pedidos">
        <select id="lp-estado" aria-label="Filtrar por estado">
          <option value="">Todos los estados</option>
          ${ESTADOS_PEDIDO.map((e) => `<option>${esc(e)}</option>`).join('')}
        </select>
      </div>
    </div>
    <div class="table-wrap">
      <table class="table">
        <thead><tr>
          <th>Código</th><th>Cliente</th><th>Zona</th><th class="num">Monto</th><th>Estado</th><th>Registro</th><th><span class="sr-only">Acciones</span></th>
        </tr></thead>
        <tbody id="lp-body"></tbody>
      </table>
    </div>`;

  const q = sec.querySelector('#lp-q');
  const est = sec.querySelector('#lp-estado');

  function pintar() {
    const texto = normalizar(q.value);
    const todos = store.listarPedidos();
    const lista = todos.filter((p) =>
      (!est.value || p.estado === est.value) &&
      (!texto || [p.codigo, p.cliente?.nombre, p.zona].some((v) => normalizar(v).includes(texto))));
    sec.querySelector('#lp-count').textContent = `${lista.length} de ${todos.length}`;
    sec.querySelector('#lp-body').innerHTML = lista.length
      ? lista.map((p) => `
        <tr>
          <td class="mono nowrap"><strong>${esc(p.codigo)}</strong></td>
          <td class="col-cliente">${esc(p.cliente?.nombre)}</td>
          <td class="nowrap">${esc(p.zona)}</td>
          <td class="num nowrap">${fmtMonto(p.monto)}</td>
          <td>${badgeEstado(p.estado)}</td>
          <td class="nowrap muted" title="${fmtFechaHora(p.fecha_registro)}">${fmtFechaCorta(p.fecha_registro)}<br><small>${esc(p.origen)}</small></td>
          <td>${ctx.puede('trazabilidad') ? `<a class="btn ghost xs" href="#/trazabilidad?q=${encodeURIComponent(p.codigo)}&id=${p.id_pedido}">Rastrear</a>` : ''}</td>
        </tr>`).join('')
      : '<tr><td colspan="7" class="empty">No hay pedidos que coincidan.</td></tr>';
  }

  q.addEventListener('input', debounce(pintar));
  est.addEventListener('change', pintar);
  pintar();
  return pintar;
}
