import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CAMPOS_IMAGENES_RESERVA,
  CAMPOS_PII_RESERVA,
  PREFIJO_CIFRADO,
  cifrar,
  clienteDescifrado,
  datosClienteCifrados,
  datosReservaCifrados,
  descifrar,
  esCifrado,
  extensionPii,
  hashDocumento,
  hashEmail,
  olvidarClaves,
  reservaDescifrada,
  whereConIndices,
} from "../src/lib/server/pii.js";

const CLAVE = "PII_KEY";

function cifrado(valor: unknown): boolean {
  return typeof valor === "string" && valor.startsWith(PREFIJO_CIFRADO);
}

describe("pii — cifrado en reposo", () => {
  beforeEach(() => {
    process.env[CLAVE] = Buffer.alloc(32, 7).toString("base64");
    olvidarClaves();
  });

  afterEach(() => {
    delete process.env[CLAVE];
    olvidarClaves();
  });

  it("cifra y descifra un valor sin perderlo", () => {
    const valor = "1053847291";
    const cifradoValor = cifrar(valor);

    expect(cifradoValor).not.toContain(valor);
    expect(esCifrado(cifradoValor)).toBe(true);
    expect(descifrar(cifradoValor)).toBe(valor);
  });

  it("no produce el mismo ciphertext dos veces (IV aleatorio)", () => {
    expect(cifrar("1053847291")).not.toBe(cifrar("1053847291"));
  });

  it("conserva las filas antiguas sin cifrar", () => {
    expect(descifrar("1053847291")).toBe("1053847291");
  });

  it("detecta un valor manipulado en la base", () => {
    const valor = cifrar("1053847291");
    const roto = valor.slice(0, -2) + (valor.endsWith("A") ? "BB" : "AA");

    expect(() => descifrar(roto)).toThrow(/no se pudo descifrar/i);
  });

  it("falla cerrado sin PII_KEY en producción", () => {
    delete process.env[CLAVE];
    olvidarClaves();
    const entorno = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";

    try {
      expect(() => cifrar("1053847291")).toThrow(/PII_KEY/);
    } finally {
      process.env.NODE_ENV = entorno;
    }
  });

  it("rechaza una PII_KEY de longitud incorrecta", () => {
    process.env[CLAVE] = Buffer.alloc(16, 1).toString("base64");
    olvidarClaves();

    expect(() => cifrar("x")).toThrow(/32 bytes/);
  });
});

describe("pii — índices ciegos", () => {
  beforeEach(() => {
    process.env[CLAVE] = Buffer.alloc(32, 7).toString("base64");
    olvidarClaves();
  });

  afterEach(() => {
    delete process.env[CLAVE];
    olvidarClaves();
  });

  it("normaliza el documento y el correo igual que se guardan", () => {
    expect(hashDocumento(" 1053847291 ")).toBe(hashDocumento("1053847291"));
    expect(hashEmail(" Cliente@Example.COM ")).toBe(
      hashEmail("cliente@example.com"),
    );
  });

  it("el índice no revela el valor ni coincide con otro campo", () => {
    const documento = "1053847291";

    expect(hashDocumento(documento)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashDocumento(documento)).not.toContain(documento);
    expect(hashDocumento(documento)).not.toBe(hashEmail(documento));
  });

  it("traduce un where por campo cifrado a su índice", () => {
    const where = whereConIndices({
      docNumber: "1053847291",
      code: "DIN-2026-0001",
      OR: [{ email: " A@B.CO " }, { customerIdNumber: "1053847291" }],
    });

    expect(where.docNumber).toBeUndefined();
    expect(where.email).toBeUndefined();
    expect(where.docNumberHash).toBe(hashDocumento("1053847291"));
    expect(where.code).toBe("DIN-2026-0001");
    expect(where.OR).toEqual([
      { emailHash: hashEmail("a@b.co") },
      { customerIdNumberHash: hashDocumento("1053847291") },
    ]);
  });
});

describe("pii — datos de escritura y lectura", () => {
  beforeEach(() => {
    process.env[CLAVE] = Buffer.alloc(32, 7).toString("base64");
    olvidarClaves();
  });

  afterEach(() => {
    delete process.env[CLAVE];
    olvidarClaves();
  });

  it("cifra las fotos del expediente al escribir", () => {
    const datos = datosReservaCifrados({
      customerName: "Ana",
      docPhotoUrl: "data:image/webp;base64,AAAA",
      licensePhotoUrl: "data:image/png;base64,BBBB",
      signatureDataUrl: "data:image/png;base64,CCCC",
    });

    expect(cifrado(datos.docPhotoUrl)).toBe(true);
    expect(cifrado(datos.licensePhotoUrl)).toBe(true);
    expect(cifrado(datos.signatureDataUrl)).toBe(true);
    // El data URL completo no queda reconocible dentro del ciphertext.
    expect(String(datos.docPhotoUrl)).not.toContain("data:image");
  });

  it("tiene las tres fotos del expediente entre los campos personales", () => {
    // Si alguien las saca de la lista, dejan de cifrarse al escribir y de
    // descifrarse al leer: este test es el que lo impide.
    expect(CAMPOS_PII_RESERVA).toEqual(
      expect.arrayContaining([
        "docPhotoUrl",
        "licensePhotoUrl",
        "signatureDataUrl",
      ]),
    );
    for (const campo of CAMPOS_IMAGENES_RESERVA) {
      expect(CAMPOS_PII_RESERVA).toContain(campo);
    }
  });

  it("descifra las fotos en cualquier lectura que las traiga", () => {
    const fila = reservaDescifrada({
      customerName: cifrar("Ana"),
      docPhotoUrl: cifrar("data:image/webp;base64,AAAA"),
      licensePhotoUrl: null,
    });

    // El texto y las imágenes vuelven en claro: la extensión solo toca las claves
    // que vengan en la fila, así que un `select` que no las pida no paga nada.
    expect(fila.customerName).toBe("Ana");
    expect(fila.docPhotoUrl).toBe("data:image/webp;base64,AAAA");
    expect(esCifrado(fila.docPhotoUrl)).toBe(false);
    // Un `null` no se toca: no hay nada que descifrar.
    expect(fila.licensePhotoUrl).toBeNull();
  });

  it("cifra el cliente y rellena sus índices ciegos", () => {
    const datos = datosClienteCifrados({
      docNumber: "1053847291",
      names: "Ana",
      lastnames: "Pérez",
      fullName: "Ana Pérez",
      email: "Ana@Example.com",
      phone: "+57 300 000 0000",
      address: "Calle 1",
    });

    expect(cifrado(datos.docNumber)).toBe(true);
    expect(cifrado(datos.names)).toBe(true);
    expect(cifrado(datos.email)).toBe(true);
    expect(cifrado(datos.address)).toBe(true);
    expect(datos.docNumberHash).toBe(hashDocumento("1053847291"));
    expect(datos.emailHash).toBe(hashEmail("ana@example.com"));
  });

  it("cifra el snapshot de la reserva y rellena sus índices ciegos", () => {
    const datos = datosReservaCifrados({
      customerName: "Ana",
      customerEmail: "ana@example.com",
      customerIdNumber: "1053847291",
      customerLicense: null,
    });

    expect(cifrado(datos.customerName)).toBe(true);
    expect(cifrado(datos.customerEmail)).toBe(true);
    expect(datos.customerLicense).toBeNull();
    expect(datos.customerEmailHash).toBe(hashEmail("ana@example.com"));
    expect(datos.customerIdNumberHash).toBe(hashDocumento("1053847291"));
  });

  it("no vuelve a cifrar lo que ya está cifrado (idempotente)", () => {
    const unaVez = datosClienteCifrados({
      docNumber: "1053847291",
      email: "a@b.co",
    });
    const dosVeces = datosClienteCifrados(unaVez);

    expect(dosVeces.docNumber).toBe(unaVez.docNumber);
    expect(descifrar(String(dosVeces.docNumber))).toBe("1053847291");
  });

  it("descifra el cliente incluido en una reserva", () => {
    const fila = {
      id: "res_1",
      customerName: cifrar("Ana"),
      customerIdNumber: cifrar("1053847291"),
      customer: {
        id: "cli_1",
        docNumber: cifrar("1053847291"),
        email: cifrar("a@b.co"),
      },
    };

    const claro = reservaDescifrada(fila);

    expect(claro.customerName).toBe("Ana");
    expect(claro.customerIdNumber).toBe("1053847291");
    expect(claro.customer?.docNumber).toBe("1053847291");
    expect(
      clienteDescifrado({ docNumber: cifrar("1053847291") }).docNumber,
    ).toBe("1053847291");
  });
});

describe("pii — extensión de Prisma", () => {
  beforeEach(() => {
    process.env[CLAVE] = Buffer.alloc(32, 7).toString("base64");
    olvidarClaves();
  });

  afterEach(() => {
    delete process.env[CLAVE];
    olvidarClaves();
  });

  const operacion = extensionPii.query.$allModels.$allOperations;

  async function ejecutar(
    model: string,
    args: Record<string, unknown>,
  ): Promise<{ args: Record<string, unknown>; resultado: unknown }> {
    let visto: Record<string, unknown> = {};
    const resultado = await operacion({
      model,
      args,
      query: async (recibidos) => {
        visto = recibidos;
        return { id: "x1", ...(recibidos.data as Record<string, unknown>) };
      },
    });

    return { args: visto, resultado };
  }

  it("cifra al escribir y devuelve el valor en claro al llamante", async () => {
    const { args, resultado } = await ejecutar("Customer", {
      where: { docNumber: "1053847291" },
      data: { docNumber: "1053847291", names: "Ana", email: "a@b.co" },
    });

    expect(args.where).toEqual({ docNumberHash: hashDocumento("1053847291") });
    expect(cifrado((args.data as Record<string, unknown>).docNumber)).toBe(
      true,
    );
    expect((resultado as Record<string, unknown>).docNumber).toBe("1053847291");
  });

  it("cifra create y update de un upsert", async () => {
    const { args } = await ejecutar("Customer", {
      where: { docNumber: "1053847291" },
      create: { docNumber: "1053847291", names: "Ana" },
      update: { names: "Ana María" },
    });

    const create = args.create as Record<string, unknown>;
    const update = args.update as Record<string, unknown>;

    expect(cifrado(create.docNumber)).toBe(true);
    expect(create.docNumberHash).toBe(hashDocumento("1053847291"));
    expect(cifrado(update.names)).toBe(true);
  });

  it("no toca los modelos sin datos personales", async () => {
    let visto: Record<string, unknown> = {};
    await operacion({
      model: "Vehicle",
      args: { where: { id: "v1" }, data: { name: "Onix" } },
      query: async (recibidos) => {
        visto = recibidos;
        return { id: "v1" };
      },
    });

    expect(visto).toEqual({ where: { id: "v1" }, data: { name: "Onix" } });
  });

  it("descifra una proyección que no trae id ni documento", async () => {
    // Regresión: la lectura decidía si el objeto era una fila mirando si traía
    // `id`, `docNumber` o `customerEmail`. Un `select` de solo `names` no traía
    // ninguno y el ciphertext llegaba al llamante como si fuera el nombre.
    const cliente = await operacion({
      model: "Customer",
      args: { where: { id: "cli_1" }, select: { names: true } },
      query: async () => ({ names: cifrar("Ana") }),
    });

    expect(cliente).toEqual({ names: "Ana" });

    // Lo mismo en el snapshot del conductor: `customerPhone` tampoco estaba en
    // la lista que se usaba para reconocer una fila.
    const reserva = await operacion({
      model: "Reservation",
      args: { where: { code: "DIN-2026-0001" }, select: { customerPhone: true } },
      query: async () => ({ customerPhone: cifrar("3001234567") }),
    });

    expect(reserva).toEqual({ customerPhone: "3001234567" });
  });

  it("deja pasar números y agregados sin descifrar nada", async () => {
    const total = await operacion({
      model: "Customer",
      args: { where: {} },
      query: async () => 42,
    });

    expect(total).toBe(42);

    const agregado = { _count: { id: 3 }, _sum: { monto: 150000 } };
    const devuelto = await operacion({
      model: "Reservation",
      args: { where: {} },
      query: async () => agregado,
    });

    expect(devuelto).toEqual(agregado);
  });
});

describe("pii — cliente Prisma", () => {
  it("registra la extensión de cifrado sin conectar a la base", async () => {
    process.env.DATABASE_URL =
      "postgresql://usuario:clave@127.0.0.1:5432/inexistente";
    const { db, dbSinPii } = await import("../src/lib/server/db.js");

    expect(typeof db.customer.findMany).toBe("function");
    // El cliente crudo es otro objeto: la migración de datos necesita ver el
    // ciphertext, no los valores descifrados.
    expect(dbSinPii).not.toBe(db);
  });
});
