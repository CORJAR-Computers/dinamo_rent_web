-- Fase A de la sincronización Web ↔ ERP: cursor de eventos.
--
-- `syncRevision` es un número global y monotónico (secuencia de PostgreSQL, no
-- un contador por fila) para que el mostrador pueda preguntar "¿qué hay nuevo
-- desde N?" sin perder eventos cuando dos reservas cambian en el mismo instante.
--
-- Las filas existentes reciben una revisión propia al crear la columna: el ERP,
-- con el cursor en 0, obtiene una pasada completa de referencia y después solo
-- los cambios.
CREATE SEQUENCE IF NOT EXISTS "reservation_sync_revision_seq" AS INTEGER START WITH 1;

ALTER TABLE "reservations"
  ADD COLUMN "syncRevision" INTEGER NOT NULL
  DEFAULT nextval('reservation_sync_revision_seq');

CREATE INDEX "reservations_syncRevision_idx" ON "reservations"("syncRevision");
