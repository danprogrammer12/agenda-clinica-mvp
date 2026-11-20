import { Link } from 'react-router-dom';
import { CLINIC_NAME, usePageTitle, usePublicConfig } from '../ui.jsx';

// Textos BORRADOR. La estructura sigue la Ley 1581 de 2012 y el Decreto 1377 de 2013 (compilado en el
// Decreto 1074 de 2015), pero el contenido definitivo —incluidos los datos del responsable y los canales
// para ejercer derechos— debe ser redactado y aprobado por el área jurídica de la Clínica.
// Lo que falta definir se marca con <Tbd>: no se inventa información institucional.
const Tbd = ({ children }) => <span className="tbd">[Pendiente: {children}]</span>;

function Draft() {
  const config = usePublicConfig();
  return (
    <p className="draft-note">
      <strong>Documento en borrador{config?.consentVersion ? ` (versión ${config.consentVersion})` : ''}.</strong>{' '}
      Pendiente de revisión y aprobación por el área jurídica de la Clínica antes de la puesta en producción.
    </p>
  );
}

export function Privacy() {
  usePageTitle('Aviso de privacidad');
  return (
    <article className="page-narrow legal">
      <h1>Aviso de privacidad y tratamiento de datos personales</h1>
      <Draft />

      <h2>1. Responsable del tratamiento</h2>
      <p>
        {CLINIC_NAME}, NIT <Tbd>NIT</Tbd>, domicilio <Tbd>dirección y ciudad</Tbd>, teléfono <Tbd>teléfono</Tbd>,
        correo <Tbd>correo para asuntos de datos personales</Tbd>.
      </p>

      <h2>2. Datos que se recolectan en este portal</h2>
      <ul>
        <li>Identificación: tipo y número de documento, nombres y apellidos.</li>
        <li>Contacto: teléfono y correo electrónico.</li>
        <li>Datos de la solicitud: servicio, sede, profesional y horario de preferencia.</li>
      </ul>
      <p>
        El portal <strong>no solicita información clínica</strong> (diagnósticos, antecedentes, tratamientos). Por favor no la
        incluya en ningún campo.
      </p>

      <h2>3. Finalidades</h2>
      <ul>
        <li>Recibir, revisar y gestionar su solicitud de cita de consulta externa odontológica.</li>
        <li>Permitirle consultar, cambiar o cancelar su solicitud.</li>
        <li>Mantener la trazabilidad de la gestión administrativa de la solicitud.</li>
        <li>
          Contactarlo sobre su solicitud por los canales que usted registre, <strong>únicamente si usted lo autoriza</strong> de
          forma independiente en el formulario.
        </li>
      </ul>
      <p>Sus datos no se usan con fines comerciales ni se comparten con terceros para fines distintos a los indicados.</p>

      <h2>4. Autorizaciones</h2>
      <p>
        La autorización para el tratamiento de datos con el fin de gestionar la solicitud es necesaria para enviarla. Para
        solicitar una cita en línea también se pide la autorización para ser contactado por los medios que usted registre
        (llamada, mensaje de texto, WhatsApp o correo electrónico), <strong>únicamente para informarle del estado de su solicitud
        y de su cita</strong> (recibida, confirmada, reprogramada o cancelada) y enviarle recordatorios; es independiente de la
        anterior y puede pedir no recibir más mensajes en cualquier momento. Aceptar este aviso no equivale a otros
        consentimientos que puedan requerirse para la atención en salud, los cuales se obtienen por los procedimientos propios
        de la Clínica.
      </p>

      <h2>5. Derechos del titular</h2>
      <p>Como titular de los datos, usted puede:</p>
      <ul>
        <li>Conocer, actualizar y rectificar sus datos personales.</li>
        <li>Solicitar prueba de la autorización otorgada.</li>
        <li>Ser informado sobre el uso que se ha dado a sus datos.</li>
        <li>Revocar la autorización o solicitar la supresión de sus datos cuando proceda.</li>
        <li>Presentar quejas ante la Superintendencia de Industria y Comercio.</li>
        <li>Acceder de forma gratuita a sus datos personales.</li>
      </ul>
      <p>
        Para ejercer estos derechos: <Tbd>canal oficial, responsable de atender consultas y reclamos, y tiempos de respuesta</Tbd>.
      </p>

      <h2>6. Conservación y seguridad</h2>
      <p>
        Los datos se conservan durante <Tbd>tiempo de retención definido por la Clínica según sus obligaciones legales</Tbd> y
        luego se eliminan o anonimizan. El acceso está restringido al personal autorizado según su función, y cada consulta o
        modificación queda registrada.
      </p>

      <h2>7. Política de tratamiento de datos</h2>
      <p>La política completa de tratamiento de datos personales de la Clínica puede consultarse en <Tbd>ubicación de la política</Tbd>.</p>

      <p><Link to="/">Volver al inicio</Link></p>
    </article>
  );
}

export function Terms() {
  usePageTitle('Términos y condiciones');
  const config = usePublicConfig();
  return (
    <article className="page-narrow legal">
      <h1>Términos y condiciones de uso</h1>
      <Draft />

      <h2>1. Objeto del portal</h2>
      <p>
        SALUTIS es el portal de {CLINIC_NAME} para <strong>solicitar</strong> citas de consulta externa odontológica y consultar
        su estado.
      </p>

      <h2>2. Una solicitud no es una cita confirmada</h2>
      <p>
        Enviar el formulario registra una solicitud en estado «Pendiente de revisión». La cita solo existe cuando el personal de
        la Clínica la confirma. La Clínica puede confirmar, reprogramar o rechazar una solicitud, o pedir información adicional.
      </p>

      <h2>3. Uso correcto</h2>
      <ul>
        <li>Suministre información veraz y propia, o del paciente a quien representa legalmente.</li>
        <li>No incluya información clínica en el formulario.</li>
        <li>Conserve su código de solicitud y su enlace privado; no los comparta.</li>
        <li>No utilice el portal para bloquear horarios que no va a usar.</li>
      </ul>

      <h2>4. Cambios y cancelaciones</h2>
      <p>
        Puede cambiar o cancelar su solicitud desde su enlace privado
        {config?.patientChangeMinHours ? ` hasta ${config.patientChangeMinHours} horas antes de la cita` : ''}. Las reglas
        definitivas de reprogramación y cancelación son <Tbd>definición institucional</Tbd>.
      </p>

      <h2>5. Urgencias</h2>
      <p>Este portal no es un canal de urgencias. Ante una urgencia acuda al servicio de urgencias más cercano.</p>

      <h2>6. Disponibilidad del servicio</h2>
      <p>
        La Clínica procura mantener el portal disponible, pero puede suspenderlo por mantenimiento. Si el portal no está
        disponible, utilice los datos de contacto de la sede.
      </p>

      <h2>7. Datos personales</h2>
      <p>El tratamiento de sus datos se rige por el <Link to="/privacidad">aviso de privacidad</Link>.</p>

      <p><Link to="/">Volver al inicio</Link></p>
    </article>
  );
}
