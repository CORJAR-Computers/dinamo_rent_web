import type { AvisoTope } from "./purgaFotos.js";

/**
 * Aviso por correo al mostrador cuando el tope de la purga va a borrar fotos.
 *
 * El cron ya devuelve `avisoTope` y deja una línea en el log, pero nadie mira
 * un JSON de madrugada. El correo es el canal que sí se lee: llega antes de que
 * la purga borre cédula, licencia y firma de una reserva que sigue `EN_CURSO`
 * sin devolución reportada, y trae los códigos para cerrarla o corregir la
 * fecha en el ERP.
 *
 * Proveedor: Resend por su API HTTP (`POST /emails`), sin SDK ni dependencia
 * nueva. Si falta configuración o el envío falla, se registra y se devuelve
 * `false`: la purga no depende del correo y nunca se salta por un fallo de
 * mensajería.
 *
 * Variables de entorno:
 *  - `RESEND_API_KEY`: clave del proveedor.
 *  - `AVISO_PURGA_FROM`: remitente verificado, p. ej. `Dynamo <avisos@dominio>`.
 *  - `AVISO_PURGA_EMAIL`: destinatario; admite varios separados por coma.
 */

const URL_RESEND = "https://api.resend.com/emails";

/** Días de aviso antes del tope. Debe coincidir con el cron. */
const DIAS_AVISO = 30;

/** Texto del correo. Se separa para poder probarlo sin tocar la red. */
export function textoAvisoPurga(aviso: AvisoTope): { subject: string; text: string } {
  const codigos = aviso.codigos.map((codigo) => `- ${codigo}`).join("\n");
  return {
    subject: `Purga de fotos: ${aviso.total} reserva(s) a punto de perder el expediente`,
    text: [
      `El cron de purga borrará en menos de ${DIAS_AVISO} días las fotos del`,
      "expediente de estas reservas, que siguen EN_CURSO y sin devolución",
      "reportada por el ERP:",
      "",
      codigos,
      "",
      `Total: ${aviso.total}.`,
      "",
      "Cierra la reserva o corrige la fecha pactada en el ERP antes de esa fecha.",
      "Si no, a los 365 días de la fecha pactada se borran la cédula, la licencia",
      "y la firma aunque el coche siga fuera.",
    ].join("\n"),
  };
}

/**
 * Envía el aviso. Devuelve `true` solo si el proveedor aceptó el correo.
 *
 * Sin reservas pendientes no manda nada. Sin configuración tampoco: deja un
 * aviso en el log y sigue.
 */
export async function enviarAvisoPurga(
  aviso: AvisoTope,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  if (aviso.total < 1) return false;

  const clave = process.env.RESEND_API_KEY?.trim();
  const de = process.env.AVISO_PURGA_FROM?.trim();
  const para = (process.env.AVISO_PURGA_EMAIL ?? "")
    .split(",")
    .map((correo) => correo.trim())
    .filter((correo) => correo.length > 0);

  if (!clave || !de || para.length === 0) {
    console.warn(
      "[Purga Fotos] Aviso por correo sin configurar: faltan RESEND_API_KEY, AVISO_PURGA_FROM o AVISO_PURGA_EMAIL.",
    );
    return false;
  }

  const { subject, text } = textoAvisoPurga(aviso);

  try {
    const respuesta = await fetchImpl(URL_RESEND, {
      method: "POST",
      headers: {
        authorization: `Bearer ${clave}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ from: de, to: para, subject, text }),
    });

    if (!respuesta.ok) {
      console.error(`[Purga Fotos] El aviso por correo falló: HTTP ${respuesta.status}.`);
      return false;
    }
    return true;
  } catch (err) {
    console.error("[Purga Fotos] El aviso por correo falló:", err);
    return false;
  }
}
