# Fogón: Cocina en Línea (Escenario B)

La terminal web con la que la cocina de un restaurante recibe y atiende órdenes en vivo, y el monitor que decide si una tienda sigue presente o hay que pausarla.

> **Escenario elegido.** El enunciado dice que el evaluador indica el escenario; no recibí indicación, así que elegí el **B**. Es el de nivel alto y el que más pesa del lado del frontend (terminal en vivo, varias pestañas, reconexión, alarma), que es el foco del puesto. Decisión tomada y escrita, como pide el enunciado.

## Levantarlo

Requisitos: Docker con Compose v2. Nada más: sin cuentas de nube.

```bash
make up        # docker compose up -d --build; migra y siembra 60 tiendas en AR, CO y MX
open http://localhost:3000
```

- **Terminal de cocina:** http://localhost:3000/#/terminal/AR-001. Tocá la pantalla una vez para que el navegador deje sonar la alarma; si no, lo avisa.
- **Consola de operaciones:** http://localhost:3000/#/ops
- `make down` detiene; `make reset` también borra los datos; `make seed` vuelve a sembrar.

Los umbrales vienen cortos para la demo: aviso a los 20 s de silencio, pausa a los 40 s, freno al 30 % por país, vencimiento de órdenes a los 90 s. En producción serían minutos (DESIGN §5). Se cambian en caliente con `PUT /api/ops/monitor/config/<default|país>`.

## Pruebas, demo y fallas

| Comando | Qué hace | Tiempo |
|---|---|---|
| `make test` | 36 pruebas del backend (máquinas de estado, horario por zona, monitor y freno) y 5 del frontend (tablero por versión, parser SSE) | segundos |
| `make demo` | recorrido feliz: entran órdenes, se aceptan, rechazan, cancelan, autoaceptan; pausa y reapertura | ~30 s |
| `make chaos` | provoca las 8 fallas pedidas y verifica cada resultado; imprime PASA/FALLA | ~6 min |
| `make chaos ONLY=1,3` | solo algunas | |
| `make chaos-full` | igual, con el monitor detenido 10 minutos (por defecto, 60 s) | ~15 min |
| `make sim ARGS="--store AR-001 --orders 20 --dup 10 --burst"` | simulador con parámetros (ver `backend/src/sim/simulator.ts`) | |
| `make e2e` | opcional: navegador real con Playwright; dos pestañas, una alarma, aceptar a la vez, 60 s sin red | ~1,5 min |

`make chaos` corre en el contenedor `tools`, que usa el socket de Docker para detener y arrancar `redis` y `monitor`.

Sin Docker (Postgres 16 y Redis nativos): `make local-up`, `make test-local`, `make demo-local`, `make chaos-local`.

## Qué quedó hecho

Todo el núcleo obligatorio (1 a 10) y las 8 fallas de `make chaos`:

1. Simulador con duplicados, desorden, retraso, ráfagas y cancelación anticipada.
2. Ingesta al menos una vez: `inbox` por `eventId`, lápida para cancelaciones tempranas.
3. Ciclo de la orden con acciones idempotentes, errores claros y vencimiento a los N s.
4. Terminal con tablero por estado vía SSE (ADR 0001), alarma Web Audio con franja si el navegador la bloquea, autoaceptación por tienda.
5. Varias pestañas y dispositivos: una sola alarma (ADR 0003), sin acciones dobles (ADR 0005), reconexión sin pérdida ni duplicados.
6. Presencia: conectada, en silencio, pausa automática, pausa manual, suspendida.
7. Monitor con aviso, pausa, reactivación solo de pausas automáticas, horario en la zona de cada tienda.
8. Freno anticipado por país (ADR 0004) y falla cerrada al no poder leer señales; decisiones por dependencia en DESIGN §4.
9. Bitácora con actor, causa y evidencia; los intentos rechazados también quedan.
10. Consola con tiendas por estado, línea de tiempo, alertas, salud del monitor y acciones de pausar, suspender y levantar.

Extensiones opcionales hechas: monitor en varias réplicas sin acciones dobles (candado consultivo de Postgres); umbrales por país en caliente donde una clave ausente nunca significa "apagado".

## Qué no quedó hecho y por qué

- **Alerta por worker de vencimientos caído.** Si cae, las órdenes vencen tarde pero vencen. Agregarla es repetir el patrón del vigilante del monitor.
- **Dead man's switch fuera de Postgres.** Si cae Postgres, el vigilante tampoco puede abrir alertas. En producción iría una señal externa (Alertmanager, Healthchecks).
- **Retención del feed y la bandeja.** Crecen sin límite; ver DESIGN §5.
- **Extensiones no hechas:** pausa de producto en un catálogo externo y tablero de métricas.
- **Cola de acciones sin red.** Fuera a propósito: aceptar una orden sin saber su estado real es peor que esperar.
- **TypeScript en producción.** Los procesos corren con `tsx` en vez de compilar a JS; alcanza para la prueba, en producción se compila.

## Estructura

```
backend/src/domain     reglas puras: orden, tienda, horario, monitor (+ test/)
backend/src/services   ingesta, acciones, presencia, bitácora y alertas
backend/src/api        Fastify, feed SSE, vigilante del monitor
backend/src/workers    vencimientos y monitor
backend/src/sim        simulador de órdenes y de flota
backend/src/chaos      make demo y make chaos
frontend/src           terminal (terminal/), consola (ops/), conexión, pestañas y alarma (lib/)
docs/adr               decisiones
CLAUDE.md, docs/prompts.md, AI_LOG.md   cómo se trabajó con la IA
```
