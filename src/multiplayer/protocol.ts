import type { PlayerId } from '../game/types';

export type RoomPhase = 'waiting' | 'playing' | 'level_clear';

export interface RoomMemberInfo {
  clientId: string;
  name: string;
  slot: PlayerId;
  ready: boolean;
}

export interface RoomSummary {
  code: string;
  name: string;
  hostName: string;
  levelIndex: number;
  isPublic: boolean;
  phase: RoomPhase;
  playerCount: number;
  maxPlayers: number;
}

export interface SyncedPlayerTransform {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  grounded: boolean;
  onPortal: boolean;
  /** Optional sender monotonic timestamp (ms) for adaptive snapshot interpolation */
  t?: number;
}

export interface SyncedCrateTransform {
  id: string;
  x: number;
  y: number;
  z: number;
}

export interface RoomChatMessage {
  id: string;
  sender: string;
  slot: PlayerId | null;
  text: string;
  ts: number;
}

export interface RoomSnapshot {
  code: string;
  name: string;
  hostId: string;
  levelIndex: number;
  isPublic: boolean;
  phase: RoomPhase;
  members: RoomMemberInfo[];
  latchedSwitches: string[];
  activeCheckpointIndex?: number;
  crates: SyncedCrateTransform[];
  playerStates: {
    1: SyncedPlayerTransform;
    2: SyncedPlayerTransform;
  };
  elapsedSeconds: number;
  chat: RoomChatMessage[];
}

export type ClientToServerMsg =
  | { type: 'ping'; ts: number }
  | { type: 'lobby:subscribe'; name: string }
  | { type: 'lobby:set_name'; name: string }
  | {
      type: 'room:create';
      name: string;
      roomName: string;
      levelIndex: number;
      isPublic: boolean;
      resumeToken?: string;
    }
  | { type: 'room:join'; name: string; code: string; resumeToken?: string }
  | { type: 'room:resume'; code: string; resumeToken: string; name: string }
  | { type: 'room:leave' }
  | { type: 'room:choose_slot'; slot: PlayerId }
  | { type: 'room:ready'; ready: boolean }
  | { type: 'room:set_level'; levelIndex: number }
  | { type: 'room:start' }
  | { type: 'room:restart' }
  | { type: 'room:next_level' }
  | { type: 'room:back_to_lobby' }
  | { type: 'room:chat'; text: string }
  | { type: 'game:player_state'; state: SyncedPlayerTransform }
  | { type: 'game:crate_state'; crate: SyncedCrateTransform }
  | { type: 'game:latch_switch'; switchId: string }
  | { type: 'game:checkpoint'; checkpointIndex: number };

export type ServerToClientMsg =
  | { type: 'pong'; ts: number }
  | { type: 'welcome'; clientId: string }
  | { type: 'lobby:rooms'; rooms: RoomSummary[] }
  | { type: 'room:state'; room: RoomSnapshot }
  | { type: 'room:resumed'; clientId: string; room: RoomSnapshot }
  | { type: 'room:resume_failed' }
  | { type: 'room:closed'; reason: string }
  | { type: 'room:error'; message: string }
  | { type: 'room:chat'; message: RoomChatMessage }
  | {
      type: 'game:player_state';
      slot: PlayerId;
      state: SyncedPlayerTransform;
    }
  | { type: 'game:crate_state'; crate: SyncedCrateTransform }
  | { type: 'game:latch_switch'; switchId: string }
  | { type: 'game:checkpoint'; checkpointIndex: number }
  | { type: 'game:level_clear'; elapsedSeconds: number };
