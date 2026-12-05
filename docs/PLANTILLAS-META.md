# Plantillas de WhatsApp para enviar a Meta

Categoría **Utility**, idioma **es**. Textos tomados de la migración 008; si se cambiaron en Comunicaciones, mandan los del panel.
Textos sin aprobación jurídica. Tras la aprobación de Meta, registrar el nombre en Comunicaciones y marcarla como aprobada.
`cita_confirmada` ya se envió el 2026-12-04: revisar su estado antes de crearla otra vez.
Meta puede rechazar un texto que termine en variable; en ese caso agregar una frase final aquí y en el panel.

## solicitud_recibida

```
Clínica Salud Divina: recibimos su solicitud {{1}}. Está pendiente de revisión; todavía no es una cita confirmada.
```
Variables: {{1}} código (ejemplo: SOL-000123)

## informacion_solicitada

```
Clínica Salud Divina: necesitamos información adicional para su solicitud {{1}}. Consulte el estado en el portal.
```
Variables: {{1}} código (ejemplo: SOL-000123)

## cita_confirmada

```
Clínica Salud Divina: su cita {{1}} quedó confirmada para el {{2}} a las {{3}} en {{4}}.
```
Variables: {{1}} código (ejemplo: SOL-000123); {{2}} fecha (ejemplo: lun 14 dic 2026); {{3}} hora (ejemplo: 8:00 a. m.); {{4}} sede (ejemplo: Clínica Salud Divina)

## cita_reprogramada

```
Clínica Salud Divina: el horario de {{1}} cambió a {{2}} a las {{3}} en {{4}}. La Clínica confirmará el nuevo horario si hace falta.
```
Variables: {{1}} código (ejemplo: SOL-000123); {{2}} fecha (ejemplo: lun 14 dic 2026); {{3}} hora (ejemplo: 8:00 a. m.); {{4}} sede (ejemplo: Clínica Salud Divina)

## cita_cancelada

```
Clínica Salud Divina: la cita {{1}} fue cancelada. Para solicitar otra, ingrese al portal.
```
Variables: {{1}} código (ejemplo: SOL-000123)

## solicitud_rechazada

```
Clínica Salud Divina: no fue posible atender la solicitud {{1}}. Puede pedir otro horario en el portal.
```
Variables: {{1}} código (ejemplo: SOL-000123)

## recordatorio

```
Clínica Salud Divina: le recordamos su cita {{1}} el {{2}} a las {{3}} en {{4}}.
```
Variables: {{1}} código (ejemplo: SOL-000123); {{2}} fecha (ejemplo: lun 14 dic 2026); {{3}} hora (ejemplo: 8:00 a. m.); {{4}} sede (ejemplo: Clínica Salud Divina)
