const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const multer = require("multer");
const fs = require("fs");
const path = require("path");
const bcrypt = require("bcrypt");
const fsPromises = require("fs").promises;

// --- Config ---
const PORT = process.env.PORT || 3000;
const USERS_FILE = path.join(__dirname, "users.json");

// --- Helper functions for user management ---
async function loadUsers() {
  try {
    const data = await fsPromises.readFile(USERS_FILE, 'utf8');
    return JSON.parse(data);
  } catch (error) {
    if (error.code === 'ENOENT') {
      // File doesn't exist, return empty array
      return [];
    }
    throw error;
  }
}

async function saveUsers(users) {
  await fsPromises.writeFile(USERS_FILE, JSON.stringify(users, null, 2), 'utf8');
}

async function findUser(username) {
  const users = await loadUsers();
  return users.find(user => user.username.toLowerCase() === username.toLowerCase());
}
const CHAT_PASSWORD = process.env.CHAT_PASSWORD || "123";
const HISTORY_LIMIT = 200;
const UPLOAD_DIR = path.join(__dirname, "uploads");
const KEEPALIVE_INTERVAL = 4 * 60 * 1000; // 4 minutes
const KEEPALIVE_URL = process.env.KEEPALIVE_URL || null;

// --- Ensure uploads folder exists ---
if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

// --- Multer setup for file uploads ---
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => {
    const safeOriginal = file.originalname.replace(/[^a-zA-Z0-9._-]/g, "_");
    const unique = Date.now() + "_" + Math.random().toString(36).slice(2, 8);
    cb(null, unique + "_" + safeOriginal);
  }
});
const upload = multer({
  storage,
  limits: { fileSize: 15 * 1024 * 1024 }, // 15 MB
  fileFilter: (req, file, cb) => {
    // Allow common types (images, audio/video, docs, archives)
    const ok = [
      "image/", "video/", "audio/",
      "application/pdf",
      "application/zip", "application/x-zip-compressed",
      "application/vnd.ms-excel",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "application/msword",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/vnd.ms-powerpoint",
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      "text/plain"
    ].some(prefix => file.mimetype.startsWith(prefix) || file.mimetype === prefix);
    if (!ok) return cb(new Error("Unsupported file type"));
    cb(null, true);
  }
});

// --- App & Socket.IO ---
const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

app.use(express.static("public"));
app.use("/uploads", express.static(UPLOAD_DIR));
app.use(express.json());

// --- Authentication endpoints ---
app.post("/signup", async (req, res) => {
  try {
    const { username, password, confirmPassword } = req.body;
    
    // Validate input types and presence
    if (!username || !password || !confirmPassword) {
      return res.status(400).json({ error: "All fields are required" });
    }
    
    if (typeof username !== 'string' || typeof password !== 'string' || typeof confirmPassword !== 'string') {
      return res.status(400).json({ error: "Invalid input format" });
    }
    
    // Trim whitespace
    const trimmedUsername = username.trim();
    const trimmedPassword = password.trim();
    const trimmedConfirmPassword = confirmPassword.trim();
    
    if (!trimmedUsername || !trimmedPassword || !trimmedConfirmPassword) {
      return res.status(400).json({ error: "All fields are required" });
    }
    
    // Validate password match
    if (trimmedPassword !== trimmedConfirmPassword) {
      return res.status(400).json({ error: "Passwords do not match" });
    }
    
    // Validate username length
    if (trimmedUsername.length < 3) {
      return res.status(400).json({ error: "Username must be at least 3 characters" });
    }
    
    // Validate password length
    if (trimmedPassword.length < 6) {
      return res.status(400).json({ error: "Password must be at least 6 characters" });
    }
    
    // Validate username format (alphanumeric and common special chars)
    if (!/^[a-zA-Z0-9_-]+$/.test(trimmedUsername)) {
      return res.status(400).json({ error: "Username can only contain letters, numbers, underscores, and hyphens" });
    }
    
    // Check if user already exists
    const existingUser = await findUser(trimmedUsername);
    if (existingUser) {
      console.log(`Signup attempt failed: Username '${trimmedUsername}' already exists`);
      return res.status(400).json({ error: "Username already exists" });
    }
    
    // Hash password
    const saltRounds = 12;
    const hashedPassword = await bcrypt.hash(trimmedPassword, saltRounds);
    
    // Create user object
    const userData = {
      username: trimmedUsername,
      password: hashedPassword,
      createdAt: new Date().toISOString()
    };
    
    // Load existing users and add new user
    const users = await loadUsers();
    users.push(userData);
    
    // Save to file
    await saveUsers(users);
    
    console.log("User created successfully:", trimmedUsername);
    res.json({ success: true, message: "Account created successfully" });
  } catch (error) {
    console.error("Signup error:", error);
    res.status(500).json({ error: "Internal server error" });
  }
});

app.post("/login", async (req, res) => {
  try {
    const { username, password } = req.body;
    
    if (!username || !password) {
      return res.status(400).json({ error: "Username and password are required" });
    }
    
    if (typeof username !== 'string' || typeof password !== 'string') {
      return res.status(400).json({ error: "Invalid input format" });
    }
    
    // Find user in JSON file
    const user = await findUser(username.trim());
    if (!user) {
      console.log(`Login attempt failed: User '${username.trim()}' not found`);
      return res.status(401).json({ error: "Invalid username or password" });
    }
    
    // Verify password
    const isValidPassword = await bcrypt.compare(password, user.password);
    if (!isValidPassword) {
      console.log(`Login attempt failed: Invalid password for user '${username.trim()}'`);
      return res.status(401).json({ error: "Invalid username or password" });
    }
    
    console.log(`User '${user.username}' logged in successfully`);
    res.json({ 
      success: true, 
      user: { 
        username: user.username,
        createdAt: user.createdAt
      }
    });
  } catch (error) {
    console.error("Login error:", error);
    res.status(500).json({ error: "Internal server error during login" });
  }
});

// --- Health endpoint for keep-alive ---
app.get("/health", (req, res) => {
  res.status(200).json({ 
    status: "ok", 
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    users: idByName.size
  });
});

// --- HTTP upload endpoint ---
app.post("/upload", upload.single("file"), (req, res) => {
  if (!req.file) return res.status(400).json({ error: "No file" });
  const url = `/uploads/${req.file.filename}`;
  res.json({
    url,
    name: req.file.originalname,
    size: req.file.size,
    mime: req.file.mimetype
  });
});

// --- In-memory state ---
const usersById = new Map();      // socket.id -> { name }
const idByName = new Map();       // username -> socket.id
const roomHistory = new Map();    // roomKey -> [message]

// --- Helpers ---
const groupRoom = "group";
function privateRoomOf(a, b) {
  return [a, b].sort((x, y) => x.localeCompare(y)).join("::");
}
function pushHistory(roomKey, msg) {
  const list = roomHistory.get(roomKey) || [];
  list.push(msg);
  if (list.length > HISTORY_LIMIT) list.shift();
  roomHistory.set(roomKey, list);
}
function getHistory(roomKey, limit = 50) {
  const list = roomHistory.get(roomKey) || [];
  return list.slice(-limit);
}
function broadcastUsers() {
  const all = Array.from(idByName.keys()).sort((a, b) => a.localeCompare(b));
  io.emit("usersList", all);
}

io.on("connection", (socket) => {
  // Join the app (defaults into group)
  socket.on("joinGroup", ({ name, password }) => {
    const username = (name || "").trim();
    const pwd = (password || "").trim();

    if (!username) return socket.emit("authError", "Name is required.");
    if (pwd !== CHAT_PASSWORD) return socket.emit("authError", "Wrong password.");
    if (idByName.has(username)) return socket.emit("authError", "Name already in use.");

    usersById.set(socket.id, { name: username });
    idByName.set(username, socket.id);

    socket.data.username = username;
    socket.data.currentRoom = groupRoom;

    socket.join(groupRoom);

    if (!roomHistory.has(groupRoom)) roomHistory.set(groupRoom, []);

    socket.emit("switchedRoom", { roomKey: groupRoom, label: "Group", isPrivate: false });
    socket.emit("roomHistory", { roomKey: groupRoom, items: getHistory(groupRoom) });

    broadcastUsers();
  });

  // Switch to group room
  socket.on("joinGroupRoom", () => {
    if (!socket.data?.username) return;
    const prev = socket.data.currentRoom;
    if (prev && prev !== groupRoom) socket.leave(prev);

    socket.join(groupRoom);
    socket.data.currentRoom = groupRoom;

    socket.emit("switchedRoom", { roomKey: groupRoom, label: "Group", isPrivate: false });
    socket.emit("roomHistory", { roomKey: groupRoom, items: getHistory(groupRoom) });
  });

  // Open private chat with target
  socket.on("openPrivate", (targetUser) => {
    const me = socket.data?.username;
    if (!me) return;
    const targetName = (targetUser || "").trim();
    if (!idByName.has(targetName)) return; // target offline

    const targetId = idByName.get(targetName);
    const roomKey = privateRoomOf(me, targetName);

    if (!roomHistory.has(roomKey)) roomHistory.set(roomKey, []);

    socket.leave(socket.data.currentRoom);
    socket.join(roomKey);
    socket.data.currentRoom = roomKey;

    const targetSocket = io.sockets.sockets.get(targetId);
    if (targetSocket) targetSocket.join(roomKey);

    socket.emit("switchedRoom", { roomKey, label: targetName, isPrivate: true });
    socket.emit("roomHistory", { roomKey, items: getHistory(roomKey) });

    if (targetSocket) {
      targetSocket.emit("privatePing", { from: me, roomKey });
    }
  });

  // Explicit history request (optional)
  socket.on("getHistory", (roomKey) => {
    if (!roomKey) return;
    socket.emit("roomHistory", { roomKey, items: getHistory(roomKey) });
  });

  // Text message
  socket.on("chatMessage", (text) => {
    const me = socket.data?.username;
    const roomKey = socket.data?.currentRoom;
    const message = (text || "").trim();
    if (!me || !roomKey || !message) return;

    const payload = {
      type: "text",
      roomKey,
      user: me,
      text: message,
      ts: Date.now()
    };

    pushHistory(roomKey, payload);
    io.to(roomKey).emit("message", payload);

    // Unread + notification for private rooms
    if (roomKey !== groupRoom) {
      const [u1, u2] = roomKey.split("::");
      const targetName = me === u1 ? u2 : u1;
      const targetId = idByName.get(targetName);
      if (targetId) {
        io.to(targetId).emit("privateUnread", {
          from: me,
          kind: "text",
          preview: message.slice(0, 80)
        });
      }
    }
  });

  // Handle sendMessage event (matches client emit)
  socket.on("sendMessage", (text) => {
    const me = socket.data?.username;
    const roomKey = socket.data?.currentRoom;
    const message = (text || "").trim();
    if (!me || !roomKey || !message) return;

    const payload = {
      type: "text",
      roomKey,
      user: me,
      text: message,
      ts: Date.now()
    };

    pushHistory(roomKey, payload);
    io.to(roomKey).emit("message", payload);

    // Unread + notification for private rooms
    if (roomKey !== groupRoom) {
      const [u1, u2] = roomKey.split("::");
      const targetName = me === u1 ? u2 : u1;
      const targetId = idByName.get(targetName);
      if (targetId) {
        io.to(targetId).emit("privateUnread", {
          from: me,
          kind: "text",
          preview: message.slice(0, 80)
        });
      }
    }
  });

  // Voice message
  socket.on("voiceMessage", (voiceData) => {
    const me = socket.data?.username;
    const roomKey = socket.data?.currentRoom;
    if (!me || !roomKey) return;
    if (!voiceData || !voiceData.audio) return;

    const payload = {
      type: "voice",
      roomKey,
      user: me,
      voice: {
        audio: voiceData.audio,
        mimeType: voiceData.mimeType || "audio/webm",
        duration: voiceData.duration || 0
      },
      ts: Date.now()
    };

    pushHistory(roomKey, payload);
    io.to(roomKey).emit("message", payload);

    // Unread + notification for private rooms
    if (roomKey !== groupRoom) {
      const [u1, u2] = roomKey.split("::");
      const targetName = me === u1 ? u2 : u1;
      const targetId = idByName.get(targetName);
      if (targetId) {
        io.to(targetId).emit("privateUnread", {
          from: me,
          kind: "voice",
          preview: "Voice message"
        });
      }
    }
  });

  // File message (after HTTP upload)
  socket.on("fileMessage", (fileMeta) => {
    const me = socket.data?.username;
    const roomKey = socket.data?.currentRoom;
    if (!me || !roomKey) return;
    if (!fileMeta || !fileMeta.url || !fileMeta.name) return;

    const payload = {
      type: "file",
      roomKey,
      user: me,
      file: {
        url: fileMeta.url,
        name: fileMeta.name,
        size: fileMeta.size || 0,
        mime: fileMeta.mime || "application/octet-stream"
      },
      ts: Date.now()
    };

    pushHistory(roomKey, payload);
    io.to(roomKey).emit("message", payload);

    // Unread + notification for private rooms
    if (roomKey !== groupRoom) {
      const [u1, u2] = roomKey.split("::");
      const targetName = me === u1 ? u2 : u1;
      const targetId = idByName.get(targetName);
      if (targetId) {
        io.to(targetId).emit("privateUnread", {
          from: me,
          kind: "file",
          fileName: fileMeta.name
        });
      }
    }
  });

  // Typing indicator
  socket.on("typing", (isTyping) => {
    const me = socket.data?.username;
    const roomKey = socket.data?.currentRoom;
    if (!me || !roomKey) return;
    socket.to(roomKey).emit("typing", { user: me, isTyping: !!isTyping, roomKey });
  });

  // --- 1:1 Call signaling (WebRTC) ---
  // Caller -> Server: request call with target username
  socket.on("call:request", ({ target }) => {
    const from = socket.data?.username;
    const targetName = (target || "").trim();
    if (!from || !targetName) return;
    const targetId = idByName.get(targetName);
    if (!targetId) {
      return socket.emit("call:unavailable", { to: targetName });
    }
    io.to(targetId).emit("call:incoming", { from });
  });

  // Callee -> Server: accept or reject
  socket.on("call:accept", ({ from }) => {
    const toName = (from || "").trim();
    const callee = socket.data?.username;
    if (!toName || !callee) return;
    const toId = idByName.get(toName);
    if (!toId) return;
    io.to(toId).emit("call:accepted", { by: callee });
  });

  socket.on("call:reject", ({ from, reason }) => {
    const toName = (from || "").trim();
    const callee = socket.data?.username;
    if (!toName || !callee) return;
    const toId = idByName.get(toName);
    if (!toId) return;
    io.to(toId).emit("call:rejected", { by: callee, reason: reason || "rejected" });
  });

  // Either side -> Server: cancel ringing before accepted
  socket.on("call:cancel", ({ target }) => {
    const from = socket.data?.username;
    const targetName = (target || "").trim();
    if (!from || !targetName) return;
    const toId = idByName.get(targetName);
    if (!toId) return;
    io.to(toId).emit("call:canceled", { by: from });
  });

  // Signaling exchange
  socket.on("call:offer", ({ target, sdp }) => {
    const from = socket.data?.username;
    const targetName = (target || "").trim();
    if (!from || !targetName || !sdp) return;
    const toId = idByName.get(targetName);
    if (!toId) return;
    io.to(toId).emit("call:offer", { from, sdp });
  });

  socket.on("call:answer", ({ target, sdp }) => {
    const from = socket.data?.username;
    const targetName = (target || "").trim();
    if (!from || !targetName || !sdp) return;
    const toId = idByName.get(targetName);
    if (!toId) return;
    io.to(toId).emit("call:answer", { from, sdp });
  });

  socket.on("call:ice", ({ target, candidate }) => {
    const from = socket.data?.username;
    const targetName = (target || "").trim();
    if (!from || !targetName || !candidate) return;
    const toId = idByName.get(targetName);
    if (!toId) return;
    io.to(toId).emit("call:ice", { from, candidate });
  });

  // End an ongoing call
  socket.on("call:end", ({ target }) => {
    const from = socket.data?.username;
    const targetName = (target || "").trim();
    if (!from || !targetName) return;
    const toId = idByName.get(targetName);
    if (!toId) return;
    io.to(toId).emit("call:ended", { by: from });
  });

  // Disconnect cleanup
  socket.on("disconnect", () => {
    const me = usersById.get(socket.id)?.name;
    usersById.delete(socket.id);
    if (me && idByName.get(me) === socket.id) {
      idByName.delete(me);
    }
    broadcastUsers();
  });
});

// --- Keep-alive functionality ---
let keepAliveTimer = null;

function startKeepAlive() {
  if (keepAliveTimer) return; // Prevent duplicate timers
  
  const targetUrl = KEEPALIVE_URL || `http://localhost:${PORT}/health`;
  
  keepAliveTimer = setInterval(async () => {
    try {
      const response = await fetch(targetUrl);
      console.log(`Keep-alive ping: ${response.status} at ${new Date().toISOString()}`);
    } catch (error) {
      console.error(`Keep-alive ping failed: ${error.message}`);
    }
  }, KEEPALIVE_INTERVAL);
  
  console.log(`Keep-alive started: pinging ${targetUrl} every ${KEEPALIVE_INTERVAL / 1000}s`);
}

function stopKeepAlive() {
  if (keepAliveTimer) {
    clearInterval(keepAliveTimer);
    keepAliveTimer = null;
    console.log("Keep-alive stopped");
  }
}

// Graceful shutdown
process.on('SIGTERM', stopKeepAlive);
process.on('SIGINT', stopKeepAlive);

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Server running at http://0.0.0.0:${PORT}`);
  
  // Start keep-alive after server is ready
  setTimeout(startKeepAlive, 5000); // Wait 5s after startup
});