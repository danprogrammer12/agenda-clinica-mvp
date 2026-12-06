-- D38: el formulario público y el asistente ofrecen citas solo desde una fecha mínima (la agenda real está llena antes).
-- El personal no se ve afectado. Para cambiarla: UPDATE settings SET value = '{"minDate":"AAAA-MM-DD"}' WHERE key = 'booking_window';
INSERT INTO settings (key, value) VALUES ('booking_window', '{"minDate":"2027-05-01"}')
ON CONFLICT (key) DO NOTHING;
