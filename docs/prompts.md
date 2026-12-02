# Cómo se dirigió a la IA

Herramienta: Claude (Opus), en una sesión con acceso a terminal, Postgres y Redis locales y un Chrome sin cabeza para capturas.

## Pedido inicial
Se le pasó el PDF del enunciado con la instrucción de resolver la prueba completa, bajando las skills de diseño frontend.

## Decisiones que se tomaron en la conversación
- Escenario: el evaluador no indicó; se eligió el B y se dejó escrito en el README.
- Stack: React + TypeScript + Vite; Node + TypeScript + Fastify; PostgreSQL; Redis para presencia.
- Diseño visual: skill `frontend-design`. Concepto "riel de comandas": tickets de papel térmico colgados de un riel de acero; color por punto del fuego (brasa = nueva, fuego = en cocina, verde = lista).

## Cómo se trabajó
1. Reglas puras primero (orden, tienda, horario, monitor) con sus pruebas, antes de cualquier endpoint.
2. Cada falla del enunciado se convirtió en un escenario ejecutable de `make chaos` y se corrió contra el sistema real, no solo contra pruebas unitarias.
3. La terminal y la consola se revisaron con capturas de un navegador real y quedaron cubiertas por las pruebas de punta a punta de `e2e/` (Playwright).
4. Las instrucciones permanentes quedaron en `CLAUDE.md`.
