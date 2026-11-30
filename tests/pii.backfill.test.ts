import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CAMPOS_PII_CLIENTE,
  PREFIJO_CIFRADO,
  hashDocumento,
  hashEmail,
  olvidarClaves,
} from "../src/lib/server/pii.js";
import { crearPrismaFalso, type Fila } from "./helpers/fakePrisma.js";

/**
 * Migración de datos (`POST /api/admin/pii/cifrar`).
 *
 * El bug que cubre la parte del contador: pendiente se definía como
 * `NOT { docNumber: { startsWith: 'enc:v1:' } }`. Una fila con `docNumber` vacío
 * cumple esa condición (la cadena vacía no empieza por el prefijo), entra en
 * todos los lotes y `cifrarCampos` no la cambia, porque no cifra cadenas
 * vacías. Resultado: la fila se repite en cada llamada y `restantes` no baja
 * nunca, así que el bucle del runbook no termina.
 *
 * El Prisma de mentira es el compartido (`tests/helpers/fakePrisma.ts`, el de
 * `pii.flow.test.ts`) y evalúa el `where` con la lógica de tres valores de SQL
 * (NULL no es un valor comparable), que es lo que hace visible el fallo.
 */

const sesion = vi.hoisted(() => ({ admin: true }));

vi.mock("#lib/server/adminAuth.js", () => ({
  isUserAdmin: () => sesion.admin,
}));

// `dbSinPii` es la vista cruda: la migración necesita ver el ciphertext, no
// valores descifrados (y nunca debe rehashear un documento ya cifrado).
const { crudo, store, escrituras, limpiar } = crearPrismaFalso();

vi.mock("#lib/server/db.js", () => ({ dbSinPii: crudo }));

const { POST } =
  (await import("../src/routes/api/admin/pii/cifrar/+server.js")) as unknown as {
    POST: (ctx: unknown) => Promise<Response>;
  };

const SIN_DATOS = Object.fromEntries(
  CAMPOS_PII_CLIENTE.map((campo) => [campo, ""]),
);

function cliente(extra: Fila, createdAt: number): Fila {
  return {
    id: `cli_${createdAt}`,
    ...SIN_DATOS,
    ...extra,
    createdAt,
  };
}

function reserva(extra: Fila, createdAt: number): Fila {
  return {
    id: `res_${createdAt}`,
    customerName: "",
    customerLastname: "",
    customerEmail: "",
    customerPhone: "",
    customerIdNumber: "",
    customerLicense: "",
    customerLicenseExp: "",
    customerHotel: "",
    ...extra,
    createdAt,
  };
}

type Respuesta = {
  ok: boolean;
  error?: string;
  dryRun?: boolean;
  clientes: { procesados: number; pendientesAntes: number; restantes: number };
  reservas: { procesadas: number; pendientesAntes: number; restantes: number };
};

async function correr(params = ""): Promise<{
  status: number;
  body: Respuesta;
}> {
  const url = new URL(`http://localhost/api/admin/pii/cifrar${params}`);
  const respuesta = await POST({ url, cookies: { get: () => undefined } });
  return {
    status: respuesta.status,
    body: (await respuesta.json()) as Respuesta,
  };
}

function cifrado(valor: unknown): boolean {
  return typeof valor === "string" && valor.startsWith(PREFIJO_CIFRADO);
}

/** Cliente con datos personales en claro, el caso normal del backfill. */
function clienteConDatos(createdAt: number): Fila {
  return cliente(
    {
      docNumber: `10${createdAt}`,
      names: `Nombre ${createdAt}`,
      email: `cliente${createdAt}@example.com`,
      phone: `300000000${createdAt}`,
    },
    createdAt,
  );
}

beforeEach(() => {
  if (sesion.admin === false) sesion.admin = true;
  process.env.PII_KEY = Buffer.alloc(32, 5).toString("base64");
  olvidarClaves();
  limpiar();
});

afterEach(() => {
  delete process.env.PII_KEY;
  olvidarClaves();
});

describe("POST /api/admin/pii/cifrar — autorización", () => {
  it("exige sesión de administrador y no toca ninguna fila sin ella", async () => {
    store.customers.push(clienteConDatos(1));
    store.reservations.push(
      reserva({ customerName: "Ana", customerIdNumber: "1020304050" }, 1),
    );
    sesion.admin = false;

    const { status, body } = await correr();

    expect(status).toBe(401);
    expect(body.ok).toBe(false);
    expect(body.error).toMatch(/no autorizado/i);
    // Ni cifra ni cuenta: la respuesta no filtra nada del contenido.
    expect(escrituras.customer).toBe(0);
    expect(escrituras.reservation).toBe(0);
    expect(cifrado(store.customers[0].docNumber)).toBe(false);
    expect(cifrado(store.reservations[0].customerIdNumber)).toBe(false);
  });

  it("también la rechaza con dryRun: el parámetro no abre la puerta", async () => {
    sesion.admin = false;

    const { status } = await correr("?dryRun=true&lote=1");

    expect(status).toBe(401);
    expect(escrituras.customer).toBe(0);
  });
});

describe("POST /api/admin/pii/cifrar — dryRun", () => {
  it("cuenta lo pendiente sin escribir nada", async () => {
    store.customers.push(cliente({}, 1));
    store.customers.push(clienteConDatos(2));
    store.reservations.push(
      reserva({ customerName: "Ana", customerIdNumber: "1020304050" }, 1),
    );

    const { body } = await correr("?dryRun=true");

    expect(body.dryRun).toBe(true);
    expect(body.clientes.pendientesAntes).toBe(1);
    expect(body.clientes.procesados).toBe(1);
    // `restantes` no baja porque no se ha migrado ninguna fila.
    expect(body.clientes.restantes).toBe(1);
    expect(body.reservas.restantes).toBe(1);

    expect(escrituras.customer).toBe(0);
    expect(escrituras.reservation).toBe(0);
    expect(store.customers[1].docNumber).toBe("102");
    expect(store.customers[1].docNumberHash).toBeUndefined();
    expect(store.reservations[0].customerName).toBe("Ana");

    // Y la llamada real sí migra lo que el dryRun anunció.
    const real = await correr();
    expect(real.body.clientes.restantes).toBe(0);
    expect(cifrado(store.customers[1].docNumber)).toBe(true);
  });
});

describe("POST /api/admin/pii/cifrar — idempotencia", () => {
  it("llamarla dos veces no reescribe ni duplica el cifrado", async () => {
    store.customers.push(clienteConDatos(1));
    store.reservations.push(
      reserva({ customerName: "Ana", customerIdNumber: "1020304050" }, 1),
    );

    const primera = await correr();
    expect(primera.body.clientes.restantes).toBe(0);
    expect(primera.body.reservas.restantes).toBe(0);
    expect(escrituras.customer).toBe(1);
    expect(escrituras.reservation).toBe(1);

    const docCifrado = store.customers[0].docNumber;
    const reservaCifrada = store.reservations[0].customerIdNumber;
    expect(cifrado(docCifrado)).toBe(true);

    const segunda = await correr();

    // Nada pendiente y ninguna escritura nueva.
    expect(segunda.body.clientes.pendientesAntes).toBe(0);
    expect(segunda.body.reservas.pendientesAntes).toBe(0);
    expect(segunda.body.clientes.restantes).toBe(0);
    expect(escrituras.customer).toBe(1);
    expect(escrituras.reservation).toBe(1);
    // El ciphertext es el mismo: no se cifró dos veces (eso lo haría ilegible).
    expect(store.customers[0].docNumber).toBe(docCifrado);
    expect(store.reservations[0].customerIdNumber).toBe(reservaCifrada);
  });
});

describe("POST /api/admin/pii/cifrar — contador de pendientes", () => {
  it("no deja en pendientes las filas con el documento vacío", async () => {
    // Sin documento y sin nada más que cifrar: no hay trabajo que hacer.
    store.customers.push(cliente({}, 1));
    // Sin documento, pero con nombre y correo en claro: sí hay que migrarla.
    store.customers.push(
      cliente({ names: "Luis", email: "luis@example.com" }, 2),
    );
    // Con documento y resto de datos personales.
    store.customers.push(
      cliente(
        {
          docNumber: "1053847291",
          names: "Ana",
          email: "ana@example.com",
          phone: "3001234567",
        },
        3,
      ),
    );

    store.reservations.push(
      reserva({ customerIdNumber: "", customerName: "Luis" }, 1),
    );
    store.reservations.push(
      reserva(
        {
          customerIdNumber: "1020304050",
          customerName: "Ana",
          customerEmail: "ana@example.com",
        },
        2,
      ),
    );

    const { body: primera } = await correr();

    // Tres clientes, dos con datos personales en claro; la vacía no cuenta.
    expect(primera.clientes.pendientesAntes).toBe(2);
    expect(primera.clientes.restantes).toBe(0);
    expect(primera.reservas.pendientesAntes).toBe(2);
    expect(primera.reservas.restantes).toBe(0);

    const [vacio, sinDoc, conDoc] = store.customers as Fila[];
    // La fila vacía no se escribe: no había nada que cifrar.
    expect(escrituras.customer).toBe(2);
    expect(CAMPOS_PII_CLIENTE.every((campo) => vacio[campo] === "")).toBe(true);

    expect(cifrado(conDoc.docNumber)).toBe(true);
    expect(cifrado(conDoc.email)).toBe(true);
    expect(conDoc.docNumberHash).toBe(hashDocumento("1053847291"));
    expect(conDoc.emailHash).toBe(hashEmail("ana@example.com"));
    // Sin documento se cifra igual el resto y no se inventa un índice.
    expect(sinDoc.docNumber).toBe("");
    expect(sinDoc.docNumberHash).toBeUndefined();
    expect(cifrado(sinDoc.email)).toBe(true);
    expect(sinDoc.emailHash).toBe(hashEmail("luis@example.com"));

    expect(cifrado(store.reservations[0].customerName)).toBe(true);
    expect(cifrado(store.reservations[1].customerIdNumber)).toBe(true);
    expect(store.reservations[1].customerIdNumberHash).toBe(
      hashDocumento("1020304050"),
    );
  });

  it("converge a 0 por lotes aunque haya filas vacías intercaladas", async () => {
    store.customers.push(cliente({}, 1));
    store.customers.push(
      cliente({ docNumber: "111", names: "Ana", email: "ana@example.com" }, 2),
    );
    store.customers.push(cliente({}, 3));
    store.customers.push(
      cliente({ docNumber: "222", names: "Beto", email: "beto@example.com" }, 4),
    );

    // Con el `where` antiguo la fila vacía (createdAt 1) ocupaba el único cupo
    // del lote en cada llamada y `restantes` nunca bajaba de 3.
    const restantes: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      const paso = await correr("?lote=1");
      restantes.push(paso.body.clientes.restantes);
      if (paso.body.clientes.restantes === 0) break;
    }

    expect(restantes).toEqual([1, 0]);
    expect(escrituras.customer).toBe(2);
  });
});
