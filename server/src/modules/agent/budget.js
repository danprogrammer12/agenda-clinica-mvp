import { config } from '../../config.js';
import { query } from '../../db/pool.js';

/**
 * Tope diario global de consumo del agente. Se lee y se registra por una conexión APARTE de la transacción de la conversación:
 * así una llamada fallida (o una transacción que se revierte) también cuenta, y el gasto no se subestima.
 * Complementa el límite de gasto de la cuenta de OpenAI, que sigue siendo la defensa definitiva.
 */
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date());

export async function dailyBudgetOpen() {
  const { rows: [r] } = await query('SELECT tokens FROM agent_usage WHERE day = $1', [today()]);
  return !r || Number(r.tokens) < config.agent.maxTokensPerDay;
}

export async function recordUsage(tokens) {
  await query(
    `INSERT INTO agent_usage (day, tokens, calls) VALUES ($1, $2, 1)
     ON CONFLICT (day) DO UPDATE SET tokens = agent_usage.tokens + EXCLUDED.tokens, calls = agent_usage.calls + 1`,
    [today(), tokens],
  );
}
