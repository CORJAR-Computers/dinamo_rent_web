import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Regresión de PII en `SyncLog`.
 *
 * `sync_logs` es una tabla de texto plano: no pasa por el cifrado de
 * `src/lib/server/pii.ts`. `POST /api/reservations` escribía ahí el nombre
 * completo y el documento del cliente, así que un `pg_dump` seguía mostrando
 * cédulas aunque `customers` y `reservations` estuvieran cifradas. Ahora el log
 * identifica al cliente por su id interno y la reserva por su código, y esos
 * datos siguen llegando al ERP por el feed (`/api/sync/events`), que es su
 * contrato.
 */

type Obj = Record<string, unknown>;

const estado = vi.hoisted(() => ({
  logs: [] as Obj[],
  reservasCreadas: [] as Obj[],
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
      findUnique: async () => null,
      create: async (args: Obj) => {
        const data = args.data as Obj;
        estado.reservasCreadas.push(data);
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
    customer: {
      upsert: async () => cliente,
    },
    insuranceBlock: { create: async () => ({}) },
    syncLog: {
      create: async (args: Obj) => {
        estado.logs.push(args.data as Obj);
        return {};
      },
    },
    $transaction: async (fn: (txn: Obj) => Promise<unknown>) => fn(db),
    // La ruta adopta al cliente heredado con este UPDATE crudo; aquí no hay
    // heredados que adoptar.
    $executeRaw: async () => 0,
  };

  return { db, prisma: db };
});

const { POST } = (await import("../src/routes/api/reservations/+server.js")) as unknown as {
  POST: (ctx: Obj) => Promise<Response>;
};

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
  estado.logs.length = 0;
  estado.reservasCreadas.length = 0;
});

describe("POST /api/reservations — SyncLog sin datos personales", () => {
  it("crea la reserva y registra solo el id interno y el código", async () => {
    const { status } = await reservar();

    expect(status).toBe(200);
    // La reserva sí guarda el snapshot (cifrado por la extensión en producción).
    expect(estado.reservasCreadas).toHaveLength(1);
    expect(estado.reservasCreadas[0].customerIdNumber).toBe("1020304050");

    expect(estado.logs).toHaveLength(1);
    const log = estado.logs[0];
    const texto = JSON.stringify(log);

    // Ni el documento ni el nombre completo en ninguna parte del log.
    expect(texto).not.toContain("1020304050");
    expect(texto).not.toContain("Ana Pérez");
    expect(String(log.message)).toContain("cli_1");
    // El sufijo es base32 de Crockford sin I/L/O/U: acotar el alfabeto evita que
    // el test siga pasando si alguien vuelve a un código no criptográfico o
    // introduce caracteres ambiguos.
    expect(String(log.message)).toMatch(/DIN-\d{4}-[0-9A-HJKMNP-TV-Z]{8}/);

    const payload = log.payload as Obj;
    expect(payload).toMatchObject({ customerId: "cli_1" });
    expect(payload.code).toBe(String(log.message).match(/DIN-\d{4}-[0-9A-HJKMNP-TV-Z]{8}/)?.[0]);
    expect(payload.customerDoc).toBeUndefined();
    expect(payload.customerName).toBeUndefined();
  });
});
