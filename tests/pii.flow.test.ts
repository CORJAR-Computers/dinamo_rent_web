import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  extensionPii,
  hashDocumento,
  hashEmail,
  descifrar,
} from "../src/lib/server/pii.js";

/**
 * Composición del cifrado con las rutas reales.
 *
 * Los tests de `pii.test.ts` cubren la transformación; este monta un Prisma de
 * mentira que aplica la misma extensión sobre un almacén en memoria, para
 * comprobar lo que de verdad importa al negocio:
 *  - el feed que consume el ERP sigue entregando nombres y correos en claro,
 *    aunque en la base estén cifrados;
 *  - lo que se guarda al reservar es ciphertext y el índice ciego, y el mismo
 *    documento vuelve a encontrar al cliente existente (sin duplicados).
 *
 * No sustituye a una prueba contra PostgreSQL: el `where` y el `select` los
 * emula este archivo, no el motor.
 */

type Obj = Record<string, unknown>;

const envState = vi.hoisted(() => ({ syncToken: "token-de-mostrador" }));

vi.mock("$app/env/private", () => ({
  get NODE_ENV() {
    return "test";
  },
  get ADMIN_SECRET() {
    return "";
  },
  get ADMIN_PASSWORD() {
    return "";
  },
  get DESKTOP_SYNC_TOKEN() {
    return envState.syncToken;
  },
}));

/** Proyecta una fila según el `select` de Prisma (como haría la base). */
function project(source: unknown, select?: Obj): unknown {
  if (select === undefined) return source;
  if (source === null || source === undefined) return null;
  const out: Obj = {};
  for (const [key, value] of Object.entries(select)) {
    if (!(key in (source as Obj))) continue;
    const nested =
      value === true ? undefined : ((value as { select?: Obj }).select ?? {});
    out[key] = project((source as Obj)[key], nested);
  }
  return out;
}

const store = { customers: [] as Obj[], reservations: [] as Obj[] };

/** Ejecuta una operación pasando por la extensión real de Prisma. */
function operar(
  model: string,
  args: Obj,
  ejecutar: (a: Obj) => Promise<unknown>,
) {
  return extensionPii.query.$allModels.$allOperations({
    model,
    args,
    query: (recibidos: Obj) => ejecutar(recibidos),
  });
}

const fake = {
  customer: {
    async upsert(args: Obj) {
      return operar("Customer", args, async (a) => {
        const existente = store.customers.find(
          (c) => c.docNumberHash === (a.where as Obj).docNumberHash,
        );
        if (existente) {
          Object.assign(existente, a.update as Obj);
          return { ...existente };
        }
        const fila = {
          id: `cli_${store.customers.length + 1}`,
          ...(a.create as Obj),
        };
        store.customers.push(fila);
        return { ...fila };
      });
    },
    async findUnique(args: Obj) {
      return operar("Customer", args, async (a) => {
        const fila = store.customers.find(
          (c) => c.docNumberHash === (a.where as Obj).docNumberHash,
        );
        return fila ? { ...fila } : null;
      });
    },
  },
  reservation: {
    async create(args: Obj) {
      return operar("Reservation", args, async (a) => {
        const fila = {
          id: `res_${store.reservations.length + 1}`,
          ...(a.data as Obj),
        };
        store.reservations.push(fila);
        return { ...fila };
      });
    },
    async findMany(args: Obj) {
      return operar("Reservation", args, async (a) => {
        const where = (a.where ?? {}) as {
          syncRevision?: { gt?: number };
        };
        const desde = where.syncRevision?.gt ?? 0;
        const select = a.select as Obj | undefined;
        return store.reservations
          .filter((r) => Number(r.syncRevision ?? 0) > desde)
          .map((r) => {
            const proyectada = project(r, select) as Obj;
            // `select.customer` es una relación: se resuelve contra el almacén.
            const rel = select?.customer as { select?: Obj } | undefined;
            if (rel && r.customerId) {
              const cliente = store.customers.find(
                (c) => c.id === r.customerId,
              );
              if (cliente) proyectada.customer = project(cliente, rel.select);
            }
            return proyectada;
          });
      });
    },
  },
  syncLog: {
    findFirst: async () => null,
    create: async (args: Obj) => args,
  },
  async $transaction(fn: (tx: unknown) => Promise<unknown>) {
    return fn(fake);
  },
};

vi.mock("#lib/server/db.js", () => ({ db: fake, prisma: fake }));

const { GET: feed } =
  (await import("../src/routes/api/sync/events/+server.js")) as unknown as {
    GET: (ctx: Obj) => Promise<Response>;
  };

beforeEach(() => {
  store.customers.length = 0;
  store.reservations.length = 0;
});

describe("cifrado — feed de sincronización con el ERP", () => {
  it("entrega los datos del conductor en claro aunque en la base estén cifrados", async () => {
    // Se escribe como lo haría POST /api/reservations: la extensión cifra.
    await fake.customer.upsert({
      where: { docNumberHash: hashDocumento("1020304050") },
      create: {
        docNumber: "1020304050",
        names: "Ana",
        lastnames: "Pérez",
        fullName: "Ana Pérez",
        email: "ana@example.com",
        phone: "3001234567",
      },
      update: { names: "Ana", email: "ana@example.com" },
    });

    const cliente = store.customers[0];
    expect(String(cliente.docNumber)).toMatch(/^enc:v1:/);
    expect(String(cliente.email)).toMatch(/^enc:v1:/);
    expect(cliente.docNumberHash).toBe(hashDocumento("1020304050"));
    expect(cliente.emailHash).toBe(hashEmail("ana@example.com"));

    		const reserva = (await fake.reservation.create({
      data: {
        code: "DIN-2026-0001",
        customerId: store.customers[0].id,
        status: "PAGADA",
        syncRevision: 7,
        vehicleId: "veh-1",
        customerName: "Ana",
        customerLastname: "Pérez",
        customerEmail: "ana@example.com",
        customerPhone: "3001234567",
        customerIdType: "CC",
        customerIdNumber: "1020304050",
      },
    })) as Obj;

    // El llamante recibe en claro; la fila guardada, cifrada.
    expect(reserva.customerEmail).toBe("ana@example.com");
    expect(String(store.reservations[0].customerEmail)).toMatch(/^enc:v1:/);
    expect(store.reservations[0].customerEmailHash).toBe(
      hashEmail("ana@example.com"),
    );

    const url = new URL("http://localhost/api/sync/events?since=0");
    const res = await feed({
      url,
      request: new Request(url, {
        headers: { "x-sync-token": envState.syncToken },
      }),
      cookies: { get: () => undefined },
    });
    const body = (await res.json()) as { reservations: Array<Obj> };

    expect(res.status).toBe(200);
    expect(body.reservations).toHaveLength(1);
    const enviada = body.reservations[0];
    const clienteEnviado = enviada.customer as Obj;
    // El feed entrega al cliente maestro completo, no el snapshot: es el
    // documento y el correo que el ERP usa para casar la reserva.
    expect(clienteEnviado.docNumber).toBe("1020304050");
    expect(clienteEnviado.email).toBe("ana@example.com");
    expect(clienteEnviado.names).toBe("Ana");
    expect(clienteEnviado.docNumberHash).toBeUndefined();
    expect(clienteEnviado.emailHash).toBeUndefined();
  });

  it("el mismo documento dos veces reutiliza el cliente, sin duplicarlo", async () => {
    const datos = (nombre: string) => ({
      where: { docNumberHash: hashDocumento("1020304050") },
      create: {
        docNumber: "1020304050",
        names: nombre,
        email: "ana@example.com",
      },
      update: { names: nombre, email: "ana@example.com" },
    });

    const primero = (await fake.customer.upsert(datos("Ana"))) as Obj;
    const segundo = (await fake.customer.upsert(datos("Ana María"))) as Obj;

    expect(store.customers).toHaveLength(1);
    expect(segundo.id).toBe(primero.id);
    expect(segundo.names).toBe("Ana María");
    // La fila cambió de nombre, pero el documento sigue cifrado y estable.
    expect(descifrar(String(store.customers[0].docNumber))).toBe("1020304050");
    expect(store.customers[0].docNumberHash).toBe(hashDocumento("1020304050"));
  });
});
