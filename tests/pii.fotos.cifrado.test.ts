import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  CAMPOS_IMAGENES_RESERVA,
  CAMPOS_PII_RESERVA,
  PREFIJO_CIFRADO,
  datosReservaCifrados,
  olvidarClaves,
} from "../src/lib/server/pii.js";
import { crearPrismaFalso } from "./helpers/fakePrisma.js";

/**
 * Ciclo completo del expediente cifrado, con las rutas reales.
 *
 * `pii.test.ts` cubre la transformación y `pii.fotos.postgres.test.ts` el tipo de
 * columna contra Postgres; aquí se comprueba lo que ve el negocio, con el Prisma
 * de mentira (que aplica la extensión de verdad sobre un almacén en memoria):
 *
 *  1. Al escribir, las tres fotos quedan como ciphertext: ni el data URL ni su
 *     cabecera `data:image/...;base64,` se leen en la fila.
 *  2. Al leerlas por donde se piden —la consulta de expediente del ERP, su feed
 *     incremental, el respaldo `?pending=true` y una lectura normal de la fila—
 *     vuelven byte a byte iguales.
 *  3. El listado del panel las omite: no descifra 6 MB por reserva ni manda
 *     ciphertext al navegador.
 *  4. Con las tres imágenes en el tope real (2 MB cada una) se mide el sobrecoste
 *     del cifrado y el tiempo de ida y vuelta del feed. Las cifras se imprimen en
 *     el test para que queden en el informe; no se afirma nada sobre el reloj
 *     (sería frágil), solo sobre el tamaño y la integridad.
 *  5. Conclusión de la medición: +33,3 % de tamaño y ~60 ms de ida y vuelta por
 *     reserva de 3×2 MB es aceptable con el volumen del mostrador. Deja de serlo
 *     si el feed crece a decenas de reservas con foto por lote; entonces toca
 *     pasar a un almacén de objetos con URL firmada.
 */

// Suficientemente grandes para que el sobre (IV + tag + base64) quede cerca del
// +33 % asintótico y no lo dispare el peso fijo de la cabecera.
const FOTOS = {
  docPhotoUrl: "data:image/webp;base64," + "QUJD".repeat(4_000),
  licensePhotoUrl: "data:image/png;base64," + "REVGRw==".repeat(3_000),
  signatureDataUrl: "data:image/png;base64," + "U0lHTkFUVVJF".repeat(2_000),
};

vi.mock("#lib/server/adminAuth.js", () => ({
  verifySyncToken: () => true,
  isUserAdmin: () => true,
}));

const { fake, store, limpiar } = crearPrismaFalso();

vi.mock("#lib/server/db.js", () => ({ db: fake, prisma: fake }));

// El límite compartido tiene su propio test; aquí solo añadiría ruido.
vi.mock("#lib/server/rateLimit.js", () => ({
  checkRateLimit: async () => ({ allowed: true, remaining: 1, retryAfterSeconds: 0 }),
  resetRateLimit: async () => {},
}));

type Ctx = {
  url: URL;
  request: Request;
  cookies: { get: () => undefined };
};

const { GET: syncGet } =
  (await import("../src/routes/api/sync/+server.js")) as unknown as {
    GET: (ctx: Ctx) => Promise<Response>;
  };
const { GET: eventsGet } =
  (await import("../src/routes/api/sync/events/+server.js")) as unknown as {
    GET: (ctx: Ctx) => Promise<Response>;
  };
const { GET: adminListGet } =
  (await import("../src/routes/api/admin/reservations/+server.js")) as unknown as {
    GET: (ctx: { cookies: { get: () => undefined } }) => Promise<Response>;
  };
const { GET: reservasGet } =
  (await import("../src/routes/api/reservations/+server.js")) as unknown as {
    GET: (ctx: {
      url: URL;
      cookies: { get: () => undefined };
      params: Obj;
      getClientAddress: () => string;
    }) => Promise<Response>;
  };

type Obj = Record<string, unknown>;

function ctx(ruta: string): Ctx {
  const url = new URL(`http://localhost${ruta}`);
  return {
    url,
    request: new Request(url, { headers: { "x-sync-token": "de-prueba" } }),
    cookies: { get: () => undefined },
  };
}

/** Reserva con las tres fotos, escrita como lo hace `POST /api/reservations`. */
async function crearReserva(
  code: string,
  fotos: { docPhotoUrl: string; licensePhotoUrl: string; signatureDataUrl: string },
): Promise<void> {
  await fake.reservation.create({
    data: {
      code,
      vehicleId: "veh-1",
      status: "PAGADA",
      syncRevision: 7,
      synced: false,
      customerName: "Ana",
      customerLastname: "Pérez",
      customerEmail: "ana@example.com",
      customerPhone: "3001234567",
      customerIdNumber: "1020304050",
      pickupDate: new Date("2026-12-20T15:00:00Z"),
      returnDate: new Date("2026-12-23T15:00:00Z"),
      days: 3,
      baseAmount: 450000,
      totalAmount: 450000,
      ...fotos,
    },
  });
}

function filaGuardada(code: string): Obj {
  const fila = store.reservations.find((r) => r.code === code);
  if (!fila) throw new Error(`no hay fila ${code}`);
  return fila as Obj;
}

function fotoGrande(relleno: string): string {
  const cabecera = "data:image/webp;base64,";
  return cabecera + relleno.repeat(2_000_000 - cabecera.length);
}

beforeEach(() => {
  process.env.PII_KEY = Buffer.alloc(32, 9).toString("base64");
  olvidarClaves();
  limpiar();
});

describe("expediente cifrado — escritura y lectura", () => {
  it("las tres fotos están en CAMPOS_PII_RESERVA y en el subconjunto de imágenes", () => {
    const fotos = ["docPhotoUrl", "licensePhotoUrl", "signatureDataUrl"];
    expect(CAMPOS_PII_RESERVA).toEqual(expect.arrayContaining(fotos));
    expect([...CAMPOS_IMAGENES_RESERVA]).toEqual(fotos);
  });

  it("en la base queda ciphertext, sin rastro legible del data URL", async () => {
    await crearReserva("DIN-2026-FOT01", FOTOS);

    const fila = filaGuardada("DIN-2026-FOT01");
    for (const campo of ["docPhotoUrl", "licensePhotoUrl", "signatureDataUrl"] as const) {
      const guardado = String(fila[campo]);
      expect(guardado.startsWith(PREFIJO_CIFRADO), campo).toBe(true);
      // Ni la cabecera del data URL ni el marcador base64 sobreviven en claro.
      expect(guardado, campo).not.toContain("data:image");
      expect(guardado, campo).not.toContain("base64");
      expect(guardado, campo).not.toContain("QUJD");
      // El sobre: base64 del ciphertext, ~33 % más que el original.
      const proporcion = guardado.length / FOTOS[campo].length;
      expect(proporcion, campo).toBeGreaterThan(1.3);
      expect(proporcion, campo).toBeLessThan(1.4);
    }
  });

  it("una lectura normal de la fila trae las fotos en claro", async () => {
    await crearReserva("DIN-2026-FOT02", FOTOS);

    const leida = (await fake.reservation.findFirst({
      where: { code: "DIN-2026-FOT02" },
    })) as Obj;

    for (const campo of ["docPhotoUrl", "licensePhotoUrl", "signatureDataUrl"] as const) {
      expect(leida[campo], campo).toBe(FOTOS[campo]);
    }
  });

  it("el ERP recibe el expediente intacto por `?code=`, por el feed y por `?pending=true`", async () => {
    await crearReserva("DIN-2026-FOT03", FOTOS);

    const porCodigo = await syncGet(ctx("/api/sync?code=DIN-2026-FOT03"));
    expect(porCodigo.status).toBe(200);
    const expediente = ((await porCodigo.json()) as { reservation: Obj }).reservation;
    for (const campo of ["docPhotoUrl", "licensePhotoUrl", "signatureDataUrl"] as const) {
      expect(expediente[campo], campo).toBe(FOTOS[campo]);
    }

    const eventos = await eventsGet(ctx("/api/sync/events?since=0&limit=50"));
    expect(eventos.status).toBe(200);
    const enFeed = ((await eventos.json()) as { reservations: Obj[] }).reservations.find(
      (r) => r.code === "DIN-2026-FOT03",
    );
    expect(enFeed).toBeDefined();
    for (const campo of ["docPhotoUrl", "licensePhotoUrl", "signatureDataUrl"] as const) {
      expect(enFeed![campo], campo).toBe(FOTOS[campo]);
    }

    const pendientes = await syncGet(ctx("/api/sync?pending=true&limit=10"));
    expect(pendientes.status).toBe(200);
    const enRespaldo = ((await pendientes.json()) as { reservations: Obj[] }).reservations.find(
      (r) => r.code === "DIN-2026-FOT03",
    );
    expect(enRespaldo).toBeDefined();
    for (const campo of ["docPhotoUrl", "licensePhotoUrl", "signatureDataUrl"] as const) {
      expect(enRespaldo![campo], campo).toBe(FOTOS[campo]);
    }
  });

  it("la ficha de administrador sí sirve el expediente descifrado", async () => {
    await crearReserva("DIN-2026-FOT05", FOTOS);

    const respuesta = await reservasGet({
      url: new URL("http://localhost/api/reservations"),
      cookies: { get: () => undefined },
      params: {},
      getClientAddress: () => "10.10.10.10",
    });
    expect(respuesta.status).toBe(200);

    const cuerpo = (await respuesta.json()) as { reservations: Obj[] };
    const fila = cuerpo.reservations[0];
    for (const campo of ["docPhotoUrl", "licensePhotoUrl", "signatureDataUrl"] as const) {
      expect(fila[campo], campo).toBe(FOTOS[campo]);
    }
  });

  it("el listado del panel omite el expediente y no descifra ni filtra ciphertext", async () => {
    await crearReserva("DIN-2026-FOT04", FOTOS);

    const respuesta = await adminListGet({ cookies: { get: () => undefined } });
    expect(respuesta.status).toBe(200);
    const texto = await respuesta.text();

    expect(texto).not.toContain("data:image");
    expect(texto).not.toContain(PREFIJO_CIFRADO);

    const cuerpo = JSON.parse(texto) as { reservations: Obj[] };
    const fila = cuerpo.reservations[0];
    for (const campo of ["docPhotoUrl", "licensePhotoUrl", "signatureDataUrl"]) {
      expect(fila, campo).not.toHaveProperty(campo);
    }
    // Y lo que sí lista sigue ahí.
    expect(fila.code).toBe("DIN-2026-FOT04");
  });
});

describe("expediente cifrado — medición con las tres fotos a 2 MB", () => {
  it(
    "mide sobrecoste de tamaño y tiempo de ida y vuelta del feed",
    async () => {
      const grandes = {
        docPhotoUrl: fotoGrande("A"),
        licensePhotoUrl: fotoGrande("B"),
        signatureDataUrl: fotoGrande("C"),
      };

      // 1. Cifrado (lo que paga el alta de la reserva).
      const t0 = performance.now();
      const cifradas = datosReservaCifrados({ code: "DIN-2026-2MB", ...grandes }) as Obj;
      const msCifrado = performance.now() - t0;

      const claro = { ...grandes };
      const tamanoClaro = Object.values(claro).reduce((n, v) => n + v.length, 0);
      const tamanoCifrado = ["docPhotoUrl", "licensePhotoUrl", "signatureDataUrl"].reduce(
        (n, campo) => n + String(cifradas[campo]).length,
        0,
      );
      const proporcion = tamanoCifrado / tamanoClaro;

      // 2. Ida y vuelta por el feed real del ERP (misma reserva, tres fotos).
      await fake.reservation.create({
        data: {
          code: "DIN-2026-2MB",
          vehicleId: "veh-1",
          status: "PAGADA",
          syncRevision: 9,
          synced: false,
          customerName: "Ana",
          customerEmail: "ana@example.com",
          customerPhone: "3001234567",
          customerIdNumber: "1020304050",
          pickupDate: new Date("2026-12-20T15:00:00Z"),
          returnDate: new Date("2026-12-23T15:00:00Z"),
          days: 3,
          baseAmount: 450000,
          totalAmount: 450000,
          ...grandes,
        },
      });

      const t1 = performance.now();
      const respuesta = await eventsGet(ctx("/api/sync/events?since=0&limit=50"));
      const texto = await respuesta.text();
      const msFeed = performance.now() - t1;

      expect(respuesta.status).toBe(200);
      const servida = (JSON.parse(texto) as { reservations: Obj[] }).reservations[0];
      for (const campo of ["docPhotoUrl", "licensePhotoUrl", "signatureDataUrl"] as const) {
        expect(servida[campo], campo).toBe(grandes[campo]);
      }

      const mb = (bytes: number) => (bytes / 1_000_000).toFixed(2);
      console.log(
        `[medición expediente 3×2 MB] claro ${mb(tamanoClaro)} MB · cifrado ${mb(tamanoCifrado)} MB ` +
          `(+${((proporcion - 1) * 100).toFixed(1)} %) · cifrar ${msCifrado.toFixed(0)} ms · ` +
          `feed (descifrado + JSON) ${msFeed.toFixed(0)} ms para ${mb(texto.length)} MB`,
      );

      expect(proporcion).toBeGreaterThan(1.3);
      expect(proporcion).toBeLessThan(1.4);
    },
    60_000,
  );
});
