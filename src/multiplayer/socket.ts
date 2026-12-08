import { CloudRelayTransport } from './relay';
import type { ClientToServerMsg, ServerToClientMsg } from './protocol';

export type ConnectionState =
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'failed';

export type TransportKind = 'ws' | 'relay';

type Listener = (msg: ServerToClientMsg) => void;
type StatusListener = (
  connected: boolean,
  state: ConnectionState,
  transport: TransportKind,
) => void;
type LatencyListener = (oneWayMs: number) => void;

const HEARTBEAT_INTERVAL_MS = 12_000;
const PONG_TIMEOUT_MS = 10_000;
const MAX_BACKOFF_MS = 6_000;
const RELAY_FALLBACK_AFTER_FAILS = 1;

function isKnownStaticHost(): boolean {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname.toLowerCase();
  return (
    host.endsWith('.netlify.app') ||
    host.endsWith('.netlify.live') ||
    host.endsWith('.github.io') ||
    host.endsWith('.pages.dev') ||
    host.endsWith('.vercel.app') ||
    host.endsWith('.surge.sh')
  );
}

export function resolveWebSocketUrl(): string {
  const custom = (import.meta.env.VITE_WS_URL as string | undefined)?.trim();
  if (custom) {
    let url = custom;
    if (url.startsWith('https://')) {
      url = 'wss://' + url.slice('https://'.length);
    } else if (url.startsWith('http://')) {
      url = 'ws://' + url.slice('http://'.length);
    } else if (!url.startsWith('ws://') && !url.startsWith('wss://')) {
      url = 'wss://' + url;
    }
    url = url.replace(/\/+$/, '');
    return url.endsWith('/ws') ? url : `${url}/ws`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws`;
}

export class MultiplayerClient {
  private ws: WebSocket | null = null;
  private relay: CloudRelayTransport | null = null;
  private everConnectedWs = false;
  private listeners = new Set<Listener>();
  private statusListeners = new Set<StatusListener>();
  private latencyListeners = new Set<LatencyListener>();
  private reconnectTimer: number | null = null;
  private heartbeatTimer: number | null = null;
  private pongTimer: number | null = null;
  private closedManually = false;
  private failedAttempts = 0;
  private queue: ClientToServerMsg[] = [];
  public connected = false;
  public state: ConnectionState = 'connecting';
  public transport: TransportKind = 'ws';
  public oneWayLatencyMs = 60;

  private handleOnline = () => {
    if (!this.closedManually && !this.connected && this.transport === 'ws') {
      this.reconnectNow();
    }
  };

  private handleVisibility = () => {
    if (!document.hidden && !this.closedManually && this.transport === 'ws') {
      if (!this.connected) {
        this.reconnectNow();
      } else {
        this.sendHeartbeat();
      }
    }
  };

  constructor() {
    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.handleOnline);
      document.addEventListener('visibilitychange', this.handleVisibility);
    }
  }

  public connect() {
    this.closedManually = false;

    const hasCustomWs = Boolean(
      (import.meta.env.VITE_WS_URL as string | undefined)?.trim(),
    );
    // On static hosts (Netlify, Vercel, GitHub Pages, etc.) without a custom WS URL,
    // use the TLS WebSocket cloud relay immediately (works across tabs & 4G/5G CGNAT).
    if (!hasCustomWs && isKnownStaticHost()) {
      this.activateRelayFallback();
      return;
    }

    if (this.transport === 'relay' && this.relay) {
      return;
    }

    if (
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN ||
        this.ws.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    this.setState(this.failedAttempts > 0 ? 'reconnecting' : 'connecting');

    let ws: WebSocket;
    try {
      ws = new WebSocket(resolveWebSocketUrl());
    } catch {
      this.handleWsFailure();
      return;
    }

    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.everConnectedWs = true;
      this.failedAttempts = 0;
      this.connected = true;
      this.transport = 'ws';
      this.setState('connected');
      this.startHeartbeat();
      this.sendHeartbeat();
      this.flushQueue();
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as ServerToClientMsg;
        if (msg.type === 'pong') {
          this.clearPongTimer();
          if (typeof msg.ts === 'number') {
            const rtt = Date.now() - msg.ts;
            if (rtt >= 0 && rtt < 2000) {
              // On a central WS server, peer-to-peer delay is roughly our RTT (clientA->srv->clientB)
              this.emitLatency(Math.round(rtt));
            }
          }
          return;
        }
        this.emitMessage(msg);
      } catch {
        // ignore malformed packets
      }
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.stopHeartbeat();
      const wasConnected = this.connected;
      this.connected = false;
      this.ws = null;
      if (this.closedManually) return;

      if (!wasConnected) {
        this.handleWsFailure();
      } else {
        this.failedAttempts = 1;
        this.setState('reconnecting');
        this.scheduleReconnect();
      }
    };

    ws.onerror = () => {
      // onclose will handle reconnect / fallback
    };
  }

  private handleWsFailure() {
    this.failedAttempts++;
    const hasCustomWs = Boolean(
      (import.meta.env.VITE_WS_URL as string | undefined)?.trim(),
    );
    if (
      !this.everConnectedWs &&
      !hasCustomWs &&
      this.failedAttempts >= RELAY_FALLBACK_AFTER_FAILS
    ) {
      this.activateRelayFallback();
      return;
    }
    this.setState(this.failedAttempts >= 3 ? 'failed' : 'reconnecting');
    this.scheduleReconnect();
  }

  private activateRelayFallback() {
    if (this.relay) return;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopHeartbeat();
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      try {
        old.close();
      } catch {
        // ignore
      }
    }

    this.transport = 'relay';
    this.connected = false;
    this.setState('connecting');
    this.relay = new CloudRelayTransport(
      (msg) => this.emitMessage(msg),
      (isConnected, isFailed) => {
        this.connected = isConnected;
        this.setState(
          isConnected ? 'connected' : isFailed ? 'failed' : 'reconnecting',
        );
        if (isConnected) {
          this.flushQueue();
        }
      },
      (oneWayMs) => this.emitLatency(oneWayMs),
    );
    this.emitLatency(110);
    this.relay.start();
  }

  private flushQueue() {
    while (this.queue.length > 0) {
      const next = this.queue.shift();
      if (!next) continue;
      if (this.transport === 'relay' && this.relay) {
        this.relay.send(next);
      } else if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify(next));
      } else {
        this.queue.unshift(next);
        break;
      }
    }
  }

  private emitMessage(msg: ServerToClientMsg) {
    for (const fn of this.listeners) {
      fn(msg);
    }
  }

  public reconnectNow() {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopHeartbeat();
    this.failedAttempts = 0;

    if (this.relay) {
      this.relay.disconnect();
      this.relay = null;
    }
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      try {
        old.close();
      } catch {
        // ignore
      }
    }
    this.transport = 'ws';
    this.connected = false;
    this.connect();
  }

  private startHeartbeat() {
    this.stopHeartbeat();
    this.heartbeatTimer = window.setInterval(() => {
      this.sendHeartbeat();
    }, HEARTBEAT_INTERVAL_MS);
  }

  private sendHeartbeat() {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    if (this.pongTimer !== null) return;
    try {
      this.ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
    } catch {
      this.reconnectNow();
      return;
    }
    this.pongTimer = window.setTimeout(() => {
      this.pongTimer = null;
      if (this.ws) {
        try {
          this.ws.close();
        } catch {
          // ignore
        }
      }
    }, PONG_TIMEOUT_MS);
  }

  private clearPongTimer() {
    if (this.pongTimer !== null) {
      clearTimeout(this.pongTimer);
      this.pongTimer = null;
    }
  }

  private stopHeartbeat() {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.clearPongTimer();
  }

  private scheduleReconnect() {
    if (this.reconnectTimer !== null) return;
    const base = Math.min(
      MAX_BACKOFF_MS,
      1000 * Math.pow(1.6, Math.max(0, this.failedAttempts - 1)),
    );
    const jitter = Math.random() * 400;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, base + jitter);
  }

  private setState(next: ConnectionState) {
    this.state = next;
    for (const fn of this.statusListeners) {
      fn(this.connected, next, this.transport);
    }
  }

  public send(msg: ClientToServerMsg) {
    if (this.transport === 'relay' && this.relay && this.connected) {
      this.relay.send(msg);
      return;
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      if (msg.type === 'game:player_state' && this.ws.bufferedAmount > 4096) {
        return;
      }
      this.ws.send(JSON.stringify(msg));
    } else {
      if (
        msg.type !== 'game:player_state' &&
        msg.type !== 'ping' &&
        msg.type !== 'room:resume'
      ) {
        this.queue.push(msg);
        if (this.queue.length > 20) this.queue.shift();
      }
    }
  }

  public onMessage(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  public onStatus(fn: StatusListener): () => void {
    this.statusListeners.add(fn);
    fn(this.connected, this.state, this.transport);
    return () => {
      this.statusListeners.delete(fn);
    };
  }

  public onLatency(fn: LatencyListener): () => void {
    this.latencyListeners.add(fn);
    fn(this.oneWayLatencyMs);
    return () => {
      this.latencyListeners.delete(fn);
    };
  }

  private emitLatency(oneWayMs: number) {
    this.oneWayLatencyMs = Math.max(0, Math.min(400, oneWayMs));
    for (const fn of this.latencyListeners) {
      fn(this.oneWayLatencyMs);
    }
  }

  public disconnect() {
    this.closedManually = true;
    this.stopHeartbeat();
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.handleOnline);
      document.removeEventListener('visibilitychange', this.handleVisibility);
    }
    if (this.relay) {
      this.relay.disconnect();
      this.relay = null;
    }
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      try {
        old.close();
      } catch {
        // ignore
      }
    }
  }
}
