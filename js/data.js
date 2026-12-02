// Modelo de datos basado en `bd_logistica_urbana`, catálogos, reglas de validación y datos demo.
import { normalizar } from './utils.js';
import { generarHistorial } from './demo-historial.js';
import { geocodificar } from './geo.js';
import { optimizarSecuencia, calcularRuta, aFecha } from './rutas.js';

/**
 * Esquema de referencia (equivalente relacional).
 * Tevento_pedido es una tabla auxiliar de auditoría para la trazabilidad (IU-04).
 * Truta_parada guarda la secuencia planificada de cada ruta (IU-02).
 */
export const ESQUEMA = {
  Tcliente: ['id_cliente (PK)', 'nombre', 'telefono', 'direccion', 'zona', 'fecha_registro'],
  Tpedido: ['id_pedido (PK)', 'codigo (UNIQUE)', 'id_cliente (FK)', 'direccion_entrega', 'zona', 'monto', 'estado', 'fecha_registro', 'id_ruta (FK, null)', 'observaciones', 'origen', 'lat', 'lng', 'geo_origen'],
  Truta: ['id_ruta (PK)', 'codigo (UNIQUE)', 'zona', 'fecha', 'id_repartidor (FK)', 'estado', 'hora_inicio', 'distancia_km', 'duracion_min', 'optimizacion', 'fecha_inicio', 'fecha_fin'],
  Truta_parada: ['id_parada (PK)', 'id_ruta (FK)', 'id_pedido (FK)', 'orden', 'eta', 'distancia_tramo_km'],
  Trepartidor: ['id_repartidor (PK)', 'nombre', 'telefono', 'dni', 'vehiculo', 'placa', 'estado', 'id_usuario (FK auth.users, null)'],
  Tentrega: ['id_entrega (PK)', 'id_pedido (FK)', 'id_ruta (FK)', 'id_repartidor (FK)', 'fecha_hora', 'resultado', 'receptor', 'observacion', 'evidencia_tipo', 'evidencia', 'lat', 'lng', 'precision_m', 'ubicacion_origen'],
  Tincidencia: ['id_incidencia (PK)', 'id_pedido (FK)', 'id_ruta (FK, null)', 'id_repartidor (FK, null)', 'tipo', 'descripcion', 'fecha_hora', 'estado', 'reportado_por', 'fecha_resolucion', 'solucion', 'lat', 'lng', 'precision_m', 'ubicacion_origen'],
  Tevento_pedido: ['id_evento (PK)', 'id_pedido (FK)', 'fecha_hora', 'estado', 'descripcion', 'usuario'],
};
export const TABLAS = Object.keys(ESQUEMA);

export const ZONAS = ['Lima Centro', 'Lima Moderna', 'Lima Norte', 'Lima Sur', 'Lima Este', 'Callao'];

/** Flujo principal de un pedido. "Intento Fallido" es el desenlace alternativo al último paso. */
export const ESTADOS_PEDIDO = ['Registrado', 'Asignado', 'En ruta', 'Entregado', 'Intento Fallido'];

/** Pedidos que pueden planificarse en una ruta nueva (los fallidos se reprograman). */
export const ESTADOS_PLANIFICABLES = ['Registrado', 'Intento Fallido'];

export const ESTADOS_RUTA = ['Planificada', 'En curso', 'Completada'];

/** Incidencias que el repartidor puede registrar (IU-03); todas dejan el pedido en "Intento Fallido". */
export const TIPOS_INCIDENCIA = [
  { tipo: 'Cliente Ausente', ayuda: 'Nadie recibe en la dirección.', ejemplo: 'Se tocó el timbre y se llamó 2 veces sin respuesta.' },
  { tipo: 'Dirección Errónea', ayuda: 'La dirección no existe o está incompleta.', ejemplo: 'El número 820 no existe en la cuadra; falta interior.' },
  { tipo: 'Rechazado', ayuda: 'El cliente no acepta el pedido.', ejemplo: 'El cliente indica que no hizo el pedido / producto dañado.' },
  { tipo: 'Retraso Tráfico', ayuda: 'No se llegó a tiempo por el tráfico.', ejemplo: 'Congestión por obras; el cliente ya no puede recibir hoy.' },
];

export const ROLES = {
  administrador: {
    nombre: 'Administrador',
    descripcion: 'Administra cuentas, roles y la configuración; además tiene los permisos del coordinador.',
    icono: 'shield',
    modulos: ['usuarios', 'rutas', 'pedidos', 'trazabilidad', 'reportes'],
  },
  coordinador: {
    nombre: 'Coordinador de Logística',
    descripcion: 'Supervisa la operación completa: pedidos, rutas y seguimiento. Aprueba y gestiona cuentas.',
    icono: 'route',
    modulos: ['rutas', 'pedidos', 'trazabilidad', 'reportes', 'usuarios'],
  },
  operador: {
    nombre: 'Operador Logístico',
    descripcion: 'Registra pedidos individuales o por carga masiva CSV.',
    icono: 'clipboard',
    modulos: ['pedidos', 'trazabilidad'],
  },
  repartidor: {
    nombre: 'Repartidor',
    descripcion: 'Sigue su ruta asignada, confirma entregas con evidencia y reporta incidencias.',
    icono: 'truck',
    modulos: ['repartidor', 'trazabilidad'],
  },
  atencion_cliente: {
    nombre: 'Atención al Cliente',
    descripcion: 'Responde consultas sobre el estado de los envíos e incidencias.',
    icono: 'headset',
    modulos: ['trazabilidad'],
  },
};

/** Roles que se pueden pedir en el registro público (los críticos los asigna un gestor en MOD-01). */
export const ROLES_SOLICITABLES = ['operador', 'repartidor', 'atencion_cliente'];

/** Estados de una cuenta (perfiles_usuario.estado). Solo 'activo' permite entrar al panel. */
export const ESTADOS_CUENTA = {
  pendiente_aprobacion: { nombre: 'Pendiente de aprobación', clase: 'warn' },
  activo: { nombre: 'Activa', clase: 'ok' },
  suspendido: { nombre: 'Suspendida', clase: 'err' },
};

/**
 * Acciones protegidas y roles que las pueden ejecutar (el administrador puede todas salvo operar rutas
 * como repartidor). Es el mismo criterio que aplican las funciones y políticas RLS de supabase/schema.sql;
 * aquí sirve para ocultar o bloquear en la interfaz lo que la base de datos rechazaría.
 */
export const PERMISOS = {
  'pedidos.registrar': ['coordinador', 'operador'],
  'rutas.planificar': ['coordinador'],
  'rutas.corregir_ubicacion': ['coordinador'],
  'entregas.registrar': ['repartidor'],
  'reportes.exportar': ['coordinador'],
  'usuarios.gestionar': ['coordinador'],
  'usuarios.asignar_administrador': [],
  'demo.restaurar': [],
};

export function permite(rol, accion) {
  if (!(accion in PERMISOS)) return false;
  if (rol === 'administrador') return accion !== 'entregas.registrar';
  return PERMISOS[accion].includes(rol);
}

export const LIMITES = {
  montoMax: 50000,
  csvMaxFilas: 500,
  csvMaxBytes: 1024 * 1024,
};

// ───────────────────────── Validación ─────────────────────────

export function limpiarTelefono(valor) {
  let t = String(valor ?? '').replace(/[\s\-().]/g, '');
  if (t.startsWith('+51')) t = t.slice(3);
  else if (t.startsWith('0051')) t = t.slice(4);
  return t;
}

/** Acepta "120.50", "120,50", "1,250.00" y "S/ 99.90". Devuelve NaN si no es válido. */
export function parsearMonto(valor) {
  let s = String(valor ?? '').trim().replace(/^S\/\.?/i, '').replace(/\s/g, '');
  if (/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(s)) s = s.replace(/,/g, '');
  else s = s.replace(',', '.');
  return /^-?\d+(\.\d{1,2})?$/.test(s) ? Number(s) : NaN;
}

export function resolverZona(valor) {
  const n = normalizar(valor);
  return ZONAS.find((z) => normalizar(z) === n) ?? null;
}

/**
 * Valida los datos de un pedido (formulario o fila CSV).
 * @returns {{ ok: boolean, errores: Record<string,string>, valores: object }}
 */
export function validarPedido(raw) {
  const errores = {};

  const cliente = String(raw.cliente ?? '').trim().replace(/\s+/g, ' ');
  if (!cliente) errores.cliente = 'El nombre del cliente es obligatorio.';
  else if (cliente.length < 3) errores.cliente = 'El nombre debe tener al menos 3 caracteres.';
  else if (cliente.length > 80) errores.cliente = 'El nombre no puede superar 80 caracteres.';

  const telefono = limpiarTelefono(raw.telefono);
  if (!telefono) errores.telefono = 'El teléfono es obligatorio.';
  else if (!/^9\d{8}$/.test(telefono) && !/^(01)?\d{7}$/.test(telefono))
    errores.telefono = 'Teléfono inválido: celular de 9 dígitos (9XXXXXXXX) o fijo de 7 dígitos.';

  const direccion = String(raw.direccion ?? '').trim().replace(/\s+/g, ' ');
  if (!direccion) errores.direccion = 'La dirección es obligatoria.';
  else if (direccion.length < 8) errores.direccion = 'Dirección demasiado corta (incluye calle y número).';
  else if (direccion.length > 150) errores.direccion = 'La dirección no puede superar 150 caracteres.';

  const zonaTxt = String(raw.zona ?? '').trim();
  const zona = resolverZona(zonaTxt);
  if (!zonaTxt) errores.zona = 'La zona urbana es obligatoria.';
  else if (!zona) errores.zona = `Zona "${zonaTxt}" no existe. Usa: ${ZONAS.join(', ')}.`;

  const montoTxt = String(raw.monto ?? '').trim();
  const monto = parsearMonto(montoTxt);
  if (!montoTxt) errores.monto = 'El monto es obligatorio.';
  else if (Number.isNaN(monto)) errores.monto = `Monto "${montoTxt}" inválido (usa números con hasta 2 decimales, ej. 125.50).`;
  else if (monto <= 0) errores.monto = 'El monto debe ser mayor a S/ 0.00.';
  else if (monto > LIMITES.montoMax) errores.monto = `El monto no puede superar S/ ${LIMITES.montoMax.toLocaleString('es-PE')}.`;

  const observaciones = String(raw.observaciones ?? '').trim();
  if (observaciones.length > 200) errores.observaciones = 'Las observaciones no pueden superar 200 caracteres.';

  return {
    ok: Object.keys(errores).length === 0,
    errores,
    valores: { cliente, telefono, direccion, zona, monto, observaciones },
  };
}

// ───────────────────────── Datos demo ─────────────────────────

export function crearDatosDemo() {
  const T = (dia, hora) => new Date(`2026-11-${dia}T${hora}:00-05:00`).toISOString();

  const Tcliente = [
    [1, 'Bodega Don Lucho', '987111222', 'Av. Arequipa 2450, Lince', 'Lima Moderna'],
    [2, 'María Fernández Torres', '912345678', 'Jr. Las Begonias 315, San Isidro', 'Lima Moderna'],
    [3, 'Ferretería El Tornillo SAC', '945678123', 'Av. Túpac Amaru 1820, Comas', 'Lima Norte'],
    [4, 'Ana Lucía Paredes', '998877665', 'Calle Los Pinos 140, Los Olivos', 'Lima Norte'],
    [5, 'Distribuidora Andina EIRL', '956321478', 'Av. Los Héroes 765, San Juan de Miraflores', 'Lima Sur'],
    [6, 'Jorge Ramírez Castillo', '934567812', 'Av. Nicolás Ayllón 3350, Ate', 'Lima Este'],
    [7, 'Panadería La Espiga', '4567890', 'Jr. Huallaga 520, Cercado de Lima', 'Lima Centro'],
    [8, 'Carmen Rojas Delgado', '923456781', 'Av. Colonial 1450, Callao', 'Callao'],
    [9, 'Óptica Visión Clara', '951753852', 'Av. Larco 820, Miraflores', 'Lima Moderna'],
    [10, 'Librería Minerva', '986543217', 'Av. Benavides 1180, Miraflores', 'Lima Moderna'],
    [11, 'Clínica Dental Sonrisas', '945236178', 'Av. Javier Prado Este 2280, San Borja', 'Lima Moderna'],
    [12, 'Patricia Villanueva Ríos', '997412583', 'Av. Salaverry 1890, Jesús María', 'Lima Moderna'],
    [13, 'Market El Sol', '981234765', 'Av. La Marina 2150, San Miguel', 'Lima Moderna'],
    [14, 'Florería Las Orquídeas', '962581473', 'Av. Grau 340, Barranco', 'Lima Moderna'],
    [15, 'Roberto Chávez Luna', '913579246', 'Calle Los Cedros 210, Santiago de Surco', 'Lima Moderna'],
    [16, 'Café Pasaje', '935791468', 'Av. Angamos Este 1520, Surquillo', 'Lima Moderna'],
    [17, 'Imprenta Rápida Norte', '948261357', 'Av. Carlos Izaguirre 980, Los Olivos', 'Lima Norte'],
    [18, 'Botica San Martín', '956147238', 'Av. Perú 2450, San Martín de Porres', 'Lima Norte'],
    [19, 'Restaurante Sabor Criollo', '961234587', 'Jr. Ica 455, Cercado de Lima', 'Lima Centro'],
    [20, 'Textiles Gamarra Perú', '972583614', 'Jr. Gamarra 780, La Victoria', 'Lima Centro'],
    [21, 'Minimarket Brisas', '983216547', 'Av. Defensores del Morro 1240, Chorrillos', 'Lima Sur'],
    [22, 'Ferretería Sur Express', '947812365', 'Av. Pachacútec 3150, Villa María del Triunfo', 'Lima Sur'],
    [23, 'Lucía Torres Gamboa', '915874236', 'Av. Revolución 1520, Villa El Salvador', 'Lima Sur'],
    [24, 'Bazar La Molina', '936475812', 'Av. La Molina 1180, La Molina', 'Lima Este'],
    [25, 'Vidriería Santa Anita', '958741236', 'Av. Los Ruiseñores 640, Santa Anita', 'Lima Este'],
    [26, 'Juan Carlos Huamán', '924786315', 'Av. Próceres de la Independencia 2210, San Juan de Lurigancho', 'Lima Este'],
    [27, 'Repuestos El Puerto', '967412589', 'Av. Sáenz Peña 950, Callao', 'Callao'],
    [28, 'Farmacia Bellavista', '978523614', 'Av. Guardia Chalaca 1820, Bellavista', 'Callao'],
    [29, 'Sandra Paredes León', '989632147', 'Av. La Paz 410, La Perla', 'Callao'],
  ].map(([id_cliente, nombre, telefono, direccion, zona]) => ({
    id_cliente, nombre, telefono, direccion, zona, fecha_registro: T('02', '10:00'),
  }));

  const Trepartidor = [
    { id_repartidor: 1, nombre: 'Carlos Quispe Huamán', telefono: '987654321', dni: '45678912', vehiculo: 'Motocicleta', placa: '4521-LM', estado: 'Activo' },
    { id_repartidor: 2, nombre: 'Rosa Mamani Flores', telefono: '976543210', dni: '47852136', vehiculo: 'Furgoneta', placa: 'BXT-482', estado: 'Activo' },
    { id_repartidor: 3, nombre: 'Luis Ccori Ramos', telefono: '965432109', dni: '72145896', vehiculo: 'Motocicleta', placa: '7812-KA', estado: 'Activo' },
    { id_repartidor: 4, nombre: 'Pedro Salas Vega', telefono: '954321098', dni: '41236985', vehiculo: 'Bicicleta de carga', placa: '—', estado: 'Activo' },
  ];

  const OP = 'Operador Logístico';
  const CO = 'Coordinador de Logística';

  // Historial (16–26 nov) primero: sus ids empiezan en 1 y los datos del día se desplazan detrás.
  const hist = generarHistorial({ clientes: Tcliente, repartidores: Trepartidor, usuarios: { OP, CO } });
  const HP = hist.Tpedido.length;
  const HR = hist.Truta.length;
  const codigoRuta = (n) => `RUT-2026-${String(n).padStart(3, '0')}`;

  const Truta = [
    { id_ruta: 1, codigo: 'RUT-2026-001', zona: 'Lima Moderna', fecha: '2026-11-27', id_repartidor: 1, estado: 'Completada', hora_inicio: '08:45', optimizacion: 'Optimizada', fecha_inicio: T(27, '08:45'), fecha_fin: T(27, '12:15') },
    { id_ruta: 2, codigo: 'RUT-2026-002', zona: 'Lima Norte', fecha: '2026-11-28', id_repartidor: 2, estado: 'En curso', hora_inicio: '08:30', optimizacion: 'Optimizada', fecha_inicio: T(28, '08:30'), fecha_fin: null },
    { id_ruta: 3, codigo: 'RUT-2026-003', zona: 'Lima Sur', fecha: '2026-11-28', id_repartidor: 3, estado: 'Planificada', hora_inicio: '09:30', optimizacion: 'Optimizada', fecha_inicio: null, fecha_fin: null },
  ].map((r) => ({ ...r, id_ruta: r.id_ruta + HR, codigo: codigoRuta(r.id_ruta + HR) }));

  const rep = (id) => `Repartidor: ${Trepartidor[id - 1].nombre}`;
  const asignado = (idRuta) => {
    const r = Truta[idRuta - 1];
    return `Asignado a la ruta ${r.codigo} (${Trepartidor[r.id_repartidor - 1].nombre}).`;
  };
  const csv = (archivo) => `Pedido registrado por carga masiva (${archivo}).`;
  const manual = 'Pedido registrado manualmente.';

  // [id, cliente, monto, estado, ruta, origen, observaciones, eventos[[estado, fecha, descripcion, usuario]]]
  const definicion = [
    [1, 1, 245.5, 'Entregado', 1, 'Individual', 'Mercadería frágil', [
      ['Registrado', T(25, '09:10'), manual, OP],
      ['Asignado', T(26, '17:30'), asignado(1), CO],
      ['En ruta', T(27, '08:45'), 'Salida del almacén central.', rep(1)],
      ['Entregado', T(27, '10:20'), 'Entregado a Luis Cárdenas (encargado).', rep(1)],
    ]],
    [2, 2, 89.9, 'Entregado', 1, 'CSV', '', [
      ['Registrado', T(25, '11:40'), csv('pedidos_25nov.csv'), OP],
      ['Asignado', T(26, '17:30'), asignado(1), CO],
      ['En ruta', T(27, '08:45'), 'Salida del almacén central.', rep(1)],
      ['Entregado', T(27, '11:05'), 'Entregado al titular.', rep(1)],
    ]],
    [3, 9, 132, 'Intento Fallido', 1, 'Individual', 'Llamar antes de llegar', [
      ['Registrado', T(25, '15:20'), manual, OP],
      ['Asignado', T(26, '17:30'), asignado(1), CO],
      ['En ruta', T(27, '08:45'), 'Salida del almacén central.', rep(1)],
      ['Intento Fallido', T(27, '12:15'), 'Intento fallido: Cliente Ausente. Pendiente de reprogramación.', rep(1)],
    ]],
    [4, 3, 1250, 'En ruta', 2, 'Individual', 'Carga pesada: 4 cajas', [
      ['Registrado', T(26, '10:05'), manual, OP],
      ['Asignado', T(27, '18:00'), asignado(2), CO],
      ['En ruta', T(28, '08:30'), 'Salida del almacén central.', rep(2)],
    ]],
    [5, 4, 64, 'En ruta', 2, 'CSV', '', [
      ['Registrado', T(26, '16:45'), csv('pedidos_26nov.csv'), OP],
      ['Asignado', T(27, '18:00'), asignado(2), CO],
      ['En ruta', T(28, '08:30'), 'Salida del almacén central.', rep(2)],
    ]],
    [6, 3, 380, 'Entregado', 2, 'Individual', '', [
      ['Registrado', T(27, '09:00'), manual, OP],
      ['Asignado', T(27, '18:00'), asignado(2), CO],
      ['En ruta', T(28, '08:30'), 'Salida del almacén central.', rep(2)],
      ['Entregado', T(28, '09:15'), 'Entregado a Jorge Medina (almacén).', rep(2)],
    ]],
    [7, 5, 540.8, 'Asignado', 3, 'Individual', '', [
      ['Registrado', T(27, '11:30'), manual, OP],
      ['Asignado', T(28, '09:00'), asignado(3), CO],
    ]],
    [8, 5, 99, 'Asignado', 3, 'CSV', '', [
      ['Registrado', T(27, '14:10'), csv('pedidos_27nov.csv'), OP],
      ['Asignado', T(28, '09:00'), asignado(3), CO],
    ]],
    [9, 6, 175, 'Registrado', null, 'Individual', '', [['Registrado', T(28, '08:20'), manual, OP]]],
    [10, 7, 48.5, 'Registrado', null, 'Individual', 'Entregar por la puerta lateral', [['Registrado', T(28, '09:35'), manual, OP]]],
    [11, 8, 310, 'Registrado', null, 'CSV', '', [['Registrado', T(28, '10:10'), csv('pedidos_28nov.csv'), OP]]],
    [12, 4, 72.3, 'Registrado', null, 'Individual', '', [['Registrado', T(28, '10:50'), manual, OP]]],
    [13, 10, 210, 'Registrado', null, 'CSV', '', [['Registrado', T(28, '11:05'), csv('pedidos_28nov.csv'), OP]]],
    [14, 11, 320.5, 'Registrado', null, 'CSV', 'Recepción en horario de oficina', [['Registrado', T(28, '11:05'), csv('pedidos_28nov.csv'), OP]]],
    [15, 12, 58.9, 'Registrado', null, 'CSV', '', [['Registrado', T(28, '11:05'), csv('pedidos_28nov.csv'), OP]]],
    [16, 13, 145, 'Registrado', null, 'Individual', '', [['Registrado', T(28, '11:20'), manual, OP]]],
    [17, 14, 96.4, 'Registrado', null, 'Individual', 'Flores frescas: no exponer al sol', [['Registrado', T(28, '11:32'), manual, OP]]],
    [18, 15, 189, 'Registrado', null, 'Individual', 'Dejar en portería', [['Registrado', T(28, '11:45'), manual, OP]]],
    [19, 16, 74.5, 'Registrado', null, 'Individual', '', [['Registrado', T(28, '12:02'), manual, OP]]],
    [20, 17, 430, 'Registrado', null, 'Individual', '', [['Registrado', T(28, '12:15'), manual, OP]]],
    [21, 18, 112.8, 'Registrado', null, 'CSV', '', [['Registrado', T(28, '12:30'), csv('pedidos_28nov_b.csv'), OP]]],
  ];

  const Tpedido = hist.Tpedido;
  const Tevento_pedido = hist.eventos.map((e, i) => ({ id_evento: i + 1, ...e }));
  for (const [n, idCliente, monto, estado, n_ruta, origen, observaciones, eventos] of definicion) {
    const id = n + HP;
    const idRuta = n_ruta && n_ruta + HR;
    const c = Tcliente[idCliente - 1];
    Tpedido.push({
      id_pedido: id,
      codigo: `PED-2026-${String(id).padStart(3, '0')}`,
      id_cliente: idCliente,
      direccion_entrega: c.direccion,
      zona: c.zona,
      monto,
      estado,
      fecha_registro: eventos[0][1],
      id_ruta: idRuta,
      observaciones,
      origen,
    });
    for (const [est, fecha_hora, descripcion, usuario] of eventos) {
      Tevento_pedido.push({ id_evento: Tevento_pedido.length + 1, id_pedido: id, fecha_hora, estado: est, descripcion, usuario });
    }
  }

  const actuales = (lista, campo) => lista.map((x, i) => ({
    ...x,
    [campo]: hist[campo === 'id_entrega' ? 'Tentrega' : 'Tincidencia'].length + i + 1,
    id_pedido: x.id_pedido + HP,
    id_ruta: x.id_ruta && x.id_ruta + HR,
  }));

  const Tentrega = [...hist.Tentrega, ...actuales([
    { id_entrega: 1, id_pedido: 1, id_ruta: 1, id_repartidor: 1, fecha_hora: T(27, '10:20'), resultado: 'Entregado', receptor: 'Luis Cárdenas (encargado)', observacion: '' },
    { id_entrega: 2, id_pedido: 2, id_ruta: 1, id_repartidor: 1, fecha_hora: T(27, '11:05'), resultado: 'Entregado', receptor: 'María Fernández Torres', observacion: '' },
    { id_entrega: 3, id_pedido: 3, id_ruta: 1, id_repartidor: 1, fecha_hora: T(27, '12:15'), resultado: 'Intento Fallido', receptor: '', observacion: 'Cliente Ausente: local cerrado.' },
    { id_entrega: 4, id_pedido: 6, id_ruta: 2, id_repartidor: 2, fecha_hora: T(28, '09:15'), resultado: 'Entregado', receptor: 'Jorge Medina (almacén)', observacion: 'Firmó guía de remisión.' },
  ], 'id_entrega')];

  const Tincidencia = [...hist.Tincidencia, ...actuales([
    {
      id_incidencia: 1, id_pedido: 3, id_ruta: 1, id_repartidor: 1, tipo: 'Cliente Ausente',
      descripcion: 'Local cerrado al momento de la visita; se llamó 2 veces sin respuesta.',
      fecha_hora: T(27, '12:10'), estado: 'Abierta', reportado_por: rep(1), fecha_resolucion: null, solucion: '',
    },
    {
      id_incidencia: 2, id_pedido: 8, id_ruta: 3, id_repartidor: null, tipo: 'Dirección Errónea',
      descripcion: 'Falta número de oficina/interior. Se contactará al cliente antes de la salida.',
      fecha_hora: T(28, '09:05'), estado: 'Abierta', reportado_por: CO, fecha_resolucion: null, solucion: '',
    },
  ], 'id_incidencia')];

  for (const p of Tpedido) p.codigo ??= `PED-2026-${String(p.id_pedido).padStart(3, '0')}`;

  return completarDemo({
    Tcliente, Tpedido, Truta: [...hist.Truta, ...Truta], Truta_parada: hist.Truta_parada,
    Trepartidor, Tentrega, Tincidencia, Tevento_pedido,
  });
}

/**
 * Calcula las coordenadas de los pedidos que no las tienen y la secuencia (Truta_parada) de las rutas
 * que no la tienen: primero lo ya visitado, luego lo pendiente optimizado. Lo usa supabase/generar-seed.mjs.
 */
function completarDemo(d) {
  for (const p of d.Tpedido) {
    if (typeof p.lat !== 'number' || typeof p.lng !== 'number') Object.assign(p, geocodificar(p.direccion_entrega, p.zona));
  }
  for (const r of d.Truta) {
    if (d.Truta_parada.some((x) => x.id_ruta === r.id_ruta)) continue;
    const visitas = d.Tentrega
      .filter((e) => e.id_ruta === r.id_ruta)
      .sort((a, b) => new Date(a.fecha_hora) - new Date(b.fecha_hora))
      .map((e) => e.id_pedido);
    const resto = d.Tpedido
      .filter((p) => p.id_ruta === r.id_ruta && !visitas.includes(p.id_pedido))
      .map((p) => p.id_pedido);
    const punto = (id) => {
      const p = d.Tpedido.find((x) => x.id_pedido === id);
      return { id, lat: p.lat, lng: p.lng };
    };
    const ultimo = visitas.length ? punto(visitas.at(-1)) : undefined;
    const orden = [...new Set(visitas)].concat(optimizarSecuencia(resto.map(punto), ultimo));
    if (!orden.length) continue;
    const rep = d.Trepartidor.find((x) => x.id_repartidor === r.id_repartidor);
    r.hora_inicio ??= '09:00';
    const calc = calcularRuta(orden.map(punto), { inicio: aFecha(r.fecha, r.hora_inicio), vehiculo: rep?.vehiculo });
    r.distancia_km = Math.round(calc.distancia_km * 10) / 10;
    r.duracion_min = calc.duracion_min;
    r.optimizacion ??= 'Optimizada';
    calc.tramos.forEach((t, i) => d.Truta_parada.push({
      id_parada: d.Truta_parada.reduce((m, x) => Math.max(m, x.id_parada), 0) + 1,
      id_ruta: r.id_ruta,
      id_pedido: t.id,
      orden: i + 1,
      eta: t.llegada.toISOString(),
      distancia_tramo_km: Math.round(t.distancia_km * 100) / 100,
    }));
  }
  return d;
}
