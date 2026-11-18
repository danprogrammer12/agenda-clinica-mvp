# Salutis · prototipo ilustrativo

Prototipo web estático para explorar los flujos del portal del paciente y del panel administrativo de la Clínica Salud Divina de la Costa S.A.S.

## Abrir localmente

La interfaz no necesita instalar dependencias ni compilar:

1. Requiere Node.js 18 o superior.
2. En esta carpeta ejecuta `npm start`.
3. Abre `http://127.0.0.1:4173` en un navegador moderno.
4. También puedes abrir `index.html` directamente si prefieres.
5. Usa **Solicitar una cita** para recorrer datos ficticios → servicio → fecha y hora → revisión → confirmación.
6. En el pie del portal, abre **Explorar panel administrativo (demo)** para acceder a Dashboard, Agenda, Citas, Pacientes, Profesionales, Servicios, Reportes y Configuración.

`npm start` ejecuta un servidor estático mínimo de Node.js. No ejecutes `npm install`: no hay dependencias externas.

## Vistas incluidas

| Área | Vistas |
|---|---|
| Paciente | Inicio institucional, datos, servicio, calendario y horarios, confirmación, mis citas, detalle, historial, datos y notificaciones |
| Administración | Dashboard, agenda semanal/mensual, citas, pacientes, profesionales, servicios, reportes, configuración y detalle/reprogramación de cita |
| Sistema visual | Guía de color, tipografía, acciones, estados y componentes |

Las rutas se gestionan con el hash del navegador. El menú administrativo permanece en todas las vistas y se despliega en pantallas pequeñas. Las solicitudes creadas, sus estados y las notificaciones de ejemplo se guardan en `localStorage` dentro del navegador actual. La selección de horarios, el filtro de citas, las vistas de agenda, la confirmación local y la reprogramación solo actualizan esos datos locales.

## Alcance y datos

Este artefacto es exclusivamente una demostración visual. No se conecta a bases de datos, agendas, historias clínicas, APIs, sistemas institucionales ni servicios de mensajería. Los registros precargados y el contenido de muestra son ficticios. No introduzcas información real de pacientes.

El archivo `Salud Divina — Citas.original.html` conserva una copia sin modificar del material recibido. La carpeta contenedora también tenía otro proyecto React/Vite con backend y base de datos; no se copió ni se usa en este prototipo.
