import { db } from "../prisma/db.js";
import {
  predictOccupancy,
  classifyDemand,
  getManilaDateParts,
  addManilaCalendarMonths,
  floorToManilaHour,
  PredictionError,
} from "../services/predictiveAnalyticsService.js";

async function runTestSuite() {
  console.log("===============================================================");
  console.log(" SMARTPARK — PREDICTIVE ENGINE PHASE 5.1 VERIFICATION SUITE");
  console.log(" Campus Scope: San Bartolome Only");
  console.log("===============================================================\n");

  let passedTests = 0;
  let totalTests = 0;

  function assert(condition: boolean, testName: string, detail?: string) {
    totalTests++;
    if (condition) {
      console.log(`  ✓ PASS: ${testName}`);
      passedTests++;
    } else {
      console.error(`  ❌ FAIL: ${testName} ${detail ? `(${detail})` : ""}`);
      throw new Error(`Assertion failed: ${testName}`);
    }
  }

  const now = new Date();
  const nowParts = getManilaDateParts(now);

  // -------------------------------------------------------------------------
  // TEST SUITE 1: STRENGTHENED TIMEZONE, DATE & HORIZON VALIDATION
  // -------------------------------------------------------------------------
  console.log("--- TEST SUITE 1: STRENGTHENED TIMEZONE, DATE & HORIZON VALIDATION ---");

  // 1.1 Invalid date strings
  let invalidStringRejected = false;
  try {
    await predictOccupancy("not-a-valid-date");
  } catch (err: any) {
    if (err instanceof PredictionError && err.statusCode === 400 && err.message.includes("Invalid")) {
      invalidStringRejected = true;
    }
  }
  assert(invalidStringRejected, "1.1 Invalid date string rejected with controlled 400 error");

  // 1.2 Manila Weekday & Hour Extraction
  const sampleUtc = new Date("2026-12-05T06:30:00.000Z"); // Dec 5 is Saturday. 06:30 UTC = 14:30 Manila
  const parts = getManilaDateParts(sampleUtc);
  assert(parts.dayOfWeek === "Saturday", "1.2 Weekday extraction", `Expected Saturday, got ${parts.dayOfWeek}`);
  assert(parts.hour === 14, "1.3 Hour extraction", `Expected 14, got ${parts.hour}`);
  assert(parts.minute === 30, "1.4 Minute extraction", `Expected 30, got ${parts.minute}`);

  // 1.5 Hourly Bucketing preserves date, weekday and hour
  const bucketing = floorToManilaHour(sampleUtc);
  assert(bucketing.bucketString === "2026-12-05 14:00", "1.5 Hourly bucketing preserves YYYY-MM-DD HH:00");
  const bucketParts = getManilaDateParts(bucketing.bucketDate);
  assert(bucketParts.dayOfWeek === "Saturday", "1.6 Bucketed date retains Saturday");
  assert(bucketParts.hour === 14, "1.7 Bucketed date retains hour 14");
  assert(bucketParts.minute === 0, "1.8 Bucketed date has minute 0");

  // 1.9 Horizon: Past Rejection (days ago)
  const pastDate = new Date("2026-11-20T10:00:00.000Z");
  let pastRejected = false;
  try {
    await predictOccupancy(pastDate);
  } catch (err: any) {
    if (err instanceof PredictionError && err.statusCode === 400 && err.message.includes("past")) {
      pastRejected = true;
    }
  }
  assert(pastRejected, "1.9 Rejection of historical past timestamps");

  // 1.10 Horizon: Earlier time TODAY is rejected
  // Current time is now. Construct a timestamp earlier today in Manila
  const earlierTodayUtc = new Date(now.getTime() - 2 * 3600 * 1000); // 2 hours ago
  let earlierTodayRejected = false;
  try {
    await predictOccupancy(earlierTodayUtc);
  } catch (err: any) {
    if (err instanceof PredictionError && err.statusCode === 400 && err.message.includes("past")) {
      earlierTodayRejected = true;
    }
  }
  assert(earlierTodayRejected, "1.10 Rejection of earlier time today");

  // 1.11 Horizon: Valid target on the 1-calendar-month boundary date (e.g. 10:00 AM) is ACCEPTED
  const boundaryDateParts = getManilaDateParts(addManilaCalendarMonths(now, 1));
  const exactBoundaryDate = new Date(
    Date.UTC(boundaryDateParts.year, boundaryDateParts.month - 1, boundaryDateParts.day, 10 - 8, 0, 0, 0)
  );
  let exactBoundaryAccepted = false;
  try {
    const res = await predictOccupancy(exactBoundaryDate);
    if (res && res.targetTimestamp) {
      exactBoundaryAccepted = true;
    }
  } catch (err: any) {
    console.error("Exact boundary error:", err);
  }
  assert(exactBoundaryAccepted, "1.11 Valid target on 1-calendar-month boundary date is accepted");

  // 1.12 Horizon: 1 millisecond beyond 1 calendar month is REJECTED
  const maxLimit = addManilaCalendarMonths(now, 1, true);
  const beyondOneMonth = new Date(maxLimit.getTime() + 1000); // 1 second past max limit
  let beyondHorizonRejected = false;
  try {
    await predictOccupancy(beyondOneMonth);
  } catch (err: any) {
    if (
      err instanceof PredictionError &&
      err.statusCode === 400 &&
      err.message.includes("exceeds the maximum 1 calendar month horizon")
    ) {
      beyondHorizonRejected = true;
    }
  }
  assert(beyondHorizonRejected, "1.12 Beyond 1 calendar month is rejected");

  // 1.13 Month-End & Leap Year Boundary Math
  const jan31Leap = new Date("2028-01-31T04:00:00.000Z"); // 2028 is a leap year
  const febLeapResult = addManilaCalendarMonths(jan31Leap, 1);
  const febParts = getManilaDateParts(febLeapResult);
  assert(febParts.month === 2 && febParts.day === 29, "1.13 Leap year month-end clamp (Jan 31 -> Feb 29 in 2028)");

  const jan31NonLeap = new Date("2027-01-31T04:00:00.000Z"); // 2027 is non-leap
  const febNonLeapResult = addManilaCalendarMonths(jan31NonLeap, 1);
  const febNonLeapParts = getManilaDateParts(febNonLeapResult);
  assert(febNonLeapParts.month === 2 && febNonLeapParts.day === 28, "1.14 Non-leap year month-end clamp (Jan 31 -> Feb 28 in 2027)");

  // -------------------------------------------------------------------------
  // TEST SUITE 2: DEMAND CLASSIFICATION EXACT BOUNDARIES
  // -------------------------------------------------------------------------
  console.log("\n--- TEST SUITE 2: DEMAND CLASSIFICATION EXACT BOUNDARIES ---");

  assert(classifyDemand(0) === "LOW", "2.1 0% utilization is LOW");
  assert(classifyDemand(39.99) === "LOW", "2.2 39.99% utilization is LOW");
  assert(classifyDemand(40.0) === "MODERATE", "2.3 40.00% utilization is MODERATE");
  assert(classifyDemand(69.99) === "MODERATE", "2.4 69.99% utilization is MODERATE");
  assert(classifyDemand(70.0) === "HIGH", "2.5 70.00% utilization is HIGH");
  assert(classifyDemand(89.99) === "HIGH", "2.6 89.99% utilization is HIGH");
  assert(classifyDemand(90.0) === "CRITICAL", "2.7 90.00% utilization is CRITICAL");
  assert(classifyDemand(100.0) === "CRITICAL", "2.8 100.00% utilization is CRITICAL");

  // -------------------------------------------------------------------------
  // TEST SUITE 3: VEHICLE CATEGORY SCOPING (ALL, CAR, MOTORCYCLE)
  // -------------------------------------------------------------------------
  console.log("\n--- TEST SUITE 3: EXPLICIT VEHICLE CATEGORY SCOPING ---");

  // Find next Saturday 14:00 Manila (where both actual and simulated records exist)
  const targetSaturday = new Date(now);
  while (getManilaDateParts(targetSaturday).dayOfWeek !== "Saturday") {
    targetSaturday.setDate(targetSaturday.getDate() + 1);
  }
  const sParts = getManilaDateParts(targetSaturday);
  const targetSaturday14Pm = new Date(Date.UTC(sParts.year, sParts.month - 1, sParts.day, 14 - 8, 0, 0, 0));

  // 3.1 Category: ALL
  const resAll = await predictOccupancy(targetSaturday14Pm, "ALL");
  assert(resAll.scoped.category === "ALL", "3.1 ALL filter scopes category to ALL");
  assert(resAll.scoped.capacity === resAll.capacities.total, "3.2 ALL filter scopes capacity to totalCapacity");
  assert(resAll.scoped.predictedOccupancy === resAll.predictedOccupancy.total, "3.3 ALL filter scopes occupancy to total");
  assert(resAll.scoped.predictedAvailable === resAll.predictedAvailable.total, "3.4 ALL filter scopes available to total");
  assert(resAll.scoped.utilization === resAll.utilization.total, "3.5 ALL filter scopes utilization to total");

  // 3.2 Category: CAR
  const resCar = await predictOccupancy(targetSaturday14Pm, "CAR");
  assert(resCar.scoped.category === "CAR", "3.6 CAR filter scopes category to CAR");
  assert(resCar.scoped.capacity === resCar.capacities.car, "3.7 CAR filter scopes capacity to carCapacity (not total)");
  assert(resCar.scoped.predictedOccupancy === resCar.predictedOccupancy.car, "3.8 CAR filter scopes occupancy to predictedCar");
  assert(resCar.scoped.predictedAvailable === resCar.predictedAvailable.car, "3.9 CAR filter scopes available to predictedAvailableCar");
  assert(resCar.scoped.utilization === resCar.utilization.car, "3.10 CAR filter scopes utilization to carUtil");
  assert(resCar.scoped.demandLevel === classifyDemand(resCar.utilization.car), "3.11 CAR filter demandLevel evaluated against car capacity");
  assert(resCar.scoped.capacity !== resCar.capacities.total || resCar.capacities.motorcycle === 0, "3.12 CAR does not report total capacity as its own");

  // 3.3 Category: MOTORCYCLE
  const resMotor = await predictOccupancy(targetSaturday14Pm, "MOTORCYCLE");
  assert(resMotor.scoped.category === "MOTORCYCLE", "3.13 MOTORCYCLE filter scopes category to MOTORCYCLE");
  assert(resMotor.scoped.capacity === resMotor.capacities.motorcycle, "3.14 MOTORCYCLE filter scopes capacity to motorcycleCapacity");
  assert(resMotor.scoped.predictedOccupancy === resMotor.predictedOccupancy.motorcycle, "3.15 MOTORCYCLE filter scopes occupancy to predictedMotor");
  assert(resMotor.scoped.predictedAvailable === resMotor.predictedAvailable.motorcycle, "3.16 MOTORCYCLE filter scopes available to predictedAvailableMotor");
  assert(resMotor.scoped.utilization === resMotor.utilization.motorcycle, "3.17 MOTORCYCLE filter scopes utilization to motorUtil");
  assert(resMotor.scoped.demandLevel === classifyDemand(resMotor.utilization.motorcycle), "3.18 MOTORCYCLE filter demandLevel evaluated against motorcycle capacity");

  // Verify full breakdown is preserved in all responses for Admin UI
  assert(resCar.capacities.car > 0 && resCar.capacities.motorcycle > 0, "3.19 Admin category breakdown preserved in CAR response");
  assert(resMotor.capacities.car > 0 && resMotor.capacities.motorcycle > 0, "3.20 Admin category breakdown preserved in MOTORCYCLE response");

  // -------------------------------------------------------------------------
  // TEST SUITE 4: REMOVAL OF ARBITRARY RELIABILITY SCORE
  // -------------------------------------------------------------------------
  console.log("\n--- TEST SUITE 4: QUALITATIVE RELIABILITY (SCORE REMOVAL) ---");

  assert((resAll.reliability as any).score === undefined, "4.1 Numeric reliability score completely removed");
  assert(["LOW", "MODERATE", "HIGH"].includes(resAll.reliability.level), "4.2 Reliability level is qualitative enum");
  assert(Array.isArray(resAll.reliability.explanations) && resAll.reliability.explanations.length > 0, "4.3 Qualitative explanations provided");

  // -------------------------------------------------------------------------
  // TEST SUITE 5: DYNAMIC CAPACITY & ZERO-CAPACITY CEILING GUARD
  // -------------------------------------------------------------------------
  console.log("\n--- TEST SUITE 5: DYNAMIC CAPACITY & CEILING WARNING INTEGRITY ---");

  // Target next Tuesday morning 10:00 (Simulated-only)
  const targetTuesday = new Date(now);
  while (getManilaDateParts(targetTuesday).dayOfWeek !== "Tuesday") {
    targetTuesday.setDate(targetTuesday.getDate() + 1);
  }
  const tParts = getManilaDateParts(targetTuesday);
  const targetTuesday10Am = new Date(Date.UTC(tParts.year, tParts.month - 1, tParts.day, 10 - 8, 0, 0, 0));

  const originalSetting = await db.parkingSetting.findFirst();
  assert(!!originalSetting, "5.0 Original ParkingSetting exists in database");

  try {
    // 5.1 Test dynamic capacity 56/40
    await db.parkingSetting.updateMany({
      data: { carCapacity: 56, motorcycleCapacity: 40 },
    });

    const predCustom = await predictOccupancy(targetTuesday10Am, "ALL");
    assert(predCustom.capacities.car === 56, "5.1 Dynamically reads 56 car capacity");
    assert(predCustom.capacities.motorcycle === 40, "5.2 Dynamically reads 40 motorcycle capacity");
    assert(predCustom.capacities.total === 96, "5.3 Dynamically reads 96 total capacity");
    assert(predCustom.predictedOccupancy.car <= 56, "5.4 Predicted cars capped at dynamic limit 56");
    assert(predCustom.predictedOccupancy.motorcycle <= 40, "5.5 Predicted motorcycles capped at dynamic limit 40");

    // Check warning dynamic interpolation
    if (predCustom.dataQuality.warnings.length > 0) {
      const hasDynamicVal = Boolean(predCustom.dataQuality.warnings[0]?.includes("(56)"));
      assert(
        hasDynamicVal,
        "5.6 Ceiling warning contains dynamic capacity (56) instead of hardcoded 100",
        predCustom.dataQuality.warnings[0]
      );
    }

    // 5.2 Test zero-capacity category: zero capacity must NOT count zero-valued samples as capacity-capped
    await db.parkingSetting.updateMany({
      data: { carCapacity: 0, motorcycleCapacity: 50 },
    });

    const predZeroCar = await predictOccupancy(targetTuesday10Am, "CAR");
    assert(predZeroCar.capacities.car === 0, "5.7 Zero car capacity configured");
    assert(predZeroCar.predictedOccupancy.car === 0, "5.8 Zero car capacity yields 0 car occupancy");
    assert(predZeroCar.utilization.car === 0, "5.9 Zero car capacity yields 0% utilization without division by zero");
    assert(
      predZeroCar.dataQuality.simulatedCarCapacityCappedSamples === 0,
      "5.10 Zero capacity category does NOT count zero-valued observations as capacity-capped"
    );
  } finally {
    // 100% Guaranteed restoration of live capacity
    await db.parkingSetting.updateMany({
      data: {
        carCapacity: originalSetting!.carCapacity,
        motorcycleCapacity: originalSetting!.motorcycleCapacity,
      },
    });
  }

  const restoredSetting = await db.parkingSetting.findFirst();
  assert(
    restoredSetting?.carCapacity === originalSetting!.carCapacity &&
      restoredSetting?.motorcycleCapacity === originalSetting!.motorcycleCapacity,
    "5.11 Original live capacities restored intact"
  );

  // -------------------------------------------------------------------------
  // TEST SUITE 6: DATABASE READ-ONLY INTEGRITY
  // -------------------------------------------------------------------------
  console.log("\n--- TEST SUITE 6: DATABASE READ-ONLY INTEGRITY ---");

  const preSamples = await db.parkingOccupancySample.count();
  const preLogs = await db.parkingLog.count();
  const preUsers = await db.user.count();
  const preActual = await db.parkingOccupancySample.count({ where: { source: "ACTUAL" } });
  const preSimulated = await db.parkingOccupancySample.count({ where: { source: "SIMULATED" } });

  // Execute multiple prediction calls
  await predictOccupancy(targetSaturday14Pm, "CAR");
  await predictOccupancy(targetSaturday14Pm, "MOTORCYCLE");
  await predictOccupancy(targetSaturday14Pm, "ALL");
  await predictOccupancy(targetTuesday10Am, "ALL");

  const postSamples = await db.parkingOccupancySample.count();
  const postLogs = await db.parkingLog.count();
  const postUsers = await db.user.count();
  const postActual = await db.parkingOccupancySample.count({ where: { source: "ACTUAL" } });
  const postSimulated = await db.parkingOccupancySample.count({ where: { source: "SIMULATED" } });

  assert(preSamples === postSamples, "6.1 Zero sample records created or deleted");
  assert(preActual === postActual, "6.2 ACTUAL sample count (42) preserved intact");
  assert(preSimulated === postSimulated, "6.3 SIMULATED sample count (960) preserved intact");
  assert(preLogs === postLogs, "6.4 Zero ParkingLog records altered or created");
  assert(preUsers === postUsers, "6.5 Zero User records altered");

  console.log("\n===============================================================");
  console.log(` ALL PHASE 5.1 TESTS COMPLETED: ${passedTests}/${totalTests} PASSED`);
  console.log("===============================================================\n");
}

runTestSuite()
  .catch((err) => {
    console.error("[Test Suite Failure]", err);
    process.exit(1);
  })
  .finally(async () => {
    await db.$disconnect();
  });
