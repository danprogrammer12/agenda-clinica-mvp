# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Pacientes** de la Clínica Salud Divina de la Costa S.A.S. (consulta externa odontológica). Entran desde el teléfono o el computador, a veces con poca práctica digital, para pedir una cita, consultar su estado o cambiarla con su enlace privado. Su tarea: pedir la cita sin llamar y saber con claridad si quedó confirmada.
- **Personal de Admisiones, coordinación y administración.** Trabajan todo el día en el panel: revisan solicitudes, confirman o reprograman, atienden conversaciones de WhatsApp, registran la cita en SaludSystem12.
- Ambas audiencias tienen la misma prioridad para el rediseño (confirmado por el usuario, 2026-11-18).

## Product Purpose

SALUTIS es el portal institucional de citas de la clínica. El paciente **solicita** su cita en línea y el personal la **confirma**; el éxito es que menos solicitudes se pierdan por teléfono y que cada paciente sepa en qué estado está su cita. Prototipo técnico con datos ficticios, listo para un piloto controlado.

## Positioning

Solicitud con confirmación humana: el portal no promete un horario hasta que una persona lo confirma. WhatsApp y el asistente de IA ayudan a conversar sin reemplazar a las personas, y SaludSystem12 sigue siendo el sistema institucional de la clínica (confirmado por el usuario, 2026-11-18).

## Operating Context

- Hoy: registro manual asistido en SaludSystem12 (el personal digita la cita y deja constancia en el portal).
- Pacientes sin verificación del teléfono hasta que exista un proveedor de WhatsApp o SMS.
- Datos ficticios; el sitio de staging es público (https://agenda-clinica-mvp.vercel.app) con aviso de demostración.

## Capabilities and Constraints

- Portal del paciente: agendar en 4 pasos, consultar estado, enlace privado para reprogramar o cancelar (mínimo 2 h de anticipación), avisos de privacidad y términos.
- Panel: solicitudes, calendario, pacientes, comunicaciones, bandeja de conversaciones de WhatsApp, catálogo (servicios, sedes, profesionales, horarios), usuarios y permisos.
- Roles: Administrador, Coordinador, Admisionista (recepción), Profesional, Consulta.
- Restricciones técnicas: React + Vite en `web/`, las clases CSS existentes y las pruebas e2e (Playwright, escritorio y móvil Pixel 7) no deben romperse; `styles.css` es la hoja principal.
- Sin definir todavía (decisión de la clínica): catálogo real de servicios, sedes y profesionales; textos finales de privacidad y autorización; tipografía institucional.

## Brand Commitments

- Nombre: Clínica Salud Divina de la Costa S.A.S.; producto: SALUTIS.
- Logo oficial confirmado: `web/public/brand/logo.png` (2026-11-17).
- Paleta del logo: azul oscuro `#04236B` (predomina), verde `#0A8F1C`, naranja `#F77B04` solo para avisos.
- Idioma: español de Colombia; tono institucional claro, sin jerga técnica hacia el paciente.

## Evidence on Hand

- Solo el logo oficial. No hay fotografías de la clínica ni del equipo, ni testimonios, ni cifras de uso: no se inventan ni se usan imágenes de banco (confirmado por el usuario, 2026-11-18).
- Datos del portal ficticios, marcados «(ejemplo)» o «Demo».

## Product Principles

1. **Honestidad ante todo:** el portal nunca afirma lo que no está confirmado ni simula integraciones que no existen.
2. **Una persona decide:** el diseño deja claro cuándo algo es una solicitud y cuándo una cita confirmada.
3. **Claro para quien tiene poca práctica digital**, en teléfono y con una sola mano.
4. **Rápido de operar para quien lo usa ocho horas al día** (el panel prioriza escaneo y constancia sobre vistosidad).
5. **Datos personales con respeto:** se pide lo mínimo y se explica para qué.

## Accessibility & Inclusion

- Contraste WCAG AA como mínimo, tipografía legible (hoy Atkinson Hyperlegible), objetivos táctiles amplios, uso con teclado y lectores de pantalla.
- Público de edades y destrezas digitales muy variadas.
