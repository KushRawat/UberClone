// server.js
// Minimal Uber-like realtime backend with in-memory state.
// Run: npm i express socket.io uuid cors && node server.js

const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const cors = require("cors");
const { v4: uuidv4 } = require("uuid");
// const uuidv4 = require('uuid').v4;

// import { v4 as uuidv4 } from 'uuid';


const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static("public"));

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: "*" },
});

const drivers = new Map(); // socketId -> { name, available: true }
const riders = new Map();  // socketId -> { name }
const pendingRequests = new Map(); // requestId -> { riderSocketId, pickup, drop, createdAt, assignedTo: null }

io.on("connection", (socket) => {
  // --- Auth/Login over websockets ---
  socket.on("auth:login", ({ role, name }) => {
    socket.data.role = role;
    socket.data.name = name;

    if (role === "driver") {
      drivers.set(socket.id, { name, available: true });
      // On login, send currently pending requests (not yet assigned)
      const open = [...pendingRequests.entries()]
        .filter(([_, r]) => !r.assignedTo)
        .map(([id, r]) => ({ requestId: id, pickup: r.pickup, drop: r.drop, riderName: riders.get(r.riderSocketId)?.name || "Rider" }));
      if (open.length) socket.emit("ride:batch", open);
    } else if (role === "rider") {
      riders.set(socket.id, { name });
    }
  });

  // --- Rider creates a new ride request ---
  socket.on("ride:new", ({ pickup, drop }) => {
    if (socket.data.role !== "rider") return;
    const requestId = uuidv4();
    pendingRequests.set(requestId, {
      riderSocketId: socket.id,
      pickup,
      drop,
      createdAt: Date.now(),
      assignedTo: null,
    });

    // Broadcast to all available drivers
    for (const [driverSocketId, d] of drivers.entries()) {
      if (d.available) {
        io.to(driverSocketId).emit("ride:request", {
          requestId,
          pickup,
          drop,
          riderName: riders.get(socket.id)?.name || "Rider",
        });
      }
    }

    // Tell rider that the request is out
    socket.emit("ride:update", { requestId, status: "searching", msg: "Looking for drivers..." });

    // If there are zero available drivers, notify immediately
    const anyAvailable = [...drivers.values()].some(d => d.available);
    if (!anyAvailable) {
      socket.emit("ride:update", { requestId, status: "no_drivers", msg: "No drivers available right now." });
    }
  });

  // --- Driver responds to a request ---
  socket.on("ride:respond", ({ requestId, action }) => {
    if (socket.data.role !== "driver") return;
    const driverName = socket.data.name || "Driver";
    const req = pendingRequests.get(requestId);
    if (!req) return; // already closed/invalid

    if (action === "decline") {
      // Just let the rider know one more driver declined (optional)
      const riderSock = io.sockets.sockets.get(req.riderSocketId);
      if (riderSock) {
        riderSock.emit("ride:note", { requestId, msg: `${driverName} declined.` });
      }
      return;
    }

    if (action === "accept") {
      if (req.assignedTo) {
        // Someone already accepted—inform this driver the request is closed
        socket.emit("ride:closed", { requestId, msg: "Too late—another driver accepted." });
        return;
      }

      // First-come-first-served
      req.assignedTo = socket.id;
      drivers.set(socket.id, { name: driverName, available: false });

      // Notify rider
      const riderSock = io.sockets.sockets.get(req.riderSocketId);
      if (riderSock) {
        riderSock.emit("ride:update", {
          requestId,
          status: "accepted",
          msg: `Driver ${driverName} is on the way.`,
          driver: { name: driverName },
        });
      }

      // Notify accepting driver
      socket.emit("ride:accepted", {
        requestId,
        pickup: req.pickup,
        drop: req.drop,
        riderName: riders.get(req.riderSocketId)?.name || "Rider",
      });

      // Tell all other drivers the request is closed
      for (const [driverSocketId] of drivers.entries()) {
        if (driverSocketId !== socket.id) {
          io.to(driverSocketId).emit("ride:closed", { requestId, msg: "Request assigned to another driver." });
        }
      }
    }
  });

  // --- Complete/Clear (optional simple flow) ---
  socket.on("ride:complete", ({ requestId }) => {
    const req = pendingRequests.get(requestId);
    if (!req) return;
    // Only assigned driver or rider can complete
    const isAssignedDriver = req.assignedTo === socket.id;
    const isRider = req.riderSocketId === socket.id;

    if (isAssignedDriver || isRider) {
      // Free the driver if assigned
      if (req.assignedTo) {
        const d = drivers.get(req.assignedTo);
        if (d) drivers.set(req.assignedTo, { ...d, available: true });
        io.to(req.assignedTo).emit("ride:done", { requestId });
      }
      // Notify rider
      const riderSock = io.sockets.sockets.get(req.riderSocketId);
      if (riderSock) riderSock.emit("ride:update", { requestId, status: "completed", msg: "Ride completed. Thank you!" });

      pendingRequests.delete(requestId);
    }
  });

  // --- Handle disconnects ---
  socket.on("disconnect", () => {
    if (socket.data?.role === "driver") {
      // If a driver was assigned to any open trip, inform the rider
      for (const [requestId, req] of pendingRequests.entries()) {
        if (req.assignedTo === socket.id) {
          const riderSock = io.sockets.sockets.get(req.riderSocketId);
          if (riderSock) {
            riderSock.emit("ride:update", {
              requestId,
              status: "driver_disconnected",
              msg: "Your driver disconnected. Searching again...",
            });
          }
          // Try to re-broadcast to remaining drivers
          pendingRequests.set(requestId, { ...req, assignedTo: null });
          for (const [driverSocketId, d] of drivers.entries()) {
            if (driverSocketId !== socket.id && d.available) {
              io.to(driverSocketId).emit("ride:request", {
                requestId,
                pickup: req.pickup,
                drop: req.drop,
                riderName: riders.get(req.riderSocketId)?.name || "Rider",
              });
            }
          }
        }
      }
      drivers.delete(socket.id);
    } else if (socket.data?.role === "rider") {
      // Optionally, cancel their pending requests
      for (const [requestId, req] of pendingRequests.entries()) {
        if (req.riderSocketId === socket.id) {
          // Tell any assigned driver this ride is canceled
          if (req.assignedTo) io.to(req.assignedTo).emit("ride:closed", { requestId, msg: "Rider disconnected/canceled." });
          pendingRequests.delete(requestId);
        }
      }
      riders.delete(socket.id);
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`✅ Server running at http://localhost:${PORT}`);
});
