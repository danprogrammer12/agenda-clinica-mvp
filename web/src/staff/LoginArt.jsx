// Fondo gráfico del inicio de sesión del personal (decorativo): fachada de la clínica con desvanecimiento, ondas verdes y naranjas en SVG y cruces
// médicas de contorno. Colores de marca (los del logotipo): azul #033A85 / #04236B, verde #0A8F1C y naranja #FE7902.

// Cruz de contorno centrada en (cx, cy): `arm` = mitad del largo, `t` = grosor.
function cross(cx, cy, arm, t) {
  const h = t / 2;
  const pts = [[-h, -arm], [h, -arm], [h, -h], [arm, -h], [arm, h], [h, h], [h, arm], [-h, arm], [-h, h], [-arm, h], [-arm, -h], [-h, -h]];
  return `M${pts.map(([x, y]) => `${cx + x} ${cy + y}`).join('L')}Z`;
}

/** Fondo de la pantalla completa. Va detrás de todo el contenido (z-index 0) y no recibe clics. */
export default function LoginArt() {
  return (
    <div className="lg-art">
      {/* Fachada de la clínica (recorte de la imagen oficial del login, con su letrero), desvanecida hacia la derecha con mask-image.
          Es decorativa: el nombre de la clínica ya está en los logotipos de la tarjeta. */}
      <img className="lg-facade" src="/brand/login-fachada.jpg" alt="" width="566" height="941" />

      {/* Curvas azules que acompañan la composición */}
      <svg className="lg-arcs" viewBox="0 0 800 600" preserveAspectRatio="xMaxYMid slice" aria-hidden="true" focusable="false">
        <path d="M800 110C650 180 540 340 560 600H800Z" fill="#3452d6" fillOpacity=".14" />
        <path d="M800 90C640 130 540 240 520 390C505 500 560 560 640 600" fill="none" stroke="#3a58d0" strokeOpacity=".26" strokeWidth="2" />
        <path d="M800 150C690 190 610 280 596 400C586 480 620 550 690 600" fill="none" stroke="#3a58d0" strokeOpacity=".18" strokeWidth="2" />
        <path d="M0 520C140 470 300 500 430 600" fill="none" stroke="#3a58d0" strokeOpacity=".22" strokeWidth="2" />
      </svg>

      {/* Cruces médicas de contorno (lado derecho) */}
      <svg className="lg-crosses" viewBox="0 0 260 300" aria-hidden="true" focusable="false">
        <path d={cross(170, 100, 66, 54)} fill="none" stroke="#92a6f0" strokeOpacity=".26" strokeWidth="4" strokeLinejoin="round" />
        <path d={cross(66, 214, 38, 31)} fill="none" stroke="#92a6f0" strokeOpacity=".2" strokeWidth="3.5" strokeLinejoin="round" />
      </svg>

      {/* Ondas superiores (esquina derecha): naranja y verde */}
      <svg className="lg-wave-tr" viewBox="0 0 640 240" aria-hidden="true" focusable="false">
        <path d="M150 0H330C400 60 480 105 560 128C400 110 230 60 150 0Z" fill="#fe7902" fillOpacity=".95" />
        <path d="M330 0H640V170C560 120 440 50 330 0Z" fill="#0a8f1c" />
        <path d="M430 0H640V92C560 62 490 30 430 0Z" fill="#2aa84a" fillOpacity=".5" />
      </svg>

      {/* Ondas inferiores (esquina izquierda) */}
      <svg className="lg-wave-bl" viewBox="0 0 560 170" aria-hidden="true" focusable="false">
        <path d="M0 62C130 82 310 124 430 170H0Z" fill="#0a8f1c" />
        <path d="M0 18C130 38 300 98 440 170L396 170C282 112 130 64 0 52Z" fill="#fe7902" fillOpacity=".95" />
      </svg>
    </div>
  );
}

/** Curvas naranja y verde del borde inferior de la tarjeta (dentro de la tarjeta, recortadas por sus esquinas redondeadas). */
export function CardWave() {
  return (
    <svg className="lg-card-wave" viewBox="0 0 640 60" preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <path d="M0 22C70 40 160 52 270 60H0Z" fill="#fe7902" />
      <path d="M640 10C560 36 470 52 380 60H640Z" fill="#0a8f1c" />
    </svg>
  );
}
