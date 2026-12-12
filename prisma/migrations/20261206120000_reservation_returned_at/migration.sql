-- Devolución real reportada por el ERP (`POST /api/sync`, campo `returnedAt`).
--
-- La web guarda `pickupDate`/`returnDate` como medianoche UTC del día: sirven
-- para el calendario del alquiler, no para saber cuándo terminó de verdad. Esta
-- columna es un instante (hora incluida) y es el reloj de la purga de datos
-- personales: `returnedAt + margen` cuando existe, `returnDate + margen` cuando
-- todavía es nula.
--
-- Sin backfill: no hay dato histórico. Las reservas anteriores quedan en NULL y
-- la purga cae a `returnDate`, como hasta ahora.
--
-- `IF NOT EXISTS` mantiene la migración idempotente (también en bases creadas con
-- `prisma db push`), igual que el resto de migraciones de este repo.
ALTER TABLE "reservations" ADD COLUMN IF NOT EXISTS "returnedAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "reservations_returnedAt_idx" ON "reservations"("returnedAt");
