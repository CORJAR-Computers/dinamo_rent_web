import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaPg } from "@prisma/adapter-pg";
import { Client } from "pg";
import { PrismaClient } from "#generated/client.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  PREFIJO_CIFRADO,
  adoptarHeredadoSinHash,
  descifrar,
  extensionPii,
  hashDocumento,
  olvidarClaves,
} from "../src/lib/server/pii.js";

/**
 * Ensayo del corte PII contra un Postgres real, en CI.
 *
 * El resto de pruebas del cifrado usan el Prisma de mentira, que no aplica DDL:
 * ahí la migración que retira los índices de `docNumber`/`email` y añade los
 * ciegos no existe. Esta prueba recorre el camino completo del runbook
 * (`docs/PLAN_CORTE_PRODUCCION.md`, §0.2) sobre una base desechable:
 *
 *  1. Aplica solo las migraciones anteriores a `20261130120000_pii_cifrado`, que
 *     reproduce el estado previo al corte (9 aplicadas). Producción ya no está
 *     ahí: desde el 1-dic-2026 tiene las 11 y desde el 2-dic el backfill dio
 *     `restantes` 0, así que esto ensaya el corte, no lo describe.
 *  2. Siembra filas heredadas: documentos y correos en claro, sin hash, con una
 *     fila sin cédula y dos reservas.
 *  3. Aplica las migraciones pendientes sobre esas filas (`migrate deploy`), que
 *     es lo que el runbook hace antes del deploy.
 *  4. Corre la adopción (`adoptarHeredadoSinHash`) y crea el duplicado que deja
 *     la ventana entre el deploy y el barrido: una fila canónica, ya cifrada y
 *     con hash, para el mismo documento de un heredado.
 *  5. Corre el backfill por lotes hasta `restantes` 0 y comprueba que el
 *     duplicado se cuenta en `conflictos`, no en escritos.
 *  6. Ejecuta las consultas de comprobación del runbook: el conflicto deja
 *     `sin_hash` en 1 (por eso `restantes: 0` no basta para retirar la
 *     adopción); fusionada la fila a mano, las dos dan 0.
 *
 * La base se crea y se borra en cada ejecución, así que no toca la que usan los
 * demás tests. Solo corre cuando hay un Postgres de servicio: en CI lo pone el
 * workflow (`PII_CORTE_DATABASE_URL`); en local se omite para no apuntar por
 * accidente a la base de desarrollo.
 */

const RAIZ = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const DIR_MIGRACIONES = path.join(RAIZ, "prisma", "migrations");
const ESQUEMA = path.join(RAIZ, "prisma", "schema.prisma");
const PRIMERA_PII = "20261130120000_pii_cifrado";
const BIN_PRISMA = path.join(RAIZ, "node_modules", "prisma", "build", "index.js");

const urlServicio = process.env.PII_CORTE_DATABASE_URL?.trim();
const enCI = process.env.CI === "true" || process.env.CI === "1";

if (enCI && !urlServicio) {
  throw new Error(
    "PII_CORTE_DATABASE_URL no está definida: la prueba del corte PII no puede saltarse en CI.",
  );
}

const DOC_A = "1020304050";
const DOC_B = "99887766";
const EMAIL_A = "ana@example.com";

type ClienteCrudo = {
  docNumber: string;
  docNumberHash: string | null;
  names: string;
  email: string;
};

type CuentaBackfill = {
  procesados: number;
  escritos: number;
  conflictos: number;
  pendientesAntes: number;
  restantes: number;
};

type RespuestaBackfill = {
  ok: boolean;
  clientes: CuentaBackfill;
  reservas: {
    procesadas: number;
    escritas: number;
    conflictos: number;
    pendientesAntes: number;
    restantes: number;
  };
};

/**
 * El estado del módulo simulado. `vi.mock` se eleva al principio del archivo, así
 * que la ruta del backfill recibe estos getters y lee los clientes reales cuando
 * ya existen (los crea `beforeAll`, no el import).
 */
const estado = vi.hoisted(() => ({
  crudo: undefined as PrismaClient | undefined,
  db: undefined as PrismaClient | undefined,
}));

vi.mock("#lib/server/db.js", () => ({
  get dbSinPii() {
    return estado.crudo;
  },
  get db() {
    return estado.db;
  },
  get prisma() {
    return estado.db;
  },
}));

vi.mock("#lib/server/adminAuth.js", () => ({
  isUserAdmin: () => true,
  verifySyncToken: () => true,
}));

/** Migraciones que ya están aplicadas en producción, en orden. */
function migracionesPrevias(): string[] {
  return readdirSync(DIR_MIGRACIONES, { withFileTypes: true })
    .filter((entrada) => entrada.isDirectory())
    .map((entrada) => entrada.name)
    .sort()
    .filter((nombre) => nombre < PRIMERA_PII);
}

/** URL de la base desechable: mismo servidor, otra base, sin `?schema=`. */
function urlDeBase(base: string, nombre: string): string {
  const url = new URL(base);
  url.pathname = `/${nombre}`;
  url.searchParams.delete("schema");
  return url.toString();
}

/** Config de Prisma plana: el CLI la carga sin pasar por `prisma/config`. */
function escribirConfig(destino: string, migraciones: string, url: string): void {
  const config = {
    schema: ESQUEMA.replaceAll("\\", "/"),
    migrations: { path: migraciones.replaceAll("\\", "/") },
    datasource: { url },
  };
  writeFileSync(destino, `export default ${JSON.stringify(config, null, 2)};\n`);
}

function migrateDeploy(config: string, url: string): void {
  execFileSync(
    process.execPath,
    [BIN_PRISMA, "migrate", "deploy", "--config", config],
    {
      cwd: RAIZ,
      env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url },
      stdio: "pipe",
      timeout: 120_000,
    },
  );
}

const describeCorte = urlServicio ? describe : describe.skip;

describeCorte("corte PII — migraciones, adopción y backfill contra Postgres", () => {
  let nombreBase = "";
  let urlBase = "";
  let urlCorte = "";
  let admin: Client | undefined;
  let crudo: PrismaClient | undefined;
  let db: PrismaClient | undefined;
  let temporal = "";
  let POST: (ctx: unknown) => Promise<Response>;
  let clavePrevia: string | undefined;
  let idDuplicado = "";

  async function backfill(params = ""): Promise<RespuestaBackfill> {
    const url = new URL(`http://localhost/api/admin/pii/cifrar${params}`);
    const respuesta = await POST({ url, cookies: { get: () => undefined } });
    const cuerpo = (await respuesta.json()) as RespuestaBackfill;
    expect(respuesta.status).toBe(200);
    expect(cuerpo.ok).toBe(true);
    return cuerpo;
  }

  /**
   * Las consultas de comprobación del runbook, tal cual están escritas allí
   * (solo lectura y sin datos personales). Se ejecutan sin la extensión de
   * cifrado, que es lo que ve un `psql`.
   */
  async function comprobacionClientes(): Promise<{
    en_claro: number;
    sin_hash: number;
  }> {
    const [fila] = await crudo!.$queryRawUnsafe<
      Array<{ en_claro: number; sin_hash: number }>
    >(`
      SELECT count(*) FILTER (WHERE "docNumber" <> '' AND "docNumber" NOT LIKE 'enc:v1:%')::int AS en_claro,
             count(*) FILTER (WHERE "docNumber" <> '' AND "docNumberHash" IS NULL)::int      AS sin_hash
      FROM customers
    `);
    return fila;
  }

  async function comprobacionReservas(): Promise<{
    email_en_claro: number;
    email_sin_hash: number;
    doc_en_claro: number;
    doc_sin_hash: number;
  }> {
    const [fila] = await crudo!.$queryRawUnsafe<
      Array<{
        email_en_claro: number;
        email_sin_hash: number;
        doc_en_claro: number;
        doc_sin_hash: number;
      }>
    >(`
      SELECT count(*) FILTER (WHERE "customerEmail" <> '' AND "customerEmail" NOT LIKE 'enc:v1:%')::int AS email_en_claro,
             count(*) FILTER (WHERE "customerEmail" <> '' AND "customerEmailHash" IS NULL)::int           AS email_sin_hash,
             count(*) FILTER (WHERE "customerIdNumber" <> '' AND "customerIdNumber" NOT LIKE 'enc:v1:%')::int AS doc_en_claro,
             count(*) FILTER (WHERE "customerIdNumber" <> '' AND "customerIdNumberHash" IS NULL)::int          AS doc_sin_hash
      FROM reservations
    `);
    return fila;
  }

  beforeAll(async () => {
    // Clave de prueba, no de producción: solo se usa en esta base desechable.
    clavePrevia = process.env.PII_KEY;
    process.env.PII_KEY = Buffer.alloc(32, 7).toString("base64");
    olvidarClaves();

    nombreBase = `pii_corte_${process.pid}_${Date.now().toString(36)}`;
    urlBase = urlServicio!;
    urlCorte = urlDeBase(urlBase, nombreBase);

    admin = new Client({ connectionString: urlBase });
    await admin.connect();

    // Las migraciones llevan «→» y tildes: en un clúster WIN1252 (el initdb por
    // defecto de Windows) el DDL falla con 22P05. CI usa la imagen oficial, que
    // es UTF8; el aviso evita buscar el fallo en la migración.
    const [{ server_encoding }] = await admin.query<{
      server_encoding: string;
    }>(`SHOW server_encoding`).then((res) => res.rows);
    if (server_encoding !== "UTF8") {
      throw new Error(
        `La prueba del corte PII necesita un Postgres en UTF8 (este clúster es ${server_encoding}).`,
      );
    }

    await admin.query(`CREATE DATABASE "${nombreBase}"`);

    // 1. Estado de producción: solo las migraciones anteriores al cifrado.
    temporal = mkdtempSync(path.join(tmpdir(), "pii-corte-"));
    const migracionesPreviasDir = path.join(temporal, "previas");
    for (const nombre of migracionesPrevias()) {
      cpSync(
        path.join(DIR_MIGRACIONES, nombre),
        path.join(migracionesPreviasDir, nombre),
        { recursive: true },
      );
    }
    cpSync(
      path.join(DIR_MIGRACIONES, "migration_lock.toml"),
      path.join(migracionesPreviasDir, "migration_lock.toml"),
    );

    const configPrevias = path.join(temporal, "previas.config.mjs");
    escribirConfig(configPrevias, migracionesPreviasDir, urlCorte);
    migrateDeploy(configPrevias, urlCorte);

    // 2. Filas heredadas: el estado real de producción antes del corte.
    const sembrador = new Client({ connectionString: urlCorte });
    await sembrador.connect();
    await sembrador.query(`
      INSERT INTO "vehicles" ("id", "name", "category", "pricePerDay", "image", "createdAt", "updatedAt")
      VALUES ('veh_corte', 'Vehículo de prueba', 'ECONOMICO', 150000, '/img/corte.png', '2026-01-01T10:00:00Z', '2026-01-01T10:00:00Z');

      INSERT INTO "customers" (
        "id", "docType", "docNumber", "names", "lastnames", "fullName",
        "email", "phone", "syncedWithDesktop", "createdAt", "updatedAt"
      ) VALUES
        ('cli_heredado_a', 'CC', '${DOC_A}', 'Ana', 'Pérez', 'Ana Pérez',
         '${EMAIL_A}', '3001234567', true, '2026-02-01T10:00:00Z', '2026-02-01T10:00:00Z'),
        ('cli_heredado_b', 'CC', '${DOC_B}', 'Beto', 'Ruiz', 'Beto Ruiz',
         'beto@example.com', '3009998877', false, '2026-02-02T10:00:00Z', '2026-02-02T10:00:00Z'),
        ('cli_sin_documento', 'CC', '', 'Luis', 'Gómez', 'Luis Gómez',
         'luis@example.com', '3005555555', false, '2026-02-03T10:00:00Z', '2026-02-03T10:00:00Z');

      INSERT INTO "reservations" (
        "id", "code", "vehicleId", "customerName", "customerLastname",
        "customerEmail", "customerPhone", "customerIdNumber",
        "pickupDate", "returnDate", "days", "baseAmount", "totalAmount",
        "createdAt", "updatedAt"
      ) VALUES
        ('res_heredada_1', 'RES-CORTE-1', 'veh_corte', 'Ana', 'Pérez',
         '${EMAIL_A}', '3001234567', '${DOC_A}',
         '2026-02-10T10:00:00Z', '2026-02-12T10:00:00Z', 2, 300000, 300000,
         '2026-02-01T10:00:00Z', '2026-02-01T10:00:00Z'),
        ('res_heredada_2', 'RES-CORTE-2', 'veh_corte', 'Beto', 'Ruiz',
         'beto@example.com', '3009998877', '${DOC_B}',
         '2026-02-11T10:00:00Z', '2026-02-13T10:00:00Z', 2, 300000, 300000,
         '2026-02-02T10:00:00Z', '2026-02-02T10:00:00Z');
    `);
    await sembrador.end();

    // 3. Las migraciones pendientes, sobre las filas heredadas.
    const configCompleta = path.join(temporal, "completa.config.mjs");
    escribirConfig(configCompleta, DIR_MIGRACIONES, urlCorte);
    migrateDeploy(configCompleta, urlCorte);

    // 4. El código ya desplegado: cliente con extensión de cifrado y la ruta de
    //    backfill con el cliente crudo.
    crudo = new PrismaClient({
      adapter: new PrismaPg({ connectionString: urlCorte }),
    });
    db = crudo.$extends(extensionPii) as unknown as PrismaClient;
    estado.crudo = crudo;
    estado.db = db;

    ({ POST } = (await import(
      "../src/routes/api/admin/pii/cifrar/+server.js"
    )) as unknown as { POST: (ctx: unknown) => Promise<Response> });
  }, 240_000);

  afterAll(async () => {
    await crudo?.$disconnect();
    await db?.$disconnect();
    delete estado.crudo;
    delete estado.db;

    if (admin && nombreBase) {
      await admin
        .query(
          "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()",
          [nombreBase],
        )
        .catch(() => undefined);
      await admin
        .query(`DROP DATABASE IF EXISTS "${nombreBase}"`)
        .catch(() => undefined);
    }
    await admin?.end().catch(() => undefined);
    if (temporal) rmSync(temporal, { recursive: true, force: true });

    if (clavePrevia === undefined) delete process.env.PII_KEY;
    else process.env.PII_KEY = clavePrevia;
    olvidarClaves();
  }, 60_000);

  it(
    "aplica solo las migraciones pendientes sobre las filas heredadas, sin perderlas",
    async () => {
      const aplicadas = await crudo!.$queryRawUnsafe<
        Array<{ migration_name: string }>
      >(
        `SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name`,
      );
      const nombres = aplicadas.map((fila) => fila.migration_name);

      // Las 9 de producción siguen ahí y las dos pendientes quedaron aplicadas.
      for (const previa of migracionesPrevias()) expect(nombres).toContain(previa);
      expect(nombres).toContain(PRIMERA_PII);
      expect(nombres).toContain("20261201120000_reservations_doc_photo_columns");

      // Las filas heredadas sobrevivieron al DDL: los índices se retiraron, los
      // datos no se tocaron.
      const [cuentas] = await crudo!.$queryRawUnsafe<
        Array<{ clientes: number; reservas: number }>
      >(
        `SELECT (SELECT count(*) FROM customers)::int AS clientes,
                (SELECT count(*) FROM reservations)::int AS reservas`,
      );
      expect(cuentas).toEqual({ clientes: 3, reservas: 2 });

      const heredado = await crudo!.customer.findUniqueOrThrow({
        where: { id: "cli_heredado_a" },
      });
      expect(heredado.docNumber).toBe(DOC_A);
      expect(heredado.docNumberHash).toBeNull();

      // Las columnas nuevas existen en ambas tablas (la 11.ª es la que faltaba).
      const columnas = await crudo!.$queryRawUnsafe<Array<{ column_name: string }>>(
        `SELECT column_name FROM information_schema.columns
          WHERE table_name = 'reservations' AND column_name IN ('docPhotoUrl', 'licensePhotoUrl')`,
      );
      expect(columnas.map((columna) => columna.column_name).sort()).toEqual([
        "docPhotoUrl",
        "licensePhotoUrl",
      ]);
    },
    60_000,
  );

  it(
    "adopta al heredado: rellena su índice ciego y el upsert por hash lo encuentra",
    async () => {
      const adoptados = await adoptarHeredadoSinHash(db!, DOC_A);
      expect(adoptados).toBe(1);

      const [fila] = await crudo!.$queryRawUnsafe<ClienteCrudo[]>(
        `SELECT "docNumber", "docNumberHash", "names", "email" FROM customers WHERE "id" = 'cli_heredado_a'`,
      );
      expect(fila.docNumberHash).toBe(hashDocumento(DOC_A));
      // La adopción solo escribe el hash: el documento sigue en claro hasta el
      // backfill, que es justo lo que mide la comprobación del runbook.
      expect(fila.docNumber).toBe(DOC_A);
      expect(fila.docNumber.startsWith(PREFIJO_CIFRADO)).toBe(false);

      // El `findUnique` por índice ciego que hace la ruta ya lo ve.
      const encontrado = await db!.customer.findUniqueOrThrow({
        where: { docNumberHash: hashDocumento(DOC_A) },
      });
      expect(encontrado.id).toBe("cli_heredado_a");
      expect(encontrado.docNumber).toBe(DOC_A);

      // Repetirla no adopta nada y no reescribe.
      expect(await adoptarHeredadoSinHash(db!, DOC_A)).toBe(0);
    },
    60_000,
  );

  it(
    "corre el backfill hasta restantes 0 y cuenta el duplicado preexistente como conflicto",
    async () => {
      // La ventana entre el deploy y el barrido: el código nuevo crea la fila
      // canónica de un documento que todavía tiene un heredado sin hash.
      const duplicado = await db!.customer.create({
        data: {
          docNumber: DOC_B,
          names: "Beto",
          lastnames: "Ruiz",
          fullName: "Beto Ruiz",
          email: "beto@example.com",
          phone: "3009998877",
        },
      });
      idDuplicado = duplicado.id;
      expect(duplicado.docNumber).toBe(DOC_B);
      expect(duplicado.docNumberHash).toBe(hashDocumento(DOC_B));

      const primera = await backfill("?lote=50");

      // Pendientes: los dos heredados con documento (uno ya adoptado) y la fila
      // sin cédula, que igual tiene nombre, correo y teléfono en claro. La
      // canónica recién creada ya está cifrada y no entra.
      expect(primera.clientes.pendientesAntes).toBe(3);
      expect(primera.clientes.escritos).toBe(2);
      expect(primera.clientes.conflictos).toBe(1);
      expect(primera.clientes.restantes).toBe(0);

      expect(primera.reservas.pendientesAntes).toBe(2);
      expect(primera.reservas.escritas).toBe(2);
      expect(primera.reservas.restantes).toBe(0);

      // El heredado conflictivo se queda en claro y sin hash: hay que fusionarlo
      // a mano, el backfill no lo resuelve.
      const [conflictivo] = await crudo!.$queryRawUnsafe<ClienteCrudo[]>(
        `SELECT "docNumber", "docNumberHash" FROM customers WHERE "id" = 'cli_heredado_b'`,
      );
      expect(conflictivo.docNumber).toBe(DOC_B);
      expect(conflictivo.docNumberHash).toBeNull();

      // Los migrados se cifraron y se pueden leer por la extensión.
      const migrados = await crudo!.$queryRawUnsafe<ClienteCrudo[]>(
        `SELECT "docNumber", "docNumberHash", "names", "email" FROM customers WHERE "id" IN ('cli_heredado_a', 'cli_sin_documento') ORDER BY "id"`,
      );
      for (const fila of migrados) {
        expect(fila.docNumber === "" || fila.docNumber.startsWith(PREFIJO_CIFRADO)).toBe(
          true,
        );
        expect(fila.names.startsWith(PREFIJO_CIFRADO)).toBe(true);
        expect(descifrar(fila.names)).toMatch(/Ana|Luis/);
      }
      const ana = await db!.customer.findUniqueOrThrow({
        where: { docNumberHash: hashDocumento(DOC_A) },
      });
      expect(ana.docNumber).toBe(DOC_A);
      expect(ana.email).toBe(EMAIL_A);

      // La fila sin cédula no inventa índice ciego.
      const sinDoc = await crudo!.customer.findUniqueOrThrow({
        where: { id: "cli_sin_documento" },
      });
      expect(sinDoc.docNumber).toBe("");
      expect(sinDoc.docNumberHash).toBeNull();

      // La comprobación del runbook: con el conflicto sin resolver, `sin_hash`
      // sigue en 1 aunque `restantes` ya sea 0. Por eso el runbook no deja
      // retirar la adopción con solo mirar la respuesta del backfill.
      expect(await comprobacionClientes()).toEqual({ en_claro: 1, sin_hash: 1 });
      expect(await comprobacionReservas()).toEqual({
        email_en_claro: 0,
        email_sin_hash: 0,
        doc_en_claro: 0,
        doc_sin_hash: 0,
      });

      // Y el backfill es idempotente: repetirlo no reescribe lo migrado.
      const [antes] = await crudo!.$queryRawUnsafe<Array<{ docNumber: string }>>(
        `SELECT "docNumber" FROM customers WHERE "id" = 'cli_heredado_a'`,
      );
      const repetida = await backfill("?lote=50");
      expect(repetida.clientes.conflictos).toBe(1);
      expect(repetida.clientes.escritos).toBe(0);
      expect(repetida.clientes.restantes).toBe(0);
      expect(repetida.reservas.escritas).toBe(0);
      const [despues] = await crudo!.$queryRawUnsafe<Array<{ docNumber: string }>>(
        `SELECT "docNumber" FROM customers WHERE "id" = 'cli_heredado_a'`,
      );
      expect(despues.docNumber).toBe(antes.docNumber);
    },
    120_000,
  );

  it(
    "fusionado el duplicado, la comprobación previa del runbook da 0 y el corte queda listo",
    async () => {
      // El runbook lo dice: el choque se fusiona a mano (se conserva la fila
      // canónica). Se borra la heredada conflictiva, que es la duplicada.
      await crudo!.customer.delete({ where: { id: "cli_heredado_b" } });

      const final = await backfill("?lote=50");
      expect(final.clientes.pendientesAntes).toBe(0);
      expect(final.clientes.escritos).toBe(0);
      expect(final.clientes.conflictos).toBe(0);
      expect(final.clientes.restantes).toBe(0);

      // Las dos consultas de «Retirar la adopción del heredado», en 0.
      expect(await comprobacionClientes()).toEqual({ en_claro: 0, sin_hash: 0 });
      expect(await comprobacionReservas()).toEqual({
        email_en_claro: 0,
        email_sin_hash: 0,
        doc_en_claro: 0,
        doc_sin_hash: 0,
      });

      // El duplicado se conservó: una sola fila canónica con ese documento.
      const conDocumento = await crudo!.customer.count({
        where: { docNumberHash: hashDocumento(DOC_B) },
      });
      expect(conDocumento).toBe(1);
      const canonica = await crudo!.customer.findUniqueOrThrow({
        where: { id: idDuplicado },
      });
      expect(canonica.docNumberHash).toBe(hashDocumento(DOC_B));

      // Y la reserva conservó el snapshot descifrable.
      const reserva = await db!.reservation.findUniqueOrThrow({
        where: { id: "res_heredada_1" },
      });
      expect(reserva.customerEmail).toBe(EMAIL_A);
      expect(reserva.customerIdNumber).toBe(DOC_A);
    },
    60_000,
  );
});
