# Lo que aprendí antes de programar este plano

Fecha de la investigación: 27-nov-2026. Leído en la documentación oficial (las URL viejas redirigen a las nuevas:
`docs.anthropic.com` → `platform.claude.com/docs`, `platform.openai.com/docs` → `developers.openai.com`).

## 1. WhatsApp Cloud API (Meta): archivos que manda el cliente

Fuentes:
- Media: https://developers.facebook.com/docs/whatsapp/cloud-api/reference/media
- Webhooks (montaje): https://developers.facebook.com/docs/whatsapp/cloud-api/guides/set-up-webhooks
- Referencia de mensajes por tipo (audio, image, document, sticker, video):
  https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/audio (y `/image`, `/document`, `/sticker`, `/video`)
- Firma y reintentos de webhooks: https://developers.facebook.com/docs/graph-api/webhooks/getting-started

Qué aprendí:
- **Bajar un archivo son dos pasos.** El aviso trae el `id` del archivo.
  1. `GET https://graph.facebook.com/<versión>/<MEDIA_ID>?phone_number_id=<ID>` con `Authorization: Bearer <token>`
     → `{messaging_product, url, mime_type, sha256, file_size, id}` (`file_size` puede venir como texto).
     `phone_number_id` es opcional; si se manda, tiene que coincidir con el número que recibió el archivo.
  2. `GET <url>` **también con el token** (sin token falla). Devuelve el binario.
- **La URL vence a los 5 minutos.** Si se vence da 404: hay que volver a pedirla con el id. Por eso cada reintento
  del plano repite los dos pasos.
- **El id de un archivo que llegó por webhook dura 7 días** (los subidos por uno, 30 días). Después no se puede
  bajar: el panel del plano lo avisa.
- Tipos y tamaños máximos que acepta WhatsApp:
  - Audio, 16 MB: `audio/aac`, `audio/amr`, `audio/mpeg`, `audio/mp4`, `audio/ogg` (solo Opus, mono).
  - Imagen, 5 MB: `image/jpeg`, `image/png`, WebP estático (Meta lo pasa a JPEG); máx. 4096 px por lado.
  - Documento, 100 MB: PDF, texto, Word, Excel, PowerPoint.
  - Sticker: `image/webp` (100 KB estático, 500 KB animado). Video, 16 MB: `video/mp4`, `video/3gpp`.
  - Si el cliente manda algo de más de 100 MB llega un aviso con error `131052`.
- Campos de cada tipo en el aviso:
  - `audio`: `id`, `mime_type` (ej. `audio/ogg; codecs=opus`, ojo con el `; codecs=`), `sha256`, `voice`
    (`true` = nota de voz grabada en WhatsApp).
  - `image`: `id`, `mime_type`, `sha256`, `caption`. `document`: además `filename`. `sticker`: `animated`.
  - `sha256`: la doc solo dice "hash SHA-256", pero el ejemplo del aviso de imagen está en **base64**
    (`SfInY0gG...GUI=`). El plano acepta hex y base64.
  - `reaction`: `{message_id, emoji}`; si el cliente quita la reacción llega el aviso **sin** `emoji`. El plano no
    contesta reacciones ni abre un chat por ellas.
  - Cada cambio trae `value.metadata.phone_number_id`: el plano ignora los avisos de otros números del mismo WABA.
  - Desde el 12-nov-2025 Meta agrega de a poco un campo `url` en el aviso; no se puede contar con él.
  - `from`/`wa_id` pueden faltar: un cliente con nombre de usuario que no compartió el teléfono llega solo con
    `messages[].from_user_id` y `contacts[].user_id` = **BSUID** (ej. `US.13491208655302741918`: país ISO de 2
    letras, punto, hasta 128 letras/números; el BSUID "padre" lleva `ENT.` adelante). El plano usa `from` y si
    falta usa `from_user_id`. Para contestarle se manda `"recipient": "<BSUID>"` **sin** `to` (si van los dos, gana
    el teléfono); disponible desde julio de 2026; todo menos plantillas de autenticación (error 131062). El panel
    acepta teléfono o BSUID. Fuente (12-12-2026):
    https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids
- **Webhook**: firma `X-Hub-Signature-256: sha256=<hex>` = HMAC-SHA256 del cuerpo crudo con el App Secret.
  Hay que responder 200; si no, Meta reintenta (la página de WhatsApp dice "hasta 7 días", la general de Graph
  dice 36 horas) y **puede mandar el mismo aviso más de una vez**. Avisos de hasta 3 MB, hasta 1000 cambios
  por aviso. Ninguna página da un tiempo máximo en segundos: la regla es responder enseguida y procesar aparte.
- Versión de la Graph API: `v27.0` (salió el 4-nov-2026 según el changelog); queda configurable en `.env`.
- Texto de un mensaje: máximo 4096 caracteres.

> Revisión 27-nov-2026: se volvieron a leer las páginas oficiales. Se confirmaron `anthropic-version: 2026-10-21`,
> los modelos `claude-*-5-5`, `gpt-transcribe` (con `prompt`; las otras se apagan el 26-feb-2027), 25 MB y formatos de
> OpenAI, Graph `v27.0`, los dos pasos de descarga, 7 días y 5 minutos, la firma y el error 131052. Se corrigieron los
> datos de Google Cloud, el lugar del código de tope de gasto, WebP y el formato del sha256.

## 2. Transcripción de audio (OpenAI)

Fuentes:
- https://developers.openai.com/api/reference/resources/audio/subresources/transcriptions/methods/create
- https://developers.openai.com/api/docs/guides/speech-to-text

Qué aprendí:
- `POST https://api.openai.com/v1/audio/transcriptions`, `multipart/form-data`, campos `file`, `model`,
  `prompt` (palabras que ayudan: nombres de productos), `response_format` (`json` por defecto).
  Respuesta: `{"text": "...", "usage": {...}}`.
- Modelos: `gpt-transcribe` (el recomendado hoy), `gpt-4o-transcribe`, `gpt-4o-mini-transcribe`, `whisper-1`.
  **Los últimos tres se apagan el 26-feb-2027**: el plano usa `gpt-transcribe` por defecto (configurable).
  Con `gpt-transcribe` el idioma va en `languages` (no mandar `language` a la vez); el plano no fuerza idioma.
- **Hasta 25 MB por archivo.** Formatos: flac, mp3, mp4, mpeg, mpga, m4a, **ogg**, wav, webm. Recomiendan mandar
  un nombre de archivo con extensión y el tipo correcto: el plano manda `audio.ogg`, `audio.mp3`, etc.
- OpenAI decide el formato por la **extensión** del nombre: el plano la saca del contenido real (`audio.m4a` aunque
  Meta diga `audio/mpeg`). **AAC suelto (`audio/aac`, ADTS) y AMR (`audio/amr`, y 3GP con AMR) no están en la
  lista**: WhatsApp los acepta pero OpenAI no; el plano los rechaza con un mensaje claro (14-12-2026).
- Meta: 16 MB es el tope para *mandar* audios; los entrantes pueden llegar hasta 100 MB (error 131052 si pasan).
  `MAX_MB_AUDIO` (máx. 16) queda por debajo de los 25 MB de OpenAI; el transcriptor igual frena lo de más de 25 MB.

## 3. Visión y PDF (Claude, Messages API)

Fuentes:
- https://platform.claude.com/docs/en/build-with-claude/vision
- https://platform.claude.com/docs/en/build-with-claude/pdf-support
- https://platform.claude.com/docs/en/api/messages
- https://platform.claude.com/docs/en/api/errors
- https://platform.claude.com/docs/en/about-claude/models/overview

Qué aprendí:
- Imagen: `{"type":"image","source":{"type":"base64","media_type":"image/jpeg","data":"..."}}`. Tipos: jpeg, png,
  gif, webp. Hasta 10 MB por imagen (en base64) y 8000x8000 px; las grandes se achican solas.
- PDF: `{"type":"document","source":{"type":"base64","media_type":"application/pdf","data":"..."}}`. Hasta 600
  páginas (100 si el contexto es menor a 1M), sin contraseña. Cada página cuesta ~1.500-3.000 tokens de texto más
  la imagen de la página: **un PDF largo sale caro**, por eso el plano limita el tamaño del PDF (`MAX_MB_PDF`).
- Pedido de hasta 128 MB en la API directa (en Bedrock 20 MB; en Google Cloud 30 MB si lo administra Google y
  32 MB si lo administra Anthropic). Como el PDF va en base64 (+33%), `MAX_MB_PDF` tiene tope 90.
- Con `anthropic-version: 2026-10-21` mandar `temperature`, `top_p` o `top_k` da 400 en todos los modelos: el plano
  no los manda (no los agregues al adaptarlo).
- Encabezados: `x-api-key`, `anthropic-version` (la doc muestra `2026-10-21`; queda configurable).
- Modelos vigentes: `claude-haiku-5-5` (el más barato y rápido, el que usa el plano), `claude-sonnet-5-5`,
  `claude-opus-5-5`. `claude-sonnet-4-5` deja de funcionar el 30-nov-2026: no usarlo.
- Errores reintentables: 429, 500 (si `x-should-retry` no es `false`), 504, 529 (sobrecarga). Respetar
  `retry-after`. **Ojo**: un 429 por tope de gasto (`error.details.error_code = enforced_spend_limit_reached`) no se
  arregla reintentando: el plano lo trata como error permanente (busca el código en todo el cuerpo). Un tope de gasto
  puesto por uno mismo devuelve 400 (también permanente).

## 4. Decisiones que salen de esto

- El webhook solo valida la firma, guarda cada mensaje en una **cola en SQLite** (con el id del mensaje como
  clave única para descartar duplicados) y responde 200. Un trabajador aparte baja el archivo y llama a la IA.
- Reintentos con espera exponencial y azar para errores transitorios (red, timeout, 429, 5xx, 529); los errores
  permanentes (tipo no permitido, archivo grande, 400/401) no se reintentan y el chat pasa a una persona.
- El token de Meta solo se manda a hosts de Meta (lista blanca `MEDIA_HOSTS`): si la API devolviera una URL de
  otro dominio, no se descarga (evita filtrar el token y SSRF).
- Se controla el tamaño tres veces: el `file_size` que informa Meta, el `Content-Length` y los bytes que van
  llegando (se corta la descarga al pasarse). Se verifica el `sha256` y que los primeros bytes coincidan con el
  tipo (un `.exe` renombrado a `.jpg` no pasa).
- Proveedores detrás de interfaces (`Transcriptor`, `Analizador`, `ApiWhatsApp`) con versiones falsas para
  pruebas y demo sin internet.

## 5. Verificado el 12-12-2026 (primera conexión real)

- Aviso de audio: `mime_type: "audio/ogg; codecs=opus"`, `sha256` en base64 (44 caracteres), `voice`, `url` en
  `lookaside.fbsbx.com` (se libera de a poco). https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/audio
- Medios: la URL vale 5 minutos, se baja con `Authorization: Bearer`; si la descarga da 404, pedir la URL de nuevo
  (el plano ya lo hace); `phone_number_id` en el GET es opcional. Audio OGG solo con Opus.
  https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/media
- Botones: `interactive.button_reply {id, title}`, `list_reply {id, title, description}`, `button {payload, text}`
  de plantillas (payload = texto del botón) y `context.id`. https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/interactive
- Códigos de error (190, 100, 10/200-299, 131030, 131047, 131026, 131052, 131053, 133010, 131031/368, 130429,
  131056, 4, 80007, 131062): https://developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes.
  Cada uno tiene su explicación y paso en `src/whatsapp/errores-meta.ts`. Un 400 con código 190 al pedir un
  archivo ya no se confunde con "archivo vencido".
- `GET /<PHONE_NUMBER_ID>`: `display_phone_number`, `verified_name`, `quality_rating`, `code_verification_status`;
  `name_status` es beta (si Meta no lo acepta, `npm run verificar` repite sin él).
  https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/phone-numbers
- `debug_token`: la doc solo nombra token de app o de un desarrollador de la app; no confirma tokens de usuario del
  sistema ni que `expires_at: 0` signifique "no vence". Por eso en verificar es AVISO, nunca FALTA si el número
  respondió bien. https://developers.facebook.com/docs/graph-api/reference/debug_token
- OpenAI transcripción: formatos `flac, mp3, mp4, mpeg, mpga, m4a, ogg, wav, webm`; Opus sigue sin nombrarse.
  https://developers.openai.com/api/reference/resources/audio/subresources/transcriptions/methods/create

## 6. Lo que no pude confirmar

- Si OpenAI acepta el códec **Opus dentro de ogg** (el formato de las notas de voz). La doc lista `ogg` pero no
  nombra Opus (releído 14-12-2026 en la referencia y en la guía speech-to-text). Hay que probarlo con una nota de voz real el primer día; si falla, convertir con ffmpeg o usar otro
  proveedor (la interfaz `Transcriptor` lo permite).
- Límites de pedidos por minuto de OpenAI y la lista de errores reintentables (la página de errores no la leí).
- El tiempo máximo exacto que espera Meta la respuesta del webhook (no figura en segundos).
- No probé nada contra las APIs reales (no hay cuentas ni claves en este plano): todo se probó con falsos que imitan
  los formatos documentados arriba.

## 7. Formatos con archivos reales (14-12-2026)

- Meta (tabla "Supported media types", https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/media):
  audio `audio/aac`, `audio/amr`, `audio/mpeg`, `audio/mp4` (.m4a), `audio/ogg` "OPUS codecs only; base audio/ogg not
  supported; mono input only", 16 MB cada uno; imagen JPEG/PNG 5 MB (WebP estático se pasa a JPEG; animado, rechazado;
  máx. 4096 px al mandar); sticker WebP 100 KB estático / 500 KB animado; entrantes hasta 100 MB.
- OpenAI (https://developers.openai.com/api/docs/guides/speech-to-text y la referencia de create): 25 MB; flac, mp3,
  mp4, mpeg, mpga, m4a, ogg, wav, webm; modelo recomendado `gpt-transcribe`. No nombra Opus, AAC ni AMR.
- Claude (https://platform.claude.com/docs/en/build-with-claude/vision): JPEG, PNG, GIF, WebP; 10 MB en base64 por
  imagen en la API de Claude (5 MB en Bedrock); 8000 x 8000 px (más estricto con más de 20 imágenes por pedido); de
  las animaciones usa el primer cuadro; pedido de hasta 128 MB.
- Diferencias que había en el plano: (1) un AAC suelto pasaba como MP3 (el control de bytes no separaba la capa);
  (2) `audio/aac` y `audio/amr` se mandaban como `audio.aac`/`audio.amr`, que OpenAI no lista; (3) un M4A declarado
  `audio/mpeg` se rechazaba; (4) a Claude iba el `media_type` declarado aunque el archivo fuera otro; (5) una imagen
  de más de 8000 px llegaba a Claude y volvía como error genérico. Todo arreglado con prueba (`test/formatos.test.ts`).
- Sin ffmpeg: los archivos de prueba se arman con Node puro (`scripts/generar-fixtures.ts`) y se abrieron con los
  decodificadores de Windows (imágenes con WIC; MP3/WAV con Media Foundation).

