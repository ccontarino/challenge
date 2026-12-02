# 0005. Idempotencia de acciones por estado destino

**Contexto.** Cada acción de la cocina debe ser idempotente. Con dos pestañas, la segunda en aceptar no debe ver un error confuso.

**Decisión.** Cada acción tiene un único estado destino. Dentro de una transacción con la fila bloqueada (`FOR UPDATE`), si la orden ya está en ese estado (o más adelante en el camino feliz), la respuesta es `200` con `applied:false`, la orden actual y un mensaje ("La orden ya está aceptada."). Las transiciones imposibles devuelven `409` con un código (`INVALID_TRANSITION`, `ORDER_CLOSED`) y la orden actual, para que la terminal se corrija sola. La ingesta, en cambio, sí deduplica por clave (`eventId` en `inbox`), porque ahí el mismo efecto puede venir de eventos distintos.

**Alternativa descartada.** Cabecera `Idempotency-Key` con tabla de respuestas guardadas: protege el reintento del mismo cliente, pero no el caso real (dos pestañas, dos claves distintas, misma intención) y suma una tabla.

**Consecuencias.** Las pestañas no necesitan coordinarse para ser correctas; la coordinación del cliente (bloquear el botón en las demás pestañas) es solo cortesía. Si el tiempo de cocina difiere entre las dos aceptaciones, gana el de la primera y la segunda lo ve en la respuesta.
