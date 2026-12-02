-- CreateEnum
CREATE TYPE "OccupancySource" AS ENUM ('ACTUAL', 'SIMULATED');

-- CreateTable
CREATE TABLE "parking_occupancy_samples" (
    "id" TEXT NOT NULL,
    "timestamp" TIMESTAMPTZ(6) NOT NULL,
    "carOccupancy" INTEGER NOT NULL,
    "motorcycleOccupancy" INTEGER NOT NULL,
    "source" "OccupancySource" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "parking_occupancy_samples_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "parking_occupancy_samples_timestamp_idx" ON "parking_occupancy_samples"("timestamp");

-- CreateIndex
CREATE INDEX "parking_occupancy_samples_source_timestamp_idx" ON "parking_occupancy_samples"("source", "timestamp");

-- CreateIndex
CREATE UNIQUE INDEX "parking_occupancy_samples_timestamp_source_key" ON "parking_occupancy_samples"("timestamp", "source");
