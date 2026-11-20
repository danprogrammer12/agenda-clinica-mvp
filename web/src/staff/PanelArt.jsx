// Adornos gráficos del panel administrativo (decorativos, SVG en línea). Colores del logotipo: verde #0A8F1C y naranja #FE7902.

/** Ondas institucionales de la esquina superior derecha del encabezado del Inicio. */
export function HeroWave() {
  return (
    <svg className="hero-wave" viewBox="0 0 420 110" aria-hidden="true" focusable="false">
      <path d="M170 0H300C330 30 370 52 420 62V0Z" fill="#fe7902" fillOpacity=".9" />
      <path d="M270 0H420V48C370 36 310 18 270 0Z" fill="#0a8f1c" />
      <path d="M340 0H420V24C390 18 360 10 340 0Z" fill="#2aa84a" fillOpacity=".55" />
    </svg>
  );
}
