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
  clipboard: (
    <>
      <rect width="8" height="4" x="8" y="2" rx="1" ry="1" />
      <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
      <path d="m9 14 2 2 4-4" />
    </>
  ),
};

export function NavIcon({ name }) {
  return (
    <svg className="nav-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {ICON_PATHS[name]}
    </svg>
  );
}

/** Ondas del encabezado. Van detrás del contenido y no reciben clics (ver .hdr-art en styles.css). */
export function HeaderWaves() {
  return (
    <div className="hdr-art" aria-hidden="true">
      {/* Acentos superiores (esquina derecha): naranja, verde y azul */}
      <svg className="hdr-top" viewBox="0 0 440 96" preserveAspectRatio="xMaxYMin meet" focusable="false">
        <path fill="var(--hdr-blue)" d="M330 0H440V74C412 46 376 20 330 0Z" />
        <path fill="var(--hdr-green)" d="M258 0H318C372 22 414 54 440 94C398 62 336 28 258 0Z" />
        <path fill="var(--hdr-orange)" d="M168 0H246C300 20 352 50 392 80C324 54 242 26 168 0Z" />
      </svg>
      {/* Curva verde y lente naranja (zona inferior izquierda) */}
      <svg className="hdr-left" viewBox="0 0 560 64" preserveAspectRatio="xMinYMax meet" focusable="false">
        <path fill="var(--hdr-green)" d="M0 4C84 8 168 34 270 50C350 62 450 64 560 64H0Z" />
        <path fill="var(--hdr-orange)" d="M196 38C276 26 410 26 528 40C436 48 304 50 196 38Z" />
      </svg>
      {/* Acento naranja y ascenso del azul (zona inferior derecha) */}
      <svg className="hdr-right" viewBox="0 0 520 64" preserveAspectRatio="xMaxYMax meet" focusable="false">
        <path fill="var(--hdr-orange)" d="M50 36C176 18 346 8 520 10V24C350 22 190 30 50 36Z" />
        <path fill="var(--hdr-blue)" d="M0 60C140 54 320 38 520 28V64H0Z" />
      </svg>
      {/* Franja azul que cierra el encabezado */}
      <svg className="hdr-base" viewBox="0 0 1440 20" preserveAspectRatio="none" focusable="false">
        <path fill="var(--hdr-blue)" d="M0 12C240 9 480 14 720 13C960 12 1200 8 1440 6V20H0Z" />
      </svg>
    </div>
  );
}
