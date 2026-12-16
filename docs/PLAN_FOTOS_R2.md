# Plan descartado: fotos del expediente fuera de Postgres (R2)

> **Estado: descartado. No ejecutado.** Decisión del 7-dic-2026: las tres fotos del expediente se
> quedan en PostgreSQL, cifradas en reposo y con purga automática a los 90 días. Se descarta el almacén de
> objetos porque añade un servicio, credenciales y una migración de datos con export y rollback, y
> —con URL firmada— cambia protección criptográfica por protección perimetral. Este documento se
> conserva como referencia de lo que se evaluó y de por qué no se hizo: no hay bucket ni credencial
> creados y nada de §0.1 se ha ejecutado.
>
> Los tres **prerrequisitos bloqueantes** de §0.1 quedan sin efecto. Las fases 0-7 **no se ejecutan**.
>
> Alcance: las tres fotos del expediente del conductor (`docPhotoUrl`, `licensePhotoUrl`,
> `signatureDataUrl`). No toca la foto de flota, que ya vive en `vehicle_photos` y se sirve por
> `/api/vehicles/<id>/imagen`.

---

## 0. Resumen

Hoy las tres fotos del expediente se guardan en `reservations` como data URLs de hasta 2 MB, cifradas
en reposo con AES-256-GCM. El cifrado resolvió el problema correcto (un `pg_dump` filtrado no enseña
cédulas), pero dejó dos consecuencias medidas: la columna crece un 33,3 % sobre un contenido que ya
llega a 2 MB por foto, y el feed del ERP tiene que descifrar y serializar hasta 6 MB por reserva. Una
página de `?pending=true` con 50 filas y tres fotos a tope ronda los 300 MB de JSON, muy por encima
del límite documentado de 4,5 MB por respuesta de una función de Vercel.

El destino es el que ya se apuntó al cifrar: un almacén de objetos. La columna pasa a guardar una
referencia opaca `r2:<clave>` (≈40 bytes), la imagen vive en un bucket privado de Cloudflare R2 y el
feed entrega una **URL firmada de corta vida** en lugar del data URL (o la URL del proxy, si se elige
§2.3). El ERP descarga los bytes y los guarda en Firebird como hoy. La base deja de crecer con
imágenes y la respuesta del feed deja de depender del tamaño de las fotos.

---

## 0.1 Prerrequisitos bloqueantes

Ninguno de los tres existe hoy: no hay cliente S3/R2 instalado (`node_modules/@aws-sdk` no existe), no
hay variables de almacenamiento en ninguna parte del proyecto y `scripts/preflight-env-produccion.mjs`
no las contempla.

- [ ] **Bucket privado en Cloudflare R2** (propuesta: `dinamo-expedientes`), **sin** acceso público ni
      dominio `r2.dev` habilitado. Cifrado en reposo de Cloudflare activo (viene por defecto). Sin
      lifecycle que borre objetos: la purga la decide la aplicación (§7), no el bucket.
- [ ] **Token de API R2** (Access Key ID + Secret Access Key) con permiso **solo** sobre ese bucket.
      Se guarda en el gestor de secretos del comercio; nunca en el repositorio.
- [ ] **Variables en Vercel, Production y Preview** (§5). Se fijan como *Secret* y se verifican por
      nombre con `node scripts/preflight-env-produccion.mjs --environment production`.

No bloqueantes, pero necesarios antes de la Fase 5: export previo de las tres columnas (§9) y, si se
elige §2.2, la aprobación explícita de su contrapartida de seguridad.

---

## 1. Lo que hay hoy (verificado contra el árbol)

| Hecho | Evidencia |
|---|---|
| Las tres columnas son `TEXT` sin límite, así que cambiar su contenido no necesita migración de esquema | `prisma/schema.prisma:224-226`; la migración solo crea dos (`prisma/migrations/20261201120000_reservations_doc_photo_columns/migration.sql:9-10`): `signatureDataUrl` no tiene migración propia y llegó por otra vía |
| La escritura valida el data URL y guarda el string tal cual en la reserva | `src/routes/api/reservations/+server.ts:191-194` (validación), `:384-386` (escritura) |
| El tope real es 2 000 000 caracteres de data URL; existe decodificador a bytes con comprobación de firma | `src/lib/server/imageData.ts:25`, `:117`, `:160` |
| `?code=` pide a propósito las tres columnas | `src/routes/api/sync/+server.ts:93-95` (el `select` de la búsqueda por código) |
| `events` las pide igual, con `limit` por defecto 100 y máximo 500 | `src/routes/api/sync/events/+server.ts:22-23`, `:90-92` |
| `?pending=true` trae la fila entera con `include` (fotos incluidas), `limit` por defecto 50 | `src/routes/api/sync/+server.ts:125-149` (`limit` y `include`) |
| El panel **no** muestra el expediente: los listados omiten las tres columnas | `src/routes/api/admin/reservations/+server.ts:17`; `src/routes/admin/reservas/+page.server.ts:11` |
| Las fotos están dentro de la lista de PII y por eso se cifran al escribir | `src/lib/server/pii.ts:69-73`, `:94-104` (en `:103` se expanden), cifrado AES-256-GCM en `:223` |
| El backfill de fotos es una pasada propia, en lotes de 5 | `src/routes/api/admin/pii/cifrar/+server.ts:47` (`LOTE_IMAGENES`), `:98` (`PENDIENTE_IMAGENES`), `:193` (uso del lote) |
| Sin `PII_KEY` en producción el cifrado falla cerrado | `src/lib/server/pii.ts:159-171` (`claves()`) |
| La purga de 90 días está integrada en este árbol y pone las columnas a `NULL` | `src/lib/server/purgaFotos.ts`, `src/routes/api/cron/purgar-fotos/+server.ts`, `vercel.json` (`0 6 * * *`) |
| La CSP de la app declara `img-src`; hoy no incluye ningún host de almacenamiento | `vite.config.ts:40` |
| Las variables del corte se comprueban por nombre y no hay ninguna de almacenamiento | `scripts/preflight-env-produccion.mjs:29-40`, `:43-47` |

Nota de árbol: el cifrado de las fotos (PR 3) **ya está en `main`**: las tres columnas entran en
`CAMPOS_PII_RESERVA` a través de `CAMPOS_IMAGENES_RESERVA` (`src/lib/server/pii.ts`). Este plan **no
las retira**: las fotos siguen en esa lista para que un data URL escrito durante la transición se cifre
igual; lo que cambia es que un valor `r2:` se salta al cifrar (Fase 2). La pasada de imágenes del backfill se retira solo
cuando ya no queda ninguna fila sin migrar (Fase 5).

---

## 2. Decisión de diseño

### 2.1 `r2:<clave>` en las tres columnas existentes

Se reutilizan `docPhotoUrl`, `licensePhotoUrl` y `signatureDataUrl`, **sin columnas nuevas y sin
migración de esquema**:

```text
docPhotoUrl      = "r2:reservas/<uuid>/doc"
licensePhotoUrl  = "r2:reservas/<uuid>/licencia"
signatureDataUrl = "r2:reservas/<uuid>/firma"
```

- La clave se genera antes de crear la fila (`crypto.randomUUID()`), así que no depende del `id` de la
  reserva y no hay que subir objetos dentro de la transacción.
- Los nombres de campo del JSON de sync **no cambian**: el ERP sigue leyendo `docPhotoUrl`, y el
  cambio es de *formato del valor*, no de contrato estructural.
- Las filas antiguas (`data:`) y las de la migración (`enc:v1:`) se siguen leyendo con el mismo
  resolvedor, de modo que despliegue y backfill no tienen que ser atómicos.

### 2.2 Contrapartida de seguridad (explícita)

Hoy los bytes van cifrados con AES-256-GCM y la clave no sale del servidor: un bucket o un backup
filtrado no permite ver una cédula. **Con URL firmada eso deja de ser cierto.** El ERP no tiene
`PII_KEY` y no puede descifrar, así que lo que se firma y se sirve son los bytes de la imagen **en
claro**. La protección pasa de criptográfica a perimetral:

- bucket privado, sin dominio público ni `r2.dev`, sin listado de objetos;
- claves con UUID aleatorio (no adivinables, no correlacionables por código de reserva);
- URL firmada con TTL de 300 s (5 minutos) y sin permiso de escritura;
- HTTPS en tránsito y cifrado en reposo de Cloudflare;
- la URL firmada es una credencial: **no se registra en logs, ni en Firebird, ni en `SyncLog`**.

Riesgo aceptado que hay que firmar antes de escribir la primera referencia (Fase 4): **quien obtenga
una URL firmada vigente, o acceso de lectura al bucket, obtiene la imagen**. Es un cambio real respecto de hoy, no un detalle de
implementación. Si no se acepta, la alternativa es §2.3. **Recomendación: implementar §2.3 y no §2.2**
mientras no haya una aceptación escrita del riesgo; §2.2 solo se justifica si se prefiere que el
tráfico de las fotos no pase por Vercel.

### 2.3 Variante B: proxy autenticado con descifrado

Mismo formato de columna y mismas fases, salvo la entrega: **no se firma nada**. El objeto se guarda
cifrado (se reutiliza `cifrar()` de `src/lib/server/pii.ts`) y el ERP descarga por
`GET /api/sync/foto/<reservaId>/<campo>` con `x-sync-token: <DESKTOP_SYNC_TOKEN>`, que descifra en
servidor y devuelve los bytes con su `Content-Type`.

- Conserva la propiedad «un bucket filtrado no se lee».
- Coste: el ERP tiene que mandar cabecera al descargar (hoy solo la manda al pedir el feed), y el
  tráfico de las fotos pasa por la función de Vercel en vez de ir directo a R2.
- Sin TTL ni refresco: la URL es estable y siempre exige token.
- `cifrar()` trabaja sobre texto: se cifra el data URL completo, no los bytes, así que el objeto pesa
  ~33 % más que la imagen. El proxy descifra, valida que el campo sea uno de los tres y extrae los
  bytes con su `Content-Type`.
- La ruta solo acepta los tres campos conocidos y una reserva existente: no es un proxy genérico del
  bucket.

La decisión entre §2.2 y §2.3 es del responsable del proyecto. No cambian el formato de columna ni
las fases, pero **sí cambian** §3.2 (no hay TTL), §3.3 (no hay 403 por caducidad), §5
(`R2_URL_TTL_SECONDS` sobra) y §8 (la URL la sirve la app, no R2).

### 2.4 Lo que este plan no hace

- No crea columnas nuevas ni migración de Prisma.
- No expone el bucket por HTTP público ni guarda claves en la URL.
- No pinta las fotos en el panel (hoy no se pintan; si algún día se hace, habrá que añadir el host a
  `img-src` en `vite.config.ts:40`).
- No toca la foto de flota (`vehicle_photos`).

---

## 3. Contrato nuevo del feed del ERP

El ERP está en `D:\dinamo_rent_tr` (otro repositorio, fuera de este workspace). El cambio de valor
obliga a tocarlo; el contrato se documenta en `docs/RUNBOOK_FASE_A_SYNC_ERP.md` (hoy describe las
fotos como data URLs en `:220` y `:231`).

### 3.1 Por endpoint

| Endpoint | Hoy | Después |
|---|---|---|
| `GET /api/sync?code=<código>` | `docPhotoUrl`/`licensePhotoUrl`/`signatureDataUrl` con el data URL (o `null`) | Misma forma, pero el valor es una URL `https://…` (firmada en §2.2, del proxy en §2.3), o `null` si no hay foto. Se añade `fotosExpiranEn` (ISO-8601) **en la raíz de la respuesta**, común a las tres |
| `GET /api/sync/events` | Igual, por cada reserva de la página (hasta 500) | Igual, por cada reserva: las tres claves con URL https o `null`; `fotosExpiranEn` en la raíz, común a la página |
| `GET /api/sync?pending=true` | `include` de la fila entera: el data URL viaja dentro del objeto | Mismas tres claves con URL https o `null`; el resto del objeto no cambia y `fotosExpiranEn` va en la raíz |

Los tres endpoints mantienen autenticación (`x-sync-token` o sesión admin) y no exponen la clave del
objeto: solo la URL de descarga.

**`pending` no omite las fotos (decisión cerrada):** omitirlas obligaría al ERP a pedir `?code=` por
cada reserva, algo que no está verificado y que rompería a los ERP que solo usan `pending`.

En `pending` no se sustituye el `include` por un `select`: Prisma permite `include` + `omit` (`omit`
es incompatible con `select`), así que se pide la fila con `include: { vehicle, payment, customer }`
y `omit: SIN_FOTOS_EXPEDIENTE`, y las tres columnas se traen en una segunda consulta por `id` para
firmarlas. Así el contrato conserva todos los campos actuales de `vehicle`, `payment` y `customer`
sin enumerarlos a mano. Durante la transición esa segunda consulta sigue cargando hasta 6 MB por
fila con fotos antiguas: es el mismo perfil de memoria que hoy, y desaparece al terminar el backfill.

### 3.2 TTL, refresco y comportamiento esperado (solo §2.2)

- **TTL 300 s** (configurable con `R2_URL_TTL_SECONDS`, entero entre 60 y 3600). Cinco minutos
  cubren de sobra el intervalo entre recibir el feed y descargar las tres fotos.
- La URL caducada responde **403** desde R2. En §2.3 no hay caducidad: un 401/403 significa token
  ausente o inválido. El ERP no debe reintentar con la misma URL: pide
  `GET /api/sync?code=<código>` y usa las nuevas.
- Todas las URLs de una misma respuesta se firman con el mismo instante de caducidad;
  `fotosExpiranEn` se calcula una vez por respuesta.
- **No se guarda la URL** en Firebird; se guardan los bytes descargados, como hoy.
- **No se registra la URL** en logs: la firma es la credencial.
- El ERP debe tolerar los dos formatos durante la transición (`data:` → decodificar como hoy;
  `https://` → descargar) para que el despliegue del feed no dependa de un release simultáneo del
  escritorio.

### 3.3 Cambio concreto en el ERP (fuera de este repositorio)

1. Donde hoy hace `if (valor.startsWith('data:'))` → decodificar base64, añadir la rama `https:` →
   `GET` con timeout y comprobar `Content-Type` `image/*`.
2. Propagar el error de descarga como fallo de importación de esa reserva (hoy el data URL nunca
   falla).
3. En §2.2, releer `?code=` cuando una descarga devuelva 403 por caducidad. En §2.3 no hay
   caducidad: un 401/403 es un fallo de token y no se arregla releyendo el feed.
4. No persistir ni loguear la URL.

---

## 4. Fases

### Fase 0 — Prerrequisitos

Bucket, token y variables de §0.1. Añadir las cuatro variables bloqueantes a
`scripts/preflight-env-produccion.mjs:29-47` (requeridas si el corte ya depende de ellas;
recomendadas mientras el destino siga siendo opcional), más `R2_URL_TTL_SECONDS` solo si se aprueba
§2.2.

**Salida:** `preflight-env-produccion.mjs` las ve presentes en Production y Preview; una prueba manual
(`PutObject` + `GET` + `DeleteObject`, y `presign` solo en §2.2) contra el bucket funciona.

### Fase 1 — Módulo `src/lib/server/fotoR2.ts` (sin cablear)

- `esReferenciaR2(valor)`, `claveDeReferencia(valor)`, `referenciaR2(clave)`.
- `subirFoto(bytes, contentType, campo)` → clave `reservas/<randomUUID()>/<campo>`; `PutObject` con
  `ContentType`, `CacheControl: private, max-age=300`. En §2.3 reconstruye el data URL y lo cifra
  antes de subirlo; en §2.2 sube los bytes tal cual.
- `urlFirmada(clave)` → `getSignedUrl(GetObjectCommand, { expiresIn: TTL })` (solo §2.2).
- `urlProxy(reservaId, campo)` → `/api/sync/foto/<id>/<campo>` (solo §2.3).
- `borrarFotos(claves)` → `DeleteObjects` en lotes (máximo 1000 por llamada).
- `resolverFoto(valor)` → `data:` tal cual (legado), `r2:` firma en §2.2 o devuelve la URL del proxy
  en §2.3, `enc:v1:` descifra con `descifrar()` y devuelve data URL, vacío/`null` → `null`. Es la
  pieza que permite convivencia y rollback.
- Configuración **fail closed en producción**: sin las cuatro variables bloqueantes lanza; en
  desarrollo puede lanzar también, porque sin bucket no hay nada que probar.

Dependencias: `@aws-sdk/client-s3` (endpoint `https://<R2_ACCOUNT_ID>.r2.cloudflarestorage.com`,
`region: "auto"`), más `@aws-sdk/s3-request-presigner` **solo si se aprueba §2.2**. Se descarta
`aws4fetch`: obliga a construir a mano el XML de `DeleteObjects` y la firma, y el tamaño del bundle
no es limitante (el límite es 250 MB). **Decisión cerrada**, no queda para la aprobación.

**Salida:** tests unitarios del módulo con cliente falso; nada del producto lo importa todavía.

### Fase 2 — Dejar de cifrar las referencias (las fotos siguen siendo PII)

**No se quitan las fotos de `CAMPOS_PII_RESERVA`.** Mientras la escritura a R2 no esté desplegada
(Fase 4), `/api/reservations` sigue guardando data URLs, y si las fotos salieran de la lista se
guardarían **en claro** entre esta fase y la siguiente. Se quedan, y `cifrarCampos` de
`src/lib/server/pii.ts` (`:281`) salta los valores que empiezan por `r2:`; el prefijo se comprueba
en línea para no importar `fotoR2.ts` y crear un ciclo con `descifrar()`.

- `src/routes/api/admin/pii/cifrar/+server.ts`: **mantener** la pasada de imágenes (`LOTE_IMAGENES`
  en `:47`, `CAMPOS_IMAGENES_RESERVA` en `:6`) y añadir a `PENDIENTE_IMAGENES` (`:98`) la exclusión de
  `r2:`, además de la de `enc:v1:`. Sin ese filtro, cada referencia `r2:` seguiría contando como
  pendiente para siempre y el barrido no convergería.
- Mantener `SIN_FOTOS_EXPEDIENTE` y sus `omit` (`src/lib/server/pii.ts:80-84`): con referencias ya no
  ahorran megabytes, pero no estorban y evitan tocar seis rutas.
- La pasada de imágenes **no se retira** hasta que el backfill de la Fase 5 deje `restantes: 0`; es
  la que cifra las filas antiguas que todavía están en `data:`.

**Salida:** `tests/pii.test.ts` exige que un data URL **sí** se cifre y que un `r2:` **no**; el
backfill de texto sigue verde y el de imágenes sigue encontrando solo filas `data:`.

### Fase 3 — Lectura tolerante en el feed (se despliega **antes** de escribir referencias)

El orden importa: en cuanto exista una fila `r2:`, el feed tiene que saber resolverla. Por eso esta
fase va antes de la Fase 4 y no después.

- `api/sync?code=`: pasar las tres columnas por `resolverFoto` y añadir `fotosExpiranEn` en la raíz.
- `api/sync/events`: mismo mapeo por fila (tres URLs por reserva: presign local en §2.2, ruta del
  proxy en §2.3) y `fotosExpiranEn` en la raíz.
- `api/sync?pending=true`: `include` + `omit: SIN_FOTOS_EXPEDIENTE` y segunda consulta por `id` para
  las tres columnas (§3.1). No se enumeran a mano `vehicle`, `payment` ni `customer`.
- **Transición:** con filas `data:` o `enc:v1:`, la segunda consulta sigue cargando hasta 6 MB por
  fila. Es el perfil de memoria que ya tiene hoy el feed; no empeora, pero tampoco se arregla hasta
  que la Fase 5 termine. Si el ERP pide páginas grandes durante la ventana, se baja `limit`.

**Salida:** con filas `data:`, `enc:v1:` y `r2:` conviviendo, los tres endpoints responden y ninguno
devuelve un data URL cuando la fila ya está migrada.

### Fase 4 — Escritura a R2

- `src/routes/api/reservations/+server.ts`: tras `validarImagenDataUrl` (`:191-194`), decodificar con
  `decodificarImagenDataUrl(valor, 2_000_000, campo)` (`src/lib/server/imageData.ts:117`) y subir las
  tres. En `:384-386` escribir `referenciaR2(clave)`.
- Si una subida falla → **502** y no se crea la reserva (la firma es parte del contrato). Las claves
  que sí se hayan subido se borran best-effort antes de responder; si el borrado también falla, se
  registra la clave (no el contenido) para limpiarla a mano. No basta con limpiar solo el fallo de la
  transacción.
- Si falla la transacción después de subir → `borrarFotos` best-effort de las tres claves.
- El navegador no cambia: `bookingStore` sigue mandando data URLs.

**Salida:** test de la ruta con cliente R2 falso: tres `PutObject`, tres `r2:` en la fila creada, 502
sin fila cuando la subida falla (y cero objetos huérfanos), borrado best-effort cuando falla la
transacción.

### Fase 5 — Backfill con dry-run

- Endpoint `POST /api/admin/pii/migrar-fotos-r2?lote=5&dryRun=true` (admin), espejo de
  `src/routes/api/admin/pii/cifrar/+server.ts`: lee con `dbSinPii` (como el barrido PII) para
  distinguir `data:` de `enc:v1:` sin que la extensión los transforme; por cada reserva con valor no
  vacío y distinto de `r2:`, resuelve a bytes, sube y actualiza. Contadores
  `procesadas/escritas/huerfanas/restantes`, idempotente, lotes de 5 por memoria.
- Script `scripts/migrar-fotos-r2.mjs` (§6), dry-run por defecto, con el mismo patrón que
  `scripts/migrar-fotos-flota.mjs:7-9` y `:34`.

**Salida:** en Preview, `restantes: 0`, cero valores `data:`/`enc:v1:` en las tres columnas y el feed
sirviendo URLs firmadas que descargan la imagen correcta. Solo entonces se retira la pasada de
imágenes del backfill (Fase 2) y `tests/pii.backfill.test.ts` se queda con el barrido de texto.

### Fase 6 — Purga de 90 días sobre R2

La purga llega a `main` con el PR #125 (rama `feat/pr2-purga`), que añade el corte
`COALESCE(returnedAt, returnDate)`. La columna ya estaba en `main`
(`prisma/migrations/20261206120000_reservation_returned_at`), pero `origin/main` todavía corta solo por
`returnDate`. Hoy `purgarFotosLote` (`src/lib/server/purgaFotos.ts`) usa ese mismo `where` para contar,
leer el lote y escribir:

- Leer las referencias del lote, `borrarFotos` y **solo si R2 confirma el borrado** poner las columnas
  a `NULL` (la escritura actual es el `updateMany` de `purgarFotosLote`, que repite el `where`).
- Si el borrado falla, la fila no se purga y se reintenta en la pasada siguiente. Nunca `NULL` con el
  objeto vivo: sería PII huérfana e invisible para la aplicación.
- Las filas con `data:` o `enc:v1:` (no migradas) se purgan como hoy, sin llamar a R2.
- **Automatización:** la variante PostgreSQL ya corre a diario en `/api/cron/purgar-fotos`; la
  variante R2 conservaría ese mismo cron y ese mismo corte, cambiando solo el orden
  borrar-objeto/anular-columna.

**Salida:** `tests/purga.fotos.test.ts` cubre los dos caminos y el fallo de R2.

### Fase 7 — Documentación

- `docs/RUNBOOK_FASE_A_SYNC_ERP.md:220` y `:231` (contrato de fotos).
- `docs/HANDOFF_CERTIFICACION_Y_ESTADO.md:197` (descripción de `Reservation`).
- `scripts/preflight-env-produccion.mjs` (las variables de §5).
- Este documento queda como referencia de lo evaluado; **no se marca como ejecutado** porque la decisión fue no hacerlo (§12).

---

## 5. Variables de entorno nuevas

| Variable | Para | Production | Preview | Formato |
|---|---|---|---|---|
| `R2_ACCOUNT_ID` | construir el endpoint S3 de la cuenta | sí | sí | 32 hex |
| `R2_ACCESS_KEY_ID` | autenticar el cliente S3 | sí | sí | token del panel R2 |
| `R2_SECRET_ACCESS_KEY` | autenticar el cliente S3 | sí | sí | secreto del panel R2 |
| `R2_BUCKET` | nombre del bucket privado | sí | sí | `dinamo-expedientes` (propuesta) |
| `R2_URL_TTL_SECONDS` | vida de la URL firmada (**solo §2.2**) | sí | sí | entero entre 60 y 3600, por defecto `300` |

- Se fijan como *Secret* en Vercel; los valores no se leen ni se imprimen desde este repositorio.
- `R2_ENDPOINT` no se declara: se deriva de `R2_ACCOUNT_ID` para no tener dos fuentes de verdad.
- No existe `.env.example` en el proyecto; la lista canónica es
  `scripts/preflight-env-produccion.mjs:29-47`, que hay que ampliar en la Fase 0.
- Las cuatro primeras son bloqueantes; `R2_URL_TTL_SECONDS` tiene valor por defecto, solo aplica a
  §2.2 y solo es necesaria si se quiere otro TTL.
- La configuración **fail closed** de la Fase 1 exige las cuatro primeras, no las cinco.

---

## 6. Contrato del script de migración

`scripts/migrar-fotos-r2.mjs`, con el patrón de `scripts/migrar-fotos-flota.mjs` (dry-run por defecto,
`--aplicar` para escribir) y el del barrido PII (lotes pequeños, contadores, idempotencia).

```bash
node scripts/migrar-fotos-r2.mjs                              # simulación: no escribe nada
node scripts/migrar-fotos-r2.mjs --aplicar                    # migra hasta que no queden pendientes
node scripts/migrar-fotos-r2.mjs --aplicar --lote=5          # tamaño de lote (por defecto 5)
node scripts/migrar-fotos-r2.mjs --revertir --aplicar         # vuelve a data URLs (rollback)
```

- **Dry-run por defecto.** Sin `--aplicar` no se sube ni se escribe nada: se cuentan las filas, se
  enseñan los primeros códigos de reserva y se sale. Es el modo con el que se revisa el volumen antes
  de tocar producción.
- **Idempotente.** Una fila con `r2:` se salta (`yaEnR2`); una con la columna vacía o `NULL` se salta
  (`vacias`); una con `data:` se sube; una con `enc:v1:` se descifra antes de subir. Repetir la
  migración tras un corte no duplica objetos ni reescribe filas.
- **Escritura condicional.** El `updateMany` repite el valor leído
  (`where: { id, docPhotoUrl: valorLeido }`). Si alguien cambió la foto entre la lectura y la
  escritura, no se pisa la nueva.
- **Huérfanos.** Si la subida funciona y la escritura en base falla, se intenta borrar el objeto
  recién subido. Si el borrado también falla, se cuenta en `huerfanas` y se imprime la clave (no el
  contenido) para poder limpiarla a mano. El script **no** termina en verde si hay huérfanos.
- **Contadores.** Salida JSON y resumen legible:
  `{ leidas, migradas, revertidas, yaEnR2, vacias, huerfanas, errores, restantes }`. `restantes` se
  calcula sobre lo realmente escrito, no sobre el tamaño del lote, para que un bucle `while` termine.
- **Códigos de salida.** `0` cuando no queda nada pendiente (o la simulación terminó sin errores);
  `1` si quedan pendientes o hubo errores; `2` si falta `DATABASE_URL` o alguna variable `R2_*`.
- **`--revertir`.** Solo para filas con `r2:`: descarga el objeto (y lo descifra primero en §2.3),
  reconstruye el data URL con su `Content-Type` y escribe el valor original. Es el rollback de datos (§9). Sin `--aplicar` solo
  cuenta las filas `r2:` y no descarga ni escribe nada.

El endpoint de administrador (`POST /api/admin/pii/migrar-fotos-r2`) expone lo mismo con `lote` y
`dryRun`, igual que `src/routes/api/admin/pii/cifrar/+server.ts:190-199`: es la vía para el barrido
desde el panel sin abrir una sesión de base.

---

## 7. Purga de 90 días

La regla no cambia: se borran las tres fotos **90 días después de la devolución**, en cualquier estado,
también `CANCELADA` (`src/lib/server/purgaFotos.ts`). El reloj es `COALESCE(returnedAt, returnDate)`:
la devolución real que reporta el ERP cuando existe y la fecha pactada cuando es nula.

Única excepción: **`EN_CURSO` sin devolución reportada no se purga**. El coche no ha vuelto, así que la
foto del documento es la única forma de saber quién lo tiene. En cuanto el ERP escribe `returnedAt`, el
reloj real manda y la fila se purga aunque el estado se quede atrás.

Esa excepción tiene tope: **a los 365 días de la fecha pactada se purga igual**, aunque siga `EN_CURSO`.
Es la red de seguridad contra una reserva que nunca se cierra en el ERP; sin ella, las fotos se
quedarían para siempre. El tope se deriva del mismo corte de 90 días (275 días más), así que una
corrida usa un solo reloj.

El tope no mira `returnedAt`: se cumple **aunque el campo traiga una fecha futura** (reloj del mostrador
adelantado o fila editada a mano), que antes no cumplía ninguna rama y dejaba las fotos para siempre.
Y manda aunque la devolución real sea reciente: si la fecha pactada fue hace más de un año, la foto se
va igual. Un año de retraso no es un alquiler normal y la retención no puede crecer sin límite.

Antes de borrar, avisa: desde **30 días antes del tope** el cron devuelve en `avisoTope` y
`muestraAviso` las reservas que **solo caen por el tope**, y deja una línea en el log. Son dos casos:
la `EN_CURSO` sin devolución reportada y la que tiene una devolución posterior al corte de 90 días,
incluida una **fecha futura** puesta por error (el tope la purga aunque el reloj real no venza).
Las que ya caen por los 90 días no se avisan: se purgan en esa misma corrida. El aviso no borra nada.
Le da al mostrador la última ventana para cerrar la reserva o corregir la fecha pactada o la
devolución en el ERP.

El aviso sale también por correo (`src/lib/server/avisosPurga.ts`, API HTTP de Resend): a
`AVISO_PURGA_EMAIL` (uno o varios separados por coma), desde `AVISO_PURGA_FROM` y con
`RESEND_API_KEY`. El texto lista **todas** las reservas afectadas, no la muestra de cinco de la
respuesta JSON. La respuesta del cron añade `avisoEnviado`. Si falta configuración, el proveedor
falla o la corrida es una simulación, no se manda nada y el cron sigue: la purga nunca depende del
correo.

Cada reserva se avisa **una sola vez**: antes de enviar, el cron reclama la fila escribiendo
`avisoTopeEn` de forma atómica, y `avisarTope` excluye las ya reclamadas o avisadas, así que la
corrida del día siguiente y otra corrida solapada no repiten el mismo correo. Si falta
configuración no se reclama nada; si el proveedor falla, el reclamo se suelta y se reintenta; si la corrida muere a mitad, la marca
vence a la hora, siempre antes de la corrida diaria siguiente, que reclama la fila y la avisa. La columna llega con la migración
`20261215000000_reservation_aviso_tope_en`, que se aplica **antes** de desplegar el código.

**Vigilante de tareas programadas:** las tres tareas `/api/cron/*` guardan su última ejecución en
`cron_ejecuciones` (`ultimaEn`, `ok`, `error`) y `GET /api/cron/vigilante` (`0 9 * * *`) avisa por
correo con la misma configuración de Resend si una falló, si lleva más de 26 h sin correr o si no
tiene registro. Migración `20261216000000_cron_ejecuciones`, previa al código. Cubierto por
`tests/cron.vigilante.test.ts` (alerta por fallo, atraso, borde de 26 h, sin registro, correo y
registro de ejecución) y `tests/vercel.crons.test.ts`.

Lo que cambia es el orden: primero se borran los objetos en R2 y después se anulan las columnas. Si el
borrado falla, la fila se queda como está y se reintenta. El script previsto para la Fase 6,
`scripts/purgar-fotos-expediente.mjs` (todavía no está en este árbol), conserva su contrato: simulación
por defecto y `--aplicar` para escribir.

---

## 8. Tests

| Fichero | Qué comprueba |
|---|---|
| `tests/fotoR2.test.ts` (nuevo) | parseo de `r2:`, `resolverFoto` con `data:`/`r2:`/`enc:v1:`/vacío, TTL del presign (§2.2), claves distintas por foto |
| `tests/reservations.r2.test.ts` (nuevo) | `POST /api/reservations` sube tres objetos y guarda `r2:`; fallo de subida → 502 sin fila y **cero huérfanos**; fallo de transacción → borrado best-effort |
| `tests/sync.fotos.r2.test.ts` (nuevo) | `?code=`, `events` y `pending` devuelven URLs firmadas (§2.2) o del proxy (§2.3); ninguna respuesta contiene `data:` ni `enc:v1:` para filas migradas; `null` sigue `null`; `fotosExpiranEn` en la raíz; `pending` conserva `vehicle`, `payment` y `customer` completos |
| `tests/migrar.fotos.r2.test.ts` (nuevo) | dry-run no escribe; idempotencia (`r2:` se salta); `enc:v1:` se descifra antes de subir; la escritura condicional no pisa una foto cambiada entre lectura y escritura; huérfano cuando falla la escritura; `--revertir` reconstruye el data URL |
| `tests/admin.pii.migrar.r2.test.ts` (nuevo) | el endpoint `migrar-fotos-r2` exige admin (401 sin sesión) y respeta `dryRun` y `lote` |
| `tests/sync.foto.proxy.test.ts` (solo §2.3) | 401 sin token; 404 para reserva o campo inexistente; 200 con los bytes descifrados y su `Content-Type` |
| `tests/pii.test.ts` | un data URL de foto **sí** se cifra (siguen en `CAMPOS_PII_RESERVA`); un `r2:` **no** |
| `tests/pii.fotos.cifrado.test.ts` | se conserva: «las fotos se cifran» sigue siendo cierto para `data:`; se añade que `r2:` no se toca |
| `tests/pii.backfill.test.ts` | la pasada de imágenes sigue; su pendiente excluye `enc:v1:` y `r2:` |
| `tests/purga.fotos.test.ts` | borra el objeto antes de anular la columna; R2 caído no purga la fila; una fila `data:` se purga sin llamar a R2 |
| `tests/reservations.images.test.ts` | sigue validando tipo y tamaño del data URL de entrada, ahora antes de subir |

Comando de cierre: `npm test`, `npm run test:postgres` (levanta un Postgres temporal y corre las suites que necesitan motor real, incluidas las de las fotos cifradas), `npx svelte-check --tsconfig ./tsconfig.json --threshold error` y
`npm run lint`, más una prueba manual contra el bucket real (subir, firmar, descargar, borrar) antes de
aplicar el backfill en producción.

---

## 9. Rollback

El código anterior a la Fase 3 (lectura tolerante) **no entiende** `r2:`: serviría la referencia como
si fuera un data URL y el ERP la trataría como imagen rota. Mientras no exista ninguna fila `r2:`
(antes de la Fase 4), volver atrás es un redeploy normal; después, el rollback no es solo un redeploy.

1. **Antes del backfill (obligatorio):** exportar las tres columnas tal cual están
   (`id` + los tres valores en bruto, cifrados o data URL, sin descifrar) a un fichero fuera del
   repositorio, cifrado con `age`/`gpg` y con checksum. Ese fichero es la restauración exacta. También
   vale un `pg_dump -t reservations` de la tabla, guardado igual.
2. **Durante el backfill:** parar el script (`Ctrl-C`). La Fase 3 ya está desplegada (por eso el
   backfill puede escribir referencias), así que no hay nada que desplegar: las filas migradas
   siguen sirviendo fotos. Reanudar es volver a lanzar el script; es idempotente.
3. **Después del backfill, para volver atrás:** `node scripts/migrar-fotos-r2.mjs --revertir
   --aplicar`, que descarga los objetos (y los descifra en §2.3) y reescribe los data URLs. Solo
   entonces se puede desplegar el código anterior.
4. **Verificación:** en las tres columnas, `count(*) where <columna> like 'r2:%'` debe dar 0 antes de
   declarar el rollback terminado. Los objetos de R2 se borran después, con el bucket ya sin
   referencias.

---

## 10. Riesgos

| Riesgo | Mitigación |
|---|---|
| Bucket mal configurado (público o con listado) | Se crea privado y se comprueba con un `GET` sin firma, que debe dar 403; el preflight de Fase 0 lo deja escrito |
| URL firmada filtrada en logs o en Firebird (solo §2.2) | El contrato prohíbe guardarla (§3.2); el ERP guarda bytes, no URLs |
| Backfill interrumpido a medias | Idempotente y tolerante en lectura; se reanuda donde quedó |
| Objeto huérfano tras un fallo de escritura | Borrado best-effort; si falla, se cuenta e imprime la clave y el script sale en `1` |
| Coste inesperado de R2 | Solo escritura y lectura del mostrador; R2 no cobra egreso; se revisa el panel tras la primera semana |
| Doble implementación con PR 3 | PR 3 ya está en `main` (cifrado en Postgres). R2 **no lo retira**: añade el salto de `r2:` al cifrado y convive con las filas `enc:v1:` hasta el backfill; los dos backfills no se lanzan en la misma ventana |
| CSP rota si algún día se pintan fotos en el panel | No se pintan hoy; si se hace, añadir el host a `img-src` en `vite.config.ts:40` |

---

## 11. Lo que no está comprobado

- Si ya existe un bucket en la cuenta de Cloudflare. El repositorio no lo dice y desde aquí no se
  consulta la cuenta.
- El código del ERP en `D:\dinamo_rent_tr`: la rama de descarga por URL no existe y habría que
  escribirla; cuánto cuesta está sin medir.
- La distribución real de tamaños de foto en producción. Los 2 MB son el tope de
  `src/lib/server/imageData.ts:25`, no una medición de la base.
- El límite de 4,5 MB por respuesta de Vercel es el documentado por la plataforma; aquí no se ha
  provocado una respuesta de ese tamaño contra el despliegue.
- Si algún ERP en producción sigue usando `?pending=true`: el runbook lo mantiene para los que no
  conocen `/api/sync/events`, pero no hay inventario de versiones desplegadas.

---

## 12. Decisión

**7-dic-2026 — R2 descartado.** Las fotos se quedan en PostgreSQL:

- **Cifrado en reposo:** las tres columnas siguen en `CAMPOS_PII_RESERVA` y se cifran con
  AES-256-GCM (`src/lib/server/pii.ts:223`). Un `pg_dump` o un backup filtrado no enseña una cédula
  sin `PII_KEY`.
- **Retención:** integrada en este árbol (`src/lib/server/purgaFotos.ts`) y automatizada por
  `GET /api/cron/purgar-fotos` (`vercel.json`, `0 6 * * *`), autorizado con `cronAuth`. Anula las tres
  fotos de las reservas con `COALESCE(returnedAt, returnDate)` anterior al corte de 90 días, por lotes
  (100 por defecto, 500 máximo) y con presupuesto de 25 s; lo que no cabe se retoma en la corrida siguiente. Corre **una vez
  cada 24 h** (06:00 UTC), la misma cadencia que Evertec exige para la sonda P2P, así que la retención
  efectiva es de 90 a 91 días: la fila se purga en la primera ejecución posterior al corte. Cubierta por
  `tests/purga.fotos.test.ts` (42 tests: borde, devolución real y fecha pactada, `EN_CURSO` sin devolución
  y su tope de 365 días con el borde exacto al milisegundo, aviso previo de 30 días por JSON, log y
  correo, contador de purgas por tope, idempotencia, fila que deja de cumplir entre lectura y escritura,
  firma sin cédula, recientes, lotes, orden por el reloj real `COALESCE(returnedAt, returnDate)` y el
  tope que manda aunque `returnedAt` traiga una fecha futura). El envío en sí lo cubre
  `tests/avisosPurga.test.ts` (9 tests, con un `fetch` de mentira: proveedor, varios destinatarios, lista
  completa de reservas, sin
  configuración, HTTP no ok y red caída).
- **Respuesta del cron:** contadores (`pendientesIniciales`, `procesadas`, `purgadas`, `purgadasPorTope`,
  `restantes`, `pasadas`, `completada`), el aviso previo (`avisoTope` y `muestraAviso`) y `muestra` con
  **hasta 5 códigos**. `purgadasPorTope` separa las fotos que solo cayó el tope de 365 días, y el cron
  deja una línea de aviso cuando no es cero. No devuelve la lista completa: el código
  de reserva es la credencial pública del comprobante y una corrida de 10.000 filas repartiría 10.000
  llaves en el JSON. Para diagnosticar bastan los contadores y unos pocos códigos.
- **Corte:** `returnedAt` (la devolución real que reporta el ERP en `POST /api/sync`) cuando existe, y
  `returnDate` (la devolución prevista) cuando es nulo. Es `COALESCE(returnedAt, returnDate)` en
  `wherePurgable` (`src/lib/server/purgaFotos.ts`): una devolución tardía cuenta desde su devolución
  real y una reserva sin devolución reportada o cancelada, desde su fecha pactada. Se salta `EN_CURSO`
  sin devolución hasta el tope: el coche sigue fuera y la foto es la identificación del conductor. A los
  365 días de la fecha pactada se purga igual, para no retenerla para siempre. El contrato del
  ERP no cambia: la purga solo escribe `NULL` en columnas que el feed ya pide.
- **Medición del expediente:** `tests/pii.fotos.cifrado.test.ts` mide una reserva con las tres fotos a
  2 MB: 6,00 MB en claro → 8,00 MB cifrados (+33,3 %). En esta máquina: 26 a 29 ms de cifrado y 58 a
  68 ms de ida y vuelta del feed; en CI (run 49063007994, `main` 68d5544): 22 ms y 46 ms.
  **Conclusión: aceptable**
  con el volumen del mostrador (una reserva con tres fotos por pasada). Si el feed llega a decenas de
  reservas con foto por lote, el JSON de 8 MB por reserva deja de ser aceptable y toca pasar a un
  almacén de objetos con URL firmada. No se ha probado contra el despliegue.
- **Sin cambios de contrato:** el ERP sigue recibiendo data URLs por el feed; no hay bucket, token
  nuevo, variables, backfill ni release del escritorio.

Lo que **no** resuelve esta decisión: el tamaño de las respuestas en lote. Con las tres fotos al tope,
`?code=` ya roza los 6 MB y una página de 50 de `?pending=true` los 300 MB, por encima de los 4,5 MB
de Vercel. Eso es independiente de dónde vivan los bytes y queda como trabajo aparte: sacar las fotos
de `events`/`pending` y servirlas por `?code=`, o bajar el tope por foto.

Los puntos de aprobación de R2 quedan sin efecto: no se aprueba §2.2/§2.3, no se crea bucket ni token,
no se fijan variables, no se toca el ERP y no hay export ni backfill.

Se reabre solo si se cumple alguno de estos: la ventana de 90 días supera ~1 GB en Neon, un `pg_dump`
o una restauración deja de caber en el presupuesto del corte, la retención legal pasa de 90 días, o
hace falta servir fotos fuera del ERP.
