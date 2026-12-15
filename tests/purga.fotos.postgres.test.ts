import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaPg } from '@prisma/adapter-pg';
import { Client } from 'pg';
import { PrismaClient } from '#generated/client.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DIAS_RETENCION_FOTOS,
  avisarTope,
  corteDeAviso,
  corteDeRetencion,
  corteDelTope,
  marcarAvisoTope,
  purgarFotosLote,
} from '../src/lib/server/purgaFotos.js';

/**
 * Purga de fotos del expediente, contra un Postgres real.
 *
 * Las pruebas de `purga.fotos.test.ts` usan el Prisma de mentira, que imita los
 * operadores pero no ejecuta SQL. Aquí se comprueba lo que solo se ve con el
 * motor de verdad:
 *
 *  1. `not: ""` deja fuera a la vez `NULL` y la cadena vacía: en SQL `col <> ''`
 *     no casa con `NULL`, y una columna vacía no es una imagen. Una fila a medio
 *     migrar no se cuenta ni se reescribe en cada pasada.
 *  2. El corte es `returnDate <= corte` (90 días exactos incluidos) y no toca
 *     las devoluciones posteriores ni el resto de columnas de la fila.
 *  3. `updateMany` escribe un lote por pasada, en orden de devolución más
 *     antigua, y devuelve el número de filas realmente tocadas; lo que queda se
 *     retoma en la pasada siguiente hasta vaciar, y repetir no escribe nada.
 *  4. El `OR` del aviso previo al tope se traduce al SQL que se espera: con
 *     `returnedAt` en el futuro la fila entra igual (comparar una columna con
 *     `NULL` no casa en SQL), y las que ya caen por los 90 días no entran.
 *  5. La marca del aviso (`avisoTopeEn`) se escribe con `updateMany` y deja la
 *     fila fuera de la corrida siguiente: una reserva se avisa una sola vez.
 *
 * Se omite sin `PII_CORTE_DATABASE_URL`, igual que `pii.fotos.postgres.test.ts`:
 * en CI lo pone el workflow, en local solo existe si alguien levanta un Postgres.
 */

const RAIZ = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const ESQUEMA = path.join(RAIZ, 'prisma', 'schema.prisma');
const MIGRACIONES = path.join(RAIZ, 'prisma', 'migrations');
const BIN_PRISMA = path.join(RAIZ, 'node_modules', 'prisma', 'build', 'index.js');

const urlServicio = process.env.PII_CORTE_DATABASE_URL?.trim();

const DIA_MS = 24 * 60 * 60 * 1000;

/** Reloj fijo: el corte no depende de cuándo corra la prueba. */
const AHORA = new Date('2026-12-07T06:00:00Z');
const CORTE = corteDeRetencion(AHORA);

const FOTO = 'data:image/webp;base64,QUJDREVGR0g=';

const describePg = urlServicio ? describe : describe.skip;

describePg('purga de fotos — Postgres real', () => {
  let nombreBase = '';
  let urlBase = '';
  let urlBd = '';
  let admin: Client | undefined;
  let crudo: Client | undefined;
  let base: PrismaClient | undefined;
  let temporal = '';
  let ordinal = 0;

  type FilaPurga = {
    code: string;
    docPhotoUrl: string | null;
    licensePhotoUrl: string | null;
    signatureDataUrl: string | null;
    customerName: string;
  };

  /**
   * Fecha UTC sin zona: la columna es `timestamp(3)` y, si se le pasa un `Date`
   * a `pg`, el driver lo manda con el desfase de la zona de sesión (Bogotá),
   * mientras Prisma compara en UTC. Así el borde de milisegundos es el mismo
   * para las dos vías.
   */
  function sinZona(fecha: Date): string {
    return fecha.toISOString().slice(0, 23);
  }

  /** Reserva cruda, sin la extensión de PII: la purga lee `dbSinPii`. */
  async function crearReserva(opciones: {
    returnDate: Date;
    /** Estado del enum de Prisma; por defecto `PENDIENTE`. */
    status?: 'EN_CURSO' | 'PENDIENTE' | 'FINALIZADA' | 'CANCELADA';
    /** Devolución real reportada por el ERP; nula = todavía no volvió. */
    returnedAt?: Date | null;
    docPhotoUrl?: string | null;
    licensePhotoUrl?: string | null;
    signatureDataUrl?: string | null;
  }): Promise<string> {
    ordinal += 1;
    const code = `DIN-PURGA-${String(ordinal).padStart(3, '0')}`;

    await crudo!.query(
      `INSERT INTO reservations
        (id, code, "vehicleId", "customerName", "customerLastname",
         "customerEmail", "customerPhone", "customerIdNumber",
         "pickupDate", "returnDate", "returnedAt", days, "baseAmount", "totalAmount",
         "docPhotoUrl", "licensePhotoUrl", "signatureDataUrl", status, "createdAt", "updatedAt")
       VALUES ($1,$2,'veh_purga','Ana','Pérez',
         'ana@example.com','3001234567','1020304050',
         $3,$4,$5,3,450000,450000,
         $6,$7,$8, $9::"ReservationStatus", now(), now())`,
      [
        `res_purga_${ordinal}`,
        code,
        sinZona(new Date(opciones.returnDate.getTime() - 3 * DIA_MS)),
        sinZona(opciones.returnDate),
        opciones.returnedAt ? sinZona(opciones.returnedAt) : null,
        opciones.docPhotoUrl ?? null,
        opciones.licensePhotoUrl ?? null,
        opciones.signatureDataUrl ?? null,
        opciones.status ?? 'PENDIENTE',
      ]
    );

    return code;
  }

  async function leer(code: string): Promise<FilaPurga> {
    const { rows } = await crudo!.query<FilaPurga>(
      `SELECT code, "docPhotoUrl", "licensePhotoUrl", "signatureDataUrl", "customerName"
         FROM reservations WHERE code = $1`,
      [code]
    );
    return rows[0];
  }

  /**
   * Filas de una tanda que aún tienen alguna foto: lo que el `where` considera
   * pendiente. Se acota a los códigos de la propia prueba porque las demás
   * reservas del archivo (recientes o a medio migrar) siguen en la base.
   */
  async function conFotos(codigos: string[]): Promise<number> {
    const { rows } = await crudo!.query<{ total: string }>(
      `SELECT count(*)::text AS total FROM reservations
        WHERE code = ANY($1::text[])
          AND ("docPhotoUrl" <> '' OR "licensePhotoUrl" <> '' OR "signatureDataUrl" <> '')`,
      [codigos]
    );
    return Number(rows[0].total);
  }

  beforeAll(async () => {
    nombreBase = `purga_fotos_${process.pid}_${Date.now().toString(36)}`;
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

    temporal = mkdtempSync(path.join(tmpdir(), 'purga-fotos-'));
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

    crudo = new Client({ connectionString: urlBd });
    await crudo.connect();

    await base.vehicle.create({
      data: {
        id: 'veh_purga',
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
  });

  it('`not: ""` deja fuera a la vez NULL y la cadena vacía', async () => {
    const antiguo = new Date(CORTE.getTime() - 5 * DIA_MS);

    // Se purga: tiene las tres fotos.
    const conFotosTres = await crearReserva({
      returnDate: antiguo,
      docPhotoUrl: FOTO,
      licensePhotoUrl: FOTO,
      signatureDataUrl: FOTO,
    });
    // No se purga: las tres columnas en NULL.
    const todoNulo = await crearReserva({
      returnDate: antiguo,
      docPhotoUrl: null,
      licensePhotoUrl: null,
      signatureDataUrl: null,
    });
    // No se purga: las tres columnas vacías (fila a medio migrar).
    const todoVacio = await crearReserva({
      returnDate: antiguo,
      docPhotoUrl: '',
      licensePhotoUrl: '',
      signatureDataUrl: '',
    });
    // Se purga: basta una foto; las otras dos pueden ser NULL o "".
    const mixta = await crearReserva({
      returnDate: antiguo,
      docPhotoUrl: null,
      licensePhotoUrl: '',
      signatureDataUrl: FOTO,
    });
    // No se purga: devolución posterior al corte.
    const reciente = await crearReserva({
      returnDate: new Date(CORTE.getTime() + DIA_MS),
      docPhotoUrl: FOTO,
      licensePhotoUrl: FOTO,
      signatureDataUrl: FOTO,
    });

    // El `count` del motor real: 2 pendientes (la de tres fotos y la mixta).
    const simulacion = await purgarFotosLote(base!, { corte: CORTE, aplicar: false });
    expect(simulacion.pendientesAntes).toBe(2);
    expect(simulacion.codigos.sort()).toEqual([conFotosTres, mixta].sort());
    expect(simulacion.purgadas).toBe(0);

    const resultado = await purgarFotosLote(base!, { corte: CORTE, lote: 10, aplicar: true });
    expect(resultado.procesadas).toBe(2);
    expect(resultado.purgadas).toBe(2);
    expect(resultado.restantes).toBe(0);

    // Las purgadas quedan a NULL, columna a columna.
    for (const code of [conFotosTres, mixta]) {
      const fila = await leer(code);
      expect(fila.docPhotoUrl, code).toBeNull();
      expect(fila.licensePhotoUrl, code).toBeNull();
      expect(fila.signatureDataUrl, code).toBeNull();
    }

    // NULL sigue NULL y "" sigue "": la purga no las “normaliza”.
    const nula = await leer(todoNulo);
    expect(nula.docPhotoUrl).toBeNull();
    expect(nula.licensePhotoUrl).toBeNull();
    expect(nula.signatureDataUrl).toBeNull();

    const vacia = await leer(todoVacio);
    expect(vacia.docPhotoUrl).toBe('');
    expect(vacia.licensePhotoUrl).toBe('');
    expect(vacia.signatureDataUrl).toBe('');

    // La reciente conserva sus fotos intactas.
    const intacta = await leer(reciente);
    expect(intacta.docPhotoUrl).toBe(FOTO);
    expect(intacta.licensePhotoUrl).toBe(FOTO);
    expect(intacta.signatureDataUrl).toBe(FOTO);

    // Y no se tocó nada más de la fila.
    expect(nula.customerName).toBe('Ana');
  });

  it('respeta el borde de los 90 días y deja intacto el resto del registro', async () => {
    expect(CORTE.getTime()).toBe(AHORA.getTime() - DIAS_RETENCION_FOTOS * DIA_MS);

    const exacto = await crearReserva({
      returnDate: CORTE,
      docPhotoUrl: FOTO,
      licensePhotoUrl: FOTO,
      signatureDataUrl: FOTO,
    });
    const unMsDespues = await crearReserva({
      returnDate: new Date(CORTE.getTime() + 1),
      docPhotoUrl: FOTO,
      licensePhotoUrl: FOTO,
      signatureDataUrl: FOTO,
    });
    const muyAntigua = await crearReserva({
      returnDate: new Date(CORTE.getTime() - 400 * DIA_MS),
      docPhotoUrl: FOTO,
      licensePhotoUrl: null,
      signatureDataUrl: '',
    });

    const { rows: antes } = await crudo!.query<{
      customerName: string;
      customerIdNumber: string;
      totalAmount: number;
      returnDate: Date;
    }>(
      `SELECT "customerName", "customerIdNumber", "totalAmount", "returnDate"
         FROM reservations WHERE code = $1`,
      [exacto]
    );

    const resultado = await purgarFotosLote(base!, { corte: CORTE, lote: 10, aplicar: true });
    expect(resultado.purgadas).toBe(2);

    // El borde entra: `returnDate <= corte` purga las 90 días exactas.
    expect((await leer(exacto)).docPhotoUrl).toBeNull();
    expect((await leer(muyAntigua)).docPhotoUrl).toBeNull();

    // Un milisegundo más nuevo queda fuera.
    const casi = await leer(unMsDespues);
    expect(casi.docPhotoUrl).toBe(FOTO);
    expect(casi.licensePhotoUrl).toBe(FOTO);
    expect(casi.signatureDataUrl).toBe(FOTO);

    // Nada más cambia: ni el snapshot de texto, ni importes, ni la fecha.
    const { rows: despues } = await crudo!.query<{
      customerName: string;
      customerIdNumber: string;
      totalAmount: number;
      returnDate: Date;
    }>(
      `SELECT "customerName", "customerIdNumber", "totalAmount", "returnDate"
         FROM reservations WHERE code = $1`,
      [exacto]
    );
    expect(despues[0].customerName).toBe(antes[0].customerName);
    expect(despues[0].customerIdNumber).toBe(antes[0].customerIdNumber);
    expect(despues[0].totalAmount).toBe(antes[0].totalAmount);
    expect(despues[0].returnDate.getTime()).toBe(antes[0].returnDate.getTime());
  });

  it('respeta EN_CURSO sin devolución y aplica el tope de 365 días en SQL', async () => {
    // Con el corte en AHORA − 90 días: 250 días antes del corte son 340 días de
    // reloj (dentro del tope) y 300 son 390 (pasado el tope).
    const enCursoDentro = await crearReserva({
      returnDate: new Date(CORTE.getTime() - 250 * DIA_MS),
      status: 'EN_CURSO',
      docPhotoUrl: FOTO,
      licensePhotoUrl: FOTO,
      signatureDataUrl: FOTO,
    });
    const enCursoPasado = await crearReserva({
      returnDate: new Date(CORTE.getTime() - 300 * DIA_MS),
      status: 'EN_CURSO',
      docPhotoUrl: FOTO,
      licensePhotoUrl: FOTO,
      signatureDataUrl: FOTO,
    });
    // Misma edad que la primera, pero cerrada: cae por los 90 días.
    const cerrada = await crearReserva({
      returnDate: new Date(CORTE.getTime() - 250 * DIA_MS),
      status: 'FINALIZADA',
      docPhotoUrl: FOTO,
      licensePhotoUrl: FOTO,
      signatureDataUrl: FOTO,
    });

    const simulacion = await purgarFotosLote(base!, { corte: CORTE, lote: 10, aplicar: false });
    // `status not EN_CURSO` deja fuera a la primera; la del tope y la cerrada sí.
    expect(simulacion.codigos).not.toContain(enCursoDentro);
    expect(simulacion.codigos).toContain(enCursoPasado);
    expect(simulacion.codigos).toContain(cerrada);

    const resultado = await purgarFotosLote(base!, { corte: CORTE, lote: 10, aplicar: true });
    expect(resultado.purgadasPorTope).toBe(1);

    // La EN_CURSO dentro del tope conserva sus fotos.
    const protegida = await leer(enCursoDentro);
    expect(protegida.docPhotoUrl).toBe(FOTO);
    expect(protegida.signatureDataUrl).toBe(FOTO);
    // La del tope y la cerrada pierden las tres.
    for (const code of [enCursoPasado, cerrada]) {
      const fila = await leer(code);
      expect(fila.docPhotoUrl, code).toBeNull();
      expect(fila.licensePhotoUrl, code).toBeNull();
      expect(fila.signatureDataUrl, code).toBeNull();
    }
  });

  it('el aviso del tope ve la devolución futura y respeta la ventana en SQL', async () => {
    // Ventana del aviso: la fecha pactada entre el tope (365 días) y 30 días
    // después del tope. Con el corte en AHORA − 90 días, 250 días antes del
    // corte es el centro de la ventana.
    const tope = corteDelTope(CORTE);
    const avisoCorte = corteDeAviso(CORTE);
    expect(avisoCorte.getTime()).toBe(tope.getTime() + 30 * DIA_MS);

    const enVentana = new Date(CORTE.getTime() - 250 * DIA_MS);

    // La que hoy se iba sin correo: devolución reportada en el futuro. El reloj
    // real no vence nunca, pero el tope la purga.
    const futura = await crearReserva({
      returnDate: enVentana,
      returnedAt: new Date(AHORA.getTime() + 120 * DIA_MS),
      docPhotoUrl: FOTO,
      licensePhotoUrl: FOTO,
      signatureDataUrl: FOTO,
    });
    // El caso de siempre: EN_CURSO sin devolución reportada.
    const enCurso = await crearReserva({
      returnDate: enVentana,
      status: 'EN_CURSO',
      docPhotoUrl: FOTO,
      licensePhotoUrl: FOTO,
      signatureDataUrl: FOTO,
    });
    // Control: cerrada y sin devolución en la misma ventana. Ya cae por los 90
    // días, así que un aviso llegaría tarde y no debe aparecer.
    const cerrada = await crearReserva({
      returnDate: enVentana,
      status: 'FINALIZADA',
      docPhotoUrl: FOTO,
      licensePhotoUrl: FOTO,
      signatureDataUrl: FOTO,
    });
    // Control: devolución futura pero con la fecha pactada ya pasada del tope.
    const futuraPasada = await crearReserva({
      returnDate: new Date(CORTE.getTime() - 300 * DIA_MS),
      returnedAt: new Date(AHORA.getTime() + 120 * DIA_MS),
      docPhotoUrl: FOTO,
      licensePhotoUrl: FOTO,
      signatureDataUrl: FOTO,
    });

    const aviso = await avisarTope(base!, CORTE);

    // El aviso trae todos los códigos, no una muestra: es la lista del correo.
    expect(aviso.codigos).toHaveLength(aviso.total);
    expect(aviso.codigos).toContain(futura);
    expect(aviso.codigos).toContain(enCurso);
    expect(aviso.codigos).not.toContain(cerrada);
    expect(aviso.codigos).not.toContain(futuraPasada);

    // El mismo filtro escrito a mano en SQL: si el `OR` de Prisma se tradujera
    // de otra forma (por ejemplo, perdiendo la fila con `returnedAt` no nulo),
    // el total no coincidiría.
    const { rows } = await crudo!.query<{ total: string }>(
      `SELECT count(*)::text AS total FROM reservations
        WHERE "returnDate" > $1 AND "returnDate" <= $2
          AND ("returnedAt" > $3 OR ("returnedAt" IS NULL AND status = 'EN_CURSO'))
          AND ("docPhotoUrl" <> '' OR "licensePhotoUrl" <> '' OR "signatureDataUrl" <> '')`,
      [sinZona(tope), sinZona(avisoCorte), sinZona(CORTE)]
    );
    expect(aviso.total).toBe(Number(rows[0].total));
    expect(aviso.total).toBeGreaterThanOrEqual(2);

    // Y la purga real: las dos avisadas siguen con fotos, las dos de control no.
    await purgarFotosLote(base!, { corte: CORTE, lote: 50, aplicar: true });
    for (const code of [cerrada, futuraPasada]) {
      expect((await leer(code)).docPhotoUrl, code).toBeNull();
    }
    for (const code of [futura, enCurso]) {
      expect((await leer(code)).docPhotoUrl, code).toBe(FOTO);
    }
  });

  it('ordena por el reloj real cuando hay devolución reportada y filas sin ella', async () => {
    const devueltaTarde = await crearReserva({
      returnDate: new Date(CORTE.getTime() - 200 * DIA_MS),
      returnedAt: new Date(CORTE.getTime() - 1 * DIA_MS),
      docPhotoUrl: FOTO,
      licensePhotoUrl: FOTO,
      signatureDataUrl: FOTO,
    });
    const sinDevolucionReciente = await crearReserva({
      returnDate: new Date(CORTE.getTime() - 5 * DIA_MS),
      docPhotoUrl: FOTO,
      licensePhotoUrl: FOTO,
      signatureDataUrl: FOTO,
    });
    const sinDevolucionAntigua = await crearReserva({
      returnDate: new Date(CORTE.getTime() - 100 * DIA_MS),
      docPhotoUrl: FOTO,
      licensePhotoUrl: FOTO,
      signatureDataUrl: FOTO,
    });

    const primera = await purgarFotosLote(base!, { corte: CORTE, lote: 2, aplicar: true });

    expect(primera.pendientesAntes).toBe(3);
    // Reloj: −100 días (sin devolución), −5 días (sin devolución), −1 día
    // (devuelta tarde). El orden por `returnDate` habría dado la tarde primero.
    expect(primera.codigos).toEqual([sinDevolucionAntigua, sinDevolucionReciente]);
    expect(primera.purgadas).toBe(2);
    expect(primera.restantes).toBe(1);
    expect((await leer(devueltaTarde)).docPhotoUrl).toBe(FOTO);

    const segunda = await purgarFotosLote(base!, { corte: CORTE, lote: 2, aplicar: true });
    expect(segunda.codigos).toEqual([devueltaTarde]);
    expect(segunda.purgadas).toBe(1);
    expect((await leer(devueltaTarde)).docPhotoUrl).toBeNull();
  });

  it('drena por lotes con updateMany, del más antiguo al más reciente', async () => {
    const codigos: string[] = [];
    for (let i = 5; i >= 1; i -= 1) {
      codigos.push(
        await crearReserva({
          returnDate: new Date(CORTE.getTime() - i * DIA_MS),
          docPhotoUrl: FOTO,
          licensePhotoUrl: FOTO,
          signatureDataUrl: FOTO,
        })
      );
    }

    const primera = await purgarFotosLote(base!, { corte: CORTE, lote: 2, aplicar: true });
    expect(primera.pendientesAntes).toBe(5);
    expect(primera.procesadas).toBe(2);
    // `updateMany` devuelve las filas realmente tocadas, no las leídas.
    expect(primera.purgadas).toBe(2);
    expect(primera.restantes).toBe(3);
    // Orden por `returnDate` ascendente: las dos devoluciones más antiguas.
    expect(primera.codigos).toEqual(codigos.slice(0, 2));

    // Solo el lote tocado perdió las fotos; las otras tres siguen enteras.
    expect(await conFotos(codigos)).toBe(3);
    for (const code of primera.codigos) {
      expect((await leer(code)).docPhotoUrl).toBeNull();
    }
    for (const code of codigos.slice(2)) {
      expect((await leer(code)).docPhotoUrl).toBe(FOTO);
    }

    const segunda = await purgarFotosLote(base!, { corte: CORTE, lote: 2, aplicar: true });
    expect(segunda.procesadas).toBe(2);
    expect(segunda.purgadas).toBe(2);
    expect(segunda.restantes).toBe(1);
    expect(segunda.codigos).toEqual(codigos.slice(2, 4));
    expect(await conFotos(codigos)).toBe(1);

    const tercera = await purgarFotosLote(base!, { corte: CORTE, lote: 2, aplicar: true });
    expect(tercera.procesadas).toBe(1);
    expect(tercera.purgadas).toBe(1);
    expect(tercera.restantes).toBe(0);
    expect(tercera.codigos).toEqual(codigos.slice(4));
    expect(await conFotos(codigos)).toBe(0);

    // Idempotente: una cuarta pasada no lee ni reescribe nada.
    const cuarta = await purgarFotosLote(base!, { corte: CORTE, lote: 2, aplicar: true });
    expect(cuarta.pendientesAntes).toBe(0);
    expect(cuarta.procesadas).toBe(0);
    expect(cuarta.purgadas).toBe(0);
    expect(cuarta.restantes).toBe(0);
  });

  it('el aviso marca la fila al enviar y no la repite en la corrida siguiente', async () => {
    // En la ventana quedan reservas de pruebas anteriores; se marcan al final
    // para no depender del orden. Estas dos son las que se miran.
    const enVentana = new Date(CORTE.getTime() - 250 * DIA_MS);
    const una = await crearReserva({
      returnDate: enVentana,
      status: 'EN_CURSO',
      docPhotoUrl: FOTO,
      licensePhotoUrl: FOTO,
      signatureDataUrl: FOTO,
    });
    const otra = await crearReserva({
      returnDate: enVentana,
      status: 'EN_CURSO',
      docPhotoUrl: FOTO,
      licensePhotoUrl: FOTO,
      signatureDataUrl: FOTO,
    });

    const antes = await avisarTope(base!, CORTE);
    expect(antes.codigos).toContain(una);
    expect(antes.codigos).toContain(otra);

    const ahora = new Date('2026-12-07T06:00:05Z');
    expect(await marcarAvisoTope(base!, [una], ahora)).toBe(1);

    // La marcada ya no entra; la otra sí, y el total baja en uno.
    const despues = await avisarTope(base!, CORTE);
    expect(despues.codigos).not.toContain(una);
    expect(despues.codigos).toContain(otra);
    expect(despues.total).toBe(antes.total - 1);

    const { rows } = await crudo!.query<{ marcada: string | null }>(
      'SELECT "avisoTopeEn"::text AS marcada FROM reservations WHERE code = $1',
      [una]
    );
    expect(rows[0].marcada).not.toBeNull();

    // Repetir la marca no cambia nada: el filtro por `avisoTopeEn` nulo lo evita.
    expect(await marcarAvisoTope(base!, [una], ahora)).toBe(0);

    // Al marcar el resto, la ventana queda vacía para las corridas siguientes.
    expect(await marcarAvisoTope(base!, despues.codigos, ahora)).toBe(despues.total);
    expect(await marcarAvisoTope(base!, despues.codigos, ahora)).toBe(0);
    const vacio = await avisarTope(base!, CORTE);
    expect(vacio.total).toBe(0);
    expect(vacio.codigos).toEqual([]);
  });
});
