/**
 * Envío de correo por la API HTTP de Resend (`POST /emails`), compartido por
 * los avisos de la purga y del vigilante de tareas programadas.
 *
 * Variables de entorno:
 *  - `RESEND_API_KEY`: clave del proveedor.
 *  - `AVISO_PURGA_FROM`: remitente verificado, p. ej. `Dynamo <avisos@dominio>`.
 *  - `AVISO_PURGA_EMAIL`: destinatario; admite varios separados por coma.
 *
 * Si falta configuración o el envío falla, se registra con la etiqueta del
 * aviso y se devuelve `false`: quien llama decide qué hacer y nunca depende del
 * correo.
 */

const URL_RESEND = "https://api.resend.com/emails";

function leerConfig(): { clave?: string; de?: string; para: string[] } {
  const clave = process.env.RESEND_API_KEY?.trim();
  const de = process.env.AVISO_PURGA_FROM?.trim();
  const para = (process.env.AVISO_PURGA_EMAIL ?? "")
    .split(",")
    .map((correo) => correo.trim())
    .filter((correo) => correo.length > 0);
  return { clave, de, para };
}

/** `true` si están las tres variables que hacen falta para enviar. */
export function correoConfigurado(): boolean {
  const { clave, de, para } = leerConfig();
  return Boolean(clave && de && para.length > 0);
}

export async function enviarCorreoResend(
  mensaje: { subject: string; text: string },
  etiqueta: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const { clave, de, para } = leerConfig();

  if (!clave || !de || para.length === 0) {
    console.warn(
      `[${etiqueta}] Aviso por correo sin configurar: faltan RESEND_API_KEY, AVISO_PURGA_FROM o AVISO_PURGA_EMAIL.`,
    );
    return false;
  }

  try {
    const respuesta = await fetchImpl(URL_RESEND, {
      method: "POST",
      headers: {
        authorization: `Bearer ${clave}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        from: de,
        to: para,
        subject: mensaje.subject,
        text: mensaje.text,
      }),
    });

    if (!respuesta.ok) {
      console.error(`[${etiqueta}] El aviso por correo falló: HTTP ${respuesta.status}.`);
      return false;
    }
    return true;
  } catch (err) {
    console.error(`[${etiqueta}] El aviso por correo falló:`, err);
    return false;
  }
}
