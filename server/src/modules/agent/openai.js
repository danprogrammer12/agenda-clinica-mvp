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
  return pilotPhones.length === 0 || pilotPhones.includes(contact);
}

export async function chat({ messages, tools }) {
  const a = config.agent;
  const res = await fetch(`${a.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${a.apiKey}` },
    body: JSON.stringify({ model: a.model, messages, tools, tool_choice: 'auto', temperature: 0.2, max_tokens: 500 }),
    signal: AbortSignal.timeout(a.timeoutMs),
  });
  if (!res.ok) throw new Error(`OpenAI respondió HTTP ${res.status}`);
  const data = await res.json();
  const message = data?.choices?.[0]?.message;
  if (!message) throw new Error('OpenAI no devolvió ningún mensaje');
  return { message, tokens: Number(data?.usage?.total_tokens) || 0 };
}
