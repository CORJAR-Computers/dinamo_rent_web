import { beforeEach, describe, expect, it, vi } from "vitest";
import { crearPrismaFalso } from "./helpers/fakePrisma.js";
import { descifrar, hashDocumento } from "../src/lib/server/pii.js";

/**
 * `POST /api/sync/customers`: alta y actualización por índice ciego.
 *
 * El ERP sincroniza su padrón hacia la web. El documento se guarda cifrado, así
 * que la única clave que encuentra al cliente es `docNumberHash`; si la ruta no
 * lo usara, cada pasada crearía un duplicado y el padrón se partiría en dos.
 *
 * El cliente falso usa la extensión real de cifrado, así que estas pruebas ven
 * lo mismo que vería Postgres: el `docNumberHash` y el `enc:v1:` en la fila.
 */

type Obj = Record<string, unknown>;

const ref = vi.hoisted(() => ({
  falso: undefined as unknown as ReturnType<typeof crearPrismaFalso>,
}));

vi.mock("#lib/server/adminAuth.js", () => ({
  verifySyncToken: () => true,
  isUserAdmin: () => false,
}));

vi.mock("#lib/server/db.js", async () => {
  const { crearPrismaFalso } = await import("./helpers/fakePrisma.js");
  ref.falso = crearPrismaFalso();
  return { db: ref.falso.fake, prisma: ref.falso.fake };
});

const { POST } = (await import("../src/routes/api/sync/customers/+server.js")) as unknown as {
  POST: (ctx: Obj) => Promise<Response>;
};

const DOCUMENTO = "1020304050";

const store = ref.falso.store;
const limpiar = ref.falso.limpiar;

beforeEach(() => limpiar());

/** Lo que empuja el escritorio. */
function empujado(extra: Obj = {}): Obj {
  return {
    id: 7,
    noDoc: DOCUMENTO,
    nombres: "Ana María",
    apellidos: "Pérez",
    nombreCompleto: "Ana María Pérez",
    email: "ANA.MARIA@example.com",
    celular: "3009998877",
    ...extra,
  };
}

async function sincronizar(customers: Obj[]): Promise<{ status: number; body: Obj }> {
  const res = await POST({
    request: new Request("http://localhost/api/sync/customers", {
      method: "POST",
      body: JSON.stringify({ customers }),
    }),
    cookies: {},
  });
  return { status: res.status, body: (await res.json()) as Obj };
}

describe("POST /api/sync/customers — alta y actualización por índice ciego", () => {
  it("crea el cliente nuevo cifrado y no lo duplica en la siguiente pasada", async () => {
    const primera = await sincronizar([empujado()]);
    expect(primera.status).toBe(200);
    expect(primera.body).toMatchObject({ created: 1, updated: 0 });

    const segunda = await sincronizar([empujado()]);
    expect(segunda.status).toBe(200);
    expect(segunda.body).toMatchObject({ created: 0, updated: 1 });

    expect(store.customers).toHaveLength(1);
    expect(store.customers[0].docNumberHash).toBe(hashDocumento(DOCUMENTO));
    expect(String(store.customers[0].docNumber)).toMatch(/^enc:v1:/);
    expect(descifrar(String(store.customers[0].docNumber))).toBe(DOCUMENTO);
    expect(descifrar(String(store.customers[0].email))).toBe("ana.maria@example.com");
  });
});