// Ubicación de las sedes en el mapa de «Sedes y contacto» (Home.jsx). La imagen del mapa es PROPIA (web/public/brand/mapa-sede-<id>.png, generada con
// web/scripts/generar-mapa-sede.mjs a partir de estos mismos datos): el portal no carga scripts, mapas ni cookies de terceros.
// «Cómo llegar» solo abre Google Maps cuando la persona lo pulsa.
//
// IMPORTANTE: un punto equivocado manda a los pacientes al lugar equivocado. Si `confirmada` es false el mapa NO se muestra en producción;
// en desarrollo (npm run dev) sí se ve, para revisar el diseño. Para publicarlo: poner las coordenadas EXACTAS de la entrada de la sede (en Google
// Maps: clic derecho sobre el punto → copiar las coordenadas), `confirmada: true`, y regenerar la imagen con `node scripts/generar-mapa-sede.mjs`.
//
// La clave es el id de la sede en el catálogo (panel → Catálogo → Sedes).
export const SEDE_MAPA = {
  1: {
    confirmada: true,
    // Entrada de la clínica (Calle 45E # 20-173, Barranquilla). Coordenadas entregadas por el propietario desde Google Maps el 20-nov-2026.
    lat: 10.962185966091774,
    lon: -74.79457210745409,
    zoom: 18,
    imagen: '/brand/mapa-sede-1.png',
  },
};

export const ATRIBUCION_MAPA = { texto: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' };

/** Enlace de indicaciones en Google Maps (se abre en una pestaña nueva solo al pulsar). */
export const comoLlegarUrl = ({ lat, lon }) => `https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}`;
