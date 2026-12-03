# Simulacro de T0 sin credenciales de producción

Ensayo completo del corte de [`CORTE_PLACETOPAY_T0.md`](CORTE_PLACETOPAY_T0.md) que se puede
correr hoy, con lo que ya hay: **no escribe variables, no despliega y no gasta dinero**. Usa
los dos preflights existentes y la cuenta de sandbox de PlacetoPay.

Se corre antes de acordar la ventana: si algún paso se comporta distinto de lo que dice este
documento, la ventana se mueve, no se ajusta el documento.

Sirve para tres cosas: comprobar que toda la cadena de mando funciona antes de la ventana,
medir cuánto tarda de verdad, y ver con tus ojos los dos estados que el corte va a producir —
todo en verde con el checkout de sandbox, y el aborto cuando el host del checkout no es el
esperado— sin tocar `P2P_ENV`.

**Qué no prueba** (porque no hay credenciales de producción): que la firma del webhook de
producción cuadre, que la URL de notificación esté registrada en la cuenta de producción, ni
la tokenización y el cobro contra producción. Eso sigue siendo la ventana de T0.

---

## 0. Requisitos (2 min)

- `git`, `node` y `gh` con sesión: `gh auth status` → `Logged in to github.com`.
- Vercel CLI con sesión y el proyecto enlazado: `npx vercel whoami` (el repo ya trae `.vercel/`).
- `.env` local con `ADMIN_PASSWORD` y `DESKTOP_SYNC_TOKEN`. Se carga con `node --env-file=.env`,
  así el valor entra al proceso sin imprimirse ni aparecer en el historial del shell.
- La tarjeta de sandbox del runbook §4: `4111 1111 1111 1111`, `12/30`, CVV `123`.

Presupuesto: **unos 20 minutos** si se hace el paso del webhook, 10 si no.

---

## 1. Congelar el punto de partida (1 min)

```bash
git fetch origin --prune
git log --oneline -1 origin/main
gh pr list --state open --json number,title
```

**Esperado**: `main` al día y **cero PRs abiertos**.

**Aborta si**: hay un PR abierto que toque `src/` o `prisma/` (lo que se prueba no es lo que se
despliega) o el último despliegue de Production no corresponde a `origin/main` (lo dice el paso 2).

---

## 2. Inventario de variables del corte (1 min)

```bash
node scripts/preflight-env-produccion.mjs
```

**Esperado hoy** (todo en su sitio salvo una recomendada):

```
Variables del corte en Vercel · entorno production
(sólo nombres: ningún valor se lee ni se imprime)

  OK    DATABASE_URL           conexión de la app (con pool)
  …
  10/10 requeridas presentes · 2/3 recomendadas presentes

[aviso] Recomendadas sin definir: P2P_PAYMENT_METHODS

Todas las requeridas están definidas. Recuerda que esto es presencia:
que el valor sea el de producción (no el de certificación) se revisa en el panel.
```

Código de salida **0**. Sólo nombres: el script no lee valores.

**Aborta si**: sale con **1** (`Falta lo bloqueante: …`) o con **2** (`No se pudo consultar
Vercel…`). Un 2 no es que falte nada: es que no hay con qué mirar, y sin eso el resto del
ensayo no vale.

---

## 3. Ensayo del humo *tal como quedará después del corte* (3 min)

Este es el paso que demuestra el punto de aborto: se corre el humo con la configuración de
producción **cuando todavía no lo es**, y tiene que negarse.

```bash
node --env-file=.env scripts/preflight-certificacion.mjs \
  --entorno prod \
  --base https://www.dinamorentacar.co \
  --expected-sha "$(git rev-parse origin/main)"
```

**Esperado hoy** — ocho líneas verdes, dos omitidas y **un rojo, el correcto**:

```
SHA desplegado                VERDE    <sha> = esperado
Home responde                 VERDE    GET / → 200
Webhook exige firma           VERDE    401 con firma inválida (ruta pública y P2P_TRAN_KEY presente)
Notificación entrante         OMITIDO  … (o VERDE si hay una notificación de las últimas 24 h)
Login admin                   VERDE    200 + cookie dinamo_admin_session
Reserva desechable            VERDE    DIN-2026-… (…)
Checkout en producción        ROJO     processUrl en checkout-test.placetopay.com — P2P_ENV sigue en test
Sin aviso de pruebas          OMITIDO  el host del processUrl (checkout-test…) no es checkout.placetopay.com
Cancelación                   VERDE    DIN-2026-… quedó CANCELADA
```

Código de salida **1** (hay rojos). Ese rojo es la prueba: el preflight no deja dar por bueno
un corte que no se ha hecho.

**Aborta si**:

- **`Checkout en producción` sale VERDE**: producción ya está en `P2P_ENV=prod`. No es un
  simulacro, es que el corte ocurrió (o alguien cambió la variable). Para y averigua antes de
  seguir; el resto del ensayo ya no significa nada.
- **`SHA desplegado` sale ROJO**: lo desplegado no es `origin/main`; redespliega o espera.
- **`Login admin` sale 503 o ROJO**: `ADMIN_PASSWORD`/`ADMIN_SECRET` no están donde crees.
- **`Webhook exige firma` sale 500**: falta `P2P_TRAN_KEY` en el despliegue.

Coste: 1 reserva desechable (se cancela sola) y 1 sesión de pago de sandbox. Consume 1 de las
15 reservas/10 min, 1 de las 8 sesiones/10 min y 1 de los 5 logins/15 min por IP.

---

## 4. Humo con la configuración de hoy, como control positivo (3 min)

```bash
node --env-file=.env scripts/preflight-certificacion.mjs \
  --base https://www.dinamorentacar.co \
  --expected-sha "$(git rev-parse origin/main)"
```

**Esperado**: **0 en rojo**, 7 u 8 en verde y 1 o 2 omitidas, salida **2**. Las omitidas son
las de siempre: `Aviso de pruebas en checkout` (lo pinta la SPA, no viaja en el HTML) y
`Notificación entrante` cuando no hay webhook de Evertec dentro del límite de 24 h entre las
10 notificaciones que pide a `SyncLog` (`/api/sync?recent=10&solo=webhook`) —con la línea del
paso 5 presente son 8 verdes y 1 omitida—.

Ojo con el código: **2 no es un fallo**, es «sin rojos pero incompleto»; el ensayo es correcto
con 2. Un **0** aquí significaría que las omitidas también se resolvieron.

**Aborta si**: hay **cualquier rojo**. Aquí no hay rojos legítimos: este es el estado que
funciona hoy y con el que se certificó.

---

## 5. Evidencia de webhook entrante, opcional (5 min)

Sólo si vas a hacer el ensayo completo. Se provoca a mano, como en el runbook §4 («Notificación
entrante real»):

1. Reserva nueva por la web con datos de prueba y fechas lejanas.
2. Pagar en el checkout de sandbox con `4111 1111 1111 1111`, `12/30`, `123`.
3. Esperar **medio minuto** y volver a correr el paso 4.
4. `Notificación entrante` pasa a **VERDE** con la línea `[Webhook Evertec]` y su `requestId`.
5. Cancelar esa reserva desde el panel.

**Aborta si**: en 2 minutos no aparece ninguna línea `[Webhook Evertec]`. Sin notificación
entrante no se llega a T0: pide reenvío al analista (runbook §4, «Si no llega»).

---

## 6. Ensayo en seco de la ventana del corte (3 min, sin ejecutar nada)

Sólo lectura, para que el día del corte las manos ya sepan el camino:

```bash
# Qué migraciones ve la base de producción (lectura).
npx prisma migrate status
```

**Esperado**: `12 migrations found in prisma/migrations` y `Database schema is up to date!`,
salida **0**.

No se usa `vercel env ls` para esto: imprime la columna del valor y no hace falta, porque el
paso 2 ya dice qué falta **sin leer ningún valor**.

**No se ejecuta en el simulacro** (se lee en voz alta y se anota): los tres
`vercel env add … --force --sensitive` de T0 §3.4, el redeploy de T0 §3.6 y el cobro mínimo.
Tampoco se rota nada: `ADMIN_PASSWORD`, `ADMIN_SECRET`, `PII_KEY` y `DESKTOP_SYNC_TOKEN` no se
tocan ese día.

Dos comprobaciones que no son comandos y hay que tener hechas **antes** de la ventana:

- La `P2P_TRAN_KEY` de **sandbox** copiada en el gestor de secretos: es la única de las tres
  que Vercel no devuelve, y sin ella la reversa de T0 §7 no es ejecutable.
- La URL `https://www.dinamorentacar.co/api/webhooks/placetopay` registrada en la cuenta de
  **producción** de PlacetoPay (lo confirma el analista).

---

## Resumen: dónde se aborta

| Paso | Comando | Salida esperada | Aborta si |
|---|---|---|---|
| 1 | `gh pr list --state open` | lista vacía | hay PRs abiertos que tocan `src/` o `prisma/` |
| 2 | `preflight-env-produccion.mjs` | `10/10`, exit **0** | exit **1** (falta requerida) o **2** (sin Vercel) |
| 3 | `preflight-certificacion … --entorno prod` | exit **1**, rojo en `Checkout en producción` | ese chequeo sale **VERDE** (ya es producción) o el SHA es rojo |
| 4 | `preflight-certificacion …` (test) | **8 verdes, 0 rojos**, exit **2** | cualquier rojo |
| 5 | webhook en `/api/sync` | línea `[Webhook Evertec]` en ≤ 30 s | nada en 2 min |
| 6 | `prisma migrate status` | `12 migrations`, esquema al día | falta una migración o no conecta |


**Regla de oro del simulacro**: si algo sale distinto de lo esperado, no se «arregla» bajando el
listón; se para, se entiende y se vuelve a empezar. Un ensayo que se pasa a la fuerza no dice
nada del corte real.

---

## Limpieza

El preflight cancela su propia reserva; si se corrió con `--keep`, hay que cancelarla a mano
desde el panel (`DELETE /api/reservations/:id` → `CANCELADA`). La reserva del paso 5 se cancela
también a mano. No queda nada vivo si los pasos terminan en verde: las únicas huellas son
reservas `CANCELADA` y pagos de sandbox, que es la evidencia que se quiere tener.

---

## Tiempos medidos

| Paso | Tiempo real |
|---|---|
| 1. Punto de partida | < 5 s |
| 2. Inventario de variables | ~3 s (consulta a Vercel) |
| 3. Humo en modo `prod` | ~11 s (incluye reserva, sesión y checkout) |
| 4. Humo en modo `test` | ~11 s |
| 5. Webhook entrante | ~30 s de espera tras el pago + 3 min de manos |
| 6. `prisma migrate status` | ~5 s |

Con los dos humos y la lectura, el ensayo completo cabe en una pausa de café; con el pago de
sandbox, en un cuarto de hora largo.
