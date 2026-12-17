import express from "express";
import { createServer as createViteServer } from "vite";
import path from "path";
import http from "http";
import fs from "fs";
// @ts-ignore
import admin from "firebase-admin";
// @ts-ignore
import { sendSms, bookingMsg } from "./server/sms.js";
// @ts-ignore
import { ACTIVE_STATUSES, keyMatches, buildNotificationsPayload } from "./server/notifications.js";

// Firebase project details, used to verify callers and read their role
let firebaseConfig: any = {};
try {
  firebaseConfig = JSON.parse(fs.readFileSync(path.join(process.cwd(), "firebase-applet-config.json"), "utf8"));
} catch (err) {
  console.warn("Notice: Firebase config not loaded:", err);
}

// Lazily initialise the Firebase Admin SDK for server-side, read-only Firestore
// access (used only by /api/admin/notifications). Credentials come from, in order:
//   1. FIREBASE_SERVICE_ACCOUNT  — a service-account JSON string, or
//   2. Application Default Credentials (the Cloud Run service account).
// The project id falls back to firebase-applet-config.json.
let _adminDb: admin.firestore.Firestore | null = null;
function getAdminDb(): admin.firestore.Firestore {
  if (_adminDb) return _adminDb;
  if (!admin.apps.length) {
    const projectId = firebaseConfig.projectId;
    const saJson = process.env.FIREBASE_SERVICE_ACCOUNT || process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
    if (saJson) {
      const creds = JSON.parse(saJson);
      admin.initializeApp({
        credential: admin.credential.cert(creds),
        projectId: creds.project_id || projectId,
      });
    } else {
      admin.initializeApp({ projectId });
    }
  }
  _adminDb = admin.firestore();
  return _adminDb;
}

// Gather the data the notifications endpoint needs, read-only. Three small
// reads: active trips (summary), recently-touched trips (events), and the
// count of available vehicles.
async function gatherNotifications() {
  const db = getAdminDb();
  const nowMs = Date.now();
  const cutoff = admin.firestore.Timestamp.fromMillis(nowMs - 48 * 60 * 60 * 1000);

  const docData = (snap: FirebaseFirestore.QuerySnapshot) =>
    snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }));

  const [activeSnap, byUpdated, byCreated, vehiclesSnap] = await Promise.all([
    db.collection("trips").where("status", "in", ACTIVE_STATUSES).get(),
    db.collection("trips").where("updatedAt", ">=", cutoff).get().catch(() => null),
    db.collection("trips").where("createdAt", ">=", cutoff).get().catch(() => null),
    db.collection("vehicles").where("status", "==", "available").get(),
  ]);

  // Merge the two recent-trip queries by id (a trip can match both).
  const recentById = new Map<string, any>();
  for (const snap of [byUpdated, byCreated]) {
    if (!snap) continue;
    for (const d of snap.docs) recentById.set(d.id, { id: d.id, ...(d.data() as any) });
  }

  return buildNotificationsPayload({
    activeTrips: docData(activeSnap),
    recentTrips: [...recentById.values()],
    vehiclesAvailable: vehiclesSnap.size,
    nowMs,
  });
}

// Returns the caller's uid if the Firebase ID token is valid, otherwise null
async function verifyIdToken(idToken: string): Promise<string | null> {
  const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${firebaseConfig.apiKey}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ idToken })
  });
  if (!res.ok) return null;
  const data: any = await res.json();
  return data.users?.[0]?.localId || null;
}

// Reads users/{uid} with the caller's own token, so Firestore rules decide what they can see
async function getUserRole(idToken: string, uid: string): Promise<string | null> {
  const url = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/${firebaseConfig.firestoreDatabaseId}/documents/users/${uid}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${idToken}` } });
  if (!res.ok) return null;
  const data: any = await res.json();
  return data.fields?.role?.stringValue || null;
}

// Only signed-in admins may trigger SMS sends
async function requireAdmin(req: express.Request, res: express.Response, next: express.NextFunction) {
  const header = req.headers.authorization || "";
  const idToken = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!idToken) {
    return res.status(401).json({ ok: false, error: "Sign in required" });
  }
  try {
    const uid = await verifyIdToken(idToken);
    if (!uid) {
      return res.status(401).json({ ok: false, error: "Invalid or expired session" });
    }
    const role = await getUserRole(idToken, uid);
    if (role !== "admin") {
      return res.status(403).json({ ok: false, error: "Admin access required" });
    }
    next();
  } catch (err: any) {
    console.error("Admin check failed:", err?.message || err);
    return res.status(500).json({ ok: false, error: "Could not verify access" });
  }
}

async function startServer() {
  const app = express();
  const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;
  const httpServer = http.createServer(app);

  app.use(express.json());

  // API endpoint for sending SMS for confirmed bookings to passenger/user (admins only).
  // The Text.lk API key is read from the server environment (TEXTLK_API_KEY), never from the request.
  app.post("/api/sms/send-booking", requireAdmin, async (req, res) => {
    try {
      const { phone, booking, senderId } = req.body;
      const mobile = phone || booking?.passengerPhone || booking?.userPhone || booking?.phone;

      if (!mobile) {
        return res.status(400).json({ ok: false, error: "Passenger mobile number is required" });
      }

      let activeSenderId = senderId;
      if (!activeSenderId || activeSenderId === "NotifyDEMO" || activeSenderId === "TextLKDemo") {
        activeSenderId = "SKO-VBOOK";
      }

      const formattedBooking = {
        refNo: booking?.refNo || booking?.id || "N/A",
        passenger: booking?.passenger || booking?.passengerName || "Passenger",
        from: booking?.from || booking?.pickupAddress || "Pickup",
        to: booking?.to || booking?.dropoffAddress || booking?.returnLocations || "Destination",
        date: booking?.date || booking?.requestedDate || "",
        time: booking?.time || booking?.requestedStartTime || "",
        vehicleNo: booking?.vehicleNo || booking?.vehicleName || "Vehicle",
        driverName: booking?.driverName || "",
        driverPhone: booking?.driverPhone || ""
      };

      const messageText = bookingMsg(formattedBooking);
      const result = await sendSms(mobile, messageText, activeSenderId);
      return res.json({ ok: true, result, smsUid: result?.uid || null, smsSentAt: new Date() });
    } catch (err: any) {
      console.error("SMS failed:", err?.message || err);
      return res.status(500).json({ ok: false, error: err?.message || "SMS sending failed" });
    }
  });

  // Read-only notifications feed for the desktop alert assistant.
  // Authenticated with a shared secret in the X-API-Key header (never the URL,
  // never logged). Reads Firestore only — no writes, updates or deletes.
  app.get("/api/admin/notifications", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", "application/json");

    const expected = process.env.NOTIFICATIONS_API_KEY;
    if (!expected) {
      return res.status(503).json({ error: "not configured" });
    }

    const provided = req.header("X-API-Key") || "";
    if (!keyMatches(provided, expected)) {
      return res.status(401).json({ error: "unauthorized" });
    }

    try {
      const payload = await gatherNotifications();
      return res.status(200).json(payload);
    } catch (err: any) {
      console.error("Notifications failed:", err?.message || err);
      return res.status(500).json({ error: "internal error" });
    }
  });

  // Only GET is allowed on the notifications endpoint.
  app.all("/api/admin/notifications", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "method not allowed" });
  });

  // Determine if we are running in development mode (e.g. via dev script or typescript server directly)
  const isDev = process.env.NODE_ENV !== "production" && !process.argv.some(arg => arg.includes("server.cjs")) || process.argv.some(arg => arg.includes("server.ts"));

  // Vite middleware for development
  if (isDev) {
    const vite = await createViteServer({
      server: { 
        middlewareMode: true,
        hmr: {
          server: httpServer,
        }
      },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    // Production: Serve static files BEFORE the SPA fallback
    const distPath = path.join(process.cwd(), "dist");
    
    // Explicitly serve static assets
    app.use(express.static(distPath, {
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('.png')) {
          res.setHeader('Content-Type', 'image/png');
        } else if (filePath.endsWith('.json') || filePath.endsWith('.webmanifest')) {
          res.setHeader('Content-Type', 'application/json');
        } else if (filePath.endsWith('.ico')) {
          res.setHeader('Content-Type', 'image/x-icon');
        }
      }
    }));
    
    // SPA fallback: Send index.html for unknown routes
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on port ${PORT} bound to 0.0.0.0`);
  });
}

startServer();
