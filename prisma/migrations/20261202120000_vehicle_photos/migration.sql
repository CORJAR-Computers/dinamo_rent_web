-- Foto de la flota fuera de `vehicles.image`.
--
-- La foto se guardaba como data URL en una columna de texto: la home la repetía
-- en el HTML (SSR + hidratación) y cada visitante descargaba la imagen dentro del
-- documento, sin caché propia. Ahora los bytes viven en esta tabla y la columna
-- `vehicles.image` guarda la URL del endpoint `/api/vehicles/<id>/imagen?v=<hash>`,
-- que responde con ETag y `Cache-Control` inmutable.
--
-- `IF NOT EXISTS` mantiene la migración idempotente (también en bases creadas con
-- `prisma db push`), igual que el resto de migraciones de este repo.
CREATE TABLE IF NOT EXISTS "vehicle_photos" (
    "vehicleId" TEXT NOT NULL,
    "data" BYTEA NOT NULL,
    "contentType" TEXT NOT NULL DEFAULT 'image/webp',
    "hash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vehicle_photos_pkey" PRIMARY KEY ("vehicleId")
);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'vehicle_photos_vehicleId_fkey'
    ) THEN
        ALTER TABLE "vehicle_photos"
            ADD CONSTRAINT "vehicle_photos_vehicleId_fkey"
            FOREIGN KEY ("vehicleId") REFERENCES "vehicles"("id")
            ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;
