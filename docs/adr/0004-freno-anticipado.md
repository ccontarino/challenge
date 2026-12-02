# 0004. Freno de seguridad anticipado y por país

**Contexto.** Si en una pasada el monitor fuera a pausar más del Y % de las tiendas de un país, no debe actuar y debe alertar. La primera versión contaba solo las pausas de la pasada. `make chaos` (falla 6) la rompió: con el 40 % de Colombia en silencio, los avisos quedaron repartidos por milisegundos entre dos pasadas y el monitor pausó 5 tiendas en una (25 %) y 3 en la siguiente.

**Decisión.** El freno pregunta "¿cuántas terminarían pausadas si sigo?": tiendas abiertas de ese país ya en pausa automática **más** las que hoy están en silencio y van camino a la pausa, sobre todas las abiertas que vigila. Si supera `brakePct` y al menos `brakeMinStores`, no pausa ninguna, abre `BRAKE_ENGAGED:<país>` y anota "pausa retenida por el freno" en la bitácora de cada tienda afectada. Los avisos siguen: son visibilidad, no castigo. El freno es por país: un país roto no frena al resto.

**Alternativa descartada.** Contar solo la pasada, como dice literalmente el enunciado: deja pasar una caída masiva en cámara lenta.

**Consecuencias.** El freno salta antes de la primera pausa (en la prueba, a los 20 s en vez de a los 40 s). El mínimo de 3 evita que en un país chico una sola tienda caída active el freno. Los umbrales son por país y se cambian en caliente; una clave ausente usa el valor seguro, nunca "sin freno".
