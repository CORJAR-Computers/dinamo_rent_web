# Corte de PlacetoPay a producción — guion de T0

> **Estado: preparado, no ejecutado (2-dic-2026).** Nada de este documento se ha corrido: no se ha
> cambiado ninguna variable en Vercel ni se ha redesplegado. Es el anexo operativo de
> [`PLAN_CORTE_PRODUCCION.md`](PLAN_CORTE_PRODUCCION.md) §4 para el día del corte; el porqué de cada
> paso está allí y aquí solo va lo que se teclea.

- **Proyecto:** `dinamo-corjar/dinamo-rent-a-car` (team `Dinamo-Corjar`), entorno **Production**.
- **Dominio que atiende:** `https://www.dinamorentacar.co`.
- **Objetivo:** que la web deje de hablar con `checkout-test.placetopay.com` y hable con
  `checkout.placetopay.com` con las credenciales productivas.

---

## 1. Qué se toca y qué no

| Variable | Estado hoy | Acción en T0 |
|---|---|---|
| `P2P_ENV` | `test` (Config) | **Sobrescribir** con `prod` (pasa a Secret) |
| `P2P_LOGIN` | sandbox (Config) | **Sobrescribir** con el de producción (pasa a Secret) |
| `P2P_TRAN_KEY` | sandbox (Secret) | **Sobrescribir** con el de producción |
| `P2P_NOTIFICATION_URL` | presente | **No se toca**: el código no la lee |
| `P2P_RETURN_URL` | presente | **No se toca**: el `returnUrl` se arma con el origen de la petición |
| `ADMIN_PASSWORD` / `ADMIN_SECRET` | vigentes | **No se tocan** (no hace falta rotarlos: login verificado el 2-dic-2026) |

Nada de esto requiere cambios de código: `P2P_ENV` es obligatoria con `NODE_ENV=production`, un valor
desconocido falla cerrado y `P2P_LOGIN`/`P2P_TRAN_KEY` no tienen valor por defecto cuando el entorno es
`prod`.

**Fuera de alcance, a propósito:** Preview no se toca (comparte base y cobraría de verdad), y la URL de
notificación se registra en el panel de PlacetoPay de producción, no en Vercel:

```
https://www.dinamorentacar.co/api/webhooks/placetopay
```

---

## 2. Antes de tocar Vercel (T-1)

- [ ] Credenciales productivas de Evertec recibidas: `P2P_LOGIN` y `P2P_TRAN_KEY`, en un archivo (no en
      el chat, no en un issue, no en el repositorio).
- [ ] Confirmación de que la cuenta de comercio está **habilitada en producción** y cuál es el **monto
      mínimo** que acepta (se usa en el cobro de prueba, §5 del plan).
- [ ] URL de notificación registrada en el panel de **producción** de PlacetoPay.
- [ ] **Copia de la `P2P_TRAN_KEY` de sandbox** en el gestor de secretos del comercio: si el corte se
      aborta, revertir a `test` la necesita. Es la **única** de las tres que Vercel no devuelve
      (comprobado el 2-dic-2026 con `vercel env pull --environment=production`: salen ocho
      `[SENSITIVE]` de 11 bytes y `P2P_TRAN_KEY` es una de ellas). `P2P_ENV` y `P2P_LOGIN` sí se
      descargan con su valor real —4 y 32 bytes—, así que no hay que copiarlas antes: se recuperan de
      la propia CLI con el comando de más abajo. La llave se pide a Evertec o se toma del panel de
      PlacetoPay en modo sandbox. Sin esta copia, el plan de reversa de §6 del plan no es ejecutable.
- [ ] **Consumo de CU-horas de Neon comprobado y con margen** (§2.2): el plan Free corta a las 100
      CU-horas por proyecto y, al agotarlas, la base queda **suspendida hasta el 1.º del mes siguiente**
      —no se despierta con la siguiente consulta, a diferencia del apagado por inactividad—, así que el
      corte no puede caer ahí. Si no hay margen, se sube de plan **días antes**, no la misma mañana.
- [ ] Respaldo de Neon creado **el mismo día del corte** y **hora exacta de T0** anotada: la hora es la
      marca que separa un token de sandbox de uno de producción, porque `payments` no guarda el entorno.
      La ventana de restauración y el procedimiento están en §2.1.
- [ ] Ventana acordada, sin despliegues de código en las 24 h previas, y guion del mostrador listo.
- [ ] `node scripts/preflight-env-produccion.mjs` sin requeridas ausentes: las diez variables del corte
      por nombre (`DATABASE_URL`, `DIRECT_URL`, `PII_KEY`, `ADMIN_PASSWORD`, `ADMIN_SECRET`, `P2P_ENV`,
      `P2P_LOGIN`, `P2P_TRAN_KEY`, `P2P_RETURN_URL`, `P2P_NOTIFICATION_URL`), sin leer valores. Es la
      comprobación que sustituye a revisar el panel a ojo; avisa aparte de las recomendadas
      (`CRON_SECRET`, `DESKTOP_SYNC_TOKEN`, `P2P_PAYMENT_METHODS`).

Para recuperar los valores de sandbox que sí son legibles, sin imprimirlos:

```bash
TMP="$(mktemp -d)"
vercel env pull --environment=production "$TMP/env.production" --yes
awk -F= '/^P2P_(ENV|LOGIN)=/ { v=$0; sub(/^[^=]*=/,"",v); gsub(/"/,"",v); printf "%-12s %s bytes\n", $1, length(v) }' "$TMP/env.production"
rm -rf "$TMP"
```

Solo aparece cada nombre con el largo de su valor. Un `[SENSITIVE]` de 11 bytes significa que ese
Secret no se puede recuperar desde Vercel.

### 2.1 Respaldo de Neon: ventana y restauración comprobada (2-dic-2026)

El proyecto `dinamorent` (`curly-dawn-30991154`, rama `production` = `br-muddy-forest-acwvzvtr`) está
en el **plan Free**, así que la retención de historial es de **6 horas** y no hay forma de ampliarla sin
subir de plan (Launch = 7 días, Scale = 30 días). Tampoco hay respaldo lógico alternativo: `pg_dump`
no está instalado en esta máquina. El respaldo del corte es, por tanto, una **rama restaurada a un
punto en el tiempo**, y su alcance es de 6 horas.

La restauración se probó de punta a punta con una rama desechable:

1. Se creó una rama desde el 1-dic-2026 a las 22:40 (hora de Bogotá), cuando aún existía una reserva de
   prueba que después se borró.
2. En esa rama, `reservations` devolvió **12** filas con la última creada el 2-dic 03:37 UTC; en
   producción hay **11**. La rama trae, por tanto, una fila que ya no existe: restaura de verdad y no
   copia el estado actual.
3. Las tres ramas de prueba se borraron al terminar; el proyecto volvió a tener solo `production`.

Por consola: proyecto → **Branches** → **Create branch** → «Branch data and schema from a past point
in time» → fecha y hora → **Create**. Ojo: el selector de fecha de la consola puede quedarse en
«ahora» aunque se teclee otra hora (pasó en las dos primeras pruebas), así que hay que **comprobar el
punto restaurado** antes de fiarse:

```bash
curl -sS "https://console.neon.tech/api/v2/projects/curly-dawn-30991154/branches/<branch_id>" \
  -H "Authorization: Bearer $NEON_API_KEY" | grep -o '"parent_timestamp":"[^"]*"'
```

Por API el punto se fija explícitamente y no hay ambigüedad:

```bash
curl -sS -X POST "https://console.neon.tech/api/v2/projects/curly-dawn-30991154/branches" \
  -H "Authorization: Bearer $NEON_API_KEY" -H "Content-Type: application/json" \
  -d '{"branch":{"name":"respaldo-t0","parent_id":"br-muddy-forest-acwvzvtr","parent_timestamp":"<AAAA-MM-DDTHH:MM:SSZ>"},"endpoints":[{"type":"read_write"}]}'
```

La respuesta trae la `connection_uri` de la rama, que sirve para verificar el contenido sin tocar
producción (`SELECT count(*) FROM reservations`). Al terminar, borrar la rama:
`DELETE .../branches/<branch_id>`.

**Lo que esto significa para el plan de aborto:** el respaldo cubre un fallo detectado el mismo día del
corte, no uno descubierto al día siguiente. Si el corte se retrasa, la rama se crea **el mismo día**,
no antes, y conviene anotar también la hora exacta de T0 (lo pide el checklist de arriba).

**Decisión del 2-dic-2026: no se sube de plan antes del corte.** La ventana de 6 horas no hay que
ampliarla, porque lo que protege el corte es la **rama creada el día de T0**, no la capacidad de viajar
más atrás en el tiempo: una rama hija guarda el estado del momento en que se creó, no caduca
(*Settings → Branch expiration* = «Never expires», que es el valor por defecto) y sobrevive a la
ventana de historial. Ningún criterio de aborto de §6 del plan necesita mirar siete días atrás.

El costo de la alternativa, para que la decisión quede tomada con números: Launch es pago por uso
—**$0,106 por CU-hora**, $0,35 por GB-mes de datos y $0,20 por GB-mes de historial— y, con el consumo
medido (§2.2: del orden de 4 CU-horas cada día y medio, 33,3 MB de datos), sale del orden de **11 a 12
dólares al mes** con el ritmo de hoy (§2.2.1 desglosa los tres escenarios).

Se revisa solo por un motivo distinto del corte: el plan Free limita el cómputo a **100 CU-horas al mes
por proyecto** y, al agotarlas, **suspende la base hasta el mes siguiente** (las conexiones fallan con
`SQLSTATE 53000`, `pg_dump` incluido). Es un riesgo real —al 2-dic-2026 van **4,37 de 100** y el ritmo de
estos días incluye las pruebas—, así que el consumo se comprueba antes de T0 con el procedimiento de
§2.2. Si toca pagar, Launch conviene al complemento «Increase your limits» de 10 dólares al mes: sale
parecido o más barato y además deja la ventana de restauración en 7 días.

### 2.2 Consumo de CU-horas: comprobación previa y qué hacer si está cerca del tope

El plan Free da **100 CU-horas por proyecto y mes calendario**. Al llegar al tope, Neon **suspende los
cómputos de forma persistente** hasta el inicio del periodo siguiente: no se levantan con la siguiente
conexión, y las conexiones fallan con `SQLSTATE 53000` (`pg_dump` incluido). Solo se reanudan subiendo de
plan, que se hace en minutos pero no en segundos. Un corte que caiga ahí no es un corte abortado: es la
web sin base.

La consola **no muestra el consumo** en el plan Free: la tarjeta *Usage → View billing* del proyecto lleva
a la página del plan, donde salen los límites (100 hrs de cómputo) pero no lo gastado. El número se lee
de la API, con la misma clave de §2.1:

```bash
curl -sS "https://console.neon.tech/api/v2/projects/curly-dawn-30991154" \
  -H "Authorization: Bearer $NEON_API_KEY" \
| node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const p=JSON.parse(s).project;const t0=Date.parse(p.consumption_period_start);const t1=Date.parse(p.consumption_period_end);const el=(Date.now()-t0)/(t1-t0)*100;const cu=p.compute_time_seconds/3600;const dias=(Date.now()-t0)/864e5;const red=p.data_transfer_bytes/1024**3;console.log(`CU-horas ${cu.toFixed(2)} de 100 · red ${(red*1024).toFixed(2)} MiB de 5 GB (${(red/5*100).toFixed(2)} %) · periodo ${p.consumption_period_start.slice(0,10)} → ${p.consumption_period_end.slice(0,10)} (${el.toFixed(0)} % transcurrido) · ritmo ${(cu/dias).toFixed(1)} CU-horas/día → ~${(cu/dias*30).toFixed(0)} al mes`);})'
```

`compute_time_seconds` son CU-segundos ponderados por el tamaño del cómputo: entre 3600 y eso es lo que
descuenta del cupo. En el mismo JSON, `active_time_seconds` es tiempo de reloj con el cómputo despierto
(a 0,25 CU, 100 CU-horas equivalen a ~400 h activas, que es el ritmo normal de este proyecto). Las cifras
se refrescan cada 15 minutos y pueden tardar hasta una hora: no se comprueban justo después de una tanda
de pruebas.

En el mismo JSON viaja el **segundo techo**, que suspende el cómputo igual que las CU-horas:
**`data_transfer_bytes`**, la transferencia de red pública acumulada del periodo. En el plan Free son
**5 GB por proyecto y mes calendario** —el mismo periodo que el del cómputo—, y cuenta lo que **sale** de
la base hacia Vercel y hacia el ERP (resultados de consultas), no lo que entra. El comando de arriba ya
lo imprime junto al porcentaje del periodo transcurrido, que es lo que se compara: un 60 % de red con un
15 % del periodo recorrido es una fuga, aunque el número absoluto parezca pequeño. Los endpoints de
métricas de consumo (`/consumption_history/...`) **no responden en Free** —devuelven 403 «incluido en
Scale»—, así que este campo del proyecto es la única vía por API para leerlo. En Launch el límite pasa a
500 GB incluidos, así que solo importa mientras se siga en Free.

Lectura del 2-dic-2026, con el periodo recién empezado: **4,37 de 100**, 1,2 días transcurridos, ritmo de
3,7 CU-horas/día —inflado por las pruebas de tokenización y por las ramas con endpoint, así que el ritmo
en reposo es menor—. La proyección que imprime el comando sirve para ver la tendencia, no como sentencia:
lo que decide es el número consumido y el margen hasta el día del corte.

La red, en la misma lectura: **3,85 MiB de 5 GB (0,08 %)** con el **4 % del periodo** transcurrido, es
decir ~98 MiB al mes y un margen de más de 50 veces. Es el medidor que **no se mueve con el sondeo**
—lo que el poller gasta es cómputo, no bytes— sino con el tráfico: en esas mismas 29 h se consumieron
4,42 CU-horas, o sea ~1,4 CU-horas por cada MiB transferido. Por eso el cupo de cómputo es el que se
agota y la red solo sirve de aviso temprano de un bucle.

Si no hay `$NEON_API_KEY` a mano, la misma lectura se hace desde la consola con la sesión abierta: abrir
`console.neon.tech` en cualquier pestaña del proyecto, DevTools → Console y

```js
fetch("/api/v2/projects/curly-dawn-30991154", { credentials: "include" })
  .then(r => r.json()).then(({ project: p }) => {
    const t0 = Date.parse(p.consumption_period_start), t1 = Date.parse(p.consumption_period_end);
    const red = p.data_transfer_bytes / 1024 ** 3;
    console.log(`CU-horas ${(p.compute_time_seconds / 3600).toFixed(2)} · red ${red.toFixed(2)} GB`,
      `(${(red / 5 * 100).toFixed(2)} %) · ${((Date.now() - t0) / (t1 - t0) * 100).toFixed(0)} % del periodo`);
  })
```

**Umbrales:**

- **Menos de 40 CU-horas** y el corte es esta semana: margen de sobra, no se hace nada.
- **Entre 40 y 70**, o un ritmo que proyecte más de 100 antes de T0: se resuelve **antes** de T0.
- **Más de 70**: no se empieza el corte sin haber subido de plan.

La red se mide como porcentaje del cupo, contra el periodo de `consumption_period_start` →
`consumption_period_end`:

- **Menos del 50 %** (2,5 GB): no se hace nada.
- **Entre el 50 % y el 80 %** (2,5 a 4 GB): aviso; se busca qué está moviendo esa red antes de T0.
- **Más del 80 %** (4 GB): no se empieza el corte sin haber subido de plan, igual que con las CU-horas.

**Qué hacer si está cerca del tope, en este orden:**

1. **Bajar el consumo primero (gratis):** cerrar el editor SQL y toda pestaña o tarea que consulte la
   base en bucle —cualquier actividad reinicia los 5 minutos de *scale to zero*, y un sondeo la mantiene
   despierta 24/7—, no dejar ramas con endpoint abiertas (cada rama con cómputo descuenta del mismo cupo
   del proyecto) y hacer las pruebas en tandas cortas, borrando la rama al terminar. Si el alto es el
   medidor de red y no el de cómputo, el sondeo no es el culpable: hay un bucle, un reintento sin espera
   o una consulta que devuelve filas de más, y se corrige eso en vez de esperar al cambio de mes.
2. **Subir a Launch** (*Billing → Upgrade plan*): pago por uso (~$0,106/CU-hora; con el consumo medido,
   del orden de 11 a 12 USD al mes, §2.2.1), sin cambios de código ni de Vercel. Neon reanuda de inmediato el
   cómputo suspendido al salir del Free, y de paso la ventana de restauración pasa a 7 días (§2.1).
3. **O el complemento «Increase your limits»** (*Billing*, 10 USD/mes fijos): deja 250 CU-horas, 5 GB y
   25 GB de red, sin cambiar de plan ni la ventana de 6 h. Sirve si el problema es solo el cupo. **Pero
   ya no aparece en la página de precios del 4-nov-2026**, así que el camino con el que se cuenta es el
   paso 2.

Si aun así el punto §4.1 del humo falla con `500` y la base no responde, el sospechoso es este y no
PlacetoPay: se aborta el corte, se sube de plan y se reanuda cuando los cómputos estén arriba (§7).

### 2.2.1 Costo de Launch y procedimiento para el día que se agote el cupo

Precios de la página de Neon del 4-nov-2026: **$0,106 por CU-hora**, **$0,35 por GB-mes** de datos y
**$0,20 por GB-mes** de historial de *instant restore*. No hay cargo base ni mínimo mensual —se factura al
cierre del mes lo consumido—, las facturas por debajo de $0,50 no se cobran, y el plan aplica a la
**organización**, no al proyecto (aquí hay uno solo).

La base del cálculo es la lectura de §2.2: **15.899 CU-segundos en 29,12 h** (4,42 CU-horas) sobre
57.976 s de cómputo activo. De ahí salen los dos números que gobiernan la factura: tamaño medio de
**0,274 CU** y **52 % del tiempo despierto**. Ese 52 % no es casualidad —el sondeo del ERP corre en
horario de mostrador, así que la base duerme de noche—; si algún día pasa a 24 h, aplica el escenario 2.

| Escenario | Supuesto | CU-horas/mes | Cómputo | Total |
| --- | --- | --- | --- | --- |
| Ritmo actual | 52 % despierto a 0,274 CU | ~106 | $11,24 | **≈ $11,40** |
| Nunca duerme | sondeo 24/7: 744 h × 0,274 CU | ~204 | $21,61 | **≈ $22** |
| Sondeo cada 15 min | duerme entre sondeos: ~248 h × 0,25 CU | ~62 | $6,57 | **≈ $7** |

Los totales suman el almacenamiento (33 MB ≈ $0,01) y el historial de 7 días (≈ $0,15); la transferencia
de red no cuesta, porque Launch incluye 500 GB. Son **techos de cálculo**, no promesas: en Launch el
autoscaling llega a 16 CU, así que un pico sostenido sube la factura por encima de esos 0,274 CU medios,
y cada rama que se conserve —por ejemplo la del respaldo de T0— añade **$1,50 al mes** mientras exista.

**Requisito para que el paso 2 dure minutos:** la organización necesita una **tarjeta cargada en
*Billing*** antes del día. El plan Free no la pide y no se cobra nada mientras se siga en Free, pero el
upgrade sí, y sin tarjeta el procedimiento se detiene en el formulario.

**El día que se agote el cupo, en cinco pasos:**

1. **Confirmar que es el cupo y cuál de los dos topes:** `500` en `/`, `SQLSTATE 53000` en los logs y la
   lectura del comando de §2.2 en **100 CU-horas** o en **5 GB** de red.
2. **Subir de plan:** `console.neon.tech` con la cuenta dueña de la organización → *Billing* → *Upgrade
   plan* → **Launch** (no Scale) y confirmar. Neon reanuda el cómputo de inmediato.
3. **Comprobar que despertó:** `curl -s -o /dev/null -w '%{http_code}\n' https://www.dinamorentacar.co/`
   tiene que dar `200`, y §4.1 del humo tiene que pasar.
4. **Anotar** la hora, el mes del incidente y la lectura de ambos medidores, para que el cierre del mes
   cuadre con la factura.
5. **Si el upgrade no se puede hacer en ese momento** (sin tarjeta, sin acceso a *Billing*), no se toca
   producción: se avisa al mostrador de que la web no está tomando reservas y se espera al día 1, que es
   cuando el cupo se reinicia y el cómputo se levanta solo, sin perder datos.


---

## 3. Las tres variables (el corte)

Los valores **nunca** van por el chat ni por `--value`: `--value` deja el secreto en el historial del
shell y en la lista de procesos. Se pasan por **stdin** desde un archivo temporal, que se borra al
final.

### 3.1 Preparar el directorio temporal

```bash
cd "D:/Proyectos/Dinamo_Rent_a_Car WEB"
umask 077
TMP="$(mktemp -d)" || exit 1
echo "temporal: $TMP"
```

`umask 077` deja el directorio y los archivos legibles solo por tu usuario.

### 3.2 Escribir los tres valores

`P2P_ENV` no es secreto (solo se marca como Secret por comodidad, para que la CLI no lo muestre):

```bash
printf 'prod' > "$TMP/P2P_ENV.txt"
```

Los otros dos salen del archivo que entregó Evertec, **sin** salto de línea ni retorno de carro al
final (un `\n` pegado a la `P2P_TRAN_KEY` rompe la firma `auth` y el webhook respondería 401). Cambia
`ENTRADA` por la ruta de ese archivo; se pide una línea por variable:

```bash
ENTRADA="/ruta/al/archivo/de/evertec.txt"   # no se imprime su contenido

# una línea por credencial; ajusta si el archivo trae otra forma
tr -d '\r\n' < "$ENTRADA" > "$TMP/P2P_LOGIN.txt"     # o: sed -n '1p'
tr -d '\r\n' < "$ENTRADA" > "$TMP/P2P_TRAN_KEY.txt"  # o: sed -n '2p'
```

### 3.3 Comprobar que están bien, sin verlos

Solo longitudes y terminaciones; nunca el valor:

```bash
for v in P2P_ENV P2P_LOGIN P2P_TRAN_KEY; do
  printf '%-12s %s bytes\n' "$v" "$(wc -c < "$TMP/$v.txt")"
done

# debe imprimir "prod" y nada más
cat "$TMP/P2P_ENV.txt"; echo

# si alguno termina en salto de línea, este aviso aparece (no debe aparecer)
for v in P2P_LOGIN P2P_TRAN_KEY; do
  tail -c1 "$TMP/$v.txt" | od -An -c | grep -q '\\n' \
    && echo "OJO: $v termina en salto de línea; recréalo con: tr -d '\\r\\n' < original > destino"
done
```

Los largos esperados los conoces tú (login de comercio y llave transaccional); si un `wc -c` da `0`, el
archivo de Evertec no se leyó como esperabas y no hay que seguir.

### 3.4 Cargar las tres en Production

```bash
vercel env add P2P_ENV      --environment production --force --sensitive < "$TMP/P2P_ENV.txt"
vercel env add P2P_LOGIN    --environment production --force --sensitive < "$TMP/P2P_LOGIN.txt"
vercel env add P2P_TRAN_KEY --environment production --force --sensitive < "$TMP/P2P_TRAN_KEY.txt"
```

- `--environment production` fija el destino sin preguntar; `--force` sobrescribe el valor de sandbox;
  `--sensitive` las guarda como Secret y **su valor deja de poder recuperarse desde Vercel**.
- El orden entre las tres no importa mientras las tres queden antes del mismo redeploy: nada cambia en
  el sitio hasta que se despliega.
- Si la CLI se empeña en pedir el valor a mano, no lo pegues aquí: revisa que el redirect `<` apunte a
  un archivo existente (`ls -l "$TMP"`, que no muestra contenido) y vuelve a lanzar el comando.

### 3.5 Comprobar que quedaron, sin ver valores

```bash
vercel env ls --environment production | grep -E 'P2P_(ENV|LOGIN|TRAN_KEY)'
```

Deben aparecer las tres con tipo **Secret** y fecha de hoy. La CLI solo muestra nombre, tipo y
antigüedad.

### 3.6 Un solo redeploy

Las variables se inyectan **por despliegue**: sin redeploy el sitio sigue con las de sandbox. Toma el
despliegue de producción vigente y redespliégalo:

```bash
vercel list --environment production --status READY | head -5
vercel redeploy https://<el-que-sirve-produccion>.vercel.app --environment production
```

Aquí empieza el corte efectivo. Anota el `dpl_…` resultante: es el build que hay que poder señalar si
algo falla.

### 3.7 Borrar el temporal

```bash
rm -f "$TMP"/P2P_*.txt && rmdir "$TMP"
```

---

## 4. Humo de T0 (sin dinero, 5–10 minutos)

Se hace **antes** de cualquier cobro real. Cada punto es una comprobación, no una impresión.

Buena parte se puede correr de golpe, sin dinero y sin abrir el panel:

```bash
set -a; . ./.env; set +a
node scripts/preflight-certificacion.mjs --entorno prod --base https://www.dinamorentacar.co
```

Con `--entorno prod` espera `checkout.placetopay.com` —y marca rojo si sigue en `checkout-test`—,
trata el aviso «Modo de pruebas» como rojo, y cubre el SHA desplegado, 4.1, 4.2, el host de 4.3, 4.6 y
su propia reserva desechable con cancelación. **No tokeniza ni cobra**: 4.4, 4.5 y 4.7 siguen siendo
manuales.

> ⚠️ **Sin `--entorno prod` el script no sirve a partir del corte.** Nació para la certificación contra
> sandbox y falla a propósito —«P2P_ENV=prod: NO es una sesión de pruebas»— si el checkout abre en
> `checkout.placetopay.com`. Después de T0 hay que pasarle `--entorno prod`, que es el modo que espera
> el host de producción y da el aviso de pruebas por rojo (#94).
>
> **Ensayo completo antes de la ventana:** [`SIMULACRO_T0.md`](SIMULACRO_T0.md) recorre estos
> mismos pasos sin credenciales de producción y sin escribir nada, con la salida esperada de cada
> uno y los puntos en los que se aborta.
>
> **La notificación entrante caduca a las 24 h.** El preflight solo acepta una línea `[Webhook Evertec]`
> de las **últimas 24 h**, contadas desde que llegó (`SyncLog.createdAt`), no desde la fecha de la
> reserva —una multa puede notificarse 15 días después de su sesión y esa línea sí cuenta—. Si el humo
> se hace al día siguiente de haber probado el webhook, esa notificación ya no vale y la comprobación
> sale **OMITIDO** con su edad: no es un fallo, hay que provocar una nueva (runbook §4, «Notificación
> entrante real») o pedir reenvío.

**4.1 El sitio responde por el dominio del comercio**

```bash
curl -sS -o /dev/null -w '%{http_code}\n' https://www.dinamorentacar.co/
```

Esperado `200`.

**4.2 El panel entra**

Desde un navegador: `/admin` con la contraseña vigente → entra y deja la cookie `dinamo_admin_session`.
(Un `503` aquí significaría `ADMIN_PASSWORD`/`ADMIN_SECRET` ausentes, que no es el caso: el login quedó
verificado el 2-dic-2026.)

**4.3 El checkout ya es el de producción**

Con una reserva desechable, en `/admin/reservas` → icono del escudo. Abre el modal «Tarjeta de Garantía /
Suscripción», cuyo botón de tokenización tiene **tres textos posibles** según el estado del token:

| Reserva | Texto del botón |
|---|---|
| sin token | «Registrar tarjeta de garantía» |
| con token, aunque esté `CANCELADO` | «Actualizar medio de pago» |
| con token vencido | «Registrar nueva tarjeta (re-tokenización)» |

Con la reserva desechable, que no tiene token, es el primero. Al pulsarlo **navega la pestaña actual** al
checkout (`window.location.href`): no abre una pestaña nueva, así que no cierres el panel dando por hecho
que sigue detrás. La vuelta pasa por
`/api/payments/token/resubscribe/return/[reservationId]`, que exige la cookie de admin y sin ella lleva a
`/admin/login`.

En el checkout:

- La barra del navegador muestra **`checkout.placetopay.com`**, **no** `checkout-test.placetopay.com`: en
  el código `prod` usa `checkout.placetopay.com` y `test` usa `checkout-test.placetopay.com`, así que el
  host es la prueba de que `P2P_ENV=prod` llegó al despliegue.
- Ya **no** aparece el aviso «No habrá afectación monetaria». Es texto del propio checkout y solo se ve
  abriéndolo: cuenta como observación visual, no como una comprobación que el guion pueda automatizar.
- Si en su lugar sale un error de configuración de la pasarela, es el *fail closed* esperado cuando
  falta `P2P_ENV` o alguna de las dos credenciales: revisar §3.5 y redesplegar, sin tocar nada más.

**4.4 El token queda guardado como activo**

Al volver del checkout, en la fila de la reserva: «Tarjeta Garantía (activa)» —el mismo chip muestra
«(vencida el AAAA-MM-DD)» o «(cancelada)» cuando corresponde—, `cardLast4` correcto, `tokenValidUntil`
poblado y `SyncLog` con `[Token] Tarjeta de garantía actualizada para reserva …`.

**4.5 La invalidación funciona en producción**

En el modal, «Cancelar suscripción e invalidar token» (`POST /api/payments/token/invalidate`) → `200`,
el estado pasa a cancelado y aparece `[Token] Suscripción cancelada y token invalidado…` en `SyncLog`.
Esto prueba la revocación contra `checkout.placetopay.com` sin gastar un peso. Un **`400`** en una
reserva sin token o con el token ya cancelado es la respuesta correcta y no un fallo del corte: la lista A
de hoy está llena de tokens `CANCELADO` y ahí ese código es el esperado.

**4.6 La sonda sigue autenticada**

La sonda **solo** acepta `CRON_SECRET`: `DESKTOP_SYNC_TOKEN` ya no la dispara porque
`cronAuth.isCronAuthorized` dejó de consultar `verifySyncToken`. Son dos credenciales de
alcance distinto y se separaron a propósito —el token del mostrador lee reservas con datos
de tarjeta y PII, así que no debe además ejecutar tareas que mueven pagos—. El rechazo
del token del mostrador está cubierto por `tests/cron.tokenExpiry.test.ts` («rechaza el
token del mostrador: los crons solo aceptan CRON_SECRET»), tanto por `x-sync-token` como
por `Authorization: Bearer`. El `.env` local no tiene `CRON_SECRET` (`ADMIN_PASSWORD`, `ADMIN_SECRET`,
`DATABASE_URL`, `DESKTOP_SYNC_TOKEN`, `DIRECT_URL`, `NODE_ENV`, más `P2P_ENV`, `P2P_LOGIN`,
`P2P_TRAN_KEY`, `P2P_RETURN_URL` y `P2P_NOTIFICATION_URL` de sandbox), así que se trae de
Vercel a un fichero temporal, sin imprimirlo:

```bash
vercel env pull .env.vercel --environment=production   # escribe el fichero, no lo muestra
set -a; . ./.env.vercel; set +a
curl -sS -w '\n%{http_code}\n' \
  -H "Authorization: Bearer $CRON_SECRET" \
  https://www.dinamorentacar.co/api/cron/p2p-check-pending
rm -f .env.vercel
```

Esperado **`200`** y este JSON:

```json
{ "ok": true, "timestamp": "…", "processedCount": 0, "deferredCount": 0,
  "expiredTokenCount": 0, "expiredTokens": [], "results": [] }
```

- Sin cabecera debe dar **`401`** con `{"ok":false,"error":"No autorizado para ejecutar la sonda."}`. Esa
  es la prueba negativa; con `$CRON_SECRET` vacío también da `401`, y en pleno corte eso se leería como
  una sonda rota, que no es el caso. Un `401` con `DESKTOP_SYNC_TOKEN` es lo **esperado** desde el
  cambio de alcance: no es un fallo, es la prueba de que la separación funciona.
- `?test=true` **no** sirve en producción: el atajo solo vale con `NODE_ENV` distinto de `production`.
- **`processedCount: 0` es normal**: hay pagos `PENDIENTE` en base y el barrido no los toma como
  candidatos, así que un `200` con `results: []` no significa que la sonda no esté mirando nada.
- Si la sonda registrara `EXPIRADO` en tokens que acabas de crear, para: el reloj o el host no son los de
  producción.

**4.7 Nada de sandbox quedó vivo**

Con el humo en verde, el siguiente paso ya es el cobro mínimo real (§5 del plan). El botón de cobro (icono
naranja de tarjeta → «Cobro a Tarjeta de Garantía», «Confirmar y Cobrar») **solo aparece cuando el token
está `ACTIVO`**: es el estado que deja 4.4, así que antes de ese paso no hay nada que cobrar en el panel.
El cobro, el reverso y la re-tokenización de la lista A son operativos y no forman parte de este humo.

---

**4.8 Cómo se audita que el token es de producción**

La fila del pago **no guarda el `requestId` de la tokenización**: en una tokenización pura queda en `NULL`
aunque la sesión exista (comprobado en el ensayo del 2-dic-2026: pago `ACTIVO`, `visa` `0008`, sin
`requestId` en la fila), y cuando la reserva además pasó por una sesión de pago, el campo contiene el
`requestId` de **esa** sesión, no el de la tokenización. En ninguno de los dos casos sirve como rastro del
token. El rastro está en otros dos sitios, y el acta necesita los dos:

1. **`updatedAt` del pago**, posterior a la hora exacta de T0.
2. **El `requestId` del `SyncLog`**, en el `payload` de la fila «[Token] Tarjeta de garantía
   actualizada…». Lo más fiable, de todos modos, es **anotarlo a mano en el acta** al lanzar cada
   sesión: el `processUrl` sale del modal y el log se escribe recién al volver del checkout, así que un
   retorno fallido deja el log sin escribir.

Consulta de auditoría (solo lectura, con la hora de T0 en el filtro):

```sql
SELECT r.code,
       p."tokenStatus",
       p."tokenValidUntil",
       p."cardBrand",
       p."cardLast4",
       p."updatedAt",
       p."p2pRequestId"                      AS request_id_en_fila,  -- no sirve de rastro
       (SELECT l.payload->>'requestId'
          FROM sync_logs l
         WHERE l."entity" = 'PAYMENT'
           AND l."entityId" = p.id
           AND l.message LIKE '[Token] Tarjeta de garantía actualizada%'
         ORDER BY l."createdAt" DESC
         LIMIT 1)                            AS request_id_sync,
       (p."tokenValidUntil" = '2030-12-31')  AS parece_sandbox
  FROM reservations r
  JOIN payments p ON p."reservationId" = r.id
 WHERE p.token IS NOT NULL
   AND p."updatedAt" >= TIMESTAMPTZ 'AAAA-MM-DD HH:MM'   -- hora exacta de T0
 ORDER BY p."updatedAt" DESC;
```

Cómo se lee:

- **`request_id_en_fila` no sirve para nada del acta**: en la tokenización pura es `NULL`, y en las
  reservas que también pasaron por una sesión de pago trae el `requestId` de esa sesión, ajeno al token.
  Que venga vacío no es un fallo.
- **`request_id_sync` debe coincidir** con el `requestId` anotado en el acta. Si esa fila del `SyncLog`
  no existe, el retorno no llegó a completarse: la reserva quedó sin token y hay que re-tokenizar (§6). Esa
  reserva puede no aparecer siquiera en esta consulta, porque sin retorno no se crea la fila en `payments`.
- **`parece_sandbox` en `true` es una alerta**, no un dato: sandbox devuelve `tokenValidUntil` en
  `2030-12-31`, mientras que en producción debe ser una fecha real de vencimiento.
- **No seleccionar `token` ni `payload->>'tokenPrefix'`**: son la tarjeta. El `tokenPrefix` son los
  ocho primeros caracteres del token y no hace falta para nada del acta.

## 5. Reservas A sin respuesta del cliente

La re-tokenización exige que el cliente vuelva a introducir su tarjeta: no se puede hacer por él, y un
token de sandbox no tiene equivalente en producción. Cuando el cliente no responde, la reserva no queda
«en cola»: queda sin garantía, y eso se decide con esta regla y no sobre la marcha en el mostrador.

**5.1 Contacto, con registro.** Dos intentos el primer día (llamada y WhatsApp al número de la reserva) y
uno más al día siguiente. Cada intento se anota en la reserva —campo `notes`, con fecha y hora— y sin ese
registro la reserva no cuenta como «cliente no responde».

**5.2 Plazo según la fecha de entrega.**

- Pickup a **más de 48 h**: se reintenta cada 24 h hasta 48 h antes de la entrega.
- Pickup a **48 h o menos**: se pasa directamente a 5.3, sin más espera.

**5.3 Tarjeta en el mostrador.** Si el cliente no respondió, el mostrador registra la tarjeta en el momento
de la entrega con el mismo modal del panel («Registrar tarjeta de garantía» o «Actualizar medio de pago»,
§4.3), con el cliente delante y en la misma sesión de navegador (§4.4). La reserva se marca en `notes` como
`SIN GARANTÍA — corte P2P` mientras siga sin tarjeta. **No se entrega sin tarjeta** salvo autorización
expresa de gerencia, anotada en la misma reserva con quién la dio y cuándo.

**5.4 Lo que no se hace.**

- No se re-tokeniza después del pickup: la sesión de tokenización deja de tener sentido cuando el vehículo
  ya salió.
- No se da por buena una tarjeta capturada por teléfono, WhatsApp o correo: sin pasar por el checkout no
  hay token y no hay nada que validar.
- No se revierte el corte por estas reservas: el límite de la reversa está en §6 del plan, y las reservas A
  ya re-tokenizadas no vuelven atrás.

**5.5 Cierre del día.** Al final de T0 se cuentan las reservas A en tres columnas —re-tokenizadas,
pendientes con pickup futuro y entregadas sin garantía— y ese conteo, con la hora, es lo que se registra
en el acta junto al SHA desplegado y la hora de T0.

> La regla asume que entregar sin garantía es una **decisión comercial** y no técnica. Si el comercio
> prefiere no entregar nunca sin tarjeta, 5.3 cambia a «se reprograma la entrega hasta que el cliente
> registre la tarjeta»; conviene decidirlo antes del corte, no con el cliente esperando en el mostrador.

---

**5.6 Los dos casos con fecha viva.** `DIN-2026-6438` y `DIN-2026-8358` son las únicas reservas
operativas con pickup por delante y sin garantía. Estado real al 2-dic-2026:

| Reserva | Pickup | Devolución | Total | Token | Pago | Cargo |
|---|---|---|---|---|---|---|
| `DIN-2026-6438` | 10-dic-2026, 10:00, Crespo | 12-dic | 416.500 | `CANCELADO`, visa `2180` | `PENDIENTE` | 1 × `DEDUCIBLE` 87.500 **`RECHAZADO`** |
| `DIN-2026-8358` | 15-dic-2026, 10:00, Crespo | 17-dic | 416.500 | `CANCELADO`, visa `2180` | `PENDIENTE` | 1 × `DEDUCIBLE` 87.500 **`RECHAZADO`** |

**Antes de llamar a nadie, verificar qué son.** La evidencia dice que las dos son **residuo de la
corrida de certificación del 26-nov**, no reservas de clientes: se crearon el 26-nov a las 16:43 y 16:49,
llevan la misma tarjeta (`visa` `2180`) que el escenario 3 del
[`RUNBOOK_SESION_CERTIFICACION.md`](RUNBOOK_SESION_CERTIFICACION.md), donde `DIN-2026-8358` figura como
la reserva del «rechazo no recuperable» con una tarjeta bloqueada, y su único cargo es el `DEDUCIBLE` de
87.500 que la pasarela rechazó ese día. Sus tokens están `CANCELADO` y con vencimiento `2030-12-31`, que
es la fecha que devuelve sandbox. La comprobación es de cinco minutos: mirar si esos dos códigos aparecen
en la lista de reservas del mostrador.

**Decisión si son residuo de certificación (el caso probable):** no se llama a ningún cliente, no se
marca `SIN GARANTÍA` y no se tocan. Tampoco se purgan: `DIN-2026-8358` es evidencia citada en el runbook
de la certificación y borrarla rompe ese rastro. Se excluyen del conteo de cierre de §5.5 y se anotan en
el acta como residuo. Que el comercio decida después si las cancela.

**Decisión si el comercio confirma que alguna es real:** esa sí entra al plan, con estas fechas:

| Reserva | Primer contacto | Recordatorio | Cierre del plazo |
|---|---|---|---|
| `DIN-2026-6438` | 4-dic (T-6) | 7-dic (T-3) | 9-dic, 18:00 |
| `DIN-2026-8358` | 9-dic (T-6) | 11-dic (T-3) | 12-dic, 18:00 |

En cada llamada: que el pago está pendiente, que **no hay ningún cobro** por registrar la tarjeta, y que
la tarjeta se registra en el mostrador al entregar el vehículo. Cada intento se anota en `notes` con
fecha, hora y resultado, como manda §5.1.

**Si el corte no llega antes de la entrega**, con la reserva confirmada como real:

1. **No se re-tokeniza en sandbox.** Sería un token que en producción no vale nada, y además deja ruido
   en el `SyncLog` y una sesión pendiente que vuelve ambigua la siguiente (ver §6).
2. **La tarjeta se registra en el mostrador**, con el cliente delante, al entregar el vehículo (§5.3). Es
   la única vía legítima de tener garantía antes del corte.
3. **La marca `SIN GARANTÍA — corte P2P`** se pone en `notes` al vencer el cierre del plazo de arriba, no
   antes, y se retira en cuanto el cliente registre la tarjeta.
4. **No se entrega sin tarjeta** salvo autorización de gerencia anotada con quién y cuándo, igual que en
   §5.3. El pago `PENDIENTE` es una condición aparte: no sustituye a la garantía.
5. **No se cancelan** por el corte: son ingresos reales y el corte no es motivo de cancelación.

El cargo `RECHAZADO` de 87.500 que ya tienen **no se toca y no se repite**: es de la certificación y no
es un cobro del corte. Si alguien lo ve en el panel durante T0, no es un hallazgo.

> Esta sección corrige la recomendación anterior de «contactar a los dos clientes»: antes de llamar hay
> que confirmar que esos dos códigos no son residuo de la certificación, y la evidencia dice que lo son.
## 6. Reintentar una tokenización

Comprobado en sandbox el 2-dic-2026, sin gastar dinero: **sí se puede abrir una segunda sesión de
tokenización para la misma reserva**. Cuatro sesiones seguidas sobre la misma reserva —`3975000`,
`3975001`, `3975002` y `3975005`— devolvieron `200` y un `processUrl` nuevo cada vez. El bloqueo de
referencias duplicadas durante 24 h que advierte el runbook **no se aplica a las sesiones de
suscripción**, aunque la referencia sea el código de reserva. **El reintento está disponible.**

Lo que sí existe es una ventana de ambigüedad en la vuelta:

- El retorno identifica la sesión por el `requestId` de la URL y, si no llega, por la **más reciente de
  los últimos 40 minutos** (`RETURN_WINDOW_MS`).
- Con **dos sesiones dentro de esa ventana** y un retorno **sin `requestId`**, el sistema no elige:
  responde `/admin/reservas?token=error&detalle=Hay más de una tokenización reciente para esta reserva…`
  y **no guarda el token**, aunque la tarjeta se haya registrado en la pasarela. Verificado con las
  cuatro sesiones vivas en el log.
- Pasados esos 40 minutos, la sesión vieja deja de contar y el retorno usa la última.

Cómo se reintenta, entonces:

1. **Lo limpio: esperar 40 minutos** desde la sesión fallida y volver a lanzarlo desde el panel. La
   anterior ya no cuenta y la vuelta es inequívoca.
2. **Si no se puede esperar**, la sesión se abre igual, pero el retorno puede rechazarse por ambigüedad
   y la reserva quedará sin token: hay que empezar de nuevo, ya fuera de ventana.
3. Si el retorno trae `requestId`, la ambigüedad no aplica: ese caso no se ha podido verificar (el
   navegador de la prueba no tiene sesión de admin, así que el `requestId` no se puede leer del retorno).

Una tokenización fallida **no deja fila en `payments`**: la reserva se queda sin pago asociado hasta que
el retorno se completa. Por eso la consulta de §4.8 no la muestra; se detecta por el `SyncLog`, con un
«[Token] Sesión de nueva tokenización iniciada…» que no tiene su pareja «[Token] Tarjeta de garantía
actualizada…».

---

## 7. Si el humo falla

1. **No** repetir el cobro ni seguir adelante.
2. Volver a `P2P_ENV=test` con las credenciales de sandbox (las tres juntas) y redesplegar.
   `P2P_ENV` y `P2P_LOGIN` se recuperan de la CLI con el comando de §2; `P2P_TRAN_KEY` solo existe si
   la copiaste antes, porque Vercel no la devuelve: por eso es un requisito previo y no una
   recomendación.
3. Anotar el `dpl_…`, el punto que falló y la hora. La web sigue en pie en sandbox: se pierde la
   ventana, no el servicio.
4. El límite de la reversa está en §6 del plan: los tokens creados en producción no existen en sandbox,
   así que **no se revierte después de re-tokenizar** reservas.

---

## 8. Lo que este documento no hace

- No ejecuta nada: ni variables, ni redeploy, ni cobros.
- No imprime secretos, ni los pasa por el chat, ni los versiona; el temporal se borra en §3.7.
- No rota `ADMIN_PASSWORD` ni `ADMIN_SECRET` (descartado el 2-dic-2026), ni `PII_KEY`, ni
  `DESKTOP_SYNC_TOKEN`.
- No toca Preview ni la base de datos.
