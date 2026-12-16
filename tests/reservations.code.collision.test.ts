import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Reintento por colisión del código de reserva (`POST /api/reservations`).
 *
 * El formato nuevo (`DIN-AAAA-XXXXXXXX`, ~1,1·10¹² combinaciones al año) hace
 * raro el choque, pero la regla no cambia: si el código ya existe se pide otro,
 * y el bucle se corta a los 20 intentos con un 409 en vez de quedarse girando.
 * Esto fija ese comportamiento, no la probabilidad.
 */

type Obj = Record<string, unknown>;

const estado = vi.hoisted(() => ({
  /** Códigos consultados, en orden: uno por intento del bucle. */
  consultados: [] as string[],
  /** Código que se guardó en la reserva. */
  creada: null as Obj | null,
  /** Cuántos códigos seguidos considera ocupados la base de mentira. */
  ocupados: 0,
}));

vi.mock("#lib/server/adminAuth.js", () => ({
  isUserAdmin: () => false,
  verifySyncToken: () => false,
}));

vi.mock("#lib/server/rateLimit.js", () => ({
  checkRateLimit: async () => ({ allowed: true, remaining: 14, retryAfterSeconds: 0 }),
  resetRateLimit: async () => {},
}));

const vehiculo = {
  id: "veh-1",
  name: "Onix",
  plate: "ABC123",
  image: "/onix.webp",
  available: true,
  units: 1,
  pricePerDay: 120_000,
  deposit: 1_000_000,
};

const cliente = {
  id: "cli_1",
  docType: "CC",
  docNumber: "1020304050",
  names: "Ana",
  lastnames: "Pérez",
  fullName: "Ana Pérez",
  email: "ana@example.com",
  phone: "3001234567",
  license: null,
  licenseExp: null,
  desktopId: null,
};

vi.mock("#lib/server/db.js", () => {
  const db: Obj = {
    vehicle: {
      findUnique: async () => vehiculo,
      findFirst: async () => null,
    },
    reservation: {
      findMany: async () => [],
      // La base contesta "ocupado" las primeras `ocupados` veces y "libre" después.
      findUnique: async (args: Obj) => {
        const code = String((args.where as Obj).code);
        estado.consultados.push(code);
        return estado.consultados.length <= estado.ocupados ? { id: "res_ocupada" } : null;
      },
      create: async (args: Obj) => {
        const data = args.data as Obj;
        estado.creada = data;
        return {
          ...data,
          id: "res-1",
          status: "PENDIENTE",
          synced: false,
          desktopRef: null,
          customer: cliente,
          vehicle: vehiculo,
        };
      },
    },
    customer: { upsert: async () => cliente },
    insuranceBlock: { create: async () => ({}) },
    syncLog: { create: async () => ({}) },
    $transaction: async (fn: (txn: Obj) => Promise<unknown>) => fn(db),
    $executeRaw: async () => 0,
  };

  return { db, prisma: db };
});

const { POST } = (await import("../src/routes/api/reservations/+server.js")) as unknown as {
  POST: (ctx: Obj) => Promise<Response>;
};

/** Crockford base32 sin I, L, O ni U, con el año de cuatro cifras. */
const FORMATO = /^DIN-\d{4}-[0-9A-HJKMNP-TV-Z]{8}$/;

const CUERPO = {
  vehicleId: "veh-1",
  pickupDate: "2026-12-01",
  returnDate: "2026-12-04",
  customerName: "Ana",
  customerLastname: "Pérez",
  customerEmail: "ana@example.com",
  customerPhone: "3001234567",
  customerIdNumber: "1020304050",
  termsAccepted: true,
};

async function reservar(): Promise<{ status: number; body: Obj }> {
  const res = await POST({
    request: new Request("http://localhost/api/reservations", {
      method: "POST",
      body: JSON.stringify(CUERPO),
    }),
    getClientAddress: () => "10.0.0.1",
  });
  return { status: res.status, body: (await res.json()) as Obj };
}

beforeEach(() => {
  estado.consultados.length = 0;
  estado.creada = null;
  estado.ocupados = 0;
});

describe("POST /api/reservations — código de reserva repetido", () => {
  it("pide otro código cuando el primero ya existe y guarda el libre", async () => {
    estado.ocupados = 1;

    const { status, body } = await reservar();

    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    // Dos consultas: la del código ocupado y la del que sí quedó libre.
    expect(estado.consultados).toHaveLength(2);
    expect(estado.consultados[0]).not.toBe(estado.consultados[1]);
    expect(estado.creada?.code).toBe(estado.consultados[1]);
    expect(String(estado.creada?.code)).toMatch(FORMATO);
    // La respuesta devuelve el código dentro de `reservation`.
    expect((body.reservation as Obj).code).toBe(estado.creada?.code);
  });

  it("se corta a los 20 intentos y devuelve 409 sin crear la reserva", async () => {
    // Toda consulta dice "ocupado": el bucle no puede crecer sin control.
    estado.ocupados = Number.POSITIVE_INFINITY;

    const { status, body } = await reservar();

    expect(status).toBe(409);
    expect(body.ok).toBe(false);
    expect(String(body.error)).toMatch(/código único/i);
    expect(estado.consultados).toHaveLength(20);
    expect(estado.creada).toBeNull();
  });

  it("el código guardado cumple el formato aunque no haya colisión", async () => {
    const { status } = await reservar();

    expect(status).toBe(200);
    expect(estado.consultados).toHaveLength(1);
    expect(String(estado.creada?.code)).toMatch(FORMATO);
    expect(String(estado.creada?.code)).toHaveLength(17);
  });
});
