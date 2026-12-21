// Run with:  node --test server/notifications.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  keyMatches,
  summarize,
  buildEvents,
  buildNotificationsPayload,
  tripRef,
  messageFor,
  coerceMillis,
} from "./notifications.js";

// --- Auth check -----------------------------------------------------------

test("keyMatches accepts the correct key", () => {
  assert.equal(keyMatches("s3cret-key", "s3cret-key"), true);
});

test("keyMatches rejects a wrong key of equal length", () => {
  assert.equal(keyMatches("s3cret-kez", "s3cret-key"), false);
});

test("keyMatches rejects wrong length, missing, and empty keys", () => {
  assert.equal(keyMatches("short", "s3cret-key"), false);
  assert.equal(keyMatches("", "s3cret-key"), false);
  assert.equal(keyMatches(undefined, "s3cret-key"), false);
  assert.equal(keyMatches("anything", ""), false); // unconfigured key never matches
  assert.equal(keyMatches(null, null), false);
});

test("keyMatches ignores surrounding whitespace on either side", () => {
  assert.equal(keyMatches("s3cret-key\n", "s3cret-key"), true); // trailing newline from env paste
  assert.equal(keyMatches("s3cret-key", "s3cret-key\n"), true);
  assert.equal(keyMatches("  s3cret-key  ", "s3cret-key"), true);
  assert.equal(keyMatches("s3cret-key", " s3cret-key\t"), true);
  assert.equal(keyMatches("   ", "s3cret-key"), false); // whitespace-only is still wrong
  assert.equal(keyMatches("s3cret-key", "   "), false); // trims to empty => unconfigured
});

// --- Status -> summary mapping -------------------------------------------

test("summarize maps every status to the right bucket", () => {
  const trips = [
    { status: "requested" },
    { status: "pending" },
    { status: "pending" },
    { status: "allocated" },
    { status: "dispatched" },
    { status: "driver_started" },
    { status: "started" },
    { status: "in_progress" },
    { status: "driver_ended" },
    // excluded from the summary:
    { status: "completed" },
    { status: "cancelled" },
    { status: "unknown_future_status" },
  ];
  const summary = summarize(trips, 4);
  assert.deepEqual(summary, {
    "Waiting for vehicle": 3, // requested + 2 pending
    Allocated: 1,
    Dispatched: 1,
    "On trip": 3, // driver_started + started + in_progress
    "Trip ended": 1, // driver_ended
    "Vehicles available": 4,
  });
});

test("summarize zero-fills and coerces a bad vehicle count", () => {
  const summary = summarize([], "nope");
  assert.deepEqual(summary, {
    "Waiting for vehicle": 0,
    Allocated: 0,
    Dispatched: 0,
    "On trip": 0,
    "Trip ended": 0,
    "Vehicles available": 0,
  });
});

// --- tripRef / messages ---------------------------------------------------

test("tripRef is the first 8 chars, uppercased", () => {
  assert.equal(tripRef("ab12cd34ef56"), "AB12CD34");
  assert.equal(tripRef(""), "UNKNOWN");
});

test("messages are readable, within 140 chars, and leak no PII", () => {
  const trip = {
    id: "ab12cd34ef56",
    pickupAddress: "Head Office",
    dropoffAddress: "Airport",
    requestedDate: "2026-12-18",
    requestedStartTime: "09:00",
    vehicleName: "KL-1234",
    passengerName: "Nimal Perera",
    passengerPhone: "0771234567",
  };
  const msg = messageFor("booking_requested", trip);
  assert.equal(msg, "New booking AB12CD34: Head Office to Airport, 18 Dec 09:00");
  assert.ok(msg.length <= 140);
  assert.ok(!msg.includes("0771234567"));

  assert.ok(messageFor("trip_started", trip).includes("KL-1234"));
  assert.ok(messageFor("booking_cancelled", trip).startsWith("Booking AB12CD34 cancelled"));
});

// --- coerceMillis ---------------------------------------------------------

test("coerceMillis handles Timestamp-like, ms, seconds, ISO and Date", () => {
  assert.equal(coerceMillis({ toMillis: () => 1700000000000 }), 1700000000000);
  assert.equal(coerceMillis({ _seconds: 1700000000, _nanoseconds: 0 }), 1700000000000);
  assert.equal(coerceMillis(1700000000000), 1700000000000); // ms
  assert.equal(coerceMillis(1700000000), 1700000000000); // seconds -> ms
  assert.equal(coerceMillis("2026-12-17T10:30:00Z"), Date.parse("2026-12-17T10:30:00Z"));
  assert.equal(coerceMillis(null), null);
  assert.equal(coerceMillis("not a date"), null);
});

// --- events window + ids --------------------------------------------------

test("buildEvents keeps only the last 48h, newest first, stable ids", () => {
  const now = Date.parse("2026-12-17T10:30:00Z");
  const hoursAgo = (h) => now - h * 3600 * 1000;

  const trips = [
    // Requested 3 days ago but completed 1h ago: only the completion is in window.
    {
      id: "old1pqrs",
      status: "completed",
      pickupAddress: "A",
      dropoffAddress: "B",
      createdAt: { toMillis: () => hoursAgo(72) },
      dropoffTime: hoursAgo(1),
    },
    // Requested 2h ago, still pending.
    {
      id: "new2wxyz",
      status: "pending",
      pickupAddress: "C",
      dropoffAddress: "D",
      createdAt: { toMillis: () => hoursAgo(2) },
    },
    // Cancelled 10h ago.
    {
      id: "can3lmno",
      status: "cancelled",
      pickupAddress: "E",
      dropoffAddress: "F",
      createdAt: { toMillis: () => hoursAgo(80) },
      updatedAt: { toMillis: () => hoursAgo(10) },
    },
  ];

  const events = buildEvents(trips, now);
  const ids = events.map((e) => e.id);

  assert.equal(events.length, 3);
  assert.ok(ids.includes("booking-new2wxyz-requested"));
  assert.ok(ids.includes("booking-old1pqrs-completed"));
  assert.ok(ids.includes("booking-can3lmno-cancelled"));
  // The 3-days-ago "requested" of old1 must be excluded.
  assert.ok(!ids.includes("booking-old1pqrs-requested"));
  // Newest first.
  const times = events.map((e) => Date.parse(e.time));
  for (let i = 1; i < times.length; i++) assert.ok(times[i - 1] >= times[i]);
});

test("buildEvents de-duplicates a trip seen in two source queries", () => {
  const now = Date.now();
  const trip = {
    id: "dup1abcd",
    status: "pending",
    pickupAddress: "A",
    dropoffAddress: "B",
    createdAt: { toMillis: () => now - 3600 * 1000 },
  };
  const events = buildEvents([trip, { ...trip }], now);
  assert.equal(events.filter((e) => e.id === "booking-dup1abcd-requested").length, 1);
});

// --- full payload shape ---------------------------------------------------

test("buildNotificationsPayload has the documented shape", () => {
  const now = Date.parse("2026-12-17T10:30:00Z");
  const payload = buildNotificationsPayload({
    activeTrips: [{ status: "pending" }, { status: "in_progress" }],
    recentTrips: [
      {
        id: "zz99trip",
        status: "pending",
        pickupAddress: "A",
        dropoffAddress: "B",
        createdAt: { toMillis: () => now - 1000 },
      },
    ],
    vehiclesAvailable: 2,
    nowMs: now,
  });
  assert.equal(payload.generated_at, "2026-12-17T10:30:00Z");
  assert.equal(payload.summary["Waiting for vehicle"], 1);
  assert.equal(payload.summary["On trip"], 1);
  assert.equal(payload.summary["Vehicles available"], 2);
  assert.equal(payload.events.length, 1);
  assert.equal(payload.events[0].type, "booking_requested");
});
