# Notas de envío — respuesta a Evertec

**El texto del correo vive en un solo sitio: `docs/RESPUESTA_EVERTEC.txt`.**
Este archivo no lo repite; solo registra las decisiones, el estado de los
adjuntos y lo que falta antes de enviar. Si hay que cambiar el correo, se edita
el `.txt` y nada más.

El correo de **evidencia posterior al despliegue** es un envío distinto, con su
propio borrador: `docs/RESPUESTA_EVERTEC_EVIDENCIA_CRON.txt` (ver «Correo
pendiente — evidencia posterior al despliegue»). Tampoco se versiona.

---

> **Alcance y estado de este bloque:** lo que sigue hasta «Correo pendiente — evidencia
> posterior al despliegue» documenta el paquete del **26-nov-2026** (acta parcial + ZIP con
> las 8 capturas) y su correo intermedio. Ese envío **quedó superado** por el correo del
> **29-nov-2026** con los datos de producción, que sí se envió: ver §6.4 de
> [`HANDOFF_CERTIFICACION_Y_ESTADO.md`](HANDOFF_CERTIFICACION_Y_ESTADO.md). Las casillas sin
> marcar se conservan como registro de lo que quedó sin hacer, no como tareas pendientes:
> ese paquete no se envía ni hay que completarlo.

## Datos del envío

| Campo | Valor |
|---|---|
| Remitente | `tecnologia@dinamorentacar.com` — **confirmado**: es el correo de contacto técnico declarado en `docs/DOCUMENTO_TECNICO_PLACETOPAY.md` §9. Si el hilo con Evertec se llevó desde otra cuenta, usar esa para que el correo quede en la misma conversación |
| Destinatario | Julián Esteban Guerrero Guzmán — `Julian.GuerreroGuzman@evertecinc.com` |
| Copia | Laura Calle Ávila — `Laura.Calle@evertecinc.com` |
| Asunto | Certificación PlacetoPay — validación del 26-nov, evidencia de los cinco escenarios y ajustes posteriores |
| Firma | Marcador `[COMPLETAR ANTES DE ENVIAR: nombre y apellido del firmante]` en el `.txt`. El repo no registra el nombre de quien firma, así que no se rellena con un dato inventado |

## Correo intermedio, antes del definitivo

Se envía **primero** un correo corto, sin adjuntos, que informa que el último
pendiente de Julián quedó resuelto y pide su visto bueno. El correo definitivo
—acta en PDF y ZIP de capturas— sale solo después de esa confirmación.

- **Fuente:** `docs/RESPUESTA_EVERTEC_INTERMEDIA.txt` (texto plano pegable, no
  versionado). Mismo remitente, destinatario y copia que el definitivo.
- **Qué afirma:** el `requestId` del `Collect` queda en `DepositCharge.p2pRequestId`,
  en el `SyncLog` del cobro y en la respuesta del endpoint, incluido el caso sin
  veredicto (`c4f57df`, PR #28). Es el pendiente #4 del acta, resuelto el 27-nov.
- **Qué no lleva:** ni acta, ni ZIP, ni fechas, ni cifras nuevas. Solo anuncia que
  ese paquete existe y está listo.
- **Por qué así:** el correo definitivo pide revisar acta y ocho capturas. Si el
  punto técnico no estuviera cerrado, ese trabajo se repetiría; el intermedio
  convierte esa duda en una pregunta de una línea.
- **Riesgo asumido:** son dos mensajes en el mismo hilo y el intermedio puede
  quedar sin respuesta. Si no contesta en unos días, el recordatorio debe citar
  este correo y no reenviar el definitivo: el visto bueno sigue siendo la
  condición para mandar el paquete.
- [ ] Sustituir el marcador del firmante en el `.txt` intermedio.
- [ ] Enviarlo desde la cuenta del hilo abierto con Evertec.
- [ ] Con el visto bueno, revisar que el acta siga siendo la versión de `main`
  (regenerar el PDF con `npm run docs:pdf`) y solo entonces enviar el definitivo.

## Correo pendiente — evidencia posterior al despliegue (1-dic-2026)

Envío **nuevo**, no parte del paquete del 26-nov: cierra el punto que Evertec pidió
validar en su último correo (la sonda con periodicidad `0 8 * * *`). **No se ha enviado.**

| Campo | Valor |
|---|---|
| Borrador | `docs/RESPUESTA_EVERTEC_EVIDENCIA_CRON.txt` — texto plano pegable, UTF-8, saltos LF. No versionado (`.gitignore`: `docs/RESPUESTA_EVERTEC*.txt`) |
| Destinatario | Julián Esteban Guerrero Guzmán — `Julian.GuerreroGuzman@evertecinc.com` |
| Copia | Laura Calle Ávila — `Laura.Calle@evertecinc.com` |
| Remitente | `tecnologia@dinamorentacar.com`, la cuenta del hilo abierto con Evertec |
| Asunto | Certificación PlacetoPay — programación diaria de la sonda desplegada y evidencia del barrido |
| Adjunto | `docs/evidencias/EVIDENCIA_CRON_2026-12-02.txt` — **todavía no existe** |

**Qué afirma:** que el `0 8 * * *` ya está desplegado en Production (PR #40, `ca7b47d`,
merge `5186dd2`; lo sirvió primero el deployment `kxy5h93hf` y hoy el cron corre sobre el de
producción vigente, `hlq3oc44l`, al que está aliasado `https://www.dinamorentacar.co`,
comprobado el 1-dic-2026 con `vercel alias ls`), que `vercel crons list` coincide con `vercel.json`
(`modified: []`, `undeployed: []`) y —dicho de frente— que hasta el 1-dic el despliegue seguía
barriendo cada 10 minutos, por lo que la captura de una corrida diaria solo es válida a partir
del 2-dic. La sonda sin bearer sigue en **401**. Cierra pidiendo las credenciales productivas
y la confirmación de la URL de notificación.

**Antes de enviar:**

- [ ] Captura del barrido del **2-dic-2026 a las 08:00 UTC** con línea `Estado: COMPLETA`
  (`npm run evidencia:cron -- --since 2026-12-01T15:45:00Z`, ya
  en `main` desde el PR #41, merge `4b00355`; versionar el `.txt` resultante en `docs/evidencias/`). **No enviar con una captura
  `INCOMPLETA`**: la del 1-dic contaba las 99 ejecuciones de la recurrencia anterior y se descartó.
  La ventana se ancla justo después del despliegue de las 15:40 UTC: `--since 24h` a esa hora
  arranca el 1-dic a las 08:00 y arrastra 47 ejecuciones de la recurrencia vieja.
- [ ] Sustituir el marcador `[COMPLETAR ANTES DE ENVIAR: nombre y apellido del firmante]`.
- [ ] Revisar que los datos del despliegue citados en el borrador sigan siendo los de `main`.
- [ ] Enviarlo desde la cuenta del hilo con Evertec.

**Qué no lleva:** ni acta, ni ZIP de los escenarios, ni fechas comprometidas. Es un correo de
una sola evidencia.

**Dominio y deployment no son lo mismo.** `www.dinamorentacar.co` y el apex están aliasados al
deployment de producción, y ese alias se mueve con cada push a `main`: al 1-dic-2026 era
`hlq3oc44l`, no `kxy5h93hf` (el que sirvió la programación diaria a las 15:40). Por eso el
borrador cita el **commit** como origen del cambio y deja la URL del deployment como dato
datado («al 1-dic-2026: …»), con el host real en la captura. No volver a presentarlos como
sinónimos.

## Por qué el `.txt` y no el Markdown

El correo se envía como texto plano: el Markdown se cuela con `**` y tablas de
barras en cuanto se pega en Outlook o Gmail, y el destinatario ve los asteriscos.
Mantener dos versiones del mismo cuerpo garantiza que una quede vieja, así que la
versión pegable es la única fuente y allí se convirtió la tabla de escenarios en
bloques (`Escenario 1 — …` / `requestId:` / `Resultado:`) para que no se
desalinee al cambiar de fuente.

`docs/RESPUESTA_EVERTEC.txt` (137 líneas, UTF-8, saltos LF) es lo que se pega en
el cliente de correo o se adjunta como plantilla.

El `.txt` **no se versiona** (está en `.gitignore`): el original que vale es el
correo enviado, que queda en la cuenta de correo, y guardar aquí una copia
«lista para enviar» daría a entender que el repo registra lo que se mandó. El
repo conserva las decisiones (este archivo) y la evidencia (acta y capturas).

El **PDF del acta tampoco se versiona**: se genera desde el `.md` con
`npm run docs:pdf` (script `scripts/acta-pdf.mjs`, que imprime con Chrome a A4,
con tablas sin partir y la §7 en página propia) y se adjunta al correo.
Versionarlo invitaría a enviar una copia vieja mientras el `.md` sigue cambiando.

## Adjuntos

| Adjunto | Archivo | Estado |
|---|---|---|
| ZIP con las 8 capturas | `docs/evidencia/capturas-evidencia-evertec.zip` | Listo — 479 KB, 8 PNG de los escenarios 1, 2, 3, 4a, 4b y 5. `SHA-256` `ab8628ee60213f46aec05874d4dd90ed947e04648f83f3c7a123581f85beba4e` |
| Acta parcial | `docs/ACTA_CERTIFICACION_EVERTEC_2026-11-26.md` | Listo en Markdown — sin PDF y sin firmas |

Lo que **no** existe y hay que decidir antes de enviar:

- **PDF del acta.** Va en Markdown; si su proceso solo acepta PDF, hay que
  exportarla. Exportar **después** de cerrar el texto: el acta cambió tres veces
  el 27-nov (nota de estado posterior, pendiente #4 resuelto, la fila «Build»
  y la de «Capturas»),
  y cualquier copia anterior lleva el texto viejo.
- **Acta firmada.** La tabla de firmas de §7 está vacía a propósito: el correo la
  presenta como anexo técnico parcial, no como documento firmado.
- **Evidencia del webhook.** No hay: es lo que se pide en el punto 5.
- **Certificado del build desplegado.** La corrida fue contra el dev server; el
  código quedó en `main`, pero no hay deployment certificado (pendiente #3).

## Lo que sostiene cada afirmación del correo

| Afirmación del `.txt` | Respaldo |
|---|---|
| Escenarios 1, 2, 4a, 4b, 5 y 3 con sus `requestId` | `docs/evidencia/README.md` y las 8 capturas del ZIP |
| Rechazo definitivo con motivo 37 y token desvinculado al primer intento | `docs/evidencia/README.md`, sección «Escenario 3» |
| Botón de cobro (`3e52a65`, PR #15) | Commit en `main` |
| Parser de `Collect` que prefiere `payment[].status` (`ef32c55`) | Commit en `main` |
| `requestId` del `Collect` persistido (`c4f57df`, PR #28) | Commit en `main` |
| Sesión `3972115`, cobro de 1.000 COP, `COL-DIN-2026-9107-MWYD04L9`, aut. `482566` | `docs/ACTA_CERTIFICACION_EVERTEC_2026-11-26.md` §2 |

El correo no promete fechas ni cifras fuera de esa evidencia; si se añade algo,
debe salir de ahí.

## Antes de enviar

> **Registro histórico del 26-nov-2026, superado el 29-nov-2026.** Las tres casillas sin
> marcar (firmante, adjunto y envío) pertenecen a un correo que ya no sale: el estado que
> vale es el del correo del 29-nov (§6.4 del handoff). Se dejan abiertas a propósito para no
> reescribir el registro.

- [x] Destinatarios identificados (Julián principal, Laura en copia).
- [x] Adjuntos localizados y verificados en disco.
- [x] El `requestId` del `Collect` ya está en `main`: el punto 3 puede citarlo.
- [x] Sin fechas comprometidas en el texto.
- [x] El cobro de 1.000 COP aparece solo en el punto 4, como corrida interna.
- [ ] Sustituir el marcador `[COMPLETAR ANTES DE ENVIAR: …]` por el nombre y apellido de quien firma.
- [x] Remitente confirmado: `tecnologia@dinamorentacar.com` (contacto técnico declarado en el documento de PlacetoPay).
- [x] ZIP verificado: 8 capturas, 479 KB, `SHA-256` idéntico al que cita el correo.
- [x] PDF del acta regenerado desde el `.md` de `main` y revisado por texto: 6 páginas, sin el pendiente de capturas.
- [ ] Adjuntar el PDF (`docs/ACTA_CERTIFICACION_EVERTEC_2026-11-26.pdf`) o el `.md`; no ambos.
- [ ] Enviar desde la cuenta del hilo abierto con Evertec.
