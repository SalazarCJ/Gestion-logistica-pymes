// Ubicación aproximada de direcciones (sin servicios externos), distancias y captura de GPS.
import { normalizar } from './utils.js';

/** Punto de partida de todas las rutas. */
export const ALMACEN = {
  nombre: 'Almacén central',
  direccion: 'Av. Argentina 2650, Cercado de Lima',
  lat: -12.0478,
  lng: -77.0712,
};

/** Las calles no van en línea recta: la distancia vial se estima como distancia geodésica × factor. */
export const FACTOR_VIAL = 1.35;
/** Minutos que el repartidor pasa en cada parada (estacionar, entregar, firmar). */
export const MIN_SERVICIO = 7;
/** Velocidad promedio urbana por tipo de vehículo, en km/h. */
export const VELOCIDAD_KMH = { Motocicleta: 24, Furgoneta: 18, 'Bicicleta de carga': 13 };
export const VELOCIDAD_DEFECTO = 20;

// Centroides aproximados de distritos de Lima Metropolitana y Callao: [nombre, zona, lat, lng, alias...]
const DISTRITOS = [
  ['Cercado de Lima', 'Lima Centro', -12.0464, -77.0428, 'cercado'],
  ['Breña', 'Lima Centro', -12.0597, -77.0507],
  ['La Victoria', 'Lima Centro', -12.0730, -77.0160],
  ['Rímac', 'Lima Centro', -12.0290, -77.0300],
  ['San Luis', 'Lima Centro', -12.0760, -76.9960],
  ['Barranco', 'Lima Moderna', -12.1490, -77.0210],
  ['Jesús María', 'Lima Moderna', -12.0770, -77.0490],
  ['Lince', 'Lima Moderna', -12.0840, -77.0360],
  ['Magdalena del Mar', 'Lima Moderna', -12.0910, -77.0700, 'magdalena'],
  ['Miraflores', 'Lima Moderna', -12.1210, -77.0300],
  ['Pueblo Libre', 'Lima Moderna', -12.0750, -77.0630],
  ['San Borja', 'Lima Moderna', -12.1000, -76.9990],
  ['San Isidro', 'Lima Moderna', -12.0980, -77.0360],
  ['San Miguel', 'Lima Moderna', -12.0770, -77.0910],
  ['Santiago de Surco', 'Lima Moderna', -12.1450, -76.9910, 'surco'],
  ['Surquillo', 'Lima Moderna', -12.1120, -77.0170],
  ['Comas', 'Lima Norte', -11.9440, -77.0620],
  ['Los Olivos', 'Lima Norte', -11.9700, -77.0730],
  ['Independencia', 'Lima Norte', -11.9900, -77.0500],
  ['San Martín de Porres', 'Lima Norte', -12.0000, -77.0850, 'smp'],
  ['Carabayllo', 'Lima Norte', -11.8600, -77.0300],
  ['Puente Piedra', 'Lima Norte', -11.8670, -77.0760],
  ['San Juan de Miraflores', 'Lima Sur', -12.1580, -76.9700, 'sjm'],
  ['Villa María del Triunfo', 'Lima Sur', -12.1620, -76.9400, 'vmt'],
  ['Villa El Salvador', 'Lima Sur', -12.2130, -76.9380, 'ves'],
  ['Chorrillos', 'Lima Sur', -12.1700, -77.0150],
  ['Lurín', 'Lima Sur', -12.2740, -76.8700],
  ['Pachacámac', 'Lima Sur', -12.2290, -76.8600],
  ['Ate', 'Lima Este', -12.0260, -76.9200, 'vitarte'],
  ['San Juan de Lurigancho', 'Lima Este', -11.9800, -77.0000, 'sjl'],
  ['La Molina', 'Lima Este', -12.0800, -76.9350],
  ['Santa Anita', 'Lima Este', -12.0430, -76.9710],
  ['El Agustino', 'Lima Este', -12.0450, -76.9950],
  ['Chaclacayo', 'Lima Este', -11.9760, -76.7700],
  ['Callao', 'Callao', -12.0566, -77.1181],
  ['Bellavista', 'Callao', -12.0620, -77.1080],
  ['La Perla', 'Callao', -12.0680, -77.1150],
  ['La Punta', 'Callao', -12.0720, -77.1640],
  ['Carmen de la Legua', 'Callao', -12.0400, -77.0920],
  ['Ventanilla', 'Callao', -11.8750, -77.1300],
].map(([nombre, zona, lat, lng, ...alias]) => ({
  nombre, zona, lat, lng,
  patrones: [nombre, ...alias].map((n) => new RegExp(`(^|[^a-z])${normalizar(n)}([^a-z]|$)`)),
  largo: normalizar(nombre).length,
}));

const CENTRO_ZONA = {
  'Lima Centro': [-12.0560, -77.0300],
  'Lima Moderna': [-12.1000, -77.0400],
  'Lima Norte': [-11.9700, -77.0650],
  'Lima Sur': [-12.1800, -76.9600],
  'Lima Este': [-12.0300, -76.9600],
  Callao: [-12.0560, -77.1150],
};

function hash(texto) {
  let h = 2166136261;
  for (let i = 0; i < texto.length; i++) {
    h ^= texto.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Desplaza un punto de forma determinista (misma dirección → mismo punto) dentro de un radio. */
function desplazar(lat, lng, semilla, radioKm) {
  const angulo = ((semilla % 3600) / 3600) * 2 * Math.PI;
  const r = radioKm * Math.sqrt(((semilla >>> 12) % 1000) / 1000);
  return [
    lat + (r / 111.32) * Math.cos(angulo),
    lng + (r / (111.32 * Math.cos((lat * Math.PI) / 180))) * Math.sin(angulo),
  ];
}

const redondear6 = (n) => Math.round(n * 1e6) / 1e6;

/**
 * Ubicación aproximada de una dirección a partir del distrito que menciona.
 * Si no reconoce el distrito, usa el centro de la zona con un radio mayor.
 * @returns {{ lat: number, lng: number, geo_origen: 'Distrito' | 'Zona' }}
 */
export function geocodificar(direccion, zona) {
  const texto = normalizar(direccion);
  const distrito = DISTRITOS
    .filter((d) => d.patrones.some((p) => p.test(texto)))
    .sort((a, b) => b.largo - a.largo)[0];
  const semilla = hash(texto);
  if (distrito) {
    const [lat, lng] = desplazar(distrito.lat, distrito.lng, semilla, 0.9);
    return { lat: redondear6(lat), lng: redondear6(lng), geo_origen: 'Distrito' };
  }
  const [clat, clng] = CENTRO_ZONA[zona] ?? [ALMACEN.lat, ALMACEN.lng];
  const [lat, lng] = desplazar(clat, clng, semilla, 2.5);
  return { lat: redondear6(lat), lng: redondear6(lng), geo_origen: 'Zona' };
}

export function haversineKm(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

export const distanciaVialKm = (a, b) => haversineKm(a, b) * FACTOR_VIAL;

export const velocidadVehiculo = (vehiculo) => VELOCIDAD_KMH[vehiculo] ?? VELOCIDAD_DEFECTO;

/**
 * Obtiene la posición del dispositivo. Si no hay GPS, permiso o respuesta a tiempo,
 * devuelve la ubicación de respaldo (la de la dirección de entrega) indicando el motivo.
 */
export function capturarUbicacion(respaldo, timeout = 10000) {
  return new Promise((resolve) => {
    let resuelto = false;
    const fin = (valor) => {
      if (resuelto) return;
      resuelto = true;
      clearTimeout(guardia);
      resolve(valor);
    };
    const usarRespaldo = (motivo) => fin({
      lat: respaldo.lat, lng: respaldo.lng, precision_m: null, origen: 'Dirección (sin GPS)', motivo,
    });
    // Algunos navegadores nunca responden si el usuario ignora el aviso de permiso.
    const guardia = setTimeout(() => usarRespaldo('El GPS no respondió a tiempo.'), timeout + 1500);

    if (!('geolocation' in navigator)) return usarRespaldo('El dispositivo no ofrece geolocalización.');
    if (!window.isSecureContext) return usarRespaldo('El GPS solo funciona con HTTPS o en localhost.');
    navigator.geolocation.getCurrentPosition(
      (pos) => fin({
        lat: redondear6(pos.coords.latitude),
        lng: redondear6(pos.coords.longitude),
        precision_m: Math.round(pos.coords.accuracy),
        origen: 'GPS',
        motivo: '',
      }),
      (err) => usarRespaldo(
        err.code === 1 ? 'Permiso de ubicación denegado.'
          : err.code === 3 ? 'El GPS no respondió a tiempo.'
            : 'No se pudo determinar la posición.',
      ),
      { enableHighAccuracy: true, timeout, maximumAge: 60000 },
    );
  });
}
