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
/**
 * Días de aviso antes del tope. El mostrador ve la reserva antes de que la
 * purga le quite la foto y puede cerrarla o corregir la fecha en el ERP.
 */
export const DIAS_AVISO_TOPE = 30;
/**
 * Tiempo que vale una reserva del aviso antes de poder reclamarla otra vez.
 *
 * La corrida marca `avisoTopeEn` antes de mandar el correo para que dos
 * ejecuciones solapadas no lo manden dos veces. La corrida es diaria (24 h),
 * así que una hora es siempre suficiente: si una corrida muere entre la marca y
 * el envío, la corrida siguiente, al día, encuentra la marca vencida y reclama
 * la reserva para avisarla.
 */
export const RECLAMO_AVISO_MS = 60 * 60 * 1000;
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
 * Fecha de corte del aviso: empieza `DIAS_AVISO_TOPE` días antes del tope.
 *
 * Una reserva con la fecha pactada entre el tope y esta fecha se purga en la
 * próxima corrida. El aviso es la última ventana para arreglarlo en el ERP.
 */
export function corteDeAviso(corte: Date): Date {
  return new Date(corteDelTope(corte).getTime() + DIAS_AVISO_TOPE * DIA_MS);
}

/**
 * Filtro de reservas sin aviso vigente: sin marca o con marca más vieja que
 * `reclamoVencido` (la corrida que la puso no terminó). Lo comparten la lectura
 * y el reclamo para que no se les escape una fila entre las dos.
 */
function sinReclamoVigente(reclamoVencido: Date): Prisma.ReservationWhereInput {
  return { OR: [{ avisoTopeEn: null }, { avisoTopeEn: { lt: reclamoVencido } }] };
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
 * Tope de seguridad: se purga igual si la fecha pactada superó `tope` (365
 * días), **pase lo que pase con `returnedAt`**. Sin él, una reserva que nunca se
 * cierra guardaría las fotos para siempre, y una fila con `returnedAt` en el
 * futuro (reloj del mostrador adelantado o dato editado a mano) no cumpliría
 * ninguna otra rama y tampoco se purgaría nunca. Es la tercera rama del `OR`.
 *
 * El tope manda aunque `returnedAt` sea reciente: si el alquiler se devolvió más
 * de un año después de la fecha pactada, la foto se va igual. Un año de retraso
 * no es un alquiler normal, y la retención no puede crecer sin límite.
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
          { returnDate: { lte: tope } },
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

export type AvisoTope = {
  /** Reservas que el tope purgará pronto: las que solo caen por él. */
  total: number;
  /**
   * Todos los códigos, en orden de vencimiento: es lo que va al correo. El log y
   * la respuesta JSON recortan la lista (`muestraAviso`), porque el código es la
   * credencial pública del comprobante.
   */
  codigos: string[];
};

/**
 * Aviso previo al tope: reservas cuya fecha pactada cae entre el tope y
 * `DIAS_AVISO_TOPE` días después, y que **solo caen por el tope**.
 *
 * Son dos casos, y los dos pierden la foto sin correo si no se avisa:
 *  - `EN_CURSO` sin devolución reportada (el coche puede seguir fuera);
 *  - con `returnedAt` posterior al corte de 90 días, incluida **una fecha
 *    futura** puesta por error en el ERP: el reloj real no vence, pero el tope
 *    sí las purga.
 *
 * Lo que no avisa: las que ya cae la retención de 90 días (devolución anterior
 * al corte, o sin devolución y fuera de `EN_CURSO`). Esas se purgan en esta
 * misma corrida, así que un aviso llegaría tarde.
 *
 * No borra nada. Solo dice cuántas fotos se perderán en la próxima corrida y
 * cuáles son, para que el mostrador cierre la reserva o corrija el dato antes.
 * Es distinto de la purga: esas filas aún no cumplen `wherePurgable`.
 *
 * Solo entran las que aún no se avisaron (`avisoTopeEn` nulo) o cuya marca es
 * vieja (`RECLAMO_AVISO_MS`): la marca la pone `marcarAvisoTope` antes de
 * enviar, como reclamo, y se libera con `liberarAvisoTope` si el envío falla.
 * Así dos ejecuciones solapadas no mandan dos veces el mismo aviso. Si una
 * corrida muere a mitad, la marca queda vieja mucho antes de la corrida diaria
 * siguiente, que reclama la fila y la avisa igual.
 */
export async function avisarTope(
  prisma: ClientePurga,
  corte: Date,
): Promise<AvisoTope> {
  const tope = corteDelTope(corte);
  // Una marca reciente está reclamada por otra corrida; una vieja se puede
  // reclamar de nuevo (la corrida que la puso no terminó). El reloj de referencia
  // sale de `corte` (corte + 90 días = ahora), como el resto de la función.
  const reclamoVencido = new Date(
    corte.getTime() + DIAS_RETENCION_FOTOS * DIA_MS - RECLAMO_AVISO_MS,
  );
  const where: Prisma.ReservationWhereInput = {
    AND: [
      // Ya avisada o reclamada por otra corrida: no se repite.
      sinReclamoVigente(reclamoVencido),
      // `gt: tope` deja fuera las que ya entran en la rama del tope.
      { returnDate: { gt: tope, lte: corteDeAviso(corte) } },
      // Solo las que el tope va a borrar: el reloj de 90 días aún no venció. Con
      // `returnedAt` en el futuro esta condición se cumple igual. Las que no
      // tienen devolución fuera de `EN_CURSO` se purgan ya por los 90 días.
      {
        OR: [
          { returnedAt: { gt: corte } },
          { returnedAt: null, status: "EN_CURSO" },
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

  // Una sola consulta: el total sale de la propia lista. Así no puede haber
  // un `total` que no cuadre con los códigos si una fila cambia entre dos
  // lecturas, y se ahorra el `count`.
  const filas = await prisma.reservation.findMany({
    where,
    orderBy: [{ returnDate: "asc" }, { id: "asc" }],
    select: { code: true },
  });

  const codigos = filas.map((fila) => fila.code);
  return { total: codigos.length, codigos };
}

/**
 * Reclama las reservas para enviarles el aviso: escribe `avisoTopeEn` antes
 * del correo.
 *
 * Una sola escritura atómica: de dos corridas solapadas, solo la que logra
 * marcar todas las filas manda el correo; la otra recibe un número menor (o 0).
 * Si el envío falla o falta configuración, `liberarAvisoTope` devuelve las
 * filas a `NULL` y la corrida siguiente lo reintenta. Solo reclama filas sin
 * marca o con marca vieja (`RECLAMO_AVISO_MS`, siempre vencida al día
 * siguiente). Devuelve las filas reclamadas.
 */
export async function marcarAvisoTope(
  prisma: ClientePurga,
  codigos: string[],
  ahora: Date = new Date(),
): Promise<number> {
  if (codigos.length === 0) return 0;
  const reclamoVencido = new Date(ahora.getTime() - RECLAMO_AVISO_MS);
  const { count } = await prisma.reservation.updateMany({
    where: { code: { in: codigos }, ...sinReclamoVigente(reclamoVencido) },
    data: { avisoTopeEn: ahora },
  });
  return count;
}

/**
 * Suelta un reclamo que no llegó a enviarse: deja en `NULL` las reservas que
 * marcó esta misma corrida. Solo toca las que tienen exactamente `reclamadoEn`,
 * así que no pisa una marca ajena ni un envío que sí salió.
 */
export async function liberarAvisoTope(
  prisma: ClientePurga,
  codigos: string[],
  reclamadoEn: Date,
): Promise<number> {
  if (codigos.length === 0) return 0;
  const { count } = await prisma.reservation.updateMany({
    where: { code: { in: codigos }, avisoTopeEn: reclamadoEn },
    data: { avisoTopeEn: null },
  });
  return count;
}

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
  /**
   * De las purgadas, cuántas solo caían por el tope: la retención de 90 días
   * aún no vencía (por ejemplo, `EN_CURSO` sin devolución o una devolución
   * posterior al corte). Es la foto de un coche que puede seguir fuera, así que
   * se cuenta aparte para que el cron lo diga.
   */
  purgadasPorTope: number;
  /** Pendientes que quedan después de este lote. */
  restantes: number;
  codigos: string[];
};

/** Columnas que necesita el orden: el reloj y el desempate. */
const CAMPOS_LOTE = {
  id: true,
  code: true,
  status: true,
  returnDate: true,
  returnedAt: true,
} as const;

type FilaLote = {
  id: string;
  code: string;
  status: string;
  returnDate: Date;
  returnedAt: Date | null;
};

/** Reloj de la retención en milisegundos: `COALESCE(returnedAt, returnDate)`. */
function relojDePurga(fila: FilaLote): number {
  return (fila.returnedAt ?? fila.returnDate).getTime();
}

/**
 * Cabeza de la cola de purga, ordenada por el reloj real.
 *
 * Prisma no sabe ordenar por `COALESCE`, y ordenar solo por `returnDate` deja al
 * final a una reserva devuelta antes de su fecha pactada: su reloj es más
 * antiguo, pero la fecha pactada la coloca delante. Por eso se leen dos cabezas
 * —los que tienen devolución reportada, por `returnedAt`; los demás, por
 * `returnDate`— y se juntan con el reloj.
 *
 * Es exacto, no una aproximación: cualquier fila de la cabeza real está entre
 * las `lote` primeras de su mitad, porque en su mitad no hay más de `lote` filas
 * con un reloj menor. Las que no entran siguen pendientes para la pasada
 * siguiente.
 */
async function leerCabezaPurgable(
  prisma: ClientePurga,
  where: Prisma.ReservationWhereInput,
  lote: number,
): Promise<FilaLote[]> {
  const [conDevolucion, sinDevolucion] = await Promise.all([
    // `nulls: "last"` deja la mitad sin devolución a la otra consulta.
    prisma.reservation.findMany({
      where,
      orderBy: [
        { returnedAt: { sort: "asc", nulls: "last" } },
        { returnDate: "asc" },
        { id: "asc" },
      ],
      take: lote,
      select: CAMPOS_LOTE,
    }),
    prisma.reservation.findMany({
      where: { AND: [where, { returnedAt: null }] },
      orderBy: [{ returnDate: "asc" }, { id: "asc" }],
      take: lote,
      select: CAMPOS_LOTE,
    }),
  ]);

  // Deduplicado por `id`: la primera consulta ordena los nulos al final, así que
  // puede traer alguna fila sin devolución cuando hay menos de `lote` con ella.
  const porId = new Map<string, FilaLote>();
  for (const fila of [...conDevolucion, ...sinDevolucion]) porId.set(fila.id, fila);

  return [...porId.values()]
    .sort(
      (a, b) =>
        relojDePurga(a) - relojDePurga(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    )
    .slice(0, lote);
}

/**
 * Una pasada: lee hasta `lote` reservas purgables, de la devolución más antigua
 * a la más reciente según el reloj real, y (si `aplicar`) limpia sus tres fotos
 * en una sola escritura.
 *
 * Es idempotente: el `where` del `updateMany` repite la condición de foto no
 * vacía y de reloj, así que una fila ya purgada no vuelve a contarse ni a
 * escribirse. El desempate por `id` es estable: al cortar por lote el diferido
 * es siempre el mismo y no se queda una fila atrás por azar. La inclusión la
 * decide `wherePurgable`.
 */
export async function purgarFotosLote(
  prisma: ClientePurga,
  opciones: OpcionesPurga,
): Promise<ResultadoPurgaLote> {
  const { corte, aplicar } = opciones;
  const lote = Math.max(1, Math.min(opciones.lote ?? LOTE_PURGA_DEFECTO, LOTE_PURGA_MAXIMO));
  const where = wherePurgable(corte);

  const pendientesAntes = await prisma.reservation.count({ where });
  const filas = await leerCabezaPurgable(prisma, where, lote);

  // Las que sin el tope seguirían guardadas: las que no caen por el reloj de 90
  // días (con `returnedAt`, o sin él y fuera de `EN_CURSO`).
  const soloPorTope = filas.filter((fila) => {
    const porDevolucion =
      fila.returnedAt !== null && fila.returnedAt.getTime() <= corte.getTime();
    const porPactadaSinDevolucion =
      fila.returnedAt === null &&
      fila.returnDate.getTime() <= corte.getTime() &&
      fila.status !== "EN_CURSO";
    return !porDevolucion && !porPactadaSinDevolucion;
  }).length;

  let purgadas = 0;
  let purgadasPorTope = 0;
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
    // Si la escritura tocó menos filas de las leídas, alguna cambió entre la
    // lectura y la escritura: no se le puede atribuir el tope con seguridad.
    // Se acota al número realmente escrito.
    purgadasPorTope = resultado.count === 0 ? 0 : Math.min(soloPorTope, resultado.count);
  }

  return {
    corte: corte.toISOString(),
    lote,
    aplicar,
    pendientesAntes,
    procesadas: filas.length,
    purgadas,
    purgadasPorTope,
    restantes: Math.max(0, pendientesAntes - purgadas),
    codigos: filas.map((fila) => fila.code),
  };
}
