import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from './config.js';

// Token firmado de prueba (el enunciado no pide login real).
// Formato: base64url(payload).base64url(hmac-sha256). Es un JWT sin cabecera.

export type Principal =
  | { role: 'kitchen'; sub: string; storeId: string }
  | { role: 'ops'; sub: string };

const b64 = (s: string | Buffer) => Buffer.from(s).toString('base64url');

export function signToken(p: Principal): string {
  const body = b64(JSON.stringify(p));
  const sig = createHmac('sha256', config.tokenSecret).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifyToken(token: string | undefined): Principal | null {
  if (!token) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expected = createHmac('sha256', config.tokenSecret).update(body).digest();
  const given = Buffer.from(sig, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (p.role === 'kitchen' && typeof p.storeId === 'string') return p;
    if (p.role === 'ops') return p;
    return null;
  } catch {
    return null;
  }
}

export function canActOnStore(p: Principal, storeId: string): boolean {
  return p.role === 'ops' || p.storeId === storeId;
}
