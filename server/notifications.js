// Pure, dependency-free helpers for the read-only /api/admin/notifications endpoint.
// Kept separate from server.ts so the auth check and the status-to-summary
// mapping can be unit-tested without Firebase or Express.
//
// This module NEVER reads or writes Firestore and NEVER touches the network.
// server.ts fetches the raw documents (Firebase Admin SDK) and hands plain
// objects to buildNotificationsPayload().

import crypto from "crypto";

// --- Status model (matches the values used throughout src/) ---------------

// Trip statuses that count as "live" and are tallied in the summary.
// completed / cancelled are intentionally excluded.
export const ACTIVE_STATUSES = [
  "requested",
  "pending",
  "allocated",
  "dispatched",
  "driver_started",
  "started",
  "in_progress",
  "driver_ended",
];

// Which trip statuses map to which summary label.
const SUMMARY_BUCKETS = [
  ["Waiting for vehicle", ["requested", "pending"]],
  ["Allocated", ["allocated"]],
  ["Dispatched", ["dispatched"]],
  ["On trip", ["driver_started", "started", "in_progress"]],
  ["Trip ended", ["driver_ended"]],
];

// Event type -> short id suffix, so an event's id is stable across calls.
const EVENT_ID_SUFFIX = {
  booking_requested: "requested",
  booking_allocated: "allocated",
  trip_started: "started",
  trip_completed: "completed",
  booking_cancelled: "cancelled",
};

const EVENT_WINDOW_MS = 48 * 60 * 60 * 1000;
const MAX_EVENTS = 100;
const MAX_MESSAGE_LEN = 140;

// --- Auth -----------------------------------------------------------------

// Constant-time comparison of two API keys. Surrounding whitespace (spaces,
// tabs, trailing newlines — common when a key is pasted into a host env var)
// is stripped from both sides first, so a stray newline no longer causes a
// silent 401. Returns false (without leaking timing) when either value is
// missing or, after trimming, the lengths differ.
export function keyMatches(provided, expected) {
  if (typeof provided !== "string" || typeof expected !== "string") return false;
  const p = provided.trim();
  const e = expected.trim();
  if (e.length === 0) return false;
  const a = Buffer.from(p, "utf8");
  const b = Buffer.from(e, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// --- Time helpers ---------------------------------------------------------

// Coerce the many timestamp shapes this app stores into epoch milliseconds.
// Handles: Firestore Timestamp (toMillis / {_seconds,_nanoseconds}), epoch
// numbers (ms or s), ISO strings, and Date. Returns null when not usable.
export function coerceMillis(value) {
  if (value == null) return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    // Values below ~1e12 are almost certainly seconds, not milliseconds.
    return value < 1e12 ? Math.round(value * 1000) : Math.round(value);
  }
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isNaN(t) ? null : t;
  }
  if (typeof value.toMillis === "function") {
    try {
      return value.toMillis();
    } catch {
      return null;
    }
  }
  if (typeof value._seconds === "number") {
    return value._seconds * 1000 + Math.round((value._nanoseconds || 0) / 1e6);
  }
  if (typeof value === "string") {
    const t = Date.parse(value);
    return Number.isNaN(t) ? null : t;
  }
  return null;
}

export function toIso(millis) {
  if (millis == null) return null;
  return new Date(millis).toISOString().replace(/\.\d{3}Z$/, "Z");
}

// "2026-12-18" + "09:00" -> "18 Dec 09:00" (falls back gracefully).
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function formatWhen(requestedDate, requestedStartTime) {
  let datePart = "";
  const m = typeof requestedDate === "string" && requestedDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) {
    const day = parseInt(m[3], 10);
    const monthIdx = parseInt(m[2], 10) - 1;
    datePart = MONTHS[monthIdx] ? `${day} ${MONTHS[monthIdx]}` : requestedDate;
  } else if (requestedDate) {
    datePart = String(requestedDate);
  }
  const timePart = requestedStartTime ? String(requestedStartTime) : "";
  return [datePart, timePart].filter(Boolean).join(" ");
}

// --- Message helpers ------------------------------------------------------

// Booking reference: first 8 characters of the id, uppercased (same shape
// the SMS flow shows passengers).
export function tripRef(id) {
  return String(id || "").slice(0, 8).toUpperCase() || "UNKNOWN";
}

// First name only — never a full name, phone, email or id.
export function firstName(name) {
  if (!name) return "";
  return String(name).trim().split(/\s+/)[0] || "";
}

function clamp(text) {
  const t = String(text).replace(/\s+/g, " ").trim();
  if (t.length <= MAX_MESSAGE_LEN) return t;
  return t.slice(0, MAX_MESSAGE_LEN - 1).trimEnd() + "\u2026";
}

function route(trip) {
  const from = trip.pickupAddress || "Pickup";
  const to = trip.dropoffAddress || trip.returnLocations || "Destination";
  return { from, to };
}

function vehicleLabel(trip) {
  return trip.vehicleName || trip.vehicleReg || trip.vehicleRegistration || "";
}

// Build the human-readable, read-aloud-safe message for an event.
// No phone numbers, emails, id numbers or GPS — first names only.
export function messageFor(type, trip) {
  const ref = tripRef(trip.id);
  const { from, to } = route(trip);
  const when = formatWhen(trip.requestedDate, trip.requestedStartTime);
  const veh = vehicleLabel(trip);
  const whenSuffix = when ? `, ${when}` : "";

  switch (type) {
    case "booking_requested":
      return clamp(`New booking ${ref}: ${from} to ${to}${whenSuffix}`);
    case "booking_allocated":
      return clamp(
        `Booking ${ref} allocated${veh ? ` to ${veh}` : ""}: ${from} to ${to}`
      );
    case "trip_started":
      return clamp(`Trip ${ref} started: ${from} to ${to}${veh ? `, ${veh}` : ""}`);
    case "trip_completed":
      return clamp(`Trip ${ref} completed: ${from} to ${to}${veh ? `, ${veh}` : ""}`);
    case "booking_cancelled":
      return clamp(`Booking ${ref} cancelled: ${from} to ${to}`);
    default:
      return clamp(`Booking ${ref}: ${from} to ${to}`);
  }
}

// --- Summary --------------------------------------------------------------

// Live counts of trips by bucket + available vehicles. `trips` is the set of
// currently-active trips; `vehiclesAvailable` is a plain count.
export function summarize(trips, vehiclesAvailable) {
  const summary = {};
  for (const [label] of SUMMARY_BUCKETS) summary[label] = 0;

  const bucketByStatus = {};
  for (const [label, statuses] of SUMMARY_BUCKETS) {
    for (const s of statuses) bucketByStatus[s] = label;
  }

  for (const trip of trips || []) {
    const label = bucketByStatus[trip && trip.status];
    if (label) summary[label] += 1;
  }

  summary["Vehicles available"] = Math.max(0, Number(vehiclesAvailable) || 0);
  return summary;
}

// --- Events ---------------------------------------------------------------

// Pick the timestamp (ms) that best represents when a milestone happened,
// falling back to createdAt per spec.
function milestoneMillis(trip, primaryFields) {
  for (const field of primaryFields) {
    const ms = coerceMillis(trip[field]);
    if (ms != null) return ms;
  }
  return coerceMillis(trip.createdAt);
}

const TERMINAL_OR_STARTED = ["driver_started", "started", "in_progress", "driver_ended", "completed"];
const ALLOCATED_ONWARD = ["allocated", "dispatched", ...TERMINAL_OR_STARTED];

// Derive the milestone events a trip has reached. Each candidate carries its
// own timestamp; the caller filters to the 48h window.
function eventsForTrip(trip) {
  const out = [];
  const status = trip.status;
  const id = trip.id;

  const push = (type, ms) => {
    if (ms == null) return;
    out.push({
      id: `booking-${id}-${EVENT_ID_SUFFIX[type]}`,
      time: toIso(ms),
      _ms: ms,
      type,
      message: messageFor(type, trip),
    });
  };

  // Every trip was requested.
  push("booking_requested", milestoneMillis(trip, ["createdAt"]));

  if (ALLOCATED_ONWARD.includes(status)) {
    push("booking_allocated", milestoneMillis(trip, ["allocatedAt"]));
  }
  if (TERMINAL_OR_STARTED.includes(status)) {
    push("trip_started", milestoneMillis(trip, ["pickupTime"]));
  }
  if (status === "completed") {
    push("trip_completed", milestoneMillis(trip, ["dropoffTime", "updatedAt"]));
  }
  if (status === "cancelled") {
    push("booking_cancelled", milestoneMillis(trip, ["cancelledAt", "updatedAt"]));
  }
  return out;
}

// Build the events list: everything that happened in the last 48h, newest
// first, de-duplicated by id, capped at 100.
export function buildEvents(trips, nowMs) {
  const now = nowMs == null ? Date.now() : nowMs;
  const cutoff = now - EVENT_WINDOW_MS;
  const byId = new Map();

  for (const trip of trips || []) {
    if (!trip || !trip.id) continue;
    for (const ev of eventsForTrip(trip)) {
      if (ev._ms == null || ev._ms < cutoff || ev._ms > now + 60_000) continue;
      // De-dupe (trip can appear in more than one source query).
      const existing = byId.get(ev.id);
      if (!existing || ev._ms >= existing._ms) byId.set(ev.id, ev);
    }
  }

  return [...byId.values()]
    .sort((a, b) => b._ms - a._ms)
    .slice(0, MAX_EVENTS)
    .map(({ _ms, ...rest }) => rest);
}

// --- Top-level payload ----------------------------------------------------

// activeTrips  : currently-active trips (status in ACTIVE_STATUSES) — summary
// recentTrips  : trips touched/created in the last 48h — events
// vehiclesAvailable : count of vehicles with status === "available"
export function buildNotificationsPayload({ activeTrips, recentTrips, vehiclesAvailable, nowMs }) {
  const now = nowMs == null ? Date.now() : nowMs;
  return {
    generated_at: toIso(now),
    summary: summarize(activeTrips, vehiclesAvailable),
    events: buildEvents(recentTrips, now),
  };
}
