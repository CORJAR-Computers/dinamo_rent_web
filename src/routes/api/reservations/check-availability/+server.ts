import type { RequestHandler } from './$types';
import { db } from '#lib/server/db.js';
import { rentalWindow } from '#lib/utils/rentalDays.js';
import {
  CAMPOS_OCUPANTE,
  contarSolapes,
  horaDe,
  whereOcupantes,
  ymdDe,
} from '#lib/server/disponibilidad.js';

/**
 * Disponibilidad preventiva para el formulario.
 *
 * Mira la ventana real (fecha y hora de entrega y devolución), igual que
 * `POST /api/reservations`: dos reservas que no se pisan en el reloj no
 * compiten aunque compartan día. Si no llegan horas se usan las de por defecto
 * del sistema (10:00), las mismas que guarda la creación de la reserva.
 */
export const GET: RequestHandler = async ({ url }) => {
  try {
    const vehicleId = url.searchParams.get('vehicleId');
    const pickupDate = url.searchParams.get('pickupDate');
    const returnDate = url.searchParams.get('returnDate');
    const pickupTime = horaDe(url.searchParams.get('pickupTime'));
    const returnTime = horaDe(url.searchParams.get('returnTime'));

    if (!vehicleId || !pickupDate || !returnDate) {
      return Response.json(
        { ok: false, error: 'vehicleId, pickupDate y returnDate son requeridos' },
        { status: 400 }
      );
    }

    const pickupYmd = ymdDe(pickupDate);
    const returnYmd = ymdDe(returnDate);
    if (!pickupYmd || !returnYmd) {
      return Response.json(
        { ok: false, error: 'Rango de fechas inválido' },
        { status: 400 }
      );
    }

    const ventana = rentalWindow(pickupYmd, pickupTime, returnYmd, returnTime);
    if (!ventana) {
      return Response.json(
        { ok: false, error: 'La fecha y hora de devolución deben ser posteriores a las de entrega' },
        { status: 400 }
      );
    }

    let vehicle = await db.vehicle.findUnique({ where: { id: vehicleId } });
    if (!vehicle) {
      vehicle = await db.vehicle.findFirst({ where: { id: vehicleId } });
      if (!vehicle) {
        return Response.json({ ok: false, error: 'Vehículo no encontrado' }, { status: 404 });
      }
    }

    if (!vehicle.available) {
      return Response.json({
        ok: true,
        available: false,
        reason: 'El vehículo está inhabilitado temporalmente en la flota.',
      });
    }

    const unitsAvailable = vehicle.units || 1;

    const candidatas = await db.reservation.findMany({
      where: whereOcupantes(vehicle.id, pickupYmd, returnYmd),
      select: CAMPOS_OCUPANTE,
    });
    const activeReservationsCount = contarSolapes(candidatas, ventana);

    const isAvailable = activeReservationsCount < unitsAvailable;

    return Response.json({
      ok: true,
      available: isAvailable,
      activeReservationsCount,
      unitsTotal: unitsAvailable,
      reason: isAvailable
        ? 'Vehículo disponible para las fechas solicitadas'
        : 'El vehículo no está disponible para las fechas seleccionadas debido a reservas previas.',
    });
  } catch (err) {
    console.error('[check-availability error]:', err);
    return Response.json({ ok: false, error: 'Error interno al consultar disponibilidad' }, { status: 500 });
  }
};
