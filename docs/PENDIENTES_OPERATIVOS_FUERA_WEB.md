# Pendientes operativos fuera de la web

- **Fecha:** 17-dic-2026.
- **Base revisada:** `main` web en `b5c2f84`, [`HANDOFF_CERTIFICACION_Y_ESTADO.md`](HANDOFF_CERTIFICACION_Y_ESTADO.md) (actualizado el 17-dic-2026), [`PLAN_CORTE_PRODUCCION.md`](PLAN_CORTE_PRODUCCION.md) §0.2 y [`CORTE_PLACETOPAY_T0.md`](CORTE_PLACETOPAY_T0.md) §8.
- **Alcance:** pasos que no se hacen desde este repositorio: el release del ERP, el cierre del backfill de PII en producción y la rotación de `DESKTOP_SYNC_TOKEN`. No incluye las credenciales productivas de PlacetoPay ni el registro de la URL de notificación en Evertec, que están en `PLAN_CORTE_PRODUCCION.md`.

---

## 1. Antes de empezar: el handoff se contradice sobre el backfill

El resumen del handoff (línea «Pendiente, y no está en el repo…», punto 2) dice que el backfill de PII «no se ejecutó». Pero el mismo handoff (§5.1, nota de datos personales) y `PLAN_CORTE_PRODUCCION.md` §0.2 dicen que **el backfill de texto se ejecutó completo el 2-dic-2026**: 10/10 clientes y 11/11 reservas escritas, `restantes` 0, `conflictos` 0, y una comprobación de solo lectura dio 0 campos en claro y 0 índices ciegos sin rellenar.

La explicación más probable es que el pendiente sea **la pasada de fotos del expediente**:

- El cifrado de `docPhotoUrl`, `licensePhotoUrl` y `signatureDataUrl` entró el **6-dic-2026** (PR 3: `94f7eb6`, `df827d3`, `f891bd4`), cuatro días después del backfill de texto.
- `POST /api/admin/pii/cifrar` tiene desde entonces una pasada propia de imágenes (`imagenes`, lotes de 5) para cifrar las fotos heredadas que estén como `data:`.
- No hay registro en la documentación de que esa pasada de imágenes se haya corrido en producción.
- El handoff dice que en Neon no hay reservas con foto de cédula ni de licencia (comprobado el 14-dic-2026), pero sí hay reservas con firma. Una firma anterior al 6-dic-2026 podría seguir en claro.

Conclusión práctica: **el backfill pendiente es comprobar y cerrar la pasada de imágenes** (y confirmar que el texto sigue en 0). No hay que repetir nada a ciegas: el endpoint es idempotente y se puede consultar con `dryRun`.

`PII_KEY` **no se rota**. Quedó congelada al terminar el backfill de texto; cambiarla deja ilegibles las filas ya cifradas.

---

## 2. Orden y dependencias

| Orden | Paso | Depende de | Bloquea a |
| --- | --- | --- | --- |
| 1 | Comprobar y cerrar el backfill de PII (texto y fotos) | Nada pendiente: código y `PII_KEY` ya están en `main` y en Vercel | Nada de los pasos 2 a 4. Se puede hacer en paralelo con el release del ERP |
| 2 | Publicar el release del ERP con la CSP corregida y la lectura de `[web_sync]` | El build del ERP en `D:\dinamo_rent_tr` | Paso 3 y paso 4 |
| 3 | Configurar `[web_sync]` en cada mostrador (URL y token vigente) | Paso 2 | Paso 4 |
| 4 | Rotar `DESKTOP_SYNC_TOKEN` en Vercel, redesplegar y actualizar cada mostrador | Pasos 2 y 3 completos en todos los mostradores | Cierra la deuda del token |

Resumen de bloqueos:

- **Backfill de PII** no bloquea al release del ERP ni a la rotación del token, y ninguno de esos pasos lo desbloquea. Hacerlo primero es lo más barato: solo requiere una sesión de administrador y quita una exposición de datos si queda alguna firma en claro.
- **La CSP del ERP** bloquea la sincronización real: con `connect-src` limitado a `'self'` e `ipc:`, el ERP no puede llamar a `https://www.dinamorentacar.co`.
- **El release del ERP** bloquea la rotación porque el ERP instalado hoy todavía no lee `[web_sync]` del `config.ini` ni `DINAMO_WEB_SYNC_TOKEN`. Si se rota antes, los mostradores quedan sin sincronización.
- **La rotación del token** es el último paso. La web acepta un único valor de `DESKTOP_SYNC_TOKEN` (`verifySyncToken` en `src/lib/server/adminAuth.ts`), sin doble token: hay que cambiar Vercel y los mostradores en la misma ventana.

---

## 3. Paso 1 — Comprobar y cerrar el backfill de PII en producción

**Qué es.** El endpoint `POST /api/admin/pii/cifrar` cifra los campos personales que sigan en claro y rellena sus índices ciegos. Solo acepta `POST`, exige sesión de administrador (cookie `dinamo_admin_session`) y devuelve contadores, nunca datos personales. Responde 401 sin sesión.

**1.1 Simulación (no escribe nada).**

```bash
curl -s -X POST \
  -H "Cookie: dinamo_admin_session=$ADMIN_COOKIE" \
  "https://www.dinamorentacar.co/api/admin/pii/cifrar?dryRun=true"
```

Leer en la respuesta:

- `clientes.pendientesAntes`
- `reservas.pendientesAntes`
- `imagenes.pendientesAntes`

**1.2 Ejecutar solo si algún contador es mayor que 0.**

```bash
curl -s -X POST \
  -H "Cookie: dinamo_admin_session=$ADMIN_COOKIE" \
  "https://www.dinamorentacar.co/api/admin/pii/cifrar?lote=500"
```

Repetir hasta que `clientes.restantes`, `reservas.restantes` e `imagenes.restantes` sean **0** en las tres secciones. Aunque se pida `lote=500`, la pasada de imágenes procesa como máximo 5 reservas por llamada (`LOTE_IMAGENES = 5`).

**Qué mirar además en la respuesta:**

- `conflictos` distinto de 0 significa dos clientes con el mismo documento y distinto id; el backfill no los fusiona. Hay que revisarlos y fusionarlos a mano.
- `imagenes.escritas` > 0 con `restantes` 0 es el caso normal si había firmas antiguas en claro.

**1.3 Comprobar que quedó cerrado.**

- Repetir el `dryRun`: `clientes.pendientesAntes`, `reservas.pendientesAntes` e `imagenes.pendientesAntes` deben dar **0**.
- Comprobación de solo lectura sobre `DIRECT_URL` (sin imprimir datos personales), según `PLAN_CORTE_PRODUCCION.md` §0.2:

```sql
SELECT count(*) FILTER (WHERE "docNumber" <> '' AND "docNumber" NOT LIKE 'enc:v1:%') AS clientes_en_claro,
       count(*) FILTER (WHERE "docNumber" <> '' AND "docNumberHash" IS NULL)      AS clientes_sin_hash
FROM customers;

SELECT count(*) FILTER (WHERE "customerEmail" <> '' AND "customerEmail" NOT LIKE 'enc:v1:%')       AS email_en_claro,
       count(*) FILTER (WHERE "customerEmail" <> '' AND "customerEmailHash" IS NULL)              AS email_sin_hash,
       count(*) FILTER (WHERE "customerIdNumber" <> '' AND "customerIdNumber" NOT LIKE 'enc:v1:%') AS doc_en_claro,
       count(*) FILTER (WHERE "customerIdNumber" <> '' AND "customerIdNumberHash" IS NULL)        AS doc_sin_hash
FROM reservations;

SELECT count(*) FILTER (WHERE "docPhotoUrl" <> '' AND "docPhotoUrl" NOT LIKE 'enc:v1:%')      AS doc_foto_en_claro,
       count(*) FILTER (WHERE "licensePhotoUrl" <> '' AND "licensePhotoUrl" NOT LIKE 'enc:v1:%') AS licencia_en_claro,
       count(*) FILTER (WHERE "signatureDataUrl" <> '' AND "signatureDataUrl" NOT LIKE 'enc:v1:%') AS firma_en_claro
FROM reservations;
```

Todos los contadores deben ser **0**. El filtro `<> ''` es necesario porque un cliente de mostrador sin cédula no tiene índice ciego y nunca lo tendrá.

- La tarea diaria `GET /api/cron/sync-feed-health` (con `Authorization: Bearer $CRON_SECRET`) devuelve también `padron` con `clientesSinIndice`, `reservasSinCorreo` y `reservasSinDocumento`; deben ser 0. Esa comprobación no mira las columnas de fotos; para esas vale el `dryRun` o el SQL de arriba.

**Riesgos a evitar:**

- No tocar `PII_KEY` en Vercel.
- No correr el backfill con `GET`: la ruta solo implementa `POST`.
- Si el endpoint responde 500, revisar los logs de Vercel; con `NODE_ENV=production` y `PII_KEY` ausente el cifrado falla cerrado.

---

## 4. Paso 2 — Release del ERP con la CSP corregida

**Qué es.** En el repositorio del ERP (`D:\dinamo_rent_tr`) hay que publicar el release que:

1. Corrige la CSP de la aplicación de escritorio: hoy `connect-src` solo permite `'self'` e `ipc:`, así que no deja llamar a `https://www.dinamorentacar.co`.
2. Incluye la Fase B de sincronización (PR #48 del ERP): lee la URL y el token de `[web_sync]` en `config.ini`, o de la variable `DINAMO_WEB_SYNC_TOKEN` si existe. El token ya no está hardcodeado.

Este documento no ejecuta nada en el repositorio del ERP. Los pasos de construcción y publicación son los de ese repositorio.

**Cómo se comprueba:**

1. Instalar el release en un mostrador de prueba (o en el primero) con el `config.ini` apuntando a `https://www.dinamorentacar.co` y el token vigente.
2. Abrir la aplicación y revisar la consola de desarrollo: no debe aparecer un error de CSP al llamar al dominio de la web.
3. Probar la sincronización con «Sincronizar ahora» o esperar al poller:
   - `GET /api/sync/events` debe responder **200**. Se puede comprobar a mano con el token vigente:
     ```bash
     curl -s -o /dev/null -w '%{http_code}\n' \
       -H "x-sync-token: $DESKTOP_SYNC_TOKEN" \
       "https://www.dinamorentacar.co/api/sync/events?since=0&limit=1"
     ```
     Debe dar `200`; sin cabecera debe dar `401`.
   - En los logs de Vercel aparece `[Auth] DESKTOP_SYNC_TOKEN usado en /api/sync/events` (la línea no imprime el token).
   - Una reserva creada en la web aparece en el ERP, y el ACK deja la reserva con `synced: true` y `desktopRef`.
4. Confirmar que el release no contiene el token viejo hardcodeado (`dinamo-desktop-sync-secret-2026` no debe existir en el código ni en el binario publicado).
5. Repetir la instalación en **todos** los mostradores antes de pasar al paso 4.

**Cuándo se considera cumplido:** todos los mostradores de producción tienen el release nuevo, sincronizan con el token vigente y no tienen errores de CSP ni 401.

---

## 5. Paso 3 — Configurar `[web_sync]` en cada mostrador

**Qué es.** Antes de rotar el token, cada mostrador debe leerlo de configuración, no del valor viejo incrustado. En cada equipo:

- En `config.ini`, sección `[web_sync]`: URL de la web y token vigente.
- O la variable de entorno `DINAMO_WEB_SYNC_TOKEN` con el token vigente.

**Cómo se comprueba:** tras reiniciar el ERP si hace falta, el mostrador sincroniza con el token vigente y no aparece ningún 401 en sus logs. El paso 2 ya lo comprueba; aquí se repite en cada equipo antes de tocar nada en Vercel.

**Por qué va antes de la rotación:** si un mostrador sigue leyendo el token viejo del código o de su configuración, al rotar en Vercel se queda sin sincronización hasta que alguien vaya a actualizarlo.

---

## 6. Paso 4 — Rotar `DESKTOP_SYNC_TOKEN`

**Qué es.** Cambiar el token del mostrador en Vercel y en todos los mostradores. La web acepta un solo token a la vez; no hay convivencia entre el viejo y el nuevo.

**Orden dentro de la ventana (elegir un horario de poco tráfico):**

1. Generar el token nuevo fuera del repositorio, por ejemplo con `openssl rand -hex 32`. No escribirlo en archivos versionados, en logs ni en el chat.
2. Cambiar `DESKTOP_SYNC_TOKEN` en Vercel (Production; Preview si se usa) como *Secret*. Usar el método que sobrescribe en el sitio (`vercel env add … --force --sensitive`, pasando el valor por entrada estándar) para no dejar el entorno sin variable.
3. **Redesplegar Production**: la variable se resuelve en cada build; el despliegue vigente no toma el valor nuevo hasta que se crea un build nuevo (así se documentó para `PII_KEY` en el handoff). Un push a `main` o un redeploy sirven.
4. En cada mostrador, actualizar el token en `config.ini` → `[web_sync]` o en `DINAMO_WEB_SYNC_TOKEN`, y reiniciar la aplicación si lo necesita.
5. No hace falta tocar `CRON_SECRET` ni las variables de PlacetoPay.

**Cómo se comprueba:**

- El token viejo deja de servir:
  ```bash
  curl -s -o /dev/null -w '%{http_code}\n' \
    -H "x-sync-token: $OLD_TOKEN" \
    "https://www.dinamorentacar.co/api/sync/events?since=0&limit=1"
  ```
  Debe dar **401**.
- El token nuevo sirve:
  ```bash
  curl -s -o /dev/null -w '%{http_code}\n' \
    -H "x-sync-token: $NEW_TOKEN" \
    "https://www.dinamorentacar.co/api/sync/events?since=0&limit=1"
  ```
  Debe dar **200**, y el JSON debe traer `nextSince` numérico.
- Sin cabecera sigue dando **401**.
- En cada mostrador, «Sincronizar ahora» funciona, no hay 401 en sus logs y las reservas nuevas de la web llegan al ERP.
- En los logs de Vercel se sigue viendo `[Auth] DESKTOP_SYNC_TOKEN usado en /api/sync/events`; no debe quedar ninguna llamada con 401.
- El token viejo se descarta en cualquier archivo o nota temporal.

**Riesgo de la ventana:** entre el redespliegue de Vercel y la actualización de cada mostrador, los mostradores que aún tengan el token viejo responden 401 y no sincronizan. No se pierden datos del feed (el cursor del ERP no avanza si falla la lectura), pero conviene hacerlo con poco tráfico y tener a mano el acceso a todos los equipos.

---

## 7. Lista de comprobación final

- [ ] Backfill: `dryRun` con `clientes`, `reservas` e `imagenes` en `pendientesAntes: 0`; `conflictos` en 0; SQL de solo lectura en 0.
- [ ] Backfill: `PII_KEY` sin tocar.
- [ ] ERP: release con CSP corregida instalado en todos los mostradores.
- [ ] ERP: cada mostrador lee URL y token de `[web_sync]` o `DINAMO_WEB_SYNC_TOKEN`; sin CSP rota ni 401.
- [ ] Token nuevo generado y guardado fuera del repositorio.
- [ ] `DESKTOP_SYNC_TOKEN` actualizado en Vercel y Production redesplegado.
- [ ] Token nuevo aplicado en todos los mostradores.
- [ ] Comprobado: token viejo → 401; token nuevo → 200; sin token → 401; todos los mostradores sincronizan.
- [ ] Token viejo descartado.

---

## 8. Pendiente relacionado que no bloquea nada de lo anterior

El punto 4 del handoff sigue abierto: medir la latencia del feed desde un mostrador con fotos reales del tamaño tope. No se puede hacer hasta que exista una reserva con documento o licencia (el 14-dic-2026 había 0 en Neon). No bloquea el backfill, el release del ERP ni la rotación del token, y ninguno de esos pasos lo desbloquea.
