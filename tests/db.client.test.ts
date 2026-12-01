import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * `src/lib/server/db.ts` crea el `PrismaClient` (y con él el `PrismaPg` y su
 * pool) al evaluarse. Si el módulo se evalúa dos veces en el mismo proceso —dos
 * copias del bundle, por ejemplo—, sin caché se abriría un segundo cliente.
 *
 * `db` y `dbSinPii` no son dos clientes: `$extends` reutiliza motor y adaptador
 * del base, así que ambos nombres comparten un solo pool. Lo que se comprueba
 * aquí es que la caché de `globalThis` funciona también con
 * `NODE_ENV=production`, que era el único entorno donde no se guardaba.
 */

const NODE_ENV_ORIGINAL = process.env.NODE_ENV;

afterEach(() => {
  process.env.NODE_ENV = NODE_ENV_ORIGINAL;
  vi.resetModules();
});

describe("db — un cliente por proceso", () => {
  it("reutiliza el cliente base al reevaluar el módulo en producción", async () => {
    process.env.NODE_ENV = "production";
    process.env.DATABASE_URL = "postgresql://usuario:clave@127.0.0.1:5432/inexistente";

    const primera = await import("../src/lib/server/db.js");
    vi.resetModules();
    const segunda = await import("../src/lib/server/db.js");

    expect(segunda.dbSinPii).toBe(primera.dbSinPii);
    expect(segunda.db).toBe(primera.db);
  });

  it("extiende el mismo motor: no hay un segundo pool", async () => {
    process.env.DATABASE_URL = "postgresql://usuario:clave@127.0.0.1:5432/inexistente";
    const { db, dbSinPii } = await import("../src/lib/server/db.js");

    type ConMotor = {
      _engine?: unknown;
      _appliedParent?: { _engine?: unknown };
      _engineConfig?: { adapter?: unknown };
      _appliedParentConfig?: { adapter?: unknown };
    };
    const motor = (cliente: ConMotor) => cliente._engine ?? cliente._appliedParent?._engine;
    const adaptador = (cliente: ConMotor) =>
      cliente._engineConfig?.adapter ??
      (cliente._appliedParent as ConMotor | undefined)?._engineConfig?.adapter;

    const extendido = db as unknown as ConMotor;
    const base = dbSinPii as unknown as ConMotor;

    expect(extendido).not.toBe(base);
    expect(motor(extendido)).toBe(motor(base));
    expect(adaptador(extendido)).toBe(adaptador(base));
  });
});
