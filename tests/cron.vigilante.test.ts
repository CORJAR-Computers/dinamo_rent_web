import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Vigilante de las tareas programadas (`/api/cron/vigilante`) y registro de la
 * última ejecución de cada tarea (`cronEjecuciones.ts`).
 *
 * Se prueba sin red: la base es un almacén en memoria y el `fetch` del correo
 * es de mentira. Lo que importa: que una tarea que falla, que no corre en más de
 * 26 h o que nunca corrió produzca alerta y correo, que las tres correctas no
 * manden nada, y que el registro nunca tumbe a la tarea que lo escribe.
 */

type Obj = Record<string, unknown>;

const state = vi.hoisted(() => ({
  filas: [] as Array<{
    tarea: string;
    ultimaEn: Date;
    ok: boolean;
    error: string | null;
  }>,
  fallaFind: false,
  upserts: [] as Obj[],
}));

vi.mock("#lib/server/db.js", () => ({
  db: {
    cronEjecucion: {
      findMany: async (args: Obj) => {
        if (state.fallaFind) throw new Error("base caída");
        const where = args.where as { tarea?: { in?: string[] } };
        const dentro = where?.tarea?.in;
        return state.filas.filter((fila) => !dentro || dentro.includes(fila.tarea));
      },
    },
  },
}));

const { GET, config } =
  (await import("../src/routes/api/cron/vigilante/+server.js")) as unknown as {
    GET: (ctx: unknown) => Promise<Response>;
    config: { maxDuration: number };
  };
const { registrarEjecucion, revisarTareas, UMBRAL_ALERTA_HORAS, TAREAS_CRON } =
  await import("../src/lib/server/cronEjecuciones.js");
const { textoAvisoCron } = await import("../src/lib/server/avisosCron.js");

const CRON_SECRET = "cron-secret-pruebas";
const HORA = 60 * 60 * 1000;

/** Instante fijo para las pruebas de la librería. */
const AHORA = new Date("2026-12-16T09:00:00.000Z");

type PrismaCron = Parameters<typeof revisarTareas>[0];

type Respuesta = {
  ok: boolean;
  error?: string;
  alertas?: Array<{ tarea: string; ruta: string; motivo: string; error: string | null }>;
  avisoEnviado?: boolean;
};

function fila(tarea: string, horasAtras: number, ok = true, error: string | null = null) {
  return { tarea, ultimaEn: new Date(Date.now() - horasAtras * HORA), ok, error };
}

async function correr(
  headers: Record<string, string> = { authorization: `Bearer ${CRON_SECRET}` },
): Promise<{ status: number; body: Respuesta }> {
  const url = new URL("http://localhost/api/cron/vigilante");
  const respuesta = await GET({ request: new Request(url, { headers }), url });
  return { status: respuesta.status, body: (await respuesta.json()) as Respuesta };
}

function conResend() {
  process.env.RESEND_API_KEY = "re_de_pruebas";
  process.env.AVISO_PURGA_FROM = "Dynamo <avisos@example.com>";
  process.env.AVISO_PURGA_EMAIL = "mostrador@example.com";
}

/** Cliente mínimo de la librería sobre el almacén de la prueba (sin importar el mock). */
function clientePrueba(): PrismaCron {
  return {
    cronEjecucion: {
      findMany: async (args: Obj) => {
        const where = args.where as { tarea?: { in?: string[] } };
        return state.filas
          .filter((fila) => !where?.tarea?.in || where.tarea.in.includes(fila.tarea))
          .map((fila) => ({ ...fila }));
      },
      upsert: async (args: Obj) => {
        state.upserts.push(args);
        return args;
      },
    },
  } as unknown as PrismaCron;
}

beforeEach(() => {
  process.env.CRON_SECRET = CRON_SECRET;
  state.filas.length = 0;
  state.upserts.length = 0;
  state.fallaFind = false;
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete process.env.RESEND_API_KEY;
  delete process.env.AVISO_PURGA_FROM;
  delete process.env.AVISO_PURGA_EMAIL;
});

describe("revisarTareas — qué cuenta como problema", () => {
  it("las tres tareas correctas y recientes no dan ninguna alerta", async () => {
    for (const tarea of TAREAS_CRON) state.filas.push(fila(tarea, 3));

    expect(await revisarTareas(clientePrueba(), AHORA)).toHaveLength(0);
  });

  it("una tarea con la última ejecución fallida alerta por fallo, con el error", async () => {
    state.filas.push(
      { tarea: "purgar-fotos", ultimaEn: AHORA, ok: false, error: "base caída" },
      { tarea: "sync-feed-health", ultimaEn: AHORA, ok: true, error: null },
      { tarea: "p2p-check-pending", ultimaEn: AHORA, ok: true, error: null },
    );

    const alertas = await revisarTareas(clientePrueba(), AHORA);

    expect(alertas).toHaveLength(1);
    expect(alertas[0]).toMatchObject({
      tarea: "purgar-fotos",
      ruta: "/api/cron/purgar-fotos",
      motivo: "fallo",
      error: "base caída",
    });
  });

  it("una tarea que lleva más de 26 horas sin correr alerta por atrasada", async () => {
    state.filas.push(
      { tarea: "purgar-fotos", ultimaEn: new Date(AHORA.getTime() - 24 * HORA), ok: true, error: null },
      { tarea: "sync-feed-health", ultimaEn: new Date(AHORA.getTime() - 25 * HORA), ok: true, error: null },
      { tarea: "p2p-check-pending", ultimaEn: new Date(AHORA.getTime() - 27 * HORA), ok: true, error: null },
    );

    const alertas = await revisarTareas(clientePrueba(), AHORA);

    expect(alertas).toHaveLength(1);
    expect(alertas[0]).toMatchObject({
      tarea: "p2p-check-pending",
      motivo: "atrasada",
      error: null,
    });
    expect(UMBRAL_ALERTA_HORAS).toBe(26);
  });

  it("justo en el umbral de 26 h no alerta", async () => {
    for (const tarea of TAREAS_CRON) {
      state.filas.push({ tarea, ultimaEn: new Date(AHORA.getTime() - 26 * HORA), ok: true, error: null });
    }

    expect(await revisarTareas(clientePrueba(), AHORA)).toHaveLength(0);
  });

  it("una tarea sin ningún registro alerta por sin_ejecucion", async () => {
    state.filas.push(
      { tarea: "purgar-fotos", ultimaEn: AHORA, ok: true, error: null },
      { tarea: "sync-feed-health", ultimaEn: AHORA, ok: true, error: null },
    );

    const alertas = await revisarTareas(clientePrueba(), AHORA);

    expect(alertas).toHaveLength(1);
    expect(alertas[0]).toMatchObject({
      tarea: "p2p-check-pending",
      ruta: "/api/cron/p2p-check-pending",
      motivo: "sin_ejecucion",
      ultimaEn: null,
      error: null,
    });
  });
});

describe("registrarEjecucion — la tarea deja su última corrida", () => {
  it("hace upsert por tarea con la hora y el resultado", async () => {
    const primera = new Date("2026-12-15T06:00:00Z");
    const segunda = new Date("2026-12-16T06:00:00Z");

    await registrarEjecucion(clientePrueba(), "purgar-fotos", { ok: true }, primera);
    await registrarEjecucion(clientePrueba(), "purgar-fotos", { ok: false, error: "falló" }, segunda);

    expect(state.upserts).toHaveLength(2);
    expect(state.upserts[0]).toMatchObject({
      where: { tarea: "purgar-fotos" },
      create: { tarea: "purgar-fotos", ultimaEn: primera, ok: true, error: null },
    });
    expect(state.upserts[1]).toMatchObject({
      update: { ultimaEn: segunda, ok: false, error: "falló" },
    });
  });

  it("recorta un error muy largo a 500 caracteres", async () => {
    await registrarEjecucion(
      clientePrueba(),
      "sync-feed-health",
      { ok: false, error: "x".repeat(2000) },
      AHORA,
    );

    const upsert = state.upserts[0] as { update: { error: string } };
    expect(upsert.update.error).toHaveLength(500);
  });

  it("si la escritura falla deja el error en el log y no lanza", async () => {
    const prisma = {
      cronEjecucion: {
        upsert: async () => {
          throw new Error("base caída");
        },
      },
    } as unknown as PrismaCron;

    await expect(registrarEjecucion(prisma, "purgar-fotos", { ok: true }, AHORA)).resolves.toBeUndefined();
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("No se pudo registrar"),
      "purgar-fotos",
      expect.anything(),
    );
  });
});

describe("GET /api/cron/vigilante", () => {
  it("exige la auth de cron y no consulta ni manda correo sin ella", async () => {
    state.filas.push(fila("purgar-fotos", 30));

    const { status, body } = await correr({});

    expect(status).toBe(401);
    expect(body.ok).toBe(false);
  });

  it("sin problemas responde 200, sin alertas y sin correo", async () => {
    conResend();
    const envios: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      envios.push(String(url));
      return new Response(null, { status: 200 });
    });
    for (const tarea of TAREAS_CRON) state.filas.push(fila(tarea, 2));

    const { status, body } = await correr();

    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.alertas).toEqual([]);
    expect(body.avisoEnviado).toBe(false);
    expect(envios).toHaveLength(0);
  });

  it("manda un correo que nombra la tarea, el motivo y el error", async () => {
    conResend();
    const envios: Obj[] = [];
    vi.stubGlobal("fetch", async (url: string, init: { body?: string }) => {
      envios.push({ url: String(url), cuerpo: JSON.parse(String(init.body)) });
      return new Response(null, { status: 200 });
    });
    state.filas.push(
      fila("purgar-fotos", 2, false, "timeout"),
      fila("sync-feed-health", 2),
      fila("p2p-check-pending", 30),
    );

    const { body } = await correr();

    expect(body.ok).toBe(true);
    expect(body.alertas).toHaveLength(2);
    expect(body.alertas?.map((a) => a.tarea).sort()).toEqual(["p2p-check-pending", "purgar-fotos"]);
    expect(body.avisoEnviado).toBe(true);
    expect(envios).toHaveLength(1);
    expect(envios[0].url).toBe("https://api.resend.com/emails");
    const cuerpo = envios[0].cuerpo as { to: string[]; subject: string; text: string };
    expect(cuerpo.to).toEqual(["mostrador@example.com"]);
    expect(cuerpo.subject).toContain("2");
    expect(cuerpo.text).toContain("purgar-fotos");
    expect(cuerpo.text).toContain("falló");
    expect(cuerpo.text).toContain("timeout");
    expect(cuerpo.text).toContain("no corre desde hace más de 26 horas");
  });

  it("sin configuración de correo lanza las alertas en el JSON pero no envía", async () => {
    state.filas.push(fila("purgar-fotos", 30));

    const { body } = await correr();

    expect(body.alertas).toHaveLength(3);
    expect(body.avisoEnviado).toBe(false);
  });

  it("si la base falla responde 500", async () => {
    state.fallaFind = true;

    const { status, body } = await correr();

    expect(status).toBe(500);
    expect(body.ok).toBe(false);
  });

  it("declara un maxDuration corto para leer y avisar", () => {
    expect(config.maxDuration).toBeGreaterThanOrEqual(5);
    expect(config.maxDuration).toBeLessThanOrEqual(60);
  });
});

describe("textoAvisoCron", () => {
  it("nombra cada problema con su ruta y la última ejecución", () => {
    const { subject, text } = textoAvisoCron([
      {
        tarea: "purgar-fotos",
        ruta: "/api/cron/purgar-fotos",
        motivo: "fallo",
        ultimaEn: "2026-12-16T06:00:00.000Z",
        error: "base caída",
      },
      {
        tarea: "p2p-check-pending",
        ruta: "/api/cron/p2p-check-pending",
        motivo: "sin_ejecucion",
        ultimaEn: null,
        error: null,
      },
    ]);

    expect(subject).toBe("Tareas programadas con problemas: 2");
    expect(text).toContain("/api/cron/purgar-fotos");
    expect(text).toContain("la última ejecución falló");
    expect(text).toContain("base caída");
    expect(text).toContain("sin registro");
    expect(text).toContain("no se ha ejecutado nunca");
  });
});
