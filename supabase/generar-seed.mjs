// Genera la función SQL public.cargar_datos_demo() a partir de los datos demo del frontend (js/data.js)
// y la escribe en supabase/schema.sql, entre los marcadores "-- <seed>" y "-- </seed>".
// Uso: node supabase/generar-seed.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { crearDatosDemo } from '../js/data.js';

const RUTA_SCHEMA = fileURLToPath(new URL('./schema.sql', import.meta.url));

// Orden de inserción (respeta las claves foráneas) y columnas de cada tabla.
const TABLAS = [
  ['Tcliente', 'tcliente', ['id_cliente', 'nombre', 'telefono', 'direccion', 'zona', 'fecha_registro']],
  ['Trepartidor', 'trepartidor', ['id_repartidor', 'nombre', 'telefono', 'dni', 'vehiculo', 'placa', 'estado']],
  ['Truta', 'truta', ['id_ruta', 'codigo', 'zona', 'fecha', 'id_repartidor', 'estado', 'hora_inicio', 'distancia_km',
    'duracion_min', 'optimizacion', 'fecha_inicio', 'fecha_fin']],
  ['Tpedido', 'tpedido', ['id_pedido', 'codigo', 'id_cliente', 'direccion_entrega', 'zona', 'monto', 'estado', 'fecha_registro',
    'id_ruta', 'observaciones', 'origen', 'lat', 'lng', 'geo_origen']],
  ['Truta_parada', 'truta_parada', ['id_parada', 'id_ruta', 'id_pedido', 'orden', 'eta', 'distancia_tramo_km']],
  ['Tentrega', 'tentrega', ['id_entrega', 'id_pedido', 'id_ruta', 'id_repartidor', 'fecha_hora', 'resultado', 'receptor',
    'observacion', 'evidencia_tipo', 'evidencia', 'lat', 'lng', 'precision_m', 'ubicacion_origen']],
  ['Tincidencia', 'tincidencia', ['id_incidencia', 'id_pedido', 'id_ruta', 'id_repartidor', 'tipo', 'descripcion', 'fecha_hora',
    'estado', 'reportado_por', 'fecha_resolucion', 'solucion', 'lat', 'lng', 'precision_m', 'ubicacion_origen']],
  ['Tevento_pedido', 'tevento_pedido', ['id_evento', 'id_pedido', 'fecha_hora', 'estado', 'descripcion', 'usuario']],
];

const NO_NULOS = new Set(['observaciones', 'receptor', 'observacion', 'descripcion', 'solucion']);

function literal(valor, columna) {
  if (valor === undefined || valor === null) return NO_NULOS.has(columna) ? "''" : 'null';
  if (typeof valor === 'number') {
    if (!Number.isFinite(valor)) throw new Error(`Número inválido en ${columna}: ${valor}`);
    return String(valor);
  }
  if (typeof valor === 'boolean') return valor ? 'true' : 'false';
  return `'${String(valor).replaceAll("'", "''")}'`;
}

const datos = crearDatosDemo();
const bloques = [];
for (const [clave, tabla, columnas] of TABLAS) {
  const filas = datos[clave];
  if (!filas?.length) continue;
  const valores = filas.map((f) => `    (${columnas.map((c) => literal(f[c], c)).join(', ')})`);
  bloques.push(`  insert into public.${tabla} (${columnas.join(', ')}) values\n${valores.join(',\n')};`);
}
const reinicios = TABLAS.map(([, tabla, [pk]]) =>
  `  perform setval(pg_get_serial_sequence('public.${tabla}', '${pk}'), coalesce((select max(${pk}) from public.${tabla}), 0) + 1, false);`);

const funcion = `-- <seed>
create or replace function public.cargar_datos_demo()
returns void language plpgsql security definer set search_path = public as $seed$
declare
  v_vinculados jsonb;
begin
  -- Desde el SQL Editor (sin usuario) siempre se permite; desde la aplicación, solo al administrador.
  if auth.uid() is not null and not public.tiene_rol(array['administrador']) then
    raise exception 'Solo el administrador puede restaurar los datos demo.' using errcode = '42501';
  end if;
  -- La carga masiva no se audita fila por fila: se deja un único registro al final.
  perform set_config('app.sin_auditoria', 'on', true);

  select coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) into v_vinculados
    from public.trepartidor r where r.id_usuario is not null;

  truncate public.tevento_pedido, public.tincidencia, public.tentrega, public.truta_parada,
           public.tpedido, public.truta, public.trepartidor, public.tcliente restart identity;

${bloques.join('\n\n')}

${reinicios.join('\n')}

  -- Vuelve a vincular las cuentas de repartidor: por teléfono con un repartidor demo, o se recrea.
  update public.trepartidor t set id_usuario = v.id_usuario
    from jsonb_to_recordset(v_vinculados) as v(telefono text, id_usuario uuid)
   where t.telefono = v.telefono and t.id_usuario is null
     and not exists (select 1 from public.trepartidor x where x.id_usuario = v.id_usuario);
  insert into public.trepartidor (nombre, telefono, dni, vehiculo, placa, estado, id_usuario)
  select v.nombre, v.telefono, v.dni, v.vehiculo, v.placa, v.estado, v.id_usuario
    from jsonb_to_recordset(v_vinculados) as v(nombre text, telefono text, dni text, vehiculo text, placa text, estado text, id_usuario uuid)
   where not exists (select 1 from public.trepartidor x where x.id_usuario = v.id_usuario);

  perform set_config('app.sin_auditoria', 'off', true);
  insert into public.tauditoria (id_usuario, usuario, accion, tabla, detalle)
  values (auth.uid(), public.usuario_actual(), 'RESTAURAR_DEMO', null,
          jsonb_build_object('pedidos', (select count(*) from public.tpedido), 'rutas', (select count(*) from public.truta)));
end $seed$;
-- </seed>`;

const schema = readFileSync(RUTA_SCHEMA, 'utf8');
const patron = /-- <seed>[\s\S]*?-- <\/seed>/;
if (!patron.test(schema)) throw new Error('No se encontraron los marcadores -- <seed> / -- </seed> en schema.sql');
writeFileSync(RUTA_SCHEMA, schema.replace(patron, () => funcion));

const resumen = TABLAS.map(([clave, tabla]) => `${tabla}: ${datos[clave]?.length ?? 0}`).join(', ');
console.log(`schema.sql actualizado → ${resumen}`);
