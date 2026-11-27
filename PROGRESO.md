# Progreso del plano

- [x] Paso 0: carpeta vacía, se empieza de cero (2026-11-27).
- [x] Paso 1a: leída la guía (INDICE, 05, 07, 15) y el plano plano-chatbot-ia-whatsapp (firma HMAC, lectura de avisos).
- [x] Paso 1b: documentación oficial de Meta (media, webhooks), OpenAI (transcripción) y Claude (visión, PDF) → APRENDIZAJE.md.
- [x] Paso 2: código en src/ (config, http, whatsapp/, medios/, ia/, falsos, almacen, cola, asistente, app, armar, servidor). `tsc --noEmit` limpio.
- [x] Paso 3: 85 pruebas pasan (test/), demo `npm run demo` en ~0,3 s. Bugs encontrados: orden por cliente en la
      cola, `reloj: undefined` que rompía el servidor real (lo encontró la demo).
- [x] .env.example, .gitignore, LICENSE.
- [x] Paso 4: instalación limpia (npm ci, 85/85 + demo), servidor real con 8 pedidos (salud, verificación,
      webhook firmado, firma mala, panel con y sin clave; la cola procesó sola), revisar_entrega.py (3 valores de
      prueba que parecían secretos → constantes), relectura: archivo de audio rechazado no se podía ver en el
      panel, trabajos viejos guardados para siempre (ahora RETENCION_DIAS). 87 pruebas pasan.
- [x] Paso 5: README, PLANO.json, ESTADO.json. Segunda instalación limpia con el código final: 87/87, demo ok,
      revisar_entrega.py "sin problemas".
- [x] Paso 6: git init (main), identidad local markbackend, commit inicial y remote origin. Sin push.
