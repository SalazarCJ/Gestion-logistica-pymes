// Carga diferida de Leaflet (OpenStreetMap) y helpers de marcadores.
import { ALMACEN } from './geo.js';
import { icon } from './utils.js';

const CDN = 'https://unpkg.com/leaflet@1.9.4/dist';
const SRI = {
  css: 'sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=',
  js: 'sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=',
};

let promesa = null;

/** Resuelve con el objeto global `L`, o con null si no se pudo cargar (sin conexión). */
export function cargarLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  if (promesa) return promesa;
  promesa = new Promise((resolve) => {
    if (!document.querySelector('link[data-leaflet]')) {
      const css = Object.assign(document.createElement('link'), {
        rel: 'stylesheet', href: `${CDN}/leaflet.css`, integrity: SRI.css, crossOrigin: '',
      });
      css.dataset.leaflet = '';
      document.head.appendChild(css);
    }
    const s = Object.assign(document.createElement('script'), {
      src: `${CDN}/leaflet.js`, integrity: SRI.js, crossOrigin: '', async: true,
    });
    s.onload = () => resolve(window.L ?? null);
    s.onerror = () => {
      s.remove();
      promesa = null; // permite reintentar en el próximo render
      resolve(null);
    };
    document.head.appendChild(s);
  });
  return promesa;
}

export function crearMapa(L, el) {
  const mapa = L.map(el, { zoomControl: true, attributionControl: true }).setView([ALMACEN.lat, ALMACEN.lng], 12);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
  }).addTo(mapa);
  return mapa;
}

/** Marcador circular con texto (número de parada) o icono. */
export function marcador(L, punto, { texto = '', clase = '', tam = 28, ...opciones } = {}) {
  return L.marker([punto.lat, punto.lng], {
    icon: L.divIcon({
      className: 'mk-wrap',
      html: `<span class="mk ${clase}">${texto}</span>`,
      iconSize: [tam, tam],
      iconAnchor: [tam / 2, tam / 2],
      tooltipAnchor: [tam / 2, 0],
    }),
    ...opciones,
  });
}

export const marcadorAlmacen = (L) =>
  marcador(L, ALMACEN, { texto: icon('home'), clase: 'mk-almacen', tam: 32, zIndexOffset: 1000, keyboard: false })
    .bindTooltip(`<strong>${ALMACEN.nombre}</strong><br>${ALMACEN.direccion}`);

export function mapaNoDisponible(el) {
  el.innerHTML = `
    <div class="empty-box tall">${icon('map', 'lg')}
      <p><strong>No se pudo cargar el mapa</strong></p>
      <p class="muted small">Revisa la conexión a internet. Las distancias y los ETA se siguen calculando sin el mapa.</p>
    </div>`;
}
