import type { Prisma } from '#generated/client.js';
import { rentalWindow, type RentalWindow } from '#lib/utils/rentalDays.js';

/**
 * Disponibilidad de un vehículo por ventana real de tiempo.
 *
 * Las reservas guardan la fecha (medianoche UTC) y la hora por separado, así que
 * mirar solo las fechas ocupa de más: dos alquileres el mismo día (10:00–14:00 y
 * 14:00–18:00), o uno que devuelve a las 10:00 y otro que recoge a las 12:00,
 * no se pisan y deben poder convivir. También ocupa de menos al revés si una
 * reserva antigua tiene horas imposibles.
 *
 * La misma regla la usan `POST /api/reservations` y
 * `GET /api/reservations/check-availability`, para que el aviso del formulario
 * y la comprobación real no puedan contradecirse.
 */

/** Estados que ocupan unidades del vehículo. */
export const ESTADOS_QUE_OCUPAN = ['CONFIRMADA', 'PAGADA', 'EN_CURSO'] as const;

const DIA_MS = 24 * 60 * 60 * 1000;
const HORA_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Hora `HH:MM` válida o el valor por defecto `10:00`, igual que al crear la reserva. */
export function horaDe(valor: string | null | undefined): string {
  return HORA_PATTERN.test(String(valor ?? '')) ? String(valor) : '10:00';
}

export type ReservaOcupante = {
  pickupDate: Date | string;
  returnDate: Date | string;
  pickupTime?: string | null;
  returnTime?: string | null;
  returnedAt?: Date | string | null;
};

/** Día `YYYY-MM-DD` en UTC de una fecha ISO o de un objeto Date. */
export function ymdDe(valor: Date | string): string | null {
  const d = valor instanceof Date ? valor : new Date(valor);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

/** Medianoche UTC de un día `YYYY-MM-DD`. */
export function diaUtc(ymd: string): Date {
  return new Date(`${ymd}T00:00:00.000Z`);
}

/**
 * Ventana real de una reserva en milisegundos UTC.
 *
 * - Si las horas no forman una ventana válida (dato viejo o corrupto), se toma
 *   el día completo de entrega a devolución: ocupar de más es preferible a
 *   entregar dos veces el mismo coche.
 * - Con devolución real registrada (`returnedAt`) anterior a lo pactado, la
 *   ventana termina en ese instante: el coche ya volvió.
 */
export function ventanaDeReserva(r: ReservaOcupante): RentalWindow | null {
  const pickupYmd = ymdDe(r.pickupDate);
  const returnYmd = ymdDe(r.returnDate);
  if (!pickupYmd || !returnYmd) return null;

  const ventana = rentalWindow(
    pickupYmd,
    horaDe(r.pickupTime),
    returnYmd,
    horaDe(r.returnTime),
  );

  if (!ventana) {
    const inicio = diaUtc(pickupYmd).getTime();
    const fin = diaUtc(returnYmd).getTime() + DIA_MS;
    return { start: inicio, end: Math.max(fin, inicio + DIA_MS) };
  }

  if (r.returnedAt) {
    const devuelto = r.returnedAt instanceof Date ? r.returnedAt.getTime() : Date.parse(r.returnedAt);
    if (!Number.isNaN(devuelto) && devuelto > ventana.start && devuelto < ventana.end) {
      return { start: ventana.start, end: devuelto };
    }
  }

  return ventana;
}

/** Dos ventanas se pisan si cada una empieza antes de que termine la otra. */
export function haySolape(a: RentalWindow, b: RentalWindow): boolean {
  return a.start < b.end && b.start < a.end;
}

/** Reservas candidatas que se pisan con la ventana pedida. */
export function contarSolapes(reservas: ReservaOcupante[], ventana: RentalWindow): number {
  let n = 0;
  for (const reserva of reservas) {
    const otra = ventanaDeReserva(reserva);
    if (otra && haySolape(otra, ventana)) n += 1;
  }
  return n;
}

/**
 * Filtro de candidatas por día: una reserva que ocupa unidades y cuyas fechas
 * pisan el rango pedido. Las horas se deciden después con `contarSolapes`.
 */
export function whereOcupantes(
  vehicleId: string,
  pickupYmd: string,
  returnYmd: string,
): Prisma.ReservationWhereInput {
  return {
    vehicleId,
    status: { in: [...ESTADOS_QUE_OCUPAN] },
    pickupDate: { lte: diaUtc(returnYmd) },
    returnDate: { gte: diaUtc(pickupYmd) },
  };
}

/** Campos que necesita `contarSolapes`. */
export const CAMPOS_OCUPANTE = {
  pickupDate: true,
  returnDate: true,
  pickupTime: true,
  returnTime: true,
  returnedAt: true,
} as const;
