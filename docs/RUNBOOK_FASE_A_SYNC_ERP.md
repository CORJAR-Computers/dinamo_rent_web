# Runbook — Fase A de la sincronización Web ↔ ERP

> **Estado: implementado en el repositorio, pendiente de migrar y desplegar (28-nov-2026).**
> Este documento describe el orden obligatorio de despliegue y el contrato del feed
> incremental que consume el mostrador. No reescribe nada de lo histórico: la certificación y
> el corte a producción siguen documentados en
> [`HANDOFF_CERTIFICACION_Y_ESTADO.md`](HANDOFF_CERTIFICACION_Y_ESTADO.md) y
> [`PLAN_CORTE_PRODUCCION.md`](PLAN_CORTE_PRODUCCION.md).
>
> - **Qué es la Fase A:** la web publica sus cambios de reserva y pago en un feed incremental
>   (`GET /api/sync/events`) que el ERP del mostrador consulta con un cursor local. El mostrador
>   está detrás de NAT: la web no puede empujarle nada.
> - **Qué es la Fase B:** el consumo de ese feed desde el ERP (poller de 30 s, cursor en Firebird
>   `WEB_SYNC_CURSOR`, token de pago en `WEB_RESERVA_PAGO`). Vive en el repositorio
>   `D:\dinamo_rent_tr`, no en este.
> - **Alcance de este runbook:** solo lado web — migración previa y contrato del endpoint.

---

## 0. Regla de oro: la migración va ANTES del despliegue

El código nuevo escribe `reservations."syncRevision"` en la misma transacción que el token o el
estado del pago. La columna, su índice y la secuencia
(`reservation_sync_revision_seq`) los crea la migración
`prisma/migrations/20261128120000_sync_revision_cursor/migration.sql`, y **el build de Vercel no
aplica migraciones**.

Si se despliega primero, cualquier escritura que registre el evento revienta con
`column "syncRevision" does not exist` (Prisma `P2022`) y el endpoint la devuelve como **500**:

| Camino | Sin la migración aplicada |
| --- | --- |
| `POST /api/webhooks/placetopay` | 500 `{ "ok": false, "error": "Error procesando la notificación" }`; el pago/token **no** se persiste (la transacción se revierte entera). Es un fallo cerrado: no queda estado a medias, pero la notificación se pierde hasta que Evertec la reintente. |
| `GET /api/cron/p2p-check-pending` | El lote de vigencia falla por pago (se acumula en `expirationErrors`); la sonda sigue respondiendo 200 con los demás resultados. |
| `POST /api/payments/collect` | La rama de token vencido o de invalidación responde 500 antes de continuar. |
| `GET /api/sync/events` | 500 en la consulta (`PrismaClientKnownRequestError`). |

El orden correcto es **migrar → verificar → desplegar**.

---

## 1. Aplicar la migración

Requisitos: la cadena de conexión **directa** de producción (Neon, sin `-pooler`) en el entorno
desde el que se ejecuta el comando. `prisma.config.ts` ya prefiere `DIRECT_URL` y solo cae a
`DATABASE_URL` si aquella no existe; con la URL *pooled* de Neon el CLI puede fallar o quedarse a
medias, porque las migraciones necesitan una sesión con locks de asesor. Si no tienes
`DIRECT_URL`, expórtala solo para este comando.

No hace falta tocar Vercel ni el build, y **no debe hacerse** (ver §1.2).

```bash
cd "D:/Proyectos/Dinamo_Rent_a_Car WEB"

# 1) Qué va a aplicar (no escribe nada)
npx prisma migrate status

# 2) Aplicar las migraciones pendientes (idempotente: solo aplica lo que falta)
npx prisma migrate deploy
```

**Puerta de seguridad antes de seguir**: si `migrate status` reporta *drift*, una migración
`failed` o `database schema is not in sync`, **detente**. Significa que el historial de
`_prisma_migrations` no coincide con la base (por ejemplo, migraciones aplicadas a mano con
`psql`): `migrate deploy` todavía no es seguro ahí y hay que reconciliar primero. La verificación
de §1.1 no cubre ese caso: comprueba el resultado, no el punto de partida.

Notas:

- `migrate deploy` **no** genera migraciones ni toca el esquema fuera del historial: aplica las
  carpetas de `prisma/migrations` que aún no estén en `_prisma_migrations`.
- `npx prisma generate` no es necesario para desplegar (el cliente ya viaja en el build), pero sí
  para trabajar en local después de traer el cambio.
- El CI (`.github/workflows/check.yml`) también ejecuta `npx prisma migrate deploy` contra su base
  de pruebas; eso **no** migra producción.
- En esta fase hay **dos** migraciones pendientes: `20261128120000_sync_revision_cursor` (cursor del
  feed) y `20261129120000_sync_feed_health` (entidad `SYSTEM` para sus fallos). `migrate deploy`
  aplica las dos; sin la segunda, el feed funciona igual pero sus fallos no se pueden registrar.

### 1.1 Verificación (obligatoria antes de desplegar)

```sql
-- 1) La migración quedó registrada
SELECT migration_name, finished_at
FROM _prisma_migrations
WHERE migration_name = '20261128120000_sync_revision_cursor';

-- 2) La columna existe y ninguna fila quedó sin revisión
SELECT COUNT(*) AS sin_revision FROM reservations WHERE "syncRevision" IS NULL;   -- 0

-- 3) La secuencia avanzó con el backfill
SELECT last_value FROM reservation_sync_revision_seq;                              -- > 0

-- 4) El índice existe
SELECT indexname FROM pg_indexes WHERE indexname = 'reservations_syncRevision_idx';
```

Si (1) no devuelve fila o (2) devuelve algo distinto de `0`, **no desplegar**.

### 1.2 Después de migrar

```bash
vercel redeploy <url-del-despliegue-productivo>
```

El redeploy se hace sobre el despliegue existente, no con `vercel --prod` desde el árbol de trabajo
(ver `README.md`, «Cómo contribuir a `main`»).

**Por qué la migración no se automatiza en el build de Vercel**: el mismo `DATABASE_URL` se usa en
los builds de *preview*, así que cada PR migraría la base productiva; y si el historial de
migraciones estuviera desalineado, el paso fallido tumbaría **todos** los despliegues —incluidos
los urgentes—. El CI (`.github/workflows/check.yml`) ya ejecuta `npx prisma migrate deploy` contra
un Postgres efímero, que es donde debe validarse el SQL; producción se migra a mano con §1.

Prueba mínima del feed ya desplegado (sustituye el token por el valor real de
`DESKTOP_SYNC_TOKEN`, que no se versiona):

```bash
curl -s -H "x-sync-token: $DESKTOP_SYNC_TOKEN" \
  "https://www.dinamorentacar.co/api/sync/events?since=0&limit=1"
```

Debe responder `200` con `"ok": true` y `nextSince` numérico. `401` = credencial; `400` = cursor
inválido; `500` = la migración no está aplicada.

### 1.3 Rollback

La migración es **aditiva**: añade una columna con `DEFAULT nextval(...)`, un índice y una
secuencia. Volver al código anterior no requiere deshacerla (el código viejo ignora la columna) y
las revisiones siguen avanzando sin efecto. Deshacerla sí es destructivo (habría que borrar
columna, índice y secuencia, perdiendo los cursores de los mostradores que ya sincronizaron), así
que **no se revierte**: se corrige hacia adelante con una migración nueva.

---

## 2. Contrato de `GET /api/sync/events`

Feed incremental para el ERP del mostrador. Archivo:
`src/routes/api/sync/events/+server.ts`.

### 2.1 Credencial

Una de estas dos, y solo estas dos:

| Forma | Cabecera | Uso |
| --- | --- | --- |
| Token del mostrador | `x-sync-token: <DESKTOP_SYNC_TOKEN>` | El poller y el botón «Sincronizar ahora» del ERP |
| Token del mostrador (variante) | `Authorization: Bearer <DESKTOP_SYNC_TOKEN>` | Útil con `curl` y herramientas que ya mandan `Authorization` |
| Sesión de administrador | cookie `dinamo_admin_session` | Panel web (`/admin`), nunca el ERP |

Reglas:

- La comparación es en tiempo constante; `DESKTOP_SYNC_TOKEN` **no** se versiona (vive en las
  variables de entorno de Vercel).
- En producción, si `DESKTOP_SYNC_TOKEN` no está configurada, la sincronización queda **cerrada**:
  todas las peticiones responden `401` (no se cae a un token por defecto publicado).
- Sin credencial o con credencial inválida: `401` `{ "ok": false, "error": "No autorizado…" }`.
- No hay firma ni `Origin` que validar: es un `GET` de solo lectura autenticado por token.

### 2.2 Parámetros

| Parámetro | Tipo | Por defecto | Reglas |
| --- | --- | --- | --- |
| `since` | entero ≥ 0 | `0` (también si llega vacío) | Es el cursor: devuelve solo las reservas con `syncRevision > since`. Cualquier valor no entero o negativo → `400`. |
| `limit` | entero | `100` | Rango válido `1..500`. Fuera de rango o no entero → `400`. |

```bash
curl -s -H "x-sync-token: $DESKTOP_SYNC_TOKEN" \
  "https://www.dinamorentacar.co/api/sync/events?since=4821&limit=100"
```

### 2.3 Qué se emite

- Solo reservas en estado operativo: **`CONFIRMADA`, `PAGADA`, `PENDIENTE`**. Las cerradas
  (`FINALIZADA`, `CANCELADA`…) no son eventos del feed.
- Orden total: `syncRevision ASC`. La revisión es **global y única** (secuencia
  `reservation_sync_revision_seq`), no un contador por fila: dos reservas nunca comparten número y
  el cursor no puede saltarse una. No hace falta desempatar por `id`: no hay empates.
- Se pide `limit + 1` filas para saber si quedan más, así que la página devuelve como máximo
  `limit`.
- Cuando cambia la revisión (siempre en la misma transacción que el cambio):
  - alta o actualización de la reserva desde el checkout;
  - webhook de Evertec al registrar/actualizar el pago o pasar la reserva a `PAGADA`;
  - re-tokenización sin cobro (`subscriptionOnly`);
  - sonda diaria al resolver un pago `PENDIENTE`;
  - **sonda diaria al marcar un token `EXPIRADO`**;
  - `POST /api/payments/collect` al marcar el token `EXPIRADO` o invalidarlo (`CANCELADO`).

### 2.4 Respuesta

```json
{
  "ok": true,
  "since": 4821,
  "nextSince": 4827,
  "hasMore": true,
  "count": 3,
  "reservations": []
}
```

| Campo | Significado |
| --- | --- |
| `ok` | `true` si la consulta se resolvió. |
| `since` | Eco del cursor recibido. |
| `nextSince` | Revisión del último elemento de la página: **este** es el valor que el ERP persiste. Si la página viene vacía, es igual a `since`. Es el único cursor del feed: no hay un campo de “última revisión global”, porque incluiría revisiones de reservas cerradas que el feed nunca entrega. |
| `hasMore` | `true` si quedan eventos después de esta página. |
| `count` | Número de reservas en `reservations` (≤ `limit`). |

Regla del cursor: guardar `nextSince` **después** de aplicar la página. Si una importación falla a
mitad, se conserva el cursor del último evento aplicado y se reintenta el resto en el siguiente
ciclo; repetir un `since` ya aplicado es inofensivo (el ERP deduplica por `id` de la reserva web).

### 2.5 Reserva y pago

Cada elemento de `reservations` trae la reserva con su vehículo, su cliente y su pago:

| Bloque | Campos |
| --- | --- |
| Reserva | `id`, `code`, `status`, `days`, `baseAmount`, `extrasAmount`, `insuranceAmount`, `blockingAmount`, `totalAmount`, `pickupDate`, `returnDate`, `pickupTime`, `returnTime`, `pickupLocation`, `returnLocation`, `insurancePlan`, `extras`, `notes`, `synced`, `syncedAt`, `desktopRef`, `syncRevision`, `createdAt` |
| `vehicle` | `id`, `name`, `plate`, `image` |
| `customer` | `id`, `docType`, `docNumber`, `names`, `lastnames`, `fullName`, `email`, `phone`, `license`, `hotel`, `desktopId` |
| `payment` | `status`, `amount`, `installments`, `transactionId`, `cardBrand`, `cardLast4`, **`token`**, **`tokenStatus`**, **`tokenValidUntil`**, **`tokenFranchise`** (`payment` puede ser `null`) |

`payment` es el motivo por el que existe la Fase A: el token de garantía viaja en el feed para que
el mostrador pueda cobrar (`/api/payments/collect`) sin volver a consultar la reserva, y para que
se entere cuando el token muere (`tokenStatus = EXPIRADO` o `CANCELADO`) sin gastar un intento de
cobro. `tokenValidUntil` se entrega tal cual lo informa la pasarela (el ERP lo guarda como texto
ISO-8601).

Las fotos del expediente (`docPhotoUrl`, `licensePhotoUrl`, `signatureDataUrl`) **no viajan**
en `/api/sync/events` ni en `?pending=true`. Tres fotos de 2 MB ya superan el límite de
4,5 MB por respuesta de Vercel con una sola reserva, y una página con 50 las multiplica.
El ERP las obtiene con `GET /api/sync?code=<código>`, que sí las sirve (data URLs
`data:image/...;base64,...` en `reservation`) y es la única ruta del feed que las descifra.
En la base viajan **cifradas** y el resto de lecturas de la web no las descifra.

Cada foto nueva admite hasta ~900 KB de data URL (`MAX_DATA_URL_CHARS` = 1.200.000
caracteres), así que la respuesta de `?code=` con las tres fotos cabe con margen bajo 4,5 MB.
Las fotos guardadas con el tope anterior (2.000.000 de caracteres cada una) pueden seguir
superando 4,5 MB en `?code=` si una reserva tiene las tres: hay que revisar si existen antes
de darlo por cerrado.

### 2.6 Códigos de respuesta

| Código | Cuándo | Cuerpo |
| --- | --- | --- |
| `200` | Consulta correcta (aunque no haya eventos) | `{ ok: true, …, count: 0 }` |
| `400` | `since` no entero/negativo o `limit` fuera de `1..500` | `{ ok: false, error: "…" }` |
| `401` | Sin credencial, credencial inválida o `DESKTOP_SYNC_TOKEN` ausente en producción | `{ ok: false, error: "No autorizado…" }` |
| `500` | Error de base de datos (típico: migración sin aplicar) | `{ ok: false, error: "Error interno del servidor. Intenta de nuevo." }` |

### 2.7 Límite conocido: ventana de commit

La revisión se toma de la secuencia **dentro** de la transacción que escribe el cambio, así que el
número se asigna antes del `COMMIT`. Si dos transacciones concurrentes (un webhook y la sonda, por
ejemplo, sobre reservas distintas) obtienen 10 y 11 y la de 10 confirma después, un ERP que lea
justo en medio avanzará el cursor a 11 y no volverá a ver la reserva de 10 hasta que esa reserva
cambie de nuevo.

La ventana es de milisegundos y exige escrituras simultáneas reales. Se acepta a cambio de no
añadir una tabla de outbox ni consultas por snapshot. Consecuencia práctica: ante una duda puntual,
el mostrador puede refrescar esa reserva con `?code=` (que no depende del cursor).

---

## 3. Comprobación rápida (sin desplegar el ERP)

```bash
# 200: el feed responde y el cursor avanza
curl -s -H "x-sync-token: $DESKTOP_SYNC_TOKEN" \
  "https://www.dinamorentacar.co/api/sync/events?since=0&limit=2" | jq '{ok,nextSince,hasMore,count}'

# 401: sin credencial
curl -s -o /dev/null -w '%{http_code}\n' "https://www.dinamorentacar.co/api/sync/events"

# 400: cursor inválido
curl -s -o /dev/null -w '%{http_code}\n' \
  -H "x-sync-token: $DESKTOP_SYNC_TOKEN" \
  "https://www.dinamorentacar.co/api/sync/events?since=-1"
```

---

## 4. Observabilidad del feed

Sin servicios de monitorización: el feed deja su estado en `SyncLog` y una tarea diaria lo revisa.

- **Mientras falla**: cada `500` de `/api/sync/events` deja como mucho **una fila por hora** con
  `entity = SYSTEM`, `entityId = SYNC_EVENTS`, `status = FAILED` y el motivo. El panel ya lo ve sin
  cambios: `GET /api/sync` cuenta los `FAILED` y lista los últimos registros.
- **«¿Lleva días caído?»**: el último registro de `SYSTEM / SYNC_EVENTS` y su fecha. Si es `FAILED`,
  el episodio sigue abierto; `SYNCED` significa que ya se recuperó.
- **Alerta**: `GET /api/cron/sync-feed-health` (07:00, `vercel.json`) reproduce la consulta real del
  feed. Si no responde contesta `503`, y esa ejecución aparece como fallida en el panel de Cron Jobs
  de Vercel. Cuando vuelve a responder, cierra el episodio con una fila `SYNCED`.

```sql
SELECT status, message, "createdAt"
FROM sync_logs
WHERE entity = 'SYSTEM' AND "entityId" = 'SYNC_EVENTS'
ORDER BY "createdAt" DESC
LIMIT 5;
```

---

## 5. Referencias

- Migración: `prisma/migrations/20261128120000_sync_revision_cursor/migration.sql`
- Migración: `prisma/migrations/20261129120000_sync_feed_health/migration.sql` (entidad `SYSTEM` para
  la salud del feed)
- Emisión de la revisión: `src/lib/server/syncEvents.ts` (`nextSyncRevision`)
- Endpoint: `src/routes/api/sync/events/+server.ts`
- Escrituras que mueven la revisión: `src/routes/api/webhooks/placetopay/+server.ts`,
  `src/routes/api/cron/p2p-check-pending/+server.ts`,
  `src/routes/api/payments/collect/+server.ts`,
  `src/routes/api/payments/token/invalidate/+server.ts`,
  `src/lib/server/resubscribeReturn.ts`
- Salud del feed: `src/lib/server/feedHealth.ts`,
  `src/routes/api/cron/sync-feed-health/+server.ts`
- Consumo desde el mostrador (Fase B): `D:\dinamo_rent_tr` — `src/lib/api/syncWeb.ts`,
  `src/lib/api/syncWebPoller.ts`, migración `0029_sync_web_pago.sql`
