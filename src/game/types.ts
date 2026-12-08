export type ControlMode = 'solo' | 'coop' | 'online';

export type CameraPovMode = 'follow' | 'overview';

export type PlayerId = 1 | 2;

export type SwitchSymbol = 'circle' | 'diamond' | 'triangle' | 'hex';

export type WorldTheme = 'day' | 'sunset' | 'night' | 'snow';

export interface TileDef {
  x: number;
  z: number;
  h: number; // Height level (0, 1, 2, 3...)
  kind?: 'normal' | 'wall' | 'fragile';
  breakDelay?: number; // Seconds before fragile tile drops (default 0.85)
  respawnDelay?: number; // Seconds before fragile tile reforms (default 3.4)
}

export interface SwitchDef {
  id: string;
  x: number;
  z: number;
  h: number;
  mode: 'hold' | 'latch' | 'timed';
  duration?: number; // Active countdown seconds for timed mode (default 6.0)
  color: string;
  symbol: SwitchSymbol;
}

export interface TeleporterDef {
  id: string;
  pairId: string; // Two pads sharing pairId warp between each other
  x: number;
  z: number;
  h: number;
  color: string;
}

export interface CheckpointDef {
  id: string;
  x: number;
  z: number;
  h: number;
  p1Respawn?: { x: number; z: number; h: number };
  p2Respawn?: { x: number; z: number; h: number };
}

export interface SpikeDef {
  id: string;
  x: number;
  z: number;
  h: number;
  mode: 'static' | 'cycle';
  cyclePeriod?: number;
  activeRatio?: number;
  phase?: number;
}

export interface MoverDef {
  id: string;
  x1: number;
  z1: number;
  h1: number;
  x2: number;
  z2: number;
  h2: number;
  speed?: number;
  phase?: number;
  color?: string;
}

export interface BouncePadDef {
  id: string;
  x: number;
  z: number;
  h: number;
  power?: number;
  color?: string;
}

export interface BridgeDef {
  id: string;
  tiles: Array<{ x: number; z: number; h: number }>;
  linkedSwitchIds: string[];
  color: string;
  symbol: SwitchSymbol;
}

export interface GateDef {
  id: string;
  x: number;
  z: number;
  h: number;
  linkedSwitchIds: string[];
  color: string;
  symbol: SwitchSymbol;
}

export interface ElevatorDef {
  id: string;
  x: number;
  z: number;
  minH: number;
  maxH: number;
  linkedSwitchIds: string[];
  color: string;
  symbol: SwitchSymbol;
}

export interface CrateDef {
  id: string;
  x: number;
  z: number;
  h: number;
}

export interface PortalDef {
  playerId: PlayerId;
  x: number;
  z: number;
  h: number;
}

export interface LevelDef {
  id: number;
  title: string;
  subtitle: string;
  hint: string;
  theme?: WorldTheme;
  p1Spawn: { x: number; z: number; h: number };
  p2Spawn: { x: number; z: number; h: number };
  tiles: TileDef[];
  switches: SwitchDef[];
  bridges: BridgeDef[];
  gates: GateDef[];
  elevators: ElevatorDef[];
  crates: CrateDef[];
  teleporters?: TeleporterDef[];
  checkpoints?: CheckpointDef[];
  spikes?: SpikeDef[];
  movers?: MoverDef[];
  bouncePads?: BouncePadDef[];
  portals: [PortalDef, PortalDef];
}

export interface HudSnapshot {
  levelIndex: number;
  totalLevels: number;
  levelTitle: string;
  levelSubtitle: string;
  levelHint: string;
  activePlayer: PlayerId;
  cameraPov: CameraPovMode;
  p1OnPortal: boolean;
  p2OnPortal: boolean;
  switchesActive: number;
  switchesTotal: number;
  elapsedSeconds: number;
  isLevelComplete: boolean;
  isAllComplete: boolean;
}
