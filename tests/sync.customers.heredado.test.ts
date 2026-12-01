import { beforeEach, describe, expect, it, vi } from "vitest";
import { crearPrismaFalso } from "./helpers/fakePrisma.js";
import { cifrar, descifrar, hashDocumento } from "../src/lib/server/pii.js";

/**
 * `POST /api/sync/customers` y el cliente heredado.
 *
 * El ERP sincroniza su padrón hacia la web. Antes del cifrado, `customers`
 * guardaba el documento en claro y no tenía `docNumberHash`; una fila así no
 * aparece en una búsqueda por hash, que es la única clave que encuentra al
 * cliente, así que la ruta lo creaba de nuevo y el padrón se partía en dos.
 * La ruta ahora adopta al heredado (le rellena el índice ciego con
 * `adoptarHeredadoSinHash`) antes de buscar, igual que `POST /api/reservations`.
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
  return { db: ref.falso.fake, prisma: ref.falso.fake, dbSinPii: ref.falso.crudo };
});

const { POST } = (await import("../src/routes/api/sync/customers/+server.js")) as unknown as {
  POST: (ctx: Obj) => Promise<Response>;
};

const DOCUMENTO = "1020304050";

const store = ref.falso.store;
const limpiar = ref.falso.limpiar;

beforeEach(() => limpiar());

/** Cliente tal como lo dejó el backfill pendiente: documento en claro, sin hash. */
function heredado(extra: Obj = {}): Obj {
  return {
    id: "cli_heredado",
    docType: "CC",
    docNumber: DOCUMENTO,
    docNumberHash: null,
    names: "Ana",
    lastnames: "Pérez",
    fullName: "Ana Pérez",
    email: "ana@example.com",
    phone: "3001234567",
    license: null,
    hotel: null,
    desktopId: 7,
    syncedWithDesktop: true,
    ...extra,
  };
}

/** Lo que empuja el escritorio: el mismo documento, con datos actualizados. */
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

describe("POST /api/sync/customers — cliente heredado sin índice ciego", () => {
  it("adopta el heredado y lo actualiza en vez de crear un duplicado", async () => {
    store.customers.push(heredado());

    const { status, body } = await sincronizar([empujado()]);

    expect(status).toBe(200);
    expect(body).toMatchObject({ created: 0, updated: 1 });

    // Una sola fila: la heredada, ya con el índice ciego relleno.
    expect(store.customers).toHaveLength(1);
    const fila = store.customers[0];
    expect(fila.id).toBe("cli_heredado");
    expect(fila.docNumberHash).toBe(hashDocumento(DOCUMENTO));

    // Los datos del escritorio reemplazaron a los de la fila heredada.
    expect(descifrar(String(fila.names))).toBe("Ana María");
    expect(descifrar(String(fila.phone))).toBe("3009998877");

    // El documento heredado se cifró en la misma escritura que lo adopta.
    expect(String(fila.docNumber)).toMatch(/^enc:v1:/);
    expect(descifrar(String(fila.docNumber))).toBe(DOCUMENTO);
    expect(String(fila.email)).toMatch(/^enc:v1:/);
    expect(descifrar(String(fila.email))).toBe("ana.maria@example.com");
  });

  it("crea el cliente nuevo cifrado y no lo duplica en la siguiente pasada", async () => {
    const primera = await sincronizar([empujado()]);
    expect(primera.status).toBe(200);
    expect(primera.body).toMatchObject({ created: 1, updated: 0 });

    const segunda = await sincronizar([empujado()]);
    expect(segunda.status).toBe(200);
    expect(segunda.body).toMatchObject({ created: 0, updated: 1 });

    expect(store.customers).toHaveLength(1);
    expect(store.customers[0].docNumberHash).toBe(hashDocumento(DOCUMENTO));
    expect(descifrar(String(store.customers[0].docNumber))).toBe(DOCUMENTO);
  });

  it("responde 200 si el duplicado ya existe y deja el heredado al backfill", async () => {
    // Estado de la ventana entre el despliegue y el barrido: el heredado sin
    // hash y el duplicado que creó la búsqueda por hash.
    store.customers.push(
      heredado(),
      heredado({
        id: "cli_duplicado",
        docNumber: cifrar(DOCUMENTO),
        docNumberHash: hashDocumento(DOCUMENTO),
      }),
    );

    const { status, body } = await sincronizar([empujado()]);

    // La adopción choca con la clave única (`P2002`), no falla la sincronización.
    expect(status).toBe(200);
    expect(body).toMatchObject({ created: 0, updated: 1 });
    expect(store.customers).toHaveLength(2);
    expect(store.customers.find((c) => c.id === "cli_heredado")?.docNumberHash).toBeNull();
    expect(
      descifrar(String(store.customers.find((c) => c.id === "cli_duplicado")?.names)),
    ).toBe("Ana María");
  });
});
