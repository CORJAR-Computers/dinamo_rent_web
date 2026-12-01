-- Cifrado en reposo de los datos personales (ver src/lib/server/pii.ts).
--
-- Los campos personales pasan a guardarse cifrados con AES-256-GCM, que usa un
-- IV aleatorio por valor: el mismo documento produce ciphertexts distintos, así
-- que ni la unicidad ni los filtros pueden apoyarse en esas columnas. En su
-- lugar se añaden índices ciegos (HMAC-SHA256 con una clave derivada aparte).
--
-- La unicidad de `customers.docNumber` se retira: se traslada a
-- `docNumberHash`. Las filas existentes quedan con el hash en NULL hasta que
-- corra la migración de datos (`POST /api/admin/pii/cifrar`); Postgres admite
-- varios NULL en un índice único, así que el despliegue no se bloquea.
--
-- Orden de despliegue:
--   1. `prisma migrate deploy` (este archivo).
--   2. Con sesión de administrador: `POST /api/admin/pii/cifrar` (repetible,
--      acepta `?dryRun=true` y va por lotes).

-- Clientes: documento y correo.
DROP INDEX "customers_docNumber_key";
DROP INDEX "customers_docNumber_idx";
DROP INDEX "customers_email_idx";
ALTER TABLE "customers" ADD COLUMN "docNumberHash" TEXT;
ALTER TABLE "customers" ADD COLUMN "emailHash" TEXT;
CREATE UNIQUE INDEX "customers_docNumberHash_key" ON "customers"("docNumberHash");
CREATE INDEX "customers_emailHash_idx" ON "customers"("emailHash");

-- Reservas: snapshot del conductor.
DROP INDEX "reservations_customerEmail_idx";
DROP INDEX "reservations_customerIdNumber_idx";
ALTER TABLE "reservations" ADD COLUMN "customerEmailHash" TEXT;
ALTER TABLE "reservations" ADD COLUMN "customerIdNumberHash" TEXT;
CREATE INDEX "reservations_customerEmailHash_idx" ON "reservations"("customerEmailHash");
CREATE INDEX "reservations_customerIdNumberHash_idx" ON "reservations"("customerIdNumberHash");
