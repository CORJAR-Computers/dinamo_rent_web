# DNS del dominio nuevo — `dinamorentacar.co` → Vercel

Guía operativa para dejar el dominio nuevo sirviendo el sitio. El correo **no** se migra: se queda en `dinamorentacar.com` (§6). Sustituye a `docs/RUNBOOK_CAMBIO_DNS_HOSTINGER_VERCEL.md` (ese queda como referencia del `.com`, que **no** se toca).

> **Regla de oro:** se editan **solo** `A`, `AAAA` del apex y el `CNAME` de `www`. **No** se cambian nameservers (siguen siendo los de Hostinger), ni se toca el correo del `.com` en ningún momento (§6). Si el panel ofrece «Conectar con Vercel» o «Cambiar nameservers», **no** se usa.

## 0. Estado real comprobado (2026-11-28, 18:22 UTC)

| Elemento | Estado |
|---|---|
| Dominio en Vercel | **Añadido** (`dinamorentacar.co`, creado 28-nov 13:13), asignado al proyecto `dinamo-rent-a-car` con `dinamorentacar.co -> www.dinamorentacar.co (308)` |
| `vercel domains verify dinamorentacar.co` | *Valid Configuration (A record)* — engañoso: lo validó desde una caché que ya veía el `A` nuevo |
| Autoritativos (`artemis`/`hermes.dns-parking.com`) | `A @ 2.57.91.91` — **sin cambios** |
| Resolvers públicos `8.8.8.8`, `9.9.9.9`, OpenDNS | `2.57.91.91` |
| `1.1.1.1` | `216.198.79.1` (caché, no es la zona) |
| `AAAA @` | no existe |
| `www` | `CNAME dinamorentacar.co.` |
| `MX`, `TXT`, `_dmarc`, DKIM en `.co` | no existen **y así se quedan**: el correo vive en `dinamorentacar.com` |
| HTTPS real | **no funciona**: `curl https://dinamorentacar.co` → timeout contra `2.57.91.91` |
| `216.198.79.1` (Vercel) con Host `dinamorentacar.co` | `308` → `https://www.dinamorentacar.co/`, `Server: Vercel`, `X-Vercel-Id: iad1::…` |

**Conclusión:** Vercel ya está listo; lo que falta es que la zona de Hostinger deje de apuntar a `2.57.91.91` (IP de parqueo, no responde) y apunte a Vercel. Mientras no se cambie, el dominio nuevo **no abre**.

Respaldo de la zona: `docs/evidencias/DNS_dinamorentacar.co_export_2026-11-28.txt`.

### Estado final — cambio aplicado y verificado (2026-11-28, 18:36 UTC)

| Comprobación | Resultado |
|---|---|
| `A @` autoritativo (`artemis`) | `216.198.79.1` + `64.29.17.1` ✅ |
| `AAAA @` | inexistente ✅ |
| `www` | `CNAME e3afc53ed41a68b1.vercel-dns-017.com` ✅ |
| `1.1.1.1` y `8.8.8.8` | los dos `A` de Vercel ✅ (propagado) |
| `https://dinamorentacar.co` | `308` → `https://www.dinamorentacar.co/`, `Server: Vercel` ✅ |
| `https://www.dinamorentacar.co` | `200`, `Content-Type: text/html`, CSP de la app ✅ |
| Vercel → Domains | `dinamorentacar.co` (308 → www), `www` y `dinamo-rent-a-car.vercel.app` en Production ✅ |
| Webhook con `requestId` y sin firma | `401 {"error":"Firma inválida"}` ✅ |
| Cron sin bearer | `401` ✅ |
| `MX` / `TXT` / SPF | no existen **y así se quedan**: el correo vive en `dinamorentacar.com` (§6) |
| URL de notificación en Evertec | **pendiente** de actualizar ⛔ |
| Barrido `dinamorentacar.com` → `.co` en el código | **no se hace**: solo se actualizan URLs del sitio; las direcciones `@dinamorentacar.com` de la UI se quedan porque el correo no migra (§6) |

## 1. Valores que hay que dejar

| Tipo | Nombre | Valor | TTL | Notas |
|---|---|---|---|---|
| `A` | `@` | `216.198.79.1` | 300 | principal |
| `A` | `@` | `64.29.17.1` | 300 | segundo `A` de Vercel (redundancia) |
| `CNAME` | `www` | `e3afc53ed41a68b1.vercel-dns-017.com` | 300 | destino del proyecto; resuelve a `216.198.79.1` + `64.29.17.1` |
| `AAAA` | `@` | **ninguno** | — | si aparece uno, se borra |
| `A` | `@` | `2.57.91.91` | — | **se elimina** |

`www` puede quedar como `CNAME dinamorentacar.co.` y funcionaría (el apex ya va a Vercel), pero se usa el destino del proyecto porque es lo que Vercel valida y permita emitir el certificado sin ambigüedad.

## 2. Preparar la ventana y el TTL

1. hPanel → **Dominios** → `dinamorentacar.co` → **DNS / Nameservers** → **Administrar registros DNS**.
2. Comprueba que el `A @` que ves sigue siendo `2.57.91.91` (si ya dice `216.198.79.1`, salta al paso 4).
3. Si el panel deja TTL por registro, pon **300** en los registros que vas a cambiar. El TTL actual del `A` es 50 s y el del `www` 300 s, así que el cambio propaga rápido y el rollback también.

## 3. Editar la zona

Todo en la misma pantalla:

1. **`A @`** — elimina `2.57.91.91` y crea:
   - `A` · `@` · `216.198.79.1` · TTL 300
   - `A` · `@` · `64.29.17.1` · TTL 300
2. **`AAAA @`** — no debe haber ninguno. Si el panel muestra uno, elimínalo (un `AAAA` de Hostinger deja IPv6 yendo a su parqueo).
3. **`CNAME www`** — elimina `dinamorentacar.co.` y crea:
   - `CNAME` · `www` · `e3afc53ed41a68b1.vercel-dns-017.com` · TTL 300 · **sin proxy / «DNS only»**
4. **No toques** `NS`, ni añadas `MX`/`TXT` en ningún momento (§6).
5. Guarda y anota la hora exacta (la usará el paso 4).

## 4. Verificar la propagación

**a) Contra el autoritativo** (no espera caché, es la prueba que manda):

```bash
nslookup -type=A     dinamorentacar.co artemis.dns-parking.com
nslookup -type=A     dinamorentacar.co hermes.dns-parking.com
nslookup -type=AAAA  dinamorentacar.co artemis.dns-parking.com
nslookup -type=CNAME www.dinamorentacar.co artemis.dns-parking.com
```

Esperado: `216.198.79.1` y `64.29.17.1`; **sin** `AAAA`; `www` → `e3afc53ed41a68b1.vercel-dns-017.com`.

**b) Contra resolvers públicos:**

```bash
nslookup -type=A    dinamorentacar.co 1.1.1.1
nslookup -type=A    dinamorentacar.co 8.8.8.8
nslookup -type=A    dinamorentacar.co 9.9.9.9
nslookup -type=CNAME www.dinamorentacar.co 1.1.1.1
```

Esperado: los dos `A` de Vercel en los tres. Si `8.8.8.8` sigue viendo `2.57.91.91` pasados 10 min, la zona no se guardó: vuelve al panel, no toques nada más.

**c) Panel de Vercel:** proyecto → **Settings → Domains**. `dinamorentacar.co` y `www.dinamorentacar.co` en **Valid Configuration**, con certificado emitido. Comprobación por CLI:

```bash
vercel domains verify dinamorentacar.co --scope dinamo-corjar
```

**d) HTTP real** (forzando la IP para no depender de la caché local):

```bash
curl --ssl-no-revoke -sSI https://dinamorentacar.co | head -12
curl --ssl-no-revoke -sSI https://www.dinamorentacar.co | head -12
```

Esperado: `HTTP/2 200` en `www`, y en el apex `308` / `301` hacia `https://www.dinamorentacar.co/`, con `server: Vercel` y `x-vercel-id`. Un `curl: (28) … timed out` significa que el DNS todavía resuelve a `2.57.91.91`: no es TLS, es zona sin guardar.

## 5. Certificado

Vercel emite el certificado cuando el DNS ya resuelve y el dominio está asignado al proyecto (ya lo está). Si sigue *Pending Certificate*:

- confirma que no quedó `2.57.91.91` ni un `AAAA`;
- confirma que `www` resuelve por el `CNAME` del proyecto, sin proxy;
- refresca en unos minutos. No borres y vuelvas a añadir el dominio salvo que siga así tras una hora.

## 6. Correo: se queda en `dinamorentacar.com` (no se toca)

**Decisión tomada:** el comercio sigue usando `reservas@dinamorentacar.com` y compañía. El correo y la web son cosas independientes en DNS: el correo se sostiene en los registros del `.com` (MX, SPF, DKIM, DMARC), que **siguen en Hostinger y no dependen de dónde apunte la web**. Por eso **no** se crean buzones ni registros de correo en `dinamorentacar.co`.

Regla: en la zona del `.co` **no** se añade `MX`, ni SPF, ni DKIM, ni DMARC. Un `MX` sin buzón detrás solo consigue que el correo a ese dominio se pierda.

Estado verificado del correo del `.com` el 2026-11-28 (sigue igual que antes del cambio):

| Registro | Valor |
|---|---|
| `MX @` | `mx1.hostinger.com` (pref. 5), `mx2.hostinger.com` (pref. 10) |
| `TXT @` (SPF) | `v=spf1 include:_spf.mail.hostinger.com ~all` |
| `CNAME hostingermail-a._domainkey` | `hostingermail-a.dkim.mail.hostinger.com` (existen también `-b` y `-c`) |
| `TXT _dmarc` | `v=DMARC1; p=none` |

Comprobación rápida de que nada se movió:

```bash
nslookup -type=MX  dinamorentacar.com 1.1.1.1
nslookup -type=TXT dinamorentacar.com 1.1.1.1
nslookup -type=TXT _dmarc.dinamorentacar.com 1.1.1.1
for k in a b c; do nslookup -type=CNAME hostingermail-$k._domainkey.dinamorentacar.com 1.1.1.1; done
```

Prueba funcional (10 min): desde Gmail a `reservas@dinamorentacar.com` → debe llegar; responder desde `tecnologia@dinamorentacar.com` → `SPF: PASS`, `DKIM: PASS`, `DMARC: PASS` en «Mostrar original».

**En el código no hay nada que cambiar:** la aplicación no envía correo (no usa SMTP, `nodemailer`, Resend ni SendGrid), y las 16 apariciones de `@dinamorentacar.com` en la UI (`Footer.svelte`, `ContactSection.svelte`, `pago/retorno/+page.svelte`, `index.html`) son la dirección pública del comercio y **deben quedarse así**.

## 7. Comprobaciones de la aplicación en el dominio nuevo

**`returnUrl`:** el código no lee `P2P_RETURN_URL`; arma la URL con `url.origin` (`create-session` y `token/resubscribe`). Al servir el sitio por `https://dinamorentacar.co`, el `returnUrl` que viaja a PlacetoPay ya será `https://dinamorentacar.co/pago/retorno?reference=…`. Verificación: reserva de prueba en sandbox y, al volver del checkout, la barra debe mostrar `https://dinamorentacar.co/pago/retorno…`.

**Webhook:**

```bash
# Con requestId y sin firma -> 401 (firma inválida)
curl -sS -o /dev/null -w "%{http_code}\n" -X POST \
  https://www.dinamorentacar.co/api/webhooks/placetopay \
  -H "Content-Type: application/json" -d '{"requestId":"123456"}'

# Body vacío -> 400 (requestId faltante): es correcto, la ruta valida requestId
# antes de la firma. Un 400 aquí no es un fallo de configuración.
```

Esperado `401` en el primer caso. **Además**, en el panel de Evertec la URL de notificación registrada debe pasar a `https://www.dinamorentacar.co/api/webhooks/placetopay` (el apex redirige con 308); si sigue la vieja (o el `*.vercel.app`), no llega ninguna notificación. Esto obliga a **repetir la validación de URLs de retorno/notificación con Evertec** antes de producción.

**Cron / sonda:**

```bash
curl -sS -o /dev/null -w "%{http_code}\n" https://www.dinamorentacar.co/api/cron/p2p-check-pending
curl -sS -H "Authorization: Bearer $CRON_SECRET" https://www.dinamorentacar.co/api/cron/p2p-check-pending
```

## 8. Rollback

Con el respaldo de `docs/evidencias/DNS_dinamorentacar.co_export_2026-11-28.txt`:

1. `A @` → `2.57.91.91` (TTL 50), eliminando los dos de Vercel.
2. `CNAME www` → `dinamorentacar.co.`
3. Espera ~5 min y verifica con `nslookup` contra `artemis.dns-parking.com`.

El correo no se ve afectado por el rollback porque el `.com` no se toca en este cambio: `MX`, SPF, DKIM y DMARC son independientes del `A`/`CNAME`.

## 9. Checklist

- [ ] Zona respaldada en `docs/evidencias/`
- [ ] `A @` → `216.198.79.1` + `64.29.17.1`; sin `2.57.91.91`
- [ ] Sin `AAAA` en el apex
- [ ] `www CNAME` → `e3afc53ed41a68b1.vercel-dns-017.com`, sin proxy
- [ ] `NS` de Hostinger intactos
- [ ] Vercel: apex y `www` en **Valid Configuration** con certificado
- [ ] `https://dinamorentacar.co` → 308 a `www`; `https://www.dinamorentacar.co` → 200 + `x-vercel-id`
- [ ] Correo del `.com` intacto (MX, SPF, DKIM a/b/c, DMARC) y **sin** registros de correo en el `.co`
- [ ] Recepción y envío por `reservas@dinamorentacar.com` en PASS
- [ ] Webhook con `requestId` y sin firma → 401 por el dominio nuevo
- [ ] URL de notificación en Evertec = `https://www.dinamorentacar.co/api/webhooks/placetopay`
- [ ] Cron: 401 sin bearer, 200 con bearer
- [ ] `returnUrl` observado con `https://dinamorentacar.co/...`
- [x] URLs de documentación actualizadas a `.co` para web, dejando `.com` solo para correo — hecho el 2-dic-2026 (PR #79; ítem cerrado en el PR siguiente): la documentación vigente usa `https://www.dinamorentacar.co`. El `.com` queda solo en las direcciones de correo y en los registros históricos que no se reescriben (`RUNBOOK_CAMBIO_DNS_HOSTINGER_VERCEL.md`, `RUNBOOK_SESION_CERTIFICACION.md`, `docs/evidencias/`, `RESPUESTA_EVERTEC.txt`)
