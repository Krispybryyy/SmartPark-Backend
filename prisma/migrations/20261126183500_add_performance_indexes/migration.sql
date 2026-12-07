-- np-- CreateIndex

-- Add composite index on (role, accountStatus) for user queries

CREATE INDEX IF NOT EXISTS "user_role_accountStatus_idx" ON "user"("role", "accountStatus");



-- CreateExtension

-- Enable pg_trgm extension for trigram-based text search (if not already enabled)

CREATE EXTENSION IF NOT EXISTS pg_trgm;



-- CreateIndex

-- Add GIN trigram index on plateNumber for fast case-insensitive ILIKE searches

CREATE INDEX IF NOT EXISTS "vehicle_plateNumber_trgm_idx" ON "vehicle" USING gin ("plateNumber" gin_trgm_ops);