import type { Prisma, PrismaClient } from "#generated/client.js";

/**
 * Purga por antigüedad de las fotos del expediente
 * (`docPhotoUrl`, `licensePhotoUrl`, `signatureDataUrl`).
 *
 * Retención: 90 días desde la devolución. Las fotos son datos personales
 * sensibles (cédula, licencia, firma) y no hacen falta para la contabilidad ni
 * para el feed del ERP una vez cerrada la reserva, así que se ponen a `NULL` y
 * se dejan intactos el resto de campos personales y el propio registro.
 *
 * El reloj de la retención es `returnedAt` (la devolución real que reporta el
 * ERP en `POST /api/sync`) cuando existe, y `returnDate` (la devolución
 * prevista) cuando es nulo. Así una reserva devuelta tarde no se purga antes de
 * 90 días desde su devolución real, y una reserva sin devolución reportada
 * (o cancelada) sigue purgándose por su fecha pactada.
 *
 * Tope de seguridad: una reserva que sigue `EN_CURSO` sin devolución reportada
 * no se purga a los 90 días, pero tampoco se guarda para siempre. A los 365 días
 * de su fecha pactada se purga igual: es una red contra una reserva que nunca se
 * cerró en el ERP.
 *
 * La purga usa `dbSinPii`: no hay nada que descifrar, solo escribir `NULL`.
 */

export const DIAS_RETENCION_FOTOS = 90;
/** Tope de retención de una `EN_CURSO` sin devolución reportada. */
export const DIAS_RETENCION_MAXIMA = 365;
export const LOTE_PURGA_DEFECTO = 100;
export const LOTE_PURGA_MAXIMO = 500;

const DIA_MS = 24 * 60 * 60 * 1000;

/** Fecha de corte: todo lo devuelto antes de esta fecha ya superó la retención. */
export function corteDeRetencion(ahora: Date = new Date()): Date {
  return new Date(ahora.getTime() - DIAS_RETENCION_FOTOS * DIA_MS);
}

/**
 * Fecha de corte del tope: 365 días desde la fecha pactada.
 *
 * Se deriva del corte de retención (90 días) en lugar de mirar el reloj otra
 * vez: son los 275 días que faltan hasta el tope. Así una corrida usa un solo
 * reloj y la condición es exacta también en pruebas.
 */
export function corteDelTope(corte: Date): Date {
  return new Date(
    corte.getTime() - (DIAS_RETENCION_MAXIMA - DIAS_RETENCION_FOTOS) * DIA_MS,
  );
}

/**
 * Reservas con alguna foto y devolución anterior al corte.
 *
 * El reloj es `COALESCE(returnedAt, returnDate)`: se purga si la devolución
 * real superó el corte, o si no hay devolución real y la prevista lo superó.
 * El `OR` interno lo expresa sin inventar una columna calculada, y en SQL una
 * condición sobre `NULL` no casa, así que cada rama se decide sola:
 *  - `returnedAt <= corte` nunca casa con `returnedAt` nulo;
 *  - `returnedAt = NULL AND returnDate <= corte` solo aplica a las filas sin
 *    devolución reportada, y **salta las que siguen `EN_CURSO`**: el coche no
 *    ha vuelto, así que la foto es la única forma de saber quién lo tiene.
 *
 * La exclusión de `EN_CURSO` solo vale mientras no haya devolución reportada: en
 * cuanto el ERP escribe `returnedAt`, el reloj real manda y la fila se purga
 * aunque el estado se quede atrás.
 *
 * Tope de seguridad: una `EN_CURSO` sin devolución reportada se purga igual si
 * su fecha pactada superó `tope` (365 días). Sin él, una reserva que nunca se
 * cierra guardaría las fotos para siempre. Es la tercera rama del `OR`.
 *
 * `not: ""` excluye a la vez `NULL` y la cadena vacía: en SQL `col <> ''` no
 * casa con `NULL`, y una cadena vacía no es una imagen. Así una fila a medio
 * migrar (columna vacía, sin foto) no se cuenta como pendiente ni se reescribe
 * en cada pasada.
 */
export function wherePurgable(
  corte: Date,
  tope: Date = corteDelTope(corte),
): Prisma.ReservationWhereInput {
  return {
    AND: [
      {
        OR: [
          { returnedAt: { lte: corte } },
          { returnedAt: null, returnDate: { lte: corte }, status: { not: "EN_CURSO" } },
          { returnedAt: null, returnDate: { lte: tope } },
        ],
      },
      {
        OR: [
          { docPhotoUrl: { not: "" } },
          { licensePhotoUrl: { not: "" } },
          { signatureDataUrl: { not: "" } },
        ],
      },
    ],
  };
}

/** Lote pedido por query: entero positivo, con tope; si no es válido, el de defecto. */
export function leerLotePurga(raw: string | null | undefined): number {
  const n = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(n) || n < 1) return LOTE_PURGA_DEFECTO;
  return Math.min(n, LOTE_PURGA_MAXIMO);
}

export type ClientePurga = Pick<PrismaClient, "reservation">;

export type OpcionesPurga = {
  corte: Date;
  lote?: number;
  /** `false` solo cuenta y lista códigos; no escribe nada. */
  aplicar: boolean;
};

export type ResultadoPurgaLote = {
  corte: string;
  lote: number;
  aplicar: boolean;
  /** Filas que cumplían la condición antes de este lote. */
  pendientesAntes: number;
  /** Filas leídas en este lote. */
  procesadas: number;
  /** Filas realmente puestas a `NULL` (0 en simulación). */
  purgadas: number;
  /** Pendientes que quedan después de este lote. */
  restantes: number;
  codigos: string[];
};

/**
 * Una pasada: lee hasta `lote` reservas purgables, de la devolución más antigua
 * a la más reciente, y (si `aplicar`) limpia sus tres fotos en una sola
 * escritura.
 *
 * Es idempotente: el `where` del `updateMany` repite la condición de foto no
 * vacía y de reloj, así que una fila ya purgada no vuelve a contarse ni a
 * escribirse. El orden por `returnDate` + `id` es un desempate estable, no una
 * nota exacta del reloj: al cortar por lote el diferido es siempre el mismo y
 * no se queda una fila atrás por azar. La inclusión la decide `wherePurgable`.
 */
export async function purgarFotosLote(
  prisma: ClientePurga,
  opciones: OpcionesPurga,
): Promise<ResultadoPurgaLote> {
  const { corte, aplicar } = opciones;
  const lote = Math.max(1, Math.min(opciones.lote ?? LOTE_PURGA_DEFECTO, LOTE_PURGA_MAXIMO));
  const where = wherePurgable(corte);

  const pendientesAntes = await prisma.reservation.count({ where });
  const filas = await prisma.reservation.findMany({
    where,
    orderBy: [{ returnDate: "asc" }, { id: "asc" }],
    take: lote,
    select: { id: true, code: true },
  });

  let purgadas = 0;
  if (aplicar && filas.length > 0) {
    const resultado = await prisma.reservation.updateMany({
      where: { id: { in: filas.map((fila) => fila.id) }, ...where },
      data: {
        docPhotoUrl: null,
        licensePhotoUrl: null,
        signatureDataUrl: null,
      },
    });
    purgadas = resultado.count;
  }

  return {
    corte: corte.toISOString(),
    lote,
    aplicar,
    pendientesAntes,
    procesadas: filas.length,
    purgadas,
    restantes: Math.max(0, pendientesAntes - purgadas),
    codigos: filas.map((fila) => fila.code),
  };
}
