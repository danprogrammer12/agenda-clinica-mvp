/**
 * Paciente cuyo teléfono CONFIRMADO coincide con el del chat (últimos 10 dígitos). Con 0 o más de 1 coincidencia: ninguno.
 * Se recalcula cada vez que se necesita: `conversations.patient_id` no se usa como prueba de identidad porque no se limpia si
 * el personal corrige después el teléfono del paciente.
 */
export async function matchPatient(db, contact) {
  const { rows } = await db.query(
    `SELECT id, document_number FROM patients WHERE phone_verified_at IS NOT NULL
        AND right(regexp_replace(phone, '\\D', '', 'g'), 10) = right(regexp_replace($1, '\\D', '', 'g'), 10) LIMIT 2`,
    [contact],
  );
  return rows.length === 1 ? rows[0] : null;
}
