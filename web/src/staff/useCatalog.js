import { useEffect, useState } from 'react';
import { api } from '../api.js';

/** Servicios, sedes y profesionales habilitados (se cargan una vez y se comparten entre pantallas). */
const EMPTY = { services: [], sites: [], professionals: [], loaded: false };
let cache = null;
let pending = null;
const listeners = new Set();

function load() {
  pending ||= Promise.all([api('/catalog/services'), api('/catalog/sites'), api('/catalog/professionals')])
    .then(([services, sites, professionals]) => {
      cache = { services, sites, professionals, loaded: true };
      listeners.forEach((fn) => fn(cache));
    })
    .catch(() => {})
    .finally(() => { pending = null; });
}

/** Tras crear o editar servicios, sedes o profesionales, vuelve a cargar el catálogo. */
export function refreshCatalog() {
  cache = null;
  load();
}

export function useCatalog() {
  const [catalog, setCatalog] = useState(cache || EMPTY);
  useEffect(() => {
    listeners.add(setCatalog);
    if (!cache) load();
    else setCatalog(cache);
    return () => listeners.delete(setCatalog);
  }, []);
  return catalog;
}

/** Profesionales que prestan un servicio y/o atienden en una sede (ambos opcionales). */
export function professionalsFor(professionals, serviceId, siteId) {
  return professionals.filter((p) =>
    (!serviceId || p.serviceIds.includes(Number(serviceId))) && (!siteId || p.siteIds.includes(Number(siteId))));
}
