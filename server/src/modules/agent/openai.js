import { config } from '../../config.js';

/**
 * Cliente mínimo de la API de Chat Completions de OpenAI (fetch, sin dependencias). La URL base es configurable
 * para poder probar el contrato contra un servidor simulado; las pruebas NO prueban a OpenAI real.
 * Cualquier error (red, tiempo agotado, HTTP ≠ 2xx, respuesta sin mensaje) lanza: quien llama vuelve al menú controlado.
 */
export function agentConfigured() {
  const a = config.agent;
  return Boolean(a.enabled && a.apiKey && a.model);
}

/** ¿Este número puede ser atendido por el agente? Con lista de piloto, solo los números de la lista. */
export function agentAllowedFor(contact) {
  if (!agentConfigured()) return false;
  const { pilotPhones } = config.agent;
  // Con lista de piloto, solo esos números. Sin lista, solo en pruebas/desarrollo o con AGENT_ALLOW_ALL=true explícito: en staging y
  // producción el agente NUNCA atiende a todos por omisión (no se activa para pacientes reales sin validación).
  if (pilotPhones.length) return pilotPhones.includes(contact);
  return config.agent.allowAll || config.env === 'test' || config.env === 'development';
}

export async function chat({ messages, tools, timeoutMs }) {
  const a = config.agent;
  const res = await fetch(`${a.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${a.apiKey}` },
    body: JSON.stringify({
      model: a.model, messages, tools,
      // `required`: el modelo siempre elige una herramienta (la acción del turno); su texto libre no se usa para nada.
      tool_choice: 'required',
      // `max_completion_tokens` es el parámetro vigente (los modelos de razonamiento rechazan `max_tokens`); la temperatura solo se envía
      // si se configura, porque algunos modelos solo admiten el valor por defecto. Verificar con el modelo elegido en el piloto.
      max_completion_tokens: a.maxOutputTokens,
      ...(a.temperature !== null ? { temperature: a.temperature } : {}),
    }),
    signal: AbortSignal.timeout(timeoutMs ?? a.timeoutMs),
  });
  if (!res.ok) {
    // El mensaje del proveedor permite diagnosticar una mala configuración (modelo inexistente, parámetro no admitido, clave inválida).
    const detail = await res.json().then((j) => String(j?.error?.message ?? '').slice(0, 200)).catch(() => '');
    throw new Error(`OpenAI respondió HTTP ${res.status}${detail ? `: ${detail}` : ''}`);
  }
  const data = await res.json();
  const message = data?.choices?.[0]?.message;
  if (!message) throw new Error('OpenAI no devolvió ningún mensaje');
  return { message, tokens: Number(data?.usage?.total_tokens) || 0 };
}
