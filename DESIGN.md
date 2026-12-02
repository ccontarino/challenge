# DESIGN: Cocina en Línea (Escenario B)

## 1. Vista general

```
             order.created / order.cancelled (al menos una vez)
 simulador ───────────────────────────────┐
                                          ▼
                                   ┌──────────────┐  inbox (dedupe por eventId)
 terminal web ── acciones ───────▶ │   API        │  orders (versión por fila)
 (React)      ◀─ SSE (feed) ────── │  Fastify     │──▶ store_feed (seq por tienda) ─ NOTIFY ─┐
     │        ── señal 5 s ──────▶ │              │                                          │
     │                             │  vigilante   │◀───────── LISTEN ────────────────────────┘
     │                             └──────┬───────┘
     │                                    │ HSET presence / lease de alarma
     │                                    ▼
     │                               ┌─────────┐         ┌──────────────────────────────┐
     │                               │  Redis  │◀─HGETALL│ monitor (1 líder, advisory    │
     │                               │presencia│         │ lock) → avisa / pausa /       │
     │                               └─────────┘         │ reactiva / frena + bitácora   │
     │                                                   └──────────────┬───────────────┘
 consola de operaciones ── sondeo 3 s ── API ── Postgres ◀──────────────┘
 worker: vence órdenes "new" pasados N s (una sentencia, SKIP LOCKED)
```

Procesos: `api` (HTTP, SSE, vigilante del monitor), `worker` (vencimientos), `monitor` (presencia), `fleet` (simulador de presencia de las 60 tiendas sembradas). Una sola imagen; el frontend compilado lo sirve la API (mismo origen, sin CORS).

## 2. Modelo de datos

| Tabla | Qué guarda | Clave de diseño |
|---|---|---|
| `stores` | estado guardado (`active`, `auto_paused`, `manual_paused`, `suspended`), horario por día ISO en zona de la tienda, `warned_at`, autoaceptación | "Conectada" y "en silencio" **no** se guardan: salen de la última señal al leer |
| `orders` | estado, `version`, `has_creation`, `expires_at` | `has_creation=false` = lápida de una cancelación que llegó primero |
| `inbox` | `event_id` PK + resultado | dedupe de entregas repetidas, en la misma transacción que el efecto |
| `store_feed` | `seq` global, foto completa de la orden + `version` | la terminal se reanuda desde un cursor y aplica por versión |
| `store_timeline` | tipo, de→a, actor (persona/monitor/ops), causa, evidencia JSON | responde "quién apagó mi tienda y por qué" |
| `alerts` | una abierta por clave, contador de ocurrencias | `MONITOR_STALE`, `PRESENCE_*`, `BRAKE_ENGAGED:<país>`, `MONITOR_CONFIG_INVALID` |
| `monitor_state` | `up_since`, `last_success_at`, resumen de la última pasada | lo lee el vigilante en otro proceso |
| `monitor_config` | umbrales por `default` o país, editables en caliente | clave ausente o inválida → valor seguro del código, nunca "apagado" |
| Redis `presence` | hash tienda → epoch ms (Lua: nunca retrocede) | separado de Postgres; ver ADR 0002 |
| Redis `alarm:<tienda>` | dispositivo que suena, TTL 15 s | ver ADR 0003 |

**Máquina de la orden.** `new → accepted(prep) → ready → delivered`; `new → rejected`; `new → expired` (worker); `new|accepted|ready → cancelled` (cliente). Repetir una acción ya ocurrida, o una que la orden ya superó en el camino feliz, devuelve 200 con `applied:false` y la orden actual. Saltar pasos devuelve 409 `INVALID_TRANSITION`; actuar sobre una cerrada, 409 `ORDER_CLOSED`. El vencimiento cuenta desde que **recibimos** la creación, no desde `occurredAt`: un evento demorado no debe llegar ya vencido.

**Máquina de la tienda.** El monitor solo pasa `active ↔ auto_paused`. La cocina pausa y reabre. Operaciones además suspende y levanta. Una suspensión no la levanta nadie más que operaciones. Cada cambio escribe su entrada de bitácora en la misma transacción; el monitor aplica con `expectedFrom` para no pisar un cambio humano ocurrido entre su foto y su escritura.

## 3. Decisiones y alternativas descartadas

| Decisión | Alternativa descartada | Por qué |
|---|---|---|
| SSE sobre `fetch` con foto + cursor + versión (ADR 0001) | WebSocket; `EventSource` nativo; sondeo | El canal es casi solo servidor→cliente; las acciones van por HTTP con su propia respuesta. `fetch` permite token en cabecera y detectar conexiones zombis con un reloj propio. |
| Presencia en Redis, órdenes en Postgres (ADR 0002) | Tabla `heartbeats` en Postgres | La señal es la escritura más frecuente del sistema y no vale lo que una orden. Separarla permite que "no puedo leer presencia" no tumbe las órdenes, y hace probable la falla 5. |
| Una alarma: Web Locks entre pestañas + arriendo en Redis entre dispositivos (ADR 0003) | Solo BroadcastChannel; "el primero que toca la orden" | Web Locks se libera solo al cerrar la pestaña. El arriendo cubre dos tablets. Si el arriendo no responde, suenan todas: mejor dos alarmas que ninguna. |
| Freno anticipado: cuenta silenciosas + ya pausadas (ADR 0004) | Contar solo las pausas de la pasada | `make chaos` mostró que con la regla por pasada se pausaban 5 tiendas y luego 3: la caída masiva se cuela en cámara lenta. |
| Idempotencia por estado destino (ADR 0005) | Cabecera `Idempotency-Key` con tabla de respuestas | Para acciones con un único destino, "ya estoy ahí" es la respuesta correcta, aun desde otra pestaña con otra clave. La ingesta sí usa clave (eventId). |
| Monitor = función pura + proceso delgado | Lógica en SQL o en el bucle | Cada regla tiene su prueba unitaria sin base de datos (`test/monitor.test.ts`). |
| Consola por sondeo cada 3 s | SSE también para la consola | Pocos usuarios, tolera segundos; no compite con las terminales. |

## 4. Modos de falla

| Falla | Cómo se detecta | Qué hace el sistema | `make chaos` |
|---|---|---|---|
| Evento repetido N veces | `inbox` PK | aplica una vez; responde `duplicate_event` | 1 |
| Cancelación antes que creación | fila sin `has_creation` | lápida cancelada; la creación completa datos y nunca pasa por `new` (no suena) | 2 |
| Dos pestañas o dispositivos aceptan | `SELECT … FOR UPDATE` + regla de destino | una aplica, la otra recibe 200 con la orden aceptada y un aviso amable | 3 |
| Terminal sin red | evento `offline`, error de `fetch`, 25 s sin ping | franja roja con cronómetro, botones deshabilitados; al volver: foto + flujo desde el cursor, sin duplicados | 4 (y `make e2e` en navegador) |
| Redis caído | error al leer | **falla cerrado**: no avisa ni pausa; alerta crítica; las órdenes siguen; la alarma **falla abierto** | 5 |
| Redis responde pero nadie escribe | la señal más fresca de toda la flota es vieja | igual que arriba (incidente "error al guardar la señal") | prueba unitaria |
| Silencio masivo en un país | silenciosas + pausadas > Y % | freno: ninguna pausa más, alerta, bitácora "retenida por el freno" en cada tienda | 6 |
| Monitor detenido | vigilante en la API: sin pasada exitosa en 20 s | alerta `MONITOR_STALE`; al volver, un aviso anterior a su arranque no habilita pausar: renueva el aviso y cuenta la gracia de nuevo | 7 |
| Tienda cerrada por horario | horario en su zona | ni aviso ni pausa | 8 |
| Dependencia con 401 sostenido (incidente 1) | toda excepción de lectura | alerta abierta con contador mientras dure; no se "acostumbra" en silencio | 5 |
| Umbral ausente o inválido | validación al leer | valor seguro + alerta `MONITOR_CONFIG_INVALID` | prueba unitaria |
| Dos réplicas del monitor | `pg_try_advisory_lock` | actúa una; si muere, Postgres suelta el candado | — |
| Audio bloqueado | `AudioContext.state` | franja "tocá para activar", título de pestaña con contador, cabecera marcada | `make e2e` |
| Worker de vencimientos caído | — (sin alerta: **pendiente**) | las órdenes vencen tarde pero vencen; la condición es `expires_at < now()` | — |
| Postgres caído | API 500, monitor sin pasadas | terminal muestra sin conexión; **hueco:** el vigilante también vive en Postgres; en producción iría un dead man's switch externo | — |

**Falla abierta o cerrada, por dependencia.** Presencia (Redis) → el monitor falla **cerrado** (no pausa). Arriendo de alarma → **abierto** (suenan todas). Configuración → valores seguros. Horario faltante → cerrada, por lo tanto sin pausa (cerrado). Postgres → nadie actúa.

## 5. Con 100 veces la carga / pregunta de escala

Supuesto: 100.000 tiendas en 9 países, 30 M peticiones/día (≈350/s de media, ≈1.500/s en pico). Con señal cada 5 s, solo la presencia serían 20.000/s: el primer cambio es subir el intervalo a 60 s con umbrales de minutos (≈1.700/s), que encaja en el presupuesto.

**Qué se rompe primero, en orden:**
1. **Crecimiento sin retención** de `store_feed` e `inbox`: crecen con cada orden y cada evento. → particionar por día y borrar a los 7 días; el cursor de la terminal ya tolera "foto nueva".
2. **Fan-out de LISTEN/NOTIFY**: cada nodo de API recibe los avisos de *todas* las tiendas. Va bien hasta decenas de nodos. → reemplazar por Redis Streams o NATS con un tema por país, y que cada nodo se suscriba solo a las tiendas que tiene conectadas. El contrato con la terminal (seq + foto + versión) no cambia.
3. **Monitor único y `HGETALL` de un hash gigante**: una pasada lee 100.000 tiendas. → un hash por país y un monitor por país (candado por país): también aísla fallas, un país roto no frena al resto.
4. **Conexiones SSE**: 100.000 conexiones largas. → nodos de API dedicados a SSE detrás de un balanceador con keep-alive largo; las acciones siguen en nodos HTTP comunes.
5. **Postgres de escritura única**: la ingesta y las acciones compiten. → réplica de lectura para la consola; ingesta por broker particionado por tienda con un consumidor que conserva la `inbox`.

**Qué sobrevive:** las máquinas de estado, `decideMonitorPass` y su freno, la idempotencia por `inbox` y por estado destino, el contrato foto + cursor + versión de la terminal, la bitácora y las alertas. Cambia el transporte y el almacenamiento, no las reglas.
