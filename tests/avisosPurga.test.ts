import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { enviarAvisoPurga, textoAvisoPurga } from "../src/lib/server/avisosPurga.js";

/**
 * Aviso por correo del tope de la purga.
 *
 * Se prueba el contrato con el proveedor (Resend, API HTTP) sin red: un `fetch`
 * de mentira captura lo que se enviaría. Lo que importa es que no se mande
 * correo cuando no hay reservas pendientes, que el texto nombre los códigos y
 * que un fallo del proveedor no rompa el cron.
 */

const AVISO = { total: 2, codigos: ["DIN-2026-AAAA1111", "DIN-2026-BBBB2222"] };
const ENV = ["RESEND_API_KEY", "AVISO_PURGA_FROM", "AVISO_PURGA_EMAIL"] as const;

type Envio = { url: string; init: { method?: string; headers?: Record<string, string>; body?: string } };

function fetchFalso(estado = 200): { llamadas: Envio[]; fetch: typeof fetch } {
  const llamadas: Envio[] = [];
  const falso = (async (url: string, init: Envio["init"]) => {
    llamadas.push({ url: String(url), init });
    return new Response(null, { status: estado });
  }) as unknown as typeof fetch;
  return { llamadas, fetch: falso };
}

beforeEach(() => {
  process.env.RESEND_API_KEY = "re_de_pruebas";
  process.env.AVISO_PURGA_FROM = "Dynamo <avisos@example.com>";
  process.env.AVISO_PURGA_EMAIL = "mostrador@example.com";
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  for (const clave of ENV) delete process.env[clave];
  vi.restoreAllMocks();
});

describe("aviso por correo del tope de la purga", () => {
  it("sin reservas pendientes no llama al proveedor", async () => {
    const { llamadas, fetch } = fetchFalso();

    expect(await enviarAvisoPurga({ total: 0, codigos: [] }, fetch)).toBe(false);
    expect(llamadas).toHaveLength(0);
  });

  it("manda el correo con la clave, el remitente, los códigos y el caso", async () => {
    const { llamadas, fetch } = fetchFalso();

    expect(await enviarAvisoPurga(AVISO, fetch)).toBe(true);
    expect(llamadas).toHaveLength(1);
    expect(llamadas[0].url).toBe("https://api.resend.com/emails");
    expect(llamadas[0].init.method).toBe("POST");
    expect(llamadas[0].init.headers?.authorization).toBe("Bearer re_de_pruebas");

    const cuerpo = JSON.parse(String(llamadas[0].init.body)) as {
      from: string;
      to: string[];
      subject: string;
      text: string;
    };
    expect(cuerpo.from).toBe("Dynamo <avisos@example.com>");
    expect(cuerpo.to).toEqual(["mostrador@example.com"]);
    expect(cuerpo.subject).toContain("2 reserva(s)");
    expect(cuerpo.text).toContain("DIN-2026-AAAA1111");
    expect(cuerpo.text).toContain("DIN-2026-BBBB2222");
    expect(cuerpo.text).toContain("EN_CURSO");
    expect(cuerpo.text).toContain("365 días");
  });

  it("acepta varios destinatarios separados por coma", async () => {
    process.env.AVISO_PURGA_EMAIL = " mostrador@example.com , jefe@example.com ";
    const { llamadas, fetch } = fetchFalso();

    await enviarAvisoPurga(AVISO, fetch);

    const cuerpo = JSON.parse(String(llamadas[0].init.body)) as { to: string[] };
    expect(cuerpo.to).toEqual(["mostrador@example.com", "jefe@example.com"]);
  });

  it("sin configuración no manda y deja aviso en el log", async () => {
    delete process.env.RESEND_API_KEY;
    const { llamadas, fetch } = fetchFalso();

    expect(await enviarAvisoPurga(AVISO, fetch)).toBe(false);
    expect(llamadas).toHaveLength(0);
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining("sin configurar"),
    );
  });

  it("un fallo del proveedor devuelve false y no lanza", async () => {
    const { fetch } = fetchFalso(500);

    expect(await enviarAvisoPurga(AVISO, fetch)).toBe(false);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("HTTP 500"),
    );
  });

  it("una excepción de red devuelve false y no lanza", async () => {
    const roto = (async () => {
      throw new Error("sin red");
    }) as unknown as typeof fetch;

    expect(await enviarAvisoPurga(AVISO, roto)).toBe(false);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("falló"),
      expect.anything(),
    );
  });

  it("el texto del aviso explica qué pasa a los 365 días", () => {
    const { subject, text } = textoAvisoPurga(AVISO);
    expect(subject).toContain("Purga de fotos");
    expect(text).toContain("Cierra la reserva");
    expect(text).toContain("se borran la cédula, la licencia");
  });

  it("el texto nombra los dos casos que purga el tope", () => {
    // El aviso ya no es solo para las EN_CURSO sin devolución: una devolución
    // posterior al corte (por ejemplo, una fecha futura) también pierde la foto
    // por el tope, y el correo tiene que decirlo.
    const { text } = textoAvisoPurga(AVISO);
    expect(text).toContain("EN_CURSO");
    expect(text).toContain("posterior al corte de 90 días");
    expect(text).toContain("fecha futura");
    expect(text).toContain("corrige la fecha pactada o la devolución");
  });

  it("el texto lista todas las reservas afectadas, no una muestra", () => {
    // El correo es la lista de trabajo del mostrador: si hay más de cinco
    // reservas, tienen que salir todas. El recorte a cinco es solo de la
    // respuesta JSON.
    const codigos = Array.from({ length: 8 }, (_, i) => `DIN-2026-AAAA000${i + 1}`);

    const { subject, text } = textoAvisoPurga({ total: codigos.length, codigos });

    expect(subject).toContain("8 reserva(s)");
    for (const codigo of codigos) expect(text).toContain(`- ${codigo}`);
    expect(text).toContain("Total: 8.");
  });
});
