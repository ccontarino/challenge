// Log estructurado en una línea JSON. Suficiente para `docker compose logs`
// y para filtrar con jq; en producción iría a un colector.
export function log(level: 'info' | 'warn' | 'error', msg: string, fields: Record<string, unknown> = {}) {
  const line = JSON.stringify({ t: new Date().toISOString(), level, msg, ...fields });
  if (level === 'error') console.error(line);
  else console.log(line);
}
