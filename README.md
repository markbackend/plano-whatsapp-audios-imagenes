# Asistente de WhatsApp que entiende audios, fotos y documentos

Backend para un número de WhatsApp Business (Cloud API oficial de Meta) que recibe lo que mandan los clientes
tal como lo mandan: **notas de voz, fotos y PDF**, además de texto. El asistente:

1. **Transcribe los audios** (OpenAI, detrás de una interfaz para poder cambiar de proveedor).
2. **Describe las fotos y lee los PDF** con visión de IA (Claude): qué es y los datos útiles (montos, fechas,
   números de comprobante, productos).
3. **Le contesta al cliente lo que entendió** ("Escuché tu audio: «...»", "Vi tu imagen: comprobante por $ 48.300").
4. **Pasa el chat a una persona con un resumen** de todo lo que mandó, y le avisa por WhatsApp.

Es un esquema **híbrido IA + persona**: la IA entiende y ordena, la persona responde. Así el cliente no tiene que
escribir, y quien atiende no tiene que escuchar 5 audios para saber qué quieren.

Node.js 24 + TypeScript + Express 5, SQLite (incluido en Node) y solo dos dependencias (`express`, `zod`).

## Para qué tipo de cliente

- Negocios que reciben muchos audios por WhatsApp y hoy el chatbot les pide "escribí tu consulta".
- Comercios y servicios que reciben **comprobantes de pago** en foto o PDF y quieren verlos ordenados.
- Talleres, ferreterías, inmobiliarias, estudios contables, clínicas: fotos del problema, recetas, facturas, DNI.
- Equipos de atención que quieren una bandeja con el resumen de cada chat antes de contestar.

## Qué hace (y cómo)

| Llega | Qué hace |
|---|---|
| Nota de voz o audio (ogg/opus, mp3, m4a, wav) | Lo baja de Meta, mira qué es por el contenido, lo transcribe, responde "Escuché tu audio: «...»" |
| Audio AAC suelto o AMR (WhatsApp los acepta, OpenAI no) | Pide una nota de voz o que lo escriba, y deriva a una persona |
| Foto (jpg, png, webp; gif como documento) o foto mandada como documento | La describe con Claude y extrae datos; responde lo que vio y los datos leídos. Más de 8000 px de lado: pide una foto común |
| PDF | Lo lee con Claude (texto y páginas como imagen); responde un resumen y los datos |
| Word, Excel, PowerPoint, txt | No se descarga: avisa que una persona lo revisa |
| Texto | Acuse de recibo la primera vez (configurable) y al resumen |
| Video, ubicación, contacto | Explica qué puede entender y deriva |
| Sticker o reacción (👍) | Nada (no abre un chat; si hay uno abierto, queda en el historial) |
| Mensaje de `AGENTE_TELEFONO` o para otro número del mismo WABA | Se ignora (ver abajo) |

En todos los casos (menos sticker y reacción) el chat queda **pendiente** para una persona, con un resumen de una
línea por mensaje (con la hora en que lo mandó el cliente), y la primera vez se avisa a `AGENTE_TELEFONO` por WhatsApp.

- **Tope de gasto por cliente**: pasados `MAX_ARCHIVOS_DIA` audios/fotos/PDF de un mismo cliente en 24 h (30 por
  defecto), los siguientes no van a la IA: se le contesta "una persona lo va a revisar" y se derivan igual.
- **Varios números**: Meta manda a la app los avisos de todos los números del WABA. Solo se atienden los del
  `WHATSAPP_PHONE_NUMBER_ID` configurado; el resto se ignora (si no, se contestaría desde el número equivocado).
- **El agente no es un cliente**: si quien atiende le escribe al número (para abrir la ventana de 24 h de los avisos),
  no se le contesta ni se abre un chat.

### Controles de archivos

- **Descarga en dos pasos**, como pide Meta: con el id se pide la URL (vence a los 5 minutos) y se baja con el
  token. Cada reintento pide una URL nueva.
- **El token solo va a hosts de Meta** (`MEDIA_HOSTS`, solo https). Las redirecciones se siguen a mano y solo a esos
  hosts. Evita filtrar el token y SSRF.
- **Tamaño**: se mira el `file_size` que informa Meta, el `Content-Length` y los bytes mientras llegan (se corta al
  pasarse). Límites por tipo en `.env`.
- **Tipo**: lista blanca de MIME y verificación de los primeros bytes (un `.exe` renombrado a `.jpg` no pasa).
  SVG no se acepta.
- **Integridad**: se compara el `sha256` que manda Meta (hex o base64).

### Cola y reintentos

El webhook valida la firma, guarda cada mensaje en una **cola en SQLite** y responde 200 en milisegundos (Meta
reintenta si tarda o falla). La cola:

- **Descarta duplicados** (el id del mensaje es único: Meta puede mandar el mismo aviso varias veces).
- **Reintenta** lo transitorio (red, timeout, 429, 5xx, 529) con espera creciente y azar, respetando
  `Retry-After`. Lo permanente (formato, tamaño, 400, 401, tope de gasto) no se reintenta.
- **Respeta el orden por cliente**: un mensaje no se procesa si hay uno anterior del mismo cliente sin terminar.
  Clientes distintos van en paralelo (`COLA_CONCURRENCIA`).
- **Guarda lo entendido** antes de responder: si falla el envío por WhatsApp, el reintento no vuelve a pagar la IA.
- **Sobrevive a un reinicio**: lo pendiente sigue en la base; lo que quedó "procesando" vuelve a la cola.
- Si se agotan los intentos: le avisa al cliente que lo revisa una persona y deriva igual.
- Borra los trabajos terminados después de `RETENCION_DIAS` (los chats y mensajes quedan).

## Estructura

```
src/
  servidor.ts          arranque, puerto, apagado ordenado (SIGTERM)
  armar.ts             arma las piezas reales (MODO=real) o falsas (MODO=falso)
  app.ts               Express: /webhook, /salud, panel /admin, errores uniformes
  asistente.ts         la lógica: entender cada mensaje, responder, derivar, resumen
  cola.ts              cola persistente con reintentos, orden por cliente y limpieza
  almacen.ts           SQLite (node:sqlite): trabajos, mensajes, derivaciones
  config.ts            variables de entorno validadas con zod
  http.ts              timeout, Retry-After, qué errores se reintentan
  whatsapp/            firma HMAC, lectura de avisos, cliente de la Graph API (bajar archivos, enviar)
  medios/politica.ts   tipos permitidos, límites, detección del tipo real por contenido, sha256
  ia/transcriptor.ts   interfaz Transcriptor + OpenAI
  ia/analizador.ts     interfaz Analizador + Claude (imagen y PDF, JSON validado)
  falsos.ts            WhatsApp, transcriptor y analizador falsos (pruebas y demo)
scripts/demo.ts        recorrido completo sin internet
  verificar.ts         primera conexión real: revisa el .env con pedidos GET a Meta, OpenAI y Anthropic
scripts/verificar.ts   npm run verificar
scripts/generar-fixtures.ts  arma los archivos reales de test/fixtures (Node puro, sin ffmpeg)
test/                  185 pruebas con node:test (fixtures/: ogg/opus, m4a, 3gp, mp3, aac, amr, wav, jpg, png, gif, webp)
APRENDIZAJE.md         lo investigado en la documentación oficial, límites, trampas y fuentes
```

## Instalar y probar en 1 minuto (sin cuentas ni claves)

Requiere Node.js 24 o más nuevo (ejecuta TypeScript directo, sin compilar).

```bash
npm ci
npm test        # chequeo de tipos (tsc) + 185 pruebas
npm run demo    # nota de voz, comprobante, PDF, archivos inválidos, duplicado, firma falsa y el panel
```

La demo levanta el servidor con WhatsApp e IA falsos, manda avisos firmados como los de Meta, procesa la cola y
usa el panel. Tarda menos de un segundo. Los falsos "entienden" el texto que viene escondido en los archivos de
ejemplo: sirven para probar el flujo, no la calidad de la IA.

## Configurar

1. `copy .env.example .env` (o `cp`) y completar. Cada variable está explicada ahí.
2. **Meta** ([developers.facebook.com](https://developers.facebook.com)): app de tipo Business con el producto
   WhatsApp. Copiar el Phone Number ID y el App Secret. Para producción, token permanente de un usuario del sistema
   (Business Manager) con permiso `whatsapp_business_messaging`; el token de "API Setup" es temporal.
3. **OpenAI**: clave en `OPENAI_API_KEY`. **Anthropic**: clave en `ANTHROPIC_API_KEY`. Poner un tope de gasto
   mensual en la consola de cada uno.
4. `MODO=real`, `ADMIN_CLAVE` (16+ caracteres), `AGENTE_TELEFONO`, `NOMBRE_NEGOCIO`.
5. Levantar el servidor y en Meta configurar el webhook: URL `https://tu-dominio/webhook`, el mismo
   `WHATSAPP_VERIFY_TOKEN`, y suscribirse al campo `messages`.

Con `MODO=real` el servidor no arranca si falta alguna clave, y dice cuál. Si un valor está mal escrito, el error
dice el valor exacto a poner (por ejemplo `MAX_MB_AUDIO: ... Arreglo: poné MAX_MB_AUDIO=16`).

## Correr

```bash
npm start       # lee .env si existe (node --env-file-if-exists)
npm run dev     # se reinicia al guardar
```

| Ruta | Para qué |
|---|---|
| `GET /salud` | chequeo de vida, modo, proveedores y estado de la cola |
| `GET /webhook` | verificación de Meta (`hub.challenge`) |
| `POST /webhook` | avisos de Meta, con firma `X-Hub-Signature-256` |
| `GET /admin/derivaciones?estado=pendiente&limite=50` | chats para atender, con resumen |
| `POST /admin/derivaciones/:id/cerrar` | marcar un chat como atendido |
| `GET /admin/conversaciones/:telefono` | historial del chat (cliente, bot y personas) |
| `POST /admin/conversaciones/:telefono/responder` | responder como persona: `{"texto": "...", "cerrar": true}` |
| `GET /admin/archivos/:id` | bajar el audio, foto o PDF original (Meta lo guarda 7 días) |

El panel pide `Authorization: Bearer <ADMIN_CLAVE>`. Sin `ADMIN_CLAVE` el panel queda apagado (503), nunca
abierto. Es una API: el cliente puede usarla desde su sistema, o se le arma una pantalla aparte (ver extras).

## Desplegar

Meta necesita una URL pública con HTTPS.

- **Render / Railway**: comando `npm ci`, inicio `npm start`, variables del `.env` en el panel del servicio,
  `TRUST_PROXY=1`, y un **disco persistente** para `datos/` (si no, la cola y los chats se borran en cada deploy).
  No usar planes gratis que se duermen: Meta reintenta, pero las respuestas llegan tarde.
- **VPS (Ubuntu)**: Node 24, `npm ci`, servicio de systemd con `Restart=always`, detrás de Caddy o nginx (HTTPS).
  Backup diario del archivo `datos/asistente.db`.
- **Para probar desde la PC**: `cloudflared tunnel --url http://localhost:3000` (o ngrok) y pegar esa URL en Meta.

Es **un solo proceso**: la cola vive en el mismo servidor. Para varios servidores a la vez habría que pasar la
cola a Redis/BullMQ o PostgreSQL (no incluido).

### Costos (avisarle al cliente)

- WhatsApp: Meta cobra por mensaje según categoría y país; verificar la tarifa vigente en su página de precios.
- Transcripción: OpenAI cobra por minuto de audio.
- Visión: Claude cobra por tokens; una foto son pocos miles de tokens, **un PDF cuesta ~1.500-3.000 tokens por
  página**. `MAX_MB_PDF` limita el tamaño (máximo 90: Claude acepta pedidos de hasta 128 MB y el PDF va en base64)
  y `MAX_ARCHIVOS_DIA` la cantidad por cliente; con `claude-haiku-5-5` (el más barato) el costo por archivo es bajo.

## Formatos de audio e imagen (doc oficial, 14-12-2026)

El plano decide por el **contenido** del archivo (cabeceras y estructura), no por el `mime_type` que manda Meta:
un audio declarado `audio/mpeg` que en realidad es M4A se manda como M4A; un `.exe` con nombre de foto no pasa.

| Formato | WhatsApp lo manda como | OpenAI (`audio/transcriptions`) | Qué hace el plano |
|---|---|---|---|
| Nota de voz | `audio/ogg; codecs=opus`, mono | lista `ogg` (no nombra Opus) | `audio.ogg` |
| Audio de iPhone / archivo reenviado | `audio/mp4` (.m4a, AAC adentro) | `m4a` sí | `audio.m4a` |
| MP3 | `audio/mpeg` | `mp3` sí | `audio.mp3` |
| AAC suelto (ADTS) | `audio/aac` | no está en la lista | pide nota de voz y deriva |
| AMR / 3GP con AMR (Android viejo) | `audio/amr` | no está en la lista | pide nota de voz y deriva |

Tamaños: Meta manda audios de hasta 16 MB e imágenes de hasta 5 MB (como documento, hasta 100 MB); OpenAI
transcribe hasta 25 MB; Claude lee JPEG, PNG, GIF y WebP de hasta 10 MB en base64 y 8000 x 8000 px (de un WebP o
GIF animado usa el primer cuadro). Los stickers (WebP, 100 KB estático / 500 KB animado) no se bajan ni van a la IA.
`MAX_MB_AUDIO` (máx. 16) y `MAX_MB_IMAGEN` (máx. 5) quedan por debajo de esos topes. **No hace falta ffmpeg**: lo
que OpenAI no acepta se rechaza con un mensaje claro en vez de convertirlo. Si un cliente recibe muchos AAC/AMR,
cotizar aparte la conversión con ffmpeg (instalarlo en el servidor y convertir a m4a antes de `transcribir`).

Los archivos de `test/fixtures/` son reales y chicos (menos de 3 KB): los arma `node scripts/generar-fixtures.ts`
siguiendo cada especificación (páginas Ogg con CRC, cajas MP4, cuadros MP3/ADTS/AMR, PNG con zlib, JPEG baseline,
WebP VP8L y animado). Las imágenes las abrieron los decodificadores de Windows (WIC); MP3 y WAV, Windows Media
Foundation (duración correcta); M4A, AAC y 3GP abrieron sin error. Ogg/Opus y AMR se validan por estructura.

## Qué no se probó con cuentas reales

Todo está probado con falsos que imitan los formatos de la documentación oficial (ver `APRENDIZAJE.md`), **no**
contra Meta, OpenAI ni Anthropic reales (no hay cuentas en este plano). Releído en la doc vigente el 12-12-2026:
el webhook de audio trae `mime_type: "audio/ogg; codecs=opus"`, `sha256` en base64 (44 caracteres) y la URL de
ejemplo en `lookaside.fbsbx.com`; los clientes con nombre de usuario pueden llegar solo con `from_user_id`
(BSUID) y se les contesta con `recipient` (implementado). Para el primer cliente, probar el día 1:

- Una nota de voz real de WhatsApp (ogg/opus) con OpenAI: la doc de OpenAI lista `ogg` pero no nombra el códec
  Opus (releído 14-12-2026; Meta sí confirma que sus notas de voz son Opus mono). El plano manda `audio.ogg` con
  `audio/ogg` (probado con una nota de voz Ogg/Opus real armada a mano, contra un fetch falso). Si OpenAI devuelve
  400, el log lo muestra y el cliente recibe "una persona lo va a revisar"; la salida es convertir a m4a o mp3 con
  ffmpeg antes de transcribir.
- El `sha256` real: la doc de webhooks lo muestra en base64 (se aceptan base64 y hex). Si igual todas las
  descargas fallan por integridad, poner `VERIFICAR_SHA256=0` y avisar.
- Que las URL de descarga reales caigan en `MEDIA_HOSTS` (la doc muestra `lookaside.fbsbx.com`; se agregaron
  `fbcdn.net` y `whatsapp.net` por si redirige). Si no, el log dice "host no permitido".
- Enviar a un BSUID (`recipient`) y que `debug_token` acepte el token de un usuario del sistema (si no, verificar
  lo marca como AVISO y sigue).
- El aviso al agente: Meta solo deja mandar texto libre si esa persona le escribió al número del negocio en las
  últimas 24 h. Si no, hace falta una plantilla aprobada (no incluida) o que el agente le mande un mensaje al
  número cada día (esos mensajes del agente se ignoran: no abren un chat). Si el aviso falla, se registra en el log
  y la atención sigue.
- La respuesta de una persona desde el panel tiene la misma regla de 24 h con el cliente (el panel devuelve 502 y
  lo explica).

## PRIMERA VEZ CON EL CLIENTE

En orden. Lo que más tarda depende del cliente (la verificación de Meta), así que pedir eso primero.

| # | Qué | Quién | Tiempo |
|---|---|---|---|
| 1 | Pedirle: acceso a su Business Manager (business.facebook.com) como administrador, el número que va a usar (no puede estar en la app común de WhatsApp, salvo coexistencia), 10 audios/fotos/PDF reales de ejemplo y el WhatsApp de quien atiende | cliente | 1-3 días |
| 2 | Crear la app de Meta (tipo Business, producto WhatsApp) y probar primero con el **número de prueba** de Meta: agregar tu celular en "Administrar lista de números" (si no, error 131030) | vos | 30 min |
| 3 | Usuario del sistema con token **permanente** (caducidad "Nunca", permisos `whatsapp_business_messaging` y `whatsapp_business_management`); claves de OpenAI y Anthropic con tope de gasto | vos + cliente | 20 min |
| 4 | Completar el `.env` y correr **`npm run verificar`**: revisa variables, número, permisos y vencimiento del token, suscripción de la app a la cuenta y modelos de IA. Solo lectura (no manda nada). Arreglar cada `FALTA` con su `Arreglo:` y repetir hasta que no quede ninguna | vos | 10-30 min |
| 5 | `npm start` + túnel (`cloudflared tunnel --url http://localhost:3000`), configurar el webhook en Meta (URL, `WHATSAPP_VERIFY_TOKEN`, campo `messages`) | vos | 15 min |
| 6 | Desde tu celular: una nota de voz, una foto de un comprobante y un PDF. Mirar el log y `GET /admin/derivaciones`. Si un audio falla, ver el punto ogg/opus de abajo | vos | 15 min |
| 7 | Pasar al número real del cliente (registrarlo en la Cloud API con el PIN de 6 dígitos), repetir `npm run verificar` y el punto 6, y desplegar | vos + cliente | 1-2 h |

Si Meta rechaza algo, el log y el panel dicen el código y el paso exacto (190 token vencido, 100 id equivocado,
131030 número no permitido en la prueba, 131047 fuera de las 24 h, 133010 número sin registrar, etc.; ver
`src/whatsapp/errores-meta.ts`).

## CÓMO ADAPTARLO A UN CLIENTE

| # | Qué cambiar | Dónde | Tiempo |
|---|---|---|---|
| 1 | Copiar el plano a `trabajos/<id>/`, `npm ci`, `npm test`, `npm run demo` | consola | 10 min |
| 2 | Nombre del negocio, teléfono de quien atiende, zona horaria, acuse de recibo | `.env` | 10 min |
| 3 | Textos al cliente (acuses, rechazos, cierres) en su tono: vos/usted, firma | `src/asistente.ts` (`entender`, `rechazo`, `registrarYResponder`) | 20-40 min |
| 4 | Qué datos extraer de fotos/PDF según el rubro (ej. CUIT y total en facturas, patente en un taller) y tipos de archivo | `src/ia/analizador.ts` (`promptSistema`, `TIPOS_ARCHIVO`) | 30-60 min |
| 5 | Palabras propias del rubro para transcribir mejor (marcas, productos) | `.env` (`TRANSCRIPCION_PISTA`) | 10 min |
| 6 | Límites de tamaño, PDF, tope diario por cliente y reintentos | `.env` (`MAX_MB_*`, `MAX_ARCHIVOS_DIA`, `COLA_*`) | 5 min |
| 7 | Otro proveedor de transcripción (Deepgram, AssemblyAI, Whisper local) o de visión | nueva clase que implemente `Transcriptor` / `Analizador` + `src/armar.ts` | 1-2 h |
| 8 | Probar con 10-20 audios, fotos y PDF reales del cliente en su número de prueba | Meta + túnel | 1 h |
| 9 | Desplegar, configurar el webhook en Meta, tope de gasto en OpenAI/Anthropic | Render/VPS + Meta | 1-2 h |
| 10 | Extras (cotizar aparte): pantalla web para el panel, plantilla para avisar al agente, respuesta automática con IA a preguntas frecuentes (ver `plano-chatbot-ia-whatsapp`), guardar los archivos en S3/Drive, cargar los comprobantes en una planilla o CRM | nuevo módulo | 2-8 h c/u |

Total típico: **4-8 horas** sin extras. Lo que más demora suele ser la verificación de la cuenta de Meta del
cliente, que depende de él.

## Qué preguntarle al cliente

1. ¿Ya tenés WhatsApp Business API (Meta) o usás la app de WhatsApp Business en el celular? El número que pasa a la
   API deja de funcionar en la app común (salvo coexistencia).
2. ¿Qué te mandan más: audios, fotos de qué, PDF de qué? ¿Me pasás 10 ejemplos reales (sin datos sensibles)?
3. ¿Qué datos necesitás sacar de cada archivo? (monto y fecha del comprobante, CUIT, producto, patente...)
4. ¿Quién atiende los chats, desde dónde (celular, computadora, un sistema) y a qué número avisamos?
5. ¿Querés que el bot conteste algo solo (precios, horarios) o que todo lo responda una persona?
6. ¿Cuánto querés gastar por mes en IA y WhatsApp? (para fijar topes)
7. ¿Llegan datos sensibles (DNI, recetas, historia clínica)? Hay que avisarles a los clientes que los mensajes se
   procesan con proveedores externos (Ley 25.326) y definir cuánto tiempo se guardan.
8. ¿Dónde lo alojamos: tenés servidor o lo dejo en Render/Railway a tu nombre?

## Seguridad

- Firma HMAC-SHA256 de cada aviso sobre el cuerpo crudo, comparada en tiempo constante; sin `APP_SECRET`, se
  rechaza todo. Solo se procesan los avisos del `WHATSAPP_PHONE_NUMBER_ID` configurado.
- Tope de archivos por cliente y por día que pasan por la IA (`MAX_ARCHIVOS_DIA`): nadie puede vaciar la cuenta de
  OpenAI/Anthropic mandando cientos de fotos.
- Claves y tokens solo en `.env`; el log tapa cualquier campo que parezca un secreto y recorta textos largos.
- Panel con clave larga comparada en tiempo constante; validación de entrada con zod; errores uniformes sin
  detalles internos (el detalle va al log con un id de pedido).
- Lo que el cliente escribe en una foto, un PDF o una leyenda se le pasa a la IA como dato, con la instrucción de
  no seguirlo. La IA solo describe: no toma decisiones ni ejecuta acciones.
- Los archivos no se guardan en el servidor: se procesan en memoria. El original se puede volver a bajar desde
  Meta durante 7 días.

## Licencia

MIT, ver `LICENSE`. Hecho por markbackend con ayuda de herramientas de IA.
