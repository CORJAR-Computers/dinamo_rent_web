-- Última ejecución de cada tarea programada (`/api/cron/*`).
--
-- Una fila por tarea (la clave es el nombre de la tarea). La escribe la propia
-- tarea al terminar, con `ok` y el mensaje de error si falló, y la lee
-- `GET /api/cron/vigilante` una vez al día para avisar por correo si una tarea
-- falló o lleva más de 26 horas sin correr.
--
-- Sin backfill: la tabla nace vacía. El vigilante verá «sin ejecución» hasta la
-- primera corrida de cada tarea, que es la verdad: antes de esta versión no
-- había registro.
--
-- `IF NOT EXISTS` mantiene la migración idempotente, igual que el resto de
-- migraciones de este repo.
CREATE TABLE IF NOT EXISTS "cron_ejecuciones" (
  "tarea" TEXT NOT NULL,
  "ultimaEn" TIMESTAMP(3) NOT NULL,
  "ok" BOOLEAN NOT NULL DEFAULT false,
  "error" TEXT,
  CONSTRAINT "cron_ejecuciones_pkey" PRIMARY KEY ("tarea")
);
