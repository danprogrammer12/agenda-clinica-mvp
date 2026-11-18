# Salutis · prototipo ilustrativo

Prototipo web estático para explorar los flujos del portal del paciente y del panel administrativo de la Clínica Salud Divina de la Costa S.A.S.

## Abrir localmente

La interfaz no necesita instalar dependencias ni compilar:

1. Requiere Node.js 18 o superior.
2. En esta carpeta ejecuta `npm start`.
3. Abre `http://127.0.0.1:4173` en un navegador moderno.
4. También puedes abrir `index.html` directamente si prefieres.
5. Usa **Solicitar una cita** para recorrer datos ficticios → servicio → fecha y hora → revisión → confirmación.
6. Usa **Panel demo** para explorar dashboard, agenda, pacientes, solicitudes, detalle, reprogramación, notificaciones, reportes y guía visual.

`npm start` ejecuta un servidor estático mínimo de Node.js. No ejecutes `npm install`: no hay dependencias externas.

## Vistas incluidas

| Área | Vistas |
|---|---|
| Paciente | Inicio, datos, servicio, fecha y hora, revisión, confirmación, mis citas, detalle y notificaciones |
| Administración | Dashboard, agenda, pacientes, solicitudes, detalle de solicitud, detalle de paciente, reprogramación, notificaciones y reportes |
| Sistema visual | Guía de color, tipografía, acciones, estados y componentes |

Las rutas se gestionan con el hash del navegador. Las solicitudes creadas, sus estados y las notificaciones de ejemplo se guardan en `localStorage` dentro del navegador actual. El botón **Marcar confirmada**, el filtro de solicitudes, la selección de horarios, las vistas de agenda y la reprogramación solo actualizan esos datos locales.

## Alcance y datos

Este artefacto es exclusivamente una demostración visual. No se conecta a bases de datos, agendas, historias clínicas, APIs, sistemas institucionales ni servicios de mensajería. Los registros precargados y el contenido de muestra son ficticios. No introduzcas información real de pacientes.

El archivo `Salud Divina — Citas.original.html` conserva una copia sin modificar del material recibido. La carpeta contenedora también tenía otro proyecto React/Vite con backend y base de datos; no se copió ni se usa en este prototipo.
