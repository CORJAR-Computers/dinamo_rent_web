# Documento de Traspaso Técnico y Estado del Proyecto (Handoff)
## Dinamo Rent a Car S.A.S. — Integración Pasarela Evertec PlacetoPay & Aplicación Web/Escritorio

- **Fecha de corte:** Noviembre 29, 2026 · **actualizado:** Diciembre 17, 2026
- **Comercio:** DINAMO RENTA CAR S.A.S. (NIT: 900694866-3)
- **Dominio productivo Web:** `https://www.dinamorentacar.co/` (dominio propio, adjunto y verificado en el proyecto del team `Dinamo-Corjar`; sirve desde Vercel desde el 28-nov-2026 — ver §6.2)
- **Dominio de correo:** `dinamorentacar.com` (MX, SPF, DKIM y DMARC en Hostinger; el correo **no** se migró al dominio nuevo)
- **Repositorio Web:** `D:\Proyectos\Dinamo_Rent_a_Car WEB` (`CORJAR-Computers/dinamo_rent_web`, rama `main`)
- **Repositorio Escritorio (ERP Mostrador):** `D:\dinamo_rent_tr` (`CORJAR-Computers/dinamo_rent_tr`, rama `main`)
- **Stack Tecnológico Web:** SvelteKit 3, Svelte 5 (Runes), TailwindCSS, Prisma ORM, PostgreSQL (Neon Serverless), Vercel.
- **Stack Tecnológico Escritorio:** Rust (Tauri) + SvelteKit, Firebird SQL.
- **Contrapartes Técnicas Evertec:**
  - Laura Calle Ávila (`Laura.Calle@evertecinc.com`)
  - Julián Esteban Guerrero Guzmán (`Julian.GuerreroGuzman@evertecinc.com`)

> **Estado actual en resumen (actualizado el 17-dic-2026):**
> - **Certificación Evertec:** código listo y validado; pendiente únicamente el corte externo (`P2P_ENV=prod` + credenciales productivas en Vercel, URL de notificación en cuenta prod de Evertec y facturación Neon — ver [`PLAN_CORTE_PRODUCCION.md`](PLAN_CORTE_PRODUCCION.md)).
> - **Sincronización Fase A (Web):** desplegada en producción (PR #36 en `main`, `https://www.dinamorentacar.co/api/sync/events` → HTTP 200), migraciones Neon aplicadas y verificadas.
> - **Plan Pro Vercel (`dinamo-corjar/dinamo-rent-a-car`):** activo; la sonda `p2p-check-pending` corre **una vez al día a las 08:00 UTC** (`0 8 * * *`) y `sync-feed-health` a diario (`0 7 * * *`).
> - **Sincronización Fase B (Escritorio):** implementada en `D:\dinamo_rent_tr` (PR #48 `feat/fase-b-sync-web`), con URL y token movidos a `[web_sync]` en `config.ini`. **El token ya no está hardcodeado** (`dinamo-desktop-sync-secret-2026` no existe en `src`; se lee de `[web_sync]` o de `DINAMO_WEB_SYNC_TOKEN`), así que la deuda pendiente ya no es quitarlo del código sino **rotarlo**: se hace *después* del release del ERP que lee `[web_sync]` y de configurar cada mostrador, porque rotarlo antes deja los puestos sin sincronización.
> - **Actualización 6-dic-2026 — repaso de seguridad:** los crons **solo** aceptan `CRON_SECRET`: `cronAuth.isCronAuthorized` dejó de consultar `verifySyncToken`, así que el token del mostrador ya no dispara tareas programadas (separación de alcance: ese token lee reservas con PII y datos de tarjeta, no debe además ejecutar pagos ni purgas); la vista pública del comprobante ya no devuelve el nombre del titular; las fotos del expediente se cifran al escribir y solo se descifran en `/api/sync` y `/api/sync/events` (los listados no pagan megabytes por fila); el código de reserva nuevo usa azar criptográfico (**ya commiteado en `main`, `81592f7`, no un cambio local**: `DIN-2026-XXXXXXXX`, 8 caracteres del alfabeto Crockford sin `I`/`L`/`O`/`U`, ~1,1·10¹² combinaciones por año y 17 caracteres en total). **El ancho de la columna del ERP está confirmado (8-dic-2026):** `WEB_RESERVA_PAGO.CODIGO` y `WEB_SYNC_ACK_PENDIENTE.CODIGO` se crean como `VARCHAR(32) NOT NULL` en el repo del ERP (`src-tauri/migrations/0029_sync_web_pago.sql:25` y `src-tauri/migrations/0030_web_sync_ack.sql:23`; ninguna migración posterior lo altera) y el puente recorta a 32 caracteres antes de escribir (`src-tauri/src/services/sync_web.rs:45` y `:105`). Los 17 del formato nuevo entran con margen, así que no hay que bajar el sufijo; si esa columna cambiara, el único ajuste sería `LARGO_CODIGO` en `src/lib/utils/reservationCode.ts` y el alternativo previsto es `DIN-26-XXXXXX` (13). **Sesión admin sin revocación, riesgo aceptado:** el HMAC vive 24 h y el logout solo borra la cookie; con un único administrador basta con rotar `ADMIN_SECRET` para tumbar todas las sesiones. Verificación: `npm run check` 0 errores / 0 warnings y `npm run test` **378 pruebas en 42 ficheros, 0 omitidas**, con un PostgreSQL local levantado para los suites de PII (`PII_CORTE_DATABASE_URL`) y `vehicles.put` (`DATABASE_URL`); sin esas variables esos ficheros se omiten a propósito (CI las define). Comprobado además contra Postgres real que las tres columnas de fotos son `text` (no hizo falta migración), que el cifrado ida y vuelta funciona por las tres rutas de sync con tres fotos de 2 MB, y que el backfill de fotos es idempotente (`tests/pii.fotos.postgres.test.ts`). En este árbol (7-dic-2026), sin PostgreSQL local, `npm test` da **392 passed / 9 skipped** (los 9 son los que exigen `PII_CORTE_DATABASE_URL`/`DATABASE_URL`) y `svelte-check`/`lint` siguen en 0.
> - **Repaso de seguridad — estado de los PR 1-4 (10-dic-2026).** Quien solo tenga el repositorio puede comprobar cada uno así:
>   - **PR 1, vista pública sin nombres — entregado.** `src/lib/server/reservationView.ts` no selecciona `customerName` ni `customerLastname`; `src/routes/pago/retorno/+page.svelte` identifica el comprobante por `code` y el mensaje de WhatsApp ya no lleva el nombre del titular; `tests/reservations.api.test.ts` vigila ambos campos en `FORBIDDEN`. Commits `4497abe`, `c673405`.
>   - **PR 2, código de reserva con entropía — entregado.** `genReservationCode()` (`src/lib/server/helpers.ts`) usa `randomInt` y el alfabeto Crockford; el alfabeto y la longitud viven en `src/lib/utils/reservationCode.ts`, que también usa el código provisional del formulario (`src/lib/stores/bookingStore.svelte.ts`, ya sin sufijo de 4 dígitos); el bucle de colisión de 20 intentos sigue en `src/routes/api/reservations/+server.ts`. Los códigos generados miden **17 caracteres** (`DIN-YYYY-XXXXXXXX`, por ejemplo `DIN-2026-7Q4M2XR8`) y los antiguos de 13 se resuelven por igualdad exacta, sin migración. Tests: `tests/reservations.code.test.ts`, `tests/reservations.syncLog.test.ts`, `tests/reservations.api.test.ts`. El generador y el cierre de PR 2 —módulo compartido `src/lib/utils/reservationCode.ts`, código provisional y tests— están en `main` (commits `2588533` y `85d2423`, dentro del PR #125 `68d5544`). PR 1, PR 2, PR 3 y PR 4 están todos en `main`; no queda nada de PR 2 solo en una rama local. Comprobado el 10-dic-2026: `npm run build` 0, 401 pruebas OK y 12 omitidas en la suite completa, `lint` 0 y `check` 0.
>   - **PR 3, fotos del expediente cifradas — entregado.** `docPhotoUrl`, `licensePhotoUrl` y `signatureDataUrl` forman `CAMPOS_IMAGENES_RESERVA` y se expanden dentro de `CAMPOS_PII_RESERVA` (`src/lib/server/pii.ts:69-104`); el backfill por columna vive en `src/routes/api/admin/pii/cifrar/+server.ts` y la purga a 90 días en `src/lib/server/purgaFotos.ts`. Commits `94f7eb6`, `df827d3`, `f891bd4`.
>   - **PR 4, alcance de los crons — entregado.** `isCronAuthorized` (`src/lib/server/cronAuth.ts`) acepta solo `Authorization: Bearer $CRON_SECRET`; rechaza `DESKTOP_SYNC_TOKEN`, `?token=` en la URL, el User-Agent `vercel-cron` y `?test=true` en producción. Las tres rutas `/api/cron/*` lo usan y `tests/cron.tokenExpiry.test.ts` lo cubre. Commits `a203869`, `fd09b51`.
>   - **Últimos cambios fusionados en `main` (17-dic-2026, HEAD `b5c2f84`).**
>     - **PR #131 (`d4f195a`):** firma sin trazos fantasma (solo eventos de puntero con captura); el comprobante usa el teléfono real de `src/lib/data/contact.ts` y codifica el texto de WhatsApp; la disponibilidad acepta el mismo día con horas distintas; una consulta de disponibilidad sin respuesta ya no deja pegado el aviso de conflicto.
>     - **PR #132 (`9243a1d`):** disponibilidad por horas (ventana real de fecha y hora en reservas y `check-availability`, con bloqueo por vehículo dentro de la transacción); el cierre manual de un cobro `PENDIENTE` hace un `UPDATE` condicional y audita en la misma transacción (409 si otra persona lo cerró antes); JSON inválido responde 400 en reservas, collect y create-session, y collect no acepta un monto booleano; un ACK repetido de una reserva ya sincronizada no reescribe `syncedAt` ni duplica la bitácora. Tests: `tests/disponibilidad.test.ts`, `tests/reservations.horas.test.ts`, `tests/payments.collectPending.test.ts`, `tests/sync.ack.test.ts`.
>     - **PR #133 (`2a30d3e`):** la guardia de contacto falla también con enlaces `tel:` literales y teléfonos fijos colombianos (601–608 o el antiguo 1) fuera de `src/lib/data/contact.ts`; ambos salen de `contact.ts` con `telLink()`.
>     - **PR #134 (`b5c2f84`):** extrae los patrones de la guardia a `scripts/lib/contactPatterns.mjs` (`tests/contactPatterns.test.ts`) y `scripts/check-contact.mjs` pasa a importarlos; unifica la hora por defecto con `horaDe()` en `src/lib/server/disponibilidad.ts`; el ACK repetido repara solo el vínculo vacío del cliente (`repararVinculoCliente`), también cuando la devolución ya estaba aplicada, sin reescribir la reserva ni duplicar la bitácora, y no toca un vínculo con otro id; las pruebas de bloqueo y cierre de cobro separan `db`/`txn` y exigen que ambas escrituras ocurran dentro de la transacción. Verificación: `npm run check` 0 errores / 0 avisos y guardia OK, 75 pruebas OK en 9 archivos, ESLint y `git diff --check` OK.
>   - **Cómo repetir las suites de base de datos: `npm run test:postgres`.** `scripts/test-postgres.mjs` levanta un Postgres 16.2 portátil en `127.0.0.1` (binarios de Maven Central, cacheados en `%TEMP%\dinamo-rent-postgres`), pone `PII_CORTE_DATABASE_URL` y corre los tres ficheros que necesitan motor real (`pii.corte.migraciones`, `pii.fotos.postgres`, `purga.fotos.postgres`); al terminar apaga el servidor y borra los datos. Si `PII_CORTE_DATABASE_URL` ya está definida no arranca nada (es lo que hace CI con su servicio). Opciones: `--keep` (conserva los datos), `--port <n>`, `--sin-cache` y rutas de suites al final; `--ayuda` las lista. Comprobado el 13-dic-2026: 13 pruebas en 3 ficheros, **0 omitidas**, y la suite completa sin motor (`npm test`) en 461 pasadas y 15 omitidas a propósito, `lint` 0 y `check` 0 errores / 0 warnings.
>   - **Límite de PR 2 que sigue vivo:** el formato `DIN-AAAA-XXXXXXXX` (17 caracteres) cabe porque las dos columnas del ERP son `VARCHAR(32)` (comprobado otra vez el 13-dic-2026 en `D:\dinamo_rent_tr\src-tauri\migrations\0029_sync_web_pago.sql` y `0030_web_sync_ack.sql`); si alguna bajara de 17, el único cambio es `LARGO_CODIGO` en `src/lib/utils/reservationCode.ts` y el código nuevo encoge, mientras los antiguos de 13 se siguen resolviendo por igualdad exacta.
>   - **Pendiente, y no está en el repo porque es operativo o vive en el ERP:** (1) el release del ERP con la CSP corregida en `D:\dinamo_rent_tr` (hoy `connect-src` solo permite `'self'` e `ipc:`); (2) el backfill de PII en producción, que aquí no se ejecutó; (3) rotar `DESKTOP_SYNC_TOKEN` **después** de ese release, porque hoy los mostradores dependen de él; (4) repetir desde un mostrador, con fotos reales, la latencia del feed: **ya está medida contra producción (Neon) el 14-dic-2026**, pero sin fotos, porque **en Neon no hay ninguna reserva con documento ni licencia** (0 reservas con foto de cédula y 0 con foto de licencia, sobre el total de la tabla). Los números de producción, con `/api/sync/events` y `x-sync-token`: **346–460 ms por reserva con firma** (mediana) y **377–405 ms por página de 100**; la misma consulta directa a Neon tarda **133–134 ms**, así que el resto es descifrado y serialización en la función; un arranque en frío suma **2.160–2.555 ms**. En local, con una reserva de tres fotos de 2 MB y Postgres 16.2 temporal, la mediana fue **201 ms** (204 / 199 / 201 ms). Falta solo la corrida con fotos reales del tamaño tope, y hasta que exista una reserva con documento o licencia no se puede hacer.
> - **Actualización 30-nov-2026:** migraciones web verificadas al día en producción (`prisma migrate status` → *up to date*, 9 migraciones); Vercel despliega desde `main` sin redeploy manual (último `03b7f8b` en `success` el 30-nov 00:39 UTC); la sonda corre **una vez al día a las 08:00 UTC** más el chequeo diario del feed (`0 8` y `0 7`, dos tareas en `vercel.json`; el 30-nov-2026 se eliminó la recurrencia de 10 min a pedido de Evertec); y el correo con los datos de producción **se envió a Evertec el 29-nov-2026** (§6.4) y su respuesta del 30-nov-2026 resolvió el punto 5 (programación de la sonda).
> - **Actualización 1-dic-2026 — la programación diaria está desplegada:** el `0 8 * * *` vivía solo en el `vercel.json` local de la rama de trabajo; se publicó en `main` con el **PR #40** (commit `ca7b47d`, merge `5186dd2`) y el despliegue que sirvió el cambio, `dinamo-rent-a-kxy5h93hf-dinamo-corjar.vercel.app`, quedó **Ready** (17 s). Ese alias ya no es el vigente: tras el **PR #41** `www.dinamorentacar.co` y el apex apuntan a `dinamo-rent-a-hlq3oc44l-dinamo-corjar.vercel.app`, que es también el host con el que `vercel crons list` sirve hoy las dos tareas (comprobado el 1-dic-2026 con `vercel alias ls`). `vercel crons list` lo confirma contra lo desplegado: `p2p-check-pending` `0 8 * * *`, `sync-feed-health` `0 7 * * *`, `modified: []`, `undeployed: []`. La evidencia posterior al despliegue que pide Evertec se captura **después** de la primera corrida diaria, el **2-dic-2026 a las 08:00 UTC** (03:00 Colombia): capturarla antes no tiene ninguna corrida diaria que mostrar, y una ventana que empiece antes del último barrido de la recurrencia de 10 minutos (15:40:49 UTC del 1-dic) las arrastra y sale `INCOMPLETA`.

---

## 1. Resumen Ejecutivo del Estado del Proyecto

Se ha completado el 100% de los requerimientos técnicos y de seguridad exigidos por las guías oficiales de certificación de **Evertec PlacetoPay WebCheckout (WC)** y **Suscripción/Tokenización**. La plataforma web se encuentra desplegada y funcionando en producción sobre Vercel, con su base de datos PostgreSQL en Neon sincronizada con la aplicación de escritorio de mostrador.

Se superaron y blindaron las 4 observaciones principales formuladas por el analista de certificaciones (Julián Guerrero):
1. **Validación estricta de documentos según catálogo PlacetoPay** (frontend y backend).
2. **Aislamiento total de la página de retorno (`/pago/retorno`)** respecto a consumos de la pasarela y configuración de la Sonda diaria en `vercel.json`.
3. **Definición de reversos** centralizada en el Panel Administrativo de PlacetoPay.
4. **Definición y defensa legal/técnica del flujo de Suscripción/Tokenización** para cobro de garantías y deducibles de siniestros, combustible y multas de tránsito (SIMIT).

---

## 2. Requerimientos de Certificación Evertec Implementados

### 2.1 Validación y Normalización de Documentos
- **Ubicación:** `src/lib/utils/documentValidation.ts`, `src/lib/components/BookingModal.svelte`, `src/routes/api/reservations/+server.ts`.
- **Catálogo Oficial PlacetoPay:** Soporte estricto de tipos `CC`, `CE`, `PPN`, `TI`, `NIT`, `RUT`.
- **Homologación de Pasaporte:** Cualquier referencia previa a `PAS` se normaliza automáticamente a `PPN` antes del envío a PlacetoPay.
- **Reglas Regex Validadas:**
  - `CC`: `/^[1-9][0-9]{3,9}$/` (no permite empezar en cero; entre 4 y 10 dígitos numéricos).
  - `CE`: `/^([a-zA-Z]{1,5})?[1-9][0-9]{3,7}$/` (hasta 5 letras iniciales opcionales + 4 a 8 dígitos; máximo 12 caracteres).
  - `PPN`: `/^[a-zA-Z0-9_]{4,16}$/` (alfanumérico, longitud 4 a 16).
  - `TI`: `/^[1-9][0-9]{4,11}$/` (5 a 12 dígitos, no inicia en cero).
  - `NIT` y `RUT`: `/^[1-9]\d{6,9}$/` (7 a 10 dígitos, sin dígito de verificación).
- **Sanitización en Tiempo Real:** En el modal de reserva, el campo de documento utiliza `inputmode="numeric"` cuando el tipo es puramente numérico e impide ingresar caracteres no válidos.

### 2.2 Sonda / Cronjob y Aislamiento de la Pasarela
- **Ubicación:** `vercel.json`, `src/routes/api/cron/p2p-check-pending/+server.ts`, `src/routes/pago/retorno/+page.svelte`.
- **Aislamiento en `/pago/retorno`:** Se removió completamente el método `refreshFromGateway()` / `QuerySession` directo desde el cliente. La pantalla de retorno solo lee el estado consolidado de la base de datos local (`/api/reservations?code=...` o `?requestId=...`). Esto evita consumos redundantes o manipulaciones del cliente al recargar la página.
- **Mecanismos Oficiales de Actualización:**
  1. **Webhook principal (URL de Notificación):** `POST /api/webhooks/placetopay`, recibe la notificación asíncrona de Evertec, valida la firma, consulta la sesión y actualiza la reserva y el token.
     - **Firma SHA-1 y SHA-256:** se acepta `SHA1(requestId + status.status + status.date + P2P_TRAN_KEY)` en hex sin prefijo (40 caracteres) y el formato nuevo `sha256:<64 hex>`, que usa SHA-256 sobre la misma cadena. El prefijo elige el algoritmo, se exige que la firma sea hexadecimal y la comparación es con `timingSafeEqual`. Firma ausente, mal formada o calculada con otro secreto → 401 sin tocar la base de datos. Evertec puede activar SHA-256 en la cuenta sin ventana de 401.
     - **Estado:** nunca se toma del cuerpo de la notificación; solo se aplica lo que confirma `QuerySession`. Si la pasarela no puede confirmarlo, se responde 502 para que Evertec reintente.
     - **Idempotencia:** si el pago ya está `APROBADO`, la notificación repetida responde 200 con `duplicate: true` sin reescribir pago ni reserva. Si la reserva está `CANCELADA`, un `APPROVED` tardío no la revive: se registra un `SyncLog` de auditoría (`ignored: RESERVA_CANCELADA`) y se responde 200 para detener los reintentos.
  2. **Sonda de contingencia:** `GET /api/cron/p2p-check-pending`, configurada en `vercel.json` con **un único barrido cada 24 h** (`0 8 * * *`, 08:00 UTC / 03:00 Colombia; el ajuste que pidió Evertec el 30-nov-2026 porque la URL de Notificación es el mecanismo principal; `sync-feed-health` corre a diario a las `0 7 * * *`):
     ```json
     {
       "crons": [
         {
           "path": "/api/cron/p2p-check-pending",
           "schedule": "0 8 * * *"
         },
         {
           "path": "/api/cron/sync-feed-health",
           "schedule": "0 7 * * *"
         }
       ]
     }
     ```
     - **Sonda manual para sesión de prueba:** Durante la llamada de certificación con Evertec, se puede disparar en vivo vía:
     `curl -H "Authorization: Bearer $CRON_SECRET" https://www.dinamorentacar.co/api/cron/p2p-check-pending`

     > ✅ **Nota superada (28-nov-2026):** el dominio nuevo `dinamorentacar.co` ya resuelve a Vercel, así que el comando de arriba funciona tal cual. Texto original, conservado como registro: «Mientras el DNS siga en Hostinger, ese comando no funciona: `dinamorentacar.com` todavía no resuelve a Vercel. Usar el origen `*.vercel.app` del despliegue vigente (`dinamo-rent-a-ajl4et3bw-dinamo-corjar.vercel.app`).»

     (la sonda exige el bearer en todos los entornos; `?test=true` solo se acepta fuera de producción).

     - **Despliegue de la programación definitiva (1-dic-2026):** hasta ese día el `0 8 * * *` existía solo en el `vercel.json` local de la rama de trabajo, mientras `main` seguía con `*/10 * * * *`; por eso el programador de Vercel ejecutaba la sonda cada 10 minutos. Se publicó en `main` con el **PR #40** (`ca7b47d`, merge `5186dd2`) y el despliegue de Production dejó el cron en `0 8 * * *` (`vercel crons list` → `modified: []`, `undeployed: []`, `enabled: true`; sin bearer la sonda sigue respondiendo **401**). Lo que falta para cerrar el punto 5 con Evertec no es desplegar, sino la captura de **una ejecución diaria real**, que se toma **después del barrido del 2-dic-2026 a las 08:00 UTC** (03:00 Colombia).
  - **Barrido de tokens vencidos:** la misma ejecución diaria marca `EXPIRADO` todo `payment` con `tokenValidUntil` ya cumplido (excluye los `CANCELADO` y `EXPIRADO`), escribe su `SyncLog` (`purpose: "EXPIRACION"`, `source: "CRON"`) y **no** llama a la pasarela. La respuesta incluye `expiredTokenCount` y `expiredTokens`; con eso el estado no depende de que alguien intente cobrar.
- **Panel con el token cancelado (26-nov-2026):** en `/admin/reservas`, una reserva cuyo token quedó `CANCELADO` ya no ofrece el botón de cobro: la fila muestra solo «Actualizar medio de pago» (re-tokenización) y el modal del último cargo rechazado cierra con «Cerrar», sin CTA de reintento. El ajuste está integrado en `main` (`3e52a65`, PR #15 `fix/cobro-token-cancelado`): el CTA exige un token `ACTIVO` y, tras un rechazo, la reserva se relee de la base antes de decidir qué ofrecer, de modo que el panel nunca propone un cobro que la pasarela va a rechazar.

### 2.3 Seguridad y Prevención de Fraude (Anti-Card Testing y Anti-Spam)
- **Ubicación:** `src/lib/server/rateLimit.ts` (contador compartido en PostgreSQL `rate_limit_counters` con `INSERT ... ON CONFLICT ... RETURNING` atómico, hash de IP en lugar de IP cruda y respaldo en memoria por instancia).
- **Límites por IP:**
  - Creación de reservas (`/api/reservations`): máximo 15 peticiones por cada 10 minutos por IP.
  - Creación de sesión de pago (`/api/payments/create-session`): máximo 8 intentos por cada 10 minutos por IP (mitiga ataques automatizados de prueba de tarjetas o *card testing*).
  - Login administrativo (`/api/admin/login`): máximo 5 intentos fallidos, tras los cuales la IP se bloquea por 15 minutos.

### 2.4 Cumplimiento Legal y Consentimiento Explícito
- **Ubicación:** `src/lib/components/BookingModal.svelte`.
- Dos checkboxes independientes y **desmarcados por defecto**:
  1. Términos y Condiciones del contrato de alquiler.
  2. Política de Privacidad y Tratamiento de Datos (Ley 1581 de 2012).
- Ambos enlaces abren en pestañas independientes (`/terminos` y `/privacidad`).

### 2.5 Modelo de Negocio de Garantías y Tokenización
- **Ubicación:** `src/lib/server/placetopay.ts`, `src/routes/api/payments/collect/+server.ts`.
- **Estructura enviada a PlacetoPay:** `payment.subscribe = true` en la sesión inicial para vincular el medio de pago del cliente.
- **Almacenamiento (PCI-DSS):** Dinamo Rent a Car **no almacena** PAN, CVV ni fechas de caducidad. Únicamente se persiste el string alfanumérico opaco `token`, franquicia y últimos 4 dígitos enmascarados en la tabla `payments`.
- **Cobros posteriores:** Endpoint `/api/payments/collect` que consume el servicio `POST /api/collect` de PlacetoPay utilizando el token guardado. Reservado exclusivamente para conceptos contractuales probados (daños con acta de entrega, faltante de gasolina, comparendos de tránsito SIMIT).
- **Token vencido (`tokenValidUntil` ya cumplido):** `/api/payments/collect` rechaza el cobro **antes** de generar la referencia y **sin llamar a la pasarela**. Marca `tokenStatus = "EXPIRADO"`, registra un `SyncLog` (`purpose: "EXPIRACION"`, `gatewayCalled: false`), no crea `DepositCharge` ni consume intentos, y responde **400** con `{ ok: false, status: "EXPIRED", tokenStatus: "EXPIRADO", retokenizationRequired: true }` y el mensaje: «El token de la tarjeta venció el {fecha} y quedó marcado como EXPIRADO. Registra una nueva tarjeta de garantía (re-tokenización) antes de cobrar. No se envió ningún cargo a la pasarela.» Criterio (`isTokenExpired`, `src/lib/utils/tokenValidity.ts`): `YYYY-MM-DD` vale hasta el final de ese día en UTC, una hora sin zona se toma como UTC y una fecha ausente o ilegible **no** se marca. En el panel el token aparece como **EXPIRADA** con la fecha, sin botón de cobro y con la re-tokenización a la vista.
- **Sin veredicto ≠ rechazo:** si `/api/collect` no responde (timeout, red o credenciales ausentes), el cobro queda `PENDIENTE`, se responde **502** y el token sigue ACTIVO; ese fallo no cuenta para los 3 intentos consecutivos que invalidan la tarjeta.
- **`description` normalizado (25-nov-2026):** Evertec reportó un error de validación en el cobro con token asociado a `payment.description`. El valor se construye en el servidor (`Dinamo Rent: CONCEPTO - detalle (Reserva CODIGO)`) y se sanea con `sanitizeGatewayText()`: ASCII imprimible, sin guiones tipográficos ni saltos de línea, sin `#`, `%`, `&`, `@`, `[]`, máximo 200 caracteres. En `deposit_charges.description` se guarda esa misma versión saneada (la que se envió a la pasarela), no el texto libre original; el registro de auditoría se completa con `concept`, `amount`, `status`, `p2pRequestId` y `p2pStatusMessage`.
- **Validación ≠ rechazo:** un HTTP no-2xx o un `REJECTED` por campo/formato se clasifica como `PENDING` (502, cargo `PENDIENTE`), no consume intentos y no invalida el token.
- **Re-tokenización administrativa (25-nov-2026):** `POST /api/payments/token/resubscribe` crea una sesión con `subscription` **sin** `payment`; el retorno `GET /api/payments/token/resubscribe/return/[reservationId]` (lógica en `src/lib/server/resubscribeReturn.ts`) guarda el token sin tocar el pago ni la reserva y valida la sesión contra el log de creación de esa reserva. En el panel: `/admin/reservas` → escudo → «Registrar tarjeta de garantía» / «Actualizar medio de pago». Permite certificar el ciclo completo (tokenización sin cobro → rechazo recuperable → rechazo no recuperable → invalidación → bloqueo de nuevos cobros).
- **Webhook de tokenización pura:** responde `tokenUpdated: true` y solo actualiza el instrumento; nunca marca la reserva como `PAGADA`.
- **Estado de la respuesta a Evertec (25-nov-2026; actualizado el 26-nov-2026):** la respuesta cubre los dos puntos pendientes que envió el analista el 25-nov. (1) `description` del Collect: causa raíz, normalización, request final enmascarado, clasificación de errores de validación como `PENDING` y evidencia (`9b228d3`). (2) tokenización sin `payment`: ruta en el panel, request a la pasarela, retorno, webhook `subscriptionOnly` y los cinco escenarios certificables. Versión enviada ese día: `main` @ `8aa31f1` (suite completa, `npm run check` y build en verde en el check requerido). Versión publicada: `main` @ `9489a39`, que añade al retorno por ruta (`d0ea067`) y al guardado de últimos 4 y vigencia (`5d91164`) el parser que prefiere `payment[].status` (`ef32c55`, `9e4b380`), el runbook y la evidencia (`c41f2a1`, `455c0cb`) y la revocación del token anterior (`9489a39`). Evertec validó el 26-nov los rechazos recuperables y entregó las tarjetas de sandbox, incluida la bloqueada `4716 3751 8409 2180` con la que se cerró el escenario 3. La respuesta del 26-nov-2026 sigue **en preparación y sin enviar**: cuando se envíe, confirmará esa validación, informará del ajuste del botón de cobro y llevará adjuntas las ocho capturas de los cinco escenarios. Quedan pendientes el envío y la fecha de la sesión asistida. ✅ **Superado el 29-nov-2026:** el correo con los datos de producción se envió ese día (ver §6.4); lo que queda es la respuesta de Evertec, no el envío.
- **Evidencia ejecutada (26-nov-2026, `checkout-test`):** la corrida que respalda las capturas versionadas es la de `DIN-2026-9401` (escenario 1, tokenización sin cobro, sesión 3971301, token `f5f62baf…`), `DIN-2026-9402` (escenario 2: dos `Collect` con 402 y `attempts` 1 y 2, `requestId` 3971303 y 3971304; escenario 4a: tercer rechazo `requestId` 3971305 con `tokenInvalidation.applied` y token `CANCELADO`; escenario 5: 400 local «El token de la tarjeta fue cancelado y no admite nuevos cobros», sin tráfico a la pasarela), `DIN-2026-9403` (escenario 4b: invalidación manual 200 con motivo y auditoría, sesión 3971306) y `DIN-2026-8358` (escenario 3: tokenización de la tarjeta bloqueada de Evertec en la sesión 3971788 y un único `Collect` `requestId` 3971789 por $87.500 → 402, `attempts: 1`, motivo «Tarjeta bloqueada o cancelada», `tokenInvalidation.applied: true` y token `CANCELADO`). Las ocho capturas viven en `docs/evidencia/` y el índice `docs/evidencia/README.md` mapea escenario → archivo → `requestId` → estado. **Los cinco escenarios quedan ejecutados.** El escenario 3 destapó un fallo del parser del `Collect`: Evertec entrega el veredicto global en `status` (`reason: XN`, «Se ha rechazado la petición») y el motivo real del emisor en `payment[].status` (`reason: 37`), y el clasificador solo leía el primero, así que la tarjeta bloqueada se clasificaba como rechazo recuperable y el token seguía `ACTIVO`. La corrección —preferir `payment[].status` y su mensaje, con regresión en `tests/placetopay.subscription.test.ts`— viaja en el paquete de cambios de la respuesta del 26-nov y queda integrada en `main` antes de la sesión de certificación; la captura se tomó con ese ajuste sobre `checkout-test`. Las reservas de la corrida de los escenarios 1, 2, 4 y 5 se eliminaron de la base tras capturar; las del escenario 3 (`DIN-2026-8358` y el intento previo `DIN-2026-6438`) se conservan para que Evertec pueda consultar sus `requestId`. Los datos quedan en ese índice. Una corrida previa del mismo día (`DIN-2026-5278`, `5137`, `8375` y `9370`) sirvió para ajustar el flujo y no tiene capturas versionadas: si aparece en otro documento, no es la evidencia que se envía.
- **Retorno de la tokenización corregido (26-nov-2026):** el botón «Volver al comercio» del checkout SPA devuelve el `returnUrl` sin `requestId`, así que el retorno ya no depende de él. La reserva va en la ruta (`/api/payments/token/resubscribe/return/[reservationId]`) y, si falta el `requestId`, se usa la sesión registrada en `SyncLog` al crear la tokenización (ventana de 40 min; la anterior con `?reservationId=` sigue atendida), pero solo cuando hay **una**: con dos o más sesiones abiertas en esa ventana el retorno es ambiguo, así que se rechaza con un aviso para verificar el medio de pago en el panel en lugar de elegir la más reciente. El respaldo valida la sesión: solo acepta logs de creación de esa reserva, rechaza un `requestId` ajeno y no sobrescribe una tarjeta guardada después de abrir la sesión. Lógica en `src/lib/server/resubscribeReturn.ts`. Probado de punta a punta contra `checkout-test`: reserva `DIN-2026-8226`, sesión 3971271, tarjeta Visa aprobada; «Volver al comercio» llevó a `token=actualizado&reserva=DIN-2026-8226` y el token quedó `ACTIVO` (`d1d71010…`) sin intervención manual. Suite y `npm run check`/`lint` en verde. Además se corrigió el mapeo del instrumento: la pasarela devuelve `lastDigits` y `validUntil` en camelCase, así que `cardLast4` ya se guarda (antes caía en `0000`) y la vigencia del token deja de perderse; reprobado contra sandbox con una Visa `•••• 0008` (`cardLast4: "0008"`, `tokenValidUntil: "2030-12-31"`). Reprobado después con el código ya simplificado (`DIN-2026-4170`, sesión 3971292): mismos valores (`0008`, `2030-12-31`) y reserva de prueba eliminada al terminar.
- **Automerge corregido (26-nov-2026):** `check.yml` ahora corre en `push` solo para `main`; en una rama de PR únicamente existe el run de `pull_request`, que es el que dispara el merge. Así se elimina el contexto duplicado que hizo fallar el automerge del PR #6 («base branch policy prohibits the merge») y `automerge.yml` reintenta el merge si GitHub aún no da el PR por mergeable. El PR #6 falló por ese contexto duplicado y hubo que mergearlo a mano; con el arreglo, el automerge mergeó solo los PR #7 y #8 (`main` quedó entonces en `8aa31f1`; hoy está en `9489a39`).
- **Token anterior al reemplazar la tarjeta (`9489a39`):** `POST /api/payments/token/resubscribe` sustituye el token guardado en `payments` y ahora **sí** revoca el anterior en la pasarela. El retorno (`src/lib/server/resubscribeReturn.ts`) y el webhook `subscriptionOnly` llaman a `revokeReplacedToken` (`src/lib/server/tokenReplacement.ts`): se invoca `/api/instrument/invalidate` sobre el token previo, se registra `PREVIOUS_TOKEN_REVOKED` en `SyncLog` (o `PREVIOUS_TOKEN_REVOKE_FAILED` si la pasarela no confirma) y, si la revocación falla, el token nuevo queda guardado igual. No se revoca nada cuando el token recibido es el mismo que ya estaba. El endpoint manual `POST /api/payments/token/invalidate` sigue disponible para una baja explícita.

- **Desacoplamiento de cifras rígidas en UI:** Se ajustaron los textos en web ([BookingModal.svelte](file:///d:/Proyectos/Dinamo_Rent_a_Car%20WEB/src/lib/components/BookingModal.svelte), [CarCard.svelte](file:///d:/Proyectos/Dinamo_Rent_a_Car%20WEB/src/lib/components/CarCard.svelte), [retorno/+page.svelte](file:///d:/Proyectos/Dinamo_Rent_a_Car%20WEB/src/routes/pago/retorno/+page.svelte)) para indicar *"Depósito / Garantía: Según contrato de alquiler"*, evitando confusiones con los deducibles reales de póliza (\$2.500.000 COP).

**Acta de la corrida del 26-nov-2026 (anexo parcial):** [`ACTA_CERTIFICACION_EVERTEC_2026-11-26.md`](ACTA_CERTIFICACION_EVERTEC_2026-11-26.md) recoge **solo** lo verificado ese día contra el sandbox: registro manual del consentimiento, re-tokenización en la sesión 3972115 y cobro aprobado de 1.000 COP con referencia `COL-DIN-2026-9107-MWYD04L9` y autorización `482566`, sobre la reserva de ensayo `DIN-2026-9107`, eliminada después de la corrida y conservada en `SyncLog`. No sustituye a la [`PLANTILLA_ACTA_CERTIFICACION.md`](PLANTILLA_ACTA_CERTIFICACION.md) ni a la sesión asistida: declara 3 `CUMPLE` y deja como `PENDIENTE` los cinco escenarios de la matriz y la notificación entrante. Ambos quedan versionados en `docs/` junto con el resto de la documentación de certificación (runbook, QA y paquete de evidencia), de modo que este enlace no apunta a un archivo fuera del repositorio.

### 2.6 Medios de pago, IVA y datos de recaudo (definiciones del 23-nov-2026)

**Medios habilitados:** únicamente **tarjetas de crédito y débito de bancos internacionales** (Visa, Mastercard, American Express). **PSE, Nequi y transferencias bancarias quedan descartados** para esta certificación: no son tokenizables y no sirven para respaldar la garantía. La FAQ de la home (`src/routes/+page.svelte`, `index.html` e `index.template.html`) ya no anuncia esos medios; el resumen del checkout solo muestra tarjetas.

**IVA 19% (implementado):** las tarifas publicadas **no incluyen IVA**. El impuesto se calcula sobre el subtotal (vehículo + seguro + adicionales) y **se suma**; contabilidad confirmó que todos los ítems van al 19%.
- `src/lib/utils/taxes.ts`: `IVA_RATE = 0.19` y `calcTaxes()` → `{ subtotal, iva, total }`, con `iva = round(subtotal × 0,19)` y `total = subtotal + iva`.
- `src/routes/api/reservations/+server.ts`: calcula el IVA al crear la reserva y guarda `totalAmount` con IVA; la API devuelve `subtotalAmount` y `taxAmount`.
- `src/lib/server/placetopay.ts`: envía `payment.amount.taxes: [{ kind: "valueAddedTax", base, amount }]` cuando la base es válida y menor que el total (una reserva antigua sin IVA no declara un impuesto en cero).
- `src/routes/api/payments/create-session/+server.ts`: envía `taxBaseCOP` = vehículo + seguro + adicionales, de modo que `base + impuesto = total` cobrado.
- Desglose visible **Subtotal (sin IVA) / IVA 19% / Total** en el modal (`BookingModal.svelte`), en el comprobante `/pago/retorno` y en el panel `/admin/reservas`.
- Verificado con `npm run check` (0 errores) y `npm run test` (23/23, incluida `tests/taxes.test.ts`).

**Cuenta de recaudo (enviada a Evertec):**

| Campo | Valor |
|---|---|
| Banco recaudador | Bancolombia |
| Tipo de cuenta | Ahorros |
| Número de cuenta | 098 000044 44 |
| Titular | DINAMO RENTA CAR S.A.S. — NIT 900694866-3 |
| Soporte | Certificación bancaria de la cuenta, disponible para adjuntar al correo |

**Acceso del analista (`/admin`):** se definió una **clave temporal de certificación** para `ADMIN_PASSWORD`, que se comparte en el hilo con Evertec y **se rota al cierre** de la certificación. El valor no se versiona en este repositorio; vive en las variables de entorno de Vercel y en el correo al analista. El login solo pide contraseña (no usuario) y bloquea la IP 15 minutos tras 5 intentos fallidos.

---

## 3. Mejoras de Experiencia de Usuario y Flujo de Reserva

### 3.1 Resolución Proactiva de Disponibilidad y Fechas
- **Problema previo:** Si un cliente seleccionaba un vehículo ocupado, el error saltaba al final (Paso 3) y no permitía cambiar fechas ni auto dentro del modal.
- **Solución implementada:**
  - Nuevo endpoint preventivo `GET /api/reservations/check-availability?vehicleId=...&pickupDate=...&returnDate=...`.
  - Verifica unidades disponibles (`units`) contra reservas confirmadas/pagadas.
  - Al detectar conflicto, despliega un panel destacado con dos botones:
    - 🔄 **"Cambiar fechas u horas"**: Despliega selectores inline para ajustar entrega/devolución y revalidar con un clic.
    - 🚗 **"Elegir otro vehículo disponible"**: Cierra el modal y desplaza suavemente la vista a la sección de flota (`#flota`).
  - Botón de avance deshabilitado con etiqueta informativa *"Fechas Ocupadas"*.
  - En el Paso 1 se agregó el botón permanente *"Modificar fechas"*.

### 3.2 Digitalización de Documentos (Cédula y Licencia)
- **Captura en Web:** En el Paso 2 del modal, el usuario puede subir o tomar foto de su documento de identidad y de su licencia de conducción.
- **Compresión del lado del cliente:** `src/lib/utils/imageCompression.js` comprime automáticamente las imágenes a 1280px máx con calidad 0.75 WebP/JPEG antes de guardarlas en base de datos.
- **Sincronización con Mostrador (App de Escritorio):**
  - La app de escritorio (`D:\dinamo_rent_tr`) cuenta con `DocumentosDigitalizadosModal.svelte`.
  - Permite al personal de mostrador previsualizar cédula, licencia y firma en alta definición, descargarlas o imprimirlas en hoja tamaño Carta para el expediente físico.

### 3.3 Copy sin promesas de correo electrónico
- **Decisión:** el proyecto **no envía correos transaccionales**: ni voucher, ni comprobante, ni confirmación de reserva. El correo del conductor se captura solo como dato de contacto.
- **Criterio de copy:** ningún texto visible (web, panel o comprobante) debe prometer un envío por email. Las vías reales de entrega son el comprobante imprimible de `/pago/retorno`, el botón de WhatsApp al asesor y el código de reserva copiable.
- **Ajustes aplicados (25-nov-2026):**
  - `/pago/retorno`, paso 2: «Guarda tu comprobante» — se imprime con «Imprimir Comprobante» o se envían los datos al asesor por WhatsApp.
  - `src/routes/terminos/+page.svelte` §3: la confirmación escrita se emite «por WhatsApp o mediante el comprobante de la reserva en la web» (antes: «correo electrónico o WhatsApp»).
  - `index.template.html` (landing estática; regenerar con `npm run generate:index`): el contrato «queda disponible en el comprobante de tu reserva, listo para imprimir» y la etiqueta queda como «Correo Electrónico *», sin «(para contrato PDF)».
- **Fuera de alcance:** los planes comerciales (`Plan_Maestro_Dinamo_Rent_a_Car.pdf`, `Plan_de_Integracion_Web_Dinamo_Rent_a_Car.pdf` y sus generadores `generate_pdf.py` / `generate_consolidated_pdf.py`) mencionan Amazon SES como integración **futura** dentro del cronograma, no como capacidad actual del sitio.

### 3.4 Nota técnica: limpiar la query del aviso de tokenización (SvelteKit 3.0.1)
- **Contexto:** al volver de PlacetoPay, `/admin/reservas` recibe `?token=…&reserva=…` (o `?detalle=…`). El aviso se lee una sola vez al montar y la URL debe quedar limpia, para que recargar no repita el mensaje de una operación ya cerrada.
- **Trampa de la versión:** ni `replaceState` (deprecado) ni `goto(url, { shallow: true, replace: true })` actualizan `page.url`. Ambos terminan en `update_state`, que reescribe el historial con `history.replaceState` **sin** pasar por `update_url` (`client.js:2888-2976`); `update_url` solo se llama en el camino de `popstate`. Por eso, limpiar la query desde un `$effect` que lea `page.url` o `page.state` deja la guardia siempre activa: el efecto se reejecuta sin fin, la consola se llena de «Throttling navigation to prevent the browser from hanging» y el panel deja de responder.
- **Arreglo aplicado (26-nov-2026):** la limpieza vive en `onMount`, con un único `goto(resolve('/admin/reservas'), { state: page.state, shallow: true, replace: true })`. Sin reaccividad no hay reejecución, el banner sigue visible y el historial no gana entradas; `shallow` evita reejecutar el load. Efecto conocido: `page.url` conserva la query en memoria hasta la siguiente navegación. En esta página solo se lee al montar, así que no afecta, pero no conviene apoyarse en ella para otra cosa.
- **Sin cambios en el retorno:** `src/lib/server/resubscribeReturn.ts` (validación de la sesión, `querySessionWithRetry` y persistencia del token) quedó intacto; el arreglo es solo de presentación en el panel.
- **Barrido del resto del proyecto (26-nov-2026):** no hay ningún otro `replaceState`/`pushState` ni ningún otro `goto` con `shallow`; los únicos lectores de `page.url` son informativos (`/pago/retorno` con `$derived` para `reference` y `requestId`, y `readTokenNotice()` en `/admin/reservas`, que solo se ejecuta al montar) y los `goto` de `admin/+layout` (logout) y `admin/login` son navegaciones reales, sin query que limpiar. El único `$effect` restante (`admin/precios`) copia `data.vehicles` al estado local y no toca la URL. No queda ningún otro caso con este riesgo.

---

## 4. Arquitectura de Base de Datos y Modelos Prisma

El esquema en `prisma/schema.prisma` (PostgreSQL en Neon) incluye:
- `Vehicle`: Catálogo de flota, categorías, precios, unidades físicas (`units`), estado de disponibilidad.
- `Customer`: Maestro de clientes únicos (cero duplicados por documento).
- `Reservation`: Código único `code` (el código que emite `main` desde `81592f7` es `DIN-2026-XXXXXXXX`, 17 caracteres; **cabe en el ERP**: las dos tablas de sync lo guardan como `VARCHAR(32)` — `src-tauri/migrations/0029_sync_web_pago.sql:25` y `0030_web_sync_ack.sql:23` del repo del ERP — y el puente recorta a 32 antes de escribir; ver la nota del 8-dic), fechas, snapshot de conductor, fotos comprimidas del expediente (`docPhotoUrl`, `licensePhotoUrl`, `signatureDataUrl`, cifradas en reposo), estado (`PENDIENTE`, `CONFIRMADA`, `PAGADA`, `EN_CURSO`, `FINALIZADA`, `CANCELADA`), flag `synced` y `desktopRef`.
- `Payment`: Relación 1:1 con reserva, montos, estado (`PENDIENTE`, `APROBADO`, `RECHAZADO`), datos Evertec (`p2pRequestId`, `p2pProcessUrl`, `token`, `tokenStatus`, `tokenValidUntil`, `tokenFranchise`, `cardBrand`, `cardLast4`).
- `DepositCharge`: Histórico de cobros posteriores sobre el token (Deducible, Gasolina, Días extra, Multas) con auditoría.
- `SyncLog`: Registro de eventos para sincronización bidireccional web ↔ escritorio.

---

## 5. Variables de Entorno del Proyecto

### 5.1 En Vercel (Producción y Preview)
| Variable | Descripción | Valor / Estado |
|---|---|---|
| `DATABASE_URL` | Pooler Neon PostgreSQL con SSL | Configurado |
| `DIRECT_URL` | Conexión directa Neon PostgreSQL | Configurado |
| `NODE_ENV` | Entorno de ejecución | `production` |
| `P2P_ENV` | Entorno PlacetoPay (`test` / `prod`); **obligatoria con `NODE_ENV=production`** | `test` — verificado el 27-nov-2026 leyendo el valor real del proyecto (cambiar a `prod` post-certificación, §6.2) |
| `P2P_LOGIN` | Identificador de comercio Evertec | Credencial oficial Dinamo Rent |
| `P2P_TRAN_KEY` | Llave transaccional secreta Evertec | Credencial oficial Dinamo Rent |
| `P2P_MOCK` | Simulador local de la pasarela (solo desarrollo/test) | `false` / ausente: en producción el simulador está deshabilitado aunque el flag llegue a `true` |
| `P2P_PAYMENT_METHODS` | Medios de pago admitidos en `POST /api/session` (códigos Evertec separados por coma). La aplican la sesión de pago y la de tokenización pura (`/api/payments/token/resubscribe`), que antes aceptaba PSE o Nequi | No configurada en Vercel: el código aplica `visa,master,amex` (solo tarjetas). Para habilitar otro medio hay que añadirla y redeployar |
| `P2P_RETURN_URL` | **No la lee el código**: el `returnUrl` se arma con el origen de la petición (`create-session` y `resubscribe`) | Puede seguir en Vercel sin efecto; el valor real es el del dominio que atiende la reserva |
| `P2P_NOTIFICATION_URL` | **No la lee el código**: la URL de notificación se registra en el panel de Evertec (ver §2.2 y el documento técnico §5.6) | `https://www.dinamorentacar.co/api/webhooks/placetopay` — falta confirmar que esté registrada en la cuenta de **producción** de Evertec (la de sandbox ya no aplica al corte, §6.2) |
| `CRON_SECRET` | Secreto de la sonda (`Authorization: Bearer …`); **obligatorio**: sin él la sonda responde 401 (fail closed) | **Configurado en Production el 27-nov-2026** (32 bytes aleatorios, cargado por stdin, tipo Secret, valor no versionado). Verificado por HTTP: 401 sin cabecera y **200** con Bearer. Vercel Cron envía la cabecera sola. `?test=true` solo se acepta fuera de producción. Evidencia: `docs/evidencias/SONDA_200_PRODUCCION_2026-11-27.txt`, **superada** por [`evidencias/SONDA_PRODUCCION_2026-11-30.txt`](evidencias/SONDA_PRODUCCION_2026-11-30.txt) (sondas contra `.co`: `308` del apex, `401` de la sonda y de la salud del feed). La captura con `200` en el dominio nuevo sigue pendiente de `P2P_ENV=prod` y las credenciales productivas |
| `ADMIN_PASSWORD` | Contraseña acceso `/admin` | Clave de certificación (valor solo en Vercel y en el correo a Evertec). **Login verificado en producción el 2-dic-2026 (HTTP 200): no hizo falta rotarla** |
| `ADMIN_SECRET` | Llave secreta HMAC firma de cookies admin | Configurado y vigente: con la clave del 2-dic-2026 el login responde 200, no 503. **No se rotó** |
| `DESKTOP_SYNC_TOKEN` | Token para sincronización de escritorio | Configurado |
| `PII_KEY` | Cifrado en reposo (AES-256-GCM, prefijo `enc:v1:`) de los datos personales y de los índices ciegos `docNumberHash`/`emailHash`/`customerEmailHash`/`customerIdNumberHash`. 32 bytes en base64 o 64 caracteres hex | **Creada y rotada el 1-dic-2026** en **Production y Preview con el mismo valor** (`crypto.randomBytes(32)` → 64 caracteres hex, generada en un archivo temporal fuera del repositorio y fijada con `vercel env add --value … --force --sensitive`, tipo **Secret**, nunca impresa; Preview sin restricción de rama). La rotación se hizo con la base aún en **0 filas cifradas**, así que no dejó nada ilegible; el valor anterior se descartó. **Valor vigente desde el deploy de Production `3xqwecl4d`** —el redeploy de `28eui00yi` que **estrenó** la clave—. El despliegue que sirve el dominio **no es un ID fijo**: es el último build de `main`, y hereda la misma clave porque la variable vive en el entorno y se resuelve en cada build (al redactar esto la servía `ltfegwpk9`, el redespliegue por Git de `4d5b5a9`; cada merge posterior lo sustituye por otro con el mismo valor). Sin ella, con `NODE_ENV=production`, clientes y reservas responden 500 (fail closed). **Desde aquí no se rota**: cambiarla dejaría ilegibles las 21 filas ya cifradas —10 clientes y 11 reservas, barrido del 2-dic-2026—, y el valor **no es recuperable** desde Vercel — la copia en el gestor de secretos del comercio se guardó el 2-dic-2026 y el archivo temporal se borró ese mismo día. Corte, backfill y aviso de duplicados: [`PLAN_CORTE_PRODUCCION.md`](PLAN_CORTE_PRODUCCION.md) §0.2 |

> **Nota de Seguridad (Fail Closed):** En producción (`NODE_ENV=production`), si `ADMIN_PASSWORD` o `ADMIN_SECRET` no existen, el endpoint de login responde HTTP 503 por diseño, impidiendo el uso de claves por defecto.
>
> **Nota de Seguridad (Credenciales PlacetoPay):** `P2P_ENV` es **obligatoria** cuando `NODE_ENV=production` (`36422fe`): si falta, `src/lib/server/placetopay.ts` devuelve error y **no** llama a la pasarela, así que un redeploy sin la variable falla cerrado en vez de caer al sandbox. Un valor desconocido (`produccion`, `production-x`) también es error; se admiten `prod`/`production` y `test`/`sandbox` (normalizados). Con `P2P_ENV=prod`, si falta `P2P_LOGIN` o `P2P_TRAN_KEY` el comportamiento es el mismo: error explícito, sin credenciales de sandbox por defecto. La creación de sesión falla sin crear `Payment`, la consulta devuelve `ok: false` (el webhook responde 502) y `collect`/`invalidate` devuelven error de configuración.
>
> **Nota de Seguridad (Datos personales):** desde el **1-dic-2026** los campos personales se guardan cifrados y `docNumber`/`email` se buscan por índice ciego (`docNumberHash`/`emailHash`). Desplegado en `main` con el **PR #49** (merge `27e48fb`), con las 12 migraciones aplicadas y `PII_KEY` presente en Production y Preview — valor **rotado el 1-dic-2026**, idéntico en ambos entornos, estrenado por el deploy `3xqwecl4d` y heredado por cada build posterior de `main` (§5.1). `PII_KEY` **no** se rota en el corte ni después: cambiarla deja ilegibles todas las filas ya cifradas. La rotación solo fue posible porque en ese momento producción tenía **0 filas cifradas**; desde el backfill la clave queda fija. **El backfill corrió completo el 2-dic-2026** (`POST /api/admin/pii/cifrar` con `?lote=500`: 10/10 clientes y 11/11 reservas escritas, `restantes` 0, 0 conflictos) y una comprobación de solo lectura sobre `DIRECT_URL` dio 0 campos en claro y 0 índices ciegos sin rellenar en las dos tablas, así que ya no queda ningún cliente con el hash en `NULL` por migrar. `adoptarHeredadoSinHash` **quedó retirado el 2-dic-2026**: la comprobación de solo lectura se repitió tras un ciclo real de escrituras —una reserva creada por `POST /api/reservations` y un barrido del ERP por `POST /api/sync/customers` que devolvió `0` creados y `1` actualizados, encontrando al cliente por el hash— y volvió a dar 0 en los seis conteos, también después de purgar las filas de prueba (§0.2 del plan). **Guardas en marcha:** `npm run lint` falla si una ruta vuelve a buscar por el documento en claro (dos reglas `no-restricted-syntax` en `eslint.config.js`, con la única excepción del filtro de migración de `padron.ts`), y `GET /api/cron/sync-feed-health` (`0 7 * * *`) cuenta a diario los índices ciegos incompletos —documento en clientes, correo y cédula en reservas— (`vigilarPadron`), lo deja en `SyncLog` como `SYSTEM / PADRON_CLIENTES` y lo devuelve en el campo `padron`. Si aparece uno, se corre el backfill otra vez; la adopción no vuelve.

---

## 6. Traspaso de la cuenta, dominio y accesos (27-nov-2026)

**Motivo:** Vercel Hobby prohíbe el uso comercial y el proyecto vivía en la cuenta de agencia (`corjar`). Antes del go-live, el proyecto se transfirió a la cuenta de Dinamo para que facturación, credenciales, datos y dominio queden en cuentas del comercio. La lista de comprobación es el checklist final de §7.

### 6.1 Verificado tras la transferencia

| Elemento | Estado comprobado |
|---|---|
| Cuenta y proyecto | Team **Dinamo-Corjar** (plan **pro**) contiene `dinamo-rent-a-car`; se conserva el mismo proyecto `prj_hoVe6pt2KAMlylXpJKeA87O0yJfu` (no se reimportó) |
| Dominio | **Estado actual:** el sitio se sirve por `dinamorentacar.co` (apex `308` → `www.dinamorentacar.co`) y `dinamorentacar.com` es el dominio del correo, en Hostinger; no aloja la aplicación (§6.2). Registro de la comprobación del 27-nov-2026, ya superada: el proyecto tenía `dinamorentacar.com` y `www.dinamorentacar.com` adjuntos, con `project.verified: true` y `domainOwnership: current-scope` |
| Enlace local al proyecto | `vercel link` re-ejecutado contra `dinamo-corjar/dinamo-rent-a-car`; `.vercel/project.json` actualizado con el `orgId` del team de Dinamo |
| Repositorio | Link de Git intacto: `CORJAR-Computers/dinamo_rent_web`, rama `main` |
| Variables de entorno | **12 en Production**: las 10 heredadas (`DATABASE_URL`, `DIRECT_URL`, `ADMIN_PASSWORD`, `ADMIN_SECRET`, `DESKTOP_SYNC_TOKEN`, `P2P_ENV`, `P2P_RETURN_URL`, `P2P_NOTIFICATION_URL`, `P2P_LOGIN`, `P2P_TRAN_KEY`) más `CRON_SECRET` y `PII_KEY` (creada y **rotada** el 1-dic-2026; valor estrenado por el deploy `3xqwecl4d` y heredado por cada build posterior de `main`, §5.1). En Preview: `DATABASE_URL`, `DIRECT_URL` y `PII_KEY`. Las **12 migraciones** están aplicadas, incluidas `20261130120000_pii_cifrado` y `20261201120000_reservations_doc_photo_columns` |
| Cron | Tras el traspaso había **1** tarea: `/api/cron/p2p-check-pending` con `0 8 * * *` (08:00 UTC / 03:00 Colombia). **Estado actual (30-nov-2026):** dos tareas, `p2p-check-pending` `0 8 * * *` (barrido único cada 24 h) y `sync-feed-health` `0 7 * * *`; entre el 29 y el 30-nov la sonda corrió cada 10 minutos (`*/10`, commit `4256d88`) hasta que Evertec pidió eliminar esa recurrencia. Vale lo que diga `vercel.json` en `main`. **1-dic-2026:** la programación ya está desplegada — PR #40, `ca7b47d`, merge `5186dd2`, deploy de Production `kxy5h93hf` (el que sirvió el cambio; el alias de `www` y el host de los crons son hoy `hlq3oc44l`) — y `vercel crons list` la confirma sin diferencias (`modified: []`). La evidencia de una corrida diaria se captura tras el barrido del 2-dic-2026 08:00 UTC |
| `CRON_SECRET` | Creado el 27-nov-2026 (32 bytes aleatorios, cargado por stdin, tipo **Secret**, valor nunca impreso ni versionado). Sonda verificada por HTTP: **401** sin cabecera y **200** con `Authorization: Bearer …` → `{"ok":true,…}`. Evidencia en [`evidencias/SONDA_200_PRODUCCION_2026-11-27.txt`](evidencias/SONDA_200_PRODUCCION_2026-11-27.txt). **Desde el 8-dic-2026 el preflight lo exige por nombre**: las tres tareas programadas solo aceptan ese bearer y sin él fallan cerradas, purga incluida |
| Despliegue productivo | Redesplegado el 27-nov-2026 (`dpl_2PRM6ps31CJ4ViYzCVUJhjzMvYcz` → `dinamo-rent-a-ajl4et3bw-dinamo-corjar.vercel.app`). El alias de producción es hoy `www.dinamorentacar.co`, no el `.com` (§6.2) |

> El dominio `dinamorent.com` es **otro dominio** (IPs de Google, NS de SiteGround) y no tiene relación con este proyecto. El sitio web del comercio se sirve hoy desde `dinamorentacar.co` (§6.2); `dinamorentacar.com` sigue siendo el dominio del correo. El correo a Evertec sale de `gerencia@dinamorentacar.com` (§6.4); `reservas@dinamorentacar.com` es el contacto y retorno de pago, y `tecnologia@dinamorentacar.com` el contacto técnico declarado en el documento de PlacetoPay, no el remitente.

### 6.2 Pendiente (bloquea el corte a producción)

1. **GitHub App de Vercel en la organización `CORJAR-Computers`.** La instalación de la App **no se hereda** con la transferencia del proyecto: el link de Git sigue presente, pero no está confirmado que la App esté autorizada en la org, así que un `push` puede no desplegar. Comprobación: *Project → Settings → Git* debe mostrar el repositorio **y** la organización autorizada; después, un `push` de prueba a una rama debe generar despliegue de Preview. Si no aparece, un admin de la org debe aprobar la instalación de la GitHub App de Vercel. Mientras tanto, los despliegues se hacen a mano con `vercel deploy` / `vercel redeploy`. ✅ **Resuelto el 30-nov-2026:** la App sí está autorizada — los checks de Vercel aparecen en los commits de `main` y el último despliegue (`03b7f8b`) terminó en `success` el 2026-11-30 00:39 UTC. El 404 de `GET /orgs/CORJAR-Computers/installations` no reflejaba el estado real; un `push` a `main` despliega solo.
2. **DNS en Hostinger sin cambiar.** ✅ **Resuelto el 28-nov-2026 sobre el dominio nuevo:** `dinamorentacar.co` resuelve a Vercel y sirve el sitio — ver [`RUNBOOK_DNS_DINAMORENTACAR_CO.md`](RUNBOOK_DNS_DINAMORENTACAR_CO.md). El `.com` se queda como estaba (con su correo). Se conserva el registro de lo que estaba pendiente: el apex seguía resolviendo a Hostinger (`A 191.101.104.58` y `195.35.60.137`, más dos `AAAA` `2a02:4780:84:bea4:20:5d28:e4cd:9443` y `2a02:4780:84:4a24:d83e:3fd9:b0b0:b2ca`) y `www` es un `CNAME` a `www.dinamorentacar.com.cdn.hstgr.net` (CDN de Hostinger). Para servir desde Vercel: apex `A 216.198.79.1` y `A 64.29.17.1`, **borrando los dos `AAAA`** (si quedan, los clientes con IPv6 seguirían entrando a Hostinger); `www CNAME e3afc53ed41a68b1.vercel-dns-017.com`. **No tocar** NS, MX (`mx1/mx2.hostinger.com`) ni el SPF (`v=spf1 include:_spf.mail.hostinger.com ~all`), que sostienen el correo del comercio. Hasta el cambio, el sitio solo se ve en el dominio `*.vercel.app` y el `returnUrl` del checkout se arma con ese origen. El paso a paso del `.com` quedó superado por [`RUNBOOK_DNS_DINAMORENTACAR_CO.md`](RUNBOOK_DNS_DINAMORENTACAR_CO.md); [`RUNBOOK_CAMBIO_DNS_HOSTINGER_VERCEL.md`](RUNBOOK_CAMBIO_DNS_HOSTINGER_VERCEL.md) se conserva como registro histórico.
3. **URL de notificación en la cuenta de producción de Evertec.** Debe quedar registrada `https://www.dinamorentacar.co/api/webhooks/placetopay` (hoy solo consta la de sandbox). Sin ella no llegan notificaciones asíncronas en producción.
4. **`P2P_ENV=test` todavía.** El paso a `prod` con las credenciales productivas es el corte descrito en [`PLAN_CORTE_PRODUCCION.md`](PLAN_CORTE_PRODUCCION.md) y se hace en un solo redeploy con las tres variables juntas. Las órdenes del día están en [`CORTE_PLACETOPAY_T0.md`](CORTE_PLACETOPAY_T0.md) (variables por stdin, humo sin dinero y plan de aborto).
5. **Pendientes administrativos previos:** ~~rotar `ADMIN_PASSWORD`~~ — **descartado el 2-dic-2026**: el login en producción con la clave vigente responde HTTP 200 (no 503), así que no hace falta rotar `ADMIN_PASSWORD` ni `ADMIN_SECRET`. Queda pasar el proyecto de Neon a la facturación de Dinamo.

### 6.3 Sincronización Web ↔ ERP — Fase A (28-nov-2026)

> **Estado: implementada en el repositorio, pendiente de migrar y desplegar.** Llegó **después** de la
> corrida de certificación del 26-nov: no forma parte de lo que Evertec certificó ese día.

La web publica un feed incremental (`GET /api/sync/events`) con las reservas operativas y su pago
completo, incluido el token de garantía. El mostrador está detrás de NAT, así que es el ERP quien
pregunta con un cursor local (`nextSince`) en vez de recibir notificaciones. El contrato del
endpoint (credencial, `since`/`limit`, campos de `payment`, códigos de respuesta) está en
[`RUNBOOK_FASE_A_SYNC_ERP.md`](RUNBOOK_FASE_A_SYNC_ERP.md).

**Orden obligatorio antes de cualquier redeploy:** aplicar **las dos** migraciones
(`20261128120000_sync_revision_cursor` y `20261129120000_sync_feed_health`) con
`npx prisma migrate deploy` y verificarlas (§1 y §1.1 del
runbook). El build de Vercel **no** aplica migraciones: si se despliega primero, el webhook de
Evertec, la sonda, el cobro y el propio feed responden **500** al escribir `syncRevision` (fallo
cerrado: la transacción se revierte y no queda estado a medias, pero la notificación se pierde
hasta el reintento de Evertec). El rollback no es necesario: la migración es aditiva y el código
anterior ignora la columna.

El consumo vive en el otro repositorio (Fase B, `D:\dinamo_rent_tr`): poller de 30 s, cursor en
Firebird (`WEB_SYNC_CURSOR`) y token por reserva en `WEB_RESERVA_PAGO`.

> **Estado al 29-nov-2026:** la Fase A quedó **desplegada en producción** (PR #36 fusionado en
> `main`, `https://www.dinamorentacar.co/api/sync/events?since=0&limit=1` → HTTP `200`). Las
> dos migraciones (`20261128120000_sync_revision_cursor` y `20261129120000_sync_feed_health`)
> fueron aplicadas en Neon y verificadas con las 4 comprobaciones SQL del runbook (`sin_revision = 0`,
> secuencia en `11`, índice presente). Detalle técnico completo en
> [`HANDOFF_FASE_A_SYNC_ERP.md`](HANDOFF_FASE_A_SYNC_ERP.md).

---

**Verificado el 30-nov-2026:** las dos migraciones están aplicadas en producción (`npx prisma migrate status` → *«Database schema is up to date!»*, 9 migraciones), así que el redeploy del corte ya no depende de migrar. **Actualizado el 1-dic-2026:** se aplicaron las dos del corte de PII y el esquema queda al día con **11** migraciones.

### 6.4 Correo a Evertec con los datos de producción (enviado el 29-nov-2026)

Se envió a Julián Esteban Guerrero Guzmán (copia Laura Calle Ávila) desde `gerencia@dinamorentacar.com`. Contenido: URL productiva `https://www.dinamorentacar.co` (con el aviso de que el apex responde `308` y de que el dominio cambió después de la certificación), URL de notificación `https://www.dinamorentacar.co/api/webhooks/placetopay` (pide registrarla **con** `www` para que la notificación no pase por la redirección), `returnUrl` de pago y de re-tokenización, stack (TypeScript 6, SvelteKit 3.4 sobre Svelte 5.57, Vite 8.3, Node.js 24.x, PostgreSQL con Prisma 7) y la sonda con `Authorization: Bearer $CRON_SECRET`. Pide cuatro cosas: registrar la URL en producción y sandbox, entregar las credenciales productivas y activar el servicio, confirmar si el cambio de dominio exige validación adicional, y confirmar que el `308` del apex no afecta el flujo de notificación.

**Buzón del hilo (confirmado el 2-dic-2026):** el dominio `dinamorentacar.com` **no se retira**. Solo cambió el dominio del sitio web a `dinamorentacar.co`; el correo del comercio se queda donde está, con sus `MX`, SPF, DKIM y DMARC en Hostinger (ver §6.2 y [`RUNBOOK_DNS_DINAMORENTACAR_CO.md`](RUNBOOK_DNS_DINAMORENTACAR_CO.md) §6). Por eso las respuestas de Evertec siguen llegando a `gerencia@dinamorentacar.com` y los correos de seguimiento se envían desde esa misma cuenta: no hay que migrar el buzón ni cambiar de remitente.

**Pendiente de Evertec:** esas cuatro respuestas, y en particular la URL registrada y las credenciales. Con ellas se hace la prueba de punta a punta en producción y se envía la evidencia prometida (`requestId`, hora de llegada y registro del webhook).

**El punto 5 del correo quedó inexacto.** Describe `p2p-check-pending` como `0 8 * * *` y «la única entrada programada», cuando `vercel.json` en `main` tenía entonces **dos** tareas desde el commit `4256d88` (29-nov, 10:05): `p2p-check-pending` `*/10 * * * *` y `sync-feed-health` `0 7 * * *`. Si la captura adjunta muestra el bloque `crons` real, el anexo contradice al texto justo en el punto que Evertec cuestionó durante la certificación. **Resuelto el 30-nov-2026:** Evertec respondió pidiendo un único barrido general cada 24 h, así que la recurrencia de 10 minutos se eliminó y la sonda quedó en `0 8 * * *`; el mismo correo confirma que `sync-feed-health` no entra en la observación por ser validación interna web → ERP. **Estado al 1-dic-2026: la programación diaria ya está desplegada.** El cambio se publicó en `main` con el PR #40 (commit `ca7b47d`, merge `5186dd2`) y su despliegue de Production `dinamo-rent-a-kxy5h93hf-dinamo-corjar.vercel.app` quedó **Ready** (fue el que sirvió el cambio; tras el PR #41 el alias de `www` y el host de los crons son `hlq3oc44l`); `vercel crons list` devuelve `p2p-check-pending` `0 8 * * *` y `sync-feed-health` `0 7 * * *`, con `modified: []` y `undeployed: []`, y la sonda sin bearer sigue en **401**. Lo que queda no es desplegar, sino **capturar la evidencia posterior al despliegue** con una corrida real de la programación nueva: se toma **después del barrido del 2-dic-2026 a las 08:00 UTC** (03:00 Colombia), con `npm run evidencia:cron`, sin `--since` (el default son 24 h acotadas a las 15:45 UTC del 1-dic desde el **PR #42**, `d847514`; el script está en `main` desde el **PR #41**, merge `4b00355`; antes vivía solo en la rama de trabajo), y solo entonces se versiona el `.txt` y se envía a Evertec. El registro del 1-dic-2026 salió **INCOMPLETA** a propósito, porque todavía cuenta las 99 ejecuciones de la recurrencia de 10 minutos anterior y no prueba la programación diaria: es un registro transitorio, así que **se descartó en vez de versionarse** y `docs/evidencias/` solo guarda evidencia válida.

**Evidencia del despliegue:** [`evidencias/SONDA_PRODUCCION_2026-11-30.txt`](evidencias/SONDA_PRODUCCION_2026-11-30.txt), con las sondas del 30-nov contra `www.dinamorentacar.co` y la nota de que supera el registro del 27-nov (tomado contra el alias `.com` y con la programación diaria vigente entonces). No incluye un `200` de la sonda porque ese requiere `CRON_SECRET` y `P2P_ENV=prod`.

## 7. Procedimiento para la Salida a Producción (Checklist Final)

Una vez aprobada la llamada de certificación técnica con Evertec:

1. **Credenciales de Producción PlacetoPay:**
   - Solicitar a Evertec el paso a producción y las nuevas credenciales productivas (`P2P_LOGIN` y `P2P_TRAN_KEY` definitivas).
   - En Vercel Environment Variables:
     - Cambiar `P2P_ENV` a `"prod"`.
     - Actualizar `P2P_LOGIN` y `P2P_TRAN_KEY`.
     - Realizar un Redeploy en Vercel.
   - Solicitar a Evertec la activación de **SHA-256** para las notificaciones: el webhook ya valida ambos formatos (SHA-1 sin prefijo y SHA-256 con prefijo `sha256:`), así que el cambio no requiere despliegue adicional.

2. **Transacciones de Prueba en Producción (Centavo / Valor Mínimo):**
   - Realizar 1 transacción real con tarjeta de crédito propia por valor mínimo permitido o canon de prueba.
   - Verificar la recepción del Webhook en `SyncLog` de la base de datos.
   - Comprobar que en la aplicación de escritorio (`D:\dinamo_rent_tr`) se refleje la reserva pagada con sus documentos digitalizados.
   - Efectuar la anulación o reverso de la transacción desde el **Panel Administrativo de PlacetoPay**.

3. **Cierre de la certificación:**
   - ~~Rotar `ADMIN_PASSWORD` a la clave definitiva de operación y hacer redeploy.~~ **Descartado el 2-dic-2026:** login verificado en producción con la clave vigente (HTTP 200, sin 503), de modo que no se rota `ADMIN_PASSWORD` ni `ADMIN_SECRET` y no hay redeploy por credenciales.
   - Confirmar que la sonda y el webhook sigan en `P2P_ENV=prod` con las credenciales productivas.

4. **Comandos de Verificación Local:**
   - Chequeo de sintaxis, tipos y guardia de contacto:
     ```bash
     npm run check
     ```
   - Suite de pruebas unitarias:
     ```bash
     npm run test
     ```

---

## 8. Aviso por correo de la purga (tope de 365 días)

El cron `GET /api/cron/purgar-fotos` (`0 6 * * *`, 06:00 UTC / 01:00 Colombia) avisa 30 días antes
de que el tope de 365 días borre las fotos del expediente. El correo lo manda
`src/lib/server/avisosPurga.ts` por la API HTTP de Resend (`POST https://api.resend.com/emails`), sin
SDK ni dependencia nueva. Sin configuración **no sale el correo** y la purga sigue igual: queda una
línea `[Purga Fotos] Aviso por correo sin configurar…` en el log y el cron devuelve
`avisoEnviado: false`.

### 8.1 Variables que hacen falta en Vercel

Se fijan en **Production** (el cron solo corre ahí). No hacen falta en Preview ni en local.

| Variable | Valor | Qué pasa si falta o está mal |
|---|---|---|
| `RESEND_API_KEY` | Clave del panel de Resend; empieza por `re_`. Tipo **Secret** | No se manda nada: el log dice «sin configurar» y `avisoEnviado` queda en `false` |
| `AVISO_PURGA_FROM` | Remitente **verificado en Resend**, con nombre y correo: `Dynamo <avisos@dinamorentacar.com>` | Sin verificar el dominio, Resend responde 403 y el log dice `El aviso por correo falló: HTTP 403` |
| `AVISO_PURGA_EMAIL` | Destinatario. Admite varios separados por coma: `mostrador@…,gerencia@…`. Los espacios se ignoran | Sin destinatario no hay envío (se trata como «sin configurar») |

- El dominio del remitente debe estar verificado en Resend con los registros DNS que da su panel
  (SPF y DKIM). El correo del comercio vive en Hostinger (`dinamorentacar.com`): verificar el
  dominio en Resend **no** cambia el MX ni el buzón, solo añade registros de envío (paso a paso en
  §8.2).
- `CRON_SECRET` ya está configurado y sigue siendo obligatorio: sin él el cron responde **401** antes
  de mirar el correo.
- Después de añadir o cambiar estas variables hay que **redesplegar**: la función lee el entorno del
  despliegue, no el del panel.
- El correo solo sale si hay reservas en la ventana de aviso (`avisoTope > 0`) y la corrida **no** es
  una simulación. Que no llegue correo con `avisoTope: 0` no es un fallo: no hay nada que avisar.
- Cada reserva se avisa **una sola vez**. Antes de enviar, la corrida reclama las reservas marcando
  `avisoTopeEn` de forma atómica: si dos ejecuciones se solapan, solo la que reclama todas manda el
  correo y la otra no envía nada y suelta lo que hubiera reclamado. Si falta configuración, no se
  reclama nada. Si el envío falla, el reclamo se suelta (`avisoTopeEn` vuelve a `NULL`) y se reintenta
  al día siguiente. Si una corrida muere entre la marca y el envío, la marca vence en una hora, muy
  antes de la corrida diaria siguiente, que reclama la reserva y la avisa. La simulación no marca
  nada, y `avisoTope` cuenta solo las que aún no se avisaron.

**Cómo añadirlas con la CLI.** El proyecto ya está vinculado (`.vercel/project.json`) y la sesión debe
ser la del equipo dueño del proyecto; `vercel whoami` lo dice. Cada comando pide el valor por teclado,
así que no queda en el historial de la terminal:

```bash
vercel env add RESEND_API_KEY   --environment production --sensitive
vercel env add AVISO_PURGA_FROM --environment production
vercel env add AVISO_PURGA_EMAIL --environment production
```

Valores: la clave `re_…` de Resend, el remitente verificado (`Dynamo <avisos@dinamorentacar.com>`) y los
destinatarios separados por coma. Si la variable ya existe, añadir `--force` al comando para
sobrescribirla. Después hay que **redesplegar** la producción actual para que la función lea las
variables:

```bash
vercel list --environment production --limit 1
vercel redeploy <url-de-produccion> --environment production
```

### 8.2 Verificar el dominio del remitente en Resend

Hace falta una sola vez, antes de que salga el primer correo. El remitente de `AVISO_PURGA_FROM` usa
`dinamorentacar.com`, el dominio del correo del comercio, que sigue igual en Hostinger.

**El MX del correo del comercio no se toca.** Los registros que pide Resend van en el subdominio
`send` (`send.dinamorentacar.com`) y en `resend._domainkey`; no en la raíz. Un MX solo afecta al nombre
que lo lleva, así que el MX de `send` no desvía los buzones de `@dinamorentacar.com`. El MX de la
raíz (`mx1.hostinger.com` y `mx2.hostinger.com`), su SPF (`v=spf1 include:_spf.mail.hostinger.com
~all`) y su DMARC se quedan como están. El DKIM de Resend va en `resend._domainkey`, que es un
nombre propio de Resend y no choca con el DKIM que ya tenga el correo de Hostinger.

1. En Resend → *Domains* → *Add Domain*, escribe `dinamorentacar.com`, elige la región (la más cercana
   a los destinatarios; por ejemplo `us-east-1`) y pulsa *Add*.
2. Abre la pestaña *Records* del dominio. Resend da tres registros: un MX en `send`
   (`feedback-smtp.<región>.amazonses.com`, prioridad 10), un TXT en `send` (SPF
   `v=spf1 include:amazonses.com ~all`) y un TXT en `resend._domainkey` (la clave DKIM `p=…`). Copia
   los valores tal como los da Resend; no los escribas a mano.
3. Añádelos en Hostinger: hPanel → *Dominios* → `dinamorentacar.com` → *DNS / Nameservers* →
   *Administrar registros DNS*. En el campo *Nombre* pon solo la parte delante del dominio (`send` o
   `resend._domainkey`): Hostinger le añade el dominio. No crees un TXT en la raíz ni cambies ningún
   MX que ya exista.
4. Vuelve a Resend y pulsa *Verify DNS Records*. El estado pasa a `verified`; suele tardar menos de
   15 min, y hasta 72 h si el DNS tarda en propagar. Si no verifica, el panel señala el registro que
   falla; pasadas 72 h se puede pulsar *Restart verification*.
5. Para verlo desde fuera: `dig +short TXT resend._domainkey.dinamorentacar.com` y
   `dig +short MX send.dinamorentacar.com` deben devolver los valores de Resend (o usar la herramienta
   <https://dns.email/> que enlaza Resend).
6. Mientras el dominio no esté `verified`, Resend rechaza los envíos con HTTP 403 y el log del cron
   dice `El aviso por correo falló: HTTP 403`. Con el dominio verificado, el `curl` de prueba del
   punto 4 de §8.3 devuelve `200` con `id`.

### 8.3 Cómo comprobarlo sin esperar al cron

**1. Que los tres nombres existan** (no lee ni imprime valores):

```bash
node scripts/preflight-env-produccion.mjs
```

El preflight las revisa como **recomendadas**, junto a las requeridas del corte: las tres salen con
`OK` o `FALTA` y un resumen al final. Si solo interesan estas tres:

```bash
node scripts/preflight-env-produccion.mjs | grep -E 'RESEND_API_KEY|AVISO_PURGA_(FROM|EMAIL)'
```

(La alternativa directa es `vercel env ls --environment production | grep -E 'RESEND_API_KEY|AVISO_PURGA_(FROM|EMAIL)'`,
pero el script devuelve además el código de salida y no depende del formato de la tabla.)

**2. Ver el alcance del aviso sin borrar nada y sin mandar correo:**

```bash
curl -s -H "Authorization: Bearer $CRON_SECRET" \
  "https://www.dinamorentacar.co/api/cron/purgar-fotos?dryRun=true"
```

Lee `avisoTope` (cuántas reservas entran en el tope y aún no se avisaron) y `muestraAviso` (hasta 5 de
sus códigos; el correo sí lista todas). La simulación
**no escribe** en la base y devuelve `avisoEnviado: false` **a propósito**: no manda correo. Sirve para
saber si hay algo que avisar y si el cron responde, no para probar el envío.

**3. Provocar el correo de verdad, en la misma llamada que purga:**

```bash
curl -s -H "Authorization: Bearer $CRON_SECRET" \
  "https://www.dinamorentacar.co/api/cron/purgar-fotos"
```

Sin `?dryRun` el cron **sí borra** las fotos que ya pasaron la retención. Úsalo solo si asumes esa
purga. Con `avisoTope > 0` el correo sale antes de borrar y la respuesta trae `avisoEnviado: true`
solo si Resend aceptó el mensaje.

**4. Si no hay ninguna reserva en la ventana**, no se puede ver el correo por el cron sin inventar
datos. Para comprobar clave, remitente y destinatario, manda un correo de prueba con la misma
configuración:

```bash
curl -s https://api.resend.com/emails \
  -H "Authorization: Bearer $RESEND_API_KEY" \
  -H 'content-type: application/json' \
  -d '{"from":"Dynamo <avisos@dinamorentacar.com>","to":["mostrador@dinamorentacar.com"],"subject":"Prueba de aviso de purga","text":"Prueba"}'
```

Un `200` con `id` confirma la clave y el dominio verificado. No prueba el código de la app, solo la
configuración que usa.

**5. Panel de Resend → *Emails*:** cada intento de la app aparece con su estado de entrega. Es la vía
para saber si el proveedor aceptó el correo aunque el buzón no lo muestre. En Vercel, *Logs* filtrado
por `[Purga Fotos]` muestra el motivo exacto cuando falla (sin configurar, HTTP del proveedor o red
caída).

El contrato del envío está cubierto sin red por `tests/avisosPurga.test.ts` (proveedor, varios
destinatarios, sin configuración, HTTP no ok y red caída).

### 8.4 Vigilante de las tareas programadas

Las tres tareas programadas (`purgar-fotos` 06:00 UTC, `sync-feed-health` 07:00 UTC y
`p2p-check-pending` 08:00 UTC) guardan su última ejecución en la tabla `cron_ejecuciones`
(una fila por tarea: `ultimaEn`, `ok` y `error`). La escribe la propia tarea al terminar y, si
falla la escritura del registro, la tarea responde igual: el registro no la tumba.

Qué cuenta como fallo en cada tarea: en `purgar-fotos` y `p2p-check-pending`, una excepción que
termina la ruta en 500; en `sync-feed-health`, el 503 porque el feed no responde; y en
`p2p-check-pending`, además, cualquier error por pago o por actualización de token que la ruta
devuelve dentro de un 200 (`results` con `error` o `expirationErrors`). Un pago que sigue
`PENDIENTE` en la pasarela sin error no es un fallo.

`GET /api/cron/vigilante` (`0 9 * * *`, 09:00 UTC) corre después de las tres. Revisa la última
fila de cada tarea y avisa por correo si:

- la última ejecución falló (`ok: false`), con el mensaje de error;
- la última ejecución correcta tiene más de **26 h** (la tarea no se disparó);
- la tarea no tiene ningún registro (nunca corrió desde que existe la tabla).

El aviso usa la misma configuración de Resend de §8.1 (`RESEND_API_KEY`, `AVISO_PURGA_FROM`,
`AVISO_PURGA_EMAIL`): no añade variables nuevas. Sin problemas no manda correo y la respuesta trae
`alertas: []` y `avisoEnviado: false`. Con problemas la respuesta es 200 con la lista `alertas`
(tarea, motivo, última ejecución, error) y `avisoEnviado: true` solo si Resend aceptó el mensaje.
La migración `20261216000000_cron_ejecuciones` crea la tabla y se aplica antes de desplegar el código.

Tirada manual del vigilante (no manda correo si no hay alertas):

```bash
curl -s -H "Authorization: Bearer $CRON_SECRET" \
  "https://www.dinamorentacar.co/api/cron/vigilante"
```

**Cómo desplegarlo** (en este orden; el build de Vercel **no** aplica migraciones):

1. **Aplicar la migración antes del código.** En una terminal con `DIRECT_URL` apuntando a la
   conexión directa de producción (Neon sin `-pooler`):
   ```bash
   npx prisma migrate status    # muestra si falta 20261216000000_cron_ejecuciones
   npx prisma migrate deploy    # crea la tabla cron_ejecuciones
   npx prisma migrate status    # debe decir "Database schema is up to date"
   ```
   La migración solo crea la tabla, sin backfill. El código anterior la ignora, así que se puede
   aplicar antes de fusionar sin romper nada. Si se despliega el código sin la tabla, las tres
   tareas y el vigilante fallan al escribir o leer `cron_ejecuciones`.
   Comprobación opcional en la consola SQL de Neon:
   ```sql
   SELECT column_name FROM information_schema.columns
   WHERE table_name = 'cron_ejecuciones' ORDER BY ordinal_position;
   ```
2. **Fusionar el PR #130.** Confirma antes que las variables de §8.1 (`RESEND_API_KEY`,
   `AVISO_PURGA_FROM`, `AVISO_PURGA_EMAIL`) están en Production y que `CRON_SECRET` sigue ahí.
   Pasa el PR de borrador a «ready»: el repo lo fusiona solo cuando el Check queda verde (o
   fusiónalo a mano si usa `no-automerge`). Vercel despliega `main` solo. Si las variables se
   añaden después del despliegue, hay que redesplegar (§8.1).
3. **Comprobar el vigilante.** Espera a que las tres tareas hayan corrido una vez con la versión
   nueva (06:00, 07:00 y 08:00 UTC) y llama a la ruta del paso anterior:
   - Respuesta `200` con `alertas: []` y `avisoEnviado: false`: todo corrió bien.
   - `alertas` con `motivo: "sin_ejecucion"` los primeros días: normal si una tarea aún no ha
     corrido con la versión nueva; desaparece tras su primera corrida.
   - `motivo: "fallo"`: la última ejecución de esa tarea terminó con error; el mensaje está en
     `error` y en *Logs* de Vercel.
   - `motivo: "atrasada"`: esa tarea lleva más de 26 h sin una ejecución correcta.
   - Con alertas y el correo configurado, `avisoEnviado: true` y el correo llega a
     `AVISO_PURGA_EMAIL`; Resend lo muestra en *Emails*. Sin configuración, `avisoEnviado: false`
     y queda el aviso `[Cron Vigilante] Aviso por correo sin configurar…` en el log.
   Para ver el registro directo, en la consola SQL de Neon:
   ```sql
   SELECT tarea, "ultimaEn", ok, error FROM cron_ejecuciones ORDER BY tarea;
   ```
   Reversa: la migración es aditiva y el código anterior ignora la tabla, así que no hace falta
deshacerla; si se revierte el merge, la tabla se queda sin estorbar.
