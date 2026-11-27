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

## Revisión (27-nov-2026)

Revisión de alguien que no lo hizo: lectura completa de README, APRENDIZAJE y código; instalación limpia en
`salidas/revision` (`git clone` + `npm ci`, Node 24.20): 87/87 pruebas y demo OK siguiendo el README al pie de la
letra. Cada bug tiene su prueba en `test/revision.test.ts`, escrita antes del arreglo (fallaban 8; ahora pasan).

Bugs encontrados y arreglados:
1. **El agente tratado como cliente.** El README recomienda que quien atiende le escriba al número cada día para
   abrir la ventana de 24 h; ese mensaje abría un chat, le mandaba el acuse y se avisaba a sí mismo "chat nuevo".
   Ahora los mensajes de `AGENTE_TELEFONO` se ignoran en el webhook.
2. **Reacciones (👍) abrían un chat** y el bot contestaba "Recibí tu reacción...", y avisaba al agente. Ahora son
   silenciosas como los stickers (también la reacción quitada, que llega sin `emoji`).
3. **Avisos de otros números del mismo WABA** se procesaban y se contestaban desde el número configurado. Ahora se
   compara `metadata.phone_number_id` con `WHATSAPP_PHONE_NUMBER_ID`.
4. **Hora del resumen equivocada**: se guardaba la hora de procesamiento, no la del mensaje; tras un corte o un
   reintento el resumen mentía. Ahora el mensaje entrante guarda el `timestamp` de Meta.
5. **Emojis partidos**: `recortar` y el corte a 4096 del envío cortaban por unidades de JS y podían dejar medio
   emoji (carácter roto en WhatsApp). Ahora cortan por caracteres reales.
6. **`ZONA_HORARIA` inválida** pasaba la validación y el servidor se caía al arrancar con un `RangeError` sin decir
   qué variable estaba mal. Ahora la config lo dice.
7. **Sin tope de gasto por cliente**: alguien mandando cientos de fotos disparaba la IA sin límite. Nuevo
   `MAX_ARCHIVOS_DIA` (30 por defecto): los demás archivos los ve una persona.
8. **`MAX_MB_PDF` hasta 100** superaba el límite de Claude (128 MB por pedido; el PDF va en base64, +33%): todo PDF
   grande daba 400. Tope bajado a 90.

Documentación oficial verificada de nuevo (Anthropic, OpenAI, Meta): confirmado `anthropic-version: 2026-10-21`,
modelos `claude-*-5-5`, `gpt-transcribe` y la baja de los otros el 26-feb-2027, Graph `v27.0`, descarga en dos
pasos, firma, 131052, 4096 caracteres. Corregido en APRENDIZAJE: límites de Google Cloud (30/32 MB), dónde viene el
código `enforced_spend_limit_reached` (el código ya lo encontraba), WebP estático, sha256 del ejemplo en base64,
reacción quitada sin `emoji`.

Pruebas: antes 87/87; después 97/97. Son 10 nuevas: 8 fallaban antes de su arreglo, 1 cubre la reacción quitada
(se agregó con el bug 2 después de leer la doc) y 1 es de control (el número correcto sí se procesa). Demo OK. Sin secretos en el repo (`.env` ignorado,
solo `.env.example` vacío; las claves de las pruebas son textos de prueba).

Sigue sin probar: Meta, OpenAI y Anthropic reales (no hay cuentas), nota de voz ogg/opus real con OpenAI, hosts de
descarga reales, aviso al agente fuera de las 24 h.
