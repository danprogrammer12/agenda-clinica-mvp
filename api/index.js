// Punto de entrada de la API en Vercel (función sin servidor). En local y en contenedores se usa server/src/index.js.
// Vercel reescribe /api/* hacia esta función (ver vercel.json) y Express resuelve la ruta con la URL original.
import { createApp } from '../server/src/app.js';

export default createApp();
