# Revisión técnica y de privacidad — versión `borrador-2026-11b`

**Alcance:** contraste entre el texto (`web/src/patient/Legal.jsx`, casillas de `Booking.jsx`) y el comportamiento real del sistema
(`docs/PRIVACIDAD-Y-RETENCION.md`, `docs/DECISIONES.md`, `server/src/config.js`). Fecha: 2026-11-19.

**Esto NO es una opinión jurídica.** No declara que el documento cumpla la Ley 1581 de 2012 ni sus decretos. Es insumo técnico para el
asesor jurídico y el responsable de protección de datos. El texto original **no se modificó** y sigue siendo borrador sin aprobación.
Las redacciones de la sección 5 son **sugerencias** para revisión, no texto vigente.

## 1. Hallazgos críticos

| # | Hallazgo | Evidencia |
|---|---|---|
| C1 | El aviso afirma que los datos **no se comparten con terceros**, pero el sistema usa encargados/terceros: Supabase (base de datos, región us-west-2, fuera de Colombia), Vercel (hosting), Cloudflare Turnstile (CAPTCHA, recibe la IP), Meta/WhatsApp (mensajes) y OpenAI (solo si se activa el agente). No se declara ninguno ni la transferencia/transmisión internacional. | Legal.jsx §3 última frase; DESPLIEGUE.md; PRIVACIDAD-Y-RETENCION.md fila «Texto enviado a OpenAI» («Pendiente: revisión jurídica») |
| C2 | El texto promete que los datos **«luego se eliminan o anonimizan»**. Hoy no se elimina nada automáticamente: `CONVERSATION_RETENTION_DAYS=0` (sin purga), `phone_verifications` sin purga, y bitácora, autorizaciones y evidencias son de solo inserción por diseño. | Legal.jsx §6; PRIVACIDAD-Y-RETENCION.md §3 |
| C3 | El aviso dice que el portal «no solicita información clínica», pero el servicio elegido (consulta odontológica y especialidad) y el campo **«motivo»** (obligatorio en servicios con `requiresReason`) son datos de salud o permiten inferirlos. Datos de salud son **sensibles**; el texto no los reconoce ni informa que su suministro es facultativo. | Legal.jsx §2; Booking.jsx líneas 116 y 137 |
| C4 | Los datos del **responsable** y el **canal de derechos** están en `[Pendiente]` (NIT, domicilio, teléfono, correo, canal, tiempos de respuesta, ubicación de la política, plazo de conservación). Sin ellos el aviso no es publicable. | Legal.jsx §1, §5, §6, §7 |
| C5 | El texto dice que el titular «puede pedir no recibir más mensajes **en cualquier momento**», pero no existe un canal de revocación definido en el aviso y no encontré un mecanismo de autoservicio en el portal (el enlace privado `/cita/<token>` gestiona la cita, no la autorización). La revocación hoy depende de que el personal la registre. | Legal.jsx §4; búsqueda en `web/src/patient`; D26 en DECISIONES.md |

## 2. Inconsistencias entre el texto y el sistema

1. **Datos recolectados no declarados** (Legal.jsx §2 solo lista identificación, contacto y datos de la solicitud): dirección IP y datos técnicos (consentimiento, bitácora, rate limit), código de verificación del teléfono (junto con el documento), contenido de las **conversaciones de WhatsApp** (puede incluir lo que el paciente escriba), constancias de aviso manual y de confirmación.
2. **Canales:** el texto autoriza «llamada, mensaje de texto, WhatsApp o correo». El sistema solo envía automáticamente por los canales configurados y verificados; el correo se usa únicamente si es el registrado **sin verificar su titularidad** (pendiente). El texto no distingue canales operativos de los meramente enunciados.
3. **Autorización declarada vs. respaldada:** el formulario sí avisa («su teléfono no está verificado… quedará sin verificar»), pero el **aviso de privacidad no lo explica**. El texto da a entender que marcar la casilla basta para recibir avisos; en el sistema, un aviso **automático** exige autorización vigente + teléfono verificado + destino idéntico en formato E.164. Marcar la casilla con otro número no habilita avisos automáticos.
4. **Titularidad:** el texto habla de «los medios que usted registre» sin aclarar que registrar el teléfono de otra persona no hereda su autorización (D26) ni la del paciente.
5. **Recordatorios:** el texto los menciona; el sistema los condiciona a la regla anterior y al worker configurado (el cron en el plan Hobby es solo diario). No hay compromiso de entrega que el texto deba prometer.
6. **Avisos manuales:** el texto no aclara que abrir WhatsApp con mensaje precargado **no es envío ni prueba de entrega**, ni que la constancia (`CONSTANCIA_AVISO_MANUAL`) es operativa, no confirmación de recepción. El portal/personal no debe presentarla como entrega.
7. **Roles que ven datos:** el aviso dice «acceso restringido al personal autorizado según su función»; es coherente (Administrador, Coordinador y Admisionista leen conversaciones; el Administrador institucional ya **no** accede a pacientes), pero no menciona el uso de IA ni que un asesor puede leer la conversación.
8. **Menores / representantes:** Términos §3 menciona «paciente a quien representa legalmente»; el aviso no regula el tratamiento de datos de niños y adolescentes ni la verificación de la representación.
9. **Retención de la autorización:** el registro de consentimiento y su evidencia se conservan sin plazo; el texto no lo dice.
10. **Versión:** el texto de autorización se identifica por `consentVersion` (`borrador-2026-11b`) y esa versión queda registrada; coherente. Pero la página muestra «borrador» al público: no puede salir a producción con esa etiqueta.

## 3. Decisiones institucionales requeridas
- Plazos de conservación por tipo de dato (solicitudes, conversaciones, `phone_verifications`, bitácora, evidencias) y quién ejecuta la purga.
- Regla de cierre por inactividad de conversaciones (hoy las abiertas nunca se purgan).
- Si el agente de IA (OpenAI) y los mensajes por Meta se activarán; sin decisión no se declaran, con ella hay que declararlos.
- Alojamiento de datos: aceptar o no la región us-west-2 de Supabase (transferencia/transmisión internacional) o migrar.
- Si el campo «motivo» se mantiene y cómo se trata (dato sensible).
- Canal y responsable para consultas, reclamos y revocación; tiempos de respuesta.
- Si se implementa revocación de autoservicio (enlace privado o respuesta «BAJA» por WhatsApp).
- Verificación de titularidad del correo antes de usarlo como canal automático.

## 4. Preguntas para el abogado / responsable de protección de datos
1. ¿Basta una autorización única para gestión + contacto, o deben ser independientes (hoy son dos casillas, ambas obligatorias para enviar)? ¿Es válido exigir la de contacto como condición para solicitar cita?
2. ¿El servicio odontológico elegido y el «motivo» constituyen datos sensibles que exigen autorización expresa y la advertencia de que su entrega es facultativa?
3. ¿Qué debe decir el aviso sobre transmisión/transferencia internacional (Supabase US, Meta, OpenAI, Cloudflare, Vercel) y bajo qué contratos de encargo?
4. ¿Se requiere registrar la base de datos en el RNBD y qué datos del responsable deben publicarse?
5. ¿Qué plazo de conservación aplica a solicitudes que no se convierten en cita, y cuáles a la historia (que este portal no gestiona)?
6. ¿Cómo debe tratarse a menores y representantes y qué constancia de representación se exige?
7. ¿Es suficiente la autorización **declarada sin verificar** para llamadas manuales, y la **verificada** para avisos automáticos? ¿Cómo debe informarse esa diferencia al titular?
8. ¿La constancia de aviso manual es admisible como evidencia operativa y cómo debe rotularse para no sugerir entrega?
9. ¿Qué tiempo máximo de respuesta a una revocación o reclamo debe comprometerse?

## 5. Propuestas de redacción (SUGERENCIAS, no vigentes)

**Sección 3 — sustituir la frase «no se comparten con terceros»:**
> Sus datos no se usan con fines comerciales. Para operar el portal, la Clínica utiliza proveedores que los tratan por su cuenta y bajo sus instrucciones (alojamiento y base de datos, verificación anti-automatización y, si usted elige comunicarse por WhatsApp, el servicio de mensajería). Algunos de ellos pueden estar fuera de Colombia. [Lista de proveedores, países y garantías: a definir por la Clínica y su asesor jurídico.]

**Sección 2 — ampliar los datos recolectados:**
> Además se registran datos técnicos necesarios para la seguridad y la trazabilidad (fecha y hora, dirección IP y versión de este texto aceptado) y, si usted se comunica por WhatsApp, el contenido de la conversación.

**Sección 2 — datos de salud:**
> El servicio odontológico que usted elige y, cuando se solicite, el motivo de la cita pueden revelar información de salud, que es un dato sensible. Responder sobre el motivo es opcional [o: necesario para ese servicio — decidir]. No incluya diagnósticos ni antecedentes.

**Sección 4 — diferenciar autorización declarada y verificada:**
> Su autorización de contacto queda registrada con la fecha y la versión de este texto. Para enviarle avisos **automáticos** la Clínica además necesita verificar que el teléfono o correo es suyo; mientras no esté verificado, solo le contactará el personal de la Clínica de forma manual. La autorización que usted da por usted no se extiende a otras personas ni a otros números.

**Sección 4 — aviso manual:**
> Cuando el personal abre WhatsApp con un mensaje preparado, el envío depende de que la persona lo realice y WhatsApp lo entregue; la Clínica deja constancia interna del aviso, que no equivale a confirmación de que usted lo recibió.

**Sección 5 — revocación:**
> Puede revocar la autorización de contacto escribiendo a [canal definido] o desde [mecanismo a implementar]. Atenderemos su solicitud en [plazo definido]. La revocación impide nuevos avisos; no borra el registro de que la autorización existió.

**Sección 6 — conservación (solo cuando exista una política aprobada):**
> Conservamos cada tipo de dato por [plazo]. Por seguridad y trazabilidad se conservan registros de actividad que no incluyen el texto de sus mensajes.

## 6. Qué NO se cambió
`Legal.jsx`, `Booking.jsx`, `config.js` y la versión `borrador-2026-11b` permanecen intactos. Este documento es solo para revisión.
