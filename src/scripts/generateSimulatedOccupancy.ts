import { db } from "../prisma/db.js";
import { OccupancySource } from "@prisma/client";

/**
 * SIMULATION CONFIGURATION
 * Centralized, maintainable profile for academic parking demand assumptions.
 * These are model assumptions for development and testing, NOT official QCU statistics.
 */
export interface SimulationConfig {
  daysToSimulate: number;
  startHour: number; // Manila hour, inclusive (06:00)
  endHour: number; // Manila hour, inclusive (21:00)
  variationRange: number; // +/- 8% (0.08)
  categoryRatio: {
    car: number; // 0.60
    motorcycle: number; // 0.40
  };
  // Base utilization percentage (0.0 to 1.0) on normal academic weekdays
  baseHourlyUtilization: Record<number, number>;
  // Weekday modifiers: 0 = Sun, 1 = Mon, 2 = Tue, 3 = Wed, 4 = Thu, 5 = Fri, 6 = Sat
  getDayModifier: (dayOfWeek: number, hour: number) => number;
}

export const DEFAULT_SIMULATION_CONFIG: SimulationConfig = {
  daysToSimulate: 60,
  startHour: 6,
  endHour: 21,
  variationRange: 0.08,
  categoryRatio: {
    car: 0.6,
    motorcycle: 0.4,
  },
  baseHourlyUtilization: {
    6: 0.22, // 06:00-07:00 (15-30%)
    7: 0.52, // 07:00-08:00 (45-75%)
    8: 0.72, // 08:00-09:00 (45-75%)
    9: 0.85, // 09:00-10:00 (78-94%)
    10: 0.91, // 10:00-11:00 (78-94%)
    11: 0.88, // 11:00-12:00 (78-94%)
    12: 0.71, // 12:00-13:00 (65-78%)
    13: 0.82, // 13:00-14:00 (75-92%)
    14: 0.89, // 14:00-15:00 (75-92%)
    15: 0.78, // 15:00-16:00 (75-92%)
    16: 0.68, // 16:00-17:00 (55-72%)
    17: 0.58, // 17:00-18:00 (55-72%)
    18: 0.42, // 18:00-19:00 (decline)
    19: 0.28, // 19:00-20:00 (decline)
    20: 0.18, // 20:00-21:00 (decline)
    21: 0.1, // 21:00 (decline toward 10%)
  },
  getDayModifier: (dayOfWeek: number, hour: number): number => {
    switch (dayOfWeek) {
      case 1: // Monday: Normal academic day
        return 1.0;
      case 2: // Tuesday: +5% adjustment
      case 3: // Wednesday: +5% adjustment
      case 4: // Thursday: +5% adjustment
        return 1.05;
      case 5: // Friday: Normal before 15:00, reduced by ~8% after 15:00
        return hour >= 15 ? 0.92 : 1.0;
      case 6: // Saturday: Moderate weekend program demand (~40% of normal weekday load)
        return hour >= 8 && hour <= 16 ? 0.45 : 0.25;
      case 0: // Sunday: Minimal demand (0% - 8% of capacity)
        return 0.05;
      default:
        return 1.0;
    }
  },
};

/**
 * FNV-1a 32-bit string hashing algorithm
 */
function hashString(str: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Mulberry32 deterministic 32-bit PRNG
 */
function mulberry32(seed: number): () => number {
  return function () {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Get deterministic variation in range [-range, +range] based on date, hour, category
 */
function getDeterministicVariation(
  dateStr: string,
  hour: number,
  category: "Car" | "Motorcycle",
  range: number
): number {
  const seedString = `${dateStr}:${hour}:${category}:qcu_smartpark_sim_seed_2026`;
  const seed = hashString(seedString);
  const prng = mulberry32(seed);
  const val = prng(); // [0.0, 1.0)
  return (val * 2 - 1) * range; // [-range, +range]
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
 * UTC Time = Manila Time - 8 hours.
 */
function createManilaHourlyUtcDate(year: number, month: number, day: number, hour: number): Date {
  const utcMillis = Date.UTC(year, month - 1, day, hour - 8, 0, 0, 0);
  return new Date(utcMillis);
}

/**
 * Get day of week (0 = Sunday, 1 = Monday, ..., 6 = Saturday) in Asia/Manila
 */
function getManilaDayOfWeek(utcDate: Date): number {
  const dayStr = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Manila",
    weekday: "short",
  }).format(utcDate);

  const days: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  return days[dayStr] ?? 0;
}

/**
 * Main generator function
 */
export async function runSimulation(options: {
  apply?: boolean;
  rollback?: boolean;
  confirmRollback?: boolean;
  config?: SimulationConfig;
}) {
  const applyChanges = !!options.apply;
  const isRollback = !!options.rollback;
  const config = options.config || DEFAULT_SIMULATION_CONFIG;

  console.log("===============================================================");
  console.log(" SMARTPARK — SIMULATED ACADEMIC OCCUPANCY GENERATOR");
  console.log(
    ` Mode: ${
      isRollback
        ? "ROLLBACK (DELETE SIMULATED RECORDS)"
        : applyChanges
        ? "APPLY (WRITING TO DATABASE)"
        : "DRY-RUN (PREVIEW ONLY)"
    }`
  );
  console.log(" Campus Scope: San Bartolome Only");
  console.log(" Model Type: Simulated Academic Assumptions (Non-Transactional)");
  console.log("===============================================================\n");

  // Environment Protection Safeguard
  if (process.env.NODE_ENV === "production" && !process.env.FORCE_SIMULATION_IN_PRODUCTION) {
    console.error(
      "❌ [SAFETY REJECTION] Simulation data generation or rollback is strictly refused in PRODUCTION."
    );
    throw new Error("Production simulation blocked by safety guardrail.");
  }

  // Handle Rollback
  if (isRollback) {
    if (!options.confirmRollback) {
      console.warn(
        "⚠️  [ROLLBACK ABORTED] Rollback requested without explicit confirmation flag (--confirm)."
      );
      console.warn("To safely remove all simulated records, execute:");
      console.warn("npm run simulate:occupancy -- --rollback --confirm\n");
      return;
    }

    console.log("Executing guarded rollback of SIMULATED records...");
    const deleteResult = await db.parkingOccupancySample.deleteMany({
      where: { source: OccupancySource.SIMULATED },
    });
    console.log(`✓ Deleted ${deleteResult.count} SIMULATED records.`);
    const actualRemaining = await db.parkingOccupancySample.count({
      where: { source: OccupancySource.ACTUAL },
    });
    console.log(`✓ Preserved ${actualRemaining} ACTUAL records completely intact.\n`);
    return;
  }

  // 1. Fetch dynamic capacities from ParkingSetting
  const setting = await db.parkingSetting.findFirst();
  if (!setting) {
    throw new Error("Cannot run simulation: ParkingSetting record not found in database.");
  }

  const { carCapacity, motorcycleCapacity } = setting;
  const totalCapacity = carCapacity + motorcycleCapacity;

  console.log("--- 1. CAPACITY & ENVIRONMENT CONFIGURATION ---");
  console.log(`Configured Car Capacity:         ${carCapacity}`);
  console.log(`Configured Motorcycle Capacity:  ${motorcycleCapacity}`);
  console.log(`Total Configured Capacity:       ${totalCapacity}`);
  console.log(`Simulated Period:                ${config.daysToSimulate} completed calendar days`);
  console.log(`Daily Schedule:                  ${String(config.startHour).padStart(2, "0")}:00 to ${String(config.endHour).padStart(2, "0")}:00 Manila time (inclusive)`);
  console.log(`Deterministic Variation:        ±${Math.round(config.variationRange * 100)}% (Seeded PRNG)`);
  console.log(`Category Target Distribution:    Cars ${Math.round(config.categoryRatio.car * 100)}%, Motorcycles ${Math.round(config.categoryRatio.motorcycle * 100)}%\n`);

  // 2. Compute calendar date range (60 completed calendar days before current Manila date)
  const nowUtc = new Date();
  const currentManilaDateStr = getManilaDateString(nowUtc);
  const nowParts = currentManilaDateStr.split("-");
  const nowY = parseInt(nowParts[0] || "2026", 10);
  const nowM = parseInt(nowParts[1] || "12", 10);
  const nowD = parseInt(nowParts[2] || "1", 10);

  // End date is 1 day before current Manila date
  // Start date is config.daysToSimulate days before current Manila date
  const calendarDatesToSimulate: string[] = [];

  for (let offset = config.daysToSimulate; offset >= 1; offset--) {
    // Construct UTC date at 12:00:00 to avoid any boundary shifts when subtracting days
    const d = new Date(Date.UTC(nowY, nowM - 1, nowD - offset, 12, 0, 0, 0));
    const dateStr = d.toISOString().split("T")[0]!;
    calendarDatesToSimulate.push(dateStr);
  }

  const startDateStr = calendarDatesToSimulate[0] || "";
  const endDateStr = calendarDatesToSimulate[calendarDatesToSimulate.length - 1] || "";

  console.log("--- 2. SIMULATION TIMELINE ---");
  console.log(`Current Manila Date:             ${currentManilaDateStr} (EXCLUDED)`);
  console.log(`Simulation Start Date:           ${startDateStr}`);
  console.log(`Simulation End Date:             ${endDateStr}`);
  console.log(`Total Calendar Days to Process:  ${calendarDatesToSimulate.length}`);
  const hoursPerDay = config.endHour - config.startHour + 1;
  const expectedTotalSamples = calendarDatesToSimulate.length * hoursPerDay;
  console.log(`Hourly Samples Per Day:          ${hoursPerDay}`);
  console.log(`Expected Total Samples:          ${expectedTotalSamples}\n`);

  // 3. Generate hourly samples
  interface SimulatedSample {
    timestamp: Date;
    carOccupancy: number;
    motorcycleOccupancy: number;
    source: OccupancySource;
  }

  const generatedSamples: SimulatedSample[] = [];
  const weekdaySampleCounts: Record<number, number> = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };

  let minCars = carCapacity;
  let maxCars = 0;
  let minMotorcycles = motorcycleCapacity;
  let maxMotorcycles = 0;
  let minTotal = totalCapacity;
  let maxTotal = 0;

  for (const dateStr of calendarDatesToSimulate) {
    const dParts = dateStr.split("-");
    const y = parseInt(dParts[0] || "2026", 10);
    const m = parseInt(dParts[1] || "1", 10);
    const d = parseInt(dParts[2] || "1", 10);

    for (let h = config.startHour; h <= config.endHour; h++) {
      const utcTimestamp = createManilaHourlyUtcDate(y, m, d, h);
      const dayOfWeek = getManilaDayOfWeek(utcTimestamp);
      weekdaySampleCounts[dayOfWeek] = (weekdaySampleCounts[dayOfWeek] || 0) + 1;

      // 1. Get base utilization for this hour
      const baseUtil = config.baseHourlyUtilization[h] ?? 0.5;

      // 2. Apply day of week modifier
      const dayModifier = config.getDayModifier(dayOfWeek, h);

      // 3. Apply category-specific deterministic variation
      const carVariation = getDeterministicVariation(dateStr, h, "Car", config.variationRange);
      const motorVariation = getDeterministicVariation(
        dateStr,
        h,
        "Motorcycle",
        config.variationRange
      );

      // Total target occupancy given campus total capacity and base utilization
      const targetTotalOccupancy = totalCapacity * baseUtil * dayModifier;

      // Motorcycle peak lead nuance: motorcycles slightly higher earlier in the morning
      const morningMotorLead = h >= 7 && h <= 8 ? 0.04 : 0.0;
      const effectiveCarRatio = Math.max(0.1, config.categoryRatio.car - morningMotorLead);
      const effectiveMotorRatio = Math.min(0.9, config.categoryRatio.motorcycle + morningMotorLead);

      // Target occupancy per category with deterministic seeded variation (±8%)
      const targetCarCount = targetTotalOccupancy * effectiveCarRatio * (1 + carVariation);
      const targetMotorCount = targetTotalOccupancy * effectiveMotorRatio * (1 + motorVariation);

      // Round and strictly clamp within valid capacity limits (0 to configured category capacity)
      let carCount = Math.max(0, Math.min(carCapacity, Math.round(targetCarCount)));
      let motorCount = Math.max(0, Math.min(motorcycleCapacity, Math.round(targetMotorCount)));

      // Update statistics
      if (carCount < minCars) minCars = carCount;
      if (carCount > maxCars) maxCars = carCount;
      if (motorCount < minMotorcycles) minMotorcycles = motorCount;
      if (motorCount > maxMotorcycles) maxMotorcycles = motorCount;
      const total = carCount + motorCount;
      if (total < minTotal) minTotal = total;
      if (total > maxTotal) maxTotal = total;

      generatedSamples.push({
        timestamp: utcTimestamp,
        carOccupancy: carCount,
        motorcycleOccupancy: motorCount,
        source: OccupancySource.SIMULATED,
      });
    }
  }

  // 4. Query existing samples to maintain idempotency
  const existingSimulated = await db.parkingOccupancySample.findMany({
    where: { source: OccupancySource.SIMULATED },
    select: { timestamp: true },
  });

  const existingTimestampSet = new Set<number>(
    existingSimulated.map((s) => s.timestamp.getTime())
  );

  const samplesToInsert = generatedSamples.filter(
    (s) => !existingTimestampSet.has(s.timestamp.getTime())
  );
  const skippedCount = generatedSamples.length - samplesToInsert.length;

  const actualSamplesCount = await db.parkingOccupancySample.count({
    where: { source: OccupancySource.ACTUAL },
  });

  console.log("--- 3. GENERATION METRICS & SPREAD ---");
  console.log(`Generated SIMULATED candidates:     ${generatedSamples.length}`);
  console.log(`Existing SIMULATED samples skipped: ${skippedCount}`);
  console.log(`New SIMULATED samples to insert:    ${samplesToInsert.length}`);
  console.log(`Existing ACTUAL samples preserved:  ${actualSamplesCount}`);
  console.log(
    `Car Occupancy range:                ${minCars} to ${maxCars} (Max capacity: ${carCapacity})`
  );
  console.log(
    `Motorcycle Occupancy range:         ${minMotorcycles} to ${maxMotorcycles} (Max capacity: ${motorcycleCapacity})`
  );
  const minUtilPct = totalCapacity > 0 ? ((minTotal / totalCapacity) * 100).toFixed(1) : "0.0";
  const maxUtilPct = totalCapacity > 0 ? ((maxTotal / totalCapacity) * 100).toFixed(1) : "0.0";
  console.log(
    `Total Occupancy range:              ${minTotal} to ${maxTotal} (${minUtilPct}% to ${maxUtilPct}% of ${totalCapacity})`
  );

  const dayNames = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  console.log("\nSamples per Weekday:");
  for (let d = 0; d <= 6; d++) {
    console.log(`  - ${dayNames[d]}: ${weekdaySampleCounts[d]} samples`);
  }
  console.log();

  // Preview table
  console.log("--- 4. SAMPLE PREVIEW (FIRST 10 AND LAST 5 SAMPLES) ---");
  const previewData = [
    ...generatedSamples.slice(0, 10),
    ...generatedSamples.slice(-5),
  ].map((s) => {
    const manilaTimeStr = new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Manila",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(s.timestamp);

    const total = s.carOccupancy + s.motorcycleOccupancy;
    const utilPct = totalCapacity > 0 ? ((total / totalCapacity) * 100).toFixed(1) + "%" : "0%";

    return {
      manilaTime: manilaTimeStr,
      utcTimestamp: s.timestamp.toISOString(),
      cars: `${s.carOccupancy}/${carCapacity}`,
      motorcycles: `${s.motorcycleOccupancy}/${motorcycleCapacity}`,
      totalOccupied: `${total}/${totalCapacity}`,
      utilization: utilPct,
      source: s.source,
    };
  });
  console.table(previewData);

  // 5. Database commit (if apply enabled)
  if (applyChanges) {
    if (samplesToInsert.length === 0) {
      console.log("\n✓ All simulated samples already exist in database. Zero duplicates inserted.");
    } else {
      console.log(
        `\nInserting ${samplesToInsert.length} SIMULATED samples into parking_occupancy_samples in batches...`
      );

      // Insert in chunks of 500 for high performance and low memory
      const chunkSize = 500;
      let totalInserted = 0;
      for (let i = 0; i < samplesToInsert.length; i += chunkSize) {
        const chunk = samplesToInsert.slice(i, i + chunkSize);
        const result = await db.parkingOccupancySample.createMany({
          data: chunk,
          skipDuplicates: true,
        });
        totalInserted += result.count;
      }

      console.log(
        `✓ Successfully committed ${totalInserted} SIMULATED samples to database.`
      );
    }
  } else {
    console.log("\n===============================================================");
    console.log(" [DRY-RUN MODE COMPLETE]");
    console.log(" No database modifications were made.");
    console.log(" To write these samples to the database, re-run with: --apply");
    console.log("===============================================================");
  }

  return {
    startDateStr,
    endDateStr,
    daysProcessed: calendarDatesToSimulate.length,
    expectedTotalSamples,
    carCapacity,
    motorcycleCapacity,
    totalCapacity,
    generatedSamplesCount: generatedSamples.length,
    skippedCount,
    samplesToInsertCount: samplesToInsert.length,
    actualSamplesPreserved: actualSamplesCount,
    minCars,
    maxCars,
    minMotorcycles,
    maxMotorcycles,
    minTotal,
    maxTotal,
    applied: applyChanges,
  };
}

// Direct execution guard
const isDirectRun =
  process.argv[1]?.endsWith("generateSimulatedOccupancy.ts") ||
  process.argv[1]?.endsWith("generateSimulatedOccupancy.js");

if (isDirectRun) {
  const applyArg = process.argv.includes("--apply");
  const rollbackArg = process.argv.includes("--rollback");
  const confirmArg = process.argv.includes("--confirm");

  runSimulation({
    apply: applyArg,
    rollback: rollbackArg,
    confirmRollback: confirmArg,
  })
    .catch((err) => {
      console.error("[Simulation Generator Error]", err);
      process.exit(1);
    })
    .finally(async () => {
      await db.$disconnect();
    });
}
