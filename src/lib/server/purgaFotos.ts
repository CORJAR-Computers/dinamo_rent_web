import type { PrismaClient } from "#generated/client.js";

/**
 * Purga por antigüedad de las fotos del expediente
 * (`docPhotoUrl`, `licensePhotoUrl`, `signatureDataUrl`).
 *
 * Retención: 90 días desde la fecha de devolución prevista (`returnDate`). Las
 * fotos son datos personales sensibles (cédula, licencia, firma) y no hacen
 * falta para la contabilidad ni para el feed del ERP una vez cerrada la
 * reserva, así que se ponen a `NULL` y se dejan intactos el resto de campos
 * personales y el propio registro.
 *
 * `returnedAt` (la devolución real que reporta el ERP) no existe en este
 * árbol: vive en `feat/sync-devolucion-real-v2` y traerlo aquí obligaría a
 * tocar el contrato de sync. Por eso el corte se calcula solo con
 * `returnDate`. La contrapartida está documentada en `docs/PLAN_FOTOS_R2.md`:
 * una devolución muy tardía podría purgarse antes de 90 días desde su
 * devolución real; para el mostrador actual (devoluciones en fecha) el corte
 * por `returnDate` es equivalente.
 *
 * La purga usa `dbSinPii`: no hay nada que descifrar, solo escribir `NULL`.
 */

export const DIAS_RETENCION_FOTOS = 90;
export const LOTE_PURGA_DEFECTO = 100;
export const LOTE_PURGA_MAXIMO = 500;

const DIA_MS = 24 * 60 * 60 * 1000;

/** Fecha de corte: todo lo devuelto antes de esta fecha ya superó la retención. */
export function corteDeRetencion(ahora: Date = new Date()): Date {
  return new Date(ahora.getTime() - DIAS_RETENCION_FOTOS * DIA_MS);
}

/**
 * Reservas con alguna foto y devolución prevista anterior al corte.
 *
 * `not: ""` excluye a la vez `NULL` y la cadena vacía: en SQL `col <> ''` no
 * casa con `NULL`, y una cadena vacía no es una imagen. Así una fila a medio
 * migrar (columna vacía, sin foto) no se cuenta como pendiente ni se reescribe
 * en cada pasada.
 */
export function wherePurgable(corte: Date) {
  return {
    returnDate: { lte: corte },
    OR: [
      { docPhotoUrl: { not: "" } },
      { licensePhotoUrl: { not: "" } },
      { signatureDataUrl: { not: "" } },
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
 * vacía y antigüedad, así que una fila ya purgada no vuelve a contarse ni a
 * escribirse. El orden por `returnDate` + `id` hace que, al cortar por lote, el
 * diferido sea siempre el mismo y no se quede una fila atrás por azar.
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
