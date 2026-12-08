import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CAMPOS_IMAGENES_RESERVA,
  CAMPOS_PII_CLIENTE,
  CAMPOS_PII_RESERVA_TEXTO,
  PREFIJO_CIFRADO,
  SELECT_PII_CLIENTE,
  SELECT_PII_IMAGENES,
  SELECT_PII_RESERVA,
  datosClienteCifrados,
  datosReservaCifrados,
  hashDocumento,
  hashEmail,
  olvidarClaves,
  selectDeCampos,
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
  clientes: {
    procesados: number;
    escritos: number;
    conflictos: number;
    pendientesAntes: number;
    restantes: number;
  };
  reservas: {
    procesadas: number;
    escritas: number;
    conflictos: number;
    pendientesAntes: number;
    restantes: number;
  };
  imagenes: {
    procesadas: number;
    escritas: number;
    conflictos: number;
    pendientesAntes: number;
    restantes: number;
  };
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

describe("POST /api/admin/pii/cifrar — fotos del expediente", () => {
  const FOTO = (relleno: string) => `data:image/webp;base64,${relleno.repeat(64)}`;
  const FOTOS = {
    docPhotoUrl: FOTO("A"),
    licensePhotoUrl: FOTO("B"),
    signatureDataUrl: FOTO("C"),
  };

  it("cifra las tres fotos en su propio lote y deja de contarlas", async () => {
    store.reservations.push(reserva({ ...FOTOS }, 1));

    const { body } = await correr();

    expect(body.imagenes.escritas).toBe(1);
    expect(body.imagenes.restantes).toBe(0);
    // La firma entra igual que el documento y la licencia.
    for (const campo of ["docPhotoUrl", "licensePhotoUrl", "signatureDataUrl"] as const) {
      expect(cifrado(store.reservations[0][campo]), campo).toBe(true);
      expect(store.reservations[0][campo], campo).not.toContain("data:image");
    }

    // Segunda pasada: ya no queda nada pendiente y no se reescribe.
    const segunda = await correr();
    expect(segunda.body.imagenes.pendientesAntes).toBe(0);
    expect(segunda.body.imagenes.escritas).toBe(0);
  });

  it("no reescribe una foto ya cifrada y conserva su ciphertext", async () => {
    // Fila a medio migrar: el documento ya es ciphertext, la licencia sigue en
    // claro. El barrido debe tocar solo lo que falta.
    const yaCifrada = datosReservaCifrados({ docPhotoUrl: FOTOS.docPhotoUrl })
      .docPhotoUrl as string;
    store.reservations.push(
      reserva(
        {
          docPhotoUrl: yaCifrada,
          licensePhotoUrl: FOTOS.licensePhotoUrl,
          signatureDataUrl: null,
        },
        1,
      ),
    );

    const { body } = await correr();

    expect(body.imagenes.escritas).toBe(1);
    expect(body.imagenes.restantes).toBe(0);
    // El ciphertext previo no se vuelve a cifrar (quedaría ilegible).
    expect(store.reservations[0].docPhotoUrl).toBe(yaCifrada);
    expect(cifrado(store.reservations[0].licensePhotoUrl)).toBe(true);
    expect(store.reservations[0].signatureDataUrl).toBeNull();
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

describe("POST /api/admin/pii/cifrar — choque de docNumberHash", () => {
  it("cuenta el conflicto, no aborta la petición y sigue con el resto del lote", async () => {
    // El duplicado que deja la ventana entre el despliegue y el barrido: la fila
    // vieja sigue en claro y la que creó el código nuevo ya tiene el hash.
    const documento = "1020304050";
    const yaCifrado = datosClienteCifrados({
      docNumber: documento,
      names: "Ana",
      email: "ana@example.com",
    });

    store.customers.push(cliente({ docNumber: documento, names: "Ana" }, 1));
    store.customers.push(cliente({ ...yaCifrado }, 2));
    store.customers.push(clienteConDatos(3));
    store.reservations.push(
      reserva({ customerIdNumber: "1030", customerName: "Luis" }, 1),
    );

    const { status, body } = await correr("?lote=10");

    // La petición no se cae: el choque es una fila, no el lote.
    expect(status).toBe(200);
    // La ya cifrada no está pendiente; sí la vieja y la normal.
    expect(body.clientes.pendientesAntes).toBe(2);
    expect(body.clientes.escritos).toBe(1);
    expect(body.clientes.conflictos).toBe(1);
    expect(body.clientes.restantes).toBe(0);
    // Y la reserva del mismo lote se migró igual.
    expect(body.reservas.escritas).toBe(1);
    expect(body.reservas.restantes).toBe(0);

    const [vieja, duplicada, normal] = store.customers as Fila[];
    // La conflictiva se queda en claro y sin hash: hay que fusionarla a mano.
    expect(vieja.docNumber).toBe(documento);
    expect(vieja.docNumberHash).toBeUndefined();
    expect(duplicada.docNumberHash).toBe(yaCifrado.docNumberHash);
    expect(cifrado(normal.docNumber)).toBe(true);
  });

  it("deja restantes en 0 en las llamadas siguientes, sin bucle", async () => {
    const documento = "1020304050";
    const yaCifrado = datosClienteCifrados({
      docNumber: documento,
      names: "Ana",
    });
    store.customers.push(cliente({ docNumber: documento, names: "Ana" }, 1));
    store.customers.push(cliente({ ...yaCifrado }, 2));

    const primera = await correr();
    expect(primera.status).toBe(200);
    expect(primera.body.clientes.conflictos).toBe(1);
    expect(primera.body.clientes.restantes).toBe(0);

    // La fila sigue pendiente en la base, pero el contador ya no la cuenta:
    // repetir la llamada no es la forma de resolverla.
    const segunda = await correr();
    expect(segunda.status).toBe(200);
    expect(segunda.body.clientes.pendientesAntes).toBe(1);
    expect(segunda.body.clientes.escritos).toBe(0);
    expect(segunda.body.clientes.conflictos).toBe(1);
    expect(segunda.body.clientes.restantes).toBe(0);

    // El contador de escrituras del fake cuenta intentos, no filas guardadas.
    expect(escrituras.customer).toBe(2);
    expect(cifrado(store.customers[0].docNumber)).toBe(false);
  });
});

describe("POST /api/admin/pii/cifrar — filas parcialmente cifradas", () => {
  it("no rehashea un documento ya cifrado y conserva su índice", async () => {
    const documento = "1020304050";
    // Fila a medio migrar: el documento ya es ciphertext (con su hash bueno)
    // pero el nombre y el teléfono siguen en claro. Al rehashear el ciphertext,
    // el índice dejaba de corresponder al documento real.
    const previo = datosClienteCifrados({
      docNumber: documento,
      email: "ana@example.com",
    });
    store.customers.push(
      cliente(
        {
          docNumber: previo.docNumber,
          docNumberHash: previo.docNumberHash,
          email: previo.email,
          emailHash: previo.emailHash,
          names: "Ana",
          phone: "3001234567",
        },
        1,
      ),
    );

    const { status, body } = await correr();

    expect(status).toBe(200);
    expect(body.clientes.escritos).toBe(1);
    expect(body.clientes.conflictos).toBe(0);
    expect(body.clientes.restantes).toBe(0);

    const fila = store.customers[0] as Fila;
    // El ciphertext no se toca y el hash sigue siendo el del documento real.
    expect(fila.docNumber).toBe(previo.docNumber);
    expect(fila.docNumberHash).toBe(previo.docNumberHash);
    expect(fila.emailHash).toBe(previo.emailHash);
    // Si se hubiera rehasheado, el hash sería el del ciphertext: distinto.
    expect(fila.docNumberHash).not.toBe(hashDocumento(String(fila.docNumber)));
    // Y lo que sí estaba en claro se cifra.
    expect(cifrado(fila.names)).toBe(true);
    expect(cifrado(fila.phone)).toBe(true);
  });

  it("hace lo mismo con el snapshot de una reserva", async () => {
    const previo = datosReservaCifrados({
      customerIdNumber: "1020304050",
      customerEmail: "ana@example.com",
    });
    store.reservations.push(
      reserva(
        {
          customerIdNumber: previo.customerIdNumber,
          customerIdNumberHash: previo.customerIdNumberHash,
          customerEmail: previo.customerEmail,
          customerEmailHash: previo.customerEmailHash,
          customerPhone: "3001234567",
        },
        1,
      ),
    );

    const { status, body } = await correr();

    expect(status).toBe(200);
    expect(body.reservas.escritas).toBe(1);
    expect(body.reservas.restantes).toBe(0);

    const fila = store.reservations[0] as Fila;
    expect(fila.customerIdNumber).toBe(previo.customerIdNumber);
    expect(fila.customerIdNumberHash).toBe(previo.customerIdNumberHash);
    expect(fila.customerEmailHash).toBe(previo.customerEmailHash);
    expect(cifrado(fila.customerPhone)).toBe(true);
  });
});

describe("POST /api/admin/pii/cifrar — select derivado de la lista", () => {
  it("pide todos los campos personales, también los que se añadan mañana", () => {
    // El `where` ya salía de la lista, pero el `select` era una copia a mano: un
    // campo nuevo quedaba marcado como pendiente y nunca se cifraba, así que
    // `restantes` no bajaba de 0 y el bucle del runbook no terminaba. Comparar
    // con la derivación caza esa copia antes de que llegue al runbook.
    expect(SELECT_PII_CLIENTE).toEqual(selectDeCampos(CAMPOS_PII_CLIENTE));
    expect(SELECT_PII_RESERVA).toEqual(selectDeCampos(CAMPOS_PII_RESERVA_TEXTO));
    expect(SELECT_PII_IMAGENES).toEqual(selectDeCampos(CAMPOS_IMAGENES_RESERVA));

    // Cada campo de cada lista se pide: si falta uno, su fila se cuenta como
    // pendiente pero nunca se cifra y `restantes` se queda clavado.
    for (const campo of CAMPOS_PII_CLIENTE) {
      expect(SELECT_PII_CLIENTE, campo).toHaveProperty(campo, true);
    }
    for (const campo of CAMPOS_PII_RESERVA_TEXTO) {
      expect(SELECT_PII_RESERVA, campo).toHaveProperty(campo, true);
    }
    for (const campo of CAMPOS_IMAGENES_RESERVA) {
      expect(SELECT_PII_IMAGENES, campo).toHaveProperty(campo, true);
    }

    // La derivación no tiene lista blanca: un campo que todavía no existe entra
    // solo, que es lo que hacía falta.
    expect(selectDeCampos(["customerName", "campoFuturo"])).toEqual({
      id: true,
      customerName: true,
      campoFuturo: true,
    });
  });
});
