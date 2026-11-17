import { useEffect, useRef } from 'react';

/**
 * Verificación «No soy un robot» (Cloudflare Turnstile). El navegador solo obtiene una ficha;
 * quien decide es el servidor, que la valida con Cloudflare (ver server/src/modules/security/captcha.js).
 * Cada ficha sirve una vez: tras cada envío, cambie `resetKey` para pedir una nueva.
 * Si el CAPTCHA no está activo en el servidor (desarrollo), no se muestra nada.
 */
const SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
let scriptPromise;

function loadScript() {
  scriptPromise ||= new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = SCRIPT;
    el.async = true;
    el.onload = () => resolve(window.turnstile);
    el.onerror = () => { scriptPromise = null; reject(new Error('No se pudo cargar la verificación')); };
    document.head.appendChild(el);
  });
  return scriptPromise;
}

export function captchaActive(config) {
  return config?.captcha?.mode === 'required' && config.captcha.provider === 'turnstile' && Boolean(config.captcha.siteKey);
}

export default function Captcha({ config, onToken, resetKey = 0 }) {
  const box = useRef(null);
  const widget = useRef(null);
  const active = captchaActive(config);

  useEffect(() => {
    if (!active) return undefined;
    let cancelled = false;
    onToken(null);
    loadScript().then((turnstile) => {
      if (cancelled || !box.current) return;
      widget.current = turnstile.render(box.current, {
        sitekey: config.captcha.siteKey,
        language: 'es',
        callback: (token) => onToken(token),
        'expired-callback': () => onToken(null),
        'error-callback': () => onToken(null),
      });
    }).catch(() => onToken(null));
    return () => {
      cancelled = true;
      if (widget.current != null) window.turnstile?.remove(widget.current);
      widget.current = null;
    };
  }, [active, config?.captcha?.siteKey, resetKey]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!active) return null;
  return <div className="captcha" ref={box} aria-label="Verificación «No soy un robot»" />;
}
