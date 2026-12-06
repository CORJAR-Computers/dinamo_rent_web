# Handoff — Fase A de la sincronización Web ↔ ERP

- **Fecha de corte:** 29 de noviembre de 2026
- **Repositorio:** `D:\Proyectos\Dinamo_Rent_a_Car WEB` (`CORJAR-Computers/dinamo_rent_web`)
- **Rama:** `feat/fase-a-sync-erp` (creada desde `main` local; **sin push**)
- **Estado:** código completo, verificado en local y **commiteado**; migración **no aplicada** en producción
  y despliegue **no hecho**.

> Este documento es el traspaso de la Fase A. La certificación Evertec y el corte a producción siguen
> documentados en [`HANDOFF_CERTIFICACION_Y_ESTADO.md`](HANDOFF_CERTIFICACION_Y_ESTADO.md) y el
> procedimiento de despliegue de esta fase en [`RUNBOOK_FASE_A_SYNC_ERP.md`](RUNBOOK_FASE_A_SYNC_ERP.md).
> No se reescribe nada histórico: aquí solo se registra lo hecho en la Fase A y lo que queda.

---

## 1. Qué es la Fase A

La web publica sus cambios de reserva y pago en un feed incremental (`GET /api/sync/events`) que el
ERP del mostrador consulta con un cursor local. El mostrador está detrás de NAT: la web no puede
empujarle nada, así que es el ERP quien pregunta «¿qué hay nuevo desde la revisión N?».

La novedad funcional es que **el token de garantía viaja en el feed**: el mostrador puede cobrar sin
volver a consultar la reserva y se entera de que una tarjeta murió (`tokenStatus = EXPIRADO` o
`CANCELADO`) sin gastar un intento de cobro.

Sustituye a `GET /api/sync?pending=true`, que entrega lo no sincronizado una sola vez y no informa de
cambios posteriores. **`?pending=true` se conserva**: sigue vivo en el ERP instalado y es el respaldo
cuando el feed falla.

---

## 2. Commits en la rama (10)

| # | Commit | Contenido |
| --- | --- | --- |
| 1 | `7a02976 feat(db)` | `prisma/schema.prisma` (`syncRevision` + índice + enum `SYSTEM`) y las migraciones `20261128120000_sync_revision_cursor` y `20261129120000_sync_feed_health` |
| 2 | `d7bd749 feat(sync)` | `src/lib/server/syncEvents.ts` (helper) y `OPERATIONAL_STATUSES` en `/api/sync` |
| 3 | `d79d8b7 feat(sync)` | `src/routes/api/sync/events/` (feed) |
| 4 | `d83b03e feat(pagos)` | webhook PlacetoPay: token y revisión en la misma transacción |
| 5 | `52c1c5e feat(cron)` | sonda `p2p-check-pending` + `src/lib/server/cronAuth.ts` (autorización compartida) |
| 6 | `05ad79b feat(pagos)` | `payments/collect`: token vencido / invalidado |
| 7 | `611ac9c feat(pagos)` | `payments/token/invalidate` y `resubscribeReturn.ts` |
| 8 | `cfe18e9 feat(sync)` | `src/lib/server/feedHealth.ts`, `api/cron/sync-feed-health/`, `vercel.json` |
| 9 | `4d1e80d test(sync)` | 6 archivos de test (feed, salud, cron, cobros, re-tokenización, webhook) |
| 10 | `bca9247 docs(sync)` | este runbook y la línea de migración del plan de corte |

La rama arrastra además `b37c5f1 docs(dominio)` porque el `main` local estaba *ahead 1* de
`origin/main`. Si se quiere un PR solo con Fase A, con el árbol limpio:
`git rebase --onto origin/main b37c5f1 feat/fase-a-sync-erp`.

**Sin commitear a propósito** (ajenos a esta tarea): `README.md`,
`docs/HANDOFF_CERTIFICACION_Y_ESTADO.md`, `docs/NOTAS_ENVIO_EVERTEC.md`.

---

## 3. Diseño y decisiones que hay que conocer antes de tocar esto

- **`syncRevision` es un número global**, tomado de la secuencia `reservation_sync_revision_seq`, no un
  contador por fila. Dos reservas nunca comparten número, así que el cursor no puede saltarse eventos
  y no hace falta desempatar por `id`.
- **`nextSyncRevision` lanza si la secuencia no devuelve número.** Nunca escribe `0`: un 0 quedaría por
  detrás de cualquier cursor guardado y ese evento sería invisible para siempre. `bumpSyncRevision`
  devuelve `void` (no hay valor que usar).
- **La revisión se toma dentro de la transacción que escribe el cambio.** Nunca hay token sin evento
  ni evento de un cambio que no ocurrió; si algo falla, se revierte todo.
- **El webhook compone un único `UPDATE` de la reserva** (estado + revisión) a propósito, para no
  depender de dos escrituras; está documentado en el propio archivo. El resto de caminos
  (collect, cron, invalidación, re-tokenización) usan `bumpSyncRevision`.
- **Solo se emiten estados operativos:** `CONFIRMADA`, `PAGADA`, `PENDIENTE`. Las cerradas
  (`FINALIZADA`, `CANCELADA`) no son eventos del feed.
- **La migración nunca va en el build de Vercel:** los previews comparten la base productiva y un
  fallo de drift bloquearía todos los despliegues. Se aplica a mano (runbook §1).
- **Límite conocido — ventana de commit:** el número se asigna antes del `COMMIT`; con dos
  transacciones concurrentes sobre reservas distintas, un lector intermedio puede avanzar el cursor y
  no volver a ver la de número menor hasta que esa reserva cambie otra vez. Milisegundos y requiere
  concurrencia real; se acepta frente a añadir una tabla de outbox. Detalle en runbook §2.7.

---

## 4. Observabilidad (sin servicios nuevos)

- Cada `500` de `/api/sync/events` deja **como mucho una fila por hora** en `SyncLog` con
  `entity = SYSTEM`, `entityId = SYNC_EVENTS`, `status = FAILED` y el motivo. El panel ya lo ve sin
  cambios (`GET /api/sync` cuenta los `FAILED`).
- `GET /api/cron/sync-feed-health` (07:00, `vercel.json`; el de pagos sigue a las 08:00) reproduce la
  consulta real del feed, responde **503** mientras esté caído —aparece como ejecución fallida en el
  panel de Cron Jobs— y cierra el episodio con una fila `SYNCED` al recuperarse.
- El registro nunca cambia la respuesta del endpoint: si la base tampoco responde, se anota en consola
  y se devuelve el 500 original.

---

## 5. Verificación ejecutada (29-nov-2026)

| Comprobación | Resultado |
| --- | --- |
| `npx vitest run` | **20 archivos, 194 tests en verde** |
| `npm run check` (svelte-check + guardia de contacto) | **0 errores, 0 warnings** |
| `npx prisma generate` tras añadir `SYSTEM` al enum | ✅ |

No se ha ejecutado nada contra producción: ni migración, ni despliegue, ni peticiones al feed
desplegado (no existe todavía).

---

## 6. Lo que queda pendiente (en orden, no invertir)

1. **Push y PR.** `git push -u origin feat/fase-a-sync-erp` y PR contra `main`. `main` está protegida:
   entra por PR y el check requerido es `svelte-check + guardia de contacto`. Sin autorización
   explícita no se ha pusheado.
2. **Migración antes del redeploy.** `npx prisma migrate status` → `npx prisma migrate deploy` con
   `DIRECT_URL` (Neon sin `-pooler`). Son **dos** migraciones: `20261128120000_sync_revision_cursor` y
   `20261129120000_sync_feed_health`. Si `status` reporta drift o una migración `failed`, **detente**.
3. **Verificación SQL** (runbook §1.1): migración registrada en `_prisma_migrations`,
   `COUNT(*) FROM reservations WHERE "syncRevision" IS NULL` = 0, `last_value` de la secuencia > 0,
   índice `reservations_syncRevision_idx` presente.
4. **Redeploy** sobre el despliegue productivo existente (`vercel redeploy <url>`, no `vercel --prod`
   desde el árbol) y humo: `GET /api/sync/events?since=0&limit=1` con `x-sync-token` → 200 y
   `nextSince` numérico.
5. **Desplegar la Fase B** (ERP) una vez el feed responda.

Si se despliega antes de migrar, el webhook de Evertec, la sonda, el cobro y el feed devuelven **500**
al escribir `syncRevision`; la transacción se revierte (no queda estado a medias) pero la notificación
se pierde hasta el reintento de Evertec. La migración es aditiva: **no hay rollback que hacer** y el
código anterior ignora la columna.

---

## 7. Bloqueos y deuda conocida

- **Corte a producción P2P:** faltan `P2P_LOGIN` / `P2P_TRAN_KEY` productivas y registrar
  `https://www.dinamorentacar.co/api/webhooks/placetopay` en la cuenta de **producción** de Evertec.
  Mientras `P2P_ENV=test`, la Fase A se puede desplegar igual: el feed no depende de la pasarela.
- **GitHub App de Vercel en la org `CORJAR-Computers`:** sin confirmar (404 en
  `GET /orgs/.../installations`). Un `push` puede no desplegar; hasta entonces, `vercel deploy` a mano.
- **Cancelaciones y ediciones de reserva no se emiten.** Hay diseño propuesto, no implementado: el feed
  no avisa al mostrador de una reserva cancelada en la web. Es el siguiente hueco funcional de la
  sincronización, no un defecto de la Fase A.
- **Ventana de commit** (§3): aceptada, no resuelta.

---

## 8. Archivos clave

| Archivo | Papel |
| --- | --- |
| `prisma/schema.prisma` | `Reservation.syncRevision`, índice, enum `SyncEntity.SYSTEM` |
| `prisma/migrations/20261128120000_sync_revision_cursor/` | columna + secuencia + backfill |
| `prisma/migrations/20261129120000_sync_feed_health/` | `SYSTEM` en el enum de `SyncLog` |
| `src/lib/server/syncEvents.ts` | `OPERATIONAL_STATUSES`, `nextSyncRevision`, `bumpSyncRevision` |
| `src/lib/server/feedHealth.ts` | `registrarFalloFeed`, `estadoFeed`, `registrarSaludFeed` |
| `src/lib/server/cronAuth.ts` | `isCronAuthorized` (`CRON_SECRET` y nada más; `DESKTOP_SYNC_TOKEN` se retiró por alcance, `?test=true` fuera de producción) |
| `src/routes/api/sync/events/+server.ts` | el feed |
| `src/routes/api/cron/sync-feed-health/+server.ts` | 200 / 503 / 401 / 500 |
| `src/routes/api/webhooks/placetopay/+server.ts` | token + revisión en una transacción |
| `src/routes/api/payments/collect/+server.ts` | token vencido / invalidado |
| `src/routes/api/payments/token/invalidate/+server.ts` | baja explícita del token |
| `src/lib/server/resubscribeReturn.ts` | retorno de re-tokenización |
| `vercel.json` | cron `0 7 * * *` |
| `docs/RUNBOOK_FASE_A_SYNC_ERP.md` | orden de despliegue y contrato del feed |

Lado ERP (Fase B, otro repositorio): `D:\dinamo_rent_tr` — `src/lib/api/syncWeb.ts`,
`src/lib/api/syncWebPoller.ts`, migración `0029_sync_web_pago.sql`. Su traspaso está en
`docs/HANDOFF_FASE_B_SYNC_WEB.md` de ese repositorio.
