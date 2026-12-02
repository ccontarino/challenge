# AI_LOG

> **Borrador.** Las secciones 1 y 2 registran lo que pasó en la sesión con Claude. La sección 3 la escribe el candidato con sus propias palabras antes de entregar.

## 1. Cómo se repartió el trabajo

Claude escribió el código, las pruebas, `make chaos` y el primer borrador de DESIGN y de los ADR, a partir del enunciado y de las reglas de `CLAUDE.md`. El método fue: reglas puras y sus pruebas primero, después la base de datos y la API, después la terminal, y al final cada falla del enunciado como escenario ejecutable contra el sistema levantado. La terminal se revisó con capturas de un Chrome real. Prompts y decisiones en `docs/prompts.md`.

## 2. Tres veces que la IA se equivocó, y cómo se notó

1. **El freno contaba solo la pasada.** La primera versión del freno comparaba contra el Y % solo las pausas de la pasada actual, como dice literalmente el enunciado. Las 36 pruebas unitarias pasaban. `make chaos` (falla 6) la rompió contra el sistema real: con el 40 % de Colombia en silencio, los avisos quedaron repartidos por milisegundos entre dos pasadas y el monitor pausó 5 tiendas (25 %) y luego 3. El bug estaba en el modelo, no en el código. Se cambió a un freno anticipado que cuenta silenciosas más ya pausadas (ADR 0004) y se agregaron pruebas para el caso "cámara lenta". *Lección: las pruebas unitarias prueban lo que uno pensó; el caos prueba lo que pasa.*
2. **La terminal no se enteraba del corte de red.** La prueba en navegador (`scripts/e2e_browser.py`) cortó la red y la franja "sin conexión" no apareció: el flujo SSE ya abierto no se cae al instante cuando el navegador pasa a offline, y el detector de silencio esperaba 25 s. Se agregó el evento `offline` para cortar en el acto, y `online` para reconectar sin esperar el próximo reintento.
3. **El simulador de flota se quedaba con la alarma.** Al escribir `fleet.ts`, Claude reutilizó el endpoint de señal tal cual, y ese endpoint también reclama el arriendo de la alarma. Resultado: el dispositivo simulado de cada tienda era el "dueño" de la alarma y la tablet real nunca habría sonado. Se notó al releer el flujo de arriendo antes de correrlo; se agregó `wantsAlarm: false`.

Otros menores: parámetros SQL sin usar que Postgres rechaza (se separaron por transición); un candado de Web Locks que quedaba tomado por el doble montaje de React en modo estricto (se cancela con `AbortSignal`); un script local que no detenía los procesos nietos de `npx`.

## 3. Qué no delegué y por qué

*(A completar por el candidato.)*

- …
- …
