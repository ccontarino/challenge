# CLAUDE.md: instrucciones para trabajar en este repo con Claude

## Contexto
Prueba técnica Full Stack Senior de Fogón, Escenario B: Cocina en Línea. El enunciado está en `docs/enunciado.md` (resumen) y manda sobre todo lo demás. Lo que se evalúa: decisiones y sus costos, comportamiento ante fallas, que otro pueda operar y extender, claridad.

## Reglas del código
- Las reglas de negocio son **funciones puras** en `backend/src/domain/` con su prueba en `backend/test/`. Los servicios solo cargan datos, llaman a la regla y escriben el resultado en una transacción.
- Todo cambio de estado de una tienda pasa por `runStoreCommand` y deja entrada en `store_timeline` en la misma transacción.
- Todo cambio de una orden pasa por `publish()`: fila en `store_feed` + `pg_notify`, dentro de la transacción.
- Nada de "apagado" por omisión: una clave de configuración ausente usa `SAFE_DEFAULTS`.
- Ante la duda entre actuar y no actuar con datos dudosos, el monitor **no actúa** y alerta.
- Horas siempre en la zona de la tienda (`domain/schedule.ts`), nunca la del servidor.
- Textos de interfaz y mensajes de error en español, en voz activa, diciendo qué pasó y qué hacer.

## Cómo verificar un cambio
1. `make test-local` (o `make test`).
2. Si toca ingesta, acciones, presencia o monitor: `make chaos-local ONLY=<n>` para la falla afectada.
3. Si toca la terminal o la consola: `make e2e` (o `make e2e-local`) y mirar el reporte.
4. No dar algo por hecho sin haberlo corrido.

## Lo que no se delega
Ver AI_LOG.md, sección "Qué no delegué".
