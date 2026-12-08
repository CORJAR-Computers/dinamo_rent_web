# Plan de corte a producción — `P2P_ENV=prod`

> **Estado: propuesta, no ejecutada.** Nada de este documento se ha corrido contra la base ni
> contra PlacetoPay. El objetivo es que el día del corte solo haya que ejecutar, no decidir.
>
> Entorno de partida: `https://www.dinamorentacar.co` (dominio propio ya adjunto y verificado en el
> proyecto del team `Dinamo-Corjar`), `P2P_ENV=test`, checkout en `checkout-test.placetopay.com`.
> La certificación con Evertec sigue en curso; el estado vive en
> `docs/HANDOFF_CERTIFICACION_Y_ESTADO.md`. El traspaso de cuenta y lo que queda de él se resumen en
> §0.1 y, con detalle, en el §6 de ese handoff.

---

## 0. Resumen

El corte es un cambio de variables de entorno, pero su consecuencia no es reversible por sí sola:
**todos los tokens de garantía emitidos hasta ese momento son de sandbox y en producción no
existen**. La reserva sigue en la base con su tarjeta «activa» en pantalla y, sin embargo, no se
puede cobrar contra ella. Por eso el corte se planifica como una operación con inventario,
re-tokenización y prueba de dinero real, no como un redeploy.

---

> **Actualizado el 30-nov-2026:** §0.1 y §0.1.1 recogen lo verificado contra el despliegue real (migraciones al día, despliegue automático desde `main`, dos crons en `vercel.json`, correo enviado a Evertec). Lo único que sigue bloqueando el corte son las credenciales productivas y el registro de la URL de notificación en la cuenta de producción de Evertec. **Actualizado el 1-dic-2026:** la programación diaria de la sonda (`0 8 * * *`) quedó desplegada en Production con el PR #40 (merge `5186dd2`, servido por el deploy `kxy5h93hf`; el alias de `www` y el host de los crons son hoy `hlq3oc44l`, PR #41); la evidencia posterior al despliegue se captura tras el barrido del 2-dic a las 08:00 UTC. **Actualizado el 2-dic-2026:** el backfill PII corrió completo —10/10 clientes y 11/11 reservas escritas, 0 conflictos, `restantes` 0 en ambas tablas— y `PII_KEY` queda congelada (§0.2).

## 0.1 Traspaso de cuenta y dominio (27-nov-2026)

El proyecto ya vive en la cuenta de Dinamo (**team `Dinamo-Corjar`, plan pro**) con el dominio propio `https://www.dinamorentacar.co`. Detalle completo en `docs/HANDOFF_CERTIFICACION_Y_ESTADO.md` §6.

**Ya verificado** (no hay que repetirlo el día del corte):

- Proyecto y dominio propio `https://www.dinamorentacar.co` adjunto y verificado, con el alias al despliegue productivo vigente. El `.com` se queda con su correo en Hostinger y no apunta a Vercel: la comprobación del 27-nov lo daba adjunto y aliasado al proyecto, y ese estado ya no describe la realidad (§0.1.1).
- Link de Git (`CORJAR-Computers/dinamo_rent_web`, `main`) y cron `/api/cron/p2p-check-pending` `0 8 * * *` intactos tras la transferencia. ✅ **Superado el 29-nov-2026:** con el proyecto en plan Pro hay **dos** crons en `vercel.json` y la sonda pasó a `*/10 * * * *` (cada 10 minutos) y, tras la respuesta de Evertec del 30-nov-2026, la sonda debía volver a `0 8 * * *` (un barrido cada 24 h; `sync-feed-health` quedó diaria en `0 7 * * *`, commit `4256d88`). **El cambio no llegó a Production hasta el 1-dic-2026:** vivía solo en el `vercel.json` de la rama de trabajo, así que el programador de Vercel siguió barriendo cada 10 minutos (99 ejecuciones en 24 h). Se publicó en `main` con el PR #40 (commit `ca7b47d`, merge `5186dd2`) y el deploy que sirvió el cambio (`kxy5h93hf`) lo dejó en `0 8 * * *` —después, el PR #41 movió el alias de `www` y el host de los crons a `hlq3oc44l`, sin tocar la programación—: `vercel crons list` → `modified: []`, `undeployed: []`, `enabled: true`. Vale lo que diga `vercel.json` en `main`, no lo que decía el panel el 27-nov, y desde el 1-dic lo desplegado coincide con él.
- `CRON_SECRET` creado en Production y sonda verificada: 401 sin cabecera, **200** con `Authorization: Bearer …`.

**Pendiente y bloqueante para T0:**

- [x] **GitHub App de Vercel en la org `CORJAR-Computers`** — ✅ **Resuelto el 30-nov-2026.** Los checks de Vercel aparecen en los commits de `main` y el último despliegue (`03b7f8b`) quedó en `success` el 2026-11-30 a las 00:39 UTC: un `push` a `main` despliega solo, sin `vercel redeploy`. El 404 de `GET /orgs/CORJAR-Computers/installations` no reflejaba el estado real. Enunciado original, conservado como registro: «la instalación no se hereda con la transferencia. Sin ella un `push` no despliega; el redeploy del corte habría que hacerlo a mano (`vercel deploy` / `vercel redeploy`). Verificar en *Settings → Git* y con un push de prueba».
- [x] **DNS apuntando a Vercel**: ✅ resuelto el 28-nov-2026 sobre `dinamorentacar.co` (ver [`RUNBOOK_DNS_DINAMORENTACAR_CO.md`](RUNBOOK_DNS_DINAMORENTACAR_CO.md)); el `.com` se queda con su correo. Enunciado original del plan: apex `A 216.198.79.1` y `A 64.29.17.1`; `www CNAME e3afc53ed41a68b1.vercel-dns-017.com`; sin tocar NS, MX ni SPF. Mientras el DNS siga en Hostinger, el `returnUrl` del checkout se arma con el origen de la petición y saldría `*.vercel.app`, no el dominio del comercio. Guía detallada de la edición en Hostinger, verificación y rollback: [`RUNBOOK_CAMBIO_DNS_HOSTINGER_VERCEL.md`](RUNBOOK_CAMBIO_DNS_HOSTINGER_VERCEL.md).
- [ ] **URL de notificación registrada en la cuenta de producción de Evertec**: `https://www.dinamorentacar.co/api/webhooks/placetopay`.
- [ ] `P2P_ENV=prod` + credenciales productivas: es el propio corte (§4).
- [x] **Migración de la Fase A aplicada** — ✅ **Verificado el 30-nov-2026:** `npx prisma migrate status` contra la base de producción responde *«Database schema is up to date!»*, con 9 migraciones encontradas (incluidas `20261128120000_sync_revision_cursor` y `20261129120000_sync_feed_health`). Deja de ser un paso del día del corte. Enunciado original: «`npx prisma migrate deploy` (migraciones `20261128120000_sync_revision_cursor` y `20261129120000_sync_feed_health`). El build de Vercel no migra; sin ella, webhook, sonda, cobro y feed responden 500 al escribir `syncRevision`». Verificación SQL y rollback en [`RUNBOOK_FASE_A_SYNC_ERP.md`](RUNBOOK_FASE_A_SYNC_ERP.md).
- [x] **`PII_KEY` creada y migración PII aplicada** — ✅ **Hecho el 1-dic-2026:** `PII_KEY` existe en Production y Preview con el mismo valor (tipo Secret), las 11 migraciones están aplicadas en producción y el código está en `main` (PR #49, merge `27e48fb`). **`PII_KEY` rotada ese mismo día**, con la base aún sin filas cifradas: valor nuevo e idéntico en Production y Preview, fijado con `--force` (sin ventana sin variable) estrenado por el deploy de Production `3xqwecl4d` (redeploy de `28eui00yi`); cada build posterior de `main` hereda el mismo valor (al redactar esto servía `ltfegwpk9`, el redespliegue por Git de `4d5b5a9`). `/` responde 200 y los logs no muestran errores de cifrado (§0.2, paso 1). **Backfill ejecutado el 2-dic-2026:** una vuelta con `?lote=500` dejó 10/10 clientes y 11/11 reservas escritas, `restantes` 0 y 0 conflictos, y la comprobación de solo lectura sobre `DIRECT_URL` confirmó 0 campos en claro. `PII_KEY` queda congelada (§0.2).

---

### 0.1.1 Verificado el 30-nov-2026 (sondas y estado real)

Comprobado contra el despliegue productivo, sin tocar datos. Sustituye a lo que el 27-nov se leyó en el panel.

| Comprobación | Resultado |
|---|---|
| Apex `dinamorentacar.co` | `308` permanente hacia `https://www.dinamorentacar.co` |
| `GET /api/sync/events` y `GET /api/sync?pending=true` sin token | `401` JSON de la aplicación (no HTML de otro sitio) |
| `GET /api/webhooks/placetopay` / `POST` con cuerpo vacío | `405` / `400` `{"ok":false,"error":"requestId faltante"}` |
| `GET /api/cron/sync-feed-health` sin bearer | `401` JSON (fail closed) |
| `GET /api/cron/p2p-check-pending` sin bearer | `401` JSON (fail closed) |
| Migraciones web | Al día. El 30-nov eran 9 (`Database schema is up to date!`); el 1-dic se aplicaron las dos del corte de PII y hoy son **11** |
| Despliegue automático desde `main` | Último `03b7f8b` en `success` el 30-nov 00:39 UTC |
| Sonda programada | Dos crons: `p2p-check-pending` `0 8 * * *` (barrido único cada 24 h, 08:00 UTC) y `sync-feed-health` `0 7 * * *`. Esta fila es la lectura de `vercel.json`; el programador de Vercel seguía en `*/10 * * * *` porque el diario vivía solo en la rama. **Desplegado el 1-dic-2026** (PR #40, `5186dd2`, servido por `kxy5h93hf`; hoy alias y host son `hlq3oc44l`); la captura de una corrida diaria se toma tras el barrido del 2-dic 08:00 UTC |
| Correo a Evertec | **Enviado el 29-nov-2026** con la URL `.co` y la notificación `.co`; pendiente la respuesta (§6.4 del handoff) |

Evidencia: [`evidencias/SONDA_PRODUCCION_2026-11-30.txt`](evidencias/SONDA_PRODUCCION_2026-11-30.txt), que marca como superado el registro del 27-nov. El `.com` sigue en Hostinger y no sirve la aplicación: un `POST` a `dinamorentacar.com/api/webhooks/placetopay` devuelve `200` HTML sin procesar nada, por eso la URL registrada en Evertec debe ser la de `.co`.

**Lo que sigue bloqueando el corte:** las credenciales productivas y el registro de la URL en la cuenta de producción de Evertec. Todo lo demás de esta lista está hecho.

---

## 0.2 Corte de la migración PII (cifrado en reposo)

> **Estado: migración aplicada y código desplegado (1-dic-2026).** `PII_KEY` existe en Production y
> Preview con el mismo valor (tipo Secret, creada y **rotada** con `crypto.randomBytes(32)` —64
> caracteres hex—, nunca impresa; estrenada por el deploy `3xqwecl4d` y heredada por cada build
> posterior de `main`), las **11 migraciones** están aplicadas en producción (`migrate deploy` aplicó
> `20261130120000_pii_cifrado` y `20261201120000_reservations_doc_photo_columns`) y el código viaja
> en `main` desde el merge del **PR #49** (`27e48fb`), servido por el despliegue de Production
> posterior al merge. **Backfill ejecutado el 2-dic-2026** (`restantes` 0 en ambas tablas, sin conflictos). La **adopción del heredado quedó retirada el 2-dic-2026**: la comprobación de solo lectura se repitió tras un ciclo real de escrituras (una reserva nueva y un barrido del ERP que devolvió `0` creados y `1` actualizados) y volvió a dar 0 en los seis conteos. **El puente de adopción ya no existe:** lo retiró el PR **#62** (`8b568ce`, 2-dic-2026), descrito en «Cómo queda», más abajo. Registro de cuando se redactó: «solo faltaba el backfill hasta `restantes` 0 —necesitaba una sesión
> de administrador—».
>
> Enunciado original, conservado como registro: «La migración viaja en la rama
> `fix/sync-revision-gaps`; la base de producción tiene 9 migraciones aplicadas y la rama lleva dos
> pendientes… ese push despliega solo y el código nuevo escribe `docNumberHash`/`emailHash`, columnas
> que no existen si la migración no corrió».

**Qué cambia.** Los campos personales de `Customer` (`docNumber`, `names`, `lastnames`, `fullName`,
`email`, `phone`, `phone2`, `address`, `license`, `licenseExp`) y el snapshot del conductor en
`Reservation` (`customerName`, `customerLastname`, `customerEmail`, `customerPhone`,
`customerIdNumber`, `customerLicense`, `customerLicenseExp`, `customerHotel`) se guardan con
AES-256-GCM bajo el prefijo `enc:v1:`. El IV es aleatorio por valor, así que la unicidad y los
filtros no pueden apoyarse en esas columnas: la migración retira `customers_docNumber_key` y los
índices de `docNumber`, `email`, `customerEmail` y `customerIdNumber`, y añade cuatro índices ciegos
(`docNumberHash`, `emailHash`, `customerEmailHash`, `customerIdNumberHash`) que rellena el backfill.
Las filas existentes quedan con el hash en `NULL` —Postgres admite varios `NULL` en un índice
único—, así que el despliegue no se bloquea.

**Orden (no se puede invertir):**

1. **`PII_KEY` en Production y Preview**: 32 bytes en base64 o 64 caracteres hex
   (`openssl rand -base64 32`), cargada por stdin y de tipo Secret. Sin ella, con
   `NODE_ENV=production`, `src/lib/server/pii.ts` falla cerrado: clientes y reservas responden
   **500** en lugar de guardarse en claro. Preview apunta a la misma base de Neon, así que necesita
   **el mismo valor** para descifrar lo que ya está cifrado; uno distinto responde «No se pudo
   descifrar un dato personal: revisa PII_KEY».

   > **Rotación hecha el 1-dic-2026, antes del backfill.** Con la base aún en **0 filas cifradas**,
   > `PII_KEY` se regeneró como 64 caracteres hex y se fijó **con el mismo valor en Production y
   > Preview** mediante `vercel env add --value … --force --sensitive`: sobrescribe en el sitio y no
   > deja ni un instante el entorno sin variable, a diferencia de `env rm` + `env add` (si el segundo
   > falla, el despliegue queda sin clave y el valor anterior no es recuperable). Lo estrena el deploy
   > de Production `3xqwecl4d` (redeploy de `28eui00yi`). Ojo con la distinción: **`3xqwecl4d` es el
   > que estrena la clave**, no el que sirve el dominio: ese es siempre el último build de `main`, y
   > ninguno queda atado a un valor propio —la variable vive en el entorno y se resuelve en cada build,
   > así que todo despliegue posterior hereda la misma clave—. Al redactar esto servía `ltfegwpk9`, el
   > redespliegue por Git de `4d5b5a9`; con él, `/` responde **200** y los logs de runtime no
   > muestran errores de `PII_KEY` ni de cifrado. El valor se volcó a un archivo temporal **fuera del
   > repositorio** para copiarlo al gestor de secretos del comercio. **Después del backfill la clave no
   > se vuelve a tocar**: la rotación era gratis solo porque no había nada cifrado.
2. **`npx prisma migrate deploy`** contra `DIRECT_URL` de producción. El build de Vercel no migra.
   Es aditiva (añade columnas `NULL`, retira índices) y no depende de la clave.
3. **Deploy** (merge a `main`). Aquí el código empieza a cifrar al escribir y a buscar por índice
   ciego. Con la migración aplicada y la clave puesta, las filas viejas se siguen leyendo en claro:
   `descifrar()` devuelve tal cual lo que no lleva el prefijo `enc:v1:`.

   > ⚠️ **Ventana del 1-dic-2026 (cerrada, con reservas caídas).** Los pasos 1 y 2 se ejecutaron hacia
   > las 22:20 UTC y el deploy entró a las 23:02 UTC (merge `27e48fb`). En ese intervalo el despliegue
   > vigente todavía hacía `upsert({ where: { docNumber } })`, que Prisma compila a
   > `INSERT … ON CONFLICT ("docNumber")`; como la migración ya había retirado ese índice único,
   > Postgres devolvía `42P10` y `POST /api/reservations` respondía **500**. El fallo era cerrado —no
   > se guardó ninguna reserva a medias ni se duplicó ningún cliente—, pero el hueco existió: los
   > registros de petición de Vercel consultados no muestran ningún `POST` a esa ruta en la ventana, así
   > que no consta reserva perdida. **Lección para el próximo corte de este tipo:** el orden
   > migración → deploy deja un tramo en el que el código viejo pierde el índice que necesita; hay que
   > abrirlo con tráfico nulo o desplegar primero el código que tolera el índice ausente.
4. **Backfill hasta `restantes` 0**: `POST /api/admin/pii/cifrar` con la cookie de sesión de
   administrador (`dinamo_admin_session`); primero `?dryRun=true` para ver el volumen y después
   `?lote=500`, repitiendo hasta que `clientes.restantes` y `reservas.restantes` sean 0. Es
   idempotente (una fila está pendiente mientras alguna columna personal siga en claro) y solo
   responde `POST`: sin sesión devuelve 401. **Ejecutado el 2-dic-2026:** `?dryRun=true` devolvió `pendientesAntes` 10 (clientes) y 11 (reservas) con `escritos` 0, como corresponde; después, con `?lote=500`, una sola vuelta escribió 10/10 y 11/11 con `restantes` 0 y `conflictos` 0 en las dos tablas.

5. ✅ **Adopción del heredado retirada el 2-dic-2026.** Era un puente, no algo permanente: cada
   reserva y cada cliente sincronizado pagaban un `UPDATE` que ya no encontraba nada que adoptar.
   Se retiró al confirmar el 0 tras un ciclo real de escrituras. Cómo quedó, en «Retirar la
   adopción del heredado», más abajo.

> ⚠️ **Por qué el backfill era obligatorio** (cumplido el 2-dic-2026). `POST /api/reservations` y
> `POST /api/sync/customers` buscan al cliente por `docNumberHash`, y una fila antigua lo tiene en
> `NULL`. Para que eso no partiera el maestro en dos, las dos rutas adoptaban primero al heredado con
> `adoptarHeredadoSinHash`, que comparaba el `docNumber` en claro y le rellenaba el índice ciego. Aun así el
> backfill corría en la misma ventana del deploy, no «al día siguiente»: hasta que pasa, el documento
> y el correo del cliente siguen en claro en la base (la adopción solo escribía el hash), y un
> duplicado que ya exista no se fusiona —la adopción devolvía 0 y el backfill reporta el
> conflicto—.
>
> **Cumplido el backfill y confirmada la retirada (2-dic-2026):** el barrido terminó ese día con
> `restantes` 0 y la comprobación de solo lectura se repitió después de un ciclo real de
> escrituras —una reserva nueva y un barrido del ERP—, dando 0 otra vez. Con eso se retiró la
> adopción: las dos rutas ya no ejecutan ese `UPDATE` previo. Si volviera a aparecer un
> `docNumberHash` en NULL, la vía de arreglo sigue siendo correr el backfill. Detalle en
> «Retirar la adopción del heredado», más abajo.

**Comprobación** (solo lectura, sin datos personales):

```sql
SELECT count(*) FILTER (WHERE "docNumber" <> '' AND "docNumber" NOT LIKE 'enc:v1:%') AS en_claro,
       count(*) FILTER (WHERE "docNumber" <> '' AND "docNumberHash" IS NULL)      AS sin_hash
FROM customers;
```

Ambos contadores deben quedar en 0, y lo mismo sobre `reservations` con
`customerEmail`/`customerEmailHash` y `customerIdNumber`/`customerIdNumberHash`. La
respuesta del backfill ya trae esos números (`pendientesAntes` y `restantes` por tabla).

El `"docNumber" <> ''` no es un adorno: un cliente sin documento (el de mostrador, al que
no se le pidió cédula) **no tiene índice ciego y nunca lo tendrá**, porque `cifrarCampos` no
inventa un hash sobre una cadena vacía. Sin ese filtro el contador nunca llega a 0 y parece
que el barrido no terminó. Lo mismo vale para `customerEmailHash` y `customerIdNumberHash`
cuando la columna está vacía. Comprobado en el ensayo del 1-dic-2026 contra Postgres local:
3 clientes migrados, `restantes` 0 y, sin el filtro, `sin_hash` en 1 por la fila sin cédula. **Verificado en producción el 2-dic-2026** con un script `pg` temporal de solo lectura sobre `DIRECT_URL`, borrado al terminar (no imprimió la cadena de conexión ni datos personales): `customers` 10 filas, 10 con `docNumber` cifrado, **0 en claro y 0 sin hash**; `reservations` 11 filas, 11 con `customerEmail` cifrado, **0 en claro** y **0 sin hash** en email y cédula; 0 filas pendientes por el criterio del propio endpoint en ambas tablas. Las 21 filas existentes quedaron cifradas con la clave nueva.

**Retirar la adopción del heredado** (`adoptarHeredadoSinHash`) — **retirada el 2-dic-2026.** Era un
puente, no un accesorio permanente. Esta misma migración retira el índice de `customers.docNumber`,
así que el `UPDATE … WHERE "docNumberHash" IS NULL AND "docNumber" = …` que corría al principio de
cada reserva y de cada cliente sincronizado no tenía índice que lo acotara: recorría `customers`
entera, y abría una escritura en el camino caliente, para no escribir nada. Su trabajo lo hereda el
backfill: mientras alguna fila siga sin índice ciego, la vía de arreglo es volver a correrlo.

*Cuándo.* La comprobación dio 0 en producción el 2-dic-2026 y se repitió después de un ciclo real
de escrituras —una reserva creada por `POST /api/reservations`, con documento y ambos índices
ciegos ya rellenos, y un barrido del ERP por `POST /api/sync/customers` que devolvió `0` creados y
`1` actualizados, encontrando al cliente por el hash—: los seis conteos siguieron en 0, también
tras borrar las dos filas de prueba. Con eso se retiró el puente. **`restantes: 0` del backfill no
bastaba**: ese contador descuenta los choques de `customers_docNumberHash_key` (van en
`conflictos`, aparte), así que podía haber filas con el hash en NULL y `restantes` en 0.

*Comprobación previa* (solo lectura, sin datos personales; las dos tienen que dar 0):

```sql
SELECT count(*) AS clientes_sin_indice
FROM customers
WHERE "docNumber" <> '' AND "docNumberHash" IS NULL;

SELECT count(*) AS clientes_con_documento_en_claro
FROM customers
WHERE "docNumber" <> '' AND "docNumber" NOT LIKE 'enc:v1:%';
```

Si el segundo no es 0, quedan filas que el backfill todavía ve como pendientes: se corre otra vez y
se repite la comprobación. Si el primero no es 0 con el segundo en 0, es un duplicado que choca con
la clave única: se fusiona a mano. Mientras la adopción seguía en el código, en ninguno de los dos
casos se retiraba.

*Cómo queda.* **Hecho** en el PR **#62** (`8b568ce`, 2-dic-2026): un PR aparte, sin migración y sin tocar `PII_KEY`, que:

- quita `adoptarHeredadoSinHash(db, cleanDoc)` de `POST /api/reservations` y de
  `POST /api/sync/customers`;
- quita el `...(heredadosAdoptados > 0 ? { docNumber: cleanDoc } : {})` de los dos `upsert`/`update`:
  existía solo para cifrar, en esa misma escritura, el documento en claro de la fila recién adoptada,
  y sin adopción no queda ninguna;
- borra `adoptarHeredadoSinHash` de `src/lib/server/pii.ts`, la emulación de `$executeRaw` de
  `tests/helpers/fakePrisma.ts` y la prueba `tests/pii.heredado.test.ts`; el caso de
  `POST /api/sync/customers` que no hablaba de heredados —alta y actualización sin duplicar— se
  conserva en `tests/sync.customers.test.ts`, y el ensayo del corte deja de ensayar la adopción,
  porque ya no hay puente que ensayar;
- deja el aviso ⚠️ del backfill como historia, que es como se lee ahora;
- se despliega como cualquier otro cambio. No había prisa: el coste era un recorrido de más por
  petición, no un fallo.

*Después.* Si vuelve a aparecer un `docNumberHash` en NULL —una carga hecha por fuera de la
aplicación, un import del ERP por SQL— el padrón se parte otra vez: la ruta no ve esa fila por hash
y crea el duplicado. La reparación es correr el backfill, no reintroducir la adopción. El registro anota la fecha de la retirada
(2-dic-2026) y el commit de la retirada (`8b568ce`), que es el que retira el puente.

*Guardas.* Desde el backfill hay dos mecanismos en `main` que avisan si vuelve a aparecer una fila
sin índice ciego, y ninguno es la adopción:

- **En `npm run lint`.** Dos reglas `no-restricted-syntax` de `eslint.config.js` hacen fallar el lint
  —paso previo del check «svelte-check + guardia de contacto»— si una consulta usa
  `where: { docNumber }` o construye `where.docNumber = …`. La única excepción es el filtro de
  migración `docNumber: { not: '' }` de `src/lib/server/padron.ts`, que lleva su
  `eslint-disable-next-line` con la razón al lado. No ve claves computadas ni un `where` que se arme
  en una variable; para eso está lo siguiente.
- **Cada día, en el cron.** `vigilarPadron()` (`src/lib/server/padron.ts`) corre dentro de
  `GET /api/cron/sync-feed-health` (`0 7 * * *`) y cuenta los tres índices ciegos incompletos:
  clientes con documento y `docNumberHash` en `NULL`, y reservas con `customerEmailHash` o
  `customerIdNumberHash` en `NULL`. Si hay alguno, deja una fila `SYSTEM / PADRON_CLIENTES` con
  estado `FAILED` en `SyncLog` —lo que ya lista el panel de `/api/sync`— con el detalle de cada
  índice y devuelve los tres conteos en el campo `padron` de la respuesta. No cambia el código
  HTTP: un padrón a medias no es una caída del feed.
- **Si aparece uno:** correr el backfill hasta `restantes` 0 y repetir las consultas de
  «Comprobación previa». Si el hash sigue en `NULL` con el dato ya cifrado, es un duplicado que
  choca con `customers_docNumberHash_key` y se fusiona a mano. No se reintroduce la adopción ni se
  arregla con un `UPDATE` escrito a mano.

**Marcha atrás.** El DDL no se revierte con `prisma migrate resolve`. Antes del backfill un build
anterior todavía lee las filas viejas en claro; después, revertir mostraría `enc:v1:…` en pantalla y
volvería a escribir documentos sin hash, así que **se corrige hacia adelante**. `PII_KEY` no se rota
por prolijidad: cambiarla deja ilegible todo lo cifrado (GCM no guarda la clave) —se rotó una sola vez, el 1-dic-2026, cuando aún había 0 filas cifradas, y esa rotación la estrenó el deploy `3xqwecl4d` y la heredan todos los builds posteriores de `main`—. Se guarda una copia
en el gestor de secretos del comercio el mismo día que se crea, y el registro del corte anota la hora
de la migración, `restantes: 0` en ambas tablas y el SHA desplegado.

**Aviso — el bloque de `syncRevision` que devuelve `prisma migrate diff` es un falso positivo.**
Prisma no modela secuencias: `reservation_sync_revision_seq` existe solo en el SQL de
`20261128120000_sync_revision_cursor` y `schema.prisma` no puede declararla (`syncRevision` no lleva
`@default`). Por eso `migrate diff` —y con él `migrate dev`— propone poner el default y borrar la
secuencia:

```sql
ALTER TABLE "reservations" ALTER COLUMN "syncRevision" SET DEFAULT nextval('reservation_sync_revision_seq'), ...;
DROP SEQUENCE "reservation_sync_revision_seq";
```

**No lo generes ni lo apliques.** `nextSyncRevision` (`src/lib/server/syncEvents.ts`) toma el número
con `SELECT nextval('reservation_sync_revision_seq')` y la ruta de reservas nunca envía
`syncRevision`; sin la secuencia los `INSERT` de reservas fallan y todo `bumpSyncRevision` responde
**500** (webhook de Evertec, sonda, cobro y feed). El corte se aplica con `npx prisma migrate deploy`;
si `migrate status` o `migrate diff` vuelven a señalar ese bloque, se ignora.

---

## 0.3 Si los datos llegan como base nueva

> **Cuándo aplica.** Cuando los datos de producción lleguen como **otra base** —un dump restaurado, una
> base que cree el comercio, una Neon nueva— y no como el estado de la que hoy sirve
> `www.dinamorentacar.co`. El resto del plan (§4 y §7) asume la misma base; aquí va sólo lo que cambia,
> y todo se ejecuta **antes** de la secuencia de T0.

**Lo que trae la base decide qué correr.**

| Si la base nueva trae… | Qué correr | Cómo se comprueba |
|---|---|---|
| Datos personales en claro (`docNumber` sin `enc:v1:`) | backfill de §0.2.4 | los seis conteos en 0 |
| Datos ya cifrados (dump de la base actual) | nada de PII, pero **con la misma `PII_KEY`** | los seis conteos en 0 |
| Fotos como data URL en `vehicles.image` | `scripts/migrar-fotos-flota.mjs --aplicar` | ningún `image LIKE 'data:%'` |
| Vehículos con `image` vacío | `scripts/completar-fotos-flota.mjs --aplicar` | ningún `image = ''` |
| `docNumberHash` / `customerEmailHash` en `NULL` | backfill; los choques se fusionan a mano | `conflictos` del backfill |

**Orden (no se puede invertir).**

1. **`PII_KEY`, antes de todo lo demás.** Con `NODE_ENV=production` y sin clave,
   `src/lib/server/pii.ts` falla cerrado: clientes y reservas responden **500**. Los dos casos no son
   el mismo: si la base nueva trae los datos **en claro**, éste es el único momento en que rotar la
   clave sale gratis —no hay nada cifrado que quede ilegible— y el valor nuevo se copia al gestor de
   secretos del comercio ese mismo día; si la base es un **dump de la actual**, hay que cargar **la
   misma clave**, porque GCM no la guarda y con otra las filas cifradas responden «No se pudo
   descifrar un dato personal: revisa PII_KEY».
2. **`DIRECT_URL` y `DATABASE_URL` de la base nueva en Production**, y el mismo par en Preview (Preview
   apunta a la misma base). Es el cambio que decide contra qué base trabaja todo lo demás, y se hace
   por stdin con `vercel env add … --force --sensitive`, nunca con `env rm` + `env add` (§0.2).
3. **`npx prisma migrate deploy` contra `DIRECT_URL`.** Son **12 migraciones**: `20261130120000_pii_cifrado`
   añade los índices ciegos y retira los de `docNumber`, y `20261202120000_vehicle_photos` es la que
   crea `vehicle_photos`. El build de Vercel no migra. ⚠️ La lección de §0.2 sigue vigente: entre la
   migración y el deploy de código hay un tramo en el que el build viejo pierde el índice que necesita
   (`upsert where docNumber` → `42P10`), así que esta ventana se abre con **tráfico nulo** o se
   despliega primero el código que tolera el índice ausente.
4. **Backfill PII hasta `restantes` 0** — si la base trae datos en claro, y desde luego si el dump es
   anterior al 1-dic-2026: `POST /api/admin/pii/cifrar?dryRun=true` para ver el volumen y después
   `?lote=500`, repitiendo hasta que `clientes.restantes` y `reservas.restantes` sean 0. Es idempotente
   y sin sesión de administrador responde 401. Los choques de `docNumberHash` van en `conflictos` y se
   fusionan a mano; no se resuelven reintentando.
5. **Comprobación de los seis conteos** (solo lectura, sin datos personales). Los seis tienen que dar
   **0**:

```sql
SELECT count(*) FILTER (WHERE "docNumber" <> '' AND "docNumber" NOT LIKE 'enc:v1:%') AS clientes_en_claro,
       count(*) FILTER (WHERE "docNumber" <> '' AND "docNumberHash" IS NULL)       AS clientes_sin_hash
FROM customers;

SELECT count(*) FILTER (WHERE "customerEmail" <> '' AND "customerEmail" NOT LIKE 'enc:v1:%')    AS correos_en_claro,
       count(*) FILTER (WHERE "customerEmail" <> '' AND "customerEmailHash" IS NULL)            AS correos_sin_hash,
       count(*) FILTER (WHERE "customerIdNumber" <> '' AND "customerIdNumber" NOT LIKE 'enc:v1:%') AS cedulas_en_claro,
       count(*) FILTER (WHERE "customerIdNumber" <> '' AND "customerIdNumberHash" IS NULL)     AS cedulas_sin_hash
FROM reservations;
```

   El `<> ''` no es adorno: el cliente de mostrador sin cédula no tiene índice ciego y nunca lo tendrá,
   así que sin ese filtro el contador no llega a 0 y parece que el barrido se quedó a medias (§0.2).
6. **Fotos, según lo que traiga la base.** El código ya **no** tiene fallback: `resolverFotoVehiculo`
   solo lee `vehicle_photos` y la home usa `vehicles.image` tal cual. Por eso una fila con data URL no
   se arregla sola: su endpoint responde **404** y el data URL entero vuelve a viajar en el HTML de la
   home, que era justo lo que se quitó.
   - **Con data URL** → `node scripts/migrar-fotos-flota.mjs` (simulación, no escribe) y, con la lista a
     la vista, `--aplicar`. Mueve los bytes a `vehicle_photos` y deja `image` en
     `/api/vehicles/<id>/imagen?v=<hash>`. Es idempotente y escribe condicionado a que `image` siga
     siendo el mismo data URL: si el panel edita ese vehículo entretanto, se informa como «cambiado
     entretanto» y se reintenta en la siguiente vuelta.
   - **Con `image` vacío** (lo habitual en un dump viejo: la columna no admite nulos, «sin foto» es `''`)
     → `node scripts/completar-fotos-flota.mjs` y luego `--aplicar`; rellena desde el catálogo de
     `src/lib/data/fleet.ts` (`/images/flota/<modelo>.jpg`) sólo si el archivo existe en `static/`.
   - **El resto no se toca**: los vehículos con foto externa o ruta del repo se quedan como están y su
     endpoint responde **404** a propósito.

   ```sql
   SELECT count(*) FILTER (WHERE "image" LIKE 'data:%') AS heredadas,
          count(*) FILTER (WHERE "image" = '')          AS sin_foto
   FROM vehicles;
   ```

   Ambos en 0. Después, sobre un vehículo con fila en `vehicle_photos`:
   `curl -sS -o /dev/null -D - https://www.dinamorentacar.co/api/vehicles/<id>/imagen` → **200** con
   `ETag` y `Cache-Control: … immutable`, y **304** al repetir con `If-None-Match`.
7. **Preflight de variables**: `node scripts/preflight-env-produccion.mjs`, después de cambiar
   `DATABASE_URL`/`DIRECT_URL`. Confirma por nombre que las once requeridas siguen presentes —nunca
   imprime valores— y sale con **1** si falta alguna.
8. **Y sólo entonces**, el inventario de §7 y la secuencia de T0 (§4). El respaldo de §4.1 tiene que
   ser una rama de **esa** base, no de la anterior.

> ⚠️ **Antes de migrar, mirar `_prisma_migrations`.** Si la base llega con tablas pero sin historial
> de migraciones, `migrate deploy` falla con **P3005** («la base no está vacía»); si llega con un
> historial de otra versión del esquema, puede no aplicar nada y dejar el esquema a medias. En los dos
> casos se decide con `npx prisma migrate status` contra `DIRECT_URL` **antes** de tocar nada, y el
> baseline se resuelve aparte, no sobre la marcha en plena ventana de corte.

---

## 1. Qué cambia exactamente (hechos del código)

| # | Hecho | Consecuencia operativa |
|---|---|---|
| 1 | `getEnvConfig()` lee `process.env.P2P_ENV` en cada petición, pero **Vercel inyecta las variables por despliegue** | Cambiar variables sin redeploy no cambia nada; el corte es el redeploy |
| 1a | Desde `36422fe`, `P2P_ENV` es **obligatoria** con `NODE_ENV=production` y un valor desconocido también falla cerrado | Si el redeploy se queda sin la variable (o con una errata tipo `produccion`), la web **no** cae al sandbox: checkout y cobros devuelven error de configuración y el humo del paso 5 lo delata |
| 1b | En `test`, `P2P_LOGIN`/`P2P_TRAN_KEY` **se usan si están definidas**; solo hay valores por defecto cuando faltan | Cargar credenciales de producción con `P2P_ENV=test` rompe el sandbox: las tres variables se cambian a la vez (§4.3) |
| 2 | Con `P2P_ENV=prod` el host pasa a `https://checkout.placetopay.com` para sesión, `collect` e invalidación | Un token de sandbox enviado ahí no existe: el cobro falla y el token no se puede revocar |
| 3 | Con `prod` y sin `P2P_LOGIN`/`P2P_TRAN_KEY`, la pasarela no se llama (fail closed) | La web sigue en pie, pero checkout y cobros devuelven error explícito |
| 4 | `payments` guarda `token`, `tokenStatus`, `tokenValidUntil`, `cardLast4`… **sin campo de entorno** | No hay forma de distinguir un token de sandbox de uno de producción mirando la base; el único marcador fiable es `payments."updatedAt"` anterior a T0 |
| 5 | La re-tokenización crea la sesión contra el host vigente | **No se pueden pre-cargar tokens de producción antes del corte** |
| 6 | Desde `9489a39`, al guardar el token nuevo se revoca el anterior | Durante el corte esas revocaciones irán a producción con un token de sandbox y quedarán como `PREVIOUS_TOKEN_REVOKE_FAILED` en `SyncLog`. **Es esperado**, no un fallo |
| 7 | No hay endpoint de reembolso ni anulación en el código | El reverso del cobro de prueba se hace desde el panel de PlacetoPay |
| 8 | ~~`GET /api/cron/p2p-check-pending?test=true` salta la autorización también en producción~~ **Cerrada (PR #23)**: la sonda exige `Authorization: Bearer $CRON_SECRET` siempre, sin token por defecto ni `?token=`, y `?test=true` solo se acepta fuera de producción | Ya no hay puerta que cerrar antes de las tarjetas reales; solo verificar que `CRON_SECRET` exista en Vercel |

---

## 2. Inventario: quién se queda sin garantía

Toda reserva con `payments.token` anterior a T0 cae en una de estas categorías. La clasificación se
hace con el inventario de §7, no de memoria.

| Cat. | Condición | Riesgo | Acción |
|---|---|---|---|
| **A** | `EN_CURSO` (vehículo entregado, no devuelto) con token | Máximo: el daño ocurre durante el alquiler y no habría con qué cobrarlo | Re-tokenizar **el mismo día del corte**, antes de la primera devolución |
| **B** | `PENDIENTE`/`CONFIRMADA`/`PAGADA` con `pickupDate` posterior a T0 y token | Medio: hay tiempo, pero el cliente llega a la oficina sin garantía | Re-tokenizar en el mostrador al entregar el vehículo |
| **C** | `FINALIZADA` en los últimos 30 días con token | Bajo: daños reportados tarde | Decisión de negocio: re-tokenizar solo las que sigan en reclamo |
| **D** | `CANCELADA`, o sin `payments.token` | Ninguno | Sin acción |
| **E** | `tokenStatus` `CANCELADO` o `EXPIRADO` | Ninguno: la tarjeta ya no era utilizable | Sin acción |

**Regla durante la ventana:** ninguna reserva de A o B recibe un `Collect` hasta estar
re-tokenizada. Un cobro contra un token de sandbox no devolverá un veredicto útil y ensuciará el
historial de cargos de esa reserva.

---

## 3. Re-tokenización operativa

Es la única vía: no hay re-tokenización de autoservicio para el cliente.

1. `/admin/reservas` → icono del **escudo** en la fila → botón **«Actualizar medio de pago»**
   (o «Registrar tarjeta de garantía» si la reserva no tenía token).
2. Se abre el checkout de PlacetoPay con **tokenización pura** (sin `payment`, sin cargo).
3. El cliente digita la tarjeta; al volver, el panel muestra «Medio de pago actualizado…» y la fila
   pasa a «Tarjeta Garantía (activa)» con el icono de cobro.
4. Evidencia por reserva: código, hora, quién lo hizo, `cardLast4` resultante y la línea de
   `SyncLog` `[Token] Tarjeta de garantía actualizada para reserva …`. Esa línea, más la ausencia
   de `PREVIOUS_TOKEN_REVOKE_FAILED` inesperados, es la prueba del corte.

**Qué se le dice al cliente:** «Estamos actualizando el sistema de pagos; necesitamos volver a
registrar su tarjeta como garantía. No hay ningún cargo: solo se guarda el medio de pago».

**Si el cliente no está o no puede en ese momento:** la reserva queda sin garantía cobrable. Es una
decisión de negocio, no técnica: (a) entregar sin garantía y asumirlo por escrito, (b) pedir un
anticipo por otro medio, o (c) reprogramar la entrega. Conviene fijarla antes del corte, no en el
mostrador.

**Orden:** primero A (en curso), después B (al entregar). Las de C solo si hay reclamo abierto.

---

## 4. Secuencia del corte (T0)

> **Guion del día:** las órdenes exactas de T0 —cargar las tres variables por stdin desde un archivo
> temporal, redeploy único, humo sin dinero y plan de aborto— están en
> [`CORTE_PLACETOPAY_T0.md`](CORTE_PLACETOPAY_T0.md). Esta sección explica el porqué; ese documento es
> lo que se teclea.

**Preliminares (T-7 a T-2)**
- [ ] Credenciales de producción de Evertec en mano (`P2P_LOGIN`, `P2P_TRAN_KEY`) y confirmación de
      que la cuenta de comercio está habilitada en producción.
- [ ] Ensayo completo del corte sin credenciales de producción ([`SIMULACRO_T0.md`](SIMULACRO_T0.md)):
      los dos preflights, el webhook de sandbox y la lectura de migraciones, sin un paso fuera de guion.
- [ ] `node scripts/preflight-env-produccion.mjs` sin ninguna requerida ausente: comprueba por nombre
      las once variables del corte en Production —`DATABASE_URL`, `DIRECT_URL`, `PII_KEY`,
      `ADMIN_PASSWORD`, `ADMIN_SECRET`, `CRON_SECRET` y las cinco de PlacetoPay—, no lee ni imprime
      valores y sale
      con **1** si falta alguna.
- [ ] Dominio y accesos listos (§0.1): DNS de `dinamorentacar.co` resolviendo a Vercel (**hecho** el 28-nov-2026), URL de
      notificación `https://www.dinamorentacar.co/api/webhooks/placetopay` registrada en la cuenta de
      producción de Evertec y GitHub App de Vercel autorizada en la org (o decidido que el redeploy
      del corte se hace a mano).
- [ ] Monto mínimo aceptado por la pasarela y tarjeta propia para el cobro de prueba.
- [ ] Inventario de §7 ejecutado y firmado, con la lista A cerrada (es la que se toca el día del corte).
- [ ] Aviso al mostrador: guion, quién re-tokeniza y en qué orden.
- [ ] Congelar despliegues de código desde 24 h antes hasta el cierre del corte.

**T0 (mañana de bajo tráfico, antes de la primera devolución)**

1. **Respaldo**: rama de Neon desde el punto en el tiempo de esa misma mañana. Si algo sale mal, la
   base vuelve sin depender de la pasarela. La ventana es de **6 horas** (plan Free, comprobado el
   2-dic-2026: una rama al 22:40 devolvió 12 reservas frente a 11 en producción, es decir trae datos
   ya borrados), así que la rama se crea el día del corte y no antes. Procedimiento en
   [`CORTE_PLACETOPAY_T0.md`](CORTE_PLACETOPAY_T0.md) §2.1.
2. **Inventario firmado**: ejecutar de nuevo las consultas de §7 y guardar el resultado con la hora
   exacta de T0. Esa marca es la que separa «token viejo» de «token nuevo».
3. **Cargar las tres variables juntas** en Production (`P2P_ENV=prod`, `P2P_LOGIN` y
   `P2P_TRAN_KEY` de producción) y hacer **un solo redeploy**.
   *No* cargarlas antes de cambiar `P2P_ENV`: `getEnvConfig()` usa `P2P_LOGIN`/`P2P_TRAN_KEY` tal
   cual cuando el entorno es `test` (solo rellena valores por defecto si faltan), así que unas
   credenciales de producción con `P2P_ENV=test` harían fallar las sesiones del sandbox contra
   `checkout-test`. Este es el único orden que no rompe nada a mitad de camino.
      **Tampoco** cargar credenciales de producción en Preview: un preview con la misma base y credenciales reales puede cobrar de verdad.
   Si el redeploy se hace sin `P2P_ENV`, el código ya no cae a `test`: falla con error de configuración (§1, fila 1a). El humo
   del paso 5 confirma que las tres quedaron bien cargadas.
4. **Redeploy** con las tres variables. Aquí empieza el corte efectivo.
5. **Humo sin dinero** (5 minutos). La mitad se puede correr de una vez, sin dinero y sin mirar el
   panel: `ADMIN_PASSWORD=… node scripts/preflight-certificacion.mjs --entorno prod --base
   https://www.dinamorentacar.co`. Con `--entorno prod` espera `checkout.placetopay.com` y cuenta el
   aviso «Modo de pruebas» como **rojo**; cubre el SHA desplegado, la home, el login, el host del
   `processUrl`, el webhook (401 con firma inválida) y su propia reserva desechable con cancelación.
   Sin `--entorno prod` ese script **no sirve** después del corte: falla a propósito si el checkout abre
   en `checkout.placetopay.com`, porque nació para certificar contra sandbox. Lo de abajo se mira a
   mano, porque el script no tokeniza ni cobra:
   - `/` responde 200 en el dominio productivo `https://www.dinamorentacar.co` y el checkout ya no
     muestra el aviso «No habrá afectación monetaria» (texto del propio checkout de PlacetoPay).
   - Login admin 200 (`dinamo_admin_session`).
   - Reserva desechable creada en el momento → escudo → «Registrar tarjeta de garantía» con tarjeta
     propia → token `ACTIVO`, `cardLast4` correcto, `tokenValidUntil` poblado.
   - Invalidar ese token desde el modal («Cancelar suscripción e invalidar token») → 200 y `SyncLog`
     `[Token] Suscripción cancelada y token invalidado…`. Prueba que la invalidación funciona en
     producción sin gastar dinero.
6. **Cobro mínimo real** (§5) sobre la reserva desechable.
7. **Re-tokenizar A** y avisar a la oficina de B.
8. **Cierre**:
   - `node scripts/preflight-env-produccion.mjs` otra vez, ya con el corte hecho: sobrescribir las tres
     de PlacetoPay con `--force` tiene que dejar las once por nombre, y esa salida va al handoff.
   - Verificar que `CRON_SECRET` esté configurado (la sonda ya exige bearer y `?test=true` solo existe
     fuera de producción, §1.8).
   - Registrar en el handoff el SHA desplegado, la hora de T0, la salida del preflight del humo
     (`--entorno prod`) y el resultado del cobro de prueba.
   - `ADMIN_PASSWORD` y `ADMIN_SECRET` **no** se rotan ese día —se descartó el 2-dic-2026,
     `CORTE_PLACETOPAY_T0.md` §1 y §8—, y tampoco se tocan `PII_KEY` ni `DESKTOP_SYNC_TOKEN`.

---

## 5. Prueba con cobro mínimo real

Objetivo: demostrar el ciclo completo con dinero real una sola vez, con el monto más bajo que acepte
la cuenta de comercio, y dejarlo reversible.

1. Reserva desechable (datos ficticios, sin vehículo comprometido) con un token de producción
   recién creado en §4.5.
2. Panel → icono de tarjeta → concepto `OTRO`, detalle «Prueba de corte a producción» → monto mínimo
   confirmado con Evertec → «Confirmar y Cobrar».
3. Verificar **todo** esto, no solo el 200:
   - `DepositCharge` `APROBADO` con `transactionId` (autorización) y `p2pRequestId`.
   - Notificación en `SyncLog` (`[Webhook Evertec] Pago APROBADO…`) con el mismo `requestId`: prueba
     que la URL de notificación y la firma con la `P2P_TRAN_KEY` de producción están bien.
   - Fila y modal del panel coherentes: cargo aprobado, token `ACTIVA`.
4. **Reverso** desde el panel administrativo de PlacetoPay (no existe endpoint de reembolso en el
   código). Anotar el número de reverso en el registro del corte.
5. Cerrar la reserva desechable (`DELETE /api/reservations/:id` solo la deja `CANCELADA`; no hay
   borrado físico) y dejarla fuera de los reportes operativos.

Si el cobro se aprueba pero el webhook no llega en ~2 minutos, **no se repite el cobro**: se consulta
la sesión con la sonda y se reporta como hallazgo del corte.

---

## 6. Reversa y criterios de aborto

**Abortar el corte** (volver a `P2P_ENV=test` + redeploy) si: el humo sin dinero falla, el cobro de
prueba no se aprueba, o no llega ninguna notificación. La web sigue funcionando en `test`; se pierde
la ventana, no el servicio.

**Límite de la reversa:** los tokens creados en producción tampoco existen en el entorno de pruebas.
Si ya se re-tokenizaron reservas A, revertir las deja sin garantía igual que antes. Por eso el corte
se hace temprano, con la lista A corta y con la reversa decidida antes de re-tokenizar nada.

**Límite del respaldo:** la ventana de restauración de Neon es de 6 horas (plan Free). Cubre un error
detectado el mismo día del corte —incluido el caso de restaurar una fila borrada por error— pero no un
fallo descubierto al día siguiente, que se corrige hacia adelante. Subir de plan amplía la ventana
(Launch 7 días, Scale 30 días) y es lo único que la cambia.

**Decisión (2-dic-2026): no se sube de plan para el corte.** El respaldo que importa es la rama del
día de T0, que no caduca y guarda el estado del momento en que se creó; ningún criterio de aborto
necesita mirar siete días atrás. El costo del cambio (~7 a 10 dólares al mes de uso medido) y el único
motivo que lo justificaría —el tope de 100 CU-horas al mes del plan Free, que suspende la base hasta
el mes siguiente— están en [`CORTE_PLACETOPAY_T0.md`](CORTE_PLACETOPAY_T0.md) §2.1.

**Después de re-tokenizar:** no se vuelve atrás; un segundo corte duplicaría el trabajo. Cualquier
fallo posterior se corrige hacia adelante.

---

## 7. Datos que necesito de la base

Todo es lectura. Puedo ejecutarlo yo si me das una conexión de solo lectura (o el `DATABASE_URL` ya
configurado en el proyecto, sin imprimirlo), o tú corres las consultas y me pegas los resultados.
**No necesito datos personales**: código de reserva, fechas, estado, últimos 4 y estado del token
bastan; nombre, documento y teléfono se pueden omitir.

**7.1 Resumen por estado** — cuántas reservas hay en cada situación y cuántas llevan token:

```sql
SELECT r.status,
       COALESCE(p."tokenStatus", 'SIN_TOKEN') AS token_status,
       COUNT(*) AS reservas
FROM reservations r
LEFT JOIN payments p ON p."reservationId" = r.id
GROUP BY 1, 2
ORDER BY 1, 2;
```

**7.2 Detalle accionable (A y B)** — la lista que se re-tokeniza:

```sql
SELECT r.code,
       r.status,
       r."pickupDate",
       r."returnDate",
       p."tokenStatus",
       p."tokenValidUntil",
       p."cardBrand",
       p."cardLast4",
       p."p2pRequestId",
       p."updatedAt" AS token_actualizado
FROM reservations r
JOIN payments p ON p."reservationId" = r.id
WHERE p.token IS NOT NULL
  AND r.status IN ('PENDIENTE', 'CONFIRMADA', 'PAGADA', 'EN_CURSO')
ORDER BY r."pickupDate" ASC;
```

**7.3 Cerradas recientes (C)** — para decidir si alguna sigue en reclamo:

```sql
SELECT r.code, r."returnDate", p."tokenStatus", p."cardLast4"
FROM reservations r
JOIN payments p ON p."reservationId" = r.id
WHERE p.token IS NOT NULL
  AND r.status = 'FINALIZADA'
  AND r."returnDate" >= NOW() - INTERVAL '30 days'
ORDER BY r."returnDate" DESC;
```

**7.4 Cargos ya aplicados** — para no confundir un rechazo viejo con un problema del corte:

```sql
SELECT r.code,
       COUNT(d.id)                         AS cargos,
       COUNT(d.id) FILTER (WHERE d.status = 'APROBADO')  AS aprobados,
       COUNT(d.id) FILTER (WHERE d.status = 'RECHAZADO') AS rechazados,
       COUNT(d.id) FILTER (WHERE d.status = 'PENDIENTE') AS pendientes
FROM reservations r
LEFT JOIN deposit_charges d ON d."reservationId" = r.id
WHERE r.status IN ('EN_CURSO', 'FINALIZADA')
GROUP BY r.code
HAVING COUNT(d.id) > 0
ORDER BY r.code DESC;
```

**7.5 Tokens que no deberían existir** — tarjetas guardadas en reservas ya canceladas, y tokens
vivos cuya vigencia ya pasó (el barrido diario debería haberlos marcado):

```sql
SELECT r.code, r.status, p."tokenStatus", p."tokenValidUntil"
FROM reservations r
JOIN payments p ON p."reservationId" = r.id
WHERE p.token IS NOT NULL
  AND (r.status = 'CANCELADA'
       OR (p."tokenStatus" NOT IN ('EXPIRADO', 'CANCELADO')
           AND p."tokenValidUntil" IS NOT NULL
           AND p."tokenValidUntil" < to_char(NOW(), 'YYYY-MM-DD')));
```

**Fuera de la base también necesito:**
- Credenciales de producción de Evertec y confirmación de que el comercio está habilitado.
- Monto mínimo aceptado por la pasarela y si el reverso se hace desde su panel o lo ejecutan ellos.
- Qué tarjeta propia se usa para el cobro de prueba y quién autoriza el gasto.
- Decisión de negocio para la categoría C y para la reserva que llegue sin tarjeta.
- Quién re-tokeniza en el mostrador y en qué horario, para fijar la hora del corte.
