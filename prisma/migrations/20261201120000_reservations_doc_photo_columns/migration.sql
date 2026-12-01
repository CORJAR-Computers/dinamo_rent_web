-- Las columnas de fotos se añadieron al esquema en `0368504` (captura y
-- compresión de documento y licencia) sin una migración que las creara: llegaron
-- a producción por otra vía. Como resultado, `prisma migrate deploy` sobre una
-- base vacía dejaba `reservations` sin ellas y cualquier `POST /api/reservations`
-- fallaba con `ColumnNotFound`.
--
-- `IF NOT EXISTS` mantiene la migración idempotente y segura donde las columnas
-- ya existen (producción), y en los entornos creados por `prisma db push`.
ALTER TABLE "reservations" ADD COLUMN IF NOT EXISTS "docPhotoUrl" TEXT;
ALTER TABLE "reservations" ADD COLUMN IF NOT EXISTS "licensePhotoUrl" TEXT;
