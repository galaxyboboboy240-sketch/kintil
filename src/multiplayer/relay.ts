import { LEVELS } from '../game/levels';
import { STEP_H } from '../game/models';
import type { PlayerId } from '../game/types';
import type {
  ClientToServerMsg,
  RoomChatMessage,
  RoomSnapshot,
  RoomSummary,
  ServerToClientMsg,
  SyncedCrateTransform,
  SyncedPlayerTransform,
} from './protocol';

const TOPIC_ROOT = 'pepelo-mini-coop-3d/v1';

// Public TLS WebSocket MQTT brokers (bypasses 4G/5G CGNAT & firewalls)
// Ordered by real-world streaming throughput: test.mosquitto.org & hivemq deliver 100% at 30Hz;
// emqx rate-limits high-rate public publishers (~12Hz) so it stays as last fallback.
const RELAY_BROKERS = [
  'wss://test.mosquitto.org:8081/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://broker.emqx.io:8084/mqtt',
];

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function encodeVarInt(value: number): number[] {
  const out: number[] = [];
  let x = value;
  do {
    let byte = x % 128;
    x = Math.floor(x / 128);
    if (x > 0) byte |= 0x80;
    out.push(byte);
  } while (x > 0);
  return out;
}

function encodeMqttString(str: string): Uint8Array<ArrayBuffer> {
  const bytes = textEncoder.encode(str);
  const out = new Uint8Array(2 + bytes.length);
  out[0] = (bytes.length >> 8) & 0xff;
  out[1] = bytes.length & 0xff;
  out.set(bytes, 2);
  return out;
}

function concatBytes(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function buildPacket(typeAndFlags: number, body: Uint8Array): Uint8Array<ArrayBuffer> {
  const lenBytes = new Uint8Array(encodeVarInt(body.length));
  const out = new Uint8Array(1 + lenBytes.length + body.length);
  out[0] = typeAndFlags;
  out.set(lenBytes, 1);
  out.set(body, 1 + lenBytes.length);
  return out;
}

/** Minimal, zero-dependency MQTT 3.1.1 over WebSocket client (QoS 0). */
class MiniMqttWs {
  private ws: WebSocket | null = null;
  private rxBuf = new Uint8Array(0);
  private pktId = 1;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private isConnected = false;
  private closed = false;

  public onConnect?: () => void;
  public onMessage?: (topic: string, payload: string) => void;
  public onClose?: () => void;

  public connect(url: string, clientId: string, timeoutMs = 6000) {
    this.closed = false;
    this.isConnected = false;
    this.rxBuf = new Uint8Array(0);

    let ws: WebSocket;
    try {
      ws = new WebSocket(url, ['mqtt']);
    } catch {
      this.onClose?.();
      return;
    }
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    this.connectTimer = setTimeout(() => {
      if (!this.isConnected && this.ws === ws) {
        try {
          ws.close();
        } catch {
          // ignore
        }
      }
    }, timeoutMs);

    ws.onopen = () => {
      if (this.ws !== ws) return;
      const proto = encodeMqttString('MQTT');
      const header = new Uint8Array([
        0x04, // Protocol level 4 (MQTT 3.1.1)
        0x02, // Clean session
        0x00,
        0x28, // Keep alive = 40s
      ]);
      const cid = encodeMqttString(clientId);
      const pkt = buildPacket(0x10, concatBytes([proto, header, cid]));
      ws.send(pkt);
    };

    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      const chunk =
        event.data instanceof ArrayBuffer
          ? new Uint8Array(event.data)
          : new Uint8Array(0);
      if (chunk.length === 0) return;
      this.rxBuf = concatBytes([this.rxBuf, chunk]);
      this.drainBuffer();
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.clearTimers();
      this.ws = null;
      this.isConnected = false;
      if (!this.closed) {
        this.onClose?.();
      }
    };

    ws.onerror = () => {
      // onclose handles cleanup/failover
    };
  }

  private drainBuffer() {
    while (this.rxBuf.length >= 2) {
      const byte0 = this.rxBuf[0];
      let multiplier = 1;
      let remLen = 0;
      let idx = 1;
      let complete = false;

      while (idx < this.rxBuf.length && idx <= 4) {
        const b = this.rxBuf[idx++];
        remLen += (b & 0x7f) * multiplier;
        if ((b & 0x80) === 0) {
          complete = true;
          break;
        }
        multiplier *= 128;
      }
      if (!complete) return;

      const totalLen = idx + remLen;
      if (this.rxBuf.length < totalLen) return;

      const body = this.rxBuf.subarray(idx, totalLen);
      this.rxBuf = this.rxBuf.subarray(totalLen);

      const pktType = byte0 >> 4;
      if (pktType === 2) {
        // CONNACK
        if (body.length >= 2 && body[1] === 0 && !this.isConnected) {
          this.isConnected = true;
          if (this.connectTimer) {
            clearTimeout(this.connectTimer);
            this.connectTimer = null;
          }
          this.pingTimer = setInterval(() => {
            if (this.ws && this.ws.readyState === WebSocket.OPEN) {
              this.ws.send(new Uint8Array([0xc0, 0x00]));
            }
          }, 15_000);
          this.onConnect?.();
        } else if (body.length >= 2 && body[1] !== 0) {
          this.ws?.close();
        }
      } else if (pktType === 3) {
        // PUBLISH
        if (body.length < 2) continue;
        const topicLen = (body[0] << 8) | body[1];
        if (body.length < 2 + topicLen) continue;
        const topic = textDecoder.decode(body.subarray(2, 2 + topicLen));
        const qos = (byte0 >> 1) & 0x03;
        const payloadOffset = 2 + topicLen + (qos > 0 ? 2 : 0);
        if (payloadOffset > body.length) continue;
        const payload = textDecoder.decode(body.subarray(payloadOffset));
        this.onMessage?.(topic, payload);
      }
    }
  }

  public subscribe(topic: string) {
    if (!this.isConnected || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return;
    }
    const id = this.nextPktId();
    const idBytes = new Uint8Array([(id >> 8) & 0xff, id & 0xff]);
    const tBytes = encodeMqttString(topic);
    const qos = new Uint8Array([0x00]);
    this.ws.send(buildPacket(0x82, concatBytes([idBytes, tBytes, qos])));
  }

  public unsubscribe(topic: string) {
    if (!this.isConnected || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return;
    }
    const id = this.nextPktId();
    const idBytes = new Uint8Array([(id >> 8) & 0xff, id & 0xff]);
    const tBytes = encodeMqttString(topic);
    this.ws.send(buildPacket(0xa2, concatBytes([idBytes, tBytes])));
  }

  public get bufferedAmount(): number {
    return this.ws ? this.ws.bufferedAmount : 0;
  }

  public publish(topic: string, payload: string) {
    if (!this.isConnected || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return;
    }
    const tBytes = encodeMqttString(topic);
    const pBytes = textEncoder.encode(payload);
    this.ws.send(buildPacket(0x30, concatBytes([tBytes, pBytes])));
  }

  public close() {
    this.closed = true;
    this.clearTimers();
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      try {
        if (old.readyState === WebSocket.OPEN) {
          old.send(new Uint8Array([0xe0, 0x00]));
        }
        old.close();
      } catch {
        // ignore
      }
    }
    this.isConnected = false;
  }

  private nextPktId(): number {
    this.pktId = (this.pktId % 65535) + 1;
    return this.pktId;
  }

  private clearTimers() {
    if (this.connectTimer) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }
}

type MessageHandler = (msg: ServerToClientMsg) => void;
type StatusHandler = (connected: boolean, failed: boolean) => void;
type LatencyHandler = (oneWayMs: number) => void;

interface HostRoomState extends RoomSnapshot {
  startedAtMs: number;
}

interface InternalHeartbeat {
  type: 'internal:hb';
  ts?: number;
  echo?: number;
}

interface InternalRtcSignal {
  type: 'internal:rtc';
  kind: 'offer' | 'answer' | 'ice';
  sdp?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
}

interface RelayEnvelope {
  from: string;
  to?: string;
  msg:
    | ClientToServerMsg
    | ServerToClientMsg
    | InternalHeartbeat
    | InternalRtcSignal;
}

interface LobbyBeacon {
  summary: RoomSummary;
  closed?: boolean;
  ts: number;
}

function randomId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function generateRoomCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 5; i++) {
    code += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return code;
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
  const trimmed = raw.trim();
  const urlMatch = trimmed.match(/[?&]room=([A-Za-z0-9]{4,8})/i);
  if (urlMatch) return urlMatch[1].toUpperCase().slice(0, 6);
  return trimmed.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}

function makeInitialPlayerState(spawn: {
  x: number;
  z: number;
  h: number;
}): SyncedPlayerTransform {
  return {
    x: spawn.x,
    y: spawn.h * STEP_H,
    z: spawn.z,
    vx: 0,
    vy: 0,
    vz: 0,
    yaw: 0,
    grounded: true,
    onPortal: false,
  };
}

function isValidTransform(raw: unknown): raw is SyncedPlayerTransform {
  if (!raw || typeof raw !== 'object') return false;
  const s = raw as Record<string, unknown>;
  for (const k of ['x', 'y', 'z', 'vx', 'vy', 'vz', 'yaw'] as const) {
    const v = s[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > 60) {
      return false;
    }
  }
  return typeof s.grounded === 'boolean' && typeof s.onPortal === 'boolean';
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

/**
 * Serverless cloud WebSocket relay (MQTT over TLS WebSocket).
 * Works reliably on Netlify/static hosting, across browser tabs, and across strict 4G/5G CGNAT.
 * Supports BOTH public room listing AND private room codes / invite links.
 */
export class CloudRelayTransport {
  private onMessage: MessageHandler;
  private onStatus: StatusHandler;
  private onLatency?: LatencyHandler;
  private smoothedOneWayMs = 110;

  private clientId = `r-${randomId().replace(/-/g, '').slice(0, 14)}`;
  private localName = 'Pemain';
  private brokerIdx = 0;
  private failCount = 0;
  private sameBrokerRetries = 0;
  private everConnectedBroker = false;
  private mqtt: MiniMqttWs | null = null;
  private connected = false;
  private disposed = false;

  private role: 'idle' | 'host' | 'guest' = 'idle';
  private activeCode: string | null = null;
  private subscribedRoomTopic: string | null = null;
  private hostRoom: HostRoomState | null = null;
  private guestId: string | null = null;
  private guestResumeToken: string | null = null;
  private localResumeToken: string | null = null;
  private guestLastSeen = 0;
  private hostLastSeen = 0;

  private lobbyMap = new Map<string, { summary: RoomSummary; seenAt: number }>();
  private inLobby = false;
  private outPosSeq = 0;
  private lastPosSeqByPeer = new Map<string, number>();
  private localChannel: BroadcastChannel | null = null;
  private localChannelCode: string | null = null;
  private rtcPc: RTCPeerConnection | null = null;
  private rtcDc: RTCDataChannel | null = null;
  private rtcOpen = false;
  private rtcPeerId: string | null = null;
  private rtcPendingIce: RTCIceCandidateInit[] = [];
  private rtcPingTimer: ReturnType<typeof setInterval> | null = null;
  private rtcRetryTimer: ReturnType<typeof setTimeout> | null = null;

  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private joinInitTimer: ReturnType<typeof setTimeout> | null = null;
  private joinTimer: ReturnType<typeof setTimeout> | null = null;
  private joinRetryTimer: ReturnType<typeof setInterval> | null = null;
  private joinBrokersTried = 0;
  private beaconTimer: ReturnType<typeof setInterval> | null = null;
  private presenceTimer: ReturnType<typeof setInterval> | null = null;
  private lobbyPruneTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    onMessage: MessageHandler,
    onStatus: StatusHandler,
    onLatency?: LatencyHandler,
  ) {
    this.onMessage = onMessage;
    this.onStatus = onStatus;
    this.onLatency = onLatency;
  }

  private recordRtt(rttMs: number) {
    if (!Number.isFinite(rttMs) || rttMs < 0 || rttMs > 2000) return;
    const sampleOneWay = rttMs * 0.5;
    this.smoothedOneWayMs = this.smoothedOneWayMs * 0.65 + sampleOneWay * 0.35;
    this.onLatency?.(Math.round(this.smoothedOneWayMs));
  }

  public start() {
    this.disposed = false;
    this.connectBroker();
  }

  private connectBroker() {
    if (this.disposed) return;
    if (this.mqtt) {
      this.mqtt.close();
      this.mqtt = null;
    }

    const url = RELAY_BROKERS[this.brokerIdx % RELAY_BROKERS.length];
    const mq = new MiniMqttWs();
    this.mqtt = mq;

    mq.onConnect = () => {
      if (this.mqtt !== mq || this.disposed) return;
      this.connected = true;
      this.failCount = 0;
      this.sameBrokerRetries = 0;
      this.everConnectedBroker = true;
      this.onStatus(true, false);

      // Re-subscribe to lobby & active room after connect/reconnect
      if (this.inLobby) {
        mq.subscribe(`${TOPIC_ROOT}/lobby/+`);
      }
      if (this.activeCode) {
        const topic =
          this.role === 'host'
            ? `${TOPIC_ROOT}/room/${this.activeCode}/c2h`
            : `${TOPIC_ROOT}/room/${this.activeCode}/h2c`;
        mq.subscribe(topic);
        this.subscribedRoomTopic = topic;
        if (this.role === 'guest' && this.joinTimer) {
          // Actively hunting across brokers: send join request right after SUBSCRIBE registers
          const code = this.activeCode;
          if (this.joinInitTimer) clearTimeout(this.joinInitTimer);
          this.joinInitTimer = setTimeout(() => {
            this.joinInitTimer = null;
            if (this.role === 'guest' && this.activeCode === code && this.joinTimer) {
              this.publishRoom(code, 'c2h', {
                type: 'room:join',
                name: this.localName,
                code,
                resumeToken: this.localResumeToken ?? undefined,
              });
            }
          }, 150);
        } else {
          // Immediately notify partner we are back online after brief 4G blip
          const dir = this.role === 'host' ? 'h2c' : 'c2h';
          this.publishRoom(this.activeCode, dir, {
            type: 'internal:hb',
            ts: Date.now(),
          });
        }
      }

      this.emitLocal({ type: 'welcome', clientId: this.clientId });
      this.emitLobbyRooms();
    };

    mq.onMessage = (topic, payload) => {
      if (this.mqtt !== mq || this.disposed) return;
      this.handleBrokerMessage(topic, payload);
    };

    mq.onClose = () => {
      if (this.mqtt !== mq || this.disposed) return;
      this.connected = false;
      this.mqtt = null;
      this.failCount++;
      // Keep weak-signal friends on the SAME broker during brief 4G blips so they stay in the same room
      const shouldStick = this.everConnectedBroker || Boolean(this.activeCode);
      if (shouldStick && this.sameBrokerRetries < 4) {
        this.sameBrokerRetries++;
      } else {
        this.sameBrokerRetries = 0;
        this.everConnectedBroker = false;
        this.brokerIdx = (this.brokerIdx + 1) % RELAY_BROKERS.length;
      }
      this.onStatus(false, this.failCount >= RELAY_BROKERS.length * 3);
      this.scheduleReconnect();
    };

    mq.connect(url, `pepelo_${this.clientId}_${Date.now() % 10000}`);
  }

  private scheduleReconnect() {
    if (this.reconnectTimer || this.disposed) return;
    const delay = this.failCount <= RELAY_BROKERS.length ? 600 : 2500;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connectBroker();
    }, delay);
  }

  private emitLocal(msg: ServerToClientMsg) {
    if (!this.disposed) this.onMessage(msg);
  }

  private emitLobbyRooms() {
    const now = Date.now();
    const list: RoomSummary[] = [];
    for (const [code, entry] of this.lobbyMap) {
      if (now - entry.seenAt > 12_000) {
        this.lobbyMap.delete(code);
        continue;
      }
      if (entry.summary.isPublic) {
        list.push(entry.summary);
      }
    }
    this.emitLocal({ type: 'lobby:rooms', rooms: list });
  }

  private ensureLocalChannel(code: string) {
    if (typeof BroadcastChannel === 'undefined') return;
    if (this.localChannel && this.localChannelCode === code) return;
    this.closeLocalChannel();
    try {
      const ch = new BroadcastChannel(`pepelo-pos-v1-${code}`);
      ch.onmessage = (ev) => {
        if (this.disposed || this.activeCode !== code) return;
        const data = ev.data;
        if (Array.isArray(data) && data[0] === 'p') {
          this.handleCompactPos(
            this.role === 'host'
              ? `${TOPIC_ROOT}/room/${code}/c2h`
              : `${TOPIC_ROOT}/room/${code}/h2c`,
            data,
            true,
          );
        }
      };
      this.localChannel = ch;
      this.localChannelCode = code;
    } catch {
      // BroadcastChannel unavailable (e.g. restricted iframe)
    }
  }

  private closeLocalChannel() {
    if (this.localChannel) {
      try {
        this.localChannel.close();
      } catch {
        // ignore
      }
      this.localChannel = null;
      this.localChannelCode = null;
    }
  }

  /**
   * Silent opportunistic WebRTC UDP fast lane (ordered: false, maxRetransmits: 0).
   * If direct P2P succeeds (same Wi-Fi or compatible 4G/5G), movement frames bypass
   * the overseas relay server for ~3-40ms latency. If blocked by firewall/CGNAT,
   * gameplay stays seamlessly on the TLS WebSocket cloud relay with zero errors.
   */
  private closeRtc() {
    this.rtcOpen = false;
    this.rtcPeerId = null;
    this.rtcPendingIce = [];
    if (this.rtcPingTimer) {
      clearInterval(this.rtcPingTimer);
      this.rtcPingTimer = null;
    }
    if (this.rtcRetryTimer) {
      clearTimeout(this.rtcRetryTimer);
      this.rtcRetryTimer = null;
    }
    if (this.rtcDc) {
      try {
        this.rtcDc.close();
      } catch {
        // ignore
      }
      this.rtcDc = null;
    }
    if (this.rtcPc) {
      try {
        this.rtcPc.close();
      } catch {
        // ignore
      }
      this.rtcPc = null;
    }
  }

  private attachRtcChannel(dc: RTCDataChannel, code: string) {
    this.rtcDc = dc;
    dc.onopen = () => {
      if (this.rtcDc !== dc || this.activeCode !== code || this.disposed) return;
      this.rtcOpen = true;
      this.smoothedOneWayMs = Math.min(this.smoothedOneWayMs, 15);
      this.onLatency?.(this.smoothedOneWayMs);
      const sendPing = () => {
        if (this.rtcDc === dc && dc.readyState === 'open') {
          try {
            dc.send(JSON.stringify(['ph', Date.now()]));
          } catch {
            // ignore
          }
        }
      };
      sendPing();
      if (this.rtcPingTimer) clearInterval(this.rtcPingTimer);
      this.rtcPingTimer = setInterval(sendPing, 4500);
    };
    dc.onclose = () => {
      if (this.rtcDc === dc) {
        this.rtcOpen = false;
        if (this.rtcPingTimer) {
          clearInterval(this.rtcPingTimer);
          this.rtcPingTimer = null;
        }
      }
    };
    dc.onerror = () => {
      // Silently stay on Cloud Relay WSS
    };
    dc.onmessage = (ev) => {
      if (this.disposed || this.activeCode !== code) return;
      try {
        const arr = JSON.parse(String(ev.data)) as unknown[];
        if (!Array.isArray(arr)) return;
        if (arr[0] === 'ph' && typeof arr[1] === 'number') {
          if (dc.readyState === 'open') {
            dc.send(JSON.stringify(['pe', arr[1]]));
          }
          return;
        }
        if (arr[0] === 'pe' && typeof arr[1] === 'number') {
          const rtt = Date.now() - arr[1];
          if (rtt >= 0 && rtt < 1500) {
            this.smoothedOneWayMs = Math.round(rtt * 0.5);
            this.onLatency?.(this.smoothedOneWayMs);
          }
          return;
        }
        if (arr[0] === 'p') {
          const topic =
            this.role === 'host'
              ? `${TOPIC_ROOT}/room/${code}/c2h`
              : `${TOPIC_ROOT}/room/${code}/h2c`;
          this.handleCompactPos(topic, arr, false);
        }
      } catch {
        // ignore malformed fast-lane packet
      }
    };
  }

  private createRtcPeer(code: string, targetPeerId: string): RTCPeerConnection | null {
    if (typeof RTCPeerConnection === 'undefined') return null;
    this.closeRtc();
    try {
      const pc = new RTCPeerConnection({
        iceServers: [
          { urls: 'stun:stun.cloudflare.com:3478' },
          { urls: 'stun:stun.l.google.com:19302' },
          { urls: 'stun:stun1.l.google.com:19302' },
          { urls: 'stun:stun2.l.google.com:19302' },
        ],
      });
      this.rtcPc = pc;
      this.rtcPeerId = targetPeerId;
      pc.onicecandidate = (ev) => {
        if (!ev.candidate || this.rtcPc !== pc || this.activeCode !== code) return;
        const dir = this.role === 'host' ? 'h2c' : 'c2h';
        this.publishRoom(
          code,
          dir,
          { type: 'internal:rtc', kind: 'ice', candidate: ev.candidate.toJSON() },
          targetPeerId,
        );
      };
      pc.onconnectionstatechange = () => {
        if (this.rtcPc !== pc) return;
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
          this.closeRtc();
        }
      };
      return pc;
    } catch {
      return null;
    }
  }

  private async startRtcOffer(guestId: string, allowRetry = true) {
    const code = this.activeCode;
    if (!code || this.role !== 'host') return;
    const pc = this.createRtcPeer(code, guestId);
    if (!pc) return;
    try {
      const dc = pc.createDataChannel('pos', {
        ordered: false,
        maxRetransmits: 0,
      });
      this.attachRtcChannel(dc, code);
      const offer = await pc.createOffer();
      if (this.rtcPc !== pc || this.activeCode !== code) return;
      await pc.setLocalDescription(offer);
      this.publishRoom(
        code,
        'h2c',
        { type: 'internal:rtc', kind: 'offer', sdp: offer },
        guestId,
      );
      // Retry direct UDP fast lane once after 5s if initial offer missed during join settle
      if (allowRetry && !this.rtcRetryTimer) {
        this.rtcRetryTimer = setTimeout(() => {
          this.rtcRetryTimer = null;
          if (
            !this.disposed &&
            !this.rtcOpen &&
            this.role === 'host' &&
            this.activeCode === code &&
            this.guestId === guestId
          ) {
            void this.startRtcOffer(guestId, false);
          }
        }, 5000);
      }
    } catch {
      this.closeRtc();
    }
  }

  private async handleRtcSignal(senderId: string, sig: InternalRtcSignal) {
    const code = this.activeCode;
    if (!code || typeof RTCPeerConnection === 'undefined') return;
    try {
      if (sig.kind === 'offer' && this.role === 'guest' && sig.sdp) {
        const pc = this.createRtcPeer(code, senderId);
        if (!pc) return;
        pc.ondatachannel = (ev) => {
          if (this.rtcPc === pc) this.attachRtcChannel(ev.channel, code);
        };
        await pc.setRemoteDescription(new RTCSessionDescription(sig.sdp));
        for (const c of this.rtcPendingIce) {
          await pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
        }
        this.rtcPendingIce = [];
        const answer = await pc.createAnswer();
        if (this.rtcPc !== pc || this.activeCode !== code) return;
        await pc.setLocalDescription(answer);
        this.publishRoom(
          code,
          'c2h',
          { type: 'internal:rtc', kind: 'answer', sdp: answer },
          senderId,
        );
      } else if (
        sig.kind === 'answer' &&
        this.role === 'host' &&
        sig.sdp &&
        this.rtcPc &&
        this.rtcPeerId === senderId
      ) {
        await this.rtcPc.setRemoteDescription(new RTCSessionDescription(sig.sdp));
        for (const c of this.rtcPendingIce) {
          await this.rtcPc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
        }
        this.rtcPendingIce = [];
      } else if (sig.kind === 'ice' && sig.candidate && this.rtcPc) {
        if (this.rtcPc.remoteDescription) {
          await this.rtcPc
            .addIceCandidate(new RTCIceCandidate(sig.candidate))
            .catch(() => {});
        } else if (this.rtcPendingIce.length < 24) {
          this.rtcPendingIce.push(sig.candidate);
        }
      }
    } catch {
      this.closeRtc();
    }
  }

  private handleCompactPos(topic: string, arr: unknown[], fromLocal = false) {
    if (!this.activeCode || arr.length < 13) return;
    const from = arr[1];
    const seq = arr[2];
    const slotNum = arr[3];
    if (typeof from !== 'string' || from === this.clientId) return;
    if (typeof seq !== 'number' || !Number.isFinite(seq)) return;

    const prevSeq = this.lastPosSeqByPeer.get(from) ?? 0;
    if (seq <= prevSeq) return;
    this.lastPosSeqByPeer.set(from, seq);

    if (fromLocal) {
      this.onLatency?.(2);
    }

    const state: SyncedPlayerTransform = {
      x: Number(arr[4]),
      y: Number(arr[5]),
      z: Number(arr[6]),
      vx: Number(arr[7]),
      vy: Number(arr[8]),
      vz: Number(arr[9]),
      yaw: Number(arr[10]),
      grounded: Boolean(arr[11]),
      onPortal: Boolean(arr[12]),
      ...(typeof arr[13] === 'number' && Number.isFinite(arr[13])
        ? { t: arr[13] }
        : {}),
    };
    if (!isValidTransform(state)) return;

    if (
      this.role === 'host' &&
      topic === `${TOPIC_ROOT}/room/${this.activeCode}/c2h`
    ) {
      if (from === this.guestId) this.guestLastSeen = Date.now();
      this.handleHostAction(from, { type: 'game:player_state', state });
    } else if (
      this.role === 'guest' &&
      topic === `${TOPIC_ROOT}/room/${this.activeCode}/h2c`
    ) {
      this.hostLastSeen = Date.now();
      const slot: PlayerId = slotNum === 1 ? 1 : 2;
      this.emitLocal({ type: 'game:player_state', slot, state });
    }
  }

  private publishRoom(
    code: string,
    dir: 'c2h' | 'h2c',
    msg:
      | ClientToServerMsg
      | ServerToClientMsg
      | InternalHeartbeat
      | InternalRtcSignal,
    to?: string,
  ) {
    this.ensureLocalChannel(code);

    // Compact JSON array encoding for high-frequency movement frames (~44–60 bytes)
    if (msg.type === 'game:player_state') {
      const s = msg.state;
      const slotVal = 'slot' in msg ? msg.slot : 0;
      const seq = ++this.outPosSeq;
      const compact: (string | number)[] = [
        'p',
        this.clientId,
        seq,
        slotVal,
        s.x,
        s.y,
        s.z,
        s.vx,
        s.vy,
        s.vz,
        s.yaw,
        s.grounded ? 1 : 0,
        s.onPortal ? 1 : 0,
      ];
      if (typeof s.t === 'number' && Number.isFinite(s.t)) {
        compact.push(Math.round(s.t));
      }
      if (this.localChannel) {
        try {
          this.localChannel.postMessage(compact);
        } catch {
          // ignore
        }
      }
      // Fast lane: direct UDP WebRTC DataChannel when available (~3-40ms, zero TCP stall)
      if (
        this.rtcOpen &&
        this.rtcDc &&
        this.rtcDc.readyState === 'open' &&
        this.rtcDc.bufferedAmount < 2048
      ) {
        try {
          this.rtcDc.send(JSON.stringify(compact));
          // Still mirror portal transitions reliably on MQTT so authoritative level-clear never misses
          if (!s.onPortal) return;
        } catch {
          // Fall through seamlessly to Cloud Relay WSS
        }
      }
      if (!this.mqtt || !this.connected) return;
      // Tight buffer guard so weak 4G/3G connections never accumulate stale queued positions
      if (this.mqtt.bufferedAmount > 2048) return;
      this.mqtt.publish(`${TOPIC_ROOT}/room/${code}/${dir}`, JSON.stringify(compact));
      return;
    }

    if (!this.mqtt || !this.connected) return;
    const env: RelayEnvelope = { from: this.clientId, to, msg };
    this.mqtt.publish(`${TOPIC_ROOT}/room/${code}/${dir}`, JSON.stringify(env));
  }

  private publishLobbyBeacon(closed = false) {
    if (!this.mqtt || !this.connected || !this.hostRoom) return;
    const r = this.hostRoom;
    const host = r.members.find((m) => m.clientId === r.hostId);
    const beacon: LobbyBeacon = {
      closed,
      ts: Date.now(),
      summary: {
        code: r.code,
        name: r.name,
        hostName: host?.name ?? this.localName,
        levelIndex: r.levelIndex,
        isPublic: r.isPublic,
        phase: r.phase,
        playerCount: r.members.length,
        maxPlayers: 2,
      },
    };
    this.mqtt.publish(`${TOPIC_ROOT}/lobby/${r.code}`, JSON.stringify(beacon));
  }

  private handleBrokerMessage(topic: string, payload: string) {
    if (topic.startsWith(`${TOPIC_ROOT}/lobby/`)) {
      try {
        const beacon = JSON.parse(payload) as LobbyBeacon;
        if (!beacon?.summary?.code) return;
        if (beacon.closed || !beacon.summary.isPublic) {
          this.lobbyMap.delete(beacon.summary.code);
        } else {
          this.lobbyMap.set(beacon.summary.code, {
            summary: beacon.summary,
            seenAt: Date.now(),
          });
        }
        this.emitLobbyRooms();
      } catch {
        // ignore malformed beacon
      }
      return;
    }

    if (!this.activeCode) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(payload);
    } catch {
      return;
    }
    if (Array.isArray(parsed) && parsed[0] === 'p') {
      this.handleCompactPos(topic, parsed, false);
      return;
    }
    const env = parsed as RelayEnvelope;
    if (!env || env.from === this.clientId) return;
    if (env.to && env.to !== this.clientId) return;

    if (
      this.role === 'host' &&
      topic === `${TOPIC_ROOT}/room/${this.activeCode}/c2h`
    ) {
      if (env.msg.type === 'internal:hb') {
        if (env.from === this.guestId) this.guestLastSeen = Date.now();
        if (typeof env.msg.echo === 'number') {
          if (!this.rtcOpen) this.recordRtt(Date.now() - env.msg.echo);
        } else if (typeof env.msg.ts === 'number') {
          this.publishRoom(
            this.activeCode,
            'h2c',
            { type: 'internal:hb', echo: env.msg.ts },
            env.from,
          );
        }
        return;
      }
      if (env.msg.type === 'internal:rtc') {
        void this.handleRtcSignal(env.from, env.msg);
        return;
      }
      this.handleHostAction(env.from, env.msg as ClientToServerMsg);
    } else if (
      this.role === 'guest' &&
      topic === `${TOPIC_ROOT}/room/${this.activeCode}/h2c`
    ) {
      this.hostLastSeen = Date.now();
      if (env.msg.type === 'internal:hb') {
        if (typeof env.msg.echo === 'number') {
          if (!this.rtcOpen) this.recordRtt(Date.now() - env.msg.echo);
        } else if (typeof env.msg.ts === 'number') {
          this.publishRoom(this.activeCode, 'c2h', {
            type: 'internal:hb',
            echo: env.msg.ts,
          });
        }
        return;
      }
      if (env.msg.type === 'internal:rtc') {
        void this.handleRtcSignal(env.from, env.msg);
        return;
      }
      const srvMsg = env.msg as ServerToClientMsg;
      if (srvMsg.type === 'room:state' || srvMsg.type === 'room:error') {
        const wasJoining = Boolean(this.joinTimer);
        this.clearJoinTimers();
        if (wasJoining && srvMsg.type === 'room:state') {
          // Calibrate RTT immediately upon joining room
          this.publishRoom(this.activeCode, 'c2h', {
            type: 'internal:hb',
            ts: Date.now(),
          });
        }
      }
      if (srvMsg.type === 'room:closed') {
        this.leaveRoomLocal();
        this.emitLocal({
          type: 'room:error',
          message: srvMsg.reason || 'Host menutup room.',
        });
        this.emitLocal({ type: 'room:resume_failed' });
        return;
      }
      this.emitLocal(srvMsg);
    }
  }

  public send(msg: ClientToServerMsg) {
    if (this.disposed) return;

    switch (msg.type) {
      case 'ping':
        this.emitLocal({ type: 'pong', ts: msg.ts });
        return;

      case 'lobby:subscribe':
        this.localName = sanitizeName(msg.name, this.localName);
        if (!this.inLobby) {
          this.inLobby = true;
          this.mqtt?.subscribe(`${TOPIC_ROOT}/lobby/+`);
          if (!this.lobbyPruneTimer) {
            this.lobbyPruneTimer = setInterval(() => this.emitLobbyRooms(), 4000);
          }
        }
        this.emitLobbyRooms();
        return;

      case 'lobby:set_name':
        this.localName = sanitizeName(msg.name, this.localName);
        return;

      case 'room:create':
        this.createRoom(msg);
        return;

      case 'room:join':
        this.joinRoom(msg.code, msg.name, msg.resumeToken);
        return;

      case 'room:resume':
        this.emitLocal({ type: 'room:resume_failed' });
        return;

      case 'room:leave':
        if (this.role === 'host' && this.activeCode) {
          this.publishRoom(this.activeCode, 'h2c', {
            type: 'room:closed',
            reason: 'Host keluar dari room.',
          });
          this.publishLobbyBeacon(true);
        } else if (this.role === 'guest' && this.activeCode) {
          this.publishRoom(this.activeCode, 'c2h', { type: 'room:leave' });
        }
        this.leaveRoomLocal();
        return;

      default:
        break;
    }

    if (this.role === 'host') {
      this.handleHostAction(this.clientId, msg);
    } else if (this.role === 'guest' && this.activeCode) {
      this.publishRoom(this.activeCode, 'c2h', msg);
    }
  }

  private clearJoinTimers() {
    if (this.joinInitTimer) {
      clearTimeout(this.joinInitTimer);
      this.joinInitTimer = null;
    }
    if (this.joinTimer) {
      clearTimeout(this.joinTimer);
      this.joinTimer = null;
    }
    if (this.joinRetryTimer) {
      clearInterval(this.joinRetryTimer);
      this.joinRetryTimer = null;
    }
    this.joinBrokersTried = 0;
  }

  private leaveRoomLocal() {
    this.clearJoinTimers();
    if (this.beaconTimer) {
      clearInterval(this.beaconTimer);
      this.beaconTimer = null;
    }
    if (this.presenceTimer) {
      clearInterval(this.presenceTimer);
      this.presenceTimer = null;
    }
    if (this.subscribedRoomTopic && this.mqtt) {
      this.mqtt.unsubscribe(this.subscribedRoomTopic);
    }
    this.closeRtc();
    this.closeLocalChannel();
    this.lastPosSeqByPeer.clear();
    this.subscribedRoomTopic = null;
    this.activeCode = null;
    this.hostRoom = null;
    this.guestId = null;
    this.guestResumeToken = null;
    this.role = 'idle';
    // Re-subscribe to public lobby list only when back outside a room
    if (this.inLobby && this.mqtt && this.connected) {
      this.mqtt.subscribe(`${TOPIC_ROOT}/lobby/+`);
    }
  }

  private makeSnapshot(room: HostRoomState): RoomSnapshot {
    return {
      code: room.code,
      name: room.name,
      hostId: room.hostId,
      levelIndex: room.levelIndex,
      isPublic: room.isPublic,
      phase: room.phase,
      members: room.members.map((m) => ({ ...m })),
      latchedSwitches: [...room.latchedSwitches],
      activeCheckpointIndex: room.activeCheckpointIndex ?? -1,
      crates: room.crates.map((c) => ({ ...c })),
      playerStates: {
        1: { ...room.playerStates[1] },
        2: { ...room.playerStates[2] },
      },
      elapsedSeconds:
        room.phase === 'playing'
          ? Math.floor((Date.now() - room.startedAtMs) / 1000)
          : room.elapsedSeconds,
      chat: room.chat.slice(-30),
    };
  }

  private resetLevelForHost(room: HostRoomState, levelIndex: number) {
    const safeIdx = Math.max(0, Math.min(LEVELS.length - 1, levelIndex));
    const lv = LEVELS[safeIdx];
    room.levelIndex = safeIdx;
    room.latchedSwitches = [];
    room.activeCheckpointIndex = -1;
    room.crates = lv.crates.map((c) => ({
      id: c.id,
      x: c.x,
      y: c.h * STEP_H,
      z: c.z,
    }));
    room.playerStates = {
      1: makeInitialPlayerState(lv.p1Spawn),
      2: makeInitialPlayerState(lv.p2Spawn),
    };
    room.startedAtMs = Date.now();
    room.elapsedSeconds = 0;
  }

  private broadcastRoom(msg: ServerToClientMsg, excludeId?: string) {
    if (excludeId !== this.clientId) {
      this.emitLocal(msg);
    }
    if (this.activeCode && this.guestId && excludeId !== this.guestId) {
      this.publishRoom(this.activeCode, 'h2c', msg, this.guestId);
    }
  }

  private pushSystemChat(room: HostRoomState, text: string) {
    const msg: RoomChatMessage = {
      id: randomId(),
      sender: 'Sistem',
      slot: null,
      text,
      ts: Date.now(),
    };
    room.chat.push(msg);
    if (room.chat.length > 40) room.chat.shift();
    this.broadcastRoom({ type: 'room:chat', message: msg });
  }

  private createRoom(
    msg: Extract<ClientToServerMsg, { type: 'room:create' }>,
  ) {
    if (!this.connected || !this.mqtt) {
      this.emitLocal({
        type: 'room:error',
        message: 'Belum terhubung ke server relay. Tunggu sebentar lalu coba lagi.',
      });
      return;
    }

    this.leaveRoomLocal();
    this.localName = sanitizeName(msg.name, this.localName);
    const code = generateRoomCode();
    const safeIdx = Number.isInteger(msg.levelIndex)
      ? Math.max(0, Math.min(LEVELS.length - 1, msg.levelIndex))
      : 0;
    const lv = LEVELS[safeIdx];

    const room: HostRoomState = {
      code,
      name: sanitizeRoomName(msg.roomName, this.localName),
      hostId: this.clientId,
      levelIndex: safeIdx,
      isPublic: Boolean(msg.isPublic),
      phase: 'waiting',
      members: [
        {
          clientId: this.clientId,
          name: this.localName,
          slot: 1,
          ready: false,
        },
      ],
      latchedSwitches: [],
      activeCheckpointIndex: -1,
      crates: [],
      playerStates: {
        1: makeInitialPlayerState(lv.p1Spawn),
        2: makeInitialPlayerState(lv.p2Spawn),
      },
      startedAtMs: Date.now(),
      elapsedSeconds: 0,
      chat: [],
    };
    this.resetLevelForHost(room, safeIdx);

    this.role = 'host';
    this.activeCode = code;
    this.hostRoom = room;
    const topic = `${TOPIC_ROOT}/room/${code}/c2h`;
    this.mqtt.subscribe(topic);
    this.subscribedRoomTopic = topic;

    this.pushSystemChat(room, `${this.localName} membuat room (${code}).`);
    this.emitLocal({ type: 'room:state', room: this.makeSnapshot(room) });

    // Advertise public room every 3.5s
    if (room.isPublic) {
      this.publishLobbyBeacon(false);
    }
    // Unsubscribe from lobby broadcasts while inside a room to save mobile data
    if (this.inLobby && this.mqtt) {
      this.mqtt.unsubscribe(`${TOPIC_ROOT}/lobby/+`);
    }
    this.beaconTimer = setInterval(() => {
      if (
        this.hostRoom?.isPublic &&
        !(this.hostRoom.members.length >= 2 && this.hostRoom.phase === 'playing')
      ) {
        this.publishLobbyBeacon(false);
      }
      if (this.activeCode && this.guestId) {
        this.publishRoom(this.activeCode, 'h2c', {
          type: 'internal:hb',
          ts: Date.now(),
        });
        if (Date.now() - this.guestLastSeen > 45_000) {
          this.dropGuest();
        }
      }
    }, 4500);
  }

  private dropGuest() {
    if (!this.hostRoom || !this.guestId) return;
    this.closeRtc();
    const leftId = this.guestId;
    this.guestId = null;
    const leaving = this.hostRoom.members.find((m) => m.clientId === leftId);
    this.hostRoom.members = this.hostRoom.members.filter(
      (m) => m.clientId !== leftId,
    );
    if (this.hostRoom.phase !== 'waiting') {
      this.hostRoom.phase = 'waiting';
      for (const m of this.hostRoom.members) m.ready = false;
    }
    if (leaving) {
      this.pushSystemChat(this.hostRoom, `${leaving.name} keluar dari room.`);
    }
    this.emitLocal({
      type: 'room:state',
      room: this.makeSnapshot(this.hostRoom),
    });
    if (this.hostRoom.isPublic) this.publishLobbyBeacon(false);
  }

  private joinRoom(rawCode: string, rawName: string, resumeToken?: string) {
    const code = sanitizeCode(rawCode);
    if (code.length < 4) {
      this.emitLocal({
        type: 'room:error',
        message: 'Masukkan kode room yang valid (minimal 4 huruf/angka).',
      });
      return;
    }
    // Guard against joining own room or rapid double-clicks on "Gabung"
    if (this.role === 'host' && this.activeCode === code && this.hostRoom) {
      this.emitLocal({
        type: 'room:state',
        room: this.makeSnapshot(this.hostRoom),
      });
      return;
    }
    if (this.role === 'guest' && this.activeCode === code && this.joinTimer) {
      return;
    }
    if (!this.connected || !this.mqtt) {
      this.emitLocal({
        type: 'room:error',
        message: 'Belum terhubung ke server relay. Tunggu sebentar lalu coba lagi.',
      });
      return;
    }

    this.leaveRoomLocal();
    this.localName = sanitizeName(rawName, this.localName);
    this.localResumeToken = resumeToken?.trim() || null;
    this.role = 'guest';
    this.activeCode = code;
    this.hostLastSeen = Date.now();
    this.joinBrokersTried = 1;

    const topic = `${TOPIC_ROOT}/room/${code}/h2c`;
    this.mqtt.subscribe(topic);
    this.subscribedRoomTopic = topic;

    const sendJoinReq = () => {
      if (this.role === 'guest' && this.activeCode === code && this.connected) {
        this.publishRoom(code, 'c2h', {
          type: 'room:join',
          name: this.localName,
          code,
          resumeToken: this.localResumeToken ?? undefined,
        });
      }
    };

    const armBrokerTimeout = () => {
      if (this.joinTimer) clearTimeout(this.joinTimer);
      const waitMs = this.joinBrokersTried === 1 ? 4200 : 4000;
      this.joinTimer = setTimeout(() => {
        if (this.role !== 'guest' || this.activeCode !== code) return;
        // If host landed on a backup relay broker, automatically probe remaining brokers
        if (this.joinBrokersTried < RELAY_BROKERS.length) {
          this.joinBrokersTried++;
          this.sameBrokerRetries = 0;
          this.everConnectedBroker = false;
          this.brokerIdx = (this.brokerIdx + 1) % RELAY_BROKERS.length;
          armBrokerTimeout();
          this.connectBroker();
          return;
        }
        this.leaveRoomLocal();
        this.emitLocal({
          type: 'room:error',
          message: `Room "${code}" tidak ditemukan. Periksa kembali kode atau pastikan host masih di dalam room.`,
        });
      }, waitMs);
    };

    // Wait briefly so SUBSCRIBE registers on broker, then retry every 900ms until host replies
    this.joinInitTimer = setTimeout(() => {
      this.joinInitTimer = null;
      sendJoinReq();
    }, 150);
    this.joinRetryTimer = setInterval(sendJoinReq, 900);
    armBrokerTimeout();

    if (this.inLobby && this.mqtt) {
      this.mqtt.unsubscribe(`${TOPIC_ROOT}/lobby/+`);
    }
    this.presenceTimer = setInterval(() => {
      if (this.role === 'guest' && this.activeCode === code) {
        if (!this.joinTimer) {
          this.publishRoom(code, 'c2h', {
            type: 'internal:hb',
            ts: Date.now(),
          });
          if (Date.now() - this.hostLastSeen > 45_000) {
            this.leaveRoomLocal();
            this.emitLocal({ type: 'room:resume_failed' });
          }
        }
      }
    }, 4500);
  }

  private handleHostAction(senderId: string, msg: ClientToServerMsg) {
    const room = this.hostRoom;
    if (!room || !this.activeCode) return;

    if (msg.type === 'room:join') {
      if (senderId === this.clientId) return;
      if (senderId === this.guestId) {
        this.guestLastSeen = Date.now();
        this.publishRoom(
          this.activeCode,
          'h2c',
          { type: 'room:state', room: this.makeSnapshot(room) },
          senderId,
        );
        return;
      }

      const incomingToken =
        typeof msg.resumeToken === 'string' && msg.resumeToken.trim()
          ? msg.resumeToken.trim()
          : null;
      const isSameGuestRejoining =
        Boolean(incomingToken) &&
        incomingToken === this.guestResumeToken &&
        Boolean(this.guestId);
      const isExistingGuestStale =
        Boolean(this.guestId) && Date.now() - this.guestLastSeen > 8_000;

      if (room.members.length >= 2) {
        if (isSameGuestRejoining || isExistingGuestStale) {
          // Replace disconnected/refreshed guest cleanly so re-entering code always succeeds
          const oldGuest = room.members.find((m) => m.clientId === this.guestId);
          const reusedSlot: PlayerId =
            oldGuest?.slot ?? (room.members[0]?.slot === 1 ? 2 : 1);
          const guestName = sanitizeName(msg.name, oldGuest?.name ?? 'Pemain 2');
          room.members = room.members.filter((m) => m.clientId !== this.guestId);
          this.guestId = senderId;
          this.guestResumeToken = incomingToken;
          this.guestLastSeen = Date.now();
          room.members.push({
            clientId: senderId,
            name: guestName,
            slot: reusedSlot,
            ready: oldGuest?.ready ?? false,
          });
          this.pushSystemChat(room, `${guestName} tersambung kembali.`);
          this.broadcastRoom({ type: 'room:state', room: this.makeSnapshot(room) });
          if (room.isPublic) this.publishLobbyBeacon(false);
          void this.startRtcOffer(senderId);
          return;
        }
        this.publishRoom(
          this.activeCode,
          'h2c',
          { type: 'room:error', message: 'Room sudah penuh (2/2 pemain).' },
          senderId,
        );
        return;
      }

      const guestName = sanitizeName(msg.name, 'Pemain 2');
      const takenSlot = room.members[0]?.slot;
      const freeSlot: PlayerId = takenSlot === 1 ? 2 : 1;
      this.guestId = senderId;
      this.guestResumeToken = incomingToken;
      this.guestLastSeen = Date.now();
      room.members.push({
        clientId: senderId,
        name: guestName,
        slot: freeSlot,
        ready: false,
      });

      this.pushSystemChat(room, `${guestName} bergabung ke room.`);
      this.broadcastRoom({ type: 'room:state', room: this.makeSnapshot(room) });
      if (room.isPublic) this.publishLobbyBeacon(false);
      void this.startRtcOffer(senderId);
      return;
    }

    if (senderId === this.guestId) {
      this.guestLastSeen = Date.now();
    }

    if (msg.type === 'room:leave' && senderId === this.guestId) {
      this.dropGuest();
      return;
    }

    const isHost = senderId === room.hostId;
    const sender = room.members.find((m) => m.clientId === senderId);
    if (!sender) return;

    switch (msg.type) {
      case 'room:choose_slot': {
        if (room.phase !== 'waiting') return;
        const desired: PlayerId = msg.slot === 2 ? 2 : 1;
        const occupied = room.members.some(
          (m) => m.slot === desired && m.clientId !== senderId,
        );
        if (occupied) {
          const err: ServerToClientMsg = {
            type: 'room:error',
            message: `Karakter ${desired === 1 ? 'Biru' : 'Oranye'} sudah dipilih pemain lain.`,
          };
          if (isHost) this.emitLocal(err);
          else this.publishRoom(this.activeCode, 'h2c', err, senderId);
          return;
        }
        sender.slot = desired;
        sender.ready = false;
        this.broadcastRoom({ type: 'room:state', room: this.makeSnapshot(room) });
        break;
      }

      case 'room:ready': {
        if (room.phase !== 'waiting') return;
        sender.ready = Boolean(msg.ready);
        this.broadcastRoom({ type: 'room:state', room: this.makeSnapshot(room) });
        break;
      }

      case 'room:set_level': {
        if (!isHost || room.phase !== 'waiting') return;
        const idx = Number.isInteger(msg.levelIndex)
          ? Math.max(0, Math.min(LEVELS.length - 1, msg.levelIndex))
          : 0;
        this.resetLevelForHost(room, idx);
        this.broadcastRoom({ type: 'room:state', room: this.makeSnapshot(room) });
        if (room.isPublic) this.publishLobbyBeacon(false);
        break;
      }

      case 'room:start': {
        if (!isHost) return;
        if (room.members.length < 2) {
          this.emitLocal({
            type: 'room:error',
            message: 'Menunggu 1 pemain lagi untuk memulai multiplayer.',
          });
          return;
        }
        this.resetLevelForHost(room, room.levelIndex);
        room.phase = 'playing';
        this.broadcastRoom({ type: 'room:state', room: this.makeSnapshot(room) });
        if (room.isPublic) this.publishLobbyBeacon(false);
        break;
      }

      case 'room:restart': {
        if (room.members.length < 2) return;
        this.resetLevelForHost(room, room.levelIndex);
        room.phase = 'playing';
        this.pushSystemChat(room, `${sender.name} mengulang level.`);
        this.broadcastRoom({ type: 'room:state', room: this.makeSnapshot(room) });
        break;
      }

      case 'room:next_level': {
        if (!isHost) return;
        const nextIdx =
          room.levelIndex < LEVELS.length - 1 ? room.levelIndex + 1 : 0;
        this.resetLevelForHost(room, nextIdx);
        room.phase = 'playing';
        this.broadcastRoom({ type: 'room:state', room: this.makeSnapshot(room) });
        if (room.isPublic) this.publishLobbyBeacon(false);
        break;
      }

      case 'room:back_to_lobby': {
        if (!isHost) return;
        room.phase = 'waiting';
        for (const m of room.members) m.ready = false;
        this.broadcastRoom({ type: 'room:state', room: this.makeSnapshot(room) });
        if (room.isPublic) this.publishLobbyBeacon(false);
        break;
      }

      case 'room:chat': {
        if (typeof msg.text !== 'string') return;
        const text = msg.text.replace(/\s+/g, ' ').trim().slice(0, 140);
        if (!text) return;
        const chatMsg: RoomChatMessage = {
          id: randomId(),
          sender: sender.name,
          slot: sender.slot,
          text,
          ts: Date.now(),
        };
        room.chat.push(chatMsg);
        if (room.chat.length > 40) room.chat.shift();
        this.broadcastRoom({ type: 'room:chat', message: chatMsg });
        break;
      }

      case 'game:player_state': {
        if (room.phase !== 'playing' || !isValidTransform(msg.state)) return;
        const lv = LEVELS[room.levelIndex];
        const portal = lv.portals.find((p) => p.playerId === sender.slot);
        const verifiedOnPortal =
          Boolean(portal) &&
          msg.state.onPortal &&
          Math.hypot(msg.state.x - portal!.x, msg.state.z - portal!.z) < 0.75 &&
          Math.abs(msg.state.y - portal!.h * STEP_H) < 0.55;

        const cleanState: SyncedPlayerTransform = {
          ...msg.state,
          onPortal: verifiedOnPortal,
        };
        room.playerStates[sender.slot] = cleanState;
        this.broadcastRoom(
          { type: 'game:player_state', slot: sender.slot, state: cleanState },
          senderId,
        );

        if (
          room.playerStates[1].onPortal &&
          room.playerStates[2].onPortal &&
          room.members.length === 2
        ) {
          room.phase = 'level_clear';
          room.elapsedSeconds = Math.floor(
            (Date.now() - room.startedAtMs) / 1000,
          );
          this.broadcastRoom({
            type: 'game:level_clear',
            elapsedSeconds: room.elapsedSeconds,
          });
          if (room.isPublic) this.publishLobbyBeacon(false);
        }
        break;
      }

      case 'game:crate_state': {
        if (room.phase !== 'playing' || !isValidCrate(msg.crate)) return;
        const target = room.crates.find((c) => c.id === msg.crate.id);
        if (!target) return;
        target.x = msg.crate.x;
        target.y = msg.crate.y;
        target.z = msg.crate.z;
        this.broadcastRoom(
          { type: 'game:crate_state', crate: { ...target } },
          senderId,
        );
        break;
      }

      case 'game:latch_switch': {
        if (room.phase !== 'playing' || typeof msg.switchId !== 'string') return;
        const lv = LEVELS[room.levelIndex];
        const valid = lv.switches.some(
          (s) => s.id === msg.switchId && s.mode === 'latch',
        );
        if (!valid) return;
        if (!room.latchedSwitches.includes(msg.switchId)) {
          room.latchedSwitches.push(msg.switchId);
          this.broadcastRoom({
            type: 'game:latch_switch',
            switchId: msg.switchId,
          });
        }
        break;
      }

      case 'game:checkpoint': {
        if (room.phase !== 'playing') return;
        const lv = LEVELS[room.levelIndex];
        const cpCount = lv.checkpoints?.length ?? 0;
        if (
          !Number.isInteger(msg.checkpointIndex) ||
          msg.checkpointIndex < 0 ||
          msg.checkpointIndex >= cpCount
        ) {
          return;
        }
        const cur = room.activeCheckpointIndex ?? -1;
        if (msg.checkpointIndex > cur) {
          room.activeCheckpointIndex = msg.checkpointIndex;
          this.broadcastRoom({
            type: 'game:checkpoint',
            checkpointIndex: msg.checkpointIndex,
          });
        }
        break;
      }
    }
  }

  public disconnect() {
    this.disposed = true;
    if (this.role === 'host' && this.activeCode) {
      this.publishLobbyBeacon(true);
    }
    this.leaveRoomLocal();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.lobbyPruneTimer) {
      clearInterval(this.lobbyPruneTimer);
      this.lobbyPruneTimer = null;
    }
    if (this.mqtt) {
      this.mqtt.close();
      this.mqtt = null;
    }
  }
}
