// Crea el PRIMER administrador de una institución. No carga datos de demostración y NUNCA modifica usuarios existentes.
//
// Uso (interactivo, recomendado; la contraseña se pide oculta y dos veces):
//   npm run db:create-admin -- --institution=principal --username=admin.clinica --full-name="Nombre Apellido"
// Los datos no secretos también pueden venir de ADMIN_INSTITUTION, ADMIN_USERNAME y ADMIN_FULL_NAME.
//
// Automatización (sin terminal): la contraseña se lee de la entrada estándar, nunca de un argumento ni de una variable:
//   <comando que emite la clave> | npm run db:create-admin -- --password-stdin --yes --institution=... --username=... --full-name=...
//
// ADMIN_PASSWORD ya NO se usa: una variable de entorno queda visible para otros procesos y en volcados del entorno.
// Se conecta con DATABASE_ADMIN_URL (ver use-admin.js). Antes de escribir muestra el servidor de destino y pide confirmación.
import './use-admin.js';
import { pool } from './pool.js';
import { AdminCreationError, createInstitutionAdmin } from './admin-creation.js';

const FLAGS = ['password-stdin', 'yes'];
const VALUES = ['institution', 'username', 'full-name'];

function parseArgs(argv) {
  const out = { flags: new Set(), values: {} };
  for (const a of argv) {
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(a);
    const known = m && (m[2] === undefined ? FLAGS.includes(m[1]) : VALUES.includes(m[1]));
    // Nunca se repite el valor del argumento en el mensaje (podría ser una contraseña escrita por error).
    if (!known) throw new AdminCreationError('ARGUMENTO', `Argumento no permitido: ${a.split('=')[0]}. La contraseña no se acepta como argumento: use la entrada oculta o --password-stdin`);
    if (m[2] === undefined) out.flags.add(m[1]); else out.values[m[1]] = m[2];
  }
  return out;
}

/** Lee una línea de la terminal sin mostrarla (sin eco). Ctrl+C cancela. */
function promptHidden(label) {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    process.stdout.write(label);
    let value = '';
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    const finish = (fn, arg) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener('data', onData);
      process.stdout.write('\n');
      fn(arg);
    };
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') return finish(resolve, value);
        if (ch === '\u0003') return finish(reject, new AdminCreationError('CANCELADO', 'Cancelado'));
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
        else if (ch >= ' ') value += ch;
      }
    };
    stdin.on('data', onData);
  });
}

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8').replace(/[\r\n]+$/, '');
}

async function confirm(question) {
  process.stdout.write(question);
  return new Promise((resolve) => {
    process.stdin.setEncoding('utf8');
    process.stdin.once('data', (d) => { process.stdin.pause(); resolve(String(d).trim().toLowerCase()); });
  });
}

function targetHost() {
  const raw = process.env.DATABASE_ADMIN_URL || process.env.DATABASE_URL || '';
  try { return new URL(raw).host; } catch { return '(no se pudo determinar)'; }
}

async function main() {
  const { flags, values } = parseArgs(process.argv.slice(2));
  const institutionKey = values.institution ?? process.env.ADMIN_INSTITUTION ?? '';
  const username = values.username ?? process.env.ADMIN_USERNAME ?? '';
  const fullName = values['full-name'] ?? process.env.ADMIN_FULL_NAME ?? '';

  if (process.env.ADMIN_PASSWORD) {
    console.warn('Aviso: ADMIN_PASSWORD se ignora. Quítela del entorno; la contraseña se pide oculta o por --password-stdin.');
  }
  if (!institutionKey) throw new AdminCreationError('INSTITUCION_REQUERIDA', 'Debe indicar la institución: --institution=<clave>');

  console.log(`Destino: ${targetHost()} · institución: ${institutionKey} · usuario: ${username || '(sin indicar)'} · perfil: ADMINISTRADOR`);

  let password;
  if (flags.has('password-stdin')) {
    if (!flags.has('yes')) throw new AdminCreationError('CONFIRMACION', 'Con --password-stdin debe añadir --yes para confirmar el destino');
    password = await readStdin();
  } else {
    if (!process.stdin.isTTY) throw new AdminCreationError('SIN_TERMINAL', 'No hay terminal para pedir la contraseña oculta: use una terminal interactiva o --password-stdin');
    if (await confirm('¿Crear el administrador en ese destino? Escriba SI para continuar: ') !== 'si') throw new AdminCreationError('CANCELADO', 'Cancelado: no se creó nada');
    password = await promptHidden('Contraseña (no se muestra): ');
    const again = await promptHidden('Repita la contraseña: ');
    if (password !== again) throw new AdminCreationError('CLAVE_DISTINTA', 'Las contraseñas no coinciden');
  }

  const created = await createInstitutionAdmin(pool, { username, fullName, institutionKey, password });
  console.log(`✔ Administrador "${created.username}" creado en la institución "${created.institution}". Inicie sesión en /admisiones y active la verificación en dos pasos.`);
}

main()
  .catch((err) => {
    if (err instanceof AdminCreationError) {
      console.error(err.message);
    } else {
      // Un error inesperado puede traer datos de conexión: solo se informa su código.
      console.error(`Error inesperado${err?.code ? ` (${err.code})` : ''}. No se creó nada.`);
    }
    process.exitCode = 1;
  })
  .finally(() => pool.end());
