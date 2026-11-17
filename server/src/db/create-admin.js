// Crea (o reactiva) el primer usuario administrador. No carga ningún dato de demostración.
// Uso:  ADMIN_USERNAME=... ADMIN_FULL_NAME="..." ADMIN_PASSWORD=... npm run db:create-admin
// La contraseña se lee de la variable de entorno para que no quede en el historial de comandos
// de quien la digita; defínala en la sesión y bórrela después.
import './use-admin.js';
import bcrypt from 'bcryptjs';
import { pool } from './pool.js';

async function main() {
  const username = (process.env.ADMIN_USERNAME || '').trim().toLowerCase();
  const fullName = (process.env.ADMIN_FULL_NAME || '').trim();
  const password = process.env.ADMIN_PASSWORD || '';

  if (!/^[a-z0-9._-]{3,40}$/.test(username)) throw new Error('ADMIN_USERNAME: 3-40 caracteres a-z, 0-9, . _ -');
  if (fullName.length < 3) throw new Error('ADMIN_FULL_NAME es obligatorio');
  if (password.length < 12 || password.length > 72 || !/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/\d/.test(password)) {
    throw new Error('ADMIN_PASSWORD: entre 12 y 72 caracteres, con mayúsculas, minúsculas y números');
  }

  const { rows: role } = await pool.query("SELECT id FROM roles WHERE code = 'ADMINISTRADOR'");
  if (!role[0]) throw new Error('No existen los roles: ejecute primero npm run db:migrate');

  const hash = await bcrypt.hash(password, 12);
  await pool.query(
    `INSERT INTO users (username, full_name, password_hash, role_id) VALUES ($1,$2,$3,$4)
     ON CONFLICT (username) DO UPDATE
       SET full_name = EXCLUDED.full_name, password_hash = EXCLUDED.password_hash, role_id = EXCLUDED.role_id, active = TRUE`,
    [username, fullName, hash, role[0].id],
  );
  await pool.query(
    `INSERT INTO audit_logs (username, action, module, entity, entity_id, result)
     VALUES ($1, 'CREAR_ADMINISTRADOR_INICIAL', 'sistema', 'user', $1, 'EXITO')`,
    [username],
  );
  console.log(`✔ Administrador "${username}" listo. Inicie sesión en /admisiones.`);
}

main()
  .catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
