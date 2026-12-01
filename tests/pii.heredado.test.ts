import { beforeEach, describe, expect, it } from "vitest";
import { crearPrismaFalso } from "./helpers/fakePrisma.js";
import {
  adoptarHeredadoSinHash,
  cifrar,
  descifrar,
  hashDocumento,
} from "../src/lib/server/pii.js";

/**
 * Adopción del cliente heredado.
 *
 * Antes del cifrado, `customers.docNumber` se guardaba en claro y no existía
 * `docNumberHash`. Un `upsert` por hash no encuentra esas filas (`NULL` no casa
 * con ninguna igualdad) y creaba un cliente duplicado en cada reserva. La
 * adopción rellena el índice ciego antes del `upsert`, con un `UPDATE` crudo
 * (`$executeRaw`) que todavía puede comparar el documento en claro, para que la
 * reserva actualice la fila existente.
 */

type Obj = Record<string, unknown>;

const DOCUMENTO = "1020304050";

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
    ...extra,
  };
}

const { fake, store, limpiar } = crearPrismaFalso();

beforeEach(() => limpiar());

/** El mismo upsert que hace la ruta, ya con el hash rellenado. */
async function upsertDeLaRuta(documento: string, adoptados: number): Promise<Obj> {
  return (await fake.customer.upsert({
    where: { docNumberHash: hashDocumento(documento) },
    create: {
      docType: "CC",
      docNumber: documento,
      names: "Ana",
      lastnames: "Pérez",
      fullName: "Ana Pérez",
      email: "ana@example.com",
      phone: "3001234567",
    },
    update: {
      ...(adoptados > 0 ? { docNumber: documento } : {}),
      docType: "CC",
      names: "Ana",
      lastnames: "Pérez",
      fullName: "Ana Pérez",
      email: "ana@example.com",
      phone: "3001234567",
    },
  })) as Obj;
}

describe("PII — cliente heredado con docNumberHash en NULL", () => {
  it("rellena el hash y el upsert actualiza esa fila en vez de duplicarla", async () => {
    store.customers.push(heredado());

    const adoptados = await adoptarHeredadoSinHash(fake, DOCUMENTO);
    expect(adoptados).toBe(1);
    expect(store.customers[0].docNumberHash).toBe(hashDocumento(DOCUMENTO));

    const cliente = await upsertDeLaRuta(DOCUMENTO, adoptados);

    expect(store.customers).toHaveLength(1);
    expect(cliente.id).toBe("cli_heredado");
    // El documento heredado se cifra en la misma escritura que lo adopta.
    expect(String(store.customers[0].docNumber)).toMatch(/^enc:v1:/);
    expect(descifrar(String(store.customers[0].docNumber))).toBe(DOCUMENTO);
    expect(String(store.customers[0].email)).toMatch(/^enc:v1:/);
  });

  it("no toca nada si el documento no tiene heredado", async () => {
    store.customers.push(
      heredado({
        id: "cli_cifrado",
        docNumber: cifrar("999999"),
        docNumberHash: hashDocumento("999999"),
      }),
    );

    const adoptados = await adoptarHeredadoSinHash(fake, DOCUMENTO);
    expect(adoptados).toBe(0);
    expect(store.customers[0].docNumberHash).toBe(hashDocumento("999999"));
  });

  it("no falla si el duplicado ya existe: actualiza el canónico y deja el heredado al backfill", async () => {
    // Estado real tras la ventana entre el despliegue y el barrido: el heredado
    // sin hash y el duplicado que creó el upsert, con el mismo documento.
    store.customers.push(
      heredado({ id: "cli_heredado", docNumber: DOCUMENTO, docNumberHash: null }),
      heredado({
        id: "cli_duplicado",
        docNumber: cifrar(DOCUMENTO),
        docNumberHash: hashDocumento(DOCUMENTO),
      }),
    );

    const adoptados = await adoptarHeredadoSinHash(fake, DOCUMENTO);
    expect(adoptados).toBe(0);

    const cliente = await upsertDeLaRuta(DOCUMENTO, adoptados);
    expect(cliente.id).toBe("cli_duplicado");
    expect(store.customers).toHaveLength(2);
    expect(store.customers.find((c) => c.id === "cli_heredado")?.docNumberHash).toBeNull();
  });
});
