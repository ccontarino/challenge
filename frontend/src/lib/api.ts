// Cliente HTTP mínimo. El token de prueba vive en sessionStorage por pestaña
// (cada pestaña elige su tienda o la consola).

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public body: any) { super(message); }
}

export function getToken(scope: string): string | null {
  try { return sessionStorage.getItem(`fogon-token:${scope}`); } catch { return null; }
}

export async function ensureToken(scope: string, query: string): Promise<string> {
  const have = getToken(scope);
  if (have) return have;
  const res = await fetch(`/api/dev/token?${query}`);
  const { token } = await res.json();
  try { sessionStorage.setItem(`fogon-token:${scope}`, token); } catch { /* modo privado */ }
  return token;
}

export async function api<T>(token: string, method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.code ?? 'HTTP_' + res.status, data.message ?? `Error ${res.status}`, data);
  return data as T;
}
