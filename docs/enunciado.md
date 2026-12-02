# Resumen del enunciado (Escenario B: Cocina en Línea)

Para tener a mano al trabajar con la IA. El PDF original manda.

- Fogón, marketplace de delivery en 3 países con zonas horarias distintas. Stack libre; todo levanta con `docker compose up` en una máquina limpia.
- Entregables: repo con historia real, README, DESIGN (máx. 4 páginas), 3 a 5 ADR, pruebas de reglas y fallas, `make demo`, `make chaos`, AI_LOG de una página.
- Núcleo: simulador con duplicados, desorden, retrasos y ráfagas; ingesta al menos una vez; ciclo de orden idempotente con vencimiento a los N s; terminal por estado con actualización sola y alarma con aviso si se bloquea el audio; autoaceptación; varias pestañas sin acciones dobles y una alarma; recuperación tras 60 s sin red; presencia con 5 estados; monitor con aviso, pausa y reactivación solo de pausas automáticas; freno al Y % por país y distinción "silencio" contra "no puedo leer"; bitácora con actor, causa y evidencia; consola de operaciones.
- Incidentes a hacer imposibles o visibles: dependencia con 401 por 9 días; error al guardar señales que pausó tiendas sanas; doble aceptación con dos pestañas; audio bloqueado; "quién apagó mi tienda y por qué".
- Fallas de `make chaos`: (1) ráfaga ×10, (2) cancelación antes que creación, (3) dos pestañas aceptan, (4) 60 s sin red, (5) cae el almacén de señales, (6) 40 % de un país en silencio, (7) monitor detenido 10 min, (8) tienda cerrada en silencio.
- Escala: 100.000 tiendas, 9 países, 30 M peticiones/día.
