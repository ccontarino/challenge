import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from '../lib/db.js';

// Migraciones SQL planas, aplicadas en orden y una sola vez.
const dir = join(dirname(fileURLToPath(import.meta.url)), 'migrations');

async function main() {
  // Espera a que Postgres acepte conexiones (en compose arranca en paralelo).
  for (let i = 0; ; i++) {
    try { await pool.query('SELECT 1'); break; } catch (e) {
      if (i > 30) throw e;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  await pool.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  const done = new Set((await pool.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    if (done.has(file)) continue;
    const sql = readFileSync(join(dir, file), 'utf8');
    await pool.query('BEGIN');
    await pool.query(sql);
    await pool.query('INSERT INTO schema_migrations(name) VALUES ($1)', [file]);
    await pool.query('COMMIT');
    console.log(`migración aplicada: ${file}`);
  }
  await pool.end();
}

main().catch((e) => { console.error(e); process.exit(1); });
