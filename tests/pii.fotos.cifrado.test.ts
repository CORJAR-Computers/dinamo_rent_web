import { beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_DATA_URL_CHARS } from "../src/lib/server/imageData.js";
import {
  CAMPOS_IMAGENES_RESERVA,
  CAMPOS_PII_RESERVA,
  PREFIJO_CIFRADO,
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
 *  2. Al leerlas por donde se piden —la consulta de expediente del ERP
 *     (`?code=`) y una lectura normal de la fila— vuelven byte a byte iguales.
 *     El feed incremental y `?pending=true` ya no las piden ni las entregan.
 *  3. El listado del panel las omite: no descifra megabytes por reserva ni manda
 *     ciphertext al navegador.
 *  4. Con las tres imágenes en el tope nuevo (`MAX_DATA_URL_CHARS`) la respuesta
 *     de `?code=` cabe bajo el límite de 4,5 MB de Vercel, y el feed y el respaldo
 *     quedan pequeños aunque la base tenga fotos más grandes que el tope.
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

  it("el ERP recibe el expediente intacto por `?code=`", async () => {
    await crearReserva("DIN-2026-FOT03", FOTOS);

    const porCodigo = await syncGet(ctx("/api/sync?code=DIN-2026-FOT03"));
    expect(porCodigo.status).toBe(200);
    const expediente = ((await porCodigo.json()) as { reservation: Obj }).reservation;
    for (const campo of ["docPhotoUrl", "licensePhotoUrl", "signatureDataUrl"] as const) {
      expect(expediente[campo], campo).toBe(FOTOS[campo]);
    }
  });

  it("el feed incremental y el respaldo no entregan las fotos del expediente", async () => {
    await crearReserva("DIN-2026-FOT03", FOTOS);

    const eventos = await eventsGet(ctx("/api/sync/events?since=0&limit=50"));
    expect(eventos.status).toBe(200);
    const textoEventos = await eventos.text();
    const enFeed = (JSON.parse(textoEventos) as { reservations: Obj[] }).reservations.find(
      (r) => r.code === "DIN-2026-FOT03",
    );
    expect(enFeed).toBeDefined();
    for (const campo of ["docPhotoUrl", "licensePhotoUrl", "signatureDataUrl"] as const) {
      expect(enFeed!, campo).not.toHaveProperty(campo);
    }
    expect(textoEventos).not.toContain("data:image");

    const pendientes = await syncGet(ctx("/api/sync?pending=true&limit=10"));
    expect(pendientes.status).toBe(200);
    const textoPendientes = await pendientes.text();
    const enRespaldo = (JSON.parse(textoPendientes) as { reservations: Obj[] }).reservations.find(
      (r) => r.code === "DIN-2026-FOT03",
    );
    expect(enRespaldo).toBeDefined();
    for (const campo of ["docPhotoUrl", "licensePhotoUrl", "signatureDataUrl"] as const) {
      expect(enRespaldo!, campo).not.toHaveProperty(campo);
    }
    expect(textoPendientes).not.toContain("data:image");
    // Sin fotos, el resto de la reserva sigue llegando.
    expect(enRespaldo!.code).toBe("DIN-2026-FOT03");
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

describe("expediente cifrado — límite de respuesta con fotos al tope", () => {
  it(
    "`?code=` cabe bajo 4,5 MB con tres fotos al tope y el feed queda pequeño",
    async () => {
      const cabecera = "data:image/webp;base64,";
      const fotoTope = (relleno: string) =>
        cabecera + relleno.repeat(MAX_DATA_URL_CHARS - cabecera.length);
      const alTope = {
        docPhotoUrl: fotoTope("A"),
        licensePhotoUrl: fotoTope("B"),
        signatureDataUrl: fotoTope("C"),
      };
      // Fotos guardadas con el tope anterior (2 MB cada una): el feed y el
      // respaldo no deben arrastrarlas aunque sigan en la base.
      const legado = {
        docPhotoUrl: fotoGrande("L"),
        licensePhotoUrl: fotoGrande("M"),
        signatureDataUrl: fotoGrande("N"),
      };

      const datosBase = {
        vehicleId: "veh-1",
        status: "PAGADA",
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
      };
      await fake.reservation.create({
        data: {
          ...datosBase,
          code: "DIN-2026-LIMITE",
          syncRevision: 1,
          createdAt: new Date("2026-12-10T10:00:00Z"),
          ...alTope,
        },
      });
      await fake.reservation.create({
        data: {
          ...datosBase,
          code: "DIN-2026-LEGADO",
          syncRevision: 2,
          createdAt: new Date("2026-12-09T10:00:00Z"),
          ...legado,
        },
      });

      // 1. `?code=` con la reserva de tres fotos al tope: queda bajo 4,5 MB.
      const porCodigo = await syncGet(ctx("/api/sync?code=DIN-2026-LIMITE"));
      expect(porCodigo.status).toBe(200);
      const textoCodigo = await porCodigo.text();
      const expediente = (JSON.parse(textoCodigo) as { reservation: Obj }).reservation;
      for (const campo of ["docPhotoUrl", "licensePhotoUrl", "signatureDataUrl"] as const) {
        expect(expediente[campo], campo).toBe(alTope[campo]);
      }
      expect(textoCodigo.length).toBeLessThan(4_500_000);

      // 2. Feed incremental y respaldo: ni fotos nuevas ni heredadas.
      const eventos = await eventsGet(ctx("/api/sync/events?since=0&limit=50"));
      expect(eventos.status).toBe(200);
      const textoEventos = await eventos.text();
      for (const fila of (JSON.parse(textoEventos) as { reservations: Obj[] }).reservations) {
        for (const campo of ["docPhotoUrl", "licensePhotoUrl", "signatureDataUrl"] as const) {
          expect(fila, campo).not.toHaveProperty(campo);
        }
      }
      expect(textoEventos).not.toContain("data:image");
      expect(textoEventos.length).toBeLessThan(50_000);

      const pendientes = await syncGet(ctx("/api/sync?pending=true&limit=10"));
      expect(pendientes.status).toBe(200);
      const textoPendientes = await pendientes.text();
      for (const fila of (JSON.parse(textoPendientes) as { reservations: Obj[] }).reservations) {
        for (const campo of ["docPhotoUrl", "licensePhotoUrl", "signatureDataUrl"] as const) {
          expect(fila, campo).not.toHaveProperty(campo);
        }
      }
      expect(textoPendientes).not.toContain("data:image");
      expect(textoPendientes.length).toBeLessThan(50_000);

      const mb = (chars: number) => (chars / 1_000_000).toFixed(2);
      console.log(
        `[límite expediente] ?code= con 3 fotos al tope: ${mb(textoCodigo.length)} MB · ` +
          `events: ${textoEventos.length} caracteres · pending: ${textoPendientes.length} caracteres`,
      );
    },
    60_000,
  );
});
