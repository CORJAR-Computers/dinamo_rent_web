import type { RequestHandler } from "./$types";

/**
 * POST /api/csp-report — informes de violaciones de la Content-Security-Policy.
 *
 * La CSP se emite con `report-uri` y `report-to` (ver `vite.config.ts` y la
 * cabecera `Reporting-Endpoints` de `hooks.server.ts`), así que el navegador
 * avisa aquí cuando bloquea algo: una imagen de un host no autorizado, un
 * script inline, una conexión fuera de `connect-src`.
 *
 * Reglas, pensadas para que el endpoint no sea un problema en sí mismo:
 *  - Responde siempre `204`, aunque el cuerpo no se entienda. Devolver errores
 *    solo invita a reintentar y a llenar los logs.
 *  - No escribe en la base ni en archivos: emite **una línea de log por
 *    informe**, buscable en los logs del runtime, y descarta el cuerpo crudo.
 *  - Limpia lo que llega: de `document-uri` y `source-file` se queda solo el
 *    origen y la ruta, porque la query puede llevar códigos de reserva o
 *    correos; el resto de campos se trunca.
 *  - Tope de cuerpo y de informes por minuto, para que nadie pueda usar el
 *    endpoint para escribir en los logs a voluntad.
 */

/** Un informe con todos sus campos ronda el KB; 16 KB deja margen de sobra. */
const LIMITE_CUERPO = 16 * 1024;
const MAX_INFORMES_POR_PETICION = 10;
const MAX_INFORMES_POR_MINUTO = 120;

type Informe = {
  directiva: string;
  bloqueado: string;
  documento: string;
  origen: string;
  linea: number | null;
  columna: number | null;
  muestra: string;
};

function texto(valor: unknown, maximo: number): string {
  return typeof valor === "string" ? valor.trim().slice(0, maximo) : "";
}

/**
 * Deja la URL en `origen + ruta`. La query y el hash se tiran: en esta app
 * llevan códigos de reserva y, en algún formulario, el correo del cliente.
 */
function urlSegura(valor: unknown): string {
  const bruto = texto(valor, 500);
  if (!bruto) return "";

  try {
    const url = new URL(bruto);
    return `${url.origin}${url.pathname}`.slice(0, 200);
  } catch {
    // `inline`, `eval`, `data` o basura: se deja tal cual, recortado.
    return bruto.slice(0, 200);
  }
}

function entero(valor: unknown): number | null {
  const numero = Number(valor);
  return Number.isInteger(numero) && numero >= 0 ? numero : null;
}

/**
 * Los navegadores antiguos mandan `kebab-case` (`blocked-uri`); el formato de
 * Reporting API manda `camelCase` (`blockedURL`) dentro de `body`.
 */
function normalizar(crudo: unknown): Informe | null {
  if (!crudo || typeof crudo !== "object" || Array.isArray(crudo)) return null;
  const c = crudo as Record<string, unknown>;

  const informe: Informe = {
    directiva: texto(
      c["effective-directive"] ??
        c.effectiveDirective ??
        c["violated-directive"] ??
        c.violatedDirective,
      80,
    ),
    bloqueado: urlSegura(c["blocked-uri"] ?? c.blockedURL ?? c.blockedUri),
    documento: urlSegura(c["document-uri"] ?? c.documentURL ?? c.documentUri),
    origen: urlSegura(c["source-file"] ?? c.sourceFile),
    linea: entero(c["line-number"] ?? c.lineNumber),
    columna: entero(c["column-number"] ?? c.columnNumber),
    muestra: texto(c["script-sample"] ?? c.sample, 100),
  };

  // Sin directiva ni recurso bloqueado no hay nada accionable.
  return informe.directiva || informe.bloqueado ? informe : null;
}

/** Acepta `{ "csp-report": {…} }` y la lista de `application/reports+json`. */
function informesDe(cuerpo: unknown): unknown[] {
  if (Array.isArray(cuerpo)) {
    return cuerpo.map((item) =>
      item && typeof item === "object" && "body" in item
        ? (item as { body: unknown }).body
        : item,
    );
  }
  if (cuerpo && typeof cuerpo === "object" && "csp-report" in cuerpo) {
    return [(cuerpo as Record<string, unknown>)["csp-report"]];
  }
  return [];
}

/** Lee el cuerpo sin aceptar más de `limite` bytes (no hay `content-length` fiable). */
async function leerCuerpo(
  request: Request,
  limite: number,
): Promise<string | null> {
  if (!request.body) return null;

  const lector = request.body.getReader();
  const partes: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const { done, value } = await lector.read();
      if (done) break;
      total += value.length;
      if (total > limite) {
        await lector.cancel();
        return null;
      }
      partes.push(value);
    }
  } catch {
    return null;
  }

  const unido = new Uint8Array(total);
  let posicion = 0;
  for (const parte of partes) {
    unido.set(parte, posicion);
    posicion += parte.length;
  }
  return new TextDecoder().decode(unido);
}

/** Ventana de un minuto por instancia: frena el abuso sin tocar la base. */
const ventana = { inicio: 0, cuenta: 0 };

function permitido(ahora: number): boolean {
  if (ahora - ventana.inicio > 60_000) {
    ventana.inicio = ahora;
    ventana.cuenta = 0;
  }
  ventana.cuenta += 1;
  return ventana.cuenta <= MAX_INFORMES_POR_MINUTO;
}

export const POST: RequestHandler = async ({ request }) => {
  // Se responde 204 en todos los casos: el navegador no debe reintentar.
  if (!permitido(Date.now())) return new Response(null, { status: 204 });

  // Un informe real ronda el KB: si el `content-length` ya se pasa, ni se lee.
  const declarado = Number(request.headers.get("content-length"));
  if (Number.isFinite(declarado) && declarado > LIMITE_CUERPO) {
    return new Response(null, { status: 204 });
  }

  const crudo = await leerCuerpo(request, LIMITE_CUERPO);
  if (crudo === null) return new Response(null, { status: 204 });

  let cuerpo: unknown;
  try {
    cuerpo = JSON.parse(crudo);
  } catch {
    return new Response(null, { status: 204 });
  }

  for (const item of informesDe(cuerpo).slice(0, MAX_INFORMES_POR_PETICION)) {
    const informe = normalizar(item);
    if (!informe) continue;
    // Una línea por violación: `[csp]` es la marca para buscarlas en Vercel.
    console.warn(`[csp] violación bloqueada: ${JSON.stringify(informe)}`);
  }

  return new Response(null, { status: 204 });
};
