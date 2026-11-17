// Importar PRIMERO en los scripts administrativos (migraciones, rol de la aplicación, datos de demostración):
// hace que pool.js use la conexión del dueño (DATABASE_ADMIN_URL) en lugar de la de la API.
process.env.DB_ROLE = 'admin';
