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
  // En producción el agente NUNCA atiende a todos: exige una lista de piloto (no se activa para pacientes reales sin validación).
  if (config.env === 'production' && pilotPhones.length === 0) return false;
  return pilotPhones.length === 0 || pilotPhones.includes(contact);
}

export async function chat({ messages, tools, timeoutMs }) {
  const a = config.agent;
  const res = await fetch(`${a.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${a.apiKey}` },
    body: JSON.stringify({
      model: a.model, messages, tools, tool_choice: 'auto',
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
