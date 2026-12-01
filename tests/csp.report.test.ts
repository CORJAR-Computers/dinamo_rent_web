import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `POST /api/csp-report` — informes de violaciones de la CSP.
 *
 * El contrato del endpoint es que **nunca falla**: responde 204 se entienda o no
 * el cuerpo, porque un 4xx invita al navegador a reintentar y llena los logs de
 * la nada. Lo que sí cambia es si deja una línea en los logs, y eso es lo que se
 * comprueba aquí:
 *  - Formato antiguo `{"csp-report": {…}}` en kebab-case y Reporting API
 *    (`application/reports+json`, lista de objetos con `body` en camelCase).
 *  - Cuerpo por encima de 16 KB: se descarta sin leerlo y sin registrar nada.
 *  - JSON inválido: 204 sin log.
 *  - Topes de diez informes por petición y 120 por minuto: lo que sobra se
 *    descarta sin escribir, que es lo que impide usar el endpoint para inflar
 *    logs. Pasado el tope se sigue respondiendo 204.
 */

type PostHandler = (ctx: unknown) => Promise<Response>;

type Avisos = { mock: { calls: unknown[][] } };

const RUTA = "http://localhost/api/csp-report";
const PREFIJO_LOG = "[csp] violación bloqueada: ";
/** `MAX_INFORMES_POR_MINUTO` del endpoint, que no se exporta. */
const POR_MINUTO = 120;
const LIMITE_CUERPO = 16 * 1024;

const { POST } = (await import("../src/routes/api/csp-report/+server.js")) as unknown as {
  POST: PostHandler;
};

let avisos: Avisos;

beforeEach(() => {
  avisos = vi
    .spyOn(console, "warn")
    .mockImplementation(() => {}) as unknown as Avisos;
});

function peticion(
  cuerpo: string,
  cabeceras: Record<string, string> = {},
): Request {
  return new Request(RUTA, {
    method: "POST",
    headers: { "content-type": "application/json", ...cabeceras },
    body: cuerpo,
  });
}

function enviar(request: Request): Promise<Response> {
  return POST({ request });
}

/** Lo que el endpoint escribió en `console.warn`, ya parseado. */
function informes(): Record<string, string>[] {
  return avisos.mock.calls.map(([linea]) => {
    const texto = String(linea);
    expect(texto.startsWith(PREFIJO_LOG)).toBe(true);
    return JSON.parse(texto.slice(PREFIJO_LOG.length)) as Record<string, string>;
  });
}

/** Cuerpo que llega troceado, sin `content-length`: el caso de un cliente real. */
function peticionEnFlujo(cuerpo: string): Request {
  const datos = new TextEncoder().encode(cuerpo);
  const flujo = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(datos);
      controller.close();
    },
  });
  return new Request(RUTA, {
    method: "POST",
    body: flujo,
    duplex: "half",
  } as RequestInit);
}

describe("POST /api/csp-report — formatos aceptados", () => {
  it("registra un informe en el formato antiguo y responde 204", async () => {
    const respuesta = await enviar(
      peticion(
        JSON.stringify({
          "csp-report": {
            "effective-directive": "img-src",
            "blocked-uri": "https://tracker.example/pixel.gif",
            // La query puede llevar el código de reserva: no debe llegar al log.
            "document-uri":
              "https://www.dinamorentacar.co/reservas?code=DIN-2026-0001",
            "source-file": "https://www.dinamorentacar.co/app.js",
            "script-sample": "x".repeat(500),
            "original-policy": "default-src 'self'",
          },
        }),
      ),
    );

    expect(respuesta.status).toBe(204);

    const registrados = informes();
    expect(registrados).toHaveLength(1);
    expect(registrados[0]).toEqual({
      directiva: "img-src",
      bloqueado: "https://tracker.example/pixel.gif",
      documento: "https://www.dinamorentacar.co/reservas",
      origen: "https://www.dinamorentacar.co/app.js",
      muestra: "x".repeat(100),
    });
  });

  it("acepta el array de application/reports+json y normaliza camelCase", async () => {
    const respuesta = await enviar(
      peticion(
        JSON.stringify([
          {
            type: "csp-violation",
            body: {
              effectiveDirective: "script-src-elem",
              blockedURL: "inline",
              documentURL: "https://www.dinamorentacar.co/admin?token=secreto",
              sourceFile: "https://www.dinamorentacar.co/_app/start.js",
              sample: "alert(1)",
              disposition: "enforce",
            },
          },
          {
            type: "csp-violation",
            body: {
              effectiveDirective: "connect-src",
              blockedURL: "https://api.example/collect",
            },
          },
        ]),
        { "content-type": "application/reports+json" },
      ),
    );

    expect(respuesta.status).toBe(204);

    const registrados = informes();
    // Cada entrada del array es una violación: dos informes, dos líneas.
    expect(registrados).toHaveLength(2);
    expect(registrados[0]).toEqual({
      directiva: "script-src-elem",
      bloqueado: "inline",
      documento: "https://www.dinamorentacar.co/admin",
      origen: "https://www.dinamorentacar.co/_app/start.js",
      muestra: "alert(1)",
    });
    // Sin `document` el campo queda vacío: al log no llega un `undefined`.
    expect(registrados[1]).toEqual({
      directiva: "connect-src",
      bloqueado: "https://api.example/collect",
      documento: "",
      origen: "",
      muestra: "",
    });
  });

  it("recorta a diez informes por petición", async () => {
    // `MAX_INFORMES_POR_PETICION`: doce violaciones válidas, un tope de diez.
    const doce = Array.from({ length: 12 }, (_, i) => ({
      type: "csp-violation",
      body: {
        effectiveDirective: "img-src",
        blockedURL: `https://tracker.example/${i}.gif`,
      },
    }));

    const respuesta = await enviar(
      peticion(JSON.stringify(doce), {
        "content-type": "application/reports+json",
      }),
    );

    expect(respuesta.status).toBe(204);

    // Doce en la petición, diez en el log: el resto no se procesa.
    expect(informes()).toHaveLength(10);
  });
});

describe("POST /api/csp-report — cuerpo que no se procesa", () => {
  it("descarta un cuerpo de más de 16 KB aunque sea JSON válido", async () => {
    const informe = JSON.stringify({
      "csp-report": {
        "effective-directive": "img-src",
        "blocked-uri": "https://tracker.example/pixel.gif",
        "script-sample": "y".repeat(20 * 1024),
      },
    });
    expect(informe.length).toBeGreaterThan(LIMITE_CUERPO);

    const respuesta = await enviar(peticionEnFlujo(informe));

    expect(respuesta.status).toBe(204);
    // No se llegó a parsear: el informe válido no aparece en los logs.
    expect(informes()).toHaveLength(0);
  });

  it("un JSON inválido responde 204 sin registrar nada", async () => {
    const respuesta = await enviar(peticion('{"csp-report": {"blocked-uri":'));

    expect(respuesta.status).toBe(204);
    expect(informes()).toHaveLength(0);
  });

  it("un informe sin directiva ni recurso bloqueado no deja línea", async () => {
    // `normalizar` devuelve null cuando no hay nada accionable: un `{}` no debe
    // producir una línea vacía que ensucie la búsqueda en los logs.
    const respuesta = await enviar(
      peticion(JSON.stringify({ "csp-report": {} })),
    );

    expect(respuesta.status).toBe(204);
    expect(informes()).toHaveLength(0);
  });
});

describe("POST /api/csp-report — límite por minuto", () => {
  it("pasado el tope sigue respondiendo 204 pero deja de escribir", async () => {
    // Módulo recién importado: la ventana de un minuto vive en el módulo y los
    // tests de arriba ya la habrían consumido.
    vi.resetModules();
    const { POST: post } = (await import(
      "../src/routes/api/csp-report/+server.js"
    )) as unknown as { POST: PostHandler };

    const valido = () =>
      peticion(
        JSON.stringify({
          "csp-report": {
            "effective-directive": "img-src",
            "blocked-uri": "https://tracker.example/pixel.gif",
          },
        }),
      );

    for (let i = 0; i < POR_MINUTO; i += 1) {
      const respuesta = await post({ request: valido() });
      expect(respuesta.status).toBe(204);
    }
    expect(informes()).toHaveLength(POR_MINUTO);

    // El informe 121 es válido, pero la ventana ya está agotada.
    const sobrante = await post({ request: valido() });

    expect(sobrante.status).toBe(204);
    expect(informes()).toHaveLength(POR_MINUTO);
  });
});
