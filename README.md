# Sistema de Gestión Inteligente de Envíos y Logística Urbana para PYMEs

Aplicación web adaptativa (PC, tablet y móvil) hecha con HTML, CSS y JavaScript (módulos ES), sin bundler ni paso de compilación.
Funciona **100 % en la nube con Supabase**: Supabase Auth para las cuentas y PostgreSQL para los datos, con Realtime para que
lo registrado en un dispositivo aparezca en los demás.

## Puesta en marcha

1. **Crear el proyecto** en [supabase.com](https://supabase.com) (plan gratuito).
2. **Crear la base**: Supabase → *SQL Editor* → *New query* → pegar todo `supabase/schema.sql` → *Run*.
   Crea las tablas, las políticas RLS, las funciones, el registro automático de perfiles, Realtime y los datos demo.
   Se puede volver a ejecutar sin perder datos.
3. **Credenciales**: Supabase → *Project Settings* → *API* (o *API Keys*). Copiar la *Project URL* y la clave
   *anon / publishable* en `js/config.js` (si no existe, copiar `js/config.example.js`). `js/config.js` está en `.gitignore`.
   **Nunca** usar la clave *service_role / secret* en el frontend.
4. **Ajustes de Auth** (Supabase → *Authentication*):
   - *URL Configuration*: *Site URL* = la URL de la app, y añadirla en *Redirect URLs* (la usan la confirmación de correo y la
     recuperación de contraseña).
   - *Sign In / Providers* → *Email*: contraseña mínima de **8** caracteres y *Password requirements* = minúsculas, mayúsculas,
     dígitos y símbolos (la misma política que valida el formulario). *Confirm email* se puede desactivar para pruebas.
   - *Rate Limits*: límites de intentos de inicio de sesión y de envío de correos (el correo integrado de Supabase envía muy
     pocos por hora; para producción conviene configurar un SMTP propio).
5. **Servir la app**:

```bash
python3 -m http.server 8080
# abrir http://localhost:8080
```

Hace falta un servidor (los módulos ES no cargan desde `file://`). Se puede publicar tal cual en cualquier hosting estático
con HTTPS (Netlify, Vercel, GitHub Pages, Cloudflare Pages), lo que además habilita el GPS en los celulares.

## Cuentas, roles y seguridad (MOD-01)

**Registro con aprobación.** El formulario *Solicitar cuenta* pide nombre completo (solo letras, mínimo 2 palabras), correo,
celular (se limpian espacios y `+51`; se rechazan letras), rol solicitado y una contraseña segura (mínimo 8 caracteres con
mayúscula, minúscula, número y símbolo, sin espacios ni datos personales) con medidor de fortaleza y confirmación.
- Solo se pueden **solicitar** los roles Operador, Repartidor y Atención al Cliente. Coordinador y Administrador los asigna un gestor.
- Toda cuenta nueva queda **`pendiente_aprobacion`**: puede iniciar sesión, pero solo ve un aviso de su estado (la base de datos
  no le muestra ningún dato). Lo mismo una cuenta **`suspendida`**, que además ve el motivo.
- **Repartidores**: piden su DNI; la cuenta se vincula a la ficha de `trepartidor` con ese DNI (o con el mismo celular) y el gestor
  la valida al aprobar. Si no hay ficha, el gestor la vincula o crea una nueva. Fichas demo: Carlos 45678912 / 987654321,
  Rosa 47852136 / 976543210, Luis 72145896 / 965432109, Pedro 41236985 / 954321098.
- **Primer administrador**: la primera cuenta que se registra en un sistema sin administradores ni coordinadores activos queda
  como **Administrador activo**.

**Gestión de Usuarios y Roles** (menú *MOD-01*, solo coordinador y administrador): solicitudes pendientes (con contador en el menú),
aprobar asignando el rol y la ficha de repartidor, cambiar rol, suspender o rechazar con motivo, reactivar, y bitácora de seguridad.
Reglas (las aplica la base de datos): nadie cambia su propio rol o estado; solo un administrador asigna el rol Administrador o
modifica a otro administrador; siempre queda al menos un administrador activo; una cuenta de repartidor activa necesita ficha.
Si se suspende o se cambia el rol de alguien conectado, su sesión reacciona al instante (o en la siguiente sincronización).

**Sesión**: recuperar contraseña por correo (*¿Olvidaste tu contraseña?* → enlace → nueva contraseña); bloqueo del inicio de sesión
tras 5 intentos fallidos (2 min, y se duplica si se repite, hasta 30 min); cierre automático tras 15 min de inactividad con aviso
60 s antes, sincronizado entre pestañas (`js/seguridad.js`). Inicios y cierres de sesión, accesos denegados y cambios de contraseña
quedan en la bitácora.

**Permisos por rol** (`js/data.js → PERMISOS`, el mismo criterio que la base de datos):

| Acción | Admin. | Coord. | Operador | Repartidor | Atención |
|---|:-:|:-:|:-:|:-:|:-:|
| Registrar pedidos (IU-01) | ✓ | ✓ | ✓ | | |
| Planificar y asignar rutas, corregir ubicaciones (IU-02) | ✓ | ✓ | | | |
| Iniciar ruta, registrar entregas e incidencias (IU-03) | | | | ✓ (sus rutas) | |
| Consultar trazabilidad (IU-04) | todo | todo | todo | sus pedidos | todo |
| Reportes y exportación (IU-05) | ✓ | ✓ | | | |
| Gestionar usuarios (MOD-01) | ✓ | ✓ (no admins) | | | |
| Restaurar datos demo | ✓ | | | | |

## Módulos implementados

| Código | Módulo | Roles |
|---|---|---|
| IU-01 | Gestión y Carga de Pedidos: registro individual y carga masiva CSV | Coordinador, Operador |
| IU-02 | Planificación y Optimización de Rutas: secuencia optimizada, km/ETA, mapa, reordenamiento y asignación | Coordinador |
| IU-03 | Vista Móvil del Repartidor: ruta asignada, progreso, entrega con evidencia e incidencias | Repartidor |
| IU-04 | Trazabilidad y Consulta: búsqueda, progreso de estados, historial, incidencias y evidencia | Todos |
| IU-05 | Reportes e Indicadores: KPIs, cumplimiento por repartidor, incidencias, detalle por ruta, CSV y PDF | Coordinador |

**Roles** (`perfiles_usuario.rol`): `administrador`, `coordinador`, `operador`, `repartidor`, `atencion_cliente`.

## IU-02 · Planificación y optimización de rutas

- Muestra los pedidos **planificables** de la zona elegida: `Registrado` e `Intento Fallido` (se reprograman).
- **Optimizar** calcula la secuencia desde el almacén central (Av. Argentina 2650, Cercado de Lima):
  vecino más cercano + mejora 2-opt (recorrido abierto). En pruebas queda a menos del 2 % del óptimo exacto.
- **Distancia** = distancia geodésica × 1.35 (factor vial urbano). **ETA** = hora de salida + tramo / velocidad
  del vehículo (moto 24 km/h, furgoneta 18, bicicleta de carga 13, 20 si aún no hay repartidor) + 7 min por parada.
- **Mapa** Leaflet + OpenStreetMap (se carga desde unpkg con SRI; sin internet la planificación sigue funcionando).
  Clic en un marcador lo incluye/excluye; arrastrarlo corrige la ubicación del pedido.
- **Reordenar**: arrastrar y soltar o flechas ↑/↓. Recalcula km/ETA al instante y muestra cuántos km de más
  recorre el orden manual frente al optimizado.
- **Asignar**: solo a repartidores **disponibles** (sin otra ruta planificada esa fecha ni una ruta en curso).
  Los pedidos pasan a `Asignado` y se guarda la secuencia en `Truta_parada`.

> **Ubicación de los pedidos:** no se usa un geocodificador externo. La coordenada se aproxima con el
> centroide del distrito mencionado en la dirección (≈40 distritos de Lima y Callao) más un desplazamiento
> determinista; si no reconoce el distrito, usa el centro de la zona y lo marca para revisión.

## IU-03 · Vista móvil del repartidor

- Muestra las rutas del repartidor vinculado a la cuenta y, si tiene varias, un selector de ruta.
- **Iniciar ruta** → pedidos a `En ruta`. Barra de progreso (entregados / fallidos / pendientes) y ETA
  recalculado desde la última parada cerrada y la hora actual (avisa si va con retraso).
- **Entregado**: nombre de quien recibe + evidencia (**foto** comprimida a JPEG ≤1024 px, o **firma** en canvas),
  hora del dispositivo y **GPS**. Sin GPS (permiso denegado, sin HTTPS, sin respuesta en 10 s) se registra la
  ubicación de la dirección de entrega y se deja constancia del motivo. Pedido → `Entregado`.
- **Incidencia**: `Cliente Ausente`, `Dirección Errónea`, `Rechazado`, `Retraso Tráfico` + detalle, hora y GPS.
  Pedido → `Intento Fallido` (vuelve a IU-02 para reprogramar).
- La ruta pasa a `Completada` sola cuando todas las paradas tienen resultado.

> **GPS en el celular:** los navegadores solo permiten geolocalización en HTTPS o `localhost`.
> Si abres la app desde el celular por `http://IP-de-tu-PC:8080`, funcionará con la ubicación de respaldo.

## IU-05 · Reportes e indicadores logísticos

- **Filtros**: rango de fechas (de la ruta) con atajos Hoy / 7 / 14 / 30 días / Todo, zona operativa y repartidor.
  Quedan en la URL (`#/reportes?desde=…&hasta=…&zona=…&rep=…`), así que un reporte se puede compartir o guardar como marcador.
- **KPIs** (con variación frente al período anterior de igual duración):
  - **Total pedidos**: pedidos distintos en las rutas del período (un pedido reprogramado cuenta una vez; sus paradas, dos).
  - **Entregas a tiempo (OTD)**: entregas hasta la ETA planificada + 15 min ÷ visitas cerradas (entregadas + intentos fallidos).
  - **Tasa de incidencias**: paradas con al menos una incidencia ÷ paradas.
  - **Tiempo promedio de entrega**: salida del almacén → entrega confirmada (y, como dato secundario, registro → entrega).
- **Gráficos**: cumplimiento por repartidor (barra 100 % apilada: a tiempo / con retraso / fallido / pendiente; clic para
  filtrar) y distribución de incidencias por tipo. Detalle al pasar el cursor o con el foco del teclado.
- **Tabla** por ruta o por repartidor, ordenable por cualquier columna, con fila de totales.
- **Exportar**: `Exportar CSV` descarga la tabla visible; `CSV por parada` descarga una fila por parada (ETA, hora real,
  desvío, resultado). **Imprimir / PDF** usa una hoja de estilos de impresión (A4 horizontal, sin menús, colores claros);
  en el diálogo elige "Guardar como PDF".
- La tolerancia de 15 min está en `js/indicadores.js → TOLERANCIA_MIN`.

> **Historial demo:** los datos demo incluyen rutas completadas del 16 al 26 de noviembre (generadas de forma
> determinista en `js/demo-historial.js`) para que el tablero tenga datos.

## Modelo de datos (Supabase / PostgreSQL)

Definido en `supabase/schema.sql` (en `js/data.js → ESQUEMA` está la lista de columnas que descarga el frontend).

- `perfiles_usuario`: id (= `auth.users.id`), nombre_completo, email, telefono, dni, rol (`administrador`/`coordinador`/`operador`/`repartidor`/`atencion_cliente`), rol_solicitado, estado (`pendiente_aprobacion`/`activo`/`suspendido`), motivo_estado, aprobado_por, aprobado_en, ultimo_acceso
- `tauditoria`: id_auditoria, fecha_hora, id_usuario, usuario, accion, tabla, registro, detalle (jsonb)
- `tcliente`: id_cliente, nombre, telefono, direccion, zona, fecha_registro
- `tpedido`: id_pedido, codigo (`PED-AAAA-XXX`), id_cliente, direccion_entrega, zona, monto, estado, fecha_registro, id_ruta, observaciones, origen, lat, lng, geo_origen (`Distrito`/`Zona`/`Manual`)
- `truta`: id_ruta, codigo (`RUT-AAAA-XXX`), zona, fecha, id_repartidor, estado (`Planificada`/`En curso`/`Completada`), hora_inicio, distancia_km, duracion_min, optimizacion (`Optimizada`/`Manual`), fecha_inicio, fecha_fin
- `truta_parada` *(IU-02)*: id_parada, id_ruta, id_pedido, orden, eta, distancia_tramo_km
- `trepartidor`: id_repartidor, nombre, telefono, dni, vehiculo, placa, estado, id_usuario (cuenta vinculada)
- `tentrega`: id_entrega, id_pedido, id_ruta, id_repartidor, fecha_hora, resultado, receptor, observacion, evidencia_tipo (`Foto`/`Firma`), evidencia (data URL), lat, lng, precision_m, ubicacion_origen (`GPS`/`Dirección (sin GPS)`)
- `tincidencia`: id_incidencia, id_pedido, id_ruta, id_repartidor, tipo, descripcion, fecha_hora, estado, reportado_por, fecha_resolucion, solucion, lat, lng, precision_m, ubicacion_origen
- `tevento_pedido` *(auditoría para IU-04)*: id_evento, id_pedido, fecha_hora, estado, descripcion, usuario

Estados de un pedido: `Registrado → Asignado → En ruta → Entregado` (o `Intento Fallido`, que se puede reprogramar).

**Seguridad (RLS):** `rol_actual()` solo devuelve el rol si la cuenta está **activa**; todas las políticas dependen de ella.
Coordinador, administrador, operador y atención al cliente leen toda la operación; el repartidor solo sus rutas, sus paradas, sus
pedidos con sus clientes y eventos, y su ficha. Las cuentas (`perfiles_usuario`) las ve cada uno la suya y los gestores todas; nadie
puede editar su rol ni su estado. Las escrituras pasan por funciones de la base (`registrar_pedidos`, `crear_ruta`, `iniciar_ruta`, `registrar_entrega`,
`registrar_incidencia`, `cargar_datos_demo`), que validan el rol y las reglas y guardan todo en una sola transacción.
Los códigos `PED-`/`RUT-` los asigna la base, así que no se repiten aunque registren varios usuarios a la vez.
La única escritura directa es la corrección de ubicación de un pedido (`UPDATE` de lat/lng, coordinador o administrador).
Un repartidor solo puede operar sus propias rutas.

**Auditoría:** `tauditoria` guarda quién hizo qué y cuándo: altas, cambios (solo las columnas modificadas, antes/después) y bajas en
clientes, pedidos, rutas, repartidores, entregas e incidencias; registros, aprobaciones, cambios de rol, suspensiones y
reactivaciones de cuentas; e inicios/cierres de sesión. Todas las tablas tienen `updated_at` y restricciones `CHECK` de estados,
montos, DNI, teléfonos y coherencia (p. ej. un pedido *Asignado* debe tener ruta).

**Sincronización:** al iniciar sesión se descargan las tablas (sin las fotos/firmas, que se piden al abrir un pedido en IU-04).
Realtime aplica al instante los cambios de otros dispositivos; además todo se reconcilia al volver a la pestaña, al recuperar
internet y cada 2 minutos. El indicador de la barra superior muestra *En la nube · sincronizado*, *Guardando…*,
*Sin tiempo real* o *Sin conexión*. Sin internet no se puede guardar: la operación falla con un aviso y no se pierde nada a medias.

**Datos demo:** el bloque `cargar_datos_demo()` de `schema.sql` se genera desde `js/data.js` con `node supabase/generar-seed.mjs`.

## Formato CSV

Columnas obligatorias: `cliente, telefono, direccion, zona, monto`. Opcional: `observaciones`.

- Separador `,` o `;` (se detecta solo). Codificación UTF-8 o Windows-1252 (Excel).
- Los encabezados aceptan variantes (`nombre`, `celular`, `importe`…) y no distinguen tildes ni mayúsculas.
- Teléfono: celular `9XXXXXXXX` o fijo de 7 dígitos (se aceptan espacios y el prefijo `+51`).
- Zona: una de `Lima Centro, Lima Moderna, Lima Norte, Lima Sur, Lima Este, Callao`.
- Monto: mayor a 0 y hasta S/ 50,000, con un máximo de 2 decimales (`125.50`, `125,50`, `1,280.00`).
- Máximo 500 filas / 1 MB por archivo.

El archivo `muestras/pedidos_ejemplo.csv` mezcla filas válidas, inválidas y duplicadas para probar la validación.

## Estructura

```
index.html
css/styles.css
supabase/schema.sql         # tablas, RLS, funciones, trigger de perfiles, Realtime y datos demo (pegar en el SQL Editor)
supabase/generar-seed.mjs   # regenera el bloque de datos demo de schema.sql desde js/data.js
js/config.example.js        # plantilla de credenciales → copiar como js/config.js (ignorado por Git)
js/supabase-client.js       # carga el SDK supabase-js v2 (ES module por CDN) y crea el cliente
js/auth.js                  # MOD-01: iniciar sesión, registrarse, recuperar/cambiar contraseña, cerrar sesión, bitácora de accesos
js/validacion.js            # validación de nombre, correo, celular, DNI y contraseña segura (medidor de fortaleza)
js/seguridad.js             # bloqueo por intentos fallidos y cierre de sesión por inactividad
js/app.js                   # control de sesión, shell, menú por rol, indicador de nube y rutas por hash
js/store.js                 # caché en memoria + lectura/escritura en Supabase + Realtime
js/data.js                  # esquema, catálogos, roles, validación y datos demo
js/csv.js                   # parser CSV y validación fila por fila
js/geo.js                   # ubicación aproximada por distrito, distancias, captura GPS con respaldo
js/rutas.js                 # optimización (vecino más cercano + 2-opt), km/ETA, formatos
js/mapa.js                  # carga diferida de Leaflet y marcadores
js/firma.js                 # firma en canvas (pointer events)
js/views/acceso.js          # MOD-01: inicio de sesión, solicitud de cuenta, recuperación y aviso de cuenta pendiente/suspendida
js/views/usuarios.js        # MOD-01: gestión de usuarios y roles + bitácora de seguridad
js/views/pedidos.js         # IU-01
js/views/rutas.js           # IU-02
js/views/repartidor.js      # IU-03
js/views/trazabilidad.js    # IU-04
js/views/reportes.js        # IU-05
js/indicadores.js           # cálculo de KPIs y agregados de IU-05
js/demo-historial.js        # historial demo determinista (16–26 nov)
muestras/pedidos_ejemplo.csv
```
# -gestion-logistica-pymes
