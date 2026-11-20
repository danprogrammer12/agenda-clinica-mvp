// Genera los iconos del navegador a partir de web/public/favicon.svg (el símbolo de Salutis: calendario azul + cruz verde + acentos).
// Uso (desde web/):  node scripts/generar-favicon.mjs
// Usa el Chrome o Edge instalados (E2E_BROWSER_CHANNEL para elegir), igual que las pruebas e2e. No descarga nada.
//
// Salidas en web/public/:
//   favicon-16x16.png, favicon-32x32.png, favicon-48x48.png   pestañas (baldosa blanca con borde)
//   favicon.ico                                              16 + 32 + 48 (compatibilidad y /favicon.ico en la raíz)
//   apple-touch-icon.png (180)                               iOS: el símbolo sobre blanco a sangre; iOS redondea las esquinas
//   icon-192.png, icon-512.png                               manifest (propósito «any»)
//   icon-maskable-512.png                                    manifest (propósito «maskable»: símbolo dentro de la zona segura del 60 %)
/* global Buffer, process, console */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const svg = fs.readFileSync(path.join(dir, 'favicon.svg'), 'utf8');
// Sin la baldosa (primer <rect> con rx="14"): para los iconos a sangre, que ya llevan su propio fondo.
const symbolOnly = svg.replace(/<rect x="1" y="1"[^>]*rx="14"[^>]*\/>/, '');
if (symbolOnly === svg) throw new Error('No encontré la baldosa en favicon.svg');

const channel = process.env.E2E_BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : 'chrome');
const browser = await chromium.launch({ channel });

async function render(markup, size, { background = null } = {}) {
  const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
  await page.setContent(`<!doctype html><style>html,body{margin:0;width:${size}px;height:${size}px;background:${background ?? 'transparent'};overflow:hidden}
    .w{width:${size}px;height:${size}px;display:grid;place-items:center}.w svg{display:block}</style><div class="w">${markup}</div>`);
  const buf = await page.screenshot({ omitBackground: background === null, clip: { x: 0, y: 0, width: size, height: size } });
  await page.close();
  return buf;
}
const sized = (markup, px) => markup.replace('<svg ', `<svg width="${px}" height="${px}" `);
const write = (name, buf) => { fs.writeFileSync(path.join(dir, name), buf); console.log(`${name.padEnd(24)} ${buf.length} bytes`); };

const tabs = {};
for (const n of [16, 32, 48]) { tabs[n] = await render(sized(svg, n), n); write(`favicon-${n}x${n}.png`, tabs[n]); }

// ICO con imágenes PNG incrustadas (formato admitido por todos los navegadores actuales).
const sizes = [16, 32, 48];
const header = Buffer.alloc(6); header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(sizes.length, 4);
let offset = 6 + 16 * sizes.length;
const entries = sizes.map((n) => {
  const e = Buffer.alloc(16);
  e.writeUInt8(n, 0); e.writeUInt8(n, 1); e.writeUInt8(0, 2); e.writeUInt8(0, 3);
  e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6); e.writeUInt32LE(tabs[n].length, 8); e.writeUInt32LE(offset, 12);
  offset += tabs[n].length;
  return e;
});
write('favicon.ico', Buffer.concat([header, ...entries, ...sizes.map((n) => tabs[n])]));

write('apple-touch-icon.png', await render(sized(symbolOnly, 150), 180, { background: '#ffffff' }));
write('icon-192.png', await render(sized(svg, 192), 192));
write('icon-512.png', await render(sized(svg, 512), 512));
write('icon-maskable-512.png', await render(sized(symbolOnly, 360), 512, { background: '#ffffff' }));
await browser.close();
