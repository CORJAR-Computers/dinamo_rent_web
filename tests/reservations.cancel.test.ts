import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Cookies } from "@sveltejs/kit";

/**
 * Regresión: cancelar una reserva en la web tiene que emitir un evento del
 * feed. Durante un tiempo el `DELETE /api/reservations/:id` cambiaba el estado
 * pero no movía `syncRevision`, así que el mostrador (que sigue el feed por
 * cursor) nunca se enteraba: la reserva local seguía viva y el operador podía
 * cobrarla o entregar el vehículo.
 */

type Obj = Record<string, unknown>;

const state = vi.hoisted(() => ({
  isAdmin: true,
  revision: 77,
  updates: [] as Obj[],
  logs: [] as Obj[],
  transacciones: 0,
}));

vi.mock("#lib/server/adminAuth.js", () => ({
  isUserAdmin: () => state.isAdmin,
}));

vi.mock("#lib/server/db.js", () => ({
  db: {
    // La cancelación y su revisión se escriben juntas o no se escribe ninguna.
    $transaction: async (fn: (txn: Obj) => Promise<unknown>) => {
      state.transacciones++;
      return fn({
        reservation: {
          update: async (args: Obj) => {
            state.updates.push(args);
            const where = args.where as Obj;
            const data = args.data as Obj;
            return {
              id: where.id,
              code: "DIN-2026-0042",
              status: data.status ?? "CANCELADA",
            };
          },
        },
        syncLog: {
          create: async (args: Obj) => {
            state.logs.push(args);
            return args;
          },
        },
        // `nextSyncRevision` usa `$queryRaw` como etiqueta de plantilla.
        $queryRaw: async () => [{ revision: state.revision }],
      });
    },
  },
}));

const { DELETE } =
  (await import("../src/routes/api/reservations/[id]/+server.js")) as unknown as {
    DELETE: Handler;
  };

type Handler = (ctx: { params: Obj; cookies: Cookies }) => Promise<Response>;

const cookies = {
  get: vi.fn(),
  set: vi.fn(),
  delete: vi.fn(),
} as unknown as Cookies;

function cancel(id = "res_1"): Promise<Response> {
  return DELETE({ params: { id }, cookies });
}

beforeEach(() => {
  state.isAdmin = true;
  state.revision = 77;
  state.updates = [];
  state.logs = [];
  state.transacciones = 0;
});

describe("DELETE /api/reservations/:id — evento de sincronización", () => {
  it("cancela dentro de una transacción y mueve la revisión del feed", async () => {
    const res = await cancel();

    expect(res.status).toBe(200);
    expect(state.transacciones).toBe(1);
    // Primero el estado, después la revisión global que lee el ERP.
    expect(state.updates[0]).toEqual({
      where: { id: "res_1" },
      data: { status: "CANCELADA" },
    });
    expect(state.updates[1]).toEqual({
      where: { id: "res_1" },
      data: { syncRevision: 77 },
    });
    expect(state.logs).toHaveLength(1);
    expect(String((state.logs[0].data as Obj).message)).toContain("cancelada");
  });

  it("no toca la base sin sesión administrativa", async () => {
    state.isAdmin = false;

    const res = await cancel();

    expect(res.status).toBe(401);
    expect(state.transacciones).toBe(0);
    expect(state.updates).toHaveLength(0);
  });
});
