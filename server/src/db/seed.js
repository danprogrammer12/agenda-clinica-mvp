// DATOS DE DEMOSTRACIÓN 100% FICTICIOS — solo para desarrollo y demostraciones internas.
// Borra el contenido operativo y lo vuelve a cargar. NO se ejecuta en producción.
// Los nombres llevan la marca "(ejemplo)" o "Demo": NO son el catálogo real de la Clínica.
// Los roles y permisos NO se tocan aquí: los define la migración 003.
// Uso: npm run db:seed   (o npm run db:reset para recrear tablas + cargar)
import './use-admin.js';
import bcrypt from 'bcryptjs';
import { pool } from './pool.js';
import { addDays, isoWeekday, localDate, minutesToTime, timeToMinutes, toInstant } from '../lib/time.js';

if (process.env.NODE_ENV === 'production') {
  console.error('Los datos de demostración no se cargan en producción.');
  process.exit(1);
}

// Generador pseudoaleatorio determinístico: mismo resultado en cada ejecución.
let s = 20261116;
const rand = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const between = (a, b) => a + Math.floor(rand() * (b - a + 1));

export const DEV_USERS = [
  { username: 'admin01', fullName: 'Administrador Demo', role: 'ADMINISTRADOR', password: 'Admin01*Demo' },
  { username: 'coord01', fullName: 'Coordinador Demo', role: 'COORDINADOR', password: 'Coord01*Demo' },
  { username: 'admision01', fullName: 'Recepción Demo Uno', role: 'ADMISIONISTA', password: 'Admision01*Demo' },
  { username: 'admision02', fullName: 'Recepción Demo Dos', role: 'ADMISIONISTA', password: 'Admision02*Demo' },
  { username: 'prof01', fullName: 'Profesional Demo Uno', role: 'PROFESIONAL', password: 'Prof01*Demo', professional: 0 },
  { username: 'consulta01', fullName: 'Consulta Demo', role: 'CONSULTA', password: 'Consulta01*Demo' },
];

const SITE = {
  code: 'SEDE-DEMO', name: 'Sede de demostración', address: 'Dirección de ejemplo', city: 'Ciudad de ejemplo',
  phone: '6050000000', email: 'sede.demo@ejemplo.test',
  hours: [1, 2, 3, 4, 5].map((d) => [d, '07:00', '18:00']).concat([[6, '08:00', '12:00']]),
};

const SERVICES = [
  { code: 'DEMO-VAL', name: 'Valoración odontológica (ejemplo)', slot: 30, description: 'Servicio de ejemplo para demostrar el portal. No corresponde al catálogo definitivo.' },
  { code: 'DEMO-HIG', name: 'Higiene oral (ejemplo)', slot: 40, description: 'Servicio de ejemplo para demostrar el portal. No corresponde al catálogo definitivo.' },
  { code: 'DEMO-CTL', name: 'Control odontológico (ejemplo)', slot: 20, description: 'Servicio de ejemplo para demostrar el portal. No corresponde al catálogo definitivo.' },
];

// weekday ISO: 1 = lunes. Bloques [día, inicio, fin].
const weekdays = (start, end, days = [1, 2, 3, 4, 5]) => days.map((d) => [d, start, end]);
const PROFESSIONALS = [
  { name: 'Profesional Demo Uno', services: ['DEMO-VAL', 'DEMO-CTL'], blocks: weekdays('07:00', '12:00') },
  { name: 'Profesional Demo Dos', services: ['DEMO-VAL', 'DEMO-HIG'], blocks: [...weekdays('14:00', '18:00'), [6, '08:00', '12:00']] },
  { name: 'Profesional Demo Tres', services: ['DEMO-HIG', 'DEMO-CTL'], blocks: weekdays('08:00', '12:00', [1, 3, 5]) },
];

const FIRST = ['Ana', 'Luis', 'María', 'Jorge', 'Paula', 'Diego', 'Lucía', 'Pedro', 'Carmen', 'Óscar',
  'Rosa', 'Felipe', 'Diana', 'Sergio', 'Marta', 'Iván', 'Clara', 'Hugo', 'Elsa', 'Raúl'];
const LAST = ['Prueba', 'Ejemplo', 'Ficticio', 'Simulado', 'Muestra'];

const PATIENTS = FIRST.map((first, i) => ({
  documentType: i === 3 ? 'TI' : i === 11 ? 'CE' : 'CC',
  documentNumber: String(99000001 + i),                              // rango ficticio
  firstNames: first,
  lastNames: `${LAST[i % LAST.length]} Demo`,
  phone: `300000${String(i + 1).padStart(4, '0')}`,                   // teléfono ficticio
  email: `paciente${String(i + 1).padStart(2, '0')}@ejemplo.test`,    // dominio reservado .test
}));

const STATUS_PATHS = {
  PENDIENTE: ['CREAR'],
  EN_GESTION: ['CREAR', 'TOMAR'],
  CONFIRMADA: ['CREAR', 'CONFIRMAR'],
  REPROGRAMADA: ['CREAR', 'CONFIRMAR', 'REPROGRAMAR'],
  ATENDIDA: ['CREAR', 'CONFIRMAR', 'ATENDER'],
  RECHAZADA: ['CREAR', 'RECHAZAR'],
  CANCELADA: ['CREAR', 'CONFIRMAR', 'CANCELAR'],
};
const TO_STATUS = {
  CREAR: 'PENDIENTE', TOMAR: 'EN_GESTION', CONFIRMAR: 'CONFIRMADA', REPROGRAMAR: 'REPROGRAMADA',
  ATENDER: 'ATENDIDA', RECHAZAR: 'RECHAZADA', CANCELAR: 'CANCELADA',
};
const EVENT = {
  CREAR: 'SOLICITUD_RECIBIDA', CONFIRMAR: 'CITA_CONFIRMADA', REPROGRAMAR: 'CITA_REPROGRAMADA',
  CANCELAR: 'CITA_CANCELADA', RECHAZAR: 'SOLICITUD_RECHAZADA',
};

function statusFor(dayOffset) {
  if (dayOffset < 0) return pick(['ATENDIDA', 'ATENDIDA', 'ATENDIDA', 'CANCELADA']);
  return pick(['PENDIENTE', 'PENDIENTE', 'PENDIENTE', 'EN_GESTION', 'CONFIRMADA', 'CONFIRMADA', 'REPROGRAMADA', 'RECHAZADA', 'CANCELADA']);
}

async function main() {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query(`TRUNCATE consent_records, phone_verifications, agenda_exceptions, appointment_access_links, communication_events, communications, audit_logs,
                    appointment_status_history, appointments, patients, schedules, professional_services, professional_sites,
                    professionals, specialties, site_hours, sites, users RESTART IDENTITY CASCADE`);
    await db.query('ALTER SEQUENCE appointment_code_seq RESTART WITH 1');

    // Sede
    const { rows: siteRows } = await db.query(
      'INSERT INTO sites (code, name, address, city, phone, email) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
      [SITE.code, SITE.name, SITE.address, SITE.city, SITE.phone, SITE.email],
    );
    const siteId = siteRows[0].id;
    for (const [weekday, open, close] of SITE.hours) {
      await db.query('INSERT INTO site_hours (site_id, weekday, open_time, close_time) VALUES ($1,$2,$3,$4)', [siteId, weekday, open, close]);
    }

    // Servicios
    const services = {};
    for (const sv of SERVICES) {
      const { rows } = await db.query(
        'INSERT INTO specialties (code, name, description, slot_minutes) VALUES ($1,$2,$3,$4) RETURNING id',
        [sv.code, sv.name, sv.description, sv.slot],
      );
      services[sv.code] = { id: rows[0].id, slot: sv.slot };
    }

    // Profesionales, asociaciones y horarios
    const profs = [];
    for (const p of PROFESSIONALS) {
      const { rows } = await db.query('INSERT INTO professionals (full_name) VALUES ($1) RETURNING id', [p.name]);
      const id = rows[0].id;
      await db.query('INSERT INTO professional_sites (professional_id, site_id) VALUES ($1,$2)', [id, siteId]);
      for (const code of p.services) {
        await db.query('INSERT INTO professional_services (professional_id, specialty_id) VALUES ($1,$2)', [id, services[code].id]);
      }
      for (const [weekday, start, end] of p.blocks) {
        await db.query(
          'INSERT INTO schedules (professional_id, site_id, weekday, start_time, end_time) VALUES ($1,$2,$3,$4,$5)',
          [id, siteId, weekday, start, end],
        );
      }
      profs.push({ ...p, id });
    }

    // Usuarios de desarrollo (uno por rol)
    const userIds = {};
    for (const u of DEV_USERS) {
      const { rows } = await db.query(
        `INSERT INTO users (username, full_name, password_hash, role_id, professional_id)
         VALUES ($1,$2,$3,(SELECT id FROM roles WHERE code = $4),$5) RETURNING id`,
        [u.username, u.fullName, await bcrypt.hash(u.password, 12), u.role, u.professional === undefined ? null : profs[u.professional].id],
      );
      userIds[u.username] = rows[0].id;
      // RBAC: sin asignación de alcance no hay acceso operativo. El profesional queda en su agenda; los demás, en toda la institución.
      if (u.professional === undefined) {
        await db.query("INSERT INTO user_scopes (user_id, scope_type) VALUES ($1, 'INSTITUCION')", [rows[0].id]);
      } else {
        await db.query("INSERT INTO user_scopes (user_id, scope_type, professional_id) VALUES ($1, 'AGENDA', $2)", [rows[0].id, profs[u.professional].id]);
      }
      // El administrador de demostración conserva la operación con un perfil Coordinador ADICIONAL (como los administradores
      // existentes tras la migración 016). Con solo «Administrador institucional» no ve solicitudes ni pacientes.
      if (u.role === 'ADMINISTRADOR') {
        await db.query("INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE code = 'COORDINADOR'", [rows[0].id]);
      }
    }
    const staff = [userIds.admision01, userIds.admision02];
    // El TRUNCATE de usuarios también quitó al usuario de sistema del agente (migración 007): se vuelve a crear, inactivo.
    await db.query(`INSERT INTO users (username, full_name, password_hash, role_id, active)
      SELECT 'agente_whatsapp', 'Agente de WhatsApp (sistema)', '!sin-acceso', id, FALSE FROM roles WHERE code = 'AGENTE'
      ON CONFLICT (username) DO NOTHING`);

    // Pacientes
    const patients = [];
    for (const p of PATIENTS) {
      const { rows } = await db.query(
        `INSERT INTO patients (document_type, document_number, full_name, first_names, last_names, phone, email,
                               data_consent_at, consent_version, phone_verified_at, phone_verification_method, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7, now() - interval '20 days', 'demo', now() - interval '20 days', 'PERSONAL',
                 now() - interval '20 days') RETURNING id`,
        [p.documentType, p.documentNumber, `${p.firstNames} ${p.lastNames}`, p.firstNames, p.lastNames, p.phone, p.email],
      );
      patients.push({ ...p, id: rows[0].id });
      // Datos ficticios: autorización verbal registrada por el personal al crear el paciente.
      await db.query(
        `INSERT INTO consent_records (patient_id, consent_type, granted, text_version, channel, created_at)
         VALUES ($1,'TRATAMIENTO_DATOS',TRUE,'demo','ADMISIONES', now() - interval '20 days'),
                ($1,'CONTACTO_NOTIFICACIONES',TRUE,'demo','ADMISIONES', now() - interval '20 days')`,
        [rows[0].id],
      );
    }

    // Solicitudes en distintos estados, desde hace 5 días hasta dentro de 14 días.
    const today = localDate();
    const now = Date.now();
    const busy = []; // { profId, start, end } para no solapar
    const randomSlot = (prof, date, slot) => {
      const blocks = prof.blocks.filter(([wd]) => wd === isoWeekday(date));
      if (!blocks.length) return null;
      const [, startT, endT] = pick(blocks);
      const n = Math.floor((timeToMinutes(endT) - timeToMinutes(startT)) / slot);
      const start = toInstant(date, minutesToTime(timeToMinutes(startT) + between(0, n - 1) * slot)).getTime();
      const end = start + slot * 60_000;
      if (busy.some((b) => b.profId === prof.id && b.start < end && start < b.end)) return null;
      busy.push({ profId: prof.id, start, end });
      return { start: new Date(start), end: new Date(end) };
    };

    let created = 0;
    let guard = 0;
    while (created < 40 && guard++ < 2000) {
      const dayOffset = between(-5, 14);
      const date = addDays(today, dayOffset);
      const prof = pick(profs);
      const service = services[pick(prof.services)];
      const slot = randomSlot(prof, date, service.slot);
      if (!slot) continue;
      let status = statusFor(dayOffset);
      if (slot.start.getTime() <= now && !['ATENDIDA', 'CANCELADA', 'RECHAZADA'].includes(status)) status = 'ATENDIDA';
      if (slot.start.getTime() > now && status === 'ATENDIDA') status = 'CONFIRMADA';
      const patient = patients[created % patients.length];
      const responsible = pick(staff);

      // Línea de tiempo: recibida 1-6 días antes de la cita (y siempre en el pasado).
      let t = Math.min(slot.start.getTime() - between(1, 6) * 86_400_000, now - between(2, 30) * 3_600_000);
      const steps = STATUS_PATHS[status].map((action) => {
        if (action !== 'CREAR') t += between(10, 90) * 60_000;
        return { action, at: new Date(Math.min(action === 'ATENDER' ? slot.end.getTime() + 600_000 : t, now - 60_000)) };
      });
      const closeReason = { RECHAZADA: 'Motivo de ejemplo (dato ficticio)', CANCELADA: 'El paciente informó que no puede asistir (dato ficticio)' }[status] ?? null;

      // Una de cada tres llega por el portal sin verificar el teléfono; las demás las registró el personal.
      const fromPortal = created % 3 === 0;
      const { rows } = await db.query(
        `INSERT INTO appointments (patient_id, specialty_id, professional_id, site_id, start_at, end_at, status, channel,
           assigned_to, cancel_reason, contact_name, contact_phone, contact_email, created_at, updated_at,
           verification, declared_consent_version)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING id, code`,
        [patient.id, service.id, prof.id, siteId, slot.start, slot.end, status, fromPortal ? 'PORTAL' : 'ADMISIONES',
          status === 'PENDIENTE' ? null : responsible,
          closeReason, `${patient.firstNames} ${patient.lastNames}`, patient.phone, patient.email, steps[0].at, steps.at(-1).at,
          fromPortal ? 'SIN_VERIFICAR' : 'PERSONAL', fromPortal ? 'demo' : null],
      );
      const appt = rows[0];
      let from = null;
      for (const step of steps) {
        const to = TO_STATUS[step.action];
        const reprog = step.action === 'REPROGRAMAR';
        await db.query(
          `INSERT INTO appointment_status_history
             (appointment_id, action, from_status, to_status, changed_by, note, previous_start_at, new_start_at, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [appt.id, step.action, from, to, step.action === 'CREAR' && fromPortal ? null : responsible,
            step.action === 'CREAR' ? (fromPortal ? 'Solicitud enviada por el paciente desde el portal' : 'Cita creada por el personal (llamada del paciente; dato ficticio)') : (['RECHAZAR', 'CANCELAR'].includes(step.action) ? closeReason : null),
            reprog ? new Date(slot.start.getTime() - 86_400_000) : null, reprog ? slot.start : null, step.at],
        );
        if (EVENT[step.action]) {
          // Datos ficticios: sin canal configurado, los mensajes de demostración quedan SIN_CANAL (no se envía nada).
          await db.query(
            `INSERT INTO communications (channel, kind, event_type, patient_id, appointment_id, recipient, body, status,
                                         max_attempts, last_error, idempotency_key, created_at)
             VALUES ('WHATSAPP','AUTOMATICA',$1,$2,$3,$4,$5,'SIN_CANAL',5,'El canal no está configurado: no se envió ningún mensaje',$6,$7)`,
            [EVENT[step.action], patient.id, appt.id, `+57${patient.phone}`, `(${EVENT[step.action]}) ${appt.code}`, `demo:${appt.id}:${step.action}`, step.at],
          );
        }
        from = to;
      }
      created++;
    }

    await db.query(
      `INSERT INTO audit_logs (action, module, result, detail) VALUES ('CARGA_DATOS_DEMOSTRACION', 'sistema', 'EXITO', $1)`,
      [JSON.stringify({ solicitudes: created, pacientes: PATIENTS.length, profesionales: PROFESSIONALS.length })],
    );
    await db.query('COMMIT');

    console.log(`✔ Datos de demostración cargados: 1 sede, ${SERVICES.length} servicios, ${PROFESSIONALS.length} profesionales, `
      + `${PATIENTS.length} pacientes, ${created} solicitudes.`);
    console.log('\nUsuarios de desarrollo (solo demostración; active DEMO_MODE=true para mostrar el aviso en el portal):');
    for (const u of DEV_USERS) console.log(`  ${u.role.padEnd(14)} ${u.username.padEnd(12)} ${u.password}`);
  } catch (err) {
    await db.query('ROLLBACK');
    console.error('Error cargando datos:', err.message);
    process.exitCode = 1;
  } finally {
    db.release();
    await pool.end();
  }
}

main();
