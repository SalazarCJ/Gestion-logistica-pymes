// Historial demo (rutas ya cerradas del 16 al 26 de noviembre) para que IU-05 tenga datos que analizar.
// Es determinista: la misma semilla produce siempre los mismos pedidos, tiempos e incidencias.
import { geocodificar } from './geo.js';
import { optimizarSecuencia, calcularRuta, aFecha } from './rutas.js';

/** Generador pseudoaleatorio con semilla (mulberry32). */
function aleatorio(semilla) {
  let a = semilla >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DIAS = ['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-21',
  '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26'];

/** Zona de cada repartidor según el día (índice) y perfil de desempeño. */
const PLAN = {
  1: { zona: () => 'Lima Moderna', paradas: [4, 7], retraso: 0.04, fallo: 0.05, tipos: ['Cliente Ausente', 'Rechazado'] },
  2: { zona: (i) => (i % 2 ? 'Callao' : 'Lima Norte'), paradas: [4, 6], retraso: 0.13, fallo: 0.08, tipos: ['Retraso Tráfico', 'Retraso Tráfico', 'Cliente Ausente'] },
  3: { zona: (i) => (i % 2 ? 'Lima Este' : 'Lima Sur'), paradas: [4, 6], retraso: 0.07, fallo: 0.15, tipos: ['Cliente Ausente', 'Dirección Errónea', 'Dirección Errónea', 'Rechazado'] },
  4: { zona: () => 'Lima Centro', paradas: [3, 5], retraso: 0.09, fallo: 0.06, tipos: ['Dirección Errónea', 'Cliente Ausente'], descanso: [2, 6] },
};

const DETALLE_INCIDENCIA = {
  'Cliente Ausente': ['Nadie atendió; se llamó 2 veces sin respuesta.', 'Local cerrado en el horario de visita.'],
  'Dirección Errónea': ['El número indicado no existe en la cuadra.', 'Falta número de interior / oficina.'],
  Rechazado: ['El cliente indica que no hizo el pedido.', 'Empaque dañado; el cliente no lo acepta.'],
  'Retraso Tráfico': ['Congestión por obras en la vía; el cliente ya no podía recibir.', 'Tráfico intenso en hora punta; se superó la ventana de entrega.'],
};

const RECEPTORES = ['Recepción', 'Encargado de tienda', 'Vigilante del edificio', 'Familiar del titular', 'Asistente administrativo'];

const dos = (n) => String(n).padStart(2, '0');
/** ISO de un día de noviembre a una hora (en minutos desde medianoche), hora de Lima. */
const enLima = (fecha, minutos) => new Date(`${fecha}T${dos(Math.floor(minutos / 60))}:${dos(Math.round(minutos % 60))}:00-05:00`).toISOString();

/**
 * @param {{ clientes: object[], repartidores: object[], usuarios: { OP: string, CO: string } }} base
 * @returns tablas con ids desde 1 (se insertan antes de los datos demo del día)
 */
export function generarHistorial({ clientes, repartidores, usuarios }) {
  const rnd = aleatorio(20261128);
  const entre = (a, b) => a + rnd() * (b - a);
  const entero = (a, b) => Math.floor(entre(a, b + 1));
  const elegir = (lista) => lista[Math.floor(rnd() * lista.length)];

  const Tpedido = [];
  const Truta = [];
  const Truta_parada = [];
  const Tentrega = [];
  const Tincidencia = [];
  const eventos = [];
  const evento = (id_pedido, estado, fecha_hora, descripcion, usuario) =>
    eventos.push({ id_pedido, fecha_hora, estado, descripcion, usuario });

  const porZona = {};
  for (const c of clientes) (porZona[c.zona] ??= []).push(c);
  const reprogramar = {}; // zona → pedidos fallidos a la espera de nueva ruta
  const rep = (id) => repartidores.find((r) => r.id_repartidor === id);
  const fmtDiaCorto = (fecha) => fecha.split('-').reverse().join('/');

  DIAS.forEach((fecha, iDia) => {
    const anterior = iDia ? DIAS[iDia - 1] : '2026-11-14';
    const ultimoDia = iDia === DIAS.length - 1;

    for (const [idTxt, plan] of Object.entries(PLAN)) {
      const idRep = Number(idTxt);
      if (plan.descanso?.includes(iDia)) continue;
      const repartidor = rep(idRep);
      const zona = plan.zona(iDia);

      // Pedidos de la ruta: primero los reprogramados de la zona, luego nuevos.
      const pedidos = (reprogramar[zona] ?? []).splice(0, 2);
      const objetivo = entero(...plan.paradas);
      const usados = new Set(pedidos.map((p) => p.id_cliente));
      const libres = (porZona[zona] ?? []).filter((c) => !usados.has(c.id_cliente));
      while (pedidos.length < objetivo && libres.length) {
        const c = libres.splice(Math.floor(rnd() * libres.length), 1)[0];
        const id_pedido = Tpedido.length + 1;
        const registro = enLima(anterior, entero(9 * 60, 16 * 60 + 30));
        const p = {
          id_pedido,
          id_cliente: c.id_cliente,
          direccion_entrega: c.direccion,
          zona: c.zona,
          monto: Math.round(entre(35, 900) * 10) / 10,
          estado: 'Registrado',
          fecha_registro: registro,
          id_ruta: null,
          observaciones: '',
          origen: rnd() < 0.45 ? 'CSV' : 'Individual',
          ...geocodificar(c.direccion, c.zona),
        };
        Tpedido.push(p);
        evento(id_pedido, 'Registrado', registro,
          p.origen === 'CSV' ? `Pedido registrado por carga masiva (pedidos_${anterior.slice(8)}nov.csv).` : 'Pedido registrado manualmente.',
          usuarios.OP);
        pedidos.push(p);
      }
      if (!pedidos.length) continue;

      const id_ruta = Truta.length + 1;
      const codigo = `RUT-2026-${String(id_ruta).padStart(3, '0')}`;
      const hora_inicio = elegir(['08:00', '08:15', '08:30', '08:45', '09:00']);
      const manual = rnd() < 0.12;
      const puntos = pedidos.map((p) => ({ id: p.id_pedido, lat: p.lat, lng: p.lng }));
      const orden = manual ? puntos.map((x) => x.id) : optimizarSecuencia(puntos);
      const secuencia = orden.map((id) => puntos.find((x) => x.id === id));
      const calc = calcularRuta(secuencia, { inicio: aFecha(fecha, hora_inicio), vehiculo: repartidor.vehiculo });
      const salida = new Date(aFecha(fecha, hora_inicio).getTime() + entero(0, 12) * 60e3);
      const asignacion = enLima(anterior, entero(17 * 60 + 20, 18 * 60 + 40));

      let reloj = salida.getTime();
      let fin = reloj;
      calc.tramos.forEach((t, i) => {
        const p = Tpedido[t.id - 1];
        const reprogramado = p.estado === 'Intento Fallido';
        p.estado = 'Asignado';
        p.id_ruta = id_ruta;
        evento(p.id_pedido, 'Asignado', asignacion,
          `${reprogramado ? 'Reprogramado y asignado' : 'Asignado'} a la ruta ${codigo} (${repartidor.nombre}). Parada ${i + 1} de ${calc.tramos.length}.`,
          usuarios.CO);
        evento(p.id_pedido, 'En ruta', salida.toISOString(), `Salida del almacén central (ruta ${codigo}).`, `Repartidor: ${repartidor.nombre}`);
        if (reprogramado) {
          const inc = Tincidencia.findLast((x) => x.id_pedido === p.id_pedido && x.estado === 'Abierta');
          if (inc) Object.assign(inc, { estado: 'Resuelta', fecha_resolucion: asignacion, solucion: `Reprogramado en la ruta ${codigo} del ${fmtDiaCorto(fecha)}.` });
        }

        Truta_parada.push({
          id_parada: Truta_parada.length + 1, id_ruta, id_pedido: p.id_pedido, orden: i + 1,
          eta: t.llegada.toISOString(), distancia_tramo_km: Math.round(t.distancia_km * 100) / 100,
        });

        const sorteo = rnd();
        const falla = !ultimoDia && sorteo < plan.fallo;
        const tarde = !falla && sorteo < plan.fallo + plan.retraso;
        const desvio = tarde ? entre(18, 55) : entre(-12, 11);
        reloj = Math.max(reloj + 4 * 60e3, t.llegada.getTime() + desvio * 60e3);
        fin = reloj;
        const fecha_hora = new Date(reloj).toISOString();
        const usuario = `Repartidor: ${repartidor.nombre}`;
        const id_entrega = Tentrega.length + 1;

        if (falla) {
          const tipo = elegir(plan.tipos);
          const descripcion = elegir(DETALLE_INCIDENCIA[tipo]);
          Tincidencia.push({
            id_incidencia: Tincidencia.length + 1, id_pedido: p.id_pedido, id_ruta, id_repartidor: idRep, tipo, descripcion,
            fecha_hora, estado: 'Abierta', reportado_por: usuario, fecha_resolucion: null, solucion: '',
          });
          Tentrega.push({
            id_entrega, id_pedido: p.id_pedido, id_ruta, id_repartidor: idRep, fecha_hora, resultado: 'Intento Fallido',
            receptor: '', observacion: `${tipo}: ${descripcion}`, evidencia_tipo: null, evidencia: null,
          });
          p.estado = 'Intento Fallido';
          evento(p.id_pedido, 'Intento Fallido', fecha_hora, `Intento fallido: ${tipo}. ${descripcion} Pendiente de reprogramación.`, usuario);
          (reprogramar[zona] ??= []).push(p);
        } else {
          const cliente = clientes.find((c) => c.id_cliente === p.id_cliente);
          const receptor = rnd() < 0.5 ? cliente.nombre : elegir(RECEPTORES);
          Tentrega.push({
            id_entrega, id_pedido: p.id_pedido, id_ruta, id_repartidor: idRep, fecha_hora, resultado: 'Entregado',
            receptor, observacion: '', evidencia_tipo: null, evidencia: null,
          });
          p.estado = 'Entregado';
          evento(p.id_pedido, 'Entregado', fecha_hora, `Entregado a ${receptor}.`, usuario);
        }
      });

      Truta.push({
        id_ruta, codigo, zona, fecha, id_repartidor: idRep, estado: 'Completada', hora_inicio,
        distancia_km: Math.round(calc.distancia_km * 10) / 10, duracion_min: calc.duracion_min,
        optimizacion: manual ? 'Manual' : 'Optimizada', fecha_inicio: salida.toISOString(), fecha_fin: new Date(fin).toISOString(),
      });
    }
  });

  return { Tpedido, Truta, Truta_parada, Tentrega, Tincidencia, eventos };
}
