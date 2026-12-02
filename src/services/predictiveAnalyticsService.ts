import { db } from "../prisma/db.js";
import { OccupancySource } from "@prisma/client";
import {
  validateIsoTimestampComponents,
  ISO_8601_INSTANT_REGEX,
} from "../validations/predictionValidation.js";

export type VehicleCategoryFilter = "ALL" | "CAR" | "MOTORCYCLE";
export type DemandLevel = "LOW" | "MODERATE" | "HIGH" | "CRITICAL";
export type ReliabilityLevel = "LOW" | "MODERATE" | "HIGH";

export class PredictionError extends Error {
  statusCode: number;
  constructor(message: string, statusCode: number = 400) {
    super(message);
    this.name = "PredictionError";
    this.statusCode = statusCode;
  }
}

export interface PredictionEngineConfig {
  priorWeight: number; // Cross-source blending prior weight (default: 5)
  recencyDecayRate: number; // Daily recency decay factor (default: 0.01)
  maxHorizonMonths: number; // Maximum horizon in calendar months (default: 1)
}

export const DEFAULT_PREDICTION_CONFIG: PredictionEngineConfig = {
  priorWeight: 5,
  recencyDecayRate: 0.01,
  maxHorizonMonths: 1,
};

export interface PredictionResult {
  targetTimestamp: string; // ISO 8601 UTC
  timezone: "Asia/Manila";
  requestedTime: string; // e.g. "2026-12-05 14:35"
  predictionBucket: string; // e.g. "2026-12-05 14:00"
  dayOfWeek: string; // e.g. "Saturday"
  dayOfWeekIndex: number; // 0 = Sunday, 1 = Monday, ..., 6 = Saturday
  hourOfDay: number; // 0 - 23 (Asia/Manila)
  vehicleCategoryFilter: VehicleCategoryFilter;

  // Scoped category properties matching the requested filter
  scoped: {
    category: VehicleCategoryFilter;
    capacity: number;
    predictedOccupancy: number;
    predictedAvailable: number;
    utilization: number;
    demandLevel: DemandLevel;
  };

  capacities: {
    car: number;
    motorcycle: number;
    total: number;
  };

  predictedOccupancy: {
    car: number;
    motorcycle: number;
    total: number;
  };

  predictedAvailable: {
    car: number;
    motorcycle: number;
    total: number;
  };

  utilization: {
    car: number;
    motorcycle: number;
    total: number;
  };

  demandLevel: DemandLevel;

  reliability: {
    level: ReliabilityLevel;
    explanations: string[];
  };

  dataSources: {
    actual: {
      sampleCount: number;
      distinctDates: number;
      contribution: number; // e.g. 0.28 (28%)
      weightedMeanCars: number | null;
      weightedMeanMotorcycles: number | null;
    };
    simulated: {
      sampleCount: number;
      distinctDates: number;
      contribution: number; // e.g. 0.72 (72%)
      weightedMeanCars: number | null;
      weightedMeanMotorcycles: number | null;
    };
  };

  dataQuality: {
    simulatedCarCapacityCappedSamples: number;
    totalSimulatedSamplesEvaluated: number;
    warnings: string[];
  };

  comparisons: {
    actualMean: { car: number; motorcycle: number; total: number } | null;
    simulatedMean: { car: number; motorcycle: number; total: number } | null;
    historicalComparisonAvailable: boolean;
  };

  limitations: string[];
}

/**
 * Timezone helpers for Asia/Manila (UTC+8)
 */
export function getManilaDateParts(date: Date) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    weekday: "long",
    hour12: false,
  });

  const parts = formatter.formatToParts(date);
  let year = 2026;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let dayOfWeek = "Monday";

  for (const part of parts) {
    if (part.type === "year") year = parseInt(part.value, 10);
    if (part.type === "month") month = parseInt(part.value, 10);
    if (part.type === "day") day = parseInt(part.value, 10);
    if (part.type === "hour") hour = parseInt(part.value, 10) % 24;
    if (part.type === "minute") minute = parseInt(part.value, 10);
    if (part.type === "weekday") dayOfWeek = part.value;
  }

  // Determine weekday index (0 = Sunday, 1 = Monday, ..., 6 = Saturday)
  const weekdayMap: Record<string, number> = {
    Sunday: 0,
    Monday: 1,
    Tuesday: 2,
    Wednesday: 3,
    Thursday: 4,
    Friday: 5,
    Saturday: 6,
  };
  const dayOfWeekIndex = weekdayMap[dayOfWeek] ?? 1;

  return { year, month, day, hour, minute, dayOfWeek, dayOfWeekIndex };
}

/**
 * Add calendar months in Asia/Manila with month-end and leap-year clamping
 */
export function addManilaCalendarMonths(date: Date, monthsToAdd: number, endOfDay: boolean = false): Date {
  const parts = getManilaDateParts(date);
  let targetYear = parts.year;
  let targetMonth = parts.month + monthsToAdd;

  while (targetMonth > 12) {
    targetYear += 1;
    targetMonth -= 12;
  }
  while (targetMonth < 1) {
    targetYear -= 1;
    targetMonth += 12;
  }

  // Days in target month (day 0 of month+1 gives last day of month in UTC)
  const daysInTargetMonth = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate();
  const targetDay = Math.min(parts.day, daysInTargetMonth);

  const targetHour = endOfDay ? 23 : parts.hour;
  const targetMinute = endOfDay ? 59 : parts.minute;
  const targetSecond = endOfDay ? 59 : 0;
  const targetMs = endOfDay ? 999 : 0;

  // Return UTC Date for target Manila datetime
  const utcMillis = Date.UTC(targetYear, targetMonth - 1, targetDay, targetHour - 8, targetMinute, targetSecond, targetMs);
  return new Date(utcMillis);
}

/**
 * Floor a Date to top of the hour in Asia/Manila
 */
export function floorToManilaHour(date: Date): { bucketDate: Date; bucketString: string; requestedString: string } {
  const parts = getManilaDateParts(date);
  const utcMillis = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour - 8, 0, 0, 0);
  const bucketDate = new Date(utcMillis);

  const pad = (n: number) => String(n).padStart(2, "0");
  const requestedString = `${parts.year}-${pad(parts.month)}-${pad(parts.day)} ${pad(parts.hour)}:${pad(parts.minute)}`;
  const bucketString = `${parts.year}-${pad(parts.month)}-${pad(parts.day)} ${pad(parts.hour)}:00`;

  return { bucketDate, bucketString, requestedString };
}

/**
 * Classify utilization percentage into demand level
 */
export function classifyDemand(utilizationPercentage: number): DemandLevel {
  if (utilizationPercentage < 40) return "LOW";
  if (utilizationPercentage < 70) return "MODERATE";
  if (utilizationPercentage < 90) return "HIGH";
  return "CRITICAL";
}

/**
 * Compute recency-weighted mean, distinct dates, and variance for a list of samples
 */
function analyzeSampleSet(
  samples: Array<{ timestamp: Date; carOccupancy: number; motorcycleOccupancy: number }>,
  referenceTime: Date,
  decayRate: number
) {
  if (samples.length === 0) {
    return {
      count: 0,
      distinctDates: 0,
      weightedMeanCars: null,
      weightedMeanMotorcycles: null,
      stdDevCars: 0,
      stdDevMotorcycles: 0,
    };
  }

  const distinctDateSet = new Set<string>();
  let totalWeight = 0;
  let weightedCarSum = 0;
  let weightedMotorSum = 0;

  const weights: number[] = [];

  for (const s of samples) {
    const sDate = new Date(s.timestamp);
    const dateStr = sDate.toISOString().split("T")[0]!;
    distinctDateSet.add(dateStr);

    const ageDays = Math.max(0, (referenceTime.getTime() - sDate.getTime()) / (1000 * 86400));
    const w = 1 / (1 + decayRate * ageDays);
    weights.push(w);
    totalWeight += w;
    weightedCarSum += s.carOccupancy * w;
    weightedMotorSum += s.motorcycleOccupancy * w;
  }

  const weightedMeanCars = totalWeight > 0 ? weightedCarSum / totalWeight : 0;
  const weightedMeanMotorcycles = totalWeight > 0 ? weightedMotorSum / totalWeight : 0;

  // Calculate weighted variance
  let carVarSum = 0;
  let motorVarSum = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i]!;
    const w = weights[i]!;
    carVarSum += w * Math.pow(s.carOccupancy - weightedMeanCars, 2);
    motorVarSum += w * Math.pow(s.motorcycleOccupancy - weightedMeanMotorcycles, 2);
  }

  const stdDevCars = totalWeight > 0 ? Math.sqrt(carVarSum / totalWeight) : 0;
  const stdDevMotorcycles = totalWeight > 0 ? Math.sqrt(motorVarSum / totalWeight) : 0;

  return {
    count: samples.length,
    distinctDates: distinctDateSet.size,
    weightedMeanCars,
    weightedMeanMotorcycles,
    stdDevCars,
    stdDevMotorcycles,
  };
}

export { ISO_8601_INSTANT_REGEX };

/**
 * CENTRAL PREDICTION ENGINE
 * Predicts parking occupancy for a future date and time at QCU San Bartolome Campus
 */
export async function predictOccupancy(
  targetDateTime: Date | string,
  vehicleType: VehicleCategoryFilter = "ALL",
  config: PredictionEngineConfig = DEFAULT_PREDICTION_CONFIG
): Promise<PredictionResult> {
  let targetDate: Date;

  if (typeof targetDateTime === "string") {
    const trimmed = targetDateTime
      .trim()
      .replace(/(T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)\s(\d{2}:\d{2})$/, "$1+$2");

    const validation = validateIsoTimestampComponents(trimmed);
    if (!validation.isValid) {
      throw new PredictionError(
        validation.error ||
          "Invalid target date and time provided. Timestamp must be an unambiguous ISO 8601 instant with an explicit timezone designator (e.g., 'Z' or '+08:00').",
        400
      );
    }
    targetDate = new Date(trimmed);
  } else {
    targetDate = targetDateTime;
  }

  if (isNaN(targetDate.getTime())) {
    throw new PredictionError("Invalid target date and time provided.", 400);
  }

  const now = new Date();

  // 1. Validate forecast horizon
  if (targetDate.getTime() < now.getTime()) {
    throw new PredictionError(
      "Target timestamp cannot be in the past. Predictions must be for the current or a future time.",
      400
    );
  }

  const maxAllowedHorizon = addManilaCalendarMonths(now, config.maxHorizonMonths, true);
  if (targetDate.getTime() > maxAllowedHorizon.getTime()) {
    throw new PredictionError(
      `Target timestamp exceeds the maximum 1 calendar month horizon (limit: ${maxAllowedHorizon.toISOString()}).`,
      400
    );
  }

  // 2. Hourly bucketing in Asia/Manila
  const { bucketDate, bucketString, requestedString } = floorToManilaHour(targetDate);
  const targetParts = getManilaDateParts(bucketDate);
  const targetDow = targetParts.dayOfWeekIndex;
  const targetHour = targetParts.hour;

  // 3. Dynamic capacity lookup from ParkingSetting
  const setting = await db.parkingSetting.findFirst();
  if (!setting) {
    throw new PredictionError(
      "Parking capacity configuration (ParkingSetting) is missing from the database.",
      500
    );
  }

  const carCapacity = Math.max(0, setting.carCapacity);
  const motorcycleCapacity = Math.max(0, setting.motorcycleCapacity);
  const totalCapacity = carCapacity + motorcycleCapacity;

  // 4. Query matching samples from parking_occupancy_samples
  // Strict matching on Asia/Manila weekday and Asia/Manila hour, bounded up to now
  const matchingSamples: Array<{
    id: string;
    timestamp: Date;
    carOccupancy: number;
    motorcycleOccupancy: number;
    source: OccupancySource;
  }> = await db.$queryRaw`
    SELECT id, "timestamp", "carOccupancy", "motorcycleOccupancy", source
    FROM parking_occupancy_samples
    WHERE EXTRACT(DOW FROM "timestamp" AT TIME ZONE 'Asia/Manila')::int = ${targetDow}
      AND EXTRACT(HOUR FROM "timestamp" AT TIME ZONE 'Asia/Manila')::int = ${targetHour}
      AND "timestamp" <= ${now}
    ORDER BY "timestamp" DESC;
  `;

  const actualSamples = matchingSamples.filter((s) => s.source === OccupancySource.ACTUAL);
  const simulatedSamples = matchingSamples.filter((s) => s.source === OccupancySource.SIMULATED);

  // If neither source has any observation for this weekday and hour, return insufficient data error
  if (actualSamples.length === 0 && simulatedSamples.length === 0) {
    throw new PredictionError(
      `Insufficient historical data: No actual or simulated parking records exist for ${targetParts.dayOfWeek} at ${String(
        targetHour
      ).padStart(2, "0")}:00.`,
      404
    );
  }

  // 5. Compute independent source statistics
  const actualStats = analyzeSampleSet(actualSamples, now, config.recencyDecayRate);
  const simStats = analyzeSampleSet(simulatedSamples, now, config.recencyDecayRate);

  // 6. Cross-source blending weights
  let actualWeight = 0;
  let simulatedWeight = 0;

  if (actualStats.count > 0 && simStats.count > 0) {
    actualWeight = actualStats.count / (actualStats.count + config.priorWeight);
    simulatedWeight = config.priorWeight / (actualStats.count + config.priorWeight);
  } else if (actualStats.count > 0) {
    actualWeight = 1.0;
    simulatedWeight = 0.0;
  } else {
    actualWeight = 0.0;
    simulatedWeight = 1.0;
  }

  // 7. Blended occupancy prediction
  let rawPredictedCars = 0;
  let rawPredictedMotors = 0;

  if (actualStats.weightedMeanCars !== null && simStats.weightedMeanCars !== null) {
    rawPredictedCars =
      actualStats.weightedMeanCars * actualWeight + simStats.weightedMeanCars * simulatedWeight;
  } else if (actualStats.weightedMeanCars !== null) {
    rawPredictedCars = actualStats.weightedMeanCars;
  } else if (simStats.weightedMeanCars !== null) {
    rawPredictedCars = simStats.weightedMeanCars;
  }

  if (actualStats.weightedMeanMotorcycles !== null && simStats.weightedMeanMotorcycles !== null) {
    rawPredictedMotors =
      actualStats.weightedMeanMotorcycles * actualWeight +
      simStats.weightedMeanMotorcycles * simulatedWeight;
  } else if (actualStats.weightedMeanMotorcycles !== null) {
    rawPredictedMotors = actualStats.weightedMeanMotorcycles;
  } else if (simStats.weightedMeanMotorcycles !== null) {
    rawPredictedMotors = simStats.weightedMeanMotorcycles;
  }

  // Capacity protection: non-negative and bounded by live configured category capacities
  const finalPredictedCar = Math.max(0, Math.min(carCapacity, Math.round(rawPredictedCars)));
  const finalPredictedMotor = Math.max(0, Math.min(motorcycleCapacity, Math.round(rawPredictedMotors)));
  const finalPredictedTotal = finalPredictedCar + finalPredictedMotor;

  const predictedAvailableCar = Math.max(0, carCapacity - finalPredictedCar);
  const predictedAvailableMotor = Math.max(0, motorcycleCapacity - finalPredictedMotor);
  const predictedAvailableTotal = Math.max(0, totalCapacity - finalPredictedTotal);

  // Utilization percentages (unrounded internally for exact threshold comparison)
  const carUtil = carCapacity > 0 ? (finalPredictedCar / carCapacity) * 100 : 0;
  const motorUtil = motorcycleCapacity > 0 ? (finalPredictedMotor / motorcycleCapacity) * 100 : 0;
  const totalUtil = totalCapacity > 0 ? (finalPredictedTotal / totalCapacity) * 100 : 0;

  // 8. Vehicle Category Scoping & Demand classification
  let effectiveUtilization = totalUtil;
  let scopedCapacity = totalCapacity;
  let scopedOccupancy = finalPredictedTotal;
  let scopedAvailable = predictedAvailableTotal;

  if (vehicleType === "CAR") {
    effectiveUtilization = carUtil;
    scopedCapacity = carCapacity;
    scopedOccupancy = finalPredictedCar;
    scopedAvailable = predictedAvailableCar;
  } else if (vehicleType === "MOTORCYCLE") {
    effectiveUtilization = motorUtil;
    scopedCapacity = motorcycleCapacity;
    scopedOccupancy = finalPredictedMotor;
    scopedAvailable = predictedAvailableMotor;
  }

  const demandLevel = classifyDemand(effectiveUtilization);

  // 9. Ceiling effect and data quality warnings
  // Zero-capacity categories must NOT count zero-valued observations as capacity-capped
  const warnings: string[] = [];
  const cappedSimulatedCarSamples =
    carCapacity > 0 ? simulatedSamples.filter((s) => s.carOccupancy >= carCapacity).length : 0;

  if (cappedSimulatedCarSamples > 0 && simulatedSamples.length > 0) {
    const cappedRatio = cappedSimulatedCarSamples / simulatedSamples.length;
    if (cappedRatio >= 0.2) {
      warnings.push(
        `${cappedSimulatedCarSamples} of ${simulatedSamples.length} simulated car samples reached the configured capacity limit (${carCapacity}). Simulated peak car demand may be artificially constrained by this ceiling.`
      );
    }
  }

  // 10. Qualitative Reliability assessment (Score removed as requested)
  const totalObservations = actualStats.count + simStats.count;
  const totalDistinctDates = actualStats.distinctDates + simStats.distinctDates;
  const reliabilityExplanations: string[] = [];
  let reliabilityLevel: ReliabilityLevel = "MODERATE";

  if (actualStats.count === 0) {
    reliabilityExplanations.push(
      "Forecast is based exclusively on simulated academic assumptions. No actual gate check-in records exist for this day/time."
    );
    reliabilityLevel = totalObservations >= 5 ? "MODERATE" : "LOW";
  } else if (
    totalDistinctDates >= 8 &&
    totalObservations >= 8 &&
    actualWeight >= 0.2 &&
    actualStats.stdDevCars < carCapacity * 0.35
  ) {
    reliabilityLevel = "HIGH";
    reliabilityExplanations.push(
      `Strong historical foundation: ${actualStats.count} actual gate records across ${actualStats.distinctDates} distinct dates with meaningful ${Math.round(
        actualWeight * 100
      )}% contribution.`
    );
  } else if (totalObservations < 5) {
    reliabilityLevel = "LOW";
    reliabilityExplanations.push(
      `Limited sample density: Only ${totalObservations} comparable historical observation(s) found.`
    );
  } else {
    reliabilityLevel = "MODERATE";
    reliabilityExplanations.push(
      `Acceptable baseline coverage: ${totalObservations} total observations blended with ${Math.round(
        actualWeight * 100
      )}% actual and ${Math.round(simulatedWeight * 100)}% simulated weighting.`
    );
  }

  if (warnings.length > 0) {
    reliabilityExplanations.push("Simulation ceiling effect detected on one or more categories.");
  }

  // 11. Historical comparisons
  const actualMean =
    actualStats.count > 0 && actualStats.weightedMeanCars !== null && actualStats.weightedMeanMotorcycles !== null
      ? {
          car: Math.round(actualStats.weightedMeanCars),
          motorcycle: Math.round(actualStats.weightedMeanMotorcycles),
          total: Math.round(actualStats.weightedMeanCars + actualStats.weightedMeanMotorcycles),
        }
      : null;

  const simulatedMean =
    simStats.count > 0 && simStats.weightedMeanCars !== null && simStats.weightedMeanMotorcycles !== null
      ? {
          car: Math.round(simStats.weightedMeanCars),
          motorcycle: Math.round(simStats.weightedMeanMotorcycles),
          total: Math.round(simStats.weightedMeanCars + simStats.weightedMeanMotorcycles),
        }
      : null;

  const limitations = [
    "Predictions represent mathematical expected parking demand and do not guarantee slot availability upon arrival.",
    "Simulated baseline records reflect academic scheduling assumptions rather than verified campus sensor telemetry.",
    "Campus special events, unexpected weather, or gate lane closures may cause actual occupancy to deviate from historical baselines.",
  ];

  return {
    targetTimestamp: targetDate.toISOString(),
    timezone: "Asia/Manila",
    requestedTime: requestedString,
    predictionBucket: bucketString,
    dayOfWeek: targetParts.dayOfWeek,
    dayOfWeekIndex: targetParts.dayOfWeekIndex,
    hourOfDay: targetParts.hour,
    vehicleCategoryFilter: vehicleType,

    scoped: {
      category: vehicleType,
      capacity: scopedCapacity,
      predictedOccupancy: scopedOccupancy,
      predictedAvailable: scopedAvailable,
      utilization: Math.round(effectiveUtilization * 10) / 10,
      demandLevel,
    },

    capacities: {
      car: carCapacity,
      motorcycle: motorcycleCapacity,
      total: totalCapacity,
    },

    predictedOccupancy: {
      car: finalPredictedCar,
      motorcycle: finalPredictedMotor,
      total: finalPredictedTotal,
    },

    predictedAvailable: {
      car: predictedAvailableCar,
      motorcycle: predictedAvailableMotor,
      total: predictedAvailableTotal,
    },

    utilization: {
      car: Math.round(carUtil * 10) / 10,
      motorcycle: Math.round(motorUtil * 10) / 10,
      total: Math.round(totalUtil * 10) / 10,
    },

    demandLevel,

    reliability: {
      level: reliabilityLevel,
      explanations: reliabilityExplanations,
    },

    dataSources: {
      actual: {
        sampleCount: actualStats.count,
        distinctDates: actualStats.distinctDates,
        contribution: Math.round(actualWeight * 100) / 100,
        weightedMeanCars: actualStats.weightedMeanCars !== null ? Math.round(actualStats.weightedMeanCars * 10) / 10 : null,
        weightedMeanMotorcycles:
          actualStats.weightedMeanMotorcycles !== null ? Math.round(actualStats.weightedMeanMotorcycles * 10) / 10 : null,
      },
      simulated: {
        sampleCount: simStats.count,
        distinctDates: simStats.distinctDates,
        contribution: Math.round(simulatedWeight * 100) / 100,
        weightedMeanCars: simStats.weightedMeanCars !== null ? Math.round(simStats.weightedMeanCars * 10) / 10 : null,
        weightedMeanMotorcycles:
          simStats.weightedMeanMotorcycles !== null ? Math.round(simStats.weightedMeanMotorcycles * 10) / 10 : null,
      },
    },

    dataQuality: {
      simulatedCarCapacityCappedSamples: cappedSimulatedCarSamples,
      totalSimulatedSamplesEvaluated: simulatedSamples.length,
      warnings,
    },

    comparisons: {
      actualMean,
      simulatedMean,
      historicalComparisonAvailable: actualMean !== null || simulatedMean !== null,
    },

    limitations,
  };
}
