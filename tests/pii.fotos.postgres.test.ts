import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaPg } from '@prisma/adapter-pg';
import { Client } from 'pg';
import { PrismaClient } from '#generated/client.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  PREFIJO_CIFRADO,
  extensionPii,
  olvidarClaves,
  reservaDescifrada,
} from '../src/lib/server/pii.js';

/**
 * Fotos del expediente cifradas, contra un Postgres real.
 *
 * El resto de pruebas de `pii.ts` usan el Prisma de mentira, que no aplica DDL:
 * ahí da igual qué tipo tenga la columna. Esta prueba comprueba lo que solo se
 * ve con una base de verdad:
 *
 *  1. El tipo declarado de `docPhotoUrl`, `licensePhotoUrl` y
 *     `signatureDataUrl` es `text` sin límite, así que el sobre cifrado (+33 %
 *     sobre un data URL de 2 MB) no se trunca.
 *  2. Escribir con la extensión deja las tres fotos cifradas en la base y
 *     `reservaDescifrada` las devuelve **todavía** cifradas (solo las descifra
 *     la ruta que las sirve).
 *  3. El backfill `/api/admin/pii/cifrar` migra las fotos heredadas, baja
 *     `restantes` a 0 y es idempotente.
 *  4. Recorrido de ida y vuelta por las tres rutas del ERP
 *     (`/api/sync?code=`, `/api/sync?pending=true`, `/api/sync/events`): los
 *     data URLs vuelven byte a byte idénticos, incluida una reserva con las tres
 *     fotos grandes.
 *
 * Se omite sin `PII_CORTE_DATABASE_URL`, igual que el ensayo del corte PII: en
 * CI lo pone el workflow, en local solo existe si alguien levanta un Postgres.
 */

const RAIZ = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const ESQUEMA = path.join(RAIZ, 'prisma', 'schema.prisma');
const MIGRACIONES = path.join(RAIZ, 'prisma', 'migrations');
const BIN_PRISMA = path.join(RAIZ, 'node_modules', 'prisma', 'build', 'index.js');

const urlServicio = process.env.PII_CORTE_DATABASE_URL?.trim();

/** Data URL del tamaño máximo que acepta la web (`MAX_DATA_URL_CHARS`). */
function fotoGrande(relleno: string): string {
  const cabecera = 'data:image/webp;base64,';
  return cabecera + relleno.repeat(2_000_000 - cabecera.length);
}

const FOTOS = {
  docPhotoUrl: 'data:image/webp;base64,' + 'QUJD'.repeat(400),
  licensePhotoUrl: 'data:image/png;base64,' + 'REVGRw=='.repeat(300),
  signatureDataUrl: 'data:image/png;base64,' + 'U0lHTkFUVVJF'.repeat(200),
};

const estado = vi.hoisted(() => ({
  crudo: undefined as PrismaClient | undefined,
  db: undefined as PrismaClient | undefined,
}));

vi.mock('#lib/server/db.js', () => ({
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

vi.mock('#lib/server/adminAuth.js', () => ({
  isUserAdmin: () => true,
  verifySyncToken: () => true,
}));

const { GET: syncGet } = (await import('../src/routes/api/sync/+server.js')) as unknown as {
  GET: Handler;
};
const { GET: eventsGet } = (await import('../src/routes/api/sync/events/+server.js')) as unknown as {
  GET: Handler;
};
const { POST: backfillPost } = (await import('../src/routes/api/admin/pii/cifrar/+server.js')) as unknown as {
  POST: (ctx: { url: URL; cookies: { get: () => undefined } }) => Promise<Response>;
};

type Handler = (ctx: {
  url: URL;
  request: Request;
  cookies: { get: () => undefined };
}) => Promise<Response>;

type Obj = Record<string, unknown>;
type Reserva = Obj & { code: string } & Record<
    'docPhotoUrl' | 'licensePhotoUrl' | 'signatureDataUrl',
    string
  >;

const describePg = urlServicio ? describe : describe.skip;

describePg('fotos del expediente — Postgres real', () => {
  let nombreBase = '';
  let urlBase = '';
  let urlBd = '';
  let admin: Client | undefined;
  let crudo: Client | undefined;
  let base: PrismaClient | undefined;
  let temporal = '';
  let clavePrevia: string | undefined;

  function request(ruta: string): Parameters<Handler>[0] {
    const destino = `http://localhost${ruta}`;
    return {
      url: new URL(destino),
      request: new Request(destino, { headers: { 'x-sync-token': 'de-prueba' } }),
      cookies: { get: () => undefined },
    };
  }

  async function backfill(): Promise<Obj> {
    const respuesta = await backfillPost({
      url: new URL('http://localhost/api/admin/pii/cifrar'),
      cookies: { get: () => undefined },
    });
    expect(respuesta.status).toBe(200);
    return (await respuesta.json()) as Obj;
  }

  /** Reserva con las tres fotos, escrita con la extensión (como la web). */
  async function crearReserva(
    code: string,
    fotos: { docPhotoUrl: string; licensePhotoUrl: string; signatureDataUrl: string }
  ): Promise<void> {
    await estado.db!.reservation.create({
      data: {
        code,
        vehicleId: 'veh_fotos',
        customerName: 'Ana',
        customerLastname: 'Pérez',
        customerEmail: 'ana@example.com',
        customerPhone: '3001234567',
        customerIdNumber: '1020304050',
        pickupDate: new Date('2026-12-20T15:00:00Z'),
        returnDate: new Date('2026-12-23T15:00:00Z'),
        days: 3,
        baseAmount: 450000,
        totalAmount: 450000,
        ...fotos,
      },
    });
  }

  beforeAll(async () => {
    clavePrevia = process.env.PII_KEY;
    process.env.PII_KEY = Buffer.alloc(32, 7).toString('base64');
    olvidarClaves();

    nombreBase = `pii_fotos_${process.pid}_${Date.now().toString(36)}`;
    urlBase = urlServicio!;
    const destino = new URL(urlBase);
    destino.pathname = `/${nombreBase}`;
    destino.searchParams.delete('schema');
    urlBd = destino.toString();

    admin = new Client({ connectionString: urlBase });
    await admin.connect();
    const [{ server_encoding }] = (
      await admin.query<{ server_encoding: string }>('SHOW server_encoding')
    ).rows;
    if (server_encoding !== 'UTF8') {
      throw new Error(
        `Esta prueba necesita un Postgres UTF8 (este clúster es ${server_encoding}).`
      );
    }
    await admin.query(`CREATE DATABASE "${nombreBase}"`);

    // Esquema completo: aquí interesa el estado real, no el corte.
    temporal = mkdtempSync(path.join(tmpdir(), 'pii-fotos-'));
    const config = path.join(temporal, 'prisma.config.mjs');
    writeFileSync(
      config,
      `export default ${JSON.stringify(
        {
          schema: ESQUEMA.replaceAll('\\', '/'),
          migrations: { path: MIGRACIONES.replaceAll('\\', '/') },
          datasource: { url: urlBd },
        },
        null,
        2
      )};\n`
    );
    execFileSync(process.execPath, [BIN_PRISMA, 'migrate', 'deploy', '--config', config], {
      cwd: RAIZ,
      env: { ...process.env, DATABASE_URL: urlBd, DIRECT_URL: urlBd },
      stdio: 'pipe',
      timeout: 120_000,
    });

    base = new PrismaClient({ adapter: new PrismaPg({ connectionString: urlBd }) });
    estado.crudo = base;
    estado.db = base.$extends(extensionPii) as unknown as PrismaClient;

    crudo = new Client({ connectionString: urlBd });
    await crudo.connect();

    await base.vehicle.create({
      data: {
        id: 'veh_fotos',
        name: 'Vehículo de prueba',
        category: 'ECONOMICO',
        pricePerDay: 150000,
        image: '/images/flota/onix.jpg',
      },
    });
  });

  afterAll(async () => {
    await base?.$disconnect().catch(() => undefined);
    await crudo?.end().catch(() => undefined);
    if (admin) {
      await admin
        .query(`DROP DATABASE IF EXISTS "${nombreBase}" WITH (FORCE)`)
        .catch(() => undefined);
      await admin.end().catch(() => undefined);
    }
    if (temporal) rmSync(temporal, { recursive: true, force: true });
    if (clavePrevia === undefined) delete process.env.PII_KEY;
    else process.env.PII_KEY = clavePrevia;
    olvidarClaves();
  });

  it('declara las tres columnas de fotos como text sin límite', async () => {
    const { rows } = await crudo!.query<{
      column_name: string;
      data_type: string;
      character_maximum_length: number | null;
    }>(
      `SELECT column_name, data_type, character_maximum_length
         FROM information_schema.columns
        WHERE table_name = 'reservations'
          AND column_name IN ('docPhotoUrl','licensePhotoUrl','signatureDataUrl')
        ORDER BY column_name`
    );

    expect(rows).toHaveLength(3);
    for (const columna of rows) {
      // Si alguna fuera `varchar(n)`, el sobre cifrado (+33 %) se truncaría.
      expect(columna.data_type, columna.column_name).toBe('text');
      expect(columna.character_maximum_length, columna.column_name).toBeNull();
    }
  });

  it('cifra las tres fotos al escribir y no las descifra en las lecturas', async () => {
    await crearReserva('DIN-2026-FOT01', FOTOS);

    const { rows } = await crudo!.query<{
      docPhotoUrl: string;
      licensePhotoUrl: string;
      signatureDataUrl: string;
      customerName: string;
    }>(
      `SELECT "docPhotoUrl","licensePhotoUrl","signatureDataUrl","customerName"
         FROM reservations WHERE code = 'DIN-2026-FOT01'`
    );
    const fila = rows[0];

    for (const campo of ['docPhotoUrl', 'licensePhotoUrl', 'signatureDataUrl'] as const) {
      expect(fila[campo].startsWith(PREFIJO_CIFRADO), campo).toBe(true);
      expect(fila[campo], campo).not.toContain('data:image');
      // El sobre: base64 del ciphertext, ~33 % más que el data URL en claro.
      const proporcion = fila[campo].length / FOTOS[campo].length;
      expect(proporcion, campo).toBeGreaterThan(1.3);
      expect(proporcion, campo).toBeLessThan(1.4);
    }
    // El snapshot de texto se cifra igual, y el nombre es lo que descifra la API.
    expect(fila.customerName.startsWith(PREFIJO_CIFRADO)).toBe(true);

    const leida = (await estado.db!.reservation.findUnique({
      where: { code: 'DIN-2026-FOT01' },
    })) as unknown as Reserva;

    expect(leida.customerName).toBe('Ana');
    // `reservaDescifrada` corre en cada lectura; las fotos siguen cifradas.
    for (const campo of ['docPhotoUrl', 'licensePhotoUrl', 'signatureDataUrl'] as const) {
      expect(String(leida[campo]).startsWith(PREFIJO_CIFRADO), campo).toBe(true);
    }
    expect(reservaDescifrada(leida).docPhotoUrl).toBe(leida.docPhotoUrl);
  });

  it('el backfill cifra las fotos heredadas, llega a restantes 0 y es idempotente', async () => {
    // Fila heredada: fotos en claro, como quedó cualquier reserva anterior al
    // despliegue del cifrado.
    await crudo!.query(
      `INSERT INTO reservations
        (id, code, "vehicleId", "customerName", "customerLastname",
         "customerEmail", "customerPhone", "customerIdNumber",
         "pickupDate", "returnDate", days, "baseAmount", "totalAmount",
         "docPhotoUrl", "licensePhotoUrl", "signatureDataUrl", "createdAt", "updatedAt")
       VALUES ('res_heredada_fotos','DIN-2026-HER01','veh_fotos','Beto','Ruiz',
         'beto@example.com','3009998877','99887766',
         '2026-12-24T15:00:00Z','2026-12-27T15:00:00Z',3,450000,450000,
         $1,$2,$3, now(), now())`,
      [FOTOS.docPhotoUrl, FOTOS.licensePhotoUrl, FOTOS.signatureDataUrl]
    );

    const primera = (await backfill()) as {
      imagenes: { escritas: number; restantes: number };
    };
    expect(primera.imagenes.escritas).toBe(1);
    expect(primera.imagenes.restantes).toBe(0);

    const { rows } = await crudo!.query<{ docPhotoUrl: string }>(
      `SELECT "docPhotoUrl" FROM reservations WHERE code = 'DIN-2026-HER01'`
    );
    expect(rows[0].docPhotoUrl.startsWith(PREFIJO_CIFRADO)).toBe(true);
    const cifradoTrasPrimera = rows[0].docPhotoUrl;

    const segunda = (await backfill()) as {
      imagenes: { escritas: number; pendientesAntes: number; restantes: number };
    };
    expect(segunda.imagenes.pendientesAntes).toBe(0);
    expect(segunda.imagenes.escritas).toBe(0);
    expect(segunda.imagenes.restantes).toBe(0);

    const { rows: despues } = await crudo!.query<{ docPhotoUrl: string }>(
      `SELECT "docPhotoUrl" FROM reservations WHERE code = 'DIN-2026-HER01'`
    );
    // Idempotente de verdad: no se cifró dos veces (eso lo haría ilegible).
    expect(despues[0].docPhotoUrl).toBe(cifradoTrasPrimera);
  });

  it('las tres rutas del ERP devuelven los data URLs idénticos, también los grandes', async () => {
    const grandes = {
      docPhotoUrl: fotoGrande('A'),
      licensePhotoUrl: fotoGrande('B'),
      signatureDataUrl: fotoGrande('C'),
    };
    await crearReserva('DIN-2026-GRANDE', grandes);

    /**
     * Cronometra la ruta y deja constancia del tamaño del JSON: es la medición
     * ejecutable del coste de ida y vuelta con las tres fotos de 2 MB.
     */
    async function medir(etiqueta: string, peticion: () => Promise<Response>) {
      const inicio = performance.now();
      const respuesta = await peticion();
      const texto = await respuesta.text();
      const ms = performance.now() - inicio;
      console.log(
        `[medición] ${etiqueta}: ${ms.toFixed(0)} ms, ${texto.length} bytes de JSON`
      );
      return { status: respuesta.status, cuerpo: JSON.parse(texto) as Obj };
    }

    // 1. `/api/sync?code=…` — la ruta de documentos que usa el mostrador.
    const porCodigo = await medir('GET /api/sync?code=', () =>
      syncGet(request('/api/sync?code=DIN-2026-GRANDE'))
    );
    expect(porCodigo.status).toBe(200);
    const una = (porCodigo.cuerpo as { reservation: Reserva }).reservation;
    for (const campo of ['docPhotoUrl', 'licensePhotoUrl', 'signatureDataUrl'] as const) {
      expect(una[campo].length, campo).toBe(grandes[campo].length);
      expect(una[campo], campo).toBe(grandes[campo]);
    }

    // 2. `/api/sync?pending=true` — el respaldo de la Fase A.
    const pendientes = await medir('GET /api/sync?pending=true', () =>
      syncGet(request('/api/sync?pending=true&limit=50'))
    );
    expect(pendientes.status).toBe(200);
    const cuerpoPendientes = pendientes.cuerpo as { reservations: Reserva[] };
    const grande = cuerpoPendientes.reservations.find((r) => r.code === 'DIN-2026-GRANDE');
    expect(grande).toBeDefined();
    for (const campo of ['docPhotoUrl', 'licensePhotoUrl', 'signatureDataUrl'] as const) {
      expect(grande![campo], campo).toBe(grandes[campo]);
    }

    // 3. `/api/sync/events` — el feed incremental.
    const eventos = await medir('GET /api/sync/events', () =>
      eventsGet(request('/api/sync/events?since=0&limit=100'))
    );
    expect(eventos.status).toBe(200);
    const cuerpoEventos = eventos.cuerpo as { reservations: Reserva[] };
    const enEventos = cuerpoEventos.reservations.find((r) => r.code === 'DIN-2026-GRANDE');
    expect(enEventos).toBeDefined();
    for (const campo of ['docPhotoUrl', 'licensePhotoUrl', 'signatureDataUrl'] as const) {
      expect(enEventos![campo], campo).toBe(grandes[campo]);
    }

    // La reserva pequeña también vuelve intacta por el feed.
    const pequena = cuerpoEventos.reservations.find((r) => r.code === 'DIN-2026-FOT01');
    expect(pequena!.docPhotoUrl).toBe(FOTOS.docPhotoUrl);

    // Tamaño real en la base (cifrado) frente al data URL en claro: el sobre
    // añade un 33 % al base64, que es la razón de medir el coste.
    const { rows: tamanos } = await crudo!.query<{
      doc: number;
      lic: number;
      sig: number;
    }>(
      `SELECT length("docPhotoUrl") AS doc, length("licensePhotoUrl") AS lic,
              length("signatureDataUrl") AS sig
         FROM reservations WHERE code = 'DIN-2026-GRANDE'`
    );
    const claro = {
      doc: grandes.docPhotoUrl.length,
      lic: grandes.licensePhotoUrl.length,
      sig: grandes.signatureDataUrl.length
    };
    console.log(
      `[medición] en claro: ${claro.doc}, ${claro.lic}, ${claro.sig} caracteres`
    );
    console.log(
      `[medición] cifrado en base: ${tamanos[0].doc}, ${tamanos[0].lic}, ${tamanos[0].sig} caracteres ` +
        `(x${(tamanos[0].doc / claro.doc).toFixed(3)} / x${(tamanos[0].lic / claro.lic).toFixed(3)} / x${(tamanos[0].sig / claro.sig).toFixed(3)})`
    );
  });
});
