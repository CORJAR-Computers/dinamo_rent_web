import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DIAS_RETENCION_FOTOS,
  DIAS_RETENCION_MAXIMA,
  RECLAMO_AVISO_MS,
  corteDeRetencion,
  corteDelTope,
  wherePurgable,
} from "../src/lib/server/purgaFotos.js";
import { crearPrismaFalso, type Fila } from "./helpers/fakePrisma.js";

/**
 * Cron de purga de las fotos del expediente (`/api/cron/purgar-fotos`).
 *
 * Lo que se comprueba es la regla, no el SQL: el Prisma de mentira compartido
 * evalúa el `where` con la lógica de tres valores de Postgres, así que un
 * filtro mal escrito (por ejemplo, uno que casara con columnas nulas o vacías)
 * se vería aquí.
 *
 * Las reservas de prueba llevan las fotos en claro. Da igual: la purga usa
 * `dbSinPii` y no descifra nada, solo escribe `NULL`.
 *
 * La retención se cuenta desde la devolución real (`returnedAt`) cuando existe
 * y desde la prevista (`returnDate`) cuando es nula: `COALESCE(returnedAt,
 * returnDate)`. Los dos caminos están cubiertos abajo.
 */

const { crudo, store, escrituras, limpiar } = crearPrismaFalso();

// La purga lee con `dbSinPii` y registra la ejecución con `db` (mismo almacén).
vi.mock("#lib/server/db.js", () => ({ db: crudo, dbSinPii: crudo }));

const { GET, config } =
  (await import("../src/routes/api/cron/purgar-fotos/+server.js")) as unknown as {
    GET: (ctx: unknown) => Promise<Response>;
    config: { maxDuration: number };
  };

const DIA = 24 * 60 * 60 * 1000;
const CRON_SECRET = "cron-secret-pruebas";

/** Una fecha de hace `dias` días (o dentro de `dias`, si es negativa). */
function hace(dias: number): Date {
  return new Date(Date.now() - dias * DIA);
}

function foto(relleno: string): string {
  return `data:image/webp;base64,${relleno.repeat(32)}`;
}

const FOTOS = {
  docPhotoUrl: foto("QUJD"),
  licensePhotoUrl: foto("REVGRw"),
  signatureDataUrl: foto("U0lHTkFUVVJF"),
};

type Respuesta = {
  ok: boolean;
  error?: string;
  dias: number;
  corte: string;
  lote: number;
  dryRun: boolean;
  pasadas: number;
  pendientesIniciales: number;
  procesadas: number;
  purgadas: number;
  purgadasPorTope: number;
  restantes: number;
  completada: boolean;
  muestra: string[];
  avisoTope: number;
  muestraAviso: string[];
  avisoEnviado: boolean;
};

let ordinal = 0;

/** Reserva con la forma mínima que mira la purga. */
function reserva(extra: Fila): Fila {
  ordinal += 1;
  return {
    id: `res_${ordinal}`,
    code: `DIN-2026-${String(ordinal).padStart(5, "0")}`,
    status: "FINALIZADA",
    customerName: "Ana",
    customerLastname: "Pérez",
    customerIdNumber: "1020304050",
    returnDate: hace(200),
    returnedAt: null,
    docPhotoUrl: null,
    licensePhotoUrl: null,
    signatureDataUrl: null,
    ...extra,
  };
}

async function correr(
  params = "",
  headers: Record<string, string> = { authorization: `Bearer ${CRON_SECRET}` },
): Promise<{ status: number; body: Respuesta }> {
  const url = new URL(`http://localhost/api/cron/purgar-fotos${params}`);
  const respuesta = await GET({
    request: new Request(url, { headers }),
    url,
  });
  return {
    status: respuesta.status,
    body: (await respuesta.json()) as Respuesta,
  };
}

function sinFotos(fila: Fila): boolean {
  return (
    fila.docPhotoUrl === null &&
    fila.licensePhotoUrl === null &&
    fila.signatureDataUrl === null
  );
}

beforeEach(() => {
  process.env.CRON_SECRET = CRON_SECRET;
  delete process.env.DESKTOP_SYNC_TOKEN;
  limpiar();
  ordinal = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete process.env.RESEND_API_KEY;
  delete process.env.AVISO_PURGA_FROM;
  delete process.env.AVISO_PURGA_EMAIL;
});

describe("GET /api/cron/purgar-fotos — limite de la funcion", () => {
  it("declara un maxDuration holgado sobre el presupuesto interno de 25 s", () => {
    // El bucle corta a los 25 s, pero una pasada que empiece en ese filo todavía
    // tiene que terminar y responder. Con el limite por defecto de la funcion
    // la corrida moria antes y el cron quedaba en 504 sin avisar de la cola.
    expect(config.maxDuration).toBeGreaterThanOrEqual(30);
    // Y no se pide mas de lo que permite el plan (Hobby: 300 s por invocacion).
    expect(config.maxDuration).toBeLessThanOrEqual(300);
  });
});

describe("GET /api/cron/purgar-fotos — autorización", () => {
  it("exige la auth de cron y no toca nada sin ella", async () => {
    store.reservations.push(reserva({ ...FOTOS }));

    const { status, body } = await correr("", {});

    expect(status).toBe(401);
    expect(body.ok).toBe(false);
    expect(body.error).toMatch(/no autorizado/i);
    expect(escrituras.reservation).toBe(0);
    expect(store.reservations[0].docPhotoUrl).toBe(FOTOS.docPhotoUrl);
  });

  it("rechaza un bearer que no es el secreto, incluso en dryRun", async () => {
    store.reservations.push(reserva({ ...FOTOS }));

    const { status } = await correr("?dryRun=true", {
      authorization: "Bearer otro-secreto",
    });

    expect(status).toBe(401);
    expect(escrituras.reservation).toBe(0);
    expect(store.reservations[0].signatureDataUrl).toBe(
      FOTOS.signatureDataUrl,
    );
  });
});

describe("GET /api/cron/purgar-fotos — simulación", () => {
  it("cuenta y deja una muestra de códigos sin escribir nada", async () => {
    store.reservations.push(reserva({ ...FOTOS }));

    const { status, body } = await correr("?dryRun=true");

    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.dryRun).toBe(true);
    expect(body.dias).toBe(DIAS_RETENCION_FOTOS);
    // El corte es una fecha, no el reloj: se puede comprobar sin flakear.
    const margen = Math.abs(
      new Date(body.corte).getTime() - corteDeRetencion(new Date()).getTime(),
    );
    expect(margen).toBeLessThan(60_000);

    expect(body.pendientesIniciales).toBe(1);
    expect(body.procesadas).toBe(1);
    expect(body.purgadas).toBe(0);
    // Sin escribir, lo pendiente sigue pendiente: es lo que anuncia la simulación.
    expect(body.restantes).toBe(1);
    expect(body.completada).toBe(false);
    expect(body.muestra).toEqual(["DIN-2026-00001"]);

    expect(escrituras.reservation).toBe(0);
    expect(store.reservations[0].docPhotoUrl).toBe(FOTOS.docPhotoUrl);
    expect(store.reservations[0].signatureDataUrl).toBe(
      FOTOS.signatureDataUrl,
    );
  });

  it("aplicar hace exactamente lo que anunció la simulación", async () => {
    store.reservations.push(reserva({ ...FOTOS }));

    const simulacion = await correr("?dryRun=true");
    const real = await correr();

    expect(real.body.dryRun).toBe(false);
    expect(real.body.purgadas).toBe(simulacion.body.pendientesIniciales);
    expect(real.body.restantes).toBe(0);
    expect(real.body.completada).toBe(true);
    expect(sinFotos(store.reservations[0])).toBe(true);
  });
});

describe("GET /api/cron/purgar-fotos — qué se borra y qué no", () => {
  it("borra las tres fotos y deja intacto el resto del expediente", async () => {
    store.reservations.push(reserva({ ...FOTOS }));

    await correr();

    const fila = store.reservations[0] as Fila;
    expect(sinFotos(fila)).toBe(true);
    // La firma entra igual que el documento y la licencia.
    expect(fila.signatureDataUrl).toBeNull();
    // Lo que no es imagen no se toca: el expediente sigue para contabilidad.
    expect(fila.customerName).toBe("Ana");
    expect(fila.customerLastname).toBe("Pérez");
    expect(fila.customerIdNumber).toBe("1020304050");
    expect(fila.status).toBe("FINALIZADA");
  });

  it("usa la devolución real cuando existe, aunque la prevista sea reciente", async () => {
    // Devuelta hace 120 días: fuera de retención. La fecha pactada era de hace
    // 10 días, así que un corte solo por `returnDate` la dejaría pasar.
    store.reservations.push(
      reserva({ ...FOTOS, code: "DIN-TARDE", returnDate: hace(10), returnedAt: hace(120) }),
    );

    const { body } = await correr();

    expect(body.pendientesIniciales).toBe(1);
    expect(body.purgadas).toBe(1);
    expect(body.muestra).toEqual(["DIN-TARDE"]);
    expect(sinFotos(store.reservations[0])).toBe(true);
  });

  it("la devolución real reciente protege aunque la prevista sea vieja", async () => {
    // Pactada hace 200 días, devuelta hace 10: aún dentro de los 90 días desde
    // la devolución real, así que no se toca.
    store.reservations.push(
      reserva({ ...FOTOS, code: "DIN-DEVUELTA", returnDate: hace(200), returnedAt: hace(10) }),
    );

    const { body } = await correr();

    expect(body.pendientesIniciales).toBe(0);
    expect(body.purgadas).toBe(0);
    expect(escrituras.reservation).toBe(0);
    expect(store.reservations[0].docPhotoUrl).toBe(FOTOS.docPhotoUrl);
  });

  it("no purga una reserva EN_CURSO sin devolución reportada", async () => {
    // El coche no ha vuelto: la fecha pactada ya pasó hace 150 días, pero la
    // foto es la única forma de saber quién lo tiene. Se queda.
    store.reservations.push(
      reserva({
        ...FOTOS,
        code: "DIN-EN-CURSO",
        status: "EN_CURSO",
        returnDate: hace(150),
        returnedAt: null,
      }),
    );

    const { body } = await correr();

    expect(body.pendientesIniciales).toBe(0);
    expect(body.purgadas).toBe(0);
    expect(escrituras.reservation).toBe(0);
    expect(store.reservations[0].docPhotoUrl).toBe(FOTOS.docPhotoUrl);
    expect(store.reservations[0].signatureDataUrl).toBe(FOTOS.signatureDataUrl);
  });

  it("purga una reserva EN_CURSO si el ERP ya reportó la devolución", async () => {
    // El estado se quedó atrás, pero la devolución es un hecho: manda el reloj
    // real, así que la retención de 90 días ya se cumplió.
    store.reservations.push(
      reserva({
        ...FOTOS,
        code: "DIN-CERRADA-TARDE",
        status: "EN_CURSO",
        returnDate: hace(200),
        returnedAt: hace(120),
      }),
    );

    const { body } = await correr();

    expect(body.purgadas).toBe(1);
    expect(body.muestra).toEqual(["DIN-CERRADA-TARDE"]);
    expect(sinFotos(store.reservations[0])).toBe(true);
  });

  it("la exclusión de EN_CURSO no frena al resto de estados", async () => {
    // Misma antigüedad, distinto estado: solo se saltan las que siguen en curso.
    store.reservations.push(
      reserva({ ...FOTOS, code: "DIN-EN-CURSO", status: "EN_CURSO", returnDate: hace(150) }),
      reserva({ ...FOTOS, code: "DIN-FINALIZADA", status: "FINALIZADA", returnDate: hace(150) }),
    );

    const { body } = await correr();

    expect(body.pendientesIniciales).toBe(1);
    expect(body.purgadas).toBe(1);
    expect(body.muestra).toEqual(["DIN-FINALIZADA"]);
    expect(store.reservations[0].docPhotoUrl).toBe(FOTOS.docPhotoUrl);
    expect(sinFotos(store.reservations[1])).toBe(true);
  });

  it("purga una EN_CURSO sin devolución cuando la fecha pactada pasa de 365 días", async () => {
    // Red de seguridad: una reserva que nunca se cierra no guarda la foto para
    // siempre. A los 365 días de la fecha pactada se purga aunque siga EN_CURSO.
    store.reservations.push(
      reserva({
        ...FOTOS,
        code: "DIN-EN-CURSO-VIEJA",
        status: "EN_CURSO",
        returnDate: hace(DIAS_RETENCION_MAXIMA + 1),
        returnedAt: null,
      }),
    );

    const { body } = await correr();

    expect(body.pendientesIniciales).toBe(1);
    expect(body.purgadas).toBe(1);
    expect(body.muestra).toEqual(["DIN-EN-CURSO-VIEJA"]);
    expect(sinFotos(store.reservations[0])).toBe(true);
  });

  it("cuenta aparte las fotos que se llevó el tope", async () => {
    // Una por el tope y otra por los 90 días: el contador solo marca la primera.
    store.reservations.push(
      reserva({
        ...FOTOS,
        code: "DIN-EN-CURSO-VIEJA",
        status: "EN_CURSO",
        returnDate: hace(366),
        returnedAt: null,
      }),
      reserva({
        ...FOTOS,
        code: "DIN-CERRADA-VIEJA",
        status: "FINALIZADA",
        returnDate: hace(366),
        returnedAt: null,
      }),
    );

    const { body } = await correr();

    expect(body.purgadas).toBe(2);
    expect(body.purgadasPorTope).toBe(1);
    expect(sinFotos(store.reservations[0])).toBe(true);
    expect(sinFotos(store.reservations[1])).toBe(true);
  });

  it("deja el contador del tope a cero en simulación y en la purga normal", async () => {
    store.reservations.push(
      reserva({
        ...FOTOS,
        code: "DIN-EN-CURSO-VIEJA",
        status: "EN_CURSO",
        returnDate: hace(366),
        returnedAt: null,
      }),
    );

    const simulacion = await correr("?dryRun=true");
    expect(simulacion.body.purgadasPorTope).toBe(0);

    // Con devolución reportada manda el reloj real, no el tope.
    store.reservations[0].returnedAt = hace(120);
    const real = await correr();

    expect(real.body.purgadas).toBe(1);
    expect(real.body.purgadasPorTope).toBe(0);
  });

  it("deja una línea de log cuando el tope borra fotos y calla cuando no", async () => {
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => {});
    const lineasDelTope = () =>
      aviso.mock.calls
        .map((llamada) => String(llamada[0]))
        .filter((linea) => linea.includes("cayeron solo por el tope"));

    // Purga normal: nada que avisar del tope.
    store.reservations.push(
      reserva({
        ...FOTOS,
        code: "DIN-CERRADA",
        status: "FINALIZADA",
        returnDate: hace(150),
      }),
    );
    expect((await correr()).body.purgadasPorTope).toBe(0);
    expect(lineasDelTope()).toEqual([]);

    // Una que solo cae por el tope: una línea, con el caso nombrado.
    store.reservations.push(
      reserva({
        ...FOTOS,
        code: "DIN-EN-CURSO-VIEJA",
        status: "EN_CURSO",
        returnDate: hace(366),
        returnedAt: null,
      }),
    );
    const { body } = await correr();

    expect(body.purgadas).toBe(1);
    expect(body.purgadasPorTope).toBe(1);
    const lineas = lineasDelTope();
    expect(lineas).toHaveLength(1);
    expect(lineas[0]).toContain("1 reserva(s) cayeron solo por el tope de 365 días");
    expect(lineas[0]).toContain("la foto puede ser la única forma");

    // El contador no se arrastra entre corridas: la siguiente vuelve a cero.
    const siguiente = await correr();
    expect(siguiente.body.purgadas).toBe(0);
    expect(siguiente.body.purgadasPorTope).toBe(0);
    expect(lineasDelTope()).toHaveLength(1);
  });

  it("purga por el tope una fila con returnedAt en el futuro", async () => {
    // Reloj del mostrador adelantado (o dato editado a mano): la devolución
    // «ocurre» dentro de 30 días. Sin la rama del tope no cumpliría ninguna
    // condición y las fotos se quedarían para siempre.
    store.reservations.push(
      reserva({
        ...FOTOS,
        code: "DIN-FUTURO",
        status: "EN_CURSO",
        returnDate: hace(400),
        returnedAt: hace(-30),
      }),
    );

    const { body } = await correr();

    expect(body.purgadas).toBe(1);
    expect(body.purgadasPorTope).toBe(1);
    expect(body.muestra).toEqual(["DIN-FUTURO"]);
    expect(sinFotos(store.reservations[0])).toBe(true);
  });

  it("el tope manda aunque returnedAt sea reciente", async () => {
    // Devuelta hace 10 días, pero la fecha pactada fue hace 400: un año de
    // retraso no es un alquiler normal. La foto se va igual y se cuenta aparte.
    store.reservations.push(
      reserva({
        ...FOTOS,
        code: "DIN-DEVUELTA-TARDE",
        status: "EN_CURSO",
        returnDate: hace(400),
        returnedAt: hace(10),
      }),
    );

    const { body } = await correr();

    expect(body.purgadas).toBe(1);
    expect(body.purgadasPorTope).toBe(1);
    expect(sinFotos(store.reservations[0])).toBe(true);
  });

  it("no toca una devolución reciente con fecha pactada dentro del tope", async () => {
    // Control: el tope solo mira la fecha pactada. A 200 días y devuelta hace
    // 10, sigue protegida por el reloj real.
    store.reservations.push(
      reserva({
        ...FOTOS,
        code: "DIN-RECIENTE",
        status: "FINALIZADA",
        returnDate: hace(200),
        returnedAt: hace(10),
      }),
    );

    const { body } = await correr();

    expect(body.purgadas).toBe(0);
    expect(body.purgadasPorTope).toBe(0);
    expect(store.reservations[0].docPhotoUrl).toBe(FOTOS.docPhotoUrl);
  });

  it("protege la EN_CURSO sin devolución hasta el tope de 365 días", async () => {
    // 364 días: aún no llega al tope, así que sigue la regla de EN_CURSO y la
    // foto se queda.
    store.reservations.push(
      reserva({
        ...FOTOS,
        code: "DIN-EN-CURSO-TOPE",
        status: "EN_CURSO",
        returnDate: hace(DIAS_RETENCION_MAXIMA - 1),
        returnedAt: null,
      }),
    );

    const { body } = await correr();

    expect(body.pendientesIniciales).toBe(0);
    expect(body.purgadas).toBe(0);
    expect(escrituras.reservation).toBe(0);
    expect(store.reservations[0].docPhotoUrl).toBe(FOTOS.docPhotoUrl);
    expect(store.reservations[0].signatureDataUrl).toBe(FOTOS.signatureDataUrl);
  });

  it("avisa antes del tope y no borra la foto todavía", async () => {
    // 340 días desde la fecha pactada: entran en el tope en 25 días, dentro de
    // la ventana de aviso de 30. La foto sigue ahí; el cron solo la señala.
    store.reservations.push(
      reserva({
        ...FOTOS,
        code: "DIN-EN-CURSO-AVISO",
        status: "EN_CURSO",
        returnDate: hace(340),
        returnedAt: null,
      }),
    );

    const { body } = await correr();

    expect(body.avisoTope).toBe(1);
    expect(body.muestraAviso).toEqual(["DIN-EN-CURSO-AVISO"]);
    expect(body.purgadas).toBe(0);
    expect(store.reservations[0].docPhotoUrl).toBe(FOTOS.docPhotoUrl);
  });

  it("manda el aviso al correo del mostrador y no frena la purga", async () => {
    process.env.RESEND_API_KEY = "re_de_pruebas";
    process.env.AVISO_PURGA_FROM = "Dynamo <avisos@example.com>";
    process.env.AVISO_PURGA_EMAIL = "mostrador@example.com";
    const envios: { url: string; cuerpo: string }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: { body?: string }) => {
      envios.push({ url: String(url), cuerpo: String(init.body) });
      return new Response(null, { status: 200 });
    });

    store.reservations.push(
      reserva({
        ...FOTOS,
        code: "DIN-EN-CURSO-AVISO",
        status: "EN_CURSO",
        returnDate: hace(340),
        returnedAt: null,
      }),
    );

    const { body } = await correr();

    expect(body.avisoTope).toBe(1);
    expect(body.avisoEnviado).toBe(true);
    expect(envios).toHaveLength(1);
    expect(envios[0].url).toBe("https://api.resend.com/emails");
    const enviado = JSON.parse(envios[0].cuerpo) as {
      to: string[];
      subject: string;
      text: string;
    };
    expect(enviado.to).toEqual(["mostrador@example.com"]);
    expect(enviado.subject).toContain("1 reserva(s)");
    expect(enviado.text).toContain("DIN-EN-CURSO-AVISO");
    // La purga siguió su curso: esta fila no se toca, solo se avisa de ella.
    expect(body.purgadas).toBe(0);
    expect(store.reservations[0].docPhotoUrl).toBe(FOTOS.docPhotoUrl);
  });

  it("el correo lista todas las reservas del aviso y el JSON recorta a cinco", async () => {
    process.env.RESEND_API_KEY = "re_de_pruebas";
    process.env.AVISO_PURGA_FROM = "Dynamo <avisos@example.com>";
    process.env.AVISO_PURGA_EMAIL = "mostrador@example.com";
    const envios: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: { body?: string }) => {
      envios.push(String(init.body));
      return new Response(null, { status: 200 });
    });

    const codigos = Array.from({ length: 7 }, (_, i) => `DIN-AVISO-${i + 1}`);
    for (const code of codigos) {
      store.reservations.push(
        reserva({
          ...FOTOS,
          code,
          status: "EN_CURSO",
          returnDate: hace(340),
          returnedAt: null,
        }),
      );
    }

    const { body } = await correr();

    expect(body.avisoTope).toBe(7);
    expect(body.avisoEnviado).toBe(true);
    // La respuesta JSON solo lleva la muestra de cinco, como siempre.
    expect(body.muestraAviso).toHaveLength(5);
    for (const code of body.muestraAviso) expect(codigos).toContain(code);
    // El correo, en cambio, nombra las siete.
    expect(envios).toHaveLength(1);
    const enviado = JSON.parse(envios[0]) as { subject: string; text: string };
    expect(enviado.subject).toContain("7 reserva(s)");
    for (const code of codigos) expect(enviado.text).toContain(`- ${code}`);
    expect(enviado.text).toContain("Total: 7.");
  });

  it("marca la reserva al avisar y no repite el correo en la corrida siguiente", async () => {
    process.env.RESEND_API_KEY = "re_de_pruebas";
    process.env.AVISO_PURGA_FROM = "Dynamo <avisos@example.com>";
    process.env.AVISO_PURGA_EMAIL = "mostrador@example.com";
    const envios: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: { body?: string }) => {
      envios.push(String(init.body));
      return new Response(null, { status: 200 });
    });

    store.reservations.push(
      reserva({
        ...FOTOS,
        code: "DIN-AVISO-UNA-VEZ",
        status: "EN_CURSO",
        returnDate: hace(340),
        returnedAt: null,
      }),
    );

    const primera = await correr();
    expect(primera.body.avisoTope).toBe(1);
    expect(primera.body.avisoEnviado).toBe(true);
    expect(envios).toHaveLength(1);
    expect(store.reservations[0].avisoTopeEn).toBeInstanceOf(Date);

    // Segunda corrida del día siguiente: ya está avisada, no entra ni se repite.
    const segunda = await correr();
    expect(segunda.body.avisoTope).toBe(0);
    expect(segunda.body.avisoEnviado).toBe(false);
    expect(envios).toHaveLength(1);
    // Y la foto sigue ahí: avisar no borra nada.
    expect(store.reservations[0].docPhotoUrl).toBe(FOTOS.docPhotoUrl);

    // La simulación tampoco la cuenta ya: no hay nada que avisar.
    const simulacro = await correr("?dryRun=true");
    expect(simulacro.body.avisoTope).toBe(0);
    expect(simulacro.body.muestraAviso).toEqual([]);
  });

  it("si el envío falla no marca la reserva y la reintenta después", async () => {
    process.env.RESEND_API_KEY = "re_de_pruebas";
    process.env.AVISO_PURGA_FROM = "Dynamo <avisos@example.com>";
    process.env.AVISO_PURGA_EMAIL = "mostrador@example.com";
    const estados = [500, 200];
    const envios: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: { body?: string }) => {
      envios.push(String(init.body));
      return new Response(null, { status: estados.shift() ?? 200 });
    });

    store.reservations.push(
      reserva({
        ...FOTOS,
        code: "DIN-AVISO-REINTENTO",
        status: "EN_CURSO",
        returnDate: hace(340),
        returnedAt: null,
      }),
    );

    // Primer intento: el proveedor falla y la fila queda sin marca.
    const fallida = await correr();
    expect(fallida.body.avisoTope).toBe(1);
    expect(fallida.body.avisoEnviado).toBe(false);
    expect(envios).toHaveLength(1);
    expect(store.reservations[0].avisoTopeEn).toBeNull();

    // Segundo intento: ahora sí sale y queda marcada.
    const buena = await correr();
    expect(buena.body.avisoTope).toBe(1);
    expect(buena.body.avisoEnviado).toBe(true);
    expect(envios).toHaveLength(2);
    expect(store.reservations[0].avisoTopeEn).toBeInstanceOf(Date);

    // Y un tercer intento ya no repite nada.
    const ultima = await correr();
    expect(ultima.body.avisoTope).toBe(0);
    expect(envios).toHaveLength(2);
  });

  it("dos ejecuciones solapadas no mandan dos veces el aviso", async () => {
    process.env.RESEND_API_KEY = "re_de_pruebas";
    process.env.AVISO_PURGA_FROM = "Dynamo <avisos@example.com>";
    process.env.AVISO_PURGA_EMAIL = "mostrador@example.com";
    const envios: string[] = [];
    let empezarEnvio!: () => void;
    let soltarEnvio!: () => void;
    const envioEmpezado = new Promise<void>((resolver) => (empezarEnvio = resolver));
    const envioSuelto = new Promise<void>((resolver) => (soltarEnvio = resolver));
    vi.stubGlobal("fetch", async (url: string, init: { body?: string }) => {
      envios.push(String(init.body));
      empezarEnvio();
      await envioSuelto;
      return new Response(null, { status: 200 });
    });

    store.reservations.push(
      reserva({
        ...FOTOS,
        code: "DIN-AVISO-SOLAPADO",
        status: "EN_CURSO",
        returnDate: hace(340),
        returnedAt: null,
      }),
    );

    // La primera corrida reclama la reserva y se queda esperando a Resend.
    const primera = correr();
    await envioEmpezado;

    // Mientras tanto entra una segunda corrida: la reserva ya está reclamada.
    const segunda = await correr();
    expect(segunda.body.avisoTope).toBe(0);
    expect(segunda.body.avisoEnviado).toBe(false);

    soltarEnvio();
    const finalPrimera = await primera;
    expect(finalPrimera.body.avisoTope).toBe(1);
    expect(finalPrimera.body.avisoEnviado).toBe(true);
    expect(envios).toHaveLength(1);
    expect(store.reservations[0].avisoTopeEn).toBeInstanceOf(Date);
  });

  it("la ventana de reclamo es más corta que la corrida diaria", () => {
    // La corrida es cada 24 h: una ventana de una hora deja siempre libre una
    // marca huérfana en la corrida siguiente.
    expect(RECLAMO_AVISO_MS).toBeGreaterThan(0);
    expect(RECLAMO_AVISO_MS).toBeLessThan(24 * 60 * 60 * 1000);
  });

  it("avisa al día siguiente de una reserva que quedó reclamada sin enviarse", async () => {
    process.env.RESEND_API_KEY = "re_de_pruebas";
    process.env.AVISO_PURGA_FROM = "Dynamo <avisos@example.com>";
    process.env.AVISO_PURGA_EMAIL = "mostrador@example.com";
    const envios: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: { body?: string }) => {
      envios.push(String(init.body));
      return new Response(null, { status: 200 });
    });

    // La corrida de ayer reclamó la fila y murió antes de mandar el correo.
    store.reservations.push(
      reserva({
        ...FOTOS,
        code: "DIN-AVISO-RECLAMO-HUERFANO",
        status: "EN_CURSO",
        returnDate: hace(340),
        returnedAt: null,
        avisoTopeEn: hace(25 / 24),
      }),
    );

    const { body } = await correr();

    expect(body.avisoTope).toBe(1);
    expect(body.muestraAviso).toEqual(["DIN-AVISO-RECLAMO-HUERFANO"]);
    expect(body.avisoEnviado).toBe(true);
    expect(envios).toHaveLength(1);
    expect(JSON.parse(envios[0]).text).toContain("- DIN-AVISO-RECLAMO-HUERFANO");
    // La marca queda renovada con el envío de hoy: no se repite mañana.
    expect(store.reservations[0].avisoTopeEn).toBeInstanceOf(Date);
    expect(Date.now() - (store.reservations[0].avisoTopeEn as Date).getTime()).toBeLessThan(60_000);

    const siguiente = await correr();
    expect(siguiente.body.avisoTope).toBe(0);
    expect(siguiente.body.avisoEnviado).toBe(false);
    expect(envios).toHaveLength(1);
  });

  it("una marca reciente de otra corrida no se reclama hasta que vence", async () => {
    process.env.RESEND_API_KEY = "re_de_pruebas";
    process.env.AVISO_PURGA_FROM = "Dynamo <avisos@example.com>";
    process.env.AVISO_PURGA_EMAIL = "mostrador@example.com";
    const envios: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: { body?: string }) => {
      envios.push(String(init.body));
      return new Response(null, { status: 200 });
    });

    store.reservations.push(
      reserva({
        ...FOTOS,
        code: "DIN-AVISO-RECLAMO-RECIENTE",
        status: "EN_CURSO",
        returnDate: hace(340),
        returnedAt: null,
        avisoTopeEn: new Date(Date.now() - 30 * 60 * 1000),
      }),
    );

    const { body } = await correr();

    expect(body.avisoTope).toBe(0);
    expect(body.avisoEnviado).toBe(false);
    expect(envios).toHaveLength(0);
  });

  it("sin configuración de correo no marca la reserva", async () => {
    store.reservations.push(
      reserva({
        ...FOTOS,
        code: "DIN-AVISO-SIN-CORREO",
        status: "EN_CURSO",
        returnDate: hace(340),
        returnedAt: null,
      }),
    );

    const { body } = await correr();
    expect(body.avisoTope).toBe(1);
    expect(body.avisoEnviado).toBe(false);
    expect(store.reservations[0].avisoTopeEn).toBeUndefined();
  });

  it("no manda correo en simulación", async () => {
    process.env.RESEND_API_KEY = "re_de_pruebas";
    process.env.AVISO_PURGA_FROM = "Dynamo <avisos@example.com>";
    process.env.AVISO_PURGA_EMAIL = "mostrador@example.com";
    const envios: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      envios.push(String(url));
      return new Response(null, { status: 200 });
    });

    store.reservations.push(
      reserva({
        ...FOTOS,
        code: "DIN-EN-CURSO-AVISO",
        status: "EN_CURSO",
        returnDate: hace(340),
        returnedAt: null,
      }),
    );

    const { body } = await correr("?dryRun=true");

    expect(body.avisoTope).toBe(1);
    expect(body.avisoEnviado).toBe(false);
    expect(envios).toHaveLength(0);
    // La simulación tampoco marca la reserva como avisada: la corrida real
    // sigue teniendo que mandar el correo.
    expect(store.reservations[0].avisoTopeEn).toBeUndefined();
  });

  it("avisa en el log y no manda correo si otra corrida reclama parte del aviso", async () => {
    process.env.RESEND_API_KEY = "re_de_pruebas";
    process.env.AVISO_PURGA_FROM = "Dynamo <avisos@example.com>";
    process.env.AVISO_PURGA_EMAIL = "mostrador@example.com";
    const avisos = vi.spyOn(console, "warn").mockImplementation(() => {});
    const envios: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: { body?: string }) => {
      envios.push(String(init.body));
      return new Response(null, { status: 200 });
    });
    // Justo antes de que esta corrida reclame, otra ya marcó la primera fila:
    // solo consigue reclamar una de las dos y no debe mandar el correo.
    const original = crudo.reservation.updateMany;
    crudo.reservation.updateMany = async (args) => {
      crudo.reservation.updateMany = original;
      // Marca ajena reciente, con otro instante que el de esta corrida.
      store.reservations[0].avisoTopeEn = new Date(Date.now() - 5 * 60 * 1000);
      return original(args);
    };

    for (const code of ["DIN-MARCA-1", "DIN-MARCA-2"]) {
      store.reservations.push(
        reserva({
          ...FOTOS,
          code,
          status: "EN_CURSO",
          returnDate: hace(340),
          returnedAt: null,
        }),
      );
    }

    const { body } = await correr();

    expect(body.avisoTope).toBe(2);
    expect(body.avisoEnviado).toBe(false);
    expect(envios).toHaveLength(0);
    const linea = avisos.mock.calls
      .map((llamada) => String(llamada[0]))
      .find((texto) => texto.includes("Otra corrida está enviando el aviso"));
    expect(linea).toContain("1 de 2 reserva(s) reclamadas");
    // La marca ajena se respeta y la que reclamó esta corrida se suelta: así
    // la fila no queda retenida sin haberse avisado.
    expect(store.reservations[0].avisoTopeEn).toBeInstanceOf(Date);
    expect(store.reservations[1].avisoTopeEn).toBeNull();
  });

  it("no avisa fuera de la ventana ni después del tope", async () => {
    // 300 días: faltan 65 para el tope, aún no hay aviso.
    // 366 días: ya pasó el tope, así que se purga y tampoco es un aviso.
    store.reservations.push(
      reserva({
        ...FOTOS,
        code: "DIN-AUN-LEJOS",
        status: "EN_CURSO",
        returnDate: hace(300),
        returnedAt: null,
      }),
      reserva({
        ...FOTOS,
        code: "DIN-PASADO-TOPE",
        status: "EN_CURSO",
        returnDate: hace(366),
        returnedAt: null,
      }),
    );

    const { body } = await correr();

    expect(body.avisoTope).toBe(0);
    expect(body.muestraAviso).toEqual([]);
    expect(body.purgadas).toBe(1);
    expect(body.muestra).toEqual(["DIN-PASADO-TOPE"]);
    expect(store.reservations[0].docPhotoUrl).toBe(FOTOS.docPhotoUrl);
  });

  it("no avisa de una reserva cerrada: esa ya se purga por los 90 días", async () => {
    store.reservations.push(
      reserva({
        ...FOTOS,
        code: "DIN-CERRADA",
        status: "FINALIZADA",
        returnDate: hace(340),
        returnedAt: null,
      }),
    );

    const { body } = await correr();

    expect(body.avisoTope).toBe(0);
    expect(body.purgadas).toBe(1);
    expect(store.reservations[0].docPhotoUrl).toBeNull();
  });

  it("avisa también de las que caen por el tope con devolución posterior al corte", async () => {
    // La fecha pactada está a 340 días y la devolución reportada es futura: el
    // reloj real no vence nunca, pero el tope purga la foto en 25 días. Antes
    // se iba sin aviso. El control es una devolución reciente: el tope también
    // manda sobre ella, porque la fecha pactada ya cumplió el año.
    const PACTADA = hace(340);
    store.reservations.push(
      reserva({
        ...FOTOS,
        code: "DIN-DEVOLUCION-FUTURA",
        status: "EN_CURSO",
        returnDate: PACTADA,
        returnedAt: new Date(Date.now() + 120 * DIA),
      }),
      reserva({
        ...FOTOS,
        code: "DIN-DEVOLUCION-RECIENTE",
        status: "FINALIZADA",
        returnDate: PACTADA,
        returnedAt: hace(5),
      }),
    );

    const { body } = await correr();

    expect(body.avisoTope).toBe(2);
    expect(body.muestraAviso).toEqual([
      "DIN-DEVOLUCION-FUTURA",
      "DIN-DEVOLUCION-RECIENTE",
    ]);
    // Avisar no es borrar: las dos fotos siguen ahí.
    expect(body.purgadas).toBe(0);
    expect(store.reservations.every((fila) => !sinFotos(fila))).toBe(true);
  });

  it("una devolución futura con la fecha pactada ya pasada del tope se purga sin aviso", async () => {
    // Ya cruzó el tope: se borra en esta corrida, así que un correo llegaría
    // tarde. El aviso solo cubre la ventana previa.
    store.reservations.push(
      reserva({
        ...FOTOS,
        code: "DIN-FUTURA-PASADA",
        status: "EN_CURSO",
        returnDate: hace(366),
        returnedAt: new Date(Date.now() + 120 * DIA),
      }),
    );

    const { body } = await correr();

    expect(body.avisoTope).toBe(0);
    expect(body.purgadas).toBe(1);
    expect(body.purgadasPorTope).toBe(1);
    expect(store.reservations[0].docPhotoUrl).toBeNull();
  });

  it("el borde del tope es exacto: 365 días entra y un milisegundo menos no", async () => {
    // Reloj congelado: sin él, el borde de milisegundos depende de cuándo corra
    // la prueba y el caso se vuelve inestable.
    const AHORA = new Date("2026-12-07T06:00:00.000Z");
    vi.useFakeTimers({ now: AHORA, toFake: ["Date"] });
    try {
      const tope = new Date(AHORA.getTime() - DIAS_RETENCION_MAXIMA * DIA);
      store.reservations.push(
        reserva({
          ...FOTOS,
          code: "DIN-TOPE-EXACTO",
          status: "EN_CURSO",
          returnDate: tope,
          returnedAt: null,
        }),
        reserva({
          ...FOTOS,
          code: "DIN-TOPE-UN-MS",
          status: "EN_CURSO",
          returnDate: new Date(tope.getTime() + 1),
          returnedAt: null,
        }),
      );

      const { body } = await correr();

      // `lte tope`: justo 365 días entra.
      expect(body.purgadas).toBe(1);
      expect(body.purgadasPorTope).toBe(1);
      expect(body.muestra).toEqual(["DIN-TOPE-EXACTO"]);
      // Un milisegundo después sigue protegido, y ya entra en el aviso de 30 días.
      expect(body.avisoTope).toBe(1);
      expect(body.muestraAviso).toEqual(["DIN-TOPE-UN-MS"]);
      expect(store.reservations[1].docPhotoUrl).toBe(FOTOS.docPhotoUrl);
    } finally {
      vi.useRealTimers();
    }
  });

  it("el tope son exactamente 365 días antes de la devolución pactada", () => {
    // 90 días de corte más 275 de diferencia hasta el tope = 365 días.
    expect(
      corteDelTope(corteDeRetencion(new Date("2026-06-01T00:00:00.000Z"))).toISOString(),
    ).toBe("2025-06-01T00:00:00.000Z");
  });

  it("cae a la fecha pactada cuando no hay devolución real", async () => {
    // `returnedAt` nulo: manda `returnDate`, como antes de existir la devolución
    // real. Es el caso de las canceladas y de las que nunca volvieron.
    store.reservations.push(
      reserva({ ...FOTOS, code: "DIN-SIN-DEVOLUCION", returnDate: hace(120), returnedAt: null }),
    );

    const { body } = await correr();

    expect(body.purgadas).toBe(1);
    expect(body.muestra).toEqual(["DIN-SIN-DEVOLUCION"]);
    expect(sinFotos(store.reservations[0])).toBe(true);
  });

  it("no purga una fila que dejó de cumplir entre la lectura y la escritura", async () => {
    // El `updateMany` repite el `where` de la lectura. Si esa condición se
    // perdiera, bastaría con los ids leídos para arrasar filas que ya no tocan:
    // aquí el ERP reporta una devolución reciente justo después de leer el lote.
    store.reservations.push(
      reserva({ ...FOTOS, code: "DIN-CAMBIA", returnDate: hace(200), returnedAt: null }),
    );
    const leerLote = crudo.reservation.findMany;
    vi.spyOn(crudo.reservation, "findMany").mockImplementation(async (args: unknown) => {
      const filas = await leerLote(args as never);
      // Solo la lectura del lote de la purga pide `returnedAt`; la del aviso
      // previo trae solo `code` y no debe provocar el cambio.
      const select = (args as { select?: { returnedAt?: boolean } }).select;
      if (select?.returnedAt) {
        // Entre la lectura y la escritura: devuelta hace 10 días, dentro de retención.
        store.reservations[0].returnedAt = hace(10);
      }
      return filas;
    });

    const { body } = await correr();

    // Se leyó una fila, pero al escribir ya no cumplía: no se toca.
    expect(body.procesadas).toBe(1);
    expect(body.purgadas).toBe(0);
    expect(body.restantes).toBe(1);
    expect(store.reservations[0].docPhotoUrl).toBe(FOTOS.docPhotoUrl);
    expect(store.reservations[0].licensePhotoUrl).toBe(FOTOS.licensePhotoUrl);
    expect(store.reservations[0].signatureDataUrl).toBe(FOTOS.signatureDataUrl);
  });

  it("el updateMany repite el where del reloj, no solo la lista de ids leídos", async () => {
    // El `where` de la escritura es el de la lectura más los ids. Si alguien
    // dejara solo `{ id: { in: … } }`, la ventana entre leer y escribir
    // arrasaría filas que ya no cumplen: una devolución recién reportada o una
    // reserva que volvió a `EN_CURSO`. Este test avisa de esa pérdida aunque la
    // fila de prueba no cambie de estado.
    store.reservations.push(reserva({ ...FOTOS, code: "DIN-LEIDA" }));
    const escritura = vi.spyOn(crudo.reservation, "updateMany");

    const { body } = await correr();

    expect(body.purgadas).toBe(1);
    expect(escritura).toHaveBeenCalledTimes(1);
    const { where } = escritura.mock.calls[0][0] as { where: unknown };
    // El reloj (`COALESCE(returnedAt, returnDate)` con la exclusión de
    // `EN_CURSO`) y el filtro de foto no vacía tienen que estar en la escritura,
    // no solo en la lectura.
    expect(where).toEqual({
      id: { in: ["res_1"] },
      ...wherePurgable(new Date(body.corte)),
    });
  });

  it("respeta el borde de los 90 días", async () => {
    // 91 días: ya fuera de retención. 89 días: aún dentro.
    store.reservations.push(
      reserva({ ...FOTOS, code: "DIN-VIEJA", returnDate: hace(DIAS_RETENCION_FOTOS + 1) }),
      reserva({ ...FOTOS, code: "DIN-RECIENTE", returnDate: hace(DIAS_RETENCION_FOTOS - 1) }),
    );

    const { body } = await correr();

    expect(body.purgadas).toBe(1);
    expect(body.muestra).toEqual(["DIN-VIEJA"]);
    expect(sinFotos(store.reservations[0])).toBe(true);
    expect(store.reservations[1].docPhotoUrl).toBe(FOTOS.docPhotoUrl);
    expect(store.reservations[1].signatureDataUrl).toBe(
      FOTOS.signatureDataUrl,
    );
  });

  it("el corte son exactamente 90 días antes", () => {
    expect(
      corteDeRetencion(new Date("2026-06-01T00:00:00.000Z")).toISOString(),
    ).toBe("2026-03-03T00:00:00.000Z");
  });

  it("purga una reserva con firma aunque no tenga cédula ni licencia", async () => {
    store.reservations.push(
      reserva({
        customerIdNumber: "",
        docPhotoUrl: null,
        licensePhotoUrl: null,
        signatureDataUrl: FOTOS.signatureDataUrl,
      }),
    );

    const { body } = await correr();

    expect(body.pendientesIniciales).toBe(1);
    expect(body.purgadas).toBe(1);
    expect(sinFotos(store.reservations[0])).toBe(true);
  });

  it("respeta las reservas recientes, aunque estén cerradas", async () => {
    store.reservations.push(
      reserva({
        ...FOTOS,
        status: "FINALIZADA",
        returnDate: hace(DIAS_RETENCION_FOTOS - 10),
      }),
    );

    const { body } = await correr();

    expect(body.pendientesIniciales).toBe(0);
    expect(body.purgadas).toBe(0);
    expect(escrituras.reservation).toBe(0);
    expect(store.reservations[0].docPhotoUrl).toBe(FOTOS.docPhotoUrl);
    expect(store.reservations[0].licensePhotoUrl).toBe(
      FOTOS.licensePhotoUrl,
    );
  });

  it("incluye las canceladas", async () => {
    store.reservations.push(
      reserva({ ...FOTOS, status: "CANCELADA", returnDate: hace(150) }),
    );

    const { body } = await correr();

    expect(body.purgadas).toBe(1);
    expect(sinFotos(store.reservations[0])).toBe(true);
  });

  it("ignora las reservas sin fotos y las columnas vacías", async () => {
    store.reservations.push(
      reserva({ docPhotoUrl: null, licensePhotoUrl: null, signatureDataUrl: null }),
    );
    // Cadena vacía: la columna tiene algo, pero no es una imagen.
    store.reservations.push(
      reserva({ docPhotoUrl: "", licensePhotoUrl: "", signatureDataUrl: "" }),
    );
    // Solo una foto: se purga igual y las otras dos siguen nulas.
    store.reservations.push(reserva({ licensePhotoUrl: FOTOS.licensePhotoUrl }));

    const { body } = await correr();

    expect(body.pendientesIniciales).toBe(1);
    expect(body.purgadas).toBe(1);
    expect(store.reservations[1].docPhotoUrl).toBe("");
    expect(sinFotos(store.reservations[2])).toBe(true);
  });
});

describe("GET /api/cron/purgar-fotos — registro de la ejecución", () => {
  it("deja la última ejecución correcta en cron_ejecuciones", async () => {
    store.reservations.push(reserva({ ...FOTOS }));

    const { status } = await correr();

    expect(status).toBe(200);
    expect(store.cronEjecuciones).toHaveLength(1);
    expect(store.cronEjecuciones[0]).toMatchObject({
      tarea: "purgar-fotos",
      ok: true,
      error: null,
    });
    expect(store.cronEjecuciones[0].ultimaEn).toBeInstanceOf(Date);
  });

  it("registra el fallo cuando la corrida termina en 500", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    store.reservations.push(reserva({ ...FOTOS }));
    vi.spyOn(crudo.reservation, "count").mockRejectedValueOnce(new Error("base caída"));

    const { status, body } = await correr();

    expect(status).toBe(500);
    expect(body.ok).toBe(false);
    expect(store.cronEjecuciones).toHaveLength(1);
    expect(store.cronEjecuciones[0]).toMatchObject({
      tarea: "purgar-fotos",
      ok: false,
      error: "base caída",
    });
  });
});

describe("GET /api/cron/purgar-fotos — idempotencia y lotes", () => {
  it("la segunda ejecución no reescribe nada", async () => {
    store.reservations.push(reserva({ ...FOTOS }));

    const primera = await correr();
    expect(primera.body.purgadas).toBe(1);
    expect(escrituras.reservation).toBe(1);

    const segunda = await correr();

    expect(segunda.body.pendientesIniciales).toBe(0);
    expect(segunda.body.procesadas).toBe(0);
    expect(segunda.body.purgadas).toBe(0);
    expect(segunda.body.restantes).toBe(0);
    expect(escrituras.reservation).toBe(1);
  });

  it("drena todos los lotes en una sola corrida", async () => {
    for (let i = 0; i < 3; i += 1) {
      store.reservations.push(reserva({ ...FOTOS, returnDate: hace(200 + i) }));
    }

    const { body } = await correr("?lote=1");

    expect(body.lote).toBe(1);
    expect(body.pasadas).toBe(3);
    expect(body.procesadas).toBe(3);
    expect(body.purgadas).toBe(3);
    expect(body.restantes).toBe(0);
    expect(body.completada).toBe(true);
    // Una escritura por pasada, no una por fila.
    expect(escrituras.reservation).toBe(3);
    expect(store.reservations.every((fila) => sinFotos(fila))).toBe(true);

    // Y una tercera llamada ya no encuentra nada.
    const final = await correr("?lote=1");
    expect(final.body.pendientesIniciales).toBe(0);
    expect(final.body.pasadas).toBe(1);
    expect(escrituras.reservation).toBe(3);
  });

  it("corta por presupuesto de reloj y deja la cola para la corrida siguiente", async () => {
    // Cinco filas, lote de una: sin el tope de reloj serían cinco pasadas.
    for (let i = 0; i < 5; i += 1) {
      store.reservations.push(reserva({ ...FOTOS, returnDate: hace(200 + i) }));
    }

    // Reloj falso: cada lectura avanza 10 s, así que el presupuesto de 25 s se
    // agota a mitad del bucle. Se mira antes de cada pasada y después, de modo
    // que la corrida termina y responde con lo que quedó pendiente.
    let lecturas = 0;
    vi.spyOn(Date, "now").mockImplementation(() => {
      lecturas += 1;
      return lecturas * 10_000;
    });

    const { status, body } = await correr("?lote=1");

    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    // Límite en la lectura 1 (10 s + 25 s = 35 s): la pasada 1 termina en los
    // 20 s, la 2 en los 40 s y ahí se corta.
    expect(body.pasadas).toBe(2);
    expect(body.purgadas).toBe(2);
    expect(body.procesadas).toBe(2);
    expect(body.pendientesIniciales).toBe(5);
    // Lo que no cupo se queda para mañana y se anuncia en la respuesta.
    expect(body.restantes).toBe(3);
    expect(body.completada).toBe(false);
    expect(store.reservations.filter((fila) => sinFotos(fila))).toHaveLength(2);
  });

  it("ordena el lote por el reloj real, no por la fecha pactada", async () => {
    // Devuelta hace 200 días, con fecha pactada de hace 30: por el reloj ya toca
    // purgarla, pero ordenar por `returnDate` la dejaría al final de la cola.
    store.reservations.push(
      reserva({
        ...FOTOS,
        code: "DIN-DEVUELTA-PRONTO",
        returnDate: hace(30),
        returnedAt: hace(200),
      }),
      reserva({
        ...FOTOS,
        code: "DIN-PACTADA-VIEJA",
        returnDate: hace(120),
        returnedAt: null,
      }),
    );

    const { body } = await correr("?dryRun=true&lote=1");

    // 200 días de reloj van antes que 120, aunque su fecha pactada sea más nueva.
    expect(body.muestra).toEqual(["DIN-DEVUELTA-PRONTO"]);
  });

  it("mezcla las dos mitades del reloj al cortar el lote", async () => {
    // Dos con devolución reportada y dos sin ella. Del reloj más antiguo al más
    // nuevo: 300, 200, 150, 120. El lote de 2 tiene que salir de las dos
    // consultas, no de una sola.
    store.reservations.push(
      reserva({ ...FOTOS, code: "DIN-R-200", returnDate: hace(30), returnedAt: hace(200) }),
      reserva({ ...FOTOS, code: "DIN-SIN-120", returnDate: hace(120), returnedAt: null }),
      reserva({ ...FOTOS, code: "DIN-SIN-300", returnDate: hace(300), returnedAt: null }),
      reserva({ ...FOTOS, code: "DIN-R-150", returnDate: hace(60), returnedAt: hace(150) }),
    );

    const { body } = await correr("?dryRun=true&lote=2");

    expect(body.muestra).toEqual(["DIN-SIN-300", "DIN-R-200"]);
  });

  it("lee como mucho el lote pedido, en orden de devolución más antigua", async () => {
    store.reservations.push(
      reserva({ ...FOTOS, returnDate: hace(200) }),
      reserva({ ...FOTOS, returnDate: hace(400) }),
      reserva({ ...FOTOS, returnDate: hace(300) }),
    );

    const { body } = await correr("?dryRun=true&lote=2");

    expect(body.lote).toBe(2);
    expect(body.procesadas).toBe(2);
    expect(body.pendientesIniciales).toBe(3);
    expect(body.restantes).toBe(3);
    // Las dos más antiguas primero: DIN-2026-00002 (400) y …00003 (300).
    expect(body.muestra).toEqual(["DIN-2026-00002", "DIN-2026-00003"]);
  });

  it("no devuelve la lista entera de códigos, solo una muestra corta", async () => {
    // El código es la credencial pública del comprobante: la respuesta es para
    // diagnosticar, no para repartir llaves.
    for (let i = 0; i < 12; i += 1) {
      store.reservations.push(reserva({ ...FOTOS, returnDate: hace(200 + i) }));
    }

    const { body } = await correr("?lote=4");

    expect(body.purgadas).toBe(12);
    expect(body.pendientesIniciales).toBe(12);
    expect(body.muestra).toHaveLength(5);
    // Y no queda un campo con el listado completo.
    expect(body).not.toHaveProperty("codigos");
  });
});
