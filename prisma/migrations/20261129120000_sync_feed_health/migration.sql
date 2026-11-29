-- Salud del feed de sincronización (Fase A).
--
-- Los fallos de `GET /api/sync/events` se registran en `SyncLog` con una entidad
-- propia: reutilizar RESERVATION o PAYMENT ensuciaría los contadores de esas
-- entidades y haría que un feed roto pareciera un problema de un pago.
ALTER TYPE "SyncEntity" ADD VALUE IF NOT EXISTS 'SYSTEM';
