# 0002. Señales de presencia en Redis, separadas de las órdenes

**Contexto.** Cada terminal manda una señal periódica. Es la escritura más frecuente del sistema y la de menor valor individual: perder una se arregla con la siguiente. Dos incidentes vienen de esta zona: una dependencia del monitor devolvió 401 durante 9 días, y un error al guardar señales pausó tiendas sanas.

**Decisión.** Las señales viven en un hash de Redis (`presence`: tienda → epoch ms), escritas con un script Lua que nunca retrocede la marca. El monitor las lee con un solo `HGETALL` por pasada. Si Redis falla, el monitor **no actúa** y abre `PRESENCE_STORE_UNREADABLE`. Si Redis responde pero la señal más fresca de toda la flota es vieja, lo que falla es la escritura, no las tiendas: tampoco actúa y abre `PRESENCE_PIPELINE_STALE`.

**Alternativa descartada.** Una tabla `heartbeats` en Postgres. Funciona a esta escala, pero mezcla la carga más alta con la base de las órdenes, y "no puedo leer presencia" pasaría a significar "no hay órdenes".

**Consecuencias.** Las órdenes siguen funcionando con Redis caído. Redis corre sin persistencia: al volver arranca vacío y la regla de tubería sin datos impide pausar hasta que lleguen señales frescas. Costo: una pieza más que operar.
