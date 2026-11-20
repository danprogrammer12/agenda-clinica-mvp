#!/usr/bin/env node
// Publicación a producción CON COMPUERTA. Objetivo: que un cambio (sobre todo del frontend) nunca llegue a los usuarios sin haber
// comprobado antes, contra la versión nueva, que la API y la base de datos funcionan; y que, si algo falla, los usuarios sigan
// con la versión anterior sin enterarse.
//
//   npm run release -- --dry-run     revisa todo y muestra el plan, sin cambiar nada
//   npm run release                  publica (se detiene si hay migraciones pendientes)
//   npm run release -- --migrate     respalda y aplica las migraciones pendientes ANTES de publicar
//   npm run release -- --rollback    vuelve a la versión anterior (Vercel: «rollback»)
//   --allow-breaking                 permite migraciones no aditivas (borran/renombran): solo con decisión explícita
//   --e2e                            además corre las pruebas de interfaz (Playwright)
//   --skip-tests                     omite las pruebas del servidor (solo para probar este guion)
//   --smoke                          comprueba ahora mismo que producción responde bien (solo lectura)
//   --skip-git-check                 solo con --dry-run: permite el simulacro con cambios sin commitear
//
// Orden: 1) árbol de Git limpio y subido  2) qué cambió (front / back / base de datos)  3) calidad  4) migraciones (aditivas, con
// respaldo)  5) despliegue SIN activarlo (--skip-domain)  6) pruebas de humo contra esa versión  7) activación (promote)
// 8) verificación en el dominio real, con regreso automático si falla.
import { spawnSync } from 'node:child_process';

const args = new Set(process.argv.slice(2));
const OPT = {
  dry: args.has('--dry-run'), migrate: args.has('--migrate'), breaking: args.has('--allow-breaking'),
  rollback: args.has('--rollback'), e2e: args.has('--e2e'), skipTests: args.has('--skip-tests'),
  smoke: args.has('--smoke'), skipGit: args.has('--skip-git-check'),
};
const DOMAIN = 'https://agenda-clinica-mvp.vercel.app';
const REMOTE = 'danprogrammer12';
const TAG = 'produccion';

const run = (cmd, opts = {}) => {
  const r = spawnSync(cmd, { shell: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
  return { code: r.status ?? 1, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
};
const step = (n, title) => console.log(`\n── ${n}. ${title}`);
const ok = (m) => console.log(`  ✔ ${m}`);
const info = (m) => console.log(`  · ${m}`);
function fail(msg, hint) {
  console.error(`\n✖ ${msg}`);
  if (hint) console.error(`  ${hint}`);
  process.exit(1);
}


// Pruebas de humo: la misma lista contra una versión recién desplegada (protegida: vía «vercel curl») o contra el dominio real.
const CHECKS = [
  ['/api/health/ready', 200, (b) => JSON.parse(b).schema?.ok !== false, 'API y base de datos listas, esquema al nivel del código'],
  ['/api/public/config', 200, (b) => 'consentVersion' in JSON.parse(b), 'configuración pública'],
  ['/api/catalog/services', 200, (b) => Array.isArray(JSON.parse(b)), 'catálogo de servicios (consulta a la base)'],
  ['/api/catalog/sites', 200, (b) => Array.isArray(JSON.parse(b)), 'catálogo de sedes (consulta a la base)'],
  ['/api/auth/me', 401, () => true, 'sesión: sin cookie responde 401 (no 500)'],
  ['/', 200, (b) => b.includes('id="root"'), 'la página principal'],
];
async function runChecks(get) {
  let failed = 0;
  for (const [path, want, valid, label] of CHECKS) {
    let good = false;
    let r = { status: 0, body: '' };
    try { r = await get(path); good = r.status === want && valid(r.body); } catch { good = false; }
    if (good) ok(`${path} → ${r.status} · ${label}`); else { failed++; console.error(`  ✖ ${path} → ${r.status} (se esperaba ${want}) · ${label}`); }
  }
  return failed;
}
const viaDomain = async (path) => { const r = await fetch(DOMAIN + path); return { status: r.status, body: await r.text() }; };
const viaDeployment = (host) => async (path) => {
  const r = run(`npx vercel curl ${path} --deployment ${host} -- -s -i`);
  const text = r.out.replace(/\r/g, '');
  return { status: Number((text.match(/^HTTP\/\S+\s+(\d{3})/m) || [])[1] || 0), body: text.slice(text.indexOf('\n\n') + 2) };
};

if (OPT.smoke) {
  step('S', `Comprobación de producción (${DOMAIN})`);
  const f = await runChecks(viaDomain);
  if (f) fail(`Producción NO responde bien (${f} comprobaciones fallidas).`, 'Si acaba de publicar: npm run release -- --rollback');
  console.log('\n✔ Producción responde correctamente.');
  process.exit(0);
}

// ---------------------------------------------------------------------------------------------------------------- reversa
if (OPT.rollback) {
  step('R', 'Volver a la versión anterior');
  const r = run('npx vercel rollback --yes');
  console.log(r.out || r.err);
  process.exit(r.code);
}

console.log(`Publicación a producción${OPT.dry ? ' (SIMULACRO: no se cambia nada)' : ''}`);

// ---------------------------------------------------------------------------------------------------------------- 1. Git
step(1, 'Estado de Git');
if (OPT.skipGit && !OPT.dry) fail('--skip-git-check solo se permite con --dry-run.');
const branch = run('git rev-parse --abbrev-ref HEAD').out;
if (OPT.skipGit) info('Simulacro con --skip-git-check: no se exige árbol limpio ni subido.');
else if (branch !== 'main') fail(`Se publica desde «main» y está en «${branch}».`);
if (!OPT.skipGit && run('git status --porcelain').out) fail('Hay cambios sin commitear.', 'Commitee o descarte los cambios antes de publicar: producción debe corresponder a un commit.');
run(`git fetch ${REMOTE}`);
const head = run('git rev-parse HEAD').out;
if (!OPT.skipGit && head !== run(`git rev-parse ${REMOTE}/main`).out) fail(`El commit actual no está subido a ${REMOTE}/main.`, `Ejecute: git push ${REMOTE} main`);
if (!OPT.skipGit) ok(`main en ${head.slice(0, 7)}, limpio y subido a ${REMOTE}`);

// ---------------------------------------------------------------------------------------------------------------- 2. Alcance
step(2, 'Qué cambió desde la última publicación');
const hasTag = run(`git rev-parse -q --verify refs/tags/${TAG}`).code === 0;
const changed = hasTag ? run(`git diff --name-only ${TAG}..HEAD`).out.split('\n').filter(Boolean) : null;
const touches = (re) => changed === null || changed.some((f) => re.test(f));
const scope = {
  back: touches(/^(server\/(src|package(-lock)?\.json)|Dockerfile|vercel\.json)/),
  db: touches(/^server\/src\/db\/migrations\//),
  front: touches(/^web\//),
};
if (!hasTag) info('Es la primera publicación con compuerta: se trata como completa (no hay referencia anterior).');
else if (!changed.length) info('No hay cambios desde la última publicación.');
info(`Frontend: ${scope.front ? 'cambió' : 'sin cambios'} · Backend: ${scope.back ? 'CAMBIÓ' : 'sin cambios'} · Base de datos: ${scope.db ? 'CAMBIÓ (migraciones)' : 'sin cambios'}`);
if (hasTag && scope.front && !scope.back && !scope.db) ok('Publicación SOLO de frontend: el backend y la base de datos son idénticos a los de la versión actual.');

// ---------------------------------------------------------------------------------------------------------------- 3. Calidad
step(3, 'Calidad');
const build = run('npm --prefix web run build');
if (build.code !== 0) fail('El build del frontend falla.', build.err.split('\n').slice(-6).join('\n'));
ok('build del frontend');
if (scope.back && !OPT.skipTests) {
  info('Pruebas del servidor (unitarias + integración, base temporal)…');
  const t = run('npm test');
  if (t.code !== 0) fail('Fallan las pruebas del servidor.', t.out.split('\n').slice(-15).join('\n'));
  ok('pruebas del servidor');
} else info(scope.back ? 'Pruebas del servidor omitidas (--skip-tests).' : 'Backend sin cambios: no se repiten las pruebas del servidor.');
if (OPT.e2e) {
  const e = run('npm --prefix web run test:e2e');
  if (e.code !== 0) fail('Fallan las pruebas de interfaz.', e.out.split('\n').slice(-15).join('\n'));
  ok('pruebas de interfaz');
}

// ---------------------------------------------------------------------------------------------------------------- 4. Migraciones
step(4, 'Migraciones de la base de datos de producción');
const pend = run('node --env-file-if-exists=server/.env server/src/db/pending.js --json');
if (pend.code !== 0) fail('No pude consultar la base de datos de producción.', pend.err || pend.out);
let pending;
try {
  pending = JSON.parse(pend.out.split('\n').at(-1)).pending;
} catch {
  fail('Respuesta inesperada al consultar las migraciones.', pend.out);
}
if (!pending.length) ok('la base de datos está al día con el código');
else {
  for (const p of pending) info(`pendiente: ${p.name}${p.nonAdditive.length ? `  ⚠ NO ADITIVA (${p.nonAdditive.join(', ')})` : ''}`);
  const risky = pending.filter((p) => p.nonAdditive.length);
  if (risky.length && !OPT.breaking) {
    fail('Hay migraciones que borran o renombran algo.', 'Mientras se verifica la versión nueva, el código ACTUAL sigue atendiendo a los usuarios y podría fallar con ese cambio. Use expandir/contraer (docs/DESPLIEGUE.md) o confirme con --allow-breaking.');
  }
  if (!OPT.migrate) {
    fail('Hay migraciones pendientes: el código nuevo las necesita y la base de datos aún no las tiene.', 'Ejecute de nuevo con --migrate (respalda y migra antes de publicar).');
  }
  if (OPT.dry) info('Simulacro: se respaldaría la base y se aplicarían las migraciones.');
  else {
    const b = run('npm --prefix server run db:backup');
    if (b.code !== 0) fail('No se pudo respaldar la base de datos; no se migra sin respaldo.', b.err || b.out);
    ok(b.out.split('\n').at(-1));
    const m = run('npm --prefix server run db:migrate');
    if (m.code !== 0) fail('Falló la migración (no se publicó nada).', m.err || m.out);
    ok('migraciones aplicadas (el código actual sigue funcionando: son aditivas)');
  }
}

if (OPT.dry) {
  console.log('\nSimulacro terminado: todo lo anterior está en orden. No se desplegó nada.');
  process.exit(0);
}

// ---------------------------------------------------------------------------------------------------------------- 5. Despliegue sin activar
step(5, 'Despliegue de la versión nueva SIN activarla (los usuarios siguen en la anterior)');
const dep = run('npx vercel deploy --prod --skip-domain --yes');
const urls = [...(dep.out + '\n' + dep.err).matchAll(/https:\/\/(agenda-clinica-[a-z0-9]+-[a-z0-9-]+\.vercel\.app)/g)].map((m) => m[1]);
if (dep.code !== 0 || !urls.length) fail('Falló el despliegue.', (dep.err || dep.out).split('\n').slice(-10).join('\n'));
const host = urls.at(-1);
ok(`desplegada: ${host}`);

// ---------------------------------------------------------------------------------------------------------------- 6. Pruebas de humo
step(6, 'Pruebas de humo contra la versión nueva (antes de activarla)');
const failed = await runChecks(viaDeployment(host));
if (failed) fail(`La versión nueva NO pasó las pruebas de humo (${failed}). No se activó.`, `Los usuarios siguen con la versión anterior. Revise: npx vercel logs --deployment ${host}`);

// ---------------------------------------------------------------------------------------------------------------- 7. Activación
step(7, 'Activación');
const pr = run(`npx vercel promote ${host} --yes`);
if (pr.code !== 0) fail('No se pudo activar la versión nueva.', (pr.err || pr.out).split('\n').slice(-6).join('\n'));
ok('versión nueva activa en el dominio');

// ---------------------------------------------------------------------------------------------------------------- 8. Verificación final
step(8, 'Verificación en el dominio real');
let live = false;
for (let i = 0; i < 6 && !live; i++) {
  try {
    const res = await fetch(`${DOMAIN}/api/health/ready`);
    const body = await res.json();
    live = res.status === 200 && body.schema?.ok !== false;
  } catch { /* se reintenta */ }
  if (!live) await new Promise((r) => setTimeout(r, 4000));
}
if (!live) {
  console.error('  ✖ El dominio no responde bien tras la activación: se vuelve automáticamente a la versión anterior.');
  console.error(run('npx vercel rollback --yes').out);
  fail('Publicación revertida.');
}
ok(`${DOMAIN} responde y el esquema está al día`);
run(`git tag -f ${TAG} ${head}`);
ok(`etiqueta local «${TAG}» en ${head.slice(0, 7)} (referencia de la próxima publicación; no se sube a GitHub)`);
console.log('\n✔ Publicación completada. Para volver atrás: npm run release -- --rollback');
