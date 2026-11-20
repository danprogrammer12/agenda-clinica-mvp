// Recursos gráficos del encabezado público: iconos lineales del menú y ondas decorativas (SVG en línea, sin imágenes).
// Los colores salen de las variables --hdr-* definidas en .site-header (tomadas del logotipo oficial de la Clínica).

const ICON_PATHS = {
  // Trazo de 1.8 y terminaciones redondeadas en todos: un solo estilo lineal.
  home: (
    <>
      <path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8" />
      <path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    </>
  ),
  stethoscope: (
    <>
      <path d="M11 2v2" />
      <path d="M5 2v2" />
      <path d="M5 3H4a2 2 0 0 0-2 2v4a6 6 0 0 0 12 0V5a2 2 0 0 0-2-2h-1" />
      <path d="M8 15a6 6 0 0 0 12 0v-3" />
      <circle cx="20" cy="10" r="2" />
    </>
  ),
  pin: (
    <>
      <path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0" />
      <circle cx="12" cy="10" r="3" />
    </>
  ),
  help: (
    <>
      <circle cx="12" cy="12" r="10" />
      <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
      <path d="M12 17h.01" />
    </>
  ),
  calendar: (
    <>
      <path d="M8 2v4" />
      <path d="M16 2v4" />
      <rect width="18" height="18" x="3" y="4" rx="2" />
      <path d="M3 10h18" />
    </>
  ),
  calendarDays: (
    <>
      <path d="M8 2v4" />
      <path d="M16 2v4" />
      <rect width="18" height="18" x="3" y="4" rx="2" />
      <path d="M3 10h18" />
      <path d="M8 14h.01" />
      <path d="M12 14h.01" />
      <path d="M16 14h.01" />
      <path d="M8 18h.01" />
      <path d="M12 18h.01" />
      <path d="M16 18h.01" />
    </>
  ),
  tooth: (
    <path d="M12 5.6C10.2 4.2 7 4 5.4 6.3c-1.5 2.3-.6 4.9.4 7.2.8 1.9 1 4.4 1.9 5.9.8 1.2 1.9.6 2.3-.7.4-1.5.7-3.2 2-3.2s1.6 1.7 2 3.2c.4 1.3 1.5 1.9 2.3.7.9-1.5 1.1-4 1.9-5.9 1-2.3 1.9-4.9.4-7.2C17 4 13.8 4.2 12 5.6Z" />
  ),
  shield: (
    <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="10" />
      <path d="M12 6v6l4 2" />
    </>
  ),
  pencil: (
    <>
      <path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" />
      <path d="m15 5 4 4" />
    </>
  ),
  user: (
    <>
      <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />
      <circle cx="12" cy="7" r="4" />
    </>
  ),
  calendarCheck: (
    <>
      <path d="M8 2v4" />
      <path d="M16 2v4" />
      <rect width="18" height="18" x="3" y="4" rx="2" />
      <path d="M3 10h18" />
      <path d="m9 16 2 2 4-4" />
    </>
  ),
  search: (
    <>
      <path d="m21 21-4.34-4.34" />
      <circle cx="11" cy="11" r="8" />
    </>
  ),
  circleCheck: (
    <>
      <circle cx="12" cy="12" r="10" />
      <path d="m9 12 2 2 4-4" />
    </>
  ),
  mail: (
    <>
      <rect width="20" height="16" x="2" y="4" rx="2" />
      <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
    </>
  ),
  phone: (
    <path d="M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384" />
  ),
  arrow: (
    <>
      <path d="M5 12h14" />
      <path d="m12 5 7 7-7 7" />
    </>
  ),
  mapPlus: (
    <>
      <path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0" />
      <path d="M12 7v6" />
      <path d="M9 10h6" />
    </>
  ),
  grid: (
    <>
      <rect width="7" height="7" x="3" y="3" rx="1" />
      <rect width="7" height="7" x="14" y="3" rx="1" />
      <rect width="7" height="7" x="14" y="14" rx="1" />
      <rect width="7" height="7" x="3" y="14" rx="1" />
    </>
  ),
  menu: (
    <>
      <path d="M4 6h16" />
      <path d="M4 12h16" />
      <path d="M4 18h16" />
    </>
  ),
  close: (
    <>
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </>
  ),
  lock: (
    <>
      <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </>
  ),
  eye: (
    <>
      <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  eyeOff: (
    <>
      <path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49" />
      <path d="M14.084 14.158a3 3 0 0 1-4.242-4.242" />
      <path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143" />
      <path d="m2 2 20 20" />
    </>
  ),
  logIn: (
    <>
      <path d="m10 17 5-5-5-5" />
      <path d="M15 12H3" />
      <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" />
    </>
  ),
  users: (
    <>
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </>
  ),
  clipboard: (
    <>
      <rect width="8" height="4" x="8" y="2" rx="1" ry="1" />
      <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
      <path d="m9 14 2 2 4-4" />
    </>
  ),
  // Iconos del panel administrativo (mismo estilo lineal)
  chat: <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />,
  layers: (
    <>
      <path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z" />
      <path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65" />
      <path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65" />
    </>
  ),
  inbox: (
    <>
      <polyline points="22 12 16 12 14 15 10 15 8 12 2 12" />
      <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
    </>
  ),
  refresh: (
    <>
      <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
      <path d="M21 3v5h-5" />
      <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" />
      <path d="M8 16H3v5" />
    </>
  ),
  xCircle: (
    <>
      <circle cx="12" cy="12" r="10" />
      <path d="m15 9-6 6" />
      <path d="m9 9 6 6" />
    </>
  ),
  sparkles: (
    <>
      <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" />
      <path d="M19 3v4M17 5h4" />
    </>
  ),
  logOut: (
    <>
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <polyline points="16 17 21 12 16 7" />
      <line x1="21" x2="9" y1="12" y2="12" />
    </>
  ),
  plusCircle: (
    <>
      <circle cx="12" cy="12" r="10" />
      <path d="M8 12h8" />
      <path d="M12 8v8" />
    </>
  ),
  key: (
    <>
      <circle cx="7.5" cy="15.5" r="4.5" />
      <path d="m10.7 12.3 9.8-9.8" />
      <path d="m16 7 3 3" />
    </>
  ),
};

export function NavIcon({ name, size = 20, className = 'nav-icon' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {ICON_PATHS[name]}
    </svg>
  );
}

/* Cinta tricolor (verde, naranja y azul del logotipo). Se separa con filetes del color del papel para que cada hebra se lea sola. */
const GAP = 'var(--paper)';

/** Cinta bajo el encabezado. Va detrás del contenido y no recibe clics (ver .hdr-art en styles.css). */
// Curva guía de la cinta (en píxeles: el lienzo mide 100 px de alto, así los grosores no se deforman). Ondula suavemente y se
// eleva al final, hacia la esquina. Cada franja es la misma curva desplazada: verde, naranja y la franja azul que llega hasta el borde inferior.
const START = [0, 44];
const SEGMENTS = [[200, 52, 420, 58, 640, 48], [860, 38, 1040, 32, 1240, 34], [1330, 35, 1400, 22, 1440, 10]];
const LAST_X = SEGMENTS.at(-1)[4];

/** Franja entre la curva desplazada `top` y la desplazada `top + thickness`; sin grosor, llega hasta el borde inferior del lienzo. */
function band(top, thickness) {
  const forward = SEGMENTS.map(([a, b, c, d, x, y]) => `C${a} ${b + top} ${c} ${d + top} ${x} ${y + top}`).join('');
  let closing;
  if (thickness == null) {
    closing = `L${LAST_X} 100L0 100`;
  } else {
    const bottom = top + thickness;
    const points = [START, ...SEGMENTS.map((seg) => seg.slice(4))];
    const backward = SEGMENTS.map((_, n) => n).reverse()
      .map((n) => { const [a, b, c, d] = SEGMENTS[n]; const [px, py] = points[n]; return `C${c} ${d + bottom} ${a} ${b + bottom} ${px} ${py + bottom}`; }).join('');
    closing = `L${LAST_X} ${SEGMENTS.at(-1)[5] + bottom}${backward}`;
  }
  return `M${START[0]} ${START[1] + top}${forward}${closing}Z`;
}

export function HeaderWaves() {
  return (
    <div className="hdr-art" aria-hidden="true">
      <svg className="hdr-ribbon" viewBox="0 0 1440 100" preserveAspectRatio="none" focusable="false">
        <path fill="var(--hdr-green)" d={band(0, 24)} />
        <path fill="var(--hdr-orange)" d={band(30, 10)} />
        <path fill="var(--hdr-blue)" d={band(46, null)} />
      </svg>
    </div>
  );
}

/** Cinta sobre el pie: el azul del pie sube en una ola y las hebras verde y naranja la acompañan. */
export function FooterRibbon() {
  return (
    <svg className="ft-ribbon" viewBox="0 0 1440 90" preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <path fill="var(--hdr-green)" stroke={GAP} strokeWidth="3" d="M0 38C200 6 460 4 700 28C940 52 1180 62 1440 30V110H0Z" />
      <path fill="var(--hdr-orange)" stroke={GAP} strokeWidth="3" d="M0 58C220 30 480 28 720 50C960 72 1200 80 1440 52V110H0Z" />
      <path fill="var(--hdr-blue-deep)" d="M0 74C240 52 500 50 740 70C980 90 1200 92 1440 70V110H0Z" />
    </svg>
  );
}

/* ---------- Ilustraciones de la portada (vectoriales, decorativas; no son fotografías de la sede) ---------- */

// Perspectiva isométrica sencilla: las aristas suben/bajan con pendiente 0,5.
const K = 0.5;
const poly = (pts) => pts.map(([x, y]) => `${x},${y}`).join(' ');

export function ClinicIllustration() {
  // Cara larga (derecha): arista delantera en x=120; sube hacia la derecha.
  const top = (x) => 160 - K * (x - 120);
  const bot = (x) => 250 - K * (x - 120);
  const win = (x0, x1) => poly([[x0, top(x0) + 16], [x1, top(x1) + 16], [x1, top(x1) + 58], [x0, top(x0) + 58]]);
  // Cara corta (izquierda): sube hacia la izquierda.
  const topL = (x) => 125 + K * (x - 50);
  const winL = (x0, x1) => poly([[x0, topL(x0) + 16], [x1, topL(x1) + 16], [x1, topL(x1) + 58], [x0, topL(x0) + 58]]);
  return (
    <svg className="hm-building-svg" viewBox="0 0 340 290" aria-hidden="true" focusable="false">
      <ellipse cx="170" cy="268" rx="165" ry="11" fill="#01216c" opacity=".08" />

      {/* cuerpo: cara corta (izquierda) */}
      <polygon points={poly([[50, 125], [120, 160], [120, 250], [50, 215]])} fill="#e2e9f5" stroke="#c6d2e8" strokeWidth="1" />
      <polygon points={winL(58, 82)} fill="#bcd3f0" stroke="#1f5fae" strokeWidth="1.2" />
      <polygon points={winL(90, 112)} fill="#bcd3f0" stroke="#1f5fae" strokeWidth="1.2" />
      {/* cuerpo: cara larga (derecha) */}
      <polygon points={poly([[120, 160], [270, 85], [270, 175], [120, 250]])} fill="#fff" stroke="#c6d2e8" strokeWidth="1" />
      {[[132, 160], [168, 196]].map(([a, b]) => (
        <g key={a}>
          <polygon points={win(a, b)} fill="#cfe0f5" stroke="#1f5fae" strokeWidth="1.2" />
          <polygon points={poly([[a + 3, top(a + 3) + 20], [a + 12, top(a + 12) + 20], [a + 3, top(a + 3) + 42]])} fill="#fff" opacity=".45" />
        </g>
      ))}
      {/* entrada acristalada con marquesina */}
      <polygon points={poly([[206, top(206) + 36], [250, top(250) + 36], [250, bot(250)], [206, bot(206)]])} fill="#bcd3f0" stroke="#1f5fae" strokeWidth="1.2" />
      <path d={`M228 ${top(228) + 36}V${bot(228)}`} stroke="#1f5fae" strokeWidth="1.2" />
      <polygon points={poly([[200, top(200) + 28], [256, top(256) + 28], [256, top(256) + 37], [200, top(200) + 37]])} fill="#01216c" />
      {/* losa del techo */}
      <polygon points={poly([[50, 125], [120, 160], [270, 85], [200, 50]])} fill="#f4f7fc" stroke="#c6d2e8" strokeWidth="1" />
      <polygon points={poly([[120, 160], [270, 85], [270, 94], [120, 169]])} fill="#01216c" />
      <polygon points={poly([[50, 125], [120, 160], [120, 169], [50, 134]])} fill="#021a55" />

      {/* torre (sobre el techo, hacia la izquierda para que la cruz quede a la vista) */}
      <polygon points={poly([[130, 50], [165, 67.5], [165, 137.5], [130, 120]])} fill="#e2e9f5" stroke="#c6d2e8" strokeWidth="1" />
      <polygon points={poly([[165, 67.5], [225, 37.5], [225, 107.5], [165, 137.5]])} fill="#fff" stroke="#c6d2e8" strokeWidth="1" />
      <polygon points={poly([[130, 50], [165, 67.5], [225, 37.5], [190, 20]])} fill="#f4f7fc" stroke="#c6d2e8" strokeWidth="1" />
      <polygon points={poly([[165, 67.5], [225, 37.5], [225, 46], [165, 76]])} fill="#01216c" />
      <polygon points={poly([[130, 50], [165, 67.5], [165, 76], [130, 58.5]])} fill="#021a55" />
      {/* cruz verde de la torre */}
      <g transform="translate(178 82) matrix(1 -0.5 0 1 0 0)">
        <rect width="34" height="34" rx="6" fill="#029002" />
        <rect x="14.5" y="6.5" width="5" height="21" rx="1.3" fill="#fff" />
        <rect x="6.5" y="14.5" width="21" height="5" rx="1.3" fill="#fff" />
      </g>

      {/* vegetación */}
      <circle cx="34" cy="238" r="21" fill="#3fb558" />
      <circle cx="18" cy="250" r="14" fill="#029002" />
      <circle cx="52" cy="249" r="13" fill="#35a84f" />
      <rect x="300" y="206" width="6" height="44" rx="2" fill="#2d6a3a" />
      <circle cx="303" cy="198" r="23" fill="#3fb558" />
      <circle cx="319" cy="214" r="13" fill="#029002" />
      <ellipse cx="92" cy="256" rx="28" ry="10" fill="#35a84f" />
      <ellipse cx="262" cy="250" rx="24" ry="9" fill="#2fa04a" />

      {/* suelo: ola verde y naranja que se afina en los extremos */}
      <path fill="#029002" d="M0 282C40 258 120 252 190 258C260 264 310 252 340 238V290H0Z" />
      <path fill="#fe7902" d="M14 290C110 268 240 268 340 248V260C250 282 130 292 14 290Z" />
    </svg>
  );
}

/** Diente de línea sobre una mancha verde suave, con trazo verde debajo (icono de servicio). */
export function ToothArt() {
  return (
    <svg className="hm-tooth-svg" viewBox="0 0 130 104" aria-hidden="true" focusable="false">
      <path d="M12 52C8 30 30 10 58 12C92 14 118 30 118 56C118 82 92 96 62 96C34 96 16 78 12 52Z" fill="#e3f4e6" />
      <g transform="translate(32 10) scale(2.8)" fill="none" stroke="#01216c" strokeWidth="0.95" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 5.6C10.2 4.2 7 4 5.4 6.3c-1.5 2.3-.6 4.9.4 7.2.8 1.9 1 4.4 1.9 5.9.8 1.2 1.9.6 2.3-.7.4-1.5.7-3.2 2-3.2s1.6 1.7 2 3.2c.4 1.3 1.5 1.9 2.3.7.9-1.5 1.1-4 1.9-5.9 1-2.3 1.9-4.9.4-7.2C17 4 13.8 4.2 12 5.6Z" />
        <path d="M8.2 8.2c.6-.9 1.6-1.3 2.6-1.1" opacity=".55" />
      </g>
      <path d="M14 88C46 70 84 84 120 66" fill="none" stroke="#029002" strokeWidth="5" strokeLinecap="round" />
      <path d="M30 96C62 84 92 94 118 80" fill="none" stroke="#fe7902" strokeWidth="3" strokeLinecap="round" opacity=".9" />
    </svg>
  );
}

/** Espejo y sonda dentales sobre una hoja verde y un trazo naranja (decoración de la tarjeta de servicio). */
export function ToolsArt() {
  return (
    <svg className="hm-tools-svg" viewBox="0 0 240 112" aria-hidden="true" focusable="false">
      {/* hoja verde con vena y trazo naranja */}
      <path fill="#029002" d="M38 106C66 62 150 42 236 32C214 84 124 114 38 106Z" />
      <path d="M52 101C100 78 160 56 224 38" fill="none" stroke="#04680a" strokeWidth="2" strokeLinecap="round" opacity=".55" />
      <path fill="#3fb558" d="M128 76C152 56 198 46 236 46C216 72 164 86 128 76Z" opacity=".9" />
      <path fill="#fe7902" d="M4 106C72 90 158 94 236 72C192 108 92 116 4 106Z" />

      {/* espejo dental: cabeza redonda con cristal, cuello y mango con relieve */}
      <g strokeLinecap="round" strokeLinejoin="round">
        <path d="M66 47 56 58" stroke="#01216c" strokeWidth="4.5" fill="none" />
        <path d="M58 56 30 102" stroke="#01216c" strokeWidth="9" fill="none" />
        <path d="M56.5 60 33 99" stroke="#fff" strokeWidth="1.6" fill="none" opacity=".4" />
        <path d="M51 69 57 73M46 77 52 81M41 85 47 89" stroke="#4a68b3" strokeWidth="2" fill="none" />
        <circle cx="76" cy="28" r="20" fill="#fff" stroke="#01216c" strokeWidth="4" />
        <circle cx="76" cy="28" r="13.5" fill="#d6e6fb" />
        <path d="M68 22C70 18 74 16 78 16" stroke="#fff" strokeWidth="3" fill="none" />
      </g>

      {/* sonda (explorador): mango con relieve y punta en gancho */}
      <g strokeLinecap="round" strokeLinejoin="round">
        <path d="M122 56 96 102" stroke="#01216c" strokeWidth="9" fill="none" />
        <path d="M120 60 99 99" stroke="#fff" strokeWidth="1.6" fill="none" opacity=".4" />
        <path d="M115 69 121 73M110 77 116 81M105 85 111 89" stroke="#4a68b3" strokeWidth="2" fill="none" />
        <path d="M124 54 137 26C141 17 153 14 156 24" stroke="#01216c" strokeWidth="3.6" fill="none" />
      </g>
    </svg>
  );
}

/** Esquina ondulada (verde y naranja) para la tarjeta de sede. */
export function CornerWave() {
  return (
    <svg className="hm-corner-svg" viewBox="0 0 200 60" preserveAspectRatio="xMaxYMax meet" aria-hidden="true" focusable="false">
      <path fill="#029002" d="M0 60C50 44 110 54 200 30V60Z" />
      <path fill="#fe7902" d="M60 60C110 46 160 40 200 18V34C150 54 110 60 60 60Z" />
    </svg>
  );
}
