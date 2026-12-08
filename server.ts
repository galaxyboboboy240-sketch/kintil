import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { WebSocket, WebSocketServer } from 'ws';
import type {
  ClientToServerMsg,
  RoomChatMessage,
  RoomMemberInfo,
  RoomPhase,
  RoomSnapshot,
  RoomSummary,
  ServerToClientMsg,
  SyncedCrateTransform,
  SyncedPlayerTransform,
} from './src/multiplayer/protocol.ts';
import type { PlayerId } from './src/game/types.ts';
import { LEVELS } from './src/game/levels.ts';

const STEP_H = 0.85;
const PORT = Number(process.env.PORT) || 3000;

interface LevelBlueprintMeta {
  p1Spawn: { x: number; y: number; z: number };
  p2Spawn: { x: number; y: number; z: number };
  p1Portal: { x: number; y: number; z: number };
  p2Portal: { x: number; y: number; z: number };
  crates: SyncedCrateTransform[];
  latchIds: string[];
  checkpointCount: number;
}

const LEVEL_METAS: LevelBlueprintMeta[] = LEVELS.map((lv) => {
  const p1Portal = lv.portals.find((p) => p.playerId === 1) ?? {
    x: lv.p1Spawn.x,
    z: lv.p1Spawn.z,
    h: lv.p1Spawn.h,
  };
  const p2Portal = lv.portals.find((p) => p.playerId === 2) ?? {
    x: lv.p2Spawn.x,
    z: lv.p2Spawn.z,
    h: lv.p2Spawn.h,
  };
  return {
    p1Spawn: { x: lv.p1Spawn.x, y: lv.p1Spawn.h * STEP_H, z: lv.p1Spawn.z },
    p2Spawn: { x: lv.p2Spawn.x, y: lv.p2Spawn.h * STEP_H, z: lv.p2Spawn.z },
    p1Portal: { x: p1Portal.x, y: p1Portal.h * STEP_H, z: p1Portal.z },
    p2Portal: { x: p2Portal.x, y: p2Portal.h * STEP_H, z: p2Portal.z },
    crates: lv.crates.map((c) => ({
      id: c.id,
      x: c.x,
      y: c.h * STEP_H,
      z: c.z,
    })),
    latchIds: lv.switches
      .filter((s) => s.mode === 'latch')
      .map((s) => s.id),
    checkpointCount: lv.checkpoints?.length ?? 0,
  };
});

const RECONNECT_GRACE_MS = 45_000;
const WS_HEARTBEAT_MS = 20_000;

interface ClientSession {
  id: string;
  ws: WebSocket;
  name: string;
  inLobby: boolean;
  roomCode: string | null;
  resumeToken: string | null;
  lastChatTs: number;
  isAlive: boolean;
}

interface PendingDisconnect {
  clientId: string;
  roomCode: string;
  resumeToken: string;
  timer: ReturnType<typeof setTimeout>;
}

interface RoomState {
  code: string;
  name: string;
  hostId: string;
  levelIndex: number;
  isPublic: boolean;
  phase: RoomPhase;
  members: RoomMemberInfo[];
  latchedSwitches: string[];
  activeCheckpointIndex: number;
  crates: SyncedCrateTransform[];
  playerStates: {
    1: SyncedPlayerTransform;
    2: SyncedPlayerTransform;
  };
  startedAtMs: number;
  elapsedSeconds: number;
  chat: RoomChatMessage[];
}

const clients = new Map<string, ClientSession>();
const rooms = new Map<string, RoomState>();
const pendingDisconnects = new Map<string, PendingDisconnect>();

function sanitizeResumeToken(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  return cleaned.length >= 8 ? cleaned : null;
}

function sanitizeName(raw: unknown, fallback = 'Pemain'): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(/\s+/g, ' ').trim().slice(0, 18);
  return cleaned || fallback;
}

function sanitizeRoomName(raw: unknown, hostName: string): string {
  if (typeof raw !== 'string') return `Room ${hostName}`.slice(0, 28);
  const cleaned = raw.replace(/\s+/g, ' ').trim().slice(0, 28);
  return cleaned || `Room ${hostName}`.slice(0, 28);
}

function sanitizeCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 6);
}

function generateRoomCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let attempt = 0; attempt < 20; attempt++) {
    const bytes = crypto.randomBytes(5);
    let code = '';
    for (let i = 0; i < 5; i++) {
      code += alphabet[bytes[i] % alphabet.length];
    }
    if (!rooms.has(code)) return code;
  }
  return crypto.randomBytes(3).toString('hex').toUpperCase();
}

function makeInitialPlayerState(spawn: {
  x: number;
  y: number;
  z: number;
}): SyncedPlayerTransform {
  return {
    x: spawn.x,
    y: spawn.y,
    z: spawn.z,
    vx: 0,
    vy: 0,
    vz: 0,
    yaw: 0,
    grounded: true,
    onPortal: false,
  };
}

function resetLevelDataForRoom(room: RoomState, levelIndex: number) {
  const safeIdx = Math.max(0, Math.min(LEVEL_METAS.length - 1, levelIndex));
  const meta = LEVEL_METAS[safeIdx];
  room.levelIndex = safeIdx;
  room.latchedSwitches = [];
  room.activeCheckpointIndex = -1;
  room.crates = meta.crates.map((c) => ({ ...c }));
  room.playerStates = {
    1: makeInitialPlayerState(meta.p1Spawn),
    2: makeInitialPlayerState(meta.p2Spawn),
  };
  room.startedAtMs = Date.now();
  room.elapsedSeconds = 0;
}

function sendTo(ws: WebSocket, msg: ServerToClientMsg) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

function getLobbySummaries(): RoomSummary[] {
  const list: RoomSummary[] = [];
  for (const r of rooms.values()) {
    if (!r.isPublic) continue;
    const host = r.members.find((m) => m.clientId === r.hostId);
    list.push({
      code: r.code,
      name: r.name,
      hostName: host?.name ?? 'Host',
      levelIndex: r.levelIndex,
      isPublic: r.isPublic,
      phase: r.phase,
      playerCount: r.members.length,
      maxPlayers: 2,
    });
  }
  return list;
}

function broadcastLobbyRooms() {
  const msg: ServerToClientMsg = {
    type: 'lobby:rooms',
    rooms: getLobbySummaries(),
  };
  for (const c of clients.values()) {
    if (c.inLobby) {
      sendTo(c.ws, msg);
    }
  }
}

function toRoomSnapshot(room: RoomState): RoomSnapshot {
  return {
    code: room.code,
    name: room.name,
    hostId: room.hostId,
    levelIndex: room.levelIndex,
    isPublic: room.isPublic,
    phase: room.phase,
    members: room.members,
    latchedSwitches: room.latchedSwitches,
    activeCheckpointIndex: room.activeCheckpointIndex,
    crates: room.crates,
    playerStates: room.playerStates,
    elapsedSeconds:
      room.phase === 'playing'
        ? Math.floor((Date.now() - room.startedAtMs) / 1000)
        : room.elapsedSeconds,
    chat: room.chat.slice(-30),
  };
}

function broadcastToRoom(
  room: RoomState,
  msg: ServerToClientMsg,
  excludeClientId?: string,
) {
  for (const member of room.members) {
    if (excludeClientId && member.clientId === excludeClientId) continue;
    const session = clients.get(member.clientId);
    if (session) sendTo(session.ws, msg);
  }
}

function pushSystemChat(room: RoomState, text: string) {
  const msg: RoomChatMessage = {
    id: crypto.randomUUID(),
    sender: 'Sistem',
    slot: null,
    text,
    ts: Date.now(),
  };
  room.chat.push(msg);
  if (room.chat.length > 40) room.chat.shift();
  broadcastToRoom(room, { type: 'room:chat', message: msg });
}

function removeMemberFromRoom(roomCode: string, clientId: string) {
  const room = rooms.get(roomCode);
  if (!room) return;

  const leaving = room.members.find((m) => m.clientId === clientId);
  room.members = room.members.filter((m) => m.clientId !== clientId);

  if (room.members.length === 0) {
    rooms.delete(room.code);
    broadcastLobbyRooms();
    return;
  }

  if (room.hostId === clientId) {
    room.hostId = room.members[0].clientId;
  }

  // If game was in progress and a partner left, return room to waiting lobby
  if (room.phase !== 'waiting') {
    room.phase = 'waiting';
    for (const m of room.members) m.ready = false;
  }

  if (leaving) {
    pushSystemChat(room, `${leaving.name} keluar dari room.`);
  }
  broadcastToRoom(room, { type: 'room:state', room: toRoomSnapshot(room) });
  broadcastLobbyRooms();
}

function clearPendingForToken(resumeToken: string | null) {
  if (!resumeToken) return;
  const existing = pendingDisconnects.get(resumeToken);
  if (existing) {
    clearTimeout(existing.timer);
    pendingDisconnects.delete(resumeToken);
  }
}

function leaveCurrentRoom(session: ClientSession) {
  clearPendingForToken(session.resumeToken);
  if (!session.roomCode) return;
  const code = session.roomCode;
  session.roomCode = null;
  removeMemberFromRoom(code, session.id);
}

function scheduleDisconnectGrace(session: ClientSession) {
  if (!session.roomCode) return;
  const room = rooms.get(session.roomCode);
  if (!room) {
    session.roomCode = null;
    return;
  }

  if (!session.resumeToken) {
    leaveCurrentRoom(session);
    return;
  }

  const token = session.resumeToken;
  const roomCode = session.roomCode;
  const clientId = session.id;
  clearPendingForToken(token);

  const member = room.members.find((m) => m.clientId === clientId);
  if (member && room.members.length > 1) {
    pushSystemChat(
      room,
      `Koneksi ${member.name} terputus, menunggu sambung ulang...`,
    );
  }

  const timer = setTimeout(() => {
    pendingDisconnects.delete(token);
    removeMemberFromRoom(roomCode, clientId);
  }, RECONNECT_GRACE_MS);

  pendingDisconnects.set(token, { clientId, roomCode, resumeToken: token, timer });
}

function isValidTransform(raw: unknown): raw is SyncedPlayerTransform {
  if (!raw || typeof raw !== 'object') return false;
  const s = raw as Record<string, unknown>;
  const nums = ['x', 'y', 'z', 'vx', 'vy', 'vz', 'yaw'] as const;
  for (const k of nums) {
    const v = s[k];
    if (typeof v !== 'number' || !Number.isFinite(v)) return false;
    if (Math.abs(v) > 60) return false;
  }
  if (typeof s.grounded !== 'boolean' || typeof s.onPortal !== 'boolean') {
    return false;
  }
  return true;
}

function isValidCrate(raw: unknown): raw is SyncedCrateTransform {
  if (!raw || typeof raw !== 'object') return false;
  const c = raw as Record<string, unknown>;
  if (typeof c.id !== 'string' || c.id.length > 24) return false;
  for (const k of ['x', 'y', 'z'] as const) {
    const v = c[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > 60) {
      return false;
    }
  }
  return true;
}

function handleMessage(session: ClientSession, rawData: string) {
  let msg: ClientToServerMsg;
  try {
    msg = JSON.parse(rawData) as ClientToServerMsg;
  } catch {
    return;
  }
  if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;

  switch (msg.type) {
    case 'ping': {
      session.isAlive = true;
      sendTo(session.ws, {
        type: 'pong',
        ts: typeof msg.ts === 'number' ? msg.ts : Date.now(),
      });
      break;
    }

    case 'lobby:subscribe': {
      session.name = sanitizeName(msg.name, session.name);
      session.inLobby = true;
      sendTo(session.ws, { type: 'lobby:rooms', rooms: getLobbySummaries() });
      break;
    }

    case 'lobby:set_name': {
      session.name = sanitizeName(msg.name, session.name);
      break;
    }

    case 'room:create': {
      if (rooms.size >= 50) {
        sendTo(session.ws, {
          type: 'room:error',
          message: 'Server room penuh. Coba gabung room yang tersedia.',
        });
        return;
      }
      leaveCurrentRoom(session);
      session.name = sanitizeName(msg.name, session.name);
      session.resumeToken = sanitizeResumeToken(msg.resumeToken);
      const code = generateRoomCode();
      const levelIndex = Number.isInteger(msg.levelIndex)
        ? Math.max(0, Math.min(LEVEL_METAS.length - 1, msg.levelIndex))
        : 0;
      const roomName = sanitizeRoomName(msg.roomName, session.name);

      const room: RoomState = {
        code,
        name: roomName,
        hostId: session.id,
        levelIndex,
        isPublic: Boolean(msg.isPublic),
        phase: 'waiting',
        members: [
          {
            clientId: session.id,
            name: session.name,
            slot: 1,
            ready: false,
          },
        ],
        latchedSwitches: [],
        activeCheckpointIndex: -1,
        crates: [],
        playerStates: {
          1: makeInitialPlayerState(LEVEL_METAS[levelIndex].p1Spawn),
          2: makeInitialPlayerState(LEVEL_METAS[levelIndex].p2Spawn),
        },
        startedAtMs: Date.now(),
        elapsedSeconds: 0,
        chat: [],
      };
      resetLevelDataForRoom(room, levelIndex);
      rooms.set(code, room);
      session.roomCode = code;

      pushSystemChat(room, `${session.name} membuat room (${code}).`);
      sendTo(session.ws, { type: 'room:state', room: toRoomSnapshot(room) });
      broadcastLobbyRooms();
      break;
    }

    case 'room:join': {
      const code = sanitizeCode(msg.code);
      const room = rooms.get(code);
      if (!room) {
        sendTo(session.ws, {
          type: 'room:error',
          message: `Room "${code || '-'}" tidak ditemukan.`,
        });
        return;
      }
      if (session.roomCode === room.code) {
        sendTo(session.ws, { type: 'room:state', room: toRoomSnapshot(room) });
        return;
      }
      if (room.members.length >= 2) {
        sendTo(session.ws, {
          type: 'room:error',
          message: 'Room sudah penuh (2/2 pemain).',
        });
        return;
      }

      leaveCurrentRoom(session);
      session.name = sanitizeName(msg.name, session.name);
      session.resumeToken = sanitizeResumeToken(msg.resumeToken);
      const takenSlot = room.members[0]?.slot;
      const freeSlot: PlayerId = takenSlot === 1 ? 2 : 1;

      room.members.push({
        clientId: session.id,
        name: session.name,
        slot: freeSlot,
        ready: false,
      });
      session.roomCode = room.code;

      pushSystemChat(room, `${session.name} bergabung ke room.`);
      broadcastToRoom(room, { type: 'room:state', room: toRoomSnapshot(room) });
      broadcastLobbyRooms();
      break;
    }

    case 'room:resume': {
      const code = sanitizeCode(msg.code);
      const token = sanitizeResumeToken(msg.resumeToken);
      if (!code || !token) {
        sendTo(session.ws, { type: 'room:resume_failed' });
        return;
      }
      const pending = pendingDisconnects.get(token);
      const room = rooms.get(code);
      if (!pending || pending.roomCode !== code || !room) {
        sendTo(session.ws, { type: 'room:resume_failed' });
        return;
      }
      const member = room.members.find((m) => m.clientId === pending.clientId);
      if (!member) {
        clearPendingForToken(token);
        sendTo(session.ws, { type: 'room:resume_failed' });
        return;
      }

      clearPendingForToken(token);
      // Re-key active client map to preserve member's original clientId & hostId
      clients.delete(session.id);
      session.id = pending.clientId;
      session.resumeToken = token;
      session.roomCode = room.code;
      session.name = sanitizeName(msg.name, member.name);
      member.name = session.name;
      clients.set(session.id, session);

      if (room.members.length > 1) {
        pushSystemChat(room, `${member.name} tersambung kembali.`);
      }
      sendTo(session.ws, {
        type: 'room:resumed',
        clientId: session.id,
        room: toRoomSnapshot(room),
      });
      break;
    }

    case 'room:leave': {
      leaveCurrentRoom(session);
      break;
    }

    case 'room:choose_slot': {
      if (!session.roomCode) return;
      const room = rooms.get(session.roomCode);
      if (!room || room.phase !== 'waiting') return;
      const desired: PlayerId = msg.slot === 2 ? 2 : 1;
      const occupied = room.members.some(
        (m) => m.slot === desired && m.clientId !== session.id,
      );
      if (occupied) {
        sendTo(session.ws, {
          type: 'room:error',
          message: `Karakter ${desired === 1 ? 'Biru' : 'Oranye'} sudah dipilih pemain lain.`,
        });
        return;
      }
      const me = room.members.find((m) => m.clientId === session.id);
      if (me) {
        me.slot = desired;
        me.ready = false;
        broadcastToRoom(room, {
          type: 'room:state',
          room: toRoomSnapshot(room),
        });
      }
      break;
    }

    case 'room:ready': {
      if (!session.roomCode) return;
      const room = rooms.get(session.roomCode);
      if (!room || room.phase !== 'waiting') return;
      const me = room.members.find((m) => m.clientId === session.id);
      if (me) {
        me.ready = Boolean(msg.ready);
        broadcastToRoom(room, {
          type: 'room:state',
          room: toRoomSnapshot(room),
        });
      }
      break;
    }

    case 'room:set_level': {
      if (!session.roomCode) return;
      const room = rooms.get(session.roomCode);
      if (!room || room.hostId !== session.id || room.phase !== 'waiting') {
        return;
      }
      const idx = Number.isInteger(msg.levelIndex)
        ? Math.max(0, Math.min(LEVEL_METAS.length - 1, msg.levelIndex))
        : 0;
      resetLevelDataForRoom(room, idx);
      broadcastToRoom(room, { type: 'room:state', room: toRoomSnapshot(room) });
      broadcastLobbyRooms();
      break;
    }

    case 'room:start': {
      if (!session.roomCode) return;
      const room = rooms.get(session.roomCode);
      if (!room || room.hostId !== session.id) return;
      if (room.members.length < 2) {
        sendTo(session.ws, {
          type: 'room:error',
          message: 'Menunggu 1 pemain lagi untuk memulai multiplayer.',
        });
        return;
      }
      resetLevelDataForRoom(room, room.levelIndex);
      room.phase = 'playing';
      broadcastToRoom(room, { type: 'room:state', room: toRoomSnapshot(room) });
      broadcastLobbyRooms();
      break;
    }

    case 'room:restart': {
      if (!session.roomCode) return;
      const room = rooms.get(session.roomCode);
      if (!room || room.members.length < 2) return;
      resetLevelDataForRoom(room, room.levelIndex);
      room.phase = 'playing';
      pushSystemChat(room, `${session.name} mengulang level.`);
      broadcastToRoom(room, { type: 'room:state', room: toRoomSnapshot(room) });
      break;
    }

    case 'room:next_level': {
      if (!session.roomCode) return;
      const room = rooms.get(session.roomCode);
      if (!room || room.hostId !== session.id) return;
      const nextIdx =
        room.levelIndex < LEVEL_METAS.length - 1 ? room.levelIndex + 1 : 0;
      resetLevelDataForRoom(room, nextIdx);
      room.phase = 'playing';
      broadcastToRoom(room, { type: 'room:state', room: toRoomSnapshot(room) });
      broadcastLobbyRooms();
      break;
    }

    case 'room:back_to_lobby': {
      if (!session.roomCode) return;
      const room = rooms.get(session.roomCode);
      if (!room || room.hostId !== session.id) return;
      room.phase = 'waiting';
      for (const m of room.members) m.ready = false;
      broadcastToRoom(room, { type: 'room:state', room: toRoomSnapshot(room) });
      broadcastLobbyRooms();
      break;
    }

    case 'room:chat': {
      if (!session.roomCode) return;
      const room = rooms.get(session.roomCode);
      if (!room) return;
      const now = Date.now();
      if (now - session.lastChatTs < 280) return;
      session.lastChatTs = now;
      if (typeof msg.text !== 'string') return;
      const text = msg.text.replace(/\s+/g, ' ').trim().slice(0, 140);
      if (!text) return;

      const me = room.members.find((m) => m.clientId === session.id);
      const chatMsg: RoomChatMessage = {
        id: crypto.randomUUID(),
        sender: session.name,
        slot: me?.slot ?? null,
        text,
        ts: now,
      };
      room.chat.push(chatMsg);
      if (room.chat.length > 40) room.chat.shift();
      broadcastToRoom(room, { type: 'room:chat', message: chatMsg });
      break;
    }

    case 'game:player_state': {
      if (!session.roomCode) return;
      const room = rooms.get(session.roomCode);
      if (!room || room.phase !== 'playing') return;
      const me = room.members.find((m) => m.clientId === session.id);
      if (!me || !isValidTransform(msg.state)) return;

      const meta = LEVEL_METAS[room.levelIndex];
      const targetPortal = me.slot === 1 ? meta.p1Portal : meta.p2Portal;
      const verifiedOnPortal =
        msg.state.onPortal &&
        Math.hypot(msg.state.x - targetPortal.x, msg.state.z - targetPortal.z) <
          0.75 &&
        Math.abs(msg.state.y - targetPortal.y) < 0.55;

      const cleanState: SyncedPlayerTransform = {
        ...msg.state,
        onPortal: verifiedOnPortal,
      };
      room.playerStates[me.slot] = cleanState;

      broadcastToRoom(
        room,
        { type: 'game:player_state', slot: me.slot, state: cleanState },
        session.id,
      );

      // Authoritative level completion check
      if (
        room.playerStates[1].onPortal &&
        room.playerStates[2].onPortal &&
        room.members.length === 2
      ) {
        room.phase = 'level_clear';
        room.elapsedSeconds = Math.floor(
          (Date.now() - room.startedAtMs) / 1000,
        );
        broadcastToRoom(room, {
          type: 'game:level_clear',
          elapsedSeconds: room.elapsedSeconds,
        });
        broadcastLobbyRooms();
      }
      break;
    }

    case 'game:crate_state': {
      if (!session.roomCode) return;
      const room = rooms.get(session.roomCode);
      if (!room || room.phase !== 'playing') return;
      if (!isValidCrate(msg.crate)) return;
      const target = room.crates.find((c) => c.id === msg.crate.id);
      if (!target) return;
      target.x = msg.crate.x;
      target.y = msg.crate.y;
      target.z = msg.crate.z;
      broadcastToRoom(
        room,
        { type: 'game:crate_state', crate: { ...target } },
        session.id,
      );
      break;
    }

    case 'game:latch_switch': {
      if (!session.roomCode) return;
      const room = rooms.get(session.roomCode);
      if (!room || room.phase !== 'playing') return;
      if (typeof msg.switchId !== 'string') return;
      const validIds = LEVEL_METAS[room.levelIndex].latchIds;
      if (!validIds.includes(msg.switchId)) return;
      if (!room.latchedSwitches.includes(msg.switchId)) {
        room.latchedSwitches.push(msg.switchId);
        broadcastToRoom(room, {
          type: 'game:latch_switch',
          switchId: msg.switchId,
        });
      }
      break;
    }

    case 'game:checkpoint': {
      if (!session.roomCode) return;
      const room = rooms.get(session.roomCode);
      if (!room || room.phase !== 'playing') return;
      const cpCount = LEVEL_METAS[room.levelIndex].checkpointCount;
      if (
        !Number.isInteger(msg.checkpointIndex) ||
        msg.checkpointIndex < 0 ||
        msg.checkpointIndex >= cpCount
      ) {
        return;
      }
      if (msg.checkpointIndex > room.activeCheckpointIndex) {
        room.activeCheckpointIndex = msg.checkpointIndex;
        broadcastToRoom(room, {
          type: 'game:checkpoint',
          checkpointIndex: room.activeCheckpointIndex,
        });
      }
      break;
    }
  }
}

async function startServer() {
  const app = express();
  const server = http.createServer(app);

  // Health check endpoint (with CORS for split frontend/backend hosting)
  app.get('/api/health', (_req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.json({ ok: true, rooms: rooms.size, clients: clients.size });
  });

  // WebSocket server mounted on /ws
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: 16 * 1024,
  });

  // Keepalive ping every 20s for mobile 4G/5G NAT & reverse proxy stability
  const heartbeatInterval = setInterval(() => {
    for (const session of clients.values()) {
      if (!session.isAlive) {
        session.ws.terminate();
        continue;
      }
      session.isAlive = false;
      try {
        session.ws.ping();
      } catch {
        session.ws.terminate();
      }
    }
  }, WS_HEARTBEAT_MS);

  wss.on('close', () => {
    clearInterval(heartbeatInterval);
  });

  wss.on('connection', (ws) => {
    const clientId = crypto.randomUUID();
    const session: ClientSession = {
      id: clientId,
      ws,
      name: `Pemain-${clientId.slice(0, 4).toUpperCase()}`,
      inLobby: false,
      roomCode: null,
      resumeToken: null,
      lastChatTs: 0,
      isAlive: true,
    };
    clients.set(clientId, session);
    sendTo(ws, { type: 'welcome', clientId });

    ws.on('pong', () => {
      session.isAlive = true;
    });

    ws.on('message', (data) => {
      session.isAlive = true;
      handleMessage(session, data.toString());
    });

    ws.on('close', () => {
      if (clients.get(session.id) === session) {
        clients.delete(session.id);
        scheduleDisconnectGrace(session);
      }
    });
  });

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Pepelo Mini server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
