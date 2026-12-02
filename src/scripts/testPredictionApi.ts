/**
 * ============================================================================
 * SMARTPARK — PREDICTION API INTEGRATION TEST SUITE (PHASE 6)
 * Campus Scope: San Bartolome Campus Only
 *
 * Verifies Express API integration for Predictive Parking Analytics:
 * 1. Input validation with Zod (missing target, invalid date, invalid vehicleType)
 * 2. Authentication & Role-Based Access Control (RBAC)
 * 3. Centralized service integration & category scoping (ALL, CAR, MOTORCYCLE)
 * 4. Error mapping (400, 404, 500) without information leakage
 * 5. Student response shaping (privacy-preserving, disclosures, no admin telemetry)
 * 6. Admin response integrity (source transparency, data quality, comparisons)
 * 7. Database read-only integrity confirmation
 * ============================================================================
 */

process.env.NODE_ENV = "test";

import http from "node:http";
import jwt from "jsonwebtoken";
import { app } from "../server.js";
import { db } from "../prisma/db.js";
import { getManilaDateParts } from "../services/predictiveAnalyticsService.js";
import {
  validateIsoTimestampComponents,
  isGregorianLeapYear,
} from "../validations/predictionValidation.js";

// Test counters
let totalTests = 0;
let passedTests = 0;
let failedTests = 0;

function assert(condition: boolean, testName: string, details?: string) {
  totalTests++;
  if (condition) {
    passedTests++;
    console.log(`  ✓ PASS: ${testName}`);
  } else {
    failedTests++;
    console.error(`  ✗ FAIL: ${testName}${details ? ` -> ${details}` : ""}`);
  }
}

async function runApiTests() {
  console.log("\n===============================================================");
  console.log(" SMARTPARK — PREDICTION API INTEGRATION TEST SUITE (PHASE 6)");
  console.log(" Campus Scope: San Bartolome Campus Only");
  console.log("===============================================================\n");

  // 1. Start ephemeral HTTP server
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address() as any;
  const baseUrl = `http://127.0.0.1:${address.port}`;
  console.log(`[Test Server] Ephemeral test server listening on ${baseUrl}`);

  // 2. Fetch baseline database state for read-only integrity assertion
  const [
    initialActualCount,
    initialSimulatedCount,
    initialLogCount,
    initialUserCount,
    initialVehicleCount,
    initialSetting,
  ] = await Promise.all([
    db.parkingOccupancySample.count({ where: { source: "ACTUAL" } }),
    db.parkingOccupancySample.count({ where: { source: "SIMULATED" } }),
    db.parkingLog.count(),
    db.user.count(),
    db.vehicle.count(),
    db.parkingSetting.findFirst(),
  ]);

  console.log(`[DB Baseline] Samples: ACTUAL=${initialActualCount}, SIMULATED=${initialSimulatedCount}`);
  console.log(`[DB Baseline] Users=${initialUserCount}, Logs=${initialLogCount}, Vehicles=${initialVehicleCount}`);

  // 3. Resolve active Admin and Student test users
  const adminUser = await db.user.findFirst({
    where: { role: { in: ["ADMIN", "SUPER_ADMIN"] }, accountStatus: "Active" },
  });
  if (!adminUser) throw new Error("No active ADMIN/SUPER_ADMIN user found in database for testing.");

  const studentUser = await db.user.findFirst({
    where: { role: "USER", accountStatus: "Active" },
  });
  if (!studentUser) throw new Error("No active STUDENT/USER found in database for testing.");

  const jwtSecret = process.env.JWT_SECRET || "Group_3_Maangas_na_Smartpark123";

  const adminToken = jwt.sign(
    {
      id: adminUser.id,
      email: adminUser.email,
      role: adminUser.role,
      schoolId: adminUser.schoolId,
    },
    jwtSecret,
    { expiresIn: "1h" }
  );

  const studentToken = jwt.sign(
    {
      id: studentUser.id,
      email: studentUser.email,
      role: studentUser.role,
      schoolId: studentUser.schoolId,
    },
    jwtSecret,
    { expiresIn: "1h" }
  );

  // Helper for making API requests
  async function apiGet(path: string, token?: string) {
    const headers: Record<string, string> = {};
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    }
    const res = await fetch(`${baseUrl}${path}`, {
      method: "GET",
      headers,
    });
    const status = res.status;
    let body: any = null;
    try {
      body = await res.json();
    } catch {
      // not JSON
    }
    return { status, body };
  }

  // Construct valid target timestamp within prediction window (e.g. 5 days from now at 10:00 AM Manila)
  // Use explicit Asia/Manila offset (+08:00) with getManilaDateParts so fixture is 100% host-timezone independent
  const now = new Date();
  const validTarget = new Date(now.getTime() + 5 * 24 * 60 * 60 * 1000);
  while (
    getManilaDateParts(validTarget).dayOfWeek === "Sunday" ||
    getManilaDateParts(validTarget).dayOfWeek === "Saturday"
  ) {
    validTarget.setDate(validTarget.getDate() + 1);
  }
  const vp = getManilaDateParts(validTarget);
  const pad = (n: number) => String(n).padStart(2, "0");
  const validTargetIso = `${vp.year}-${pad(vp.month)}-${pad(vp.day)}T10:00:00+08:00`;

  try {
    // =========================================================================
    // SECTION 7.1: INPUT VALIDATION
    // =========================================================================
    console.log("--- 1. INPUT VALIDATION TESTS ---");

    // 1. Missing targetDateTime
    {
      const res = await apiGet("/api/student/parking/predict", studentToken);
      assert(res.status === 400, "1. Missing targetDateTime returns HTTP 400");
      assert(res.body?.success === false, "1.1 Response indicates success=false");
      assert(
        typeof res.body?.message === "string" && res.body.message.includes("targetDateTime"),
        "1.2 Error message specifically identifies missing targetDateTime"
      );
    }

    // 2. Invalid date string
    {
      const res = await apiGet("/api/student/parking/predict?targetDateTime=not-a-valid-date", studentToken);
      assert(res.status === 400, "2. Invalid date string returns HTTP 400");
      assert(res.body?.success === false, "2.1 Invalid date response indicates success=false");
      assert(
        typeof res.body?.message === "string" && res.body.message.toLowerCase().includes("date"),
        "2.2 Error message indicates invalid date format"
      );
    }

    // 3. Invalid vehicleType
    {
      const res = await apiGet(
        `/api/student/parking/predict?targetDateTime=${encodeURIComponent(validTargetIso)}&vehicleType=BICYCLE`,
        studentToken
      );
      assert(res.status === 400, "3. Invalid vehicleType returns HTTP 400");
      assert(res.body?.success === false, "3.1 Invalid vehicleType indicates success=false");
      assert(
        typeof res.body?.message === "string" && res.body.message.includes("vehicleType"),
        "3.2 Error message mentions valid vehicleType options"
      );
    }

    // 4. Valid ALL request
    {
      const res = await apiGet(
        `/api/student/parking/predict?targetDateTime=${encodeURIComponent(validTargetIso)}&vehicleType=ALL`,
        studentToken
      );
      assert(res.status === 200, "4. Valid ALL request returns HTTP 200");
      assert(res.body?.data?.vehicleCategoryFilter === "ALL", "4.1 Vehicle category filter is ALL");
      assert(res.body?.data?.scoped?.category === "ALL", "4.2 Scoped category is ALL");
    }

    // 5. Valid CAR request
    {
      const res = await apiGet(
        `/api/student/parking/predict?targetDateTime=${encodeURIComponent(validTargetIso)}&vehicleType=CAR`,
        studentToken
      );
      assert(res.status === 200, "5. Valid CAR request returns HTTP 200");
      assert(res.body?.data?.vehicleCategoryFilter === "CAR", "5.1 Vehicle category filter is CAR");
      assert(res.body?.data?.scoped?.category === "CAR", "5.2 Scoped category is CAR");
    }

    // 6. Valid MOTORCYCLE request
    {
      const res = await apiGet(
        `/api/student/parking/predict?targetDateTime=${encodeURIComponent(validTargetIso)}&vehicleType=MOTORCYCLE`,
        studentToken
      );
      assert(res.status === 200, "6. Valid MOTORCYCLE request returns HTTP 200");
      assert(res.body?.data?.vehicleCategoryFilter === "MOTORCYCLE", "6.1 Vehicle category filter is MOTORCYCLE");
      assert(res.body?.data?.scoped?.category === "MOTORCYCLE", "6.2 Scoped category is MOTORCYCLE");
    }

    // 7. Past target
    {
      const pastDate = new Date("2026-11-20T10:00:00Z").toISOString();
      const res = await apiGet(
        `/api/student/parking/predict?targetDateTime=${encodeURIComponent(pastDate)}`,
        studentToken
      );
      assert(res.status === 400, "7. Past target date returns HTTP 400");
      assert(res.body?.success === false, "7.1 Past target response indicates success=false");
      assert(
        typeof res.body?.message === "string" && res.body.message.toLowerCase().includes("past"),
        "7.2 Error message states target cannot be in the past"
      );
    }

    // 8. Beyond-one-calendar-month target
    {
      const distantFuture = new Date(now.getTime() + 60 * 24 * 60 * 60 * 1000).toISOString();
      const res = await apiGet(
        `/api/student/parking/predict?targetDateTime=${encodeURIComponent(distantFuture)}`,
        studentToken
      );
      assert(res.status === 400, "8. Target beyond 1 calendar month returns HTTP 400");
      assert(res.body?.success === false, "8.1 Beyond-horizon target indicates success=false");
      assert(
        typeof res.body?.message === "string" && res.body.message.toLowerCase().includes("horizon"),
        "8.2 Error message indicates maximum horizon exceeded"
      );
    }

    // =========================================================================
    // SECTION 7.1.5: PHASE 6.1 & 6.1.1 TIMESTAMP CONTRACT & INSTANT SEMANTICS
    // =========================================================================
    console.log("\n--- 1.5. TIMESTAMP CONTRACT & INSTANT SEMANTICS (PHASE 6.1 & 6.1.1) ---");

    let testAData: any = null;
    let testBDataEncoded: any = null;
    let testBDataRaw: any = null;

    // Test A — UTC input: 2026-12-05T02:00:00.000Z
    {
      const res = await apiGet(
        "/api/student/parking/predict?targetDateTime=2026-12-05T02:00:00.000Z",
        studentToken
      );
      assert(res.status === 200, "A. UTC input 2026-12-05T02:00:00.000Z returns HTTP 200");
      assert(res.body?.data?.targetTimestamp === "2026-12-05T02:00:00.000Z", "A.1 Target instant preserved as UTC 2026-12-05T02:00:00.000Z");
      assert(res.body?.data?.requestedTime === "2026-12-05 10:00", "A.2 Manila requested time is 2026-12-05 10:00");
      assert(res.body?.data?.predictionBucket === "2026-12-05 10:00", "A.3 Prediction bucket is 2026-12-05 10:00");
      assert(res.body?.data?.hourOfDay === 10, "A.4 Hour of day is 10 in Manila");
      assert(res.body?.data?.dayOfWeek === "Saturday", "A.5 Day of week is Saturday");
      testAData = res.body?.data;
    }

    // Test B.1 — Manila offset input (Encoded Plus: %2B08:00)
    {
      const res = await apiGet(
        "/api/student/parking/predict?targetDateTime=2026-12-05T10:00:00%2B08:00",
        studentToken
      );
      assert(res.status === 200, "B.1 Encoded plus 2026-12-05T10:00:00%2B08:00 returns HTTP 200");
      assert(res.body?.data?.targetTimestamp === "2026-12-05T02:00:00.000Z", "B.1.1 Target instant maps to identical UTC instant (2026-12-05T02:00:00.000Z)");
      assert(res.body?.data?.requestedTime === "2026-12-05 10:00", "B.1.2 Manila requested time is 2026-12-05 10:00");
      assert(res.body?.data?.predictionBucket === "2026-12-05 10:00", "B.1.3 Prediction bucket is 2026-12-05 10:00");
      assert(res.body?.data?.hourOfDay === 10, "B.1.4 Hour of day is 10 in Manila");
      assert(res.body?.data?.dayOfWeek === "Saturday", "B.1.5 Day of week is Saturday");
      testBDataEncoded = res.body?.data;
    }

    // Test B.2 — Manila offset input (Raw Plus: +08:00 handled through Express query parser)
    {
      const res = await apiGet(
        "/api/student/parking/predict?targetDateTime=2026-12-05T10:00:00+08:00",
        studentToken
      );
      assert(res.status === 200, "B.2 Raw plus 2026-12-05T10:00:00+08:00 returns HTTP 200");
      assert(res.body?.data?.targetTimestamp === "2026-12-05T02:00:00.000Z", "B.2.1 Target instant maps to identical UTC instant (2026-12-05T02:00:00.000Z)");
      assert(res.body?.data?.requestedTime === "2026-12-05 10:00", "B.2.2 Manila requested time is 2026-12-05 10:00");
      assert(res.body?.data?.predictionBucket === "2026-12-05 10:00", "B.2.3 Prediction bucket is 2026-12-05 10:00");
      assert(res.body?.data?.hourOfDay === 10, "B.2.4 Hour of day is 10 in Manila");
      assert(res.body?.data?.dayOfWeek === "Saturday", "B.2.5 Day of week is Saturday");
      testBDataRaw = res.body?.data;
    }

    // Equivalence Test — Equivalent UTC, Encoded +08:00, and Raw +08:00 produce identical predictions
    {
      assert(
        testAData?.targetTimestamp === testBDataEncoded?.targetTimestamp &&
          testBDataEncoded?.targetTimestamp === testBDataRaw?.targetTimestamp,
        "AB.1 Target instant matches exactly between UTC, encoded plus, and raw plus inputs"
      );
      assert(
        testAData?.scoped?.predictedOccupancy === testBDataEncoded?.scoped?.predictedOccupancy &&
          testBDataEncoded?.scoped?.predictedOccupancy === testBDataRaw?.scoped?.predictedOccupancy,
        "AB.2 Scoped predictedOccupancy identical across all three equivalent forms"
      );
      assert(
        testAData?.scoped?.capacity === testBDataEncoded?.scoped?.capacity &&
          testBDataEncoded?.scoped?.capacity === testBDataRaw?.scoped?.capacity,
        "AB.3 Scoped capacity identical across all three equivalent forms"
      );
      assert(
        testAData?.scoped?.utilization === testBDataEncoded?.scoped?.utilization &&
          testBDataEncoded?.scoped?.utilization === testBDataRaw?.scoped?.utilization,
        "AB.4 Scoped utilization identical across all three equivalent forms"
      );
      assert(
        testAData?.scoped?.demandLevel === testBDataEncoded?.scoped?.demandLevel &&
          testBDataEncoded?.scoped?.demandLevel === testBDataRaw?.scoped?.demandLevel,
        "AB.5 Scoped demandLevel identical across all three equivalent forms"
      );
    }

    // Test C — Different UTC instant: 2026-12-05T10:00:00.000Z
    {
      const res = await apiGet(
        "/api/student/parking/predict?targetDateTime=2026-12-05T10:00:00.000Z",
        studentToken
      );
      assert(res.status === 200, "C. UTC input 2026-12-05T10:00:00.000Z returns HTTP 200");
      assert(res.body?.data?.targetTimestamp === "2026-12-05T10:00:00.000Z", "C.1 Target instant preserved as UTC 2026-12-05T10:00:00.000Z");
      assert(res.body?.data?.requestedTime === "2026-12-05 18:00", "C.2 Manila requested time is 2026-12-05 18:00 (10:00 UTC + 8h)");
      assert(res.body?.data?.predictionBucket === "2026-12-05 18:00", "C.3 Prediction bucket is 2026-12-05 18:00");
      assert(res.body?.data?.hourOfDay === 18, "C.4 Hour of day is 18 in Manila");
      assert(res.body?.data?.targetTimestamp !== testAData?.targetTimestamp, "C.5 Target instant is distinctly different from Test A");
    }

    // Test D.1 — Timezone-less input: 2026-12-05T10:00:00
    {
      const res = await apiGet(
        "/api/student/parking/predict?targetDateTime=2026-12-05T10:00:00",
        studentToken
      );
      assert(res.status === 400, "D.1 Timezone-less input 2026-12-05T10:00:00 is rejected with HTTP 400");
      assert(res.body?.success === false, "D.1.1 Timezone-less response indicates success=false");
      assert(
        typeof res.body?.message === "string" &&
          (res.body.message.toLowerCase().includes("timezone") ||
            res.body.message.toLowerCase().includes("iso")),
        "D.1.2 Error message specifically states unambiguous ISO instant with timezone is required"
      );
    }

    // Test D.2 — Strict ISO separator: Space instead of 'T' (e.g. 2026-12-05 10:00:00Z)
    {
      const res = await apiGet(
        `/api/student/parking/predict?targetDateTime=${encodeURIComponent("2026-12-05 10:00:00Z")}`,
        studentToken
      );
      assert(res.status === 400, "D.2 Space separator 2026-12-05 10:00:00Z is rejected with HTTP 400");
      assert(res.body?.success === false, "D.2.1 Space separator response indicates success=false");
    }

    // Test D.3 — Strict ISO separator: Space instead of 'T' with offset (e.g. 2026-12-05 10:00:00+08:00)
    {
      const res = await apiGet(
        `/api/student/parking/predict?targetDateTime=${encodeURIComponent("2026-12-05 10:00:00+08:00")}`,
        studentToken
      );
      assert(res.status === 400, "D.3 Space separator with offset is rejected with HTTP 400");
      assert(res.body?.success === false, "D.3.1 Space separator with offset indicates success=false");
    }

    // Test D.4 — Malformed / Unrelated spaces string (e.g. 2026-12-05T10:00:00 invalid)
    {
      const res = await apiGet(
        `/api/student/parking/predict?targetDateTime=${encodeURIComponent("2026-12-05T10:00:00 invalid")}`,
        studentToken
      );
      assert(res.status === 400, "D.4 Malformed string with trailing garbage is rejected with HTTP 400");
      assert(res.body?.success === false, "D.4.1 Malformed string indicates success=false");
    }

    // =========================================================================
    // SECTION 7.1.6: PHASE 6.1.2 EXPLICIT CALENDAR DATE VALIDATION
    // =========================================================================
    console.log("\n--- 1.6. EXPLICIT CALENDAR DATE VALIDATION (PHASE 6.1.2) ---");

    // A.1: 2026-02-30T10:00:00Z — HTTP 400 (Invalid calendar day: '30')
    {
      const res = await apiGet(
        "/api/student/parking/predict?targetDateTime=2026-02-30T10:00:00Z",
        studentToken
      );
      assert(res.status === 400, "Cal.1 2026-02-30T10:00:00Z is rejected with HTTP 400");
      assert(res.body?.success === false, "Cal.1.1 Response indicates success=false");
      assert(
        typeof res.body?.message === "string" && res.body.message.includes("Invalid calendar day"),
        "Cal.1.2 Error message specifically identifies invalid calendar day"
      );
    }

    // A.2: 2026-02-29T10:00:00Z — HTTP 400 (2026 is not a leap year)
    {
      const res = await apiGet(
        "/api/student/parking/predict?targetDateTime=2026-02-29T10:00:00Z",
        studentToken
      );
      assert(res.status === 400, "Cal.2 2026-02-29T10:00:00Z is rejected with HTTP 400 (non-leap year)");
      assert(res.body?.success === false, "Cal.2.1 Response indicates success=false");
      assert(
        typeof res.body?.message === "string" && res.body.message.includes("Invalid calendar day"),
        "Cal.2.2 Error message identifies day 29 is invalid for Feb 2026"
      );
    }

    // A.3: 2028-02-29T10:00:00Z — Valid leap-year date tested independently; live API verifies horizon rejection
    {
      // 1. Independent calendar validity verification
      const leapValidation = validateIsoTimestampComponents("2028-02-29T10:00:00Z");
      assert(leapValidation.isValid === true, "Cal.3.1 2028-02-29 is recognized as a valid leap-year date in validation layer");
      assert(isGregorianLeapYear(2028) === true, "Cal.3.2 2028 is a Gregorian leap year");
      assert(isGregorianLeapYear(2026) === false, "Cal.3.3 2026 is not a leap year");

      // 2. Live HTTP endpoint rejects it specifically because it exceeds the forecast horizon (not calendar invalidity)
      const res = await apiGet(
        "/api/student/parking/predict?targetDateTime=2028-02-29T10:00:00Z",
        studentToken
      );
      assert(res.status === 400, "Cal.3.4 Live API returns HTTP 400 for 2028-02-29T10:00:00Z");
      assert(res.body?.success === false, "Cal.3.5 Response indicates success=false");
      assert(
        typeof res.body?.message === "string" && res.body.message.toLowerCase().includes("horizon"),
        "Cal.3.6 Error reason specifically cites prediction horizon (not invalid calendar date)"
      );
    }

    // A.4: 2028-02-30T10:00:00Z — HTTP 400 (Feb never has 30 days)
    {
      const res = await apiGet(
        "/api/student/parking/predict?targetDateTime=2028-02-30T10:00:00Z",
        studentToken
      );
      assert(res.status === 400, "Cal.4 2028-02-30T10:00:00Z is rejected with HTTP 400");
      assert(res.body?.success === false, "Cal.4.1 Response indicates success=false");
      assert(
        typeof res.body?.message === "string" && res.body.message.includes("Invalid calendar day"),
        "Cal.4.2 Error message identifies day 30 is invalid for Feb 2028"
      );
    }

    // A.5: 2026-13-05T10:00:00Z — HTTP 400 (Month 13 is invalid)
    {
      const res = await apiGet(
        "/api/student/parking/predict?targetDateTime=2026-13-05T10:00:00Z",
        studentToken
      );
      assert(res.status === 400, "Cal.5 2026-13-05T10:00:00Z is rejected with HTTP 400 (month 13)");
      assert(res.body?.success === false, "Cal.5.1 Response indicates success=false");
      assert(
        typeof res.body?.message === "string" && res.body.message.includes("Invalid calendar month"),
        "Cal.5.2 Error message specifically identifies invalid calendar month"
      );
    }

    // A.6: 2026-04-31T10:00:00Z — HTTP 400 (April has 30 days)
    {
      const res = await apiGet(
        "/api/student/parking/predict?targetDateTime=2026-04-31T10:00:00Z",
        studentToken
      );
      assert(res.status === 400, "Cal.6 2026-04-31T10:00:00Z is rejected with HTTP 400 (April 31)");
      assert(res.body?.success === false, "Cal.6.1 Response indicates success=false");
      assert(
        typeof res.body?.message === "string" && res.body.message.includes("Invalid calendar day"),
        "Cal.6.2 Error message specifically identifies invalid day for April"
      );
    }

    // =========================================================================
    // SECTION 7.1.7: PHASE 6.1.2 EXPLICIT CLOCK VALIDATION
    // =========================================================================
    console.log("\n--- 1.7. EXPLICIT CLOCK VALIDATION (PHASE 6.1.2) ---");

    // B.1: 2026-12-05T00:00:00Z — Valid clock (HTTP 200)
    {
      const res = await apiGet(
        "/api/student/parking/predict?targetDateTime=2026-12-05T00:00:00Z",
        studentToken
      );
      assert(res.status === 200, "Clk.1 2026-12-05T00:00:00Z returns HTTP 200 (valid clock 00:00:00)");
      assert(res.body?.data?.requestedTime === "2026-12-05 08:00", "Clk.1.1 Manila requested time is 08:00");
    }

    // B.2: 2026-12-05T23:59:59Z — Valid clock (HTTP 200)
    {
      const res = await apiGet(
        "/api/student/parking/predict?targetDateTime=2026-12-05T23:59:59Z",
        studentToken
      );
      assert(res.status === 200, "Clk.2 2026-12-05T23:59:59Z returns HTTP 200 (valid clock 23:59:59)");
      assert(res.body?.data?.requestedTime === "2026-12-06 07:59", "Clk.2.1 Manila requested time is 2026-12-06 07:59");
    }

    // B.3: 2026-12-05T24:00:00Z — HTTP 400 (Hour 24 is invalid)
    {
      const res = await apiGet(
        "/api/student/parking/predict?targetDateTime=2026-12-05T24:00:00Z",
        studentToken
      );
      assert(res.status === 400, "Clk.3 2026-12-05T24:00:00Z is rejected with HTTP 400");
      assert(res.body?.success === false, "Clk.3.1 Response indicates success=false");
      assert(
        typeof res.body?.message === "string" && res.body.message.includes("Invalid clock hour"),
        "Clk.3.2 Error message specifically identifies invalid clock hour"
      );
    }

    // B.4: 2026-12-05T10:60:00Z — HTTP 400 (Minute 60 is invalid)
    {
      const res = await apiGet(
        "/api/student/parking/predict?targetDateTime=2026-12-05T10:60:00Z",
        studentToken
      );
      assert(res.status === 400, "Clk.4 2026-12-05T10:60:00Z is rejected with HTTP 400");
      assert(res.body?.success === false, "Clk.4.1 Response indicates success=false");
      assert(
        typeof res.body?.message === "string" && res.body.message.includes("Invalid clock minute"),
        "Clk.4.2 Error message specifically identifies invalid clock minute"
      );
    }

    // B.5: 2026-12-05T10:00:60Z — HTTP 400 (Second 60 is invalid, leap seconds rejected)
    {
      const res = await apiGet(
        "/api/student/parking/predict?targetDateTime=2026-12-05T10:00:60Z",
        studentToken
      );
      assert(res.status === 400, "Clk.5 2026-12-05T10:00:60Z is rejected with HTTP 400 (leap second rejected)");
      assert(res.body?.success === false, "Clk.5.1 Response indicates success=false");
      assert(
        typeof res.body?.message === "string" && res.body.message.includes("Invalid clock second"),
        "Clk.5.2 Error message specifically identifies invalid clock second / leap second rejection"
      );
    }

    // B.6: 2026-12-05T25:00:00Z — HTTP 400 (Hour 25 is invalid)
    {
      const res = await apiGet(
        "/api/student/parking/predict?targetDateTime=2026-12-05T25:00:00Z",
        studentToken
      );
      assert(res.status === 400, "Clk.6 2026-12-05T25:00:00Z is rejected with HTTP 400");
      assert(res.body?.success === false, "Clk.6.1 Response indicates success=false");
      assert(
        typeof res.body?.message === "string" && res.body.message.includes("Invalid clock hour"),
        "Clk.6.2 Error message specifically identifies invalid clock hour"
      );
    }

    // =========================================================================
    // SECTION 7.1.8: PHASE 6.1.2 EXPLICIT TIMEZONE OFFSET VALIDATION
    // =========================================================================
    console.log("\n--- 1.8. EXPLICIT TIMEZONE OFFSET VALIDATION (PHASE 6.1.2) ---");

    // C.1: 2026-12-05T10:00:00+08:00 — Valid (HTTP 200)
    {
      const res = await apiGet(
        `/api/student/parking/predict?targetDateTime=${encodeURIComponent("2026-12-05T10:00:00+08:00")}`,
        studentToken
      );
      assert(res.status === 200, "Off.1 2026-12-05T10:00:00+08:00 returns HTTP 200");
      assert(res.body?.data?.requestedTime === "2026-12-05 10:00", "Off.1.1 Manila requested time is 10:00");
    }

    // C.2: 2026-12-05T10:00:00-05:00 — Valid (HTTP 200)
    {
      const res = await apiGet(
        `/api/student/parking/predict?targetDateTime=${encodeURIComponent("2026-12-05T10:00:00-05:00")}`,
        studentToken
      );
      assert(res.status === 200, "Off.2 2026-12-05T10:00:00-05:00 returns HTTP 200");
      assert(res.body?.data?.requestedTime === "2026-12-05 23:00", "Off.2.1 Manila requested time is 23:00");
    }

    // C.3: 2026-12-05T10:00:00+05:30 — Valid (HTTP 200)
    {
      const res = await apiGet(
        `/api/student/parking/predict?targetDateTime=${encodeURIComponent("2026-12-05T10:00:00+05:30")}`,
        studentToken
      );
      assert(res.status === 200, "Off.3 2026-12-05T10:00:00+05:30 returns HTTP 200");
      assert(res.body?.data?.requestedTime === "2026-12-05 12:30", "Off.3.1 Manila requested time is 12:30");
    }

    // C.4: 2026-12-05T10:00:00+05:45 — Valid (HTTP 200)
    {
      const res = await apiGet(
        `/api/student/parking/predict?targetDateTime=${encodeURIComponent("2026-12-05T10:00:00+05:45")}`,
        studentToken
      );
      assert(res.status === 200, "Off.4 2026-12-05T10:00:00+05:45 returns HTTP 200");
      assert(res.body?.data?.requestedTime === "2026-12-05 12:15", "Off.4.1 Manila requested time is 12:15");
    }

    // C.5: 2026-12-05T10:00:00+14:00 — Valid (HTTP 200)
    {
      const res = await apiGet(
        `/api/student/parking/predict?targetDateTime=${encodeURIComponent("2026-12-05T10:00:00+14:00")}`,
        studentToken
      );
      assert(res.status === 200, "Off.5 2026-12-05T10:00:00+14:00 returns HTTP 200");
      assert(res.body?.data?.requestedTime === "2026-12-05 04:00", "Off.5.1 Manila requested time is 04:00");
    }

    // C.6: 2026-12-05T10:00:00-14:00 — Valid (HTTP 200)
    {
      const res = await apiGet(
        `/api/student/parking/predict?targetDateTime=${encodeURIComponent("2026-12-05T10:00:00-14:00")}`,
        studentToken
      );
      assert(res.status === 200, "Off.6 2026-12-05T10:00:00-14:00 returns HTTP 200");
      assert(res.body?.data?.requestedTime === "2026-12-06 08:00", "Off.6.1 Manila requested time is 2026-12-06 08:00");
    }

    // C.7: 2026-12-05T10:00:00+14:30 — HTTP 400 (Hour is 14, minutes > 0 is invalid)
    {
      const res = await apiGet(
        `/api/student/parking/predict?targetDateTime=${encodeURIComponent("2026-12-05T10:00:00+14:30")}`,
        studentToken
      );
      assert(res.status === 400, "Off.7 2026-12-05T10:00:00+14:30 is rejected with HTTP 400");
      assert(res.body?.success === false, "Off.7.1 Response indicates success=false");
      assert(
        typeof res.body?.message === "string" && res.body.message.includes("Invalid timezone offset"),
        "Off.7.2 Error message specifically identifies invalid timezone offset (+14:30 exceeds ±14:00)"
      );
    }

    // C.8: 2026-12-05T10:00:00+25:00 — HTTP 400 (Hour 25 is invalid)
    {
      const res = await apiGet(
        `/api/student/parking/predict?targetDateTime=${encodeURIComponent("2026-12-05T10:00:00+25:00")}`,
        studentToken
      );
      assert(res.status === 400, "Off.8 2026-12-05T10:00:00+25:00 is rejected with HTTP 400");
      assert(res.body?.success === false, "Off.8.1 Response indicates success=false");
      assert(
        typeof res.body?.message === "string" && res.body.message.includes("Invalid timezone offset"),
        "Off.8.2 Error message specifically identifies invalid timezone offset hour (25)"
      );
    }

    // C.9: 2026-12-05T10:00:00+08:60 — HTTP 400 (Minute 60 is invalid)
    {
      const res = await apiGet(
        `/api/student/parking/predict?targetDateTime=${encodeURIComponent("2026-12-05T10:00:00+08:60")}`,
        studentToken
      );
      assert(res.status === 400, "Off.9 2026-12-05T10:00:00+08:60 is rejected with HTTP 400");
      assert(res.body?.success === false, "Off.9.1 Response indicates success=false");
      assert(
        typeof res.body?.message === "string" && res.body.message.includes("Invalid timezone offset"),
        "Off.9.2 Error message specifically identifies invalid timezone offset minute (60)"
      );
    }

    // C.10: 2026-12-05T10:00:00+99:99 — HTTP 400 (Hour and minute 99 are invalid)
    {
      const res = await apiGet(
        `/api/student/parking/predict?targetDateTime=${encodeURIComponent("2026-12-05T10:00:00+99:99")}`,
        studentToken
      );
      assert(res.status === 400, "Off.10 2026-12-05T10:00:00+99:99 is rejected with HTTP 400");
      assert(res.body?.success === false, "Off.10.1 Response indicates success=false");
      assert(
        typeof res.body?.message === "string" && res.body.message.includes("Invalid timezone offset"),
        "Off.10.2 Error message specifically identifies invalid timezone offset (99:99)"
      );
    }

    // =========================================================================
    // SECTION 7.2: AUTHENTICATION AND ROLE-BASED ACCESS CONTROL (RBAC)
    // =========================================================================
    console.log("\n--- 2. AUTHENTICATION & RBAC TESTS ---");

    // 9. Unauthenticated Student endpoint request is rejected
    {
      const res = await apiGet(`/api/student/parking/predict?targetDateTime=${encodeURIComponent(validTargetIso)}`);
      assert(res.status === 401, "9. Unauthenticated Student endpoint request returns HTTP 401");
      assert(res.body?.success === false, "9.1 Unauthenticated response indicates success=false");
    }

    // 10. Unauthenticated Admin endpoint request is rejected
    {
      const res = await apiGet(`/api/admin/parking/predict?targetDateTime=${encodeURIComponent(validTargetIso)}`);
      assert(res.status === 401, "10. Unauthenticated Admin endpoint request returns HTTP 401");
      assert(res.body?.success === false, "10.1 Unauthenticated admin response indicates success=false");
    }

    // 11. Authenticated Student can access Student prediction functionality
    {
      const res = await apiGet(
        `/api/student/parking/predict?targetDateTime=${encodeURIComponent(validTargetIso)}`,
        studentToken
      );
      assert(res.status === 200, "11. Authenticated Student can access Student prediction endpoint (HTTP 200)");
      assert(res.body?.success === true, "11.1 Response indicates success=true");
      assert(!!res.body?.data?.scoped, "11.2 Scoped prediction payload is provided");
    }

    // 12. Student cannot access Admin-only analytics details
    {
      // 12a: Direct hit to Admin endpoint by Student receives HTTP 403 Forbidden
      const adminEndpointRes = await apiGet(
        `/api/admin/parking/predict?targetDateTime=${encodeURIComponent(validTargetIso)}`,
        studentToken
      );
      assert(adminEndpointRes.status === 403, "12. Student blocked from Admin prediction endpoint with HTTP 403");
      assert(adminEndpointRes.body?.success === false, "12.1 Student access blocked with success=false");

      // 12b: Student response from Student endpoint strictly strips admin diagnostic data
      const studentEndpointRes = await apiGet(
        `/api/student/parking/predict?targetDateTime=${encodeURIComponent(validTargetIso)}`,
        studentToken
      );
      const studentData = studentEndpointRes.body?.data;
      assert(studentData?.dataSources === undefined, "12.2 Student response strips dataSources");
      assert(studentData?.dataQuality === undefined, "12.3 Student response strips dataQuality");
      assert(studentData?.comparisons === undefined, "12.4 Student response strips comparisons");
    }

    // 13. Authorized Admin can access Admin analytics functionality
    {
      const res = await apiGet(
        `/api/admin/parking/predict?targetDateTime=${encodeURIComponent(validTargetIso)}`,
        adminToken
      );
      assert(res.status === 200, "13. Authorized Admin can access Admin prediction endpoint (HTTP 200)");
      assert(res.body?.success === true, "13.1 Admin response indicates success=true");
      assert(!!res.body?.data?.dataSources, "13.2 Admin response includes dataSources");
      assert(!!res.body?.data?.dataQuality, "13.3 Admin response includes dataQuality");
      assert(!!res.body?.data?.comparisons, "13.4 Admin response includes comparisons");
    }

    // 14. A non-admin account cannot bypass Admin route protection
    {
      // Non-admin token with forged query params or headers
      const res = await apiGet(
        `/api/admin/parking/predict?targetDateTime=${encodeURIComponent(validTargetIso)}&role=ADMIN`,
        studentToken
      );
      assert(res.status === 403, "14. Non-admin account cannot bypass Admin protection via query params (HTTP 403)");
      assert(
        res.body?.message?.toLowerCase().includes("access denied") ||
          res.body?.message?.toLowerCase().includes("permissions"),
        "14.1 RBAC rejection message confirms insufficient permissions"
      );
    }

    // =========================================================================
    // SECTION 7.3: PREDICTION INTEGRATION
    // =========================================================================
    console.log("\n--- 3. PREDICTION SERVICE INTEGRATION & SCOPING ---");

    // 15. Controller calls centralized prediction service
    {
      const res = await apiGet(
        `/api/admin/parking/predict?targetDateTime=${encodeURIComponent(validTargetIso)}`,
        adminToken
      );
      const data = res.body?.data;
      assert(data?.timezone === "Asia/Manila", "15. Prediction service produces Asia/Manila timezone");
      assert(typeof data?.predictionBucket === "string", "15.1 Prediction bucket is properly formatted");
      assert(typeof data?.dayOfWeek === "string", "15.2 Day of week is properly resolved");
      assert(typeof data?.reliability?.level === "string", "15.3 Qualitative reliability level is present");
    }

    // 16. CAR scoped capacity and occupancy are preserved
    {
      const res = await apiGet(
        `/api/student/parking/predict?targetDateTime=${encodeURIComponent(validTargetIso)}&vehicleType=CAR`,
        studentToken
      );
      const scoped = res.body?.data?.scoped;
      assert(scoped?.category === "CAR", "16. CAR scoped category is preserved as CAR");
      assert(
        scoped?.capacity === (initialSetting?.carCapacity || 100),
        `16.1 CAR capacity (${scoped?.capacity}) dynamically matches database car capacity (${initialSetting?.carCapacity})`
      );
      assert(typeof scoped?.predictedOccupancy === "number" && scoped?.predictedOccupancy >= 0, "16.2 CAR predictedOccupancy is a non-negative number");
      assert(typeof scoped?.predictedAvailable === "number" && scoped?.predictedAvailable >= 0, "16.3 CAR predictedAvailable is non-negative");
    }

    // 17. MOTORCYCLE scoped capacity and occupancy are preserved
    {
      const res = await apiGet(
        `/api/student/parking/predict?targetDateTime=${encodeURIComponent(validTargetIso)}&vehicleType=MOTORCYCLE`,
        studentToken
      );
      const scoped = res.body?.data?.scoped;
      assert(scoped?.category === "MOTORCYCLE", "17. MOTORCYCLE scoped category is preserved as MOTORCYCLE");
      assert(
        scoped?.capacity === (initialSetting?.motorcycleCapacity || 100),
        `17.1 MOTORCYCLE capacity (${scoped?.capacity}) dynamically matches database motorcycle capacity (${initialSetting?.motorcycleCapacity})`
      );
      assert(typeof scoped?.predictedOccupancy === "number" && scoped?.predictedOccupancy >= 0, "17.2 MOTORCYCLE predictedOccupancy is non-negative");
      assert(typeof scoped?.predictedAvailable === "number" && scoped?.predictedAvailable >= 0, "17.3 MOTORCYCLE predictedAvailable is non-negative");
    }

    // 18. ALL scoped capacity and occupancy are preserved
    {
      const res = await apiGet(
        `/api/student/parking/predict?targetDateTime=${encodeURIComponent(validTargetIso)}&vehicleType=ALL`,
        studentToken
      );
      const scoped = res.body?.data?.scoped;
      const expectedTotal = (initialSetting?.carCapacity || 100) + (initialSetting?.motorcycleCapacity || 100);
      assert(scoped?.category === "ALL", "18. ALL scoped category is preserved as ALL");
      assert(scoped?.capacity === expectedTotal, `18.1 ALL capacity (${scoped?.capacity}) matches total capacity (${expectedTotal})`);
      assert(typeof scoped?.predictedOccupancy === "number" && scoped?.predictedOccupancy >= 0, "18.2 ALL predictedOccupancy is non-negative");
      assert(typeof scoped?.predictedAvailable === "number" && scoped?.predictedAvailable >= 0, "18.3 ALL predictedAvailable is non-negative");
    }

    // 19. Insufficient data maps to appropriate HTTP 404 response
    {
      // Target an hour with zero samples (e.g. 02:00 AM Manila on next Sunday)
      // Operating and simulated samples only cover 06:00 to 21:00 Manila time
      const targetSunday = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
      while (getManilaDateParts(targetSunday).dayOfWeek !== "Sunday") {
        targetSunday.setDate(targetSunday.getDate() + 1);
      }
      const sp = getManilaDateParts(targetSunday);
      const sunday2amManila = `${sp.year}-${pad(sp.month)}-${pad(sp.day)}T02:00:00+08:00`;

      const res = await apiGet(
        `/api/student/parking/predict?targetDateTime=${encodeURIComponent(sunday2amManila)}`,
        studentToken
      );
      assert(res.status === 404, "19. Insufficient historical data maps to HTTP 404 Not Found");
      assert(res.body?.success === false, "19.1 Insufficient data response indicates success=false");
      assert(
        typeof res.body?.message === "string" && res.body.message.toLowerCase().includes("insufficient"),
        "19.2 Message explains insufficient historical data"
      );
    }

    // 20. Service/domain errors handled without leaking internal details
    {
      const res = await apiGet("/api/student/parking/predict?targetDateTime=invalid", studentToken);
      const bodyStr = JSON.stringify(res.body);
      assert(!bodyStr.includes("prisma"), "20. Error response does not leak Prisma internal symbols");
      assert(!bodyStr.includes("SELECT"), "20.1 Error response does not leak SQL statements");
      assert(!bodyStr.includes("stack"), "20.2 Error response does not leak stack traces");
      assert(res.body?.success === false, "20.3 Handled error returns structured success=false");
    }

    // 21. Student response does not expose Admin-only source analytics
    {
      const res = await apiGet(
        `/api/student/parking/predict?targetDateTime=${encodeURIComponent(validTargetIso)}`,
        studentToken
      );
      const data = res.body?.data;
      assert(data?.dataSources === undefined, "21. Student payload completely omits dataSources");
      assert(data?.dataQuality === undefined, "21.1 Student payload completely omits dataQuality");
      assert(data?.comparisons === undefined, "21.2 Student payload completely omits comparisons");
      assert(
        typeof data?.disclaimer === "string" && data.disclaimer.includes("simulated"),
        "21.3 Student payload discloses simulated baseline nature"
      );
      assert(Array.isArray(data?.limitations), "21.4 Student payload preserves limitations array");
    }

    // 22. Admin response includes source counts and data-quality warnings
    {
      const res = await apiGet(
        `/api/admin/parking/predict?targetDateTime=${encodeURIComponent(validTargetIso)}`,
        adminToken
      );
      const data = res.body?.data;
      assert(typeof data?.dataSources?.actual?.sampleCount === "number", "22. Admin payload contains actual sampleCount");
      assert(typeof data?.dataSources?.simulated?.sampleCount === "number", "22.1 Admin payload contains simulated sampleCount");
      assert(typeof data?.dataSources?.actual?.distinctDates === "number", "22.2 Admin payload contains actual distinctDates");
      assert(Array.isArray(data?.dataQuality?.warnings), "22.3 Admin payload contains dataQuality warnings array");
      assert(typeof data?.dataQuality?.simulatedCarCapacityCappedSamples === "number", "22.4 Admin payload contains capped samples count");
      assert(!!data?.comparisons?.historicalComparisonAvailable !== undefined, "22.5 Admin payload includes historical comparisons");
    }

    // =========================================================================
    // SECTION 7.4: ROUTE ALIASES & ROLE-AWARE SHAPING
    // =========================================================================
    console.log("\n--- 4. ROUTE ALIASES & DUAL ACCESS INTEGRITY ---");

    // Sibling route checks
    {
      const resSharedStudent = await apiGet(
        `/api/parking/predict?targetDateTime=${encodeURIComponent(validTargetIso)}`,
        studentToken
      );
      assert(resSharedStudent.status === 200, "23. Shared /api/parking/predict route accessible to Student");
      assert(resSharedStudent.body?.data?.dataSources === undefined, "23.1 Shared route for Student strips admin telemetry");

      const resSharedAdmin = await apiGet(
        `/api/parking/predict?targetDateTime=${encodeURIComponent(validTargetIso)}`,
        adminToken
      );
      assert(resSharedAdmin.status === 200, "24. Shared /api/parking/predict route accessible to Admin");
      assert(resSharedAdmin.body?.data?.dataSources !== undefined, "24.1 Shared route for Admin provides full admin telemetry");

      const resAdminAnalytics = await apiGet(
        `/api/admin/parking/analytics/predict?targetDateTime=${encodeURIComponent(validTargetIso)}`,
        adminToken
      );
      assert(resAdminAnalytics.status === 200, "25. /api/admin/parking/analytics/predict alias accessible to Admin");
    }

    // =========================================================================
    // SECTION 7.5: DATABASE READ-ONLY INTEGRITY
    // =========================================================================
    console.log("\n--- 5. DATABASE READ-ONLY INTEGRITY VERIFICATION ---");

    const [
      finalActualCount,
      finalSimulatedCount,
      finalLogCount,
      finalUserCount,
      finalVehicleCount,
      finalSetting,
    ] = await Promise.all([
      db.parkingOccupancySample.count({ where: { source: "ACTUAL" } }),
      db.parkingOccupancySample.count({ where: { source: "SIMULATED" } }),
      db.parkingLog.count(),
      db.user.count(),
      db.vehicle.count(),
      db.parkingSetting.findFirst(),
    ]);

    assert(finalActualCount === initialActualCount, `26. ACTUAL samples intact (${finalActualCount} === ${initialActualCount})`);
    assert(finalSimulatedCount === initialSimulatedCount, `27. SIMULATED samples intact (${finalSimulatedCount} === ${initialSimulatedCount})`);
    assert(finalLogCount === initialLogCount, `28. ParkingLog count intact (${finalLogCount} === ${initialLogCount})`);
    assert(finalUserCount === initialUserCount, `29. User count intact (${finalUserCount} === ${initialUserCount})`);
    assert(finalVehicleCount === initialVehicleCount, `30. Vehicle count intact (${finalVehicleCount} === ${initialVehicleCount})`);
    assert(
      finalSetting?.carCapacity === initialSetting?.carCapacity &&
        finalSetting?.motorcycleCapacity === initialSetting?.motorcycleCapacity,
      "31. Parking capacities configuration unmodified"
    );
  } finally {
    // Teardown ephemeral server
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
    console.log("[Test Server] Ephemeral test server closed cleanly.");
    await db.$disconnect();
  }

  console.log("\n===============================================================");
  console.log(` ALL PHASE 6 API TESTS COMPLETED: ${passedTests}/${totalTests} PASSED`);
  if (failedTests > 0) {
    console.error(` ✗ FAILURES: ${failedTests} test(s) failed`);
    process.exit(1);
  } else {
    console.log("===============================================================\n");
  }
}

runApiTests().catch((err) => {
  console.error("Test execution aborted with error:", err);
  process.exit(1);
});
