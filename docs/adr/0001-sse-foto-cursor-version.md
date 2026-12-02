# 0001. Terminal en vivo: SSE sobre fetch, con foto, cursor y versión

**Contexto.** La terminal tiene que ver órdenes nuevas al instante, sobrevivir 60 s sin red sin perder ni duplicar, y funcionar con varias pestañas. El tráfico es casi todo del servidor al cliente; las acciones de la cocina son pocas y necesitan una respuesta propia (¿se aplicó o no?).

**Decisión.** Server-Sent Events leídos con `fetch` + `ReadableStream` (no con `EventSource`). Cada conexión empieza con una foto del tablero (`GET /board`, que devuelve el cursor del feed en la misma transacción) y sigue con `GET /stream?after=<cursor>`. Cada mensaje trae la foto completa de una orden y su `version`; el cliente solo aplica versiones mayores. Al reconectar se pide una foto nueva. El servidor manda un `ping` cada 10 s; sin datos durante 25 s, el cliente corta y reconecta. Las acciones van por `POST`.

**Alternativas descartadas.** WebSocket: el canal bidireccional no aporta y suma reconexión y latidos a mano. `EventSource`: no admite cabecera `Authorization` y su reintento es opaco. Sondeo: o es lento o carga el servidor, y la alarma tiene que sonar en segundos.

**Consecuencias.** Duplicados, desorden y solapes entre foto y flujo son inofensivos por construcción. La terminal no encola acciones sin red (aceptar una orden sin saber su estado real es peor que esperar). El token viaja en la cabecera. Costo: el feed crece con cada cambio y necesita retención (DESIGN §5).
