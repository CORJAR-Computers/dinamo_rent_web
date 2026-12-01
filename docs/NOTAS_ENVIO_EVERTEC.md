# Notas de envío — respuesta a Evertec

**El cuerpo vigente del correo vive en un solo sitio: `docs/RESPUESTA_EVERTEC_DATOS_PRODUCCION.txt`.**
Este archivo no lo repite; solo registra las decisiones, el estado de los
adjuntos y lo que falta antes de enviar. Si hay que cambiar el correo, se edita
ese `.txt` y nada más.

Los dos borradores anteriores quedaron superados y no se envían:
`docs/RESPUESTA_EVERTEC.txt` (acta, PDF y las ocho capturas) y
`docs/RESPUESTA_EVERTEC_INTERMEDIA.txt`. Evertec cerró la certificación y
renunció expresamente a ese paquete, así que reenviarlo contradice su correo y
reabre trabajo ya aceptado.

El correo de **evidencia posterior al despliegue** es un envío distinto, con su
propio borrador: `docs/RESPUESTA_EVERTEC_EVIDENCIA_CRON.txt` (ver «Correo
pendiente — evidencia posterior al despliegue»). Tampoco se versiona.

---

## Datos del envío

| Campo | Valor |
|---|---|
| Remitente | `tecnologia@dinamorentacar.com` — **confirmado**: es el correo de contacto técnico declarado en `docs/DOCUMENTO_TECNICO_PLACETOPAY.md` §9. Debe salir de la cuenta del hilo abierto con Evertec, para que la respuesta llegue a la misma conversación |
| Destinatario | Julián Esteban Guerrero Guzmán — `Julian.GuerreroGuzman@evertecinc.com` |
| Copia | Laura Calle Ávila — `Laura.Calle@evertecinc.com` |
| Asunto | `Certificación finalizada — datos de producción del comercio (URLs, lenguaje y sonda)` — tomado del `.txt`; el asunto del borrador anterior (validación del 26-nov y capturas) ya no describe el correo |
| En respuesta a | El mensaje de cierre de certificación de Evertec, que pide URL del sitio, URL de notificación, lenguaje y versión, y captura de la sonda. Responder sobre ese mensaje, no abrir hilo nuevo |
| Firma | Marcador `[COMPLETAR ANTES DE ENVIAR: nombre y apellido del firmante]` en el `.txt`. El repo no registra el nombre de quien firma, así que no se rellena con un dato inventado |

## Qué entrega y qué pide

El `.txt` entrega los cinco datos que pidió Evertec y deja cuatro preguntas
abiertas. Sin repetir el texto:

- **Datos entregados:** URL del sitio en producción, URL de notificación en
  producción, URLs de retorno, lenguaje y versión, y configuración de la sonda
  con su periodicidad diaria.
- **Decisiones que el correo comunica:** el dominio cambió después de la
  certificación (lo registrado con el dominio anterior hay que reemplazarlo);
  la notificación debe registrarse con `www` para no pasar por el 308 del apex;
  y no existe una sonda programada en el ambiente de pruebas que inhabilitar.
- **Preguntas abiertas:** registro de la URL de notificación en producción y en
  sandbox, entrega de credenciales productivas con activación formal, validación
  de dominio si su proceso la exige, y confirmación de que el 308 del apex no
  afecta su flujo.

## Correo pendiente — evidencia posterior al despliegue (1-dic-2026)

Envío **nuevo**, no parte del paquete del 26-nov: cierra el punto que Evertec pidió
validar en su último correo (la sonda con periodicidad `0 8 * * *`). **No se ha enviado.**

| Campo | Valor |
|---|---|
| Borrador | `docs/RESPUESTA_EVERTEC_EVIDENCIA_CRON.txt` — texto plano pegable, UTF-8, saltos LF, 78 líneas. No versionado (`.gitignore`: `docs/RESPUESTA_EVERTEC*.txt`) |
| Destinatario | Julián Esteban Guerrero Guzmán — `Julian.GuerreroGuzman@evertecinc.com` |
| Copia | Laura Calle Ávila — `Laura.Calle@evertecinc.com` |
| Remitente | `tecnologia@dinamorentacar.com`, la cuenta del hilo abierto con Evertec |
| Asunto | Certificación PlacetoPay — programación diaria de la sonda desplegada y evidencia del barrido |
| Adjunto | `docs/evidencias/EVIDENCIA_CRON_2026-12-02.txt` — **todavía no existe** |

**Qué afirma:** que el `0 8 * * *` ya está desplegado en Production (PR #40, `ca7b47d`,
merge `5186dd2`, deploy `kxy5h93hf`), que `vercel crons list` coincide con `vercel.json`
(`modified: []`, `undeployed: []`) y —dicho de frente— que hasta el 1-dic el despliegue seguía
barriendo cada 10 minutos, por lo que la captura de una corrida diaria solo es válida a partir
del 2-dic. La sonda sin bearer sigue en **401**. Cierra pidiendo las credenciales productivas
y la confirmación de la URL de notificación.

**Antes de enviar:**

- [ ] Captura del barrido del **2-dic-2026 a las 08:00 UTC** con línea `Estado: COMPLETA`
  (`node scripts/evidencia-cron.mjs --since 24h`, desde la rama de trabajo: el script no está
  en `main`; versionar el `.txt` resultante en `docs/evidencias/`). **No enviar con una captura
  `INCOMPLETA`**: la del 1-dic contaba las 99 ejecuciones de la recurrencia anterior y se descartó.
- [ ] Sustituir el marcador `[COMPLETAR ANTES DE ENVIAR: nombre y apellido del firmante]`.
- [ ] Revisar que los datos del despliegue citados en el borrador sigan siendo los de `main`.
- [ ] Enviarlo desde la cuenta del hilo con Evertec.

**Qué no lleva:** ni acta, ni ZIP de los escenarios, ni fechas comprometidas. Es un correo de
una sola evidencia.

## Por qué el `.txt` y no el Markdown

El correo se envía como texto plano: el Markdown se cuela con `**` y tablas de
barras en cuanto se pega en Outlook o Gmail, y el destinatario ve los asteriscos.
Mantener dos versiones del mismo cuerpo garantiza que una quede vieja, así que la
versión pegable es la única fuente.

`docs/RESPUESTA_EVERTEC_DATOS_PRODUCCION.txt` (130 líneas, UTF-8, saltos LF) es
lo que se pega en el cliente de correo. Incluye al final un bloque de pendientes
marcado para borrar antes de enviar: no debe salir en el correo.

El `.txt` **no se versiona** (está en `.gitignore`, patrón `docs/RESPUESTA_EVERTEC*.txt`):
el original que vale es el correo enviado, que queda en la cuenta de correo, y
guardar aquí una copia «lista para enviar» daría a entender que el repo registra
lo que se mandó. El repo conserva las decisiones (este archivo) y la evidencia.

## Adjuntos

| Adjunto | Archivo | Estado |
|---|---|---|
| Captura de la sonda (Cronjob) | PNG del panel de Vercel del proyecto (`Settings → Cron Jobs`) | **Pendiente** — es lo único que pide Evertec en este correo y lo único que hay que adjuntar |

Ya no se adjunta nada más: Evertec confirmó que las validaciones se hicieron
sobre el sitio y que no hace falta remitir acta, PDF ni paquete de capturas.

Quedan como registro histórico local, sin enviar:

- `docs/evidencia/capturas-evidencia-evertec.zip` — 8 PNG de los escenarios 1,
  2, 3, 4a, 4b y 5, 479 KB, `SHA-256`
  `ab8628ee60213f46aec05874d4dd90ed947e04648f83f3c7a123581f85beba4e`.
- `docs/ACTA_CERTIFICACION_EVERTEC_2026-11-26.md` y su PDF generado con
  `npm run docs:pdf`.

## La captura de la sonda

- **Qué debe mostrar:** la única tarea programada del proyecto, su ruta
  `/api/cron/p2p-check-pending`, su periodicidad diaria y, si la vista lo
  incluye, la última ejecución. Es lo que Evertec usa para dejar constancia de
  que la sonda corre cada 24 horas en producción.
- **Cómo obtenerla:** iniciar sesión en Vercel con la cuenta del equipo
  `dinamo-corjar` y abrir el proyecto `dinamo-rent-a-car` → `Settings` →
  `Cron Jobs`. No hay CLI que liste los crons del proyecto, así que la captura
  tiene que salir del panel.
- **Por qué no está hecha:** el navegador de este equipo no tenía sesión de
  Vercel, así que solo se llegó a la pantalla de login.
- **Qué no debe mostrar:** `CRON_SECRET`, `P2P_LOGIN`, `P2P_TRAN_KEY` ni ninguna
  variable de entorno. Si la pantalla las expone, recortar la imagen.
- **No adjuntar** `docs/evidencias/SONDA_200_PRODUCCION_2026-11-27.txt`: esa
  corrida fue contra el dominio anterior y con `P2P_ENV=test`, y el correo habla
  de producción.

## Lo que sostiene cada afirmación del correo

| Afirmación del `.txt` | Respaldo |
|---|---|
| Sitio en `https://www.dinamorentacar.co` con el apex redirigiendo 308 | `docs/RUNBOOK_DNS_DINAMORENTACAR_CO.md` §0, §1 y §9, verificado el 28-nov |
| Webhook en `/api/webhooks/placetopay` que exige firma y responde 401 sin ella | `src/routes/api/webhooks/placetopay/+server.ts` y las pruebas de la §7 del runbook (401 con `requestId` y sin firma, 400 sin `requestId`) |
| `returnUrl` armado con el origen de la petición en CreateSession y en la re-tokenización | `src/routes/api/payments/create-session/+server.ts` y `src/routes/api/payments/token/resubscribe/+server.ts` |
| TypeScript 6, SvelteKit 3.4 sobre Svelte 5.57, Vite 8.3, Node.js 24.x, PostgreSQL con Prisma 7 | `package.json` (`engines`, dependencias) y las versiones instaladas en `node_modules` |
| Sonda diaria `0 8 * * *` en `/api/cron/p2p-check-pending`, con Bearer `$CRON_SECRET` | `vercel.json` y `src/routes/api/cron/p2p-check-pending/+server.ts` |
| No hay sonda programada en el ambiente de pruebas | `vercel.json` declara una sola entrada, y el cron de Vercel corre sobre el despliegue de producción |
| El correo del comercio sigue en `@dinamorentacar.com` | `docs/RUNBOOK_DNS_DINAMORENTACAR_CO.md` §6 |

El correo no promete fechas ni cifras fuera de esa evidencia; si se añade algo,
debe salir de ahí.

## Antes de enviar

- [x] Destinatarios y copia identificados (Julián principal, Laura en copia).
- [x] Remitente confirmado: `tecnologia@dinamorentacar.com`, contacto técnico
  declarado en el documento de PlacetoPay.
- [x] Cuerpo alineado con el cierre de Evertec: sin acta, sin PDF, sin ZIP y sin
  repetir la evidencia que ya dieron por válida.
- [x] Asunto actualizado al del `.txt`.
- [ ] Sustituir el marcador `[COMPLETAR ANTES DE ENVIAR: …]` por el nombre y el
  apellido de quien firma.
- [ ] Capturar la configuración de la sonda en el panel de Vercel y adjuntarla.
- [ ] Borrar el bloque de pendientes del final del `.txt` antes de enviar.
- [ ] Decidir el corte antes de prometer la prueba de punta a punta: el correo
  anuncia una prueba en producción que requiere `P2P_ENV=prod` y credenciales
  productivas, y hoy el proyecto sigue con `P2P_ENV=test`.
- [ ] Enviar desde la cuenta del hilo abierto con Evertec, respondiendo a su
  mensaje de cierre.
