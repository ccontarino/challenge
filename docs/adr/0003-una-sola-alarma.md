# 0003. Una sola alarma por tienda: Web Locks entre pestañas, arriendo entre dispositivos

**Contexto.** Con dos pestañas o dos tablets de la misma tienda debe sonar una sola alarma. Si no suena ninguna, el cliente se queda sin comida; si suenan dos, molesta.

**Decisión.** Dos niveles. Dentro de un navegador, la pestaña líder es la que tiene el candado `navigator.locks` de la tienda; el navegador lo suelta solo al cerrarse la pestaña y otra lo toma. Solo la líder manda la señal de presencia y hace sonar la alarma; las demás muestran "la alarma suena allá". Entre dispositivos, la señal de presencia pide un arriendo en Redis (`SET NX PX 15000`, renovado con cada señal): el dispositivo que lo tiene suena. El simulador de flota manda señal sin pedir arriendo.

**Falla abierta.** Si el arriendo no responde (Redis caído, servidor inaccesible), cada dispositivo se considera dueño y suena. Sin Web Locks (navegador viejo), cada pestaña se considera líder.

**Alternativas descartadas.** Solo BroadcastChannel: no cubre dos dispositivos y la elección de líder a mano tiene carreras. "Suena el primero que reclama la orden": puede sonar en la tablet que está en la oficina.

**Consecuencias.** Al cerrar la pestaña que suena, la otra toma el relevo en menos de un segundo (otro dispositivo, en hasta 15 s). Las acciones no dependen de nada de esto: la idempotencia está en el servidor (ADR 0005).
