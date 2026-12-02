import { z } from "zod";
import type {
  PredictionResult,
  VehicleCategoryFilter,
  DemandLevel,
  ReliabilityLevel,
} from "../services/predictiveAnalyticsService.js";

/**
 * Zod validation schema for prediction query parameters.
 * Validates:
 * - targetDateTime: Required ISO-compatible date/time string. Rejects empty, non-string, or unparseable inputs.
 * - vehicleType: Optional enum ('ALL' | 'CAR' | 'MOTORCYCLE'). Defaults to 'ALL'.
 */
/**
 * Strict ISO 8601 instant regex requiring an explicit timezone offset:
 * - Literal 'T' separator
 * - Ending in 'Z' (or 'z') for UTC
 * - Ending in '+HH:mm', '-HH:mm', '+HHmm', '-HHmm'
 * Rejects timezone-less strings (e.g. '2026-12-05T10:00:00') and space separators.
 */
export const ISO_8601_INSTANT_REGEX =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i;

/**
 * Capture groups for component-level calendar, clock, and offset validation
 */
export const ISO_8601_COMPONENTS_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}:?\d{2})$/i;

/**
 * Determines whether a year is a leap year under the Gregorian calendar:
 * 1. Divisible by 400: leap year
 * 2. Divisible by 100 but not 400: not a leap year
 * 3. Divisible by 4 but not 100: leap year
 * 4. Otherwise: not a leap year
 */
export function isGregorianLeapYear(year: number): boolean {
  if (year % 400 === 0) return true;
  if (year % 100 === 0) return false;
  return year % 4 === 0;
}

/**
 * Returns the maximum number of days in a given calendar month and year.
 * Returns 0 if month is outside 1-12.
 */
export function getDaysInMonth(year: number, month: number): number {
  if (month < 1 || month > 12) return 0;
  switch (month) {
    case 1: // January
    case 3: // March
    case 5: // May
    case 7: // July
    case 8: // August
    case 10: // October
    case 12: // December
      return 31;
    case 4: // April
    case 6: // June
    case 9: // September
    case 11: // November
      return 30;
    case 2: // February
      return isGregorianLeapYear(year) ? 29 : 28;
    default:
      return 0;
  }
}

export interface TimestampValidationResult {
  isValid: boolean;
  error?: string | undefined;
  reason?: ("STRUCTURE" | "CALENDAR" | "CLOCK" | "OFFSET" | "PARSE") | undefined;
  components?:
    | {
        year: number;
        month: number;
        day: number;
        hour: number;
        minute: number;
        second: number;
        fraction?: string | undefined;
        offsetStr: string;
        offsetMinutes: number;
      }
    | undefined;
}

/**
 * Strictly validates an ISO 8601 instant string:
 * 1. Structural regex check (literal 'T', valid format, explicit timezone offset)
 * 2. Explicit calendar date validation (year, month 01-12, days in month with Gregorian leap year)
 * 3. Explicit clock validation (hour 00-23, minute 00-59, second 00-59, leap seconds rejected)
 * 4. Explicit timezone offset validation (Z, ±HH:MM, ±HHMM, hour 00-14, minute 00-59, max ±14:00)
 * 5. JavaScript Date parse verification (guard against NaN)
 */
export function validateIsoTimestampComponents(input: string): TimestampValidationResult {
  if (typeof input !== "string") {
    return {
      isValid: false,
      error: "targetDateTime must be a string.",
      reason: "STRUCTURE",
    };
  }

  const trimmed = input.trim();

  const match = trimmed.match(ISO_8601_COMPONENTS_REGEX);
  if (!match || !match[1] || !match[2] || !match[3] || !match[4] || !match[5] || !match[8]) {
    if (trimmed.includes(" ")) {
      return {
        isValid: false,
        error:
          "Invalid target date and time provided. targetDateTime must be an unambiguous ISO 8601 instant with an explicit timezone offset. Space separator is not accepted; use literal 'T'.",
        reason: "STRUCTURE",
      };
    }
    return {
      isValid: false,
      error:
        "Invalid target date and time provided. targetDateTime must be an unambiguous ISO 8601 instant with an explicit timezone designator (e.g. 'Z' or '+08:00').",
      reason: "STRUCTURE",
    };
  }

  const yearStr = match[1];
  const monthStr = match[2];
  const dayStr = match[3];
  const hourStr = match[4];
  const minuteStr = match[5];
  const secondStr = match[6];
  const fraction = match[7];
  const offsetStr = match[8];

  const year = parseInt(yearStr, 10);
  const month = parseInt(monthStr, 10);
  const day = parseInt(dayStr, 10);
  const hour = parseInt(hourStr, 10);
  const minute = parseInt(minuteStr, 10);
  const second = secondStr !== undefined ? parseInt(secondStr, 10) : 0;

  // 1. Explicit Calendar Validation
  if (month < 1 || month > 12) {
    return {
      isValid: false,
      error: `Invalid calendar month: '${monthStr}'. Month must be between 01 and 12.`,
      reason: "CALENDAR",
    };
  }

  const daysInMonth = getDaysInMonth(year, month);
  if (day < 1 || day > daysInMonth) {
    return {
      isValid: false,
      error: `Invalid calendar day: '${dayStr}' for month ${monthStr} in year ${year}. Valid days: 01 to ${daysInMonth}.`,
      reason: "CALENDAR",
    };
  }

  // 2. Explicit Clock Validation
  if (hour < 0 || hour > 23) {
    return {
      isValid: false,
      error: `Invalid clock hour: '${hourStr}'. Hour must be between 00 and 23.`,
      reason: "CLOCK",
    };
  }

  if (minute < 0 || minute > 59) {
    return {
      isValid: false,
      error: `Invalid clock minute: '${minuteStr}'. Minute must be between 00 and 59.`,
      reason: "CLOCK",
    };
  }

  if (second < 0 || second > 59) {
    return {
      isValid: false,
      error: `Invalid clock second: '${secondStr}'. Second must be between 00 and 59. Leap seconds are not supported.`,
      reason: "CLOCK",
    };
  }

  // 3. Explicit Timezone Offset Validation
  let offsetMinutes = 0;
  if (offsetStr.toUpperCase() === "Z") {
    offsetMinutes = 0;
  } else {
    const offsetMatch = offsetStr.match(/^([+-])(\d{2}):?(\d{2})$/);
    if (!offsetMatch || !offsetMatch[1] || !offsetMatch[2] || !offsetMatch[3]) {
      return {
        isValid: false,
        error: `Invalid timezone offset format: '${offsetStr}'. Must be 'Z' or '±HH:MM'.`,
        reason: "OFFSET",
      };
    }
    const sign = offsetMatch[1] === "+" ? 1 : -1;
    const offHourStr = offsetMatch[2];
    const offMinStr = offsetMatch[3];
    const offHour = parseInt(offHourStr, 10);
    const offMin = parseInt(offMinStr, 10);

    if (offHour < 0 || offHour > 14) {
      return {
        isValid: false,
        error: `Invalid timezone offset hour: '${offHourStr}'. Offset hour must be between 00 and 14.`,
        reason: "OFFSET",
      };
    }

    if (offMin < 0 || offMin > 59) {
      return {
        isValid: false,
        error: `Invalid timezone offset minute: '${offMinStr}'. Offset minute must be between 00 and 59.`,
        reason: "OFFSET",
      };
    }

    if (offHour === 14 && offMin > 0) {
      return {
        isValid: false,
        error: `Invalid timezone offset: '${offsetStr}'. Maximum allowed timezone offset is ±14:00.`,
        reason: "OFFSET",
      };
    }

    offsetMinutes = sign * (offHour * 60 + offMin);
  }

  // 4. Verify JavaScript Date.parse creates a valid numeric epoch timestamp
  const parsed = Date.parse(trimmed);
  if (isNaN(parsed)) {
    return {
      isValid: false,
      error: "targetDateTime represents an invalid date/time instant.",
      reason: "PARSE",
    };
  }

  return {
    isValid: true,
    components: {
      year,
      month,
      day,
      hour,
      minute,
      second,
      fraction,
      offsetStr,
      offsetMinutes,
    },
  };
}

export const predictionQuerySchema = z.object({
  targetDateTime: z
    .string()
    .trim()
    .min(1, "targetDateTime query parameter is required")
    .transform((val) => {
      // Normalize unencoded '+' in query string if decoded as space before timezone offset
      return val.replace(/(T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)\s(\d{2}:\d{2})$/, "$1+$2");
    })
    .superRefine((val, ctx) => {
      const result = validateIsoTimestampComponents(val);
      if (!result.isValid) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            result.error ||
            "targetDateTime must be an unambiguous ISO 8601 instant with an explicit timezone designator (e.g. 'Z' or '+08:00')",
        });
      }
    }),
  vehicleType: z
    .enum(["ALL", "CAR", "MOTORCYCLE"] as const)
    .optional()
    .default("ALL"),
});

export type PredictionQueryParams = z.infer<typeof predictionQuerySchema>;

/**
 * Shape of Student Prediction Data.
 * Excludes all administrative source telemetry (dataSources, dataQuality, comparisons).
 */
export interface StudentPredictionData {
  targetTimestamp: string;
  timezone: "Asia/Manila";
  requestedTime: string;
  predictionBucket: string;
  dayOfWeek: string;
  dayOfWeekIndex: number;
  hourOfDay: number;
  vehicleCategoryFilter: VehicleCategoryFilter;
  scoped: {
    category: VehicleCategoryFilter;
    capacity: number;
    predictedOccupancy: number;
    predictedAvailable: number;
    utilization: number;
    demandLevel: DemandLevel;
  };
  demandLevel: DemandLevel;
  reliability: {
    level: ReliabilityLevel;
    explanations: string[];
  };
  disclaimer: string;
  limitations: string[];
}

/**
 * Maps a full PredictionResult to a StudentPredictionData payload,
 * ensuring internal diagnostic data is never leaked to student callers.
 */
export function toStudentPredictionData(prediction: PredictionResult): StudentPredictionData {
  return {
    targetTimestamp: prediction.targetTimestamp,
    timezone: prediction.timezone,
    requestedTime: prediction.requestedTime,
    predictionBucket: prediction.predictionBucket,
    dayOfWeek: prediction.dayOfWeek,
    dayOfWeekIndex: prediction.dayOfWeekIndex,
    hourOfDay: prediction.hourOfDay,
    vehicleCategoryFilter: prediction.vehicleCategoryFilter,
    scoped: { ...prediction.scoped },
    demandLevel: prediction.scoped.demandLevel,
    reliability: {
      level: prediction.reliability.level,
      explanations: [...prediction.reliability.explanations],
    },
    disclaimer:
      "Parking predictions are estimates based on reconstructed historical trends and simulated academic scheduling patterns for Quezon City University (San Bartolome Campus). They do not represent real-time sensor guarantees or verified live counts.",
    limitations: [...prediction.limitations],
  };
}
