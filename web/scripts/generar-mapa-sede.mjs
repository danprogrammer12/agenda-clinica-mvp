/* global Buffer, process, console, setTimeout, fetch, document, Image, Path2D */
// Genera la imagen del mapa de una sede (web/public/brand/mapa-sede-<id>.png) con los datos de web/src/patient/sedeMapa.js.
// Uso (desde web/):  node scripts/generar-mapa-sede.mjs [idSede]      (por omisión, todas las sedes de sedeMapa.js)
//
// Descarga una sola vez las teselas de OpenStreetMap necesarias (unas 24, con pausa entre cada una y un User-Agent identificado, como pide la
// política de uso de teselas), las une en una imagen, dibuja el marcador de Salutis y la atribución «© OpenStreetMap contributors» (obligatoria,
// licencia ODbL). El resultado es una imagen propia: el portal no consulta a OpenStreetMap cuando alguien visita la página.
// Usa el Chrome o Edge instalados para componer la imagen (E2E_BROWSER_CHANNEL para elegir).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';

const webDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { SEDE_MAPA, ATRIBUCION_MAPA } = await import(pathToFileURL(path.join(webDir, 'src/patient/sedeMapa.js')).href);
const ids = process.argv[2] ? [process.argv[2]] : Object.keys(SEDE_MAPA);
const W = 1200; const H = 520; const TILE = 256;
const cache = path.join(os.tmpdir(), 'salutis-osm-tiles'); fs.mkdirSync(cache, { recursive: true });

const worldPx = (lat, lon, z) => {
  const n = 2 ** z * TILE; const rad = (lat * Math.PI) / 180;
  return { x: ((lon + 180) / 360) * n, y: ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n };
};

async function tile(z, x, y) {
  const file = path.join(cache, `${z}-${x}-${y}.png`);
  if (fs.existsSync(file)) return fs.readFileSync(file);
  await new Promise((r) => setTimeout(r, 600));                         // ≤ 2 solicitudes por segundo
  const res = await fetch(`https://tile.openstreetmap.org/${z}/${x}/${y}.png`, { headers: { 'User-Agent': 'Salutis-portal-generador-de-mapa/1.0 (imagen estatica, descarga unica)' } });
  if (!res.ok) throw new Error(`Tesela ${z}/${x}/${y}: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer()); fs.writeFileSync(file, buf); return buf;
}

const browser = await chromium.launch({ channel: process.env.E2E_BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : 'chrome') });
for (const id of ids) {
  const cfg = SEDE_MAPA[id]; if (!cfg) throw new Error(`La sede ${id} no está en sedeMapa.js`);
  const c = worldPx(cfg.lat, cfg.lon, cfg.zoom);
  const x0 = c.x - W / 2; const y0 = c.y - H / 2;
  const tiles = [];
  for (let ty = Math.floor(y0 / TILE); ty <= Math.floor((y0 + H) / TILE); ty++) {
    for (let tx = Math.floor(x0 / TILE); tx <= Math.floor((x0 + W) / TILE); tx++) {
      tiles.push({ dx: Math.round(tx * TILE - x0), dy: Math.round(ty * TILE - y0), data: (await tile(cfg.zoom, tx, ty)).toString('base64') });
    }
  }
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  await page.setContent('<canvas id="c"></canvas>');
  const dataUrl = await page.evaluate(async ({ tiles: ts, W: w, H: h, attribution }) => {
    const cv = document.getElementById('c'); cv.width = w; cv.height = h; const g = cv.getContext('2d');
    g.fillStyle = '#e8ecef'; g.fillRect(0, 0, w, h);
    for (const t of ts) { const im = new Image(); im.src = `data:image/png;base64,${t.data}`; await im.decode(); g.drawImage(im, t.dx, t.dy); }
    // Marcador de Salutis: gota verde con cruz blanca, sombra suave y filete blanco.
    const cx = w / 2; const cy = h / 2;
    g.save(); g.translate(cx, cy);
    g.fillStyle = 'rgba(1,33,108,.22)'; g.beginPath(); g.ellipse(0, 3, 15, 5, 0, 0, Math.PI * 2); g.fill();
    const pin = new Path2D('M0 0 C-20 -22 -26 -34 -26 -46 C-26 -61 -14 -72 0 -72 C14 -72 26 -61 26 -46 C26 -34 20 -22 0 0Z');
    g.lineWidth = 5; g.strokeStyle = '#fff'; g.stroke(pin); g.fillStyle = '#069507'; g.fill(pin);
    g.fillStyle = '#fff'; g.beginPath(); g.arc(0, -46, 15, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#069507'; g.fillRect(-3.5, -57, 7, 22); g.fillRect(-11, -49.5, 22, 7);
    g.restore();
    // Atribución obligatoria (ODbL)
    g.font = '600 15px system-ui, sans-serif'; const tw = g.measureText(attribution).width;
    g.fillStyle = 'rgba(255,255,255,.85)'; g.fillRect(w - tw - 22, h - 28, tw + 22, 28);
    g.fillStyle = '#1b2a41'; g.fillText(attribution, w - tw - 11, h - 9);
    return cv.toDataURL('image/png');
  }, { tiles, W, H, attribution: ATRIBUCION_MAPA.texto });
  await page.close();
  const out = path.join(webDir, 'public', cfg.imagen.replace(/^\//, ''));
  fs.writeFileSync(out, Buffer.from(dataUrl.split(',')[1], 'base64'));
  console.log(`${path.relative(webDir, out)}  ${W}×${H}  zoom ${cfg.zoom}  (${tiles.length} teselas)  ${cfg.confirmada ? 'ubicación confirmada' : '⚠ UBICACIÓN PROVISIONAL'}`);
}
await browser.close();
