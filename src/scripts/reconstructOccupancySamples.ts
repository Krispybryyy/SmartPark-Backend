import { db } from "../prisma/db.js";
import { OccupancySource } from "@prisma/client";

interface ManilaDateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
}

/**
 * Extract date parts in Asia/Manila (UTC+8) timezone
 */
function getManilaParts(date: Date): ManilaDateParts {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    hour12: false,
  });

  const parts = formatter.formatToParts(date);
  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;

  for (const part of parts) {
    if (part.type === "year") year = parseInt(part.value, 10);
    if (part.type === "month") month = parseInt(part.value, 10);
    if (part.type === "day") day = parseInt(part.value, 10);
    if (part.type === "hour") hour = parseInt(part.value, 10) % 24;
  }

  return { year, month, day, hour };
}

/**
 * Format a Date as YYYY-MM-DD in Asia/Manila
 */
function getManilaDateString(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

/**
 * Construct an exact top-of-the-hour UTC Date for a given Asia/Manila date and hour.
 * Since Asia/Manila has a constant UTC+8 offset (no DST):
 * UTC Time = Manila Time - 8 hours.
 */
function createManilaHourlyUtcDate(year: number, month: number, day: number, hour: number): Date {
  const utcMillis = Date.UTC(year, month - 1, day, hour - 8, 0, 0, 0);
  return new Date(utcMillis);
}

/**
 * Main reconstruction function
 */
export async function runReconstruction(applyChanges: boolean = false) {
  console.log("===============================================================");
  console.log(" SMARTPARK — ACTUAL HISTORICAL OCCUPANCY RECONSTRUCTION");
  console.log(` Mode: ${applyChanges ? "APPLY (WRITING TO DATABASE)" : "DRY-RUN (PREVIEW ONLY)"}`);
  console.log(" Campus Scope: San Bartolome Only");
  console.log("===============================================================\n");

  const now = new Date();
  const nowManilaStr = getManilaDateString(now);

  // 1. Fetch all ParkingLog records with vehicle relation
  const logs = await db.parkingLog.findMany({
    include: { vehicle: true },
    orderBy: { entryTime: "asc" },
  });

  const totalLogs = logs.length;
  let completedCount = 0;
  let openCount = 0;
  const invalidOrUnsupportedRecords: Array<{ logId: number; reason: string }> = [];

  for (const log of logs) {
    if (log.exitTime) {
      completedCount++;
    } else {
      openCount++;
    }

    if (!log.vehicle) {
      invalidOrUnsupportedRecords.push({ logId: log.id, reason: "Missing vehicle relation" });
    } else if (log.vehicle.type !== "Car" && log.vehicle.type !== "Motorcycle") {
      invalidOrUnsupportedRecords.push({
        logId: log.id,
        reason: `Unsupported vehicle type: '${log.vehicle.type}'`,
      });
    }
  }

  const firstLog = logs[0];
  if (!firstLog) {
    console.log("No ParkingLog records found. Nothing to reconstruct.");
    return;
  }

  const earliestLog = firstLog.entryTime;
  let latestLog = firstLog.entryTime;
  for (const log of logs) {
    if (log.entryTime > latestLog) latestLog = log.entryTime;
    if (log.exitTime && log.exitTime > latestLog) latestLog = log.exitTime;
  }

  console.log("--- 1. DATABASE LOG INSPECTION ---");
  console.log(`Total ParkingLog records inspected: ${totalLogs}`);
  console.log(`  - Completed sessions:             ${completedCount}`);
  console.log(`  - Open sessions:                  ${openCount}`);
  console.log(`  - Invalid/Unsupported records:    ${invalidOrUnsupportedRecords.length}`);
  if (invalidOrUnsupportedRecords.length > 0) {
    console.table(invalidOrUnsupportedRecords);
  }
  console.log(`Earliest relevant activity:        ${earliestLog.toISOString()} (${getManilaDateString(earliestLog)} Manila)`);
  console.log(`Latest relevant activity:          ${latestLog.toISOString()} (${getManilaDateString(latestLog)} Manila)\n`);

  // 2. Identify active dates in Asia/Manila
  const activeDateSet = new Set<string>();
  for (const log of logs) {
    activeDateSet.add(getManilaDateString(log.entryTime));
    if (log.exitTime) {
      activeDateSet.add(getManilaDateString(log.exitTime));
    }
  }

  const sortedActiveDates = Array.from(activeDateSet).sort();
  console.log(`Identified ${sortedActiveDates.length} calendar dates with parking activity in Asia/Manila:`, sortedActiveDates);

  // 3. Build hourly sample timestamps for each active date
  const timestampsToEvaluate: Date[] = [];

  for (const dateStr of sortedActiveDates) {
    const parts = dateStr.split("-");
    const year = parseInt(parts[0] || "2026", 10);
    const month = parseInt(parts[1] || "1", 10);
    const day = parseInt(parts[2] || "1", 10);

    // Determine start hour:
    // Check if any completed session from an earlier date was already active at midnight of this date
    const midnightT = createManilaHourlyUtcDate(year, month, day, 0);
    const hasActiveSessionAtMidnight = logs.some((l) => {
      if (!l.exitTime) return false;
      const entry = new Date(l.entryTime);
      const exit = new Date(l.exitTime);
      return entry <= midnightT && exit > midnightT;
    });

    let startHour = 0;
    if (!hasActiveSessionAtMidnight) {
      // Find the earliest entry hour on this specific calendar date
      let minHourOnDate = 23;
      for (const log of logs) {
        if (getManilaDateString(log.entryTime) === dateStr) {
          const parts = getManilaParts(log.entryTime);
          if (parts.hour < minHourOnDate) {
            minHourOnDate = parts.hour;
          }
        }
      }
      startHour = minHourOnDate;
    }

    // End hour: 23 (or current hour if the active date is today)
    let endHour = 23;
    if (dateStr === nowManilaStr) {
      const nowParts = getManilaParts(now);
      endHour = Math.min(23, nowParts.hour);
    }

    for (let h = startHour; h <= endHour; h++) {
      const targetT = createManilaHourlyUtcDate(year, month, day, h);
      // Strictly avoid future timestamps
      if (targetT <= now) {
        timestampsToEvaluate.push(targetT);
      }
    }
  }

  console.log(`\n--- 2. HOURLY EVALUATION ---`);
  console.log(`Total hourly timestamps evaluated: ${timestampsToEvaluate.length}`);

  // 4. Compute occupancy for each target timestamp
  interface SampleToInsert {
    timestamp: Date;
    carOccupancy: number;
    motorcycleOccupancy: number;
    source: OccupancySource;
  }

  const generatedSamples: SampleToInsert[] = [];
  let openSessionsExcludedByRule = 0;

  for (const T of timestampsToEvaluate) {
    const targetManilaDate = getManilaDateString(T);
    const vehiclesCountedAtThisTimestamp = new Set<number>();
    let carOccupancy = 0;
    let motorcycleOccupancy = 0;

    for (const log of logs) {
      if (!log.vehicle) continue;
      const vType = log.vehicle.type;
      if (vType !== "Car" && vType !== "Motorcycle") continue;

      const entry = new Date(log.entryTime);

      if (log.exitTime) {
        // Completed session rule:
        // entryTime <= T AND exitTime > T
        // (exit exactly at T means vehicle already exited)
        const exit = new Date(log.exitTime);
        if (entry <= T && exit > T) {
          if (!vehiclesCountedAtThisTimestamp.has(log.vehicleId)) {
            vehiclesCountedAtThisTimestamp.add(log.vehicleId);
            if (vType === "Car") carOccupancy++;
            else if (vType === "Motorcycle") motorcycleOccupancy++;
          }
        }
      } else {
        // Open session safety rules:
        // 1. entryTime <= T
        // 2. T <= now
        // 3. Same calendar date in Asia/Manila as entry timestamp
        // 4. Within 16 hours after entry timestamp
        const entryManilaDate = getManilaDateString(entry);
        const elapsedHours = (T.getTime() - entry.getTime()) / (1000 * 60 * 60);

        if (entry <= T) {
          if (entryManilaDate === targetManilaDate && elapsedHours <= 16 && T <= now) {
            if (!vehiclesCountedAtThisTimestamp.has(log.vehicleId)) {
              vehiclesCountedAtThisTimestamp.add(log.vehicleId);
              if (vType === "Car") carOccupancy++;
              else if (vType === "Motorcycle") motorcycleOccupancy++;
            }
          } else {
            // Evaluated at a timestamp outside the permitted window
            openSessionsExcludedByRule++;
          }
        }
      }
    }

    generatedSamples.push({
      timestamp: T,
      carOccupancy,
      motorcycleOccupancy,
      source: OccupancySource.ACTUAL,
    });
  }

  // 5. Query existing ACTUAL records to ensure idempotency
  const existingActualSamples = await db.parkingOccupancySample.findMany({
    where: { source: OccupancySource.ACTUAL },
    select: { timestamp: true },
  });

  const existingTimestampSet = new Set<number>(
    existingActualSamples.map((s) => s.timestamp.getTime())
  );

  const samplesToInsert = generatedSamples.filter(
    (s) => !existingTimestampSet.has(s.timestamp.getTime())
  );
  const skippedExistingCount = generatedSamples.length - samplesToInsert.length;

  console.log(`Generated sample candidates:        ${generatedSamples.length}`);
  console.log(`Existing ACTUAL samples skipped:    ${skippedExistingCount}`);
  console.log(`New ACTUAL samples to insert:       ${samplesToInsert.length}`);
  console.log(`Open-session instances excluded:    ${openSessionsExcludedByRule} (due to date boundary or 16h limit)\n`);

  // Preview table
  console.log("--- 3. SAMPLE PREVIEW (FIRST 15 ENTRIES) ---");
  const previewData = generatedSamples.slice(0, 15).map((s) => ({
    manilaTime: new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Manila",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(s.timestamp),
    utcTimestamp: s.timestamp.toISOString(),
    cars: s.carOccupancy,
    motorcycles: s.motorcycleOccupancy,
    total: s.carOccupancy + s.motorcycleOccupancy,
    source: s.source,
  }));
  console.table(previewData);

  if (generatedSamples.length > 15) {
    console.log(`... and ${generatedSamples.length - 15} more hourly samples.\n`);
  }

  // 6. Database operation
  if (applyChanges) {
    if (samplesToInsert.length === 0) {
      console.log("✓ No new samples to insert. Database is already up to date.");
    } else {
      console.log(`Inserting ${samplesToInsert.length} samples into parking_occupancy_samples...`);
      const insertResult = await db.parkingOccupancySample.createMany({
        data: samplesToInsert,
        skipDuplicates: true,
      });
      console.log(`✓ Successfully inserted ${insertResult.count} ACTUAL samples into database.`);
    }
  } else {
    console.log("===============================================================");
    console.log(" [DRY-RUN MODE COMPLETE]");
    console.log(" No database modifications were made.");
    console.log(" To write these samples to the database, re-run with: --apply");
    console.log("===============================================================");
  }

  return {
    totalLogs,
    completedCount,
    openCount,
    invalidOrUnsupportedRecordsCount: invalidOrUnsupportedRecords.length,
    timestampsEvaluated: timestampsToEvaluate.length,
    generatedSamplesCount: generatedSamples.length,
    skippedExistingCount,
    samplesToInsertCount: samplesToInsert.length,
    applied: applyChanges,
  };
}

// Direct execution guard
const isDirectRun =
  process.argv[1]?.endsWith("reconstructOccupancySamples.ts") ||
  process.argv[1]?.endsWith("reconstructOccupancySamples.js");

if (isDirectRun) {
  const applyArg = process.argv.includes("--apply");
  runReconstruction(applyArg)
    .catch((err) => {
      console.error("[Reconstruction Error]", err);
      process.exit(1);
    })
    .finally(async () => {
      await db.$disconnect();
    });
}
