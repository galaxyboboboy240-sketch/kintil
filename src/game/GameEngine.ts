import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { LEVELS } from './levels';
import {
  STEP_H,
  TILE_BASE_DEPTH,
  createBouncePadGroup,
  createCharacterRig,
  createCheckpointGroup,
  createCliffBumpTexture,
  createCliffStoneTexture,
  createContactShadowTexture,
  createCrateGroup,
  createCrateTexture,
  createFragileTexture,
  createMoverGroup,
  createPortalGroup,
  createSpikeGroup,
  createStoneBumpTexture,
  createStoneTexture,
  createSymbolTexture,
  createTeleporterGroup,
  type CharacterRig,
} from './models';
import { sound } from './sound';
import type {
  CameraPovMode,
  ControlMode,
  HudSnapshot,
  LevelDef,
  PlayerId,
  WorldTheme,
} from './types';
import type {
  RoomSnapshot,
  SyncedCrateTransform,
  SyncedPlayerTransform,
} from '../multiplayer/protocol';

export interface OnlineSyncCallbacks {
  onSendPlayerState: (state: SyncedPlayerTransform) => void;
  onSendCrateState: (crate: SyncedCrateTransform) => void;
  onSendLatchSwitch: (switchId: string) => void;
  onSendCheckpoint?: (checkpointIndex: number) => void;
  onRequestRestart: () => void;
}

const GRAVITY = -24;
const JUMP_VY = 7.25;
const MOVE_SPEED = 3.7;
const PLAYER_RADIUS = 0.25;
const PLAYER_HEAD_H = 0.86;
const CRATE_SIZE = 0.82;
const CRATE_HALF = CRATE_SIZE / 2;

interface PlayerState {
  id: PlayerId;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  grounded: boolean;
  standingOnPartner: boolean;
  teleportCooldown: number;
  coyoteTimer: number;
  jumpBuffer: number;
  walkCycle: number;
  rig: CharacterRig;
  onPortal: boolean;
}

interface CrateState {
  id: string;
  x: number;
  y: number;
  z: number;
  vy: number;
  grounded: boolean;
  mesh: THREE.Group;
}

interface SwitchRuntime {
  id: string;
  x: number;
  y: number;
  z: number;
  mode: 'hold' | 'latch' | 'timed';
  duration: number;
  timer: number;
  lastTickSec: number;
  active: boolean;
  latched: boolean;
  padMesh: THREE.Mesh;
  crystalMesh?: THREE.Mesh;
  timerRingMesh?: THREE.Mesh;
}

interface FragileTileRuntime {
  x: number;
  y: number;
  z: number;
  breakDelay: number;
  respawnDelay: number;
  state: 'solid' | 'shaking' | 'broken';
  timer: number;
  mesh: THREE.Group;
  slabMat: THREE.MeshStandardMaterial;
}

interface TeleporterRuntime {
  id: string;
  pairId: string;
  x: number;
  y: number;
  z: number;
  core: THREE.Mesh;
  ringA: THREE.Mesh;
  ringB: THREE.Mesh;
}

interface CheckpointRuntime {
  id: string;
  index: number;
  x: number;
  y: number;
  z: number;
  p1Respawn: { x: number; z: number; h: number };
  p2Respawn: { x: number; z: number; h: number };
  activated: boolean;
  ring: THREE.Mesh;
  flag: THREE.Mesh;
  orb: THREE.Mesh;
}

interface BridgeRuntime {
  id: string;
  tiles: Array<{ x: number; z: number; h: number }>;
  linkedSwitchIds: string[];
  progress: number;
  meshes: THREE.Mesh[];
}

interface GateRuntime {
  id: string;
  x: number;
  y: number;
  z: number;
  linkedSwitchIds: string[];
  openProgress: number; // 0 = closed, 1 = open
  barrierGroup: THREE.Group;
}

interface ElevatorRuntime {
  id: string;
  x: number;
  z: number;
  minY: number;
  maxY: number;
  currentY: number;
  prevY: number;
  linkedSwitchIds: string[];
  mesh: THREE.Group;
}

interface PortalRuntime {
  playerId: PlayerId;
  x: number;
  y: number;
  z: number;
  ring: THREE.Mesh;
  core: THREE.Mesh;
  gem: THREE.Mesh;
}

interface SpikeRuntime {
  id: string;
  x: number;
  y: number;
  z: number;
  mode: 'static' | 'cycle';
  cyclePeriod: number;
  activeRatio: number;
  phase: number;
  ext: number;
  cluster: THREE.Group;
  rimMat: THREE.MeshStandardMaterial;
}

interface MoverRuntime {
  id: string;
  x1: number;
  y1: number;
  z1: number;
  x2: number;
  y2: number;
  z2: number;
  x: number;
  y: number;
  z: number;
  prevX: number;
  prevY: number;
  prevZ: number;
  speed: number;
  phase: number;
  mesh: THREE.Group;
  thruster: THREE.Mesh;
}

interface BouncePadRuntime {
  id: string;
  x: number;
  y: number;
  z: number;
  power: number;
  animTimer: number;
  cap: THREE.Mesh;
  ringMat: THREE.MeshStandardMaterial;
}

interface SolidBox {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  topY: number;
  minY: number;
}

export interface VirtualInput {
  dx: number;
  dz: number;
  jumpQueued: boolean;
}

// Reusable module-level math helpers (zero GC in render loop)
const _camForward = new THREE.Vector3();
const _camRight = new THREE.Vector3();
const _upVec = new THREE.Vector3(0, 1, 0);
const _lookTarget = new THREE.Vector3();
const _mat4 = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3();

interface RemoteSnapshot {
  t: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  grounded: boolean;
}

/** Cubic Hermite spline with gentle overshoot clamping for crisp turns and stops. */
function hermite(
  p0: number,
  v0: number,
  p1: number,
  v1: number,
  dtSec: number,
  u: number,
): number {
  const chord = p1 - p0;
  let m0 = v0 * dtSec;
  let m1 = v1 * dtSec;
  // Prevent spline bowing/overshoot when hitting a wall or reversing inside a single tick
  const maxSlope = Math.abs(chord) * 2.5 + 0.015;
  if (Math.abs(m0) > maxSlope) m0 = Math.sign(m0) * maxSlope;
  if (Math.abs(m1) > maxSlope) m1 = Math.sign(m1) * maxSlope;
  const u2 = u * u;
  const u3 = u2 * u;
  const h00 = 2 * u3 - 3 * u2 + 1;
  const h10 = u3 - 2 * u2 + u;
  const h01 = -2 * u3 + 3 * u2;
  const h11 = u3 - u2;
  return h00 * p0 + h10 * m0 + h01 * p1 + h11 * m1;
}

/** Shortest-arc angular linear interpolation (radians). */
function lerpAngle(a: number, b: number, t: number): number {
  let diff = b - a;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

interface CloudPuffMeta {
  index: number;
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  speed: number;
}

export class PepeloGameEngine {
  private container: HTMLElement;
  private onHudUpdate: (hud: HudSnapshot) => void;

  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private isSoftwareGl: boolean;
  private isMobileTouch: boolean;
  private frameId = 0;
  private disposed = false;

  private levelGroup = new THREE.Group();
  private hemiLight!: THREE.HemisphereLight;
  private keyLight!: THREE.DirectionalLight;
  private rimLight!: THREE.DirectionalLight;
  private cloudInstanced: THREE.InstancedMesh | null = null;
  private cloudPuffs: CloudPuffMeta[] = [];
  private ambientParticles: THREE.Points | null = null;
  private ambientParticleMode: 'none' | 'stars' | 'snow' = 'none';

  private levelIndex = 0;
  private currentLevel: LevelDef = LEVELS[0];
  private mode: ControlMode = 'solo';
  private activePlayer: PlayerId = 1;
  private paused = false;

  private onlineSlot: PlayerId = 1;
  private onlineCallbacks: OnlineSyncCallbacks | null = null;
  private remotePlayerTarget: SyncedPlayerTransform | null = null;
  private remoteSnapshots: RemoteSnapshot[] = [];
  private remoteClockOffset = 0;
  private remoteClockSynced = false;
  private remoteLastTransit = 0;
  private remoteJitterMs = 8;
  private remotePktIntervalMs = 50;
  private remoteInterpDelayMs = 68;
  private remoteRenderTime = 0;
  private remoteRenderTimeInit = false;
  private remoteWasExtrapolating = false;
  private remoteLeadVx = 0;
  private remoteLeadVz = 0;
  private remoteLeadSec = 0;
  private remoteWallScaleX = 1;
  private remoteWallScaleZ = 1;
  private remoteAirTimer = 0;
  private remoteAnimSpeed = 0;
  private remoteOneWaySec = 0.08;
  private remoteCrateTargets = new Map<string, SyncedCrateTransform>();
  private locallyPushedCrates = new Set<string>();
  private dirtyCrates = new Set<string>();
  private netSyncAccum = 0;
  private crateSyncAccum = 0;
  private lastSentOnPortal = false;
  private lastSentGrounded = true;
  private lastSentVx = 0;
  private lastSentVz = 0;
  private lastSentX = NaN;
  private lastSentY = NaN;
  private lastSentZ = NaN;
  private forceUrgentSend = false;

  private players!: [PlayerState, PlayerState];
  private crates: CrateState[] = [];
  private switches: SwitchRuntime[] = [];
  private switchMap = new Map<string, SwitchRuntime>();
  private bridges: BridgeRuntime[] = [];
  private gates: GateRuntime[] = [];
  private elevators: ElevatorRuntime[] = [];
  private fragileTiles: FragileTileRuntime[] = [];
  private teleporters: TeleporterRuntime[] = [];
  private checkpoints: CheckpointRuntime[] = [];
  private activeCheckpointIndex = -1;
  private portals: PortalRuntime[] = [];
  private spikes: SpikeRuntime[] = [];
  private movers: MoverRuntime[] = [];
  private bouncePads: BouncePadRuntime[] = [];
  private staticBoxes: SolidBox[] = [];
  private scratchBoxes: SolidBox[] = [];
  private scratchCrateBoxes: SolidBox[] = [];

  private keys = new Set<string>();
  private virtualP1: VirtualInput = { dx: 0, dz: 0, jumpQueued: false };
  private virtualP2: VirtualInput = { dx: 0, dz: 0, jumpQueued: false };

  // Orbit & POV camera spherical params
  private camPov: CameraPovMode = 'follow';
  private camYaw = Math.PI * 0.25;
  private camTargetYaw = Math.PI * 0.25;
  private camPitch = 0.46;
  private camTargetPitch = 0.46;
  private camDist = 8.4;
  private camTargetDist = 8.4;
  private camZoomBias = 0;
  private camCenter = new THREE.Vector3(5, 0.8, 2);
  private canvasPointers = new Map<number, { x: number; y: number }>();
  private lastPinchDist = 0;
  private orientationTimer = 0;
  private homeShowcase = false;

  private elapsedSeconds = 0;
  private levelComplete = false;
  private allComplete = false;
  private lastTime = performance.now();
  private lastRenderTime = 0;
  private renderFrameCounter = 0;
  private hudSyncAccum = 0;

  private shadowTex: THREE.CanvasTexture;
  private crateTex: THREE.CanvasTexture;
  private stoneTopTexA: THREE.CanvasTexture;
  private stoneTopTexB: THREE.CanvasTexture;
  private stoneBumpTex: THREE.CanvasTexture;
  private cliffStoneTex: THREE.CanvasTexture;
  private cliffBumpTex: THREE.CanvasTexture;
  private levelDisposables: Array<{ dispose: () => void }> = [];

  constructor(
    container: HTMLElement,
    onHudUpdate: (hud: HudSnapshot) => void,
  ) {
    this.container = container;
    this.onHudUpdate = onHudUpdate;

    // Software WebGL guard
    this.isSoftwareGl = (() => {
      const gl = document.createElement('canvas').getContext('webgl2');
      if (!gl) return true;
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
      const gpu = String(gl.getParameter(param));
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
    })();

    this.isMobileTouch =
      window.matchMedia('(pointer: coarse)').matches ||
      /Android|webOS|iPhone|iPad|iPod/i.test(navigator.userAgent);

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl && !this.isMobileTouch,
      powerPreference: this.isMobileTouch ? 'low-power' : 'high-performance',
      stencil: false,
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    const maxDpr = this.isMobileTouch ? 1.2 : 2;
    this.renderer.setPixelRatio(
      this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, maxDpr),
    );
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = this.isMobileTouch
      ? THREE.BasicShadowMap
      : THREE.PCFSoftShadowMap;
    if (this.isMobileTouch && !this.isSoftwareGl) {
      this.renderer.shadowMap.autoUpdate = false;
      this.renderer.shadowMap.needsUpdate = true;
    }
    this.renderer.setSize(
      Math.max(1, container.clientWidth),
      Math.max(1, container.clientHeight),
    );
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.style.touchAction = 'none';
    container.appendChild(this.renderer.domElement);

    // Scene & horizon-matched atmospheric fog
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xd6e8f6);
    this.scene.fog = new THREE.FogExp2(0xd6e8f6, 0.018);

    // Studio PBR environment reflection
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const roomEnv = new RoomEnvironment();
    this.scene.environment = pmrem.fromScene(roomEnv, 0.04).texture;
    roomEnv.dispose();
    pmrem.dispose();

    // Camera with portrait-aware FOV
    const aspect =
      Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight);
    const initialFov = this.computeResponsiveFov(aspect);
    this.camera = new THREE.PerspectiveCamera(initialFov, aspect, 0.1, 140);

    // 3-point warm/cool studio lighting (dynamically tinted per world theme)
    this.hemiLight = new THREE.HemisphereLight(0xe0f2fe, 0x94a3b8, 0.75);
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight(0xfff5e4, 1.55);
    this.keyLight.position.set(14, 22, 12);
    this.keyLight.castShadow = !this.isSoftwareGl;
    const shadowRes = this.isMobileTouch ? 512 : 1024;
    this.keyLight.shadow.mapSize.set(shadowRes, shadowRes);
    this.keyLight.shadow.camera.near = 2;
    this.keyLight.shadow.camera.far = 70;
    this.keyLight.shadow.camera.left = -20;
    this.keyLight.shadow.camera.right = 20;
    this.keyLight.shadow.camera.top = 16;
    this.keyLight.shadow.camera.bottom = -16;
    this.keyLight.shadow.bias = -0.0005;
    this.keyLight.shadow.normalBias = 0.02;
    this.keyLight.target.position.set(6, 0, 2);
    this.scene.add(this.keyLight, this.keyLight.target);

    this.rimLight = new THREE.DirectionalLight(0xbae6fd, 0.55);
    this.rimLight.position.set(-10, 10, -12);
    this.scene.add(this.rimLight);

    // Shared procedural textures (cap anisotropy on mobile to save GPU bandwidth & heat)
    const rawAniso = this.renderer.capabilities.getMaxAnisotropy();
    const maxAniso = this.isMobileTouch ? Math.min(4, rawAniso) : rawAniso;
    this.shadowTex = createContactShadowTexture();
    this.crateTex = createCrateTexture(maxAniso);
    this.stoneTopTexA = createStoneTexture('#9ba09d', '#6b7270', maxAniso, 0);
    this.stoneTopTexB = createStoneTexture('#8d9390', '#606765', maxAniso, 1);
    this.stoneBumpTex = createStoneBumpTexture(maxAniso);
    this.cliffStoneTex = createCliffStoneTexture(maxAniso);
    this.cliffBumpTex = createCliffBumpTexture(maxAniso);

    this.scene.add(this.levelGroup);
    this.buildSkyClouds();

    this.loadLevel(0);

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    this.attachEvents();
    this.lastTime = performance.now();
    this.tick();
  }

  private buildSkyClouds() {
    const cloudMat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
    });
    const puffGeo = new THREE.BoxGeometry(1, 0.65, 1);

    this.cloudPuffs = [];
    for (let i = 0; i < 14; i++) {
      const puffs = 3 + (i % 3);
      const baseX = -12 + i * 2.8;
      const baseY = -3.8 - (i % 4) * 0.9;
      const baseZ = -8 + ((i * 5) % 20);
      const speed = 0.18 + (i % 4) * 0.06;

      for (let p = 0; p < puffs; p++) {
        const sx = 1.6 + ((p * 0.7) % 1.4);
        const sy = 0.8 + ((p * 0.3) % 0.5);
        const sz = 1.4 + ((p * 0.5) % 1.1);
        this.cloudPuffs.push({
          index: this.cloudPuffs.length,
          x: baseX + (p - 1) * 1.15,
          y: baseY + (p % 2) * 0.28,
          z: baseZ + ((p * 2) % 3 - 1) * 0.4,
          sx,
          sy,
          sz,
          speed,
        });
      }
    }

    const inst = new THREE.InstancedMesh(
      puffGeo,
      cloudMat,
      this.cloudPuffs.length,
    );
    inst.frustumCulled = false;
    for (const puff of this.cloudPuffs) {
      _pos.set(puff.x, puff.y, puff.z);
      _scale.set(puff.sx, puff.sy, puff.sz);
      _mat4.compose(_pos, _quat, _scale);
      inst.setMatrixAt(puff.index, _mat4);
    }
    inst.instanceMatrix.needsUpdate = true;
    this.cloudInstanced = inst;
    this.scene.add(inst);
  }

  private clearLevelObjects() {
    const disposed = new Set<unknown>();
    this.levelGroup.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        if (obj.geometry && !disposed.has(obj.geometry)) {
          obj.geometry.dispose();
          disposed.add(obj.geometry);
        }
        const mats = Array.isArray(obj.material)
          ? obj.material
          : [obj.material];
        for (const m of mats) {
          if (m && !disposed.has(m)) {
            m.dispose();
            disposed.add(m);
          }
        }
      }
    });
    while (this.levelGroup.children.length > 0) {
      this.levelGroup.remove(this.levelGroup.children[0]);
    }
    for (const d of this.levelDisposables) {
      if (!disposed.has(d)) {
        d.dispose();
        disposed.add(d);
      }
    }
    this.levelDisposables = [];
    this.crates = [];
    this.switches = [];
    this.switchMap.clear();
    this.bridges = [];
    this.gates = [];
    this.elevators = [];
    this.fragileTiles = [];
    this.teleporters = [];
    this.checkpoints = [];
    this.activeCheckpointIndex = -1;
    this.portals = [];
    this.spikes = [];
    this.movers = [];
    this.bouncePads = [];
    this.staticBoxes = [];
    this.ambientParticles = null;
    this.ambientParticleMode = 'none';
    this.locallyPushedCrates.clear();
    this.dirtyCrates.clear();
  }

  public loadLevel(index: number) {
    this.clearLevelObjects();
    this.levelIndex = Math.max(0, Math.min(LEVELS.length - 1, index));
    this.currentLevel = LEVELS[this.levelIndex];
    this.elapsedSeconds = 0;
    this.levelComplete = false;
    this.allComplete = false;
    this.activePlayer = this.mode === 'online' ? this.onlineSlot : 1;

    const lv = this.currentLevel;
    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();

    // Compute level bounding center and cache static collision boxes once
    let minX = Infinity,
      maxX = -Infinity,
      minZ = Infinity,
      maxZ = -Infinity;

    const checkerATiles: typeof lv.tiles = [];
    const checkerBTiles: typeof lv.tiles = [];
    const normalTiles: typeof lv.tiles = [];
    const wallTiles: typeof lv.tiles = [];
    const fragileDefs: typeof lv.tiles = [];

    const hasLowerSurfaceUnder = (x: number, z: number, h: number): boolean => {
      for (const other of lv.tiles) {
        if (other.x === x && other.z === z && other.h <= h - 2) return true;
      }
      for (const br of lv.bridges) {
        for (const bt of br.tiles) {
          if (bt.x === x && bt.z === z && bt.h <= h - 2) return true;
        }
      }
      return false;
    };

    const floatingDeckKeys = new Set<string>();
    for (const t of lv.tiles) {
      minX = Math.min(minX, t.x);
      maxX = Math.max(maxX, t.x);
      minZ = Math.min(minZ, t.z);
      maxZ = Math.max(maxZ, t.z);

      if (t.kind === 'fragile') {
        fragileDefs.push(t);
        continue;
      }

      const topY = t.h * STEP_H;
      const isFloatingDeck =
        t.kind !== 'wall' && hasLowerSurfaceUnder(t.x, t.z, t.h);
      if (isFloatingDeck) {
        floatingDeckKeys.add(`${t.x},${t.z},${t.h}`);
      }
      this.staticBoxes.push({
        minX: t.x - 0.5,
        maxX: t.x + 0.5,
        minZ: t.z - 0.5,
        maxZ: t.z + 0.5,
        topY,
        minY: isFloatingDeck ? topY - 0.28 : -5,
      });

      if (t.kind === 'wall') {
        wallTiles.push(t);
      } else {
        normalTiles.push(t);
        if (Math.abs(t.x + t.z) % 2 === 0) checkerATiles.push(t);
        else checkerBTiles.push(t);
      }
    }
    const centerX = (minX + maxX) / 2;
    const centerZ = (minZ + maxZ) / 2;
    this.keyLight.target.position.set(centerX, 0, centerZ);
    if (this.camPov === 'follow') {
      const startSpawn =
        this.mode === 'online' && this.onlineSlot === 2
          ? lv.p2Spawn
          : lv.p1Spawn;
      this.camCenter.set(startSpawn.x, startSpawn.h * STEP_H + 0.78, startSpawn.z);
    } else {
      this.camCenter.set(centerX, 0.85, centerZ);
    }

    // Apply visual world theme (day / sunset / night / snow)
    const theme: WorldTheme = lv.theme ?? 'day';
    const palettes: Record<
      WorldTheme,
      {
        sky: number;
        fogDensity: number;
        exposure: number;
        hemiSky: number;
        hemiGround: number;
        hemiInt: number;
        keyColor: number;
        keyInt: number;
        rimColor: number;
        rimInt: number;
        cloud: number;
        topTintA: number;
        topTintB: number;
        cliff: number;
        trim: number;
        wall: number;
      }
    > = {
      day: {
        sky: 0xd6e8f6,
        fogDensity: 0.017,
        exposure: 1.08,
        hemiSky: 0xe0f2fe,
        hemiGround: 0x94a3b8,
        hemiInt: 0.75,
        keyColor: 0xfff5e4,
        keyInt: 1.55,
        rimColor: 0xbae6fd,
        rimInt: 0.55,
        cloud: 0xffffff,
        topTintA: 0xf4f1ea,
        topTintB: 0xe9e5dc,
        cliff: 0x82776b,
        trim: 0x629654,
        wall: 0x76818e,
      },
      sunset: {
        sky: 0xf4bfa0,
        fogDensity: 0.019,
        exposure: 1.06,
        hemiSky: 0xffedd5,
        hemiGround: 0x7c4a58,
        hemiInt: 0.72,
        keyColor: 0xffc88a,
        keyInt: 1.65,
        rimColor: 0xd8b4fe,
        rimInt: 0.62,
        cloud: 0xffe4d0,
        topTintA: 0xf6cdb3,
        topTintB: 0xe9bea1,
        cliff: 0x8c5648,
        trim: 0xc27745,
        wall: 0x735666,
      },
      night: {
        sky: 0x151e36,
        fogDensity: 0.018,
        exposure: 1.12,
        hemiSky: 0x64748b,
        hemiGround: 0x1e293b,
        hemiInt: 0.78,
        keyColor: 0xbdd7ff,
        keyInt: 1.38,
        rimColor: 0x38bdf8,
        rimInt: 0.75,
        cloud: 0x2c3c61,
        topTintA: 0x9bb0ce,
        topTintB: 0x899ec0,
        cliff: 0x3b495d,
        trim: 0x2dd4bf,
        wall: 0x4b5b73,
      },
      snow: {
        sky: 0x5c7c9e,
        fogDensity: 0.015,
        exposure: 0.9,
        hemiSky: 0x95b3d1,
        hemiGround: 0x33465c,
        hemiInt: 0.56,
        keyColor: 0xdbeafe,
        keyInt: 1.02,
        rimColor: 0x60a5fa,
        rimInt: 0.45,
        cloud: 0xb7cde3,
        topTintA: 0xb7cadf,
        topTintB: 0xa5bad1,
        cliff: 0x46586d,
        trim: 0x5c8ab5,
        wall: 0x3c4f63,
      },
    };
    const pal = palettes[theme];
    (this.scene.background as THREE.Color).setHex(pal.sky);
    this.scene.fog = new THREE.FogExp2(pal.sky, pal.fogDensity);
    this.renderer.toneMappingExposure = pal.exposure;
    this.hemiLight.color.setHex(pal.hemiSky);
    this.hemiLight.groundColor.setHex(pal.hemiGround);
    this.hemiLight.intensity = pal.hemiInt;
    this.keyLight.color.setHex(pal.keyColor);
    this.keyLight.intensity = pal.keyInt;
    this.rimLight.color.setHex(pal.rimColor);
    this.rimLight.intensity = pal.rimInt;
    if (this.cloudInstanced) {
      (this.cloudInstanced.material as THREE.MeshLambertMaterial).color.setHex(
        pal.cloud,
      );
    }

    // Lightweight atmospheric particles for night (twinkling stars) and snow (drifting flakes)
    if (theme === 'night' || theme === 'snow') {
      const count = this.isMobileTouch ? 65 : 110;
      const positions = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) {
        positions[i * 3] = centerX + ((i * 73) % 34) - 17;
        positions[i * 3 + 1] =
          theme === 'night'
            ? 3.8 + ((i * 29) % 12)
            : -1 + ((i * 41) % 11);
        positions[i * 3 + 2] = centerZ + ((i * 53) % 28) - 14;
      }
      const pGeo = new THREE.BufferGeometry();
      pGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      const pMat = new THREE.PointsMaterial({
        color: theme === 'night' ? 0xe0f2fe : 0xffffff,
        size: theme === 'night' ? 0.16 : 0.14,
        transparent: true,
        opacity: theme === 'night' ? 0.85 : 0.78,
        depthWrite: false,
      });
      this.levelDisposables.push(pGeo, pMat);
      const pts = new THREE.Points(pGeo, pMat);
      pts.frustumCulled = false;
      this.ambientParticles = pts;
      this.ambientParticleMode = theme === 'night' ? 'stars' : 'snow';
      this.levelGroup.add(pts);
    }

    // Materials for stone islands
    const topMatA = new THREE.MeshStandardMaterial({
      map: this.stoneTopTexA,
      bumpMap: this.stoneBumpTex,
      bumpScale: 0.045,
      color: pal.topTintA,
      roughness: theme === 'snow' ? 0.88 : 0.86,
      metalness: 0.04,
    });
    const topMatB = new THREE.MeshStandardMaterial({
      map: this.stoneTopTexB,
      bumpMap: this.stoneBumpTex,
      bumpScale: 0.045,
      color: pal.topTintB,
      roughness: theme === 'snow' ? 0.88 : 0.86,
      metalness: 0.04,
    });
    const cliffMat = new THREE.MeshStandardMaterial({
      map: this.cliffStoneTex,
      bumpMap: this.cliffBumpTex,
      bumpScale: 0.055,
      color: pal.cliff,
      roughness: 0.92,
      metalness: 0.03,
    });
    const mossTrimMat = new THREE.MeshStandardMaterial({
      color: pal.trim,
      bumpMap: this.cliffBumpTex,
      bumpScale: 0.03,
      roughness: theme === 'night' ? 0.45 : 0.86,
      emissive: theme === 'night' ? 0x0d9488 : 0x000000,
      emissiveIntensity: theme === 'night' ? 0.22 : 0,
      metalness: 0.02,
    });
    const wallMat = new THREE.MeshStandardMaterial({
      map: this.cliffStoneTex,
      bumpMap: this.cliffBumpTex,
      bumpScale: 0.055,
      color: pal.wall,
      roughness: 0.82,
      metalness: 0.08,
    });
    this.levelDisposables.push(
      topMatA,
      topMatB,
      cliffMat,
      mossTrimMat,
      wallMat,
    );

    const topSlabGeo = new THREE.BoxGeometry(1, 0.16, 1);
    const trimGeo = new THREE.BoxGeometry(0.98, 0.14, 0.98);
    const cliffUnitGeo = new THREE.BoxGeometry(0.92, 1, 0.92);
    const wallUnitGeo = new THREE.BoxGeometry(0.98, 1, 0.98);
    this.levelDisposables.push(
      topSlabGeo,
      trimGeo,
      cliffUnitGeo,
      wallUnitGeo,
    );

    // Batch tile top slabs A & B
    const addInstancedTiles = (
      tiles: typeof lv.tiles,
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      castShadow: boolean,
      receiveShadow: boolean,
      getPosScale: (t: (typeof lv.tiles)[number]) => {
        y: number;
        sy: number;
      },
    ) => {
      if (tiles.length === 0) return;
      const inst = new THREE.InstancedMesh(geo, mat, tiles.length);
      inst.castShadow = castShadow;
      inst.receiveShadow = receiveShadow;
      for (let i = 0; i < tiles.length; i++) {
        const t = tiles[i];
        const { y, sy } = getPosScale(t);
        _pos.set(t.x, y, t.z);
        _scale.set(1, sy, 1);
        _mat4.compose(_pos, _quat, _scale);
        inst.setMatrixAt(i, _mat4);
      }
      inst.instanceMatrix.needsUpdate = true;
      inst.computeBoundingSphere();
      this.levelGroup.add(inst);
    };

    addInstancedTiles(checkerATiles, topSlabGeo, topMatA, true, true, (t) => ({
      y: t.h * STEP_H - 0.08,
      sy: 1,
    }));
    addInstancedTiles(checkerBTiles, topSlabGeo, topMatB, true, true, (t) => ({
      y: t.h * STEP_H - 0.08,
      sy: 1,
    }));
    addInstancedTiles(normalTiles, trimGeo, mossTrimMat, false, true, (t) => ({
      y: t.h * STEP_H - 0.22,
      sy: 1,
    }));

    const cliffTiles = normalTiles.filter(
      (t) =>
        !floatingDeckKeys.has(`${t.x},${t.z},${t.h}`) &&
        t.h * STEP_H + TILE_BASE_DEPTH - 0.28 > 0.05,
    );
    addInstancedTiles(cliffTiles, cliffUnitGeo, cliffMat, true, true, (t) => {
      const topY = t.h * STEP_H;
      const bodyDepth = topY + TILE_BASE_DEPTH - 0.28;
      return {
        y: topY - 0.29 - bodyDepth / 2,
        sy: bodyDepth,
      };
    });

    addInstancedTiles(wallTiles, wallUnitGeo, wallMat, true, true, (t) => {
      const topY = t.h * STEP_H;
      const wallH = topY + TILE_BASE_DEPTH;
      return {
        y: topY - wallH / 2,
        sy: wallH,
      };
    });

    // Fragile crumbling tiles
    if (fragileDefs.length > 0) {
      const fragileTex = createFragileTexture(
        theme === 'snow',
        theme === 'night',
        maxAniso,
      );
      const fragileGeo = new THREE.BoxGeometry(0.94, 0.16, 0.94);
      const fragileRimGeo = new THREE.BoxGeometry(0.86, 0.08, 0.86);
      const fragileRimMat = new THREE.MeshStandardMaterial({
        color: theme === 'snow' ? 0x38bdf8 : theme === 'night' ? 0x1e293b : 0xb45309,
        roughness: 0.5,
        metalness: 0.2,
      });
      this.levelDisposables.push(
        fragileTex,
        fragileGeo,
        fragileRimGeo,
        fragileRimMat,
      );

      for (const ft of fragileDefs) {
        const topY = ft.h * STEP_H;

        const group = new THREE.Group();
        group.position.set(ft.x, topY, ft.z);
        const slabMat = new THREE.MeshStandardMaterial({
          map: fragileTex,
          roughness: theme === 'snow' ? 0.68 : 0.65,
          metalness: theme === 'snow' ? 0.06 : 0.05,
          emissive: new THREE.Color(theme === 'snow' ? 0x2563eb : 0xf97316),
          emissiveIntensity: 0,
        });
        this.levelDisposables.push(slabMat);

        const slab = new THREE.Mesh(fragileGeo, slabMat);
        slab.position.y = -0.08;
        slab.castShadow = true;
        slab.receiveShadow = true;
        group.add(slab);

        const under = new THREE.Mesh(fragileRimGeo, fragileRimMat);
        under.position.y = -0.2;
        group.add(under);

        this.levelGroup.add(group);
        this.fragileTiles.push({
          x: ft.x,
          y: topY,
          z: ft.z,
          breakDelay: ft.breakDelay ?? 0.9,
          respawnDelay: ft.respawnDelay ?? 3.2,
          state: 'solid',
          timer: 0,
          mesh: group,
          slabMat,
        });
      }
    }

    // Switches
    for (const sw of lv.switches) {
      const baseY = sw.h * STEP_H;
      const swGroup = new THREE.Group();
      swGroup.position.set(sw.x, baseY, sw.z);

      const symTex = createSymbolTexture(
        sw.symbol,
        sw.color,
        '#1e293b',
        maxAniso,
      );
      this.levelDisposables.push(symTex);

      const frameMat = new THREE.MeshStandardMaterial({
        color: 0x334155,
        roughness: 0.55,
        metalness: 0.35,
      });
      const padMat = new THREE.MeshStandardMaterial({
        map: symTex,
        emissive: new THREE.Color(sw.color),
        emissiveIntensity: 0.25,
        roughness: 0.35,
        metalness: 0.2,
      });
      this.levelDisposables.push(frameMat, padMat);

      const frame = new THREE.Mesh(
        new THREE.BoxGeometry(0.76, 0.06, 0.76),
        frameMat,
      );
      frame.position.y = 0.03;
      frame.receiveShadow = true;
      swGroup.add(frame);

      const pad = new THREE.Mesh(
        new THREE.BoxGeometry(0.6, 0.07, 0.6),
        padMat,
      );
      pad.position.y = 0.075;
      pad.castShadow = true;
      swGroup.add(pad);

      let crystalMesh: THREE.Mesh | undefined;
      let timerRingMesh: THREE.Mesh | undefined;
      if (sw.mode === 'latch') {
        const cryMat = new THREE.MeshStandardMaterial({
          color: sw.color,
          emissive: new THREE.Color(sw.color),
          emissiveIntensity: 0.7,
          roughness: 0.15,
          metalness: 0.4,
        });
        this.levelDisposables.push(cryMat);
        crystalMesh = new THREE.Mesh(
          new THREE.OctahedronGeometry(0.16, 0),
          cryMat,
        );
        crystalMesh.position.y = 0.45;
        crystalMesh.castShadow = true;
        swGroup.add(crystalMesh);
      } else if (sw.mode === 'timed') {
        const ringMat = new THREE.MeshStandardMaterial({
          color: sw.color,
          emissive: new THREE.Color(sw.color),
          emissiveIntensity: 1.0,
          roughness: 0.2,
          transparent: true,
          opacity: 0.88,
        });
        this.levelDisposables.push(ringMat);
        timerRingMesh = new THREE.Mesh(
          new THREE.TorusGeometry(0.42, 0.04, 8, 24),
          ringMat,
        );
        timerRingMesh.rotation.x = Math.PI / 2;
        timerRingMesh.position.y = 0.12;
        swGroup.add(timerRingMesh);
      }

      this.levelGroup.add(swGroup);
      const swRt: SwitchRuntime = {
        id: sw.id,
        x: sw.x,
        y: baseY,
        z: sw.z,
        mode: sw.mode,
        duration: sw.duration ?? 6.5,
        timer: 0,
        lastTickSec: -1,
        active: false,
        latched: false,
        padMesh: pad,
        crystalMesh,
        timerRingMesh,
      };
      this.switches.push(swRt);
      this.switchMap.set(sw.id, swRt);
    }

    // Bridges
    for (const br of lv.bridges) {
      const symTex = createSymbolTexture(
        br.symbol,
        br.color,
        '#f1f5f9',
        maxAniso,
      );
      const activeMat = new THREE.MeshStandardMaterial({
        map: symTex,
        color: 0xffffff,
        roughness: 0.45,
        metalness: 0.25,
      });
      this.levelDisposables.push(symTex, activeMat);

      const meshes: THREE.Mesh[] = [];
      for (const bt of br.tiles) {
        const targetY = bt.h * STEP_H;
        const seg = new THREE.Mesh(
          new THREE.BoxGeometry(0.94, 0.2, 0.94),
          activeMat,
        );
        seg.position.set(bt.x, targetY - 0.1, bt.z);
        seg.scale.set(0.01, 0.01, 0.01);
        seg.visible = false;
        seg.castShadow = true;
        seg.receiveShadow = true;
        this.levelGroup.add(seg);
        meshes.push(seg);
      }

      this.bridges.push({
        id: br.id,
        tiles: br.tiles,
        linkedSwitchIds: br.linkedSwitchIds,
        progress: 0,
        meshes,
      });
    }

    // Gates
    for (const gt of lv.gates) {
      const baseY = gt.h * STEP_H;
      const gateRoot = new THREE.Group();
      gateRoot.position.set(gt.x, baseY, gt.z);

      const pillarMat = new THREE.MeshStandardMaterial({
        color: 0x334155,
        roughness: 0.5,
        metalness: 0.4,
      });
      const beamMat = new THREE.MeshStandardMaterial({
        color: gt.color,
        emissive: new THREE.Color(gt.color),
        emissiveIntensity: 0.85,
        roughness: 0.2,
        transparent: true,
        opacity: 0.85,
      });
      this.levelDisposables.push(pillarMat, beamMat);

      const postGeo = new THREE.BoxGeometry(0.14, 1.35, 0.14);
      const leftPost = new THREE.Mesh(postGeo, pillarMat);
      leftPost.position.set(0, 0.675, -0.42);
      leftPost.castShadow = true;
      const rightPost = new THREE.Mesh(postGeo, pillarMat);
      rightPost.position.set(0, 0.675, 0.42);
      rightPost.castShadow = true;
      gateRoot.add(leftPost, rightPost);

      const barrierGroup = new THREE.Group();
      for (const h of [0.28, 0.62, 0.96]) {
        const bar = new THREE.Mesh(
          new THREE.BoxGeometry(0.1, 0.12, 0.78),
          beamMat,
        );
        bar.position.y = h;
        barrierGroup.add(bar);
      }
      gateRoot.add(barrierGroup);
      this.levelGroup.add(gateRoot);

      this.gates.push({
        id: gt.id,
        x: gt.x,
        y: baseY,
        z: gt.z,
        linkedSwitchIds: gt.linkedSwitchIds,
        openProgress: 0,
        barrierGroup,
      });
    }

    // Elevators
    for (const el of lv.elevators) {
      const minY = el.minH * STEP_H;
      const elGroup = new THREE.Group();
      elGroup.position.set(el.x, minY, el.z);

      const symTex = createSymbolTexture(
        el.symbol,
        el.color,
        '#1e293b',
        maxAniso,
      );
      const deckMat = new THREE.MeshStandardMaterial({
        map: symTex,
        roughness: 0.4,
        metalness: 0.35,
      });
      const rimMat = new THREE.MeshStandardMaterial({
        color: el.color,
        roughness: 0.35,
        metalness: 0.4,
      });
      this.levelDisposables.push(symTex, deckMat, rimMat);

      const deck = new THREE.Mesh(
        new THREE.BoxGeometry(0.94, 0.18, 0.94),
        deckMat,
      );
      deck.position.y = -0.09;
      deck.castShadow = true;
      deck.receiveShadow = true;
      elGroup.add(deck);

      const rim = new THREE.Mesh(
        new THREE.BoxGeometry(0.98, 0.08, 0.98),
        rimMat,
      );
      rim.position.y = -0.2;
      elGroup.add(rim);

      this.levelGroup.add(elGroup);

      this.elevators.push({
        id: el.id,
        x: el.x,
        z: el.z,
        minY,
        maxY: el.maxH * STEP_H,
        currentY: minY,
        prevY: minY,
        linkedSwitchIds: el.linkedSwitchIds,
        mesh: elGroup,
      });
    }

    // Crates
    for (const c of lv.crates) {
      const cy = c.h * STEP_H;
      const mesh = createCrateGroup(this.crateTex);
      mesh.position.set(c.x, cy, c.z);
      this.levelGroup.add(mesh);
      this.crates.push({
        id: c.id,
        x: c.x,
        y: cy,
        z: c.z,
        vy: 0,
        grounded: true,
        mesh,
      });
    }

    // Paired Teleporters
    if (lv.teleporters) {
      for (const tp of lv.teleporters) {
        const ty = tp.h * STEP_H;
        const tpRig = createTeleporterGroup(tp.color);
        tpRig.group.position.set(tp.x, ty, tp.z);
        this.levelGroup.add(tpRig.group);
        this.teleporters.push({
          id: tp.id,
          pairId: tp.pairId,
          x: tp.x,
          y: ty,
          z: tp.z,
          core: tpRig.core,
          ringA: tpRig.ringA,
          ringB: tpRig.ringB,
        });
      }
    }

    // Checkpoints
    if (lv.checkpoints) {
      lv.checkpoints.forEach((cp, idx) => {
        const cy = cp.h * STEP_H;
        const cpRig = createCheckpointGroup();
        cpRig.group.position.set(cp.x, cy, cp.z);
        this.levelGroup.add(cpRig.group);
        this.checkpoints.push({
          id: cp.id,
          index: idx,
          x: cp.x,
          y: cy,
          z: cp.z,
          p1Respawn: cp.p1Respawn ?? { x: cp.x, z: cp.z, h: cp.h },
          p2Respawn: cp.p2Respawn ?? { x: cp.x, z: cp.z, h: cp.h },
          activated: false,
          ring: cpRig.ring,
          flag: cpRig.flag,
          orb: cpRig.orb,
        });
      });
    }

    // Spikes
    if (lv.spikes) {
      for (const sp of lv.spikes) {
        const sy = sp.h * STEP_H;
        const isCycle = sp.mode === 'cycle';
        const spikeRig = createSpikeGroup(isCycle);
        spikeRig.group.position.set(sp.x, sy, sp.z);
        const initialExt = isCycle ? 0 : 1;
        spikeRig.cluster.position.y = THREE.MathUtils.lerp(-0.42, 0.02, initialExt);
        spikeRig.cluster.visible = initialExt > 0.04;
        this.levelGroup.add(spikeRig.group);
        this.spikes.push({
          id: sp.id,
          x: sp.x,
          y: sy,
          z: sp.z,
          mode: sp.mode,
          cyclePeriod: sp.cyclePeriod ?? 2.6,
          activeRatio: sp.activeRatio ?? 0.45,
          phase: sp.phase ?? 0,
          ext: initialExt,
          cluster: spikeRig.cluster,
          rimMat: spikeRig.rimMat,
        });
      }
    }

    // Moving Platforms
    if (lv.movers) {
      for (const mv of lv.movers) {
        const y1 = mv.h1 * STEP_H;
        const y2 = mv.h2 * STEP_H;
        const speed = mv.speed ?? 1.45;
        const phase = mv.phase ?? 0;
        const t = 0.5 - 0.5 * Math.cos(this.elapsedSeconds * speed + phase);
        const ix = THREE.MathUtils.lerp(mv.x1, mv.x2, t);
        const iy = THREE.MathUtils.lerp(y1, y2, t);
        const iz = THREE.MathUtils.lerp(mv.z1, mv.z2, t);
        const moverRig = createMoverGroup(mv.color);
        moverRig.group.position.set(ix, iy, iz);
        this.levelGroup.add(moverRig.group);
        this.movers.push({
          id: mv.id,
          x1: mv.x1,
          y1,
          z1: mv.z1,
          x2: mv.x2,
          y2,
          z2: mv.z2,
          x: ix,
          y: iy,
          z: iz,
          prevX: ix,
          prevY: iy,
          prevZ: iz,
          speed,
          phase,
          mesh: moverRig.group,
          thruster: moverRig.thruster,
        });
      }
    }

    // Bounce Pads
    if (lv.bouncePads) {
      for (const bp of lv.bouncePads) {
        const by = bp.h * STEP_H;
        const padRig = createBouncePadGroup(bp.color);
        padRig.group.position.set(bp.x, by, bp.z);
        this.levelGroup.add(padRig.group);
        this.bouncePads.push({
          id: bp.id,
          x: bp.x,
          y: by,
          z: bp.z,
          power: bp.power ?? 11.4,
          animTimer: 0,
          cap: padRig.cap,
          ringMat: padRig.ringMat,
        });
      }
    }

    // Portals
    for (const p of lv.portals) {
      const py = p.h * STEP_H;
      const portalRig = createPortalGroup(p.playerId);
      portalRig.group.position.set(p.x, py, p.z);
      this.levelGroup.add(portalRig.group);
      this.portals.push({
        playerId: p.playerId,
        x: p.x,
        y: py,
        z: p.z,
        ring: portalRig.ring,
        core: portalRig.core,
        gem: portalRig.gem,
      });
    }

    // Players
    const rig1 = createCharacterRig(1, this.shadowTex);
    const rig2 = createCharacterRig(2, this.shadowTex);
    this.levelGroup.add(rig1.root, rig2.root);

    this.players = [
      {
        id: 1,
        x: lv.p1Spawn.x,
        y: lv.p1Spawn.h * STEP_H,
        z: lv.p1Spawn.z,
        vx: 0,
        vy: 0,
        vz: 0,
        yaw: 0,
        grounded: true,
        standingOnPartner: false,
        teleportCooldown: 0,
        coyoteTimer: 0,
        jumpBuffer: 0,
        walkCycle: 0,
        rig: rig1,
        onPortal: false,
      },
      {
        id: 2,
        x: lv.p2Spawn.x,
        y: lv.p2Spawn.h * STEP_H,
        z: lv.p2Spawn.z,
        vx: 0,
        vy: 0,
        vz: 0,
        yaw: 0,
        grounded: true,
        standingOnPartner: false,
        teleportCooldown: 0,
        coyoteTimer: 0,
        jumpBuffer: 0,
        walkCycle: 0,
        rig: rig2,
        onPortal: false,
      },
    ];

    this.emitHud();
  }

  public setPaused(paused: boolean) {
    this.paused = paused;
    if (paused) {
      this.keys.clear();
      this.virtualP1.dx = 0;
      this.virtualP1.dz = 0;
      this.virtualP2.dx = 0;
      this.virtualP2.dz = 0;
    }
  }

  public setHomeShowcase(active: boolean) {
    if (this.homeShowcase === active) return;
    this.homeShowcase = active;
    if (active) {
      this.camZoomBias = 0;
      this.camTargetPitch = 0.58;
    } else {
      this.resetCamera();
    }
  }

  public setMode(mode: ControlMode) {
    this.mode = mode;
    if (mode !== 'online') {
      this.onlineCallbacks = null;
      this.remotePlayerTarget = null;
      this.remoteSnapshots = [];
      this.remoteClockSynced = false;
      this.remoteJitterMs = 8;
      this.remotePktIntervalMs = 50;
      this.remoteInterpDelayMs = 68;
      this.remoteRenderTime = 0;
      this.remoteRenderTimeInit = false;
      this.remoteWasExtrapolating = false;
      this.remoteLeadVx = 0;
      this.remoteLeadVz = 0;
      this.remoteLeadSec = 0;
      this.remoteWallScaleX = 1;
      this.remoteWallScaleZ = 1;
      this.remoteAirTimer = 0;
      this.remoteAnimSpeed = 0;
      this.remoteCrateTargets.clear();
    }
    this.setCameraPovInternal(mode === 'coop' ? 'overview' : 'follow');
    this.virtualP1.dx = 0;
    this.virtualP1.dz = 0;
    this.virtualP2.dx = 0;
    this.virtualP2.dz = 0;
    this.emitHud();
  }

  public setOnlineConfig(
    slot: PlayerId,
    callbacks: OnlineSyncCallbacks | null,
  ) {
    const modeChanged = this.mode !== 'online';
    this.onlineSlot = slot;
    this.onlineCallbacks = callbacks;
    this.activePlayer = slot;
    this.mode = 'online';
    if (modeChanged) {
      this.setCameraPovInternal('follow');
    }
    this.emitHud();
  }

  public applyOnlineRoomSnapshot(room: RoomSnapshot) {
    this.loadLevel(room.levelIndex);
    this.elapsedSeconds = room.elapsedSeconds;
    this.levelComplete = room.phase === 'level_clear';
    this.allComplete =
      this.levelComplete && this.levelIndex === LEVELS.length - 1;

    // Apply latched switches
    for (const sw of this.switches) {
      if (room.latchedSwitches.includes(sw.id)) {
        sw.latched = true;
        sw.active = true;
      }
    }

    // Apply synced checkpoint progress
    if (
      typeof room.activeCheckpointIndex === 'number' &&
      room.activeCheckpointIndex >= 0
    ) {
      this.activeCheckpointIndex = Math.min(
        room.activeCheckpointIndex,
        this.checkpoints.length - 1,
      );
      for (const cp of this.checkpoints) {
        if (cp.index <= this.activeCheckpointIndex) {
          cp.activated = true;
        }
      }
    }

    // Apply crate coordinates
    this.remoteCrateTargets.clear();
    for (const sc of room.crates) {
      const local = this.crates.find((c) => c.id === sc.id);
      if (local) {
        local.x = sc.x;
        local.y = sc.y;
        local.z = sc.z;
        local.mesh.position.set(sc.x, sc.y, sc.z);
        this.remoteCrateTargets.set(sc.id, { ...sc });
      }
    }

    // Apply player states
    const p1 = room.playerStates[1];
    const p2 = room.playerStates[2];
    this.players[0].x = p1.x;
    this.players[0].y = p1.y;
    this.players[0].z = p1.z;
    this.players[0].yaw = p1.yaw;
    this.players[0].onPortal = p1.onPortal;

    this.players[1].x = p2.x;
    this.players[1].y = p2.y;
    this.players[1].z = p2.z;
    this.players[1].yaw = p2.yaw;
    this.players[1].onPortal = p2.onPortal;

    const remoteSlot: PlayerId = this.onlineSlot === 1 ? 2 : 1;
    const remoteInit = room.playerStates[remoteSlot];
    this.remotePlayerTarget = { ...remoteInit };
    this.remoteSnapshots = [];
    this.remoteClockSynced = false;
    this.remoteJitterMs = 8;
    this.remotePktIntervalMs = 50;
    this.remoteInterpDelayMs = 68;
    this.remoteRenderTime = 0;
    this.remoteRenderTimeInit = false;
    this.remoteWasExtrapolating = false;
    this.remoteLeadVx = 0;
    this.remoteLeadVz = 0;
    this.remoteLeadSec = 0;
    this.remoteWallScaleX = 1;
    this.remoteWallScaleZ = 1;
    this.remoteAirTimer = 0;
    this.remoteAnimSpeed = 0;
    this.lastSentOnPortal = false;
    this.lastSentX = NaN;
    this.emitHud();
  }

  public setRemoteLatencyMs(oneWayMs: number) {
    if (!Number.isFinite(oneWayMs)) return;
    const clampedSec = Math.max(0.002, Math.min(0.4, oneWayMs / 1000));
    this.remoteOneWaySec = this.remoteOneWaySec * 0.65 + clampedSec * 0.35;
  }

  public applyRemotePlayerState(slot: PlayerId, state: SyncedPlayerTransform) {
    if (this.mode !== 'online' || slot === this.onlineSlot) return;
    this.remotePlayerTarget = state;

    const now = performance.now();
    const hasRemoteClock = typeof state.t === 'number' && Number.isFinite(state.t);
    const pktT = hasRemoteClock ? state.t! : now;
    const transit = now - pktT;

    if (
      !this.remoteClockSynced ||
      Math.abs(transit - this.remoteClockOffset) > 1500
    ) {
      this.remoteClockOffset = transit;
      this.remoteLastTransit = transit;
      this.remoteClockSynced = true;
      this.remoteRenderTimeInit = false;
      this.remoteSnapshots = [];
    } else {
      // RFC-3550 smoothed inter-arrival jitter estimator (handles spiky 4G/3G cleanly)
      const delta = Math.abs(transit - this.remoteLastTransit);
      this.remoteLastTransit = transit;
      this.remoteJitterMs = this.remoteJitterMs * 0.86 + Math.min(180, delta) * 0.14;
      // Asymmetric clock tracking: follow earlier arrivals faster, ignore late spike stalls
      const rate = transit < this.remoteClockOffset ? 0.12 : 0.015;
      this.remoteClockOffset += (transit - this.remoteClockOffset) * rate;
    }

    // Ignore out-of-order / duplicate timestamps and measure active packet cadence
    const buf = this.remoteSnapshots;
    if (buf.length > 0) {
      const gap = pktT - buf[buf.length - 1].t;
      if (gap <= 0) return;
      // Track active movement cadence (ignore idle 2s keepalive gaps)
      if (gap >= 15 && gap <= 120) {
        this.remotePktIntervalMs = this.remotePktIntervalMs * 0.85 + gap * 0.15;
      }
    }

    buf.push({
      t: pktT,
      x: state.x,
      y: state.y,
      z: state.z,
      vx: state.vx,
      vy: state.vy,
      vz: state.vz,
      yaw: state.yaw,
      grounded: state.grounded,
    });
    if (buf.length > 24) {
      buf.splice(0, buf.length - 24);
    }
  }

  public applyRemoteCrateState(crate: SyncedCrateTransform) {
    if (this.mode !== 'online') return;
    this.remoteCrateTargets.set(crate.id, crate);
  }

  public applyRemoteLatchSwitch(switchId: string) {
    const sw = this.switches.find((s) => s.id === switchId);
    if (sw && !sw.latched) {
      sw.latched = true;
      sw.active = true;
      sound.playSwitchOn();
    }
  }

  public applyRemoteCheckpoint(checkpointIndex: number) {
    if (
      checkpointIndex < 0 ||
      checkpointIndex >= this.checkpoints.length
    ) {
      return;
    }
    let newlyActivated = false;
    for (const cp of this.checkpoints) {
      if (cp.index <= checkpointIndex && !cp.activated) {
        cp.activated = true;
        newlyActivated = true;
      }
    }
    if (checkpointIndex > this.activeCheckpointIndex) {
      this.activeCheckpointIndex = checkpointIndex;
    }
    if (newlyActivated) {
      sound.playCheckpoint();
    }
  }

  public applyRemoteLevelClear(elapsedSeconds: number) {
    if (this.levelComplete) return;
    this.elapsedSeconds = elapsedSeconds;
    this.levelComplete = true;
    this.allComplete = this.levelIndex === LEVELS.length - 1;
    sound.playLevelClear();
    this.emitHud();
  }

  public setActivePlayer(id: PlayerId) {
    if (this.mode === 'online') return;
    if (this.activePlayer !== id) {
      this.activePlayer = id;
      this.virtualP1.dx = 0;
      this.virtualP1.dz = 0;
      this.virtualP2.dx = 0;
      this.virtualP2.dz = 0;
      sound.playSwap();
      this.emitHud();
    }
  }

  public toggleActivePlayer() {
    if (this.mode === 'online') return;
    this.setActivePlayer(this.activePlayer === 1 ? 2 : 1);
  }

  private computeResponsiveFov(aspect: number): number {
    return aspect < 0.9
      ? THREE.MathUtils.clamp(38 + (0.9 - aspect) * 20, 38, 48)
      : 38;
  }

  private setCameraPovInternal(pov: CameraPovMode) {
    this.camPov = pov;
    this.camTargetPitch = pov === 'follow' ? 0.46 : 0.72;
    this.camZoomBias = 0;
  }

  public setCameraPov(pov: CameraPovMode) {
    this.setCameraPovInternal(pov);
    this.emitHud();
  }

  public toggleCameraPov() {
    this.setCameraPov(this.camPov === 'follow' ? 'overview' : 'follow');
  }

  public rotateCamera(deltaRad: number) {
    this.camTargetYaw += deltaRad;
  }

  public resetCamera() {
    this.camTargetYaw = Math.PI * 0.25;
    this.camTargetPitch = this.camPov === 'follow' ? 0.46 : 0.72;
    this.camZoomBias = 0;
  }

  public restartLevel() {
    if (this.mode === 'online') {
      this.onlineCallbacks?.onRequestRestart();
      return;
    }
    this.loadLevel(this.levelIndex);
  }

  public nextLevel() {
    if (this.levelIndex < LEVELS.length - 1) {
      this.loadLevel(this.levelIndex + 1);
    } else {
      this.loadLevel(0);
    }
  }

  public setVirtualInput(playerId: PlayerId, dx: number, dz: number) {
    const target = playerId === 1 ? this.virtualP1 : this.virtualP2;
    target.dx = dx;
    target.dz = dz;
  }

  public triggerVirtualJump(playerId: PlayerId) {
    const target = playerId === 1 ? this.virtualP1 : this.virtualP2;
    target.jumpQueued = true;
  }

  private attachEvents() {
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('resize', this.handleResize);
    window.addEventListener('orientationchange', this.handleOrientationChange);
    document.addEventListener('visibilitychange', this.handleVisibilityChange);

    const dom = this.renderer.domElement;
    dom.addEventListener('pointerdown', this.handlePointerDown);
    window.addEventListener('pointermove', this.handlePointerMove);
    window.addEventListener('pointerup', this.handlePointerUp);
    window.addEventListener('pointercancel', this.handlePointerUp);
    dom.addEventListener('wheel', this.handleWheel, { passive: false });
    dom.addEventListener('webglcontextlost', this.handleContextLost);
  }

  private handleContextLost = (e: Event) => {
    e.preventDefault();
  };

  private handleKeyDown = (e: KeyboardEvent) => {
    const activeEl = document.activeElement;
    if (
      activeEl &&
      (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA')
    ) {
      return;
    }
    if (this.paused) return;

    const code = e.code;
    if (
      [
        'Space',
        'ArrowUp',
        'ArrowDown',
        'ArrowLeft',
        'ArrowRight',
        'Tab',
      ].includes(code)
    ) {
      e.preventDefault();
    }

    if (e.repeat) return;

    if (code === 'Tab' || code === 'KeyE' || code === 'KeyQ') {
      if (this.mode === 'solo') {
        this.toggleActivePlayer();
      }
      return;
    }

    if (code === 'KeyR') {
      this.restartLevel();
      return;
    }

    if (code === 'KeyV') {
      this.toggleCameraPov();
      return;
    }

    this.keys.add(code);

    // Queue jump buffers
    if (this.mode === 'solo') {
      if (code === 'Space') {
        const p = this.players[this.activePlayer - 1];
        p.jumpBuffer = 0.12;
      }
    } else if (this.mode === 'online') {
      if (code === 'Space') {
        this.players[this.onlineSlot - 1].jumpBuffer = 0.12;
      }
    } else {
      if (code === 'Space') {
        this.players[0].jumpBuffer = 0.12;
      }
      if (code === 'Enter' || code === 'ShiftRight' || code === 'Slash') {
        this.players[1].jumpBuffer = 0.12;
      }
    }
  };

  private handleKeyUp = (e: KeyboardEvent) => {
    this.keys.delete(e.code);
  };

  private handleResize = () => {
    if (this.disposed) return;
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    const aspect = w / h;
    this.camera.aspect = aspect;
    this.camera.fov = this.computeResponsiveFov(aspect);
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  };

  private handleOrientationChange = () => {
    this.handleResize();
    clearTimeout(this.orientationTimer);
    this.orientationTimer = window.setTimeout(this.handleResize, 150);
  };

  private handleVisibilityChange = () => {
    if (document.hidden) {
      this.keys.clear();
      this.canvasPointers.clear();
      this.lastPinchDist = 0;
      this.virtualP1.dx = 0;
      this.virtualP1.dz = 0;
      this.virtualP2.dx = 0;
      this.virtualP2.dz = 0;
    } else {
      this.lastTime = performance.now();
    }
  };

  private handlePointerDown = (e: PointerEvent) => {
    this.canvasPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.canvasPointers.size === 2) {
      const pts = Array.from(this.canvasPointers.values());
      this.lastPinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    }
  };

  private handlePointerMove = (e: PointerEvent) => {
    const prev = this.canvasPointers.get(e.pointerId);
    if (!prev) return;

    const dx = e.clientX - prev.x;
    const dy = e.clientY - prev.y;
    prev.x = e.clientX;
    prev.y = e.clientY;

    if (this.canvasPointers.size === 1) {
      this.camTargetYaw -= dx * 0.007;
      this.camTargetPitch = THREE.MathUtils.clamp(
        this.camTargetPitch + dy * 0.005,
        0.22,
        1.2,
      );
    } else if (this.canvasPointers.size === 2) {
      const pts = Array.from(this.canvasPointers.values());
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      if (this.lastPinchDist > 0) {
        const delta = this.lastPinchDist - dist;
        this.camZoomBias = THREE.MathUtils.clamp(
          this.camZoomBias + delta * 0.025,
          -3.5,
          9,
        );
      }
      this.lastPinchDist = dist;
    }
  };

  private handlePointerUp = (e: PointerEvent) => {
    this.canvasPointers.delete(e.pointerId);
    if (this.canvasPointers.size < 2) {
      this.lastPinchDist = 0;
    }
  };

  private handleWheel = (e: WheelEvent) => {
    e.preventDefault();
    this.camZoomBias = THREE.MathUtils.clamp(
      this.camZoomBias + e.deltaY * 0.01,
      -3.5,
      9,
    );
  };

  private gatherSolidBoxes(excludeCrateId?: string): SolidBox[] {
    const boxes = excludeCrateId ? this.scratchCrateBoxes : this.scratchBoxes;
    boxes.length = 0;

    // Copy precomputed static tile boxes
    for (let i = 0; i < this.staticBoxes.length; i++) {
      boxes.push(this.staticBoxes[i]);
    }

    // Intact fragile tiles
    for (const ft of this.fragileTiles) {
      if (ft.state !== 'broken') {
        boxes.push({
          minX: ft.x - 0.5,
          maxX: ft.x + 0.5,
          minZ: ft.z - 0.5,
          maxZ: ft.z + 0.5,
          topY: ft.y,
          minY: ft.y - 0.25,
        });
      }
    }

    // Active bridges
    for (const br of this.bridges) {
      if (br.progress >= 0.55) {
        for (const bt of br.tiles) {
          const topY = bt.h * STEP_H;
          boxes.push({
            minX: bt.x - 0.5,
            maxX: bt.x + 0.5,
            minZ: bt.z - 0.5,
            maxZ: bt.z + 0.5,
            topY,
            minY: topY - 0.25,
          });
        }
      }
    }

    // Elevators
    for (const el of this.elevators) {
      boxes.push({
        minX: el.x - 0.48,
        maxX: el.x + 0.48,
        minZ: el.z - 0.48,
        maxZ: el.z + 0.48,
        topY: el.currentY,
        minY: el.currentY - 0.25,
      });
    }

    // Moving Platforms
    for (const m of this.movers) {
      boxes.push({
        minX: m.x - 0.48,
        maxX: m.x + 0.48,
        minZ: m.z - 0.48,
        maxZ: m.z + 0.48,
        topY: m.y,
        minY: m.y - 0.25,
      });
    }

    // Closed gates act as tall blocking boxes
    for (const gt of this.gates) {
      if (gt.openProgress < 0.7) {
        boxes.push({
          minX: gt.x - 0.2,
          maxX: gt.x + 0.2,
          minZ: gt.z - 0.48,
          maxZ: gt.z + 0.48,
          topY: gt.y + 2.2,
          minY: gt.y,
        });
      }
    }

    // Crates as steppable solid boxes
    for (const c of this.crates) {
      if (c.id === excludeCrateId) continue;
      boxes.push({
        minX: c.x - CRATE_HALF,
        maxX: c.x + CRATE_HALF,
        minZ: c.z - CRATE_HALF,
        maxZ: c.z + CRATE_HALF,
        topY: c.y + CRATE_SIZE,
        minY: c.y,
      });
    }

    return boxes;
  }

  private getFloorHeightAt(
    x: number,
    z: number,
    radius: number,
    feetY: number,
    boxes: SolidBox[],
  ): number {
    let bestTop = -999;
    for (const b of boxes) {
      if (
        x + radius > b.minX + 0.02 &&
        x - radius < b.maxX - 0.02 &&
        z + radius > b.minZ + 0.02 &&
        z - radius < b.maxZ - 0.02
      ) {
        if (b.topY <= feetY + 0.24 && b.topY > bestTop) {
          bestTop = b.topY;
        }
      }
    }
    return bestTop;
  }

  private hitsWall(
    x: number,
    z: number,
    radius: number,
    feetY: number,
    height: number,
    boxes: SolidBox[],
  ): boolean {
    const headY = feetY + height;
    for (const b of boxes) {
      if (
        x + radius > b.minX &&
        x - radius < b.maxX &&
        z + radius > b.minZ &&
        z - radius < b.maxZ
      ) {
        // Vertical overlap ignoring gentle step margin
        if (b.topY > feetY + 0.24 && b.minY < headY) {
          return true;
        }
      }
    }
    return false;
  }

  private tryPushCrate(
    crate: CrateState,
    dx: number,
    dz: number,
    pusherId: PlayerId,
  ): boolean {
    const nx = crate.x + dx;
    const nz = crate.z + dz;
    const boxes = this.gatherSolidBoxes(crate.id);

    // Check if crate hits wall, closed gate, or another crate
    if (this.hitsWall(nx, nz, CRATE_HALF - 0.02, crate.y, CRATE_SIZE, boxes)) {
      return false;
    }

    // Also prevent pushing crate directly into the other player
    for (const p of this.players) {
      if (p.id === pusherId) continue;
      const distX = Math.abs(nx - p.x);
      const distZ = Math.abs(nz - p.z);
      if (
        distX < CRATE_HALF + PLAYER_RADIUS - 0.04 &&
        distZ < CRATE_HALF + PLAYER_RADIUS - 0.04 &&
        Math.abs(crate.y - p.y) < 0.7
      ) {
        return false;
      }
    }

    crate.x = nx;
    crate.z = nz;
    return true;
  }

  private getPlayerMoveInput(id: PlayerId): { ix: number; iz: number } {
    let rawX = 0;
    let rawZ = 0;

    if (this.mode === 'solo' || this.mode === 'online') {
      const targetId = this.mode === 'online' ? this.onlineSlot : this.activePlayer;
      if (targetId === id) {
        if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) rawZ -= 1;
        if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) rawZ += 1;
        if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) rawX -= 1;
        if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) rawX += 1;

        const v = id === 1 ? this.virtualP1 : this.virtualP2;
        if (Math.abs(v.dx) > 0.05 || Math.abs(v.dz) > 0.05) {
          rawX = v.dx;
          rawZ = v.dz;
        }
      }
    } else {
      if (id === 1) {
        if (this.keys.has('KeyW')) rawZ -= 1;
        if (this.keys.has('KeyS')) rawZ += 1;
        if (this.keys.has('KeyA')) rawX -= 1;
        if (this.keys.has('KeyD')) rawX += 1;
        const v = this.virtualP1;
        if (Math.abs(v.dx) > 0.05 || Math.abs(v.dz) > 0.05) {
          rawX = v.dx;
          rawZ = v.dz;
        }
      } else {
        if (this.keys.has('ArrowUp')) rawZ -= 1;
        if (this.keys.has('ArrowDown')) rawZ += 1;
        if (this.keys.has('ArrowLeft')) rawX -= 1;
        if (this.keys.has('ArrowRight')) rawX += 1;
        const v = this.virtualP2;
        if (Math.abs(v.dx) > 0.05 || Math.abs(v.dz) > 0.05) {
          rawX = v.dx;
          rawZ = v.dz;
        }
      }
    }

    // Virtual jump queue
    const vJump = id === 1 ? this.virtualP1 : this.virtualP2;
    if (vJump.jumpQueued) {
      this.players[id - 1].jumpBuffer = 0.12;
      vJump.jumpQueued = false;
    }

    const len = Math.hypot(rawX, rawZ);
    if (len < 0.01) return { ix: 0, iz: 0 };
    const mag = Math.min(1, len);
    rawX = (rawX / len) * mag;
    rawZ = (rawZ / len) * mag;

    // Project camera forward/right onto XZ plane so controls match camera view
    this.camera.getWorldDirection(_camForward);
    _camForward.y = 0;
    if (_camForward.lengthSq() < 0.0001) _camForward.set(0, 0, -1);
    _camForward.normalize();
    _camRight.crossVectors(_camForward, _upVec).normalize();

    const ix = _camRight.x * rawX + _camForward.x * -rawZ;
    const iz = _camRight.z * rawX + _camForward.z * -rawZ;
    return { ix, iz };
  }

  private stepSimulation(dt: number, elapsed: number) {
    if (!this.levelComplete && (!this.paused || this.mode === 'online')) {
      this.elapsedSeconds += dt;
    }

    // 1. Update Switches
    let switchesActiveCount = 0;
    for (const sw of this.switches) {
      let pressed = false;
      for (const p of this.players) {
        if (
          Math.abs(p.x - sw.x) < 0.45 &&
          Math.abs(p.z - sw.z) < 0.45 &&
          Math.abs(p.y - sw.y) < 0.35
        ) {
          pressed = true;
          break;
        }
      }
      if (!pressed) {
        for (const c of this.crates) {
          if (
            Math.abs(c.x - sw.x) < 0.48 &&
            Math.abs(c.z - sw.z) < 0.48 &&
            Math.abs(c.y - sw.y) < 0.35
          ) {
            pressed = true;
            break;
          }
        }
      }

      const prevActive = sw.active;
      if (sw.mode === 'latch') {
        if (pressed && !sw.latched) {
          sw.latched = true;
          if (this.mode === 'online') {
            this.onlineCallbacks?.onSendLatchSwitch(sw.id);
          }
        }
        sw.active = sw.latched;
      } else if (sw.mode === 'timed') {
        if (pressed) {
          sw.timer = sw.duration;
          sw.lastTickSec = Math.ceil(sw.duration);
          sw.active = true;
        } else if (sw.timer > 0) {
          sw.timer = Math.max(0, sw.timer - dt);
          sw.active = sw.timer > 0;
          if (sw.timer > 0 && sw.timer <= 2.2) {
            const sec = Math.ceil(sw.timer * 2);
            if (sec !== sw.lastTickSec) {
              sw.lastTickSec = sec;
              sound.playTick();
            }
          }
        } else {
          sw.active = false;
        }
      } else {
        sw.active = pressed;
      }

      if (sw.active !== prevActive) {
        if (sw.active) sound.playSwitchOn();
        else sound.playSwitchOff();
      }
      if (sw.active) switchesActiveCount++;

      // Animate switch pad, latch crystal & timed countdown ring
      const targetPadY = sw.active ? 0.035 : 0.075;
      sw.padMesh.position.y = THREE.MathUtils.damp(
        sw.padMesh.position.y,
        targetPadY,
        14,
        dt,
      );
      const padMat = sw.padMesh.material as THREE.MeshStandardMaterial;
      const urgentPulse =
        sw.mode === 'timed' && sw.active && !pressed && sw.timer <= 2.0
          ? 0.5 + 0.5 * Math.sin(elapsed * 18)
          : 1;
      padMat.emissiveIntensity = THREE.MathUtils.damp(
        padMat.emissiveIntensity,
        sw.active ? 0.65 + 0.6 * urgentPulse : 0.25,
        12,
        dt,
      );
      if (sw.crystalMesh) {
        sw.crystalMesh.rotation.y += dt * (sw.active ? 3.5 : 1.1);
        sw.crystalMesh.position.y =
          (sw.active ? 0.56 : 0.44) + Math.sin(elapsed * 3) * 0.05;
      }
      if (sw.timerRingMesh) {
        const ringMat = sw.timerRingMesh.material as THREE.MeshStandardMaterial;
        if (sw.active) {
          const frac = Math.max(0.12, sw.timer / Math.max(0.1, sw.duration));
          const s = 0.45 + frac * 0.65;
          sw.timerRingMesh.scale.set(s, s, 1);
          sw.timerRingMesh.position.y = 0.14 + frac * 0.28;
          ringMat.emissiveIntensity = 0.8 + urgentPulse * 0.9;
          ringMat.opacity = 0.92;
        } else {
          sw.timerRingMesh.scale.set(1, 1, 1);
          sw.timerRingMesh.position.y = 0.11;
          ringMat.emissiveIntensity = 0.35;
          ringMat.opacity = 0.42;
        }
      }
    }

    // 1b. Update Ambient Particles (twinkling stars / drifting snow)
    if (this.ambientParticles) {
      if (this.ambientParticleMode === 'stars') {
        const mat = this.ambientParticles.material as THREE.PointsMaterial;
        mat.opacity = 0.72 + Math.sin(elapsed * 1.8) * 0.16;
      } else if (this.ambientParticleMode === 'snow') {
        const attr = this.ambientParticles.geometry.getAttribute(
          'position',
        ) as THREE.BufferAttribute;
        for (let i = 0; i < attr.count; i++) {
          let y = attr.getY(i) - dt * (0.65 + (i % 4) * 0.14);
          let x = attr.getX(i) + Math.sin(elapsed * 0.8 + i) * dt * 0.22;
          if (y < -2.2) y = 9.5;
          if (x > 26) x = -10;
          attr.setXY(i, x, y);
        }
        attr.needsUpdate = true;
      }
    }

    // 1c. Update Fragile Tiles (shake -> crumble -> respawn)
    for (const ft of this.fragileTiles) {
      if (ft.state === 'solid') {
        // Smooth respawn pop-in
        const s = THREE.MathUtils.damp(ft.mesh.scale.x, 1, 14, dt);
        ft.mesh.scale.set(s, s, s);
        ft.mesh.position.set(ft.x, ft.y, ft.z);
        ft.mesh.visible = true;
        ft.slabMat.emissiveIntensity = THREE.MathUtils.damp(
          ft.slabMat.emissiveIntensity,
          0,
          10,
          dt,
        );

        let stepped = false;
        for (const p of this.players) {
          if (
            Math.abs(p.x - ft.x) < 0.56 &&
            Math.abs(p.z - ft.z) < 0.56 &&
            Math.abs(p.y - ft.y) < 0.26
          ) {
            stepped = true;
            break;
          }
        }
        if (!stepped) {
          for (const c of this.crates) {
            if (
              Math.abs(c.x - ft.x) < 0.56 &&
              Math.abs(c.z - ft.z) < 0.56 &&
              Math.abs(c.y - ft.y) < 0.26
            ) {
              stepped = true;
              break;
            }
          }
        }
        if (stepped) {
          ft.state = 'shaking';
          ft.timer = 0;
        }
      } else if (ft.state === 'shaking') {
        ft.timer += dt;
        const frac = Math.min(1, ft.timer / ft.breakDelay);
        const amp = 0.02 + frac * 0.045;
        ft.mesh.position.set(
          ft.x + Math.sin(elapsed * 58 + ft.x) * amp,
          ft.y - frac * 0.08,
          ft.z + Math.cos(elapsed * 52 + ft.z) * amp,
        );
        ft.slabMat.emissiveIntensity = 0.25 + frac * 0.9;
        if (ft.timer >= ft.breakDelay) {
          ft.state = 'broken';
          ft.timer = 0;
          sound.playCrumble();
        }
      } else {
        ft.timer += dt;
        const fallT = Math.min(1, ft.timer / 0.32);
        ft.mesh.position.y = ft.y - fallT * fallT * 2.2;
        const s = Math.max(0.001, 1 - fallT);
        ft.mesh.scale.set(s, s, s);
        ft.mesh.visible = fallT < 0.98;
        if (ft.timer >= ft.respawnDelay) {
          ft.state = 'solid';
          ft.timer = 0;
          ft.mesh.scale.set(0.05, 0.05, 0.05);
          ft.mesh.position.set(ft.x, ft.y, ft.z);
          ft.mesh.visible = true;
        }
      }
    }

    const isAnySwitchActive = (ids: string[]) =>
      ids.some((id) => this.switchMap.get(id)?.active);

    // 2. Update Bridges
    for (const br of this.bridges) {
      const target = isAnySwitchActive(br.linkedSwitchIds) ? 1 : 0;
      br.progress = THREE.MathUtils.damp(br.progress, target, 10, dt);
      for (let i = 0; i < br.meshes.length; i++) {
        const seg = br.meshes[i];
        const s = Math.max(0.001, br.progress);
        seg.visible = br.progress > 0.03;
        seg.scale.set(s, s, s);
      }
    }

    // 3. Update Gates
    for (const gt of this.gates) {
      const target = isAnySwitchActive(gt.linkedSwitchIds) ? 1 : 0;
      gt.openProgress = THREE.MathUtils.damp(gt.openProgress, target, 11, dt);
      gt.barrierGroup.scale.y = Math.max(0.001, 1 - gt.openProgress);
      gt.barrierGroup.visible = gt.openProgress < 0.96;
    }

    // 4. Update Elevators & carry entities on them
    for (const el of this.elevators) {
      el.prevY = el.currentY;
      const targetY = isAnySwitchActive(el.linkedSwitchIds) ? el.maxY : el.minY;
      el.currentY = THREE.MathUtils.damp(el.currentY, targetY, 5.5, dt);
      el.mesh.position.y = el.currentY;

      const deltaY = el.currentY - el.prevY;
      if (Math.abs(deltaY) > 0.0001) {
        for (const p of this.players) {
          if (this.mode === 'online' && p.id !== this.onlineSlot) continue;
          if (
            Math.abs(p.x - el.x) < 0.52 &&
            Math.abs(p.z - el.z) < 0.52 &&
            Math.abs(p.y - el.prevY) < 0.2
          ) {
            p.y += deltaY;
            p.grounded = true;
          }
        }
      }
    }

    // 4b. Update Moving Platforms & carry grounded local players
    const simTime = this.elapsedSeconds;
    for (const m of this.movers) {
      m.prevX = m.x;
      m.prevY = m.y;
      m.prevZ = m.z;
      const t = 0.5 - 0.5 * Math.cos(simTime * m.speed + m.phase);
      m.x = THREE.MathUtils.lerp(m.x1, m.x2, t);
      m.y = THREE.MathUtils.lerp(m.y1, m.y2, t);
      m.z = THREE.MathUtils.lerp(m.z1, m.z2, t);
      m.mesh.position.set(m.x, m.y, m.z);
      m.thruster.rotation.y += dt * 2.8;

      const dx = m.x - m.prevX;
      const dy = m.y - m.prevY;
      const dz = m.z - m.prevZ;
      if (
        Math.abs(dx) > 0.00005 ||
        Math.abs(dy) > 0.00005 ||
        Math.abs(dz) > 0.00005
      ) {
        const carryBoxes = this.gatherSolidBoxes();
        for (const p of this.players) {
          if (this.mode === 'online' && p.id !== this.onlineSlot) continue;
          if (
            Math.abs(p.x - m.prevX) < 0.52 &&
            Math.abs(p.z - m.prevZ) < 0.52 &&
            Math.abs(p.y - m.prevY) < 0.22 &&
            p.vy <= 0.15
          ) {
            if (
              Math.abs(dx) > 0.00005 &&
              !this.hitsWall(p.x + dx, p.z, PLAYER_RADIUS, p.y, 0.9, carryBoxes)
            ) {
              p.x += dx;
            }
            if (
              Math.abs(dz) > 0.00005 &&
              !this.hitsWall(p.x, p.z + dz, PLAYER_RADIUS, p.y, 0.9, carryBoxes)
            ) {
              p.z += dz;
            }
            p.y += dy;
            p.grounded = true;
          }
        }
      }
    }

    // 4c. Update Spikes (static & timed rhythmic spikes with amber warning glow)
    for (const sp of this.spikes) {
      let targetExt = 1;
      let warning = false;
      if (sp.mode === 'cycle') {
        const period = Math.max(0.6, sp.cyclePeriod);
        const c = (((simTime / period) + sp.phase) % 1 + 1) % 1;
        const active = c < sp.activeRatio;
        targetExt = active ? 1 : 0;
        warning = !active && c >= 1 - 0.18;
      }
      sp.ext = THREE.MathUtils.damp(sp.ext, targetExt, 18, dt);
      sp.cluster.position.y = THREE.MathUtils.lerp(-0.42, 0.02, sp.ext);
      sp.cluster.visible = sp.ext > 0.04;
      if (sp.mode === 'cycle') {
        sp.rimMat.emissiveIntensity = warning
          ? 1.15 + Math.sin(elapsed * 24) * 0.45
          : sp.ext > 0.5
            ? 0.65
            : 0.18;
      }
    }

    // 4d. Update Bounce Pads animation
    for (const bp of this.bouncePads) {
      if (bp.animTimer > 0) {
        bp.animTimer = Math.max(0, bp.animTimer - dt);
        const pop = Math.sin((bp.animTimer / 0.3) * Math.PI);
        bp.cap.position.y = 0.1 + pop * 0.14;
        bp.ringMat.emissiveIntensity = 0.75 + pop * 1.15;
      } else {
        bp.cap.position.y = THREE.MathUtils.damp(bp.cap.position.y, 0.1, 14, dt);
        bp.ringMat.emissiveIntensity = THREE.MathUtils.damp(
          bp.ringMat.emissiveIntensity,
          0.75,
          14,
          dt,
        );
      }
    }

    // 5. Update Crates gravity & remote sync
    for (const c of this.crates) {
      const remoteTarget =
        this.mode === 'online' ? this.remoteCrateTargets.get(c.id) : undefined;
      const wasLocallyActive =
        this.locallyPushedCrates.has(c.id) || !c.grounded;

      if (this.mode === 'online' && remoteTarget && !wasLocallyActive) {
        c.x = THREE.MathUtils.damp(c.x, remoteTarget.x, 15, dt);
        c.y = THREE.MathUtils.damp(c.y, remoteTarget.y, 16, dt);
        c.z = THREE.MathUtils.damp(c.z, remoteTarget.z, 15, dt);
        c.vy = 0;
        c.grounded = true;
      } else {
        const prevY = c.y;
        const boxes = this.gatherSolidBoxes(c.id);
        c.vy += GRAVITY * dt;
        c.y += c.vy * dt;
        const floorY = this.getFloorHeightAt(
          c.x,
          c.z,
          CRATE_HALF - 0.05,
          c.y + 0.15,
          boxes,
        );
        if (floorY > -100 && c.y <= floorY) {
          c.y = floorY;
          c.vy = 0;
          c.grounded = true;
        } else {
          c.grounded = false;
        }

        // Respawn crate if fallen off world
        if (c.y < -4) {
          const def = this.currentLevel.crates.find((d) => d.id === c.id);
          if (def) {
            c.x = def.x;
            c.y = def.h * STEP_H;
            c.z = def.z;
            c.vy = 0;
            c.grounded = true;
          }
        }

        if (this.mode === 'online' && Math.abs(c.y - prevY) > 0.001) {
          this.dirtyCrates.add(c.id);
          this.remoteCrateTargets.set(c.id, {
            id: c.id,
            x: c.x,
            y: c.y,
            z: c.z,
          });
        }
      }
      c.mesh.position.set(c.x, c.y, c.z);
    }

    // 6. Update Players movement, crate pushing, head-stacking & jumping
    const boxesNoPlayers = this.gatherSolidBoxes();
    this.locallyPushedCrates.clear();
    const prevPlayerPos: Array<{ x: number; z: number }> = [
      { x: this.players[0].x, z: this.players[0].z },
      { x: this.players[1].x, z: this.players[1].z },
    ];

    for (const p of this.players) {
      // Remote partner adaptive timestamped Cubic Hermite snapshot interpolation
      // Absorbs 4G/3G packet bursts & jitter for silky 60/120 FPS motion
      if (this.mode === 'online' && p.id !== this.onlineSlot) {
        const buf = this.remoteSnapshots;
        if (buf.length > 0) {
          const prevX = p.x;
          const prevZ = p.z;
          const now = performance.now();

          // Size interpolation buffer above live packet interval so Hermite spline never starves
          // (The buffer delay itself is compensated smoothly by remoteLeadSec -> silky AND low delay!)
          const isLocalFastPath = this.remoteOneWaySec < 0.008;
          const minIntervalPad = this.remotePktIntervalMs * 1.18;
          const targetDelayMs = isLocalFastPath
            ? Math.max(24, Math.min(55, minIntervalPad))
            : Math.max(
                52,
                Math.min(180, minIntervalPad + this.remoteJitterMs * 1.45),
              );
          // Rise quickly when jitter spikes, relax gently when signal stabilizes
          const adaptRate = targetDelayMs > this.remoteInterpDelayMs ? 4.5 : 1.1;
          this.remoteInterpDelayMs = THREE.MathUtils.damp(
            this.remoteInterpDelayMs,
            targetDelayMs,
            adaptRate,
            dt,
          );

          const targetRenderTime =
            now - this.remoteClockOffset - this.remoteInterpDelayMs;
          // Monotonic PLL virtual clock: advances smoothly at ~0.88x–1.12x speed so packet jitter never twitches renderTime backwards
          if (
            !this.remoteRenderTimeInit ||
            Math.abs(targetRenderTime - this.remoteRenderTime) > 450
          ) {
            this.remoteRenderTime = targetRenderTime;
            this.remoteRenderTimeInit = true;
          } else {
            const errMs = targetRenderTime - this.remoteRenderTime;
            const timeScale = Math.max(0.88, Math.min(1.12, 1 + errMs * 0.0022));
            this.remoteRenderTime += dt * 1000 * timeScale;
          }
          const renderTime = this.remoteRenderTime;

          // Keep at most 1 snapshot strictly older than renderTime
          while (buf.length >= 2 && buf[1].t <= renderTime) {
            buf.shift();
          }

          // Compute continuous un-leaded base trajectory first, then apply unified velocity lead
          // so switching between Hermite interpolation and brief extrapolation NEVER snaps backwards
          let baseX = p.x;
          let baseY = p.y;
          let baseZ = p.z;
          let baseVx = 0;
          let baseVz = 0;
          let evalYaw = p.yaw;
          let evalGrounded = p.grounded;
          let evalSpeed = 0;
          let evalVy = buf[buf.length - 1].vy;
          let hardSnap = false;
          let extrapolating = false;
          let extraSec = 0;
          let inAir = false;

          if (buf.length >= 2 && buf[0].t <= renderTime && renderTime <= buf[1].t) {
            // Ideal case (~99.5% of frames): uninterrupted Cubic Hermite spline between real snapshots
            const a = buf[0];
            const b = buf[1];
            const spanMs = Math.max(1, b.t - a.t);
            const spanSec = spanMs / 1000;
            const u = Math.max(0, Math.min(1, (renderTime - a.t) / spanMs));

            const jumpDist = Math.hypot(b.x - a.x, b.z - a.z);
            if (jumpDist > 3.5 || Math.abs(b.y - a.y) > 3.5) {
              // Teleport / respawn across snapshots
              baseX = b.x;
              baseY = b.y;
              baseZ = b.z;
              evalYaw = b.yaw;
              evalGrounded = b.grounded;
              evalSpeed = 0;
              evalVy = b.vy;
              hardSnap = true;
            } else if (spanSec <= 0.28) {
              baseX = hermite(a.x, a.vx, b.x, b.vx, spanSec, u);
              baseZ = hermite(a.z, a.vz, b.z, b.vz, spanSec, u);
              baseVx = a.vx + (b.vx - a.vx) * u;
              baseVz = a.vz + (b.vz - a.vz) * u;
              evalSpeed = Math.hypot(baseVx, baseVz);
              evalVy = a.vy + (b.vy - a.vy) * u;
              inAir = !a.grounded || !b.grounded;
              baseY = inAir
                ? hermite(a.y, a.vy, b.y, b.vy, spanSec, u)
                : a.y + (b.y - a.y) * u;
              evalYaw = lerpAngle(a.yaw, b.yaw, u);
              evalGrounded = u < 0.5 ? a.grounded : b.grounded;
            } else {
              // Wide packet gap recovery: smoothstep linear blend avoids spline bow
              const su = u * u * (3 - 2 * u);
              baseX = a.x + (b.x - a.x) * su;
              baseY = a.y + (b.y - a.y) * su;
              baseZ = a.z + (b.z - a.z) * su;
              baseVx = (b.x - a.x) / spanSec;
              baseVz = (b.z - a.z) / spanSec;
              evalSpeed = Math.hypot(baseVx, baseVz);
              evalVy = (b.y - a.y) / spanSec;
              evalYaw = lerpAngle(a.yaw, b.yaw, su);
              evalGrounded = su < 0.5 ? a.grounded : b.grounded;
            }
          } else if (renderTime < buf[0].t) {
            // Waiting for initial buffer fill: hold gently on earliest snapshot
            const first = buf[0];
            baseX = first.x;
            baseY = first.y;
            baseZ = first.z;
            baseVx = first.vx * 0.5;
            baseVz = first.vz * 0.5;
            evalSpeed = Math.hypot(baseVx, baseVz);
            evalYaw = first.yaw;
            evalGrounded = first.grounded;
          } else {
            // Brief late-packet dropout: continuous exponentially-decaying extrapolation
            extrapolating = true;
            const last = buf[buf.length - 1];
            extraSec = Math.min(0.6, Math.max(0, (renderTime - last.t) / 1000));
            const k = 5.5;
            const effSec = (1 - Math.exp(-k * extraSec)) / k;
            const decay = Math.exp(-k * extraSec);
            const rawX = last.x + last.vx * effSec;
            const rawZ = last.z + last.vz * effSec;
            baseX = this.hitsWall(rawX, last.z, PLAYER_RADIUS, last.y, 0.9, boxesNoPlayers)
              ? last.x
              : rawX;
            baseZ = this.hitsWall(baseX, rawZ, PLAYER_RADIUS, last.y, 0.9, boxesNoPlayers)
              ? last.z
              : rawZ;
            baseVx = last.vx * decay;
            baseVz = last.vz * decay;
            evalSpeed = Math.hypot(baseVx, baseVz);
            baseY = last.y;
            inAir = !last.grounded;
            if (inAir) {
              const tY = Math.min(0.22, extraSec);
              baseY = last.y + last.vy * tY + 0.5 * GRAVITY * tY * tY;
              evalVy = last.vy + GRAVITY * tY;
            }
            evalYaw = last.yaw;
            evalGrounded = last.grounded;
          }

          let evalX = baseX;
          let evalY = baseY;
          let evalZ = baseZ;

          if (!hardSnap) {
            // Smoothly proportional velocity lead (no hard on/off toggle, continuous across extrapolation)
            const speedFactor = Math.min(1, evalSpeed / 1.15);
            const bufSec = this.remoteInterpDelayMs / 1000;
            const fullLead = Math.min(
              0.3,
              this.remoteOneWaySec * 0.85 + bufSec * 0.88,
            );
            const extraDecay = extrapolating ? Math.exp(-4.0 * extraSec) : 1;
            const targetLead = fullLead * speedFactor * extraDecay;

            this.remoteLeadVx = THREE.MathUtils.damp(
              this.remoteLeadVx,
              baseVx,
              evalSpeed > 0.15 ? 12 : 9,
              dt,
            );
            this.remoteLeadVz = THREE.MathUtils.damp(
              this.remoteLeadVz,
              baseVz,
              evalSpeed > 0.15 ? 12 : 9,
              dt,
            );
            this.remoteLeadSec = THREE.MathUtils.damp(
              this.remoteLeadSec,
              targetLead,
              extrapolating ? 6 : 9,
              dt,
            );

            const offX = this.remoteLeadVx * this.remoteLeadSec;
            const offZ = this.remoteLeadVz * this.remoteLeadSec;

            // Progressive wall-slide scaling so approaching/grazing walls NEVER snaps backwards
            let targetWallX = 1;
            if (Math.abs(offX) > 0.004) {
              if (this.hitsWall(baseX + offX, baseZ, PLAYER_RADIUS, p.y, 0.9, boxesNoPlayers)) {
                targetWallX = !this.hitsWall(baseX + offX * 0.6, baseZ, PLAYER_RADIUS, p.y, 0.9, boxesNoPlayers)
                  ? 0.6
                  : !this.hitsWall(baseX + offX * 0.3, baseZ, PLAYER_RADIUS, p.y, 0.9, boxesNoPlayers)
                    ? 0.3
                    : 0;
              }
            }
            this.remoteWallScaleX = THREE.MathUtils.damp(
              this.remoteWallScaleX,
              targetWallX,
              targetWallX < this.remoteWallScaleX ? 28 : 10,
              dt,
            );
            evalX = baseX + offX * this.remoteWallScaleX;

            let targetWallZ = 1;
            if (Math.abs(offZ) > 0.004) {
              if (this.hitsWall(evalX, baseZ + offZ, PLAYER_RADIUS, p.y, 0.9, boxesNoPlayers)) {
                targetWallZ = !this.hitsWall(evalX, baseZ + offZ * 0.6, PLAYER_RADIUS, p.y, 0.9, boxesNoPlayers)
                  ? 0.6
                  : !this.hitsWall(evalX, baseZ + offZ * 0.3, PLAYER_RADIUS, p.y, 0.9, boxesNoPlayers)
                    ? 0.3
                    : 0;
              }
            }
            this.remoteWallScaleZ = THREE.MathUtils.damp(
              this.remoteWallScaleZ,
              targetWallZ,
              targetWallZ < this.remoteWallScaleZ ? 28 : 10,
              dt,
            );
            evalZ = baseZ + offZ * this.remoteWallScaleZ;

            if (inAir) {
              const leadY = extrapolating
                ? 0
                : Math.min(0.13, this.remoteOneWaySec * 0.5 + bufSec * 0.5);
              let candY =
                baseY + evalVy * leadY + 0.5 * GRAVITY * leadY * leadY;
              const floorY = this.getFloorHeightAt(
                evalX,
                evalZ,
                PLAYER_RADIUS * 0.85,
                Math.max(baseY, candY) + 0.18,
                boxesNoPlayers,
              );
              if (floorY > -100 && baseY >= floorY - 0.12 && candY < floorY) {
                candY = floorY;
              }
              evalY = candY;
            }
          }

          const distErr = Math.hypot(evalX - p.x, evalZ - p.z);
          if (hardSnap || distErr > 3.5 || Math.abs(evalY - p.y) > 3.5) {
            p.x = evalX;
            p.y = evalY;
            p.z = evalZ;
            p.yaw = evalYaw;
            this.remoteLeadVx = 0;
            this.remoteLeadVz = 0;
            this.remoteLeadSec = 0;
            this.remoteWallScaleX = 1;
            this.remoteWallScaleZ = 1;
          } else {
            // Consistent silky micro-filter with zero hard branch flips
            const posLambda =
              extrapolating || this.remoteWasExtrapolating ? 14 : 22;
            const yLambda =
              extrapolating || this.remoteWasExtrapolating ? 16 : 24;
            p.x = THREE.MathUtils.damp(p.x, evalX, posLambda, dt);
            p.y = THREE.MathUtils.damp(p.y, evalY, yLambda, dt);
            p.z = THREE.MathUtils.damp(p.z, evalZ, posLambda, dt);
            let diff = evalYaw - p.yaw;
            while (diff > Math.PI) diff -= Math.PI * 2;
            while (diff < -Math.PI) diff += Math.PI * 2;
            p.yaw += diff * (1 - Math.exp(-13 * dt));
          }
          this.remoteWasExtrapolating = extrapolating;

          // Debounce single-frame grounded flickers so walk legs never flash jump pose mid-stride
          if (evalGrounded) {
            this.remoteAirTimer = 0;
            p.grounded = true;
          } else {
            this.remoteAirTimer += dt;
            p.grounded = this.remoteAirTimer < 0.055 && Math.abs(evalVy) < 1.4;
          }

          // Blend interpolated snapshot velocity + visual displacement for steady, silky walk animation
          const safeDt = Math.max(0.001, dt);
          const visualVx = (p.x - prevX) / safeDt;
          const visualVz = (p.z - prevZ) / safeDt;
          const visualSpeed = Math.hypot(visualVx, visualVz);
          const targetAnimSpeed =
            evalSpeed > 0.05
              ? evalSpeed * 0.72 + visualSpeed * 0.28
              : visualSpeed * 0.75;
          this.remoteAnimSpeed = THREE.MathUtils.damp(
            this.remoteAnimSpeed,
            targetAnimSpeed,
            9,
            dt,
          );
          if (this.remoteAnimSpeed > 0.08) {
            p.vx = Math.sin(p.yaw) * this.remoteAnimSpeed;
            p.vz = Math.cos(p.yaw) * this.remoteAnimSpeed;
          } else {
            p.vx = 0;
            p.vz = 0;
          }
          p.vy = evalVy;
        }
        continue;
      }

      const { ix, iz } =
        this.levelComplete || this.paused
          ? { ix: 0, iz: 0 }
          : this.getPlayerMoveInput(p.id);

      p.vx = ix * MOVE_SPEED;
      p.vz = iz * MOVE_SPEED;

      if (Math.hypot(p.vx, p.vz) > 0.15) {
        const targetYaw = Math.atan2(p.vx, p.vz);
        let diff = targetYaw - p.yaw;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        p.yaw += diff * Math.min(1, dt * 14);
      }

      // Coyote time & jump buffer
      if (p.grounded) p.coyoteTimer = 0.1;
      else p.coyoteTimer = Math.max(0, p.coyoteTimer - dt);

      if (p.jumpBuffer > 0) {
        p.jumpBuffer = Math.max(0, p.jumpBuffer - dt);
        if (p.coyoteTimer > 0) {
          p.vy = JUMP_VY;
          p.grounded = false;
          p.coyoteTimer = 0;
          p.jumpBuffer = 0;
          sound.playJump();
        }
      }

      // Horizontal X movement + crate push
      const stepX = p.vx * dt;
      if (Math.abs(stepX) > 0.0001) {
        const nextX = p.x + stepX;
        let blocked = false;

        // Check crates for push
        for (const c of this.crates) {
          if (
            Math.abs(nextX - c.x) < CRATE_HALF + PLAYER_RADIUS &&
            Math.abs(p.z - c.z) < CRATE_HALF + PLAYER_RADIUS - 0.06 &&
            p.y < c.y + CRATE_SIZE - 0.15 &&
            p.y + 0.9 > c.y
          ) {
            const pushed = this.tryPushCrate(c, stepX * 0.72, 0, p.id);
            if (pushed) {
              p.x += stepX * 0.72;
              this.locallyPushedCrates.add(c.id);
              this.dirtyCrates.add(c.id);
              this.remoteCrateTargets.set(c.id, {
                id: c.id,
                x: c.x,
                y: c.y,
                z: c.z,
              });
            }
            blocked = true;
            break;
          }
        }

        if (
          !blocked &&
          !this.hitsWall(nextX, p.z, PLAYER_RADIUS, p.y, 0.9, boxesNoPlayers)
        ) {
          p.x = nextX;
        }
      }

      // Horizontal Z movement + crate push
      const stepZ = p.vz * dt;
      if (Math.abs(stepZ) > 0.0001) {
        const nextZ = p.z + stepZ;
        let blocked = false;

        for (const c of this.crates) {
          if (
            Math.abs(p.x - c.x) < CRATE_HALF + PLAYER_RADIUS - 0.06 &&
            Math.abs(nextZ - c.z) < CRATE_HALF + PLAYER_RADIUS &&
            p.y < c.y + CRATE_SIZE - 0.15 &&
            p.y + 0.9 > c.y
          ) {
            const pushed = this.tryPushCrate(c, 0, stepZ * 0.72, p.id);
            if (pushed) {
              p.z += stepZ * 0.72;
              this.locallyPushedCrates.add(c.id);
              this.dirtyCrates.add(c.id);
              this.remoteCrateTargets.set(c.id, {
                id: c.id,
                x: c.x,
                y: c.y,
                z: c.z,
              });
            }
            blocked = true;
            break;
          }
        }

        if (
          !blocked &&
          !this.hitsWall(p.x, nextZ, PLAYER_RADIUS, p.y, 0.9, boxesNoPlayers)
        ) {
          p.z = nextZ;
        }
      }

      // Vertical physics (including Head-Stacking on partner!)
      p.vy += GRAVITY * dt;
      p.y += p.vy * dt;
      const freshBoxes = this.gatherSolidBoxes();
      let floorY = this.getFloorHeightAt(
        p.x,
        p.z,
        PLAYER_RADIUS * 0.85,
        p.y + 0.1,
        freshBoxes,
      );
      let onPartner = false;
      const partner = this.players[p.id === 1 ? 1 : 0];
      const partnerDist = Math.hypot(p.x - partner.x, p.z - partner.z);
      const partnerHeadY = partner.y + PLAYER_HEAD_H;
      if (
        partnerDist < PLAYER_RADIUS * 2.25 &&
        partnerHeadY <= p.y + 0.24 &&
        partnerHeadY > floorY
      ) {
        floorY = partnerHeadY;
        onPartner = true;
      }

      if (floorY > -100 && p.y <= floorY && p.vy <= 0) {
        p.y = floorY;
        p.vy = 0;
        p.grounded = true;
        p.standingOnPartner = onPartner;
      } else {
        p.grounded = false;
        p.standingOnPartner = false;
      }

      // Paired Teleporter warp (local/active player)
      if (p.teleportCooldown > 0) {
        p.teleportCooldown = Math.max(0, p.teleportCooldown - dt);
      } else if (this.teleporters.length > 0) {
        for (const tp of this.teleporters) {
          if (
            Math.hypot(p.x - tp.x, p.z - tp.z) < 0.42 &&
            Math.abs(p.y - tp.y) < 0.45
          ) {
            const dest = this.teleporters.find(
              (o) => o.pairId === tp.pairId && o.id !== tp.id,
            );
            if (dest) {
              p.x = dest.x;
              p.y = dest.y + 0.08;
              p.z = dest.z;
              p.vy = 1.4;
              p.grounded = false;
              p.standingOnPartner = false;
              p.teleportCooldown = 0.9;
              sound.playTeleport();
              if (this.mode === 'online' && p.id === this.onlineSlot) {
                this.forceUrgentSend = true;
              }
              break;
            }
          }
        }
      }

      // Bounce Pads launch
      for (const bp of this.bouncePads) {
        if (
          Math.hypot(p.x - bp.x, p.z - bp.z) < 0.44 &&
          Math.abs(p.y - bp.y) < 0.24 &&
          p.vy <= 0.6
        ) {
          p.y = bp.y + 0.06;
          p.vy = bp.power;
          p.grounded = false;
          p.standingOnPartner = false;
          p.coyoteTimer = 0;
          bp.animTimer = 0.3;
          sound.playBounce();
          if (this.mode === 'online' && p.id === this.onlineSlot) {
            this.forceUrgentSend = true;
          }
          break;
        }
      }

      // Respawn helper for spike hits or falling into clouds
      const respawnPlayer = () => {
        const activeCp =
          this.activeCheckpointIndex >= 0
            ? this.checkpoints[this.activeCheckpointIndex]
            : undefined;
        const spawn = activeCp
          ? p.id === 1
            ? activeCp.p1Respawn
            : activeCp.p2Respawn
          : p.id === 1
            ? this.currentLevel.p1Spawn
            : this.currentLevel.p2Spawn;
        p.x = spawn.x;
        p.y = spawn.h * STEP_H + 0.4;
        p.z = spawn.z;
        p.vx = 0;
        p.vy = 0;
        p.vz = 0;
        p.standingOnPartner = false;
        p.teleportCooldown = 0.4;
        if (this.mode === 'online' && p.id === this.onlineSlot) {
          this.forceUrgentSend = true;
        }
      };

      // Spike traps check
      let hitSpike = false;
      for (const sp of this.spikes) {
        if (
          sp.ext > 0.48 &&
          Math.abs(p.x - sp.x) < 0.33 &&
          Math.abs(p.z - sp.z) < 0.33 &&
          p.y >= sp.y - 0.18 &&
          p.y < sp.y + 0.36
        ) {
          hitSpike = true;
          break;
        }
      }
      if (hitSpike) {
        sound.playSpikeHit();
        respawnPlayer();
      } else if (p.y < -3.6) {
        sound.playFall();
        respawnPlayer();
      }
    }

    // Update & animate Checkpoints (deterministic across solo, co-op & online)
    for (const cp of this.checkpoints) {
      if (!cp.activated) {
        for (const p of this.players) {
          if (
            Math.hypot(p.x - cp.x, p.z - cp.z) < 0.72 &&
            Math.abs(p.y - cp.y) < 0.55
          ) {
            cp.activated = true;
            if (cp.index > this.activeCheckpointIndex) {
              this.activeCheckpointIndex = cp.index;
            }
            if (this.mode === 'online') {
              this.onlineCallbacks?.onSendCheckpoint?.(cp.index);
            }
            sound.playCheckpoint();
            break;
          }
        }
      }
      const targetFlagY = cp.activated ? 0.92 : 0.46;
      cp.flag.position.y = THREE.MathUtils.damp(cp.flag.position.y, targetFlagY, 9, dt);
      cp.flag.rotation.y = cp.activated ? Math.sin(elapsed * 4.5 + cp.x) * 0.22 : 0;
      const flagMat = cp.flag.material as THREE.MeshStandardMaterial;
      const ringMat = cp.ring.material as THREE.MeshStandardMaterial;
      const orbMat = cp.orb.material as THREE.MeshStandardMaterial;
      if (cp.activated) {
        flagMat.color.setHex(0x10b981);
        flagMat.emissiveIntensity = 0.75;
        ringMat.color.setHex(0x34d399);
        ringMat.emissiveIntensity = 1.1 + Math.sin(elapsed * 4 + cp.x) * 0.25;
        orbMat.color.setHex(0x6ee7b7);
        orbMat.emissiveIntensity = 1.25;
        cp.orb.rotation.y += dt * 3.2;
        cp.orb.position.y = 1.18 + Math.sin(elapsed * 3.5 + cp.x) * 0.05;
      } else {
        cp.orb.rotation.y += dt * 0.8;
      }
    }

    // Carry stacked player smoothly when bottom partner walks around
    for (let i = 0; i < 2; i++) {
      const topP = this.players[i];
      if (!topP.standingOnPartner) continue;
      if (this.mode === 'online' && topP.id !== this.onlineSlot) continue;
      const botIdx = i === 0 ? 1 : 0;
      const botP = this.players[botIdx];
      const dx = botP.x - prevPlayerPos[botIdx].x;
      const dz = botP.z - prevPlayerPos[botIdx].z;
      if (Math.abs(dx) > 0.0001 || Math.abs(dz) > 0.0001) {
        const carryBoxes = this.gatherSolidBoxes();
        if (!this.hitsWall(topP.x + dx, topP.z, PLAYER_RADIUS, topP.y, 0.9, carryBoxes)) {
          topP.x += dx;
        }
        if (!this.hitsWall(topP.x, topP.z + dz, PLAYER_RADIUS, topP.y, 0.9, carryBoxes)) {
          topP.z += dz;
        }
      }
    }

    // Animate teleporter orbiting rings
    for (const tp of this.teleporters) {
      tp.ringA.position.y = 0.24 + Math.sin(elapsed * 3.6 + tp.x) * 0.07;
      tp.ringB.position.y = 0.42 + Math.cos(elapsed * 4.2 + tp.z) * 0.07;
      tp.ringA.rotation.z = elapsed * 2.2;
      tp.ringB.rotation.z = -elapsed * 2.8;
      const coreMat = tp.core.material as THREE.MeshStandardMaterial;
      coreMat.emissiveIntensity = 1.0 + Math.sin(elapsed * 4.5 + tp.x) * 0.35;
    }

    // Soft player-player separation so they don't overlap identically
    const p1 = this.players[0];
    const p2 = this.players[1];
    if (Math.abs(p1.y - p2.y) < 0.7) {
      const dx = p2.x - p1.x;
      const dz = p2.z - p1.z;
      const dist = Math.hypot(dx, dz);
      const minDist = PLAYER_RADIUS * 1.9;
      if (dist > 0.001 && dist < minDist) {
        const sepBoxes = this.gatherSolidBoxes();
        const push = (minDist - dist) * 0.35;
        const nx = (dx / dist) * push;
        const nz = (dz / dist) * push;
        if (
          (this.mode !== 'online' || this.onlineSlot === 1) &&
          !this.hitsWall(p1.x - nx, p1.z - nz, PLAYER_RADIUS, p1.y, 0.9, sepBoxes)
        ) {
          p1.x -= nx;
          p1.z -= nz;
        }
        if (
          (this.mode !== 'online' || this.onlineSlot === 2) &&
          !this.hitsWall(p2.x + nx, p2.z + nz, PLAYER_RADIUS, p2.y, 0.9, sepBoxes)
        ) {
          p2.x += nx;
          p2.z += nz;
        }
      }
    }

    // 7. Animate character rigs & portals
    for (const p of this.players) {
      p.rig.root.position.set(p.x, p.y, p.z);
      p.rig.bodyGroup.rotation.y = p.yaw;

      const speed = Math.hypot(p.vx, p.vz);
      if (speed > 0.15 && p.grounded) {
        const ratio = Math.min(1, speed / MOVE_SPEED);
        p.walkCycle += dt * (5.5 + 6.5 * ratio);
        const swing = Math.sin(p.walkCycle) * 0.55 * ratio;
        p.rig.leftLeg.rotation.x = THREE.MathUtils.damp(p.rig.leftLeg.rotation.x, swing, 20, dt);
        p.rig.rightLeg.rotation.x = THREE.MathUtils.damp(p.rig.rightLeg.rotation.x, -swing, 20, dt);
        p.rig.leftArm.rotation.x = THREE.MathUtils.damp(p.rig.leftArm.rotation.x, -swing * 0.8, 20, dt);
        p.rig.rightArm.rotation.x = THREE.MathUtils.damp(p.rig.rightArm.rotation.x, swing * 0.8, 20, dt);
        p.rig.bodyGroup.position.y = THREE.MathUtils.damp(
          p.rig.bodyGroup.position.y,
          Math.abs(Math.cos(p.walkCycle)) * 0.04 * ratio,
          18,
          dt,
        );
      } else if (!p.grounded) {
        p.rig.leftLeg.rotation.x = THREE.MathUtils.damp(p.rig.leftLeg.rotation.x, 0.25, 14, dt);
        p.rig.rightLeg.rotation.x = THREE.MathUtils.damp(p.rig.rightLeg.rotation.x, -0.25, 14, dt);
        p.rig.leftArm.rotation.x = THREE.MathUtils.damp(p.rig.leftArm.rotation.x, -0.55, 14, dt);
        p.rig.rightArm.rotation.x = THREE.MathUtils.damp(p.rig.rightArm.rotation.x, -0.55, 14, dt);
        p.rig.bodyGroup.position.y = THREE.MathUtils.damp(p.rig.bodyGroup.position.y, 0, 14, dt);
      } else {
        p.rig.leftLeg.rotation.x = THREE.MathUtils.damp(
          p.rig.leftLeg.rotation.x,
          0,
          12,
          dt,
        );
        p.rig.rightLeg.rotation.x = THREE.MathUtils.damp(
          p.rig.rightLeg.rotation.x,
          0,
          12,
          dt,
        );
        p.rig.leftArm.rotation.x = THREE.MathUtils.damp(
          p.rig.leftArm.rotation.x,
          0,
          12,
          dt,
        );
        p.rig.rightArm.rotation.x = THREE.MathUtils.damp(
          p.rig.rightArm.rotation.x,
          0,
          12,
          dt,
        );
        p.rig.bodyGroup.position.y = THREE.MathUtils.damp(
          p.rig.bodyGroup.position.y,
          Math.sin(elapsed * 2.5 + p.id) * 0.015,
          12,
          dt,
        );
      }

      // Active halo visibility
      const isActive =
        this.mode === 'coop' ||
        (this.mode === 'online'
          ? this.onlineSlot === p.id
          : this.activePlayer === p.id);
      p.rig.halo.visible = isActive;
      if (isActive) {
        const s = 1 + Math.sin(elapsed * 4) * 0.06;
        p.rig.halo.scale.set(s, s, 1);
      }

      // Check portal overlap
      const portal = this.portals.find((pt) => pt.playerId === p.id);
      if (portal) {
        const onIt =
          Math.hypot(p.x - portal.x, p.z - portal.z) < 0.45 &&
          Math.abs(p.y - portal.y) < 0.35;
        if (onIt && !p.onPortal) {
          sound.playPortalEnter();
        }
        p.onPortal = onIt;
      }
    }

    // Portal animations
    for (const pt of this.portals) {
      pt.gem.rotation.y += dt * 1.8;
      pt.gem.position.y = 1.22 + Math.sin(elapsed * 2.8 + pt.playerId) * 0.06;
      const owner = this.players[pt.playerId - 1];
      const coreMat = pt.core.material as THREE.MeshStandardMaterial;
      coreMat.emissiveIntensity = owner.onPortal ? 1.8 : 0.85;
    }

    // Bandwidth-adaptive online broadcast (20 Hz normal, 15 Hz weak signal, instant on jump/turn/stop/portal, 1.5 Hz idle)
    if (this.mode === 'online' && !this.levelComplete && this.onlineCallbacks) {
      const localP = this.players[this.onlineSlot - 1];
      this.netSyncAccum += dt;
      this.crateSyncAccum += dt;
      const portalChanged = localP.onPortal !== this.lastSentOnPortal;
      const groundedChanged = localP.grounded !== this.lastSentGrounded;
      const velChanged =
        Math.hypot(localP.vx - this.lastSentVx, localP.vz - this.lastSentVz) >
        0.65;
      const posChanged =
        Number.isNaN(this.lastSentX) ||
        Math.abs(localP.x - this.lastSentX) > 0.006 ||
        Math.abs(localP.y - this.lastSentY) > 0.006 ||
        Math.abs(localP.z - this.lastSentZ) > 0.006;
      const isActive =
        Math.hypot(localP.vx, localP.vz) > 0.05 || !localP.grounded || posChanged;

      const urgent = portalChanged || groundedChanged || velChanged;
      // Data- & battery-friendly rates (Hermite spline + velocity lead keeps motion silky & responsive)
      // ~0.9–1.3 KB/s while moving (~3.5–4.5 MB/hour), near-zero when standing still
      const activeInterval =
        this.remoteOneWaySec > 0.22 || this.remoteJitterMs > 55
          ? 0.072 // ~14 Hz on weak/spiky 4G/3G
          : this.remoteOneWaySec < 0.045
            ? 0.04 // 25 Hz on direct UDP P2P / local LAN
            : 0.05; // 20 Hz on normal cloud relay
      const interval = isActive ? activeInterval : 2.0;

      if (
        this.forceUrgentSend ||
        (urgent && this.netSyncAccum >= 0.012) ||
        portalChanged ||
        this.netSyncAccum >= interval
      ) {
        this.forceUrgentSend = false;
        this.netSyncAccum = 0;
        this.lastSentOnPortal = localP.onPortal;
        this.lastSentGrounded = localP.grounded;
        this.lastSentVx = localP.vx;
        this.lastSentVz = localP.vz;
        this.lastSentX = localP.x;
        this.lastSentY = localP.y;
        this.lastSentZ = localP.z;
        this.onlineCallbacks.onSendPlayerState({
          x: Number(localP.x.toFixed(3)),
          y: Number(localP.y.toFixed(3)),
          z: Number(localP.z.toFixed(3)),
          vx: Number(localP.vx.toFixed(2)),
          vy: Number(localP.vy.toFixed(2)),
          vz: Number(localP.vz.toFixed(2)),
          yaw: Number(localP.yaw.toFixed(2)),
          grounded: localP.grounded,
          onPortal: localP.onPortal,
          t: Math.round(performance.now()),
        });
      }

      if (this.dirtyCrates.size > 0 && this.crateSyncAccum >= 0.028) {
        this.crateSyncAccum = 0;
        for (const cid of this.dirtyCrates) {
          const c = this.crates.find((cr) => cr.id === cid);
          if (c) {
            this.onlineCallbacks.onSendCrateState({
              id: c.id,
              x: Number(c.x.toFixed(3)),
              y: Number(c.y.toFixed(3)),
              z: Number(c.z.toFixed(3)),
            });
          }
        }
        this.dirtyCrates.clear();
      }
    }

    // Check Level Clear (local modes only; online uses authoritative server broadcast)
    if (
      this.mode !== 'online' &&
      !this.levelComplete &&
      p1.onPortal &&
      p2.onPortal
    ) {
      this.levelComplete = true;
      this.allComplete = this.levelIndex === LEVELS.length - 1;
      sound.playLevelClear();
      this.emitHud(switchesActiveCount);
    }

    // Drift sky clouds via single InstancedMesh update
    if (this.cloudInstanced) {
      for (const puff of this.cloudPuffs) {
        puff.x += puff.speed * dt;
        if (puff.x > 26) puff.x = -14;
        _pos.set(puff.x, puff.y, puff.z);
        _scale.set(puff.sx, puff.sy, puff.sz);
        _mat4.compose(_pos, _quat, _scale);
        this.cloudInstanced.setMatrixAt(puff.index, _mat4);
      }
      this.cloudInstanced.instanceMatrix.needsUpdate = true;
    }

    // Smooth camera orbit, active-player follow & portrait adaptation
    const aspect = Math.max(0.35, this.camera.aspect);
    const portraitScale =
      aspect < 1 ? THREE.MathUtils.clamp(1 / Math.sqrt(aspect), 1, 1.48) : 1;
    const sep = Math.hypot(p1.x - p2.x, p1.z - p2.z);

    let targetX: number;
    let targetY: number;
    let targetZ: number;
    let idealDist: number;
    let followSpeed: number;

    if (this.homeShowcase) {
      this.camTargetYaw += dt * 0.16;
      this.camTargetPitch = 0.58;
      targetX = (p1.x + p2.x) * 0.5 + 3.2;
      targetY = Math.max(0.25, (p1.y + p2.y) * 0.5) + 0.85;
      targetZ = (p1.z + p2.z) * 0.5;
      idealDist = 13.5 * portraitScale;
      followSpeed = 3.2;
      this.camTargetDist = idealDist;
    } else if (this.camPov === 'follow') {
      if (this.mode === 'coop') {
        targetX = (p1.x + p2.x) * 0.5;
        targetY = Math.max(0.25, (p1.y + p2.y) * 0.5) + 0.7;
        targetZ = (p1.z + p2.z) * 0.5;
        idealDist = Math.max(8.6, 7.6 + sep * 0.85) * portraitScale;
        followSpeed = 5.5;
      } else {
        const activeId =
          this.mode === 'online' ? this.onlineSlot : this.activePlayer;
        const focusP = this.players[activeId - 1];
        targetX = focusP.x;
        targetY = Math.max(0.25, focusP.y) + 0.78;
        targetZ = focusP.z;
        idealDist = (this.isMobileTouch ? 7.6 : 8.2) * portraitScale;
        followSpeed = 6.5;
      }
      this.camTargetDist = THREE.MathUtils.clamp(
        idealDist + this.camZoomBias,
        4.5,
        22,
      );
    } else {
      targetX = (p1.x + p2.x) * 0.5;
      targetY = Math.max(0.2, (p1.y + p2.y) * 0.5) + 0.55;
      targetZ = (p1.z + p2.z) * 0.5;
      idealDist = Math.max(12.2, 10.5 + sep * 0.78) * portraitScale;
      followSpeed = 4.5;
      this.camTargetDist = THREE.MathUtils.clamp(
        idealDist + this.camZoomBias,
        7.5,
        26,
      );
    }

    this.camYaw = THREE.MathUtils.damp(this.camYaw, this.camTargetYaw, 10, dt);
    this.camPitch = THREE.MathUtils.damp(
      this.camPitch,
      this.camTargetPitch,
      10,
      dt,
    );
    this.camDist = THREE.MathUtils.damp(
      this.camDist,
      this.camTargetDist,
      10,
      dt,
    );

    this.camCenter.x = THREE.MathUtils.damp(
      this.camCenter.x,
      targetX,
      followSpeed,
      dt,
    );
    this.camCenter.y = THREE.MathUtils.damp(
      this.camCenter.y,
      targetY,
      followSpeed,
      dt,
    );
    this.camCenter.z = THREE.MathUtils.damp(
      this.camCenter.z,
      targetZ,
      followSpeed,
      dt,
    );

    const horizDist = Math.cos(this.camPitch) * this.camDist;
    const vertDist = Math.sin(this.camPitch) * this.camDist;
    this.camera.position.set(
      this.camCenter.x + Math.sin(this.camYaw) * horizDist,
      this.camCenter.y + vertDist,
      this.camCenter.z + Math.cos(this.camYaw) * horizDist,
    );
    _lookTarget.copy(this.camCenter);
    this.camera.lookAt(_lookTarget);

    this.keyLight.target.position.set(
      this.camCenter.x,
      this.camCenter.y,
      this.camCenter.z,
    );
    this.keyLight.position.set(
      this.camCenter.x + 8,
      this.camCenter.y + 22,
      this.camCenter.z + 10,
    );

    this.hudSyncAccum += dt;
    if (this.hudSyncAccum >= 0.15) {
      this.hudSyncAccum = 0;
      this.emitHud(switchesActiveCount);
    }
  }

  private emitHud(switchesActiveOverride?: number) {
    const switchesActive =
      switchesActiveOverride ??
      this.switches.filter((s) => s.active).length;

    this.onHudUpdate({
      levelIndex: this.levelIndex,
      totalLevels: LEVELS.length,
      levelTitle: this.currentLevel.title,
      levelSubtitle: this.currentLevel.subtitle,
      levelHint: this.currentLevel.hint,
      activePlayer: this.activePlayer,
      cameraPov: this.camPov,
      p1OnPortal: this.players[0]?.onPortal ?? false,
      p2OnPortal: this.players[1]?.onPortal ?? false,
      switchesActive,
      switchesTotal: this.switches.length,
      elapsedSeconds: Math.floor(this.elapsedSeconds),
      isLevelComplete: this.levelComplete,
      isAllComplete: this.allComplete,
    });
  }

  private afterDraw(cb: () => void) {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (typeof gl.fenceSync !== 'function') {
      this.frameId = window.setTimeout(cb, 80);
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.disposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  private tick = () => {
    if (this.disposed) return;
    if (document.hidden) {
      this.lastTime = performance.now();
      this.frameId = requestAnimationFrame(this.tick);
      return;
    }
    const now = performance.now();

    // Prevent 90/120Hz phone overheating (cap to ~60fps in game, ~15fps while lobby/modal is open)
    if (!this.isSoftwareGl) {
      const minFrameMs = this.paused
        ? 66
        : this.isMobileTouch
          ? 16.0
          : 0;
      if (minFrameMs > 0 && now - this.lastRenderTime < minFrameMs) {
        this.frameId = requestAnimationFrame(this.tick);
        return;
      }
    }
    this.lastRenderTime = now;
    this.renderFrameCounter++;

    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
    this.lastTime = now;

    this.stepSimulation(dt, now / 1000);
    if (this.isMobileTouch && !this.isSoftwareGl && this.renderFrameCounter % 2 === 0) {
      this.renderer.shadowMap.needsUpdate = true;
    }
    this.renderer.render(this.scene, this.camera);

    if (this.isSoftwareGl) {
      this.afterDraw(this.tick);
    } else {
      this.frameId = requestAnimationFrame(this.tick);
    }
  };

  public dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    clearTimeout(this.frameId);
    clearTimeout(this.orientationTimer);

    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('resize', this.handleResize);
    window.removeEventListener('orientationchange', this.handleOrientationChange);
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    window.removeEventListener('pointermove', this.handlePointerMove);
    window.removeEventListener('pointerup', this.handlePointerUp);
    window.removeEventListener('pointercancel', this.handlePointerUp);

    const dom = this.renderer.domElement;
    dom.removeEventListener('pointerdown', this.handlePointerDown);
    dom.removeEventListener('wheel', this.handleWheel);
    dom.removeEventListener('webglcontextlost', this.handleContextLost);

    this.clearLevelObjects();
    if (this.cloudInstanced) {
      this.cloudInstanced.geometry.dispose();
      (this.cloudInstanced.material as THREE.Material).dispose();
      this.scene.remove(this.cloudInstanced);
      this.cloudInstanced = null;
    }
    this.shadowTex.dispose();
    this.crateTex.dispose();
    this.stoneTopTexA.dispose();
    this.stoneTopTexB.dispose();
    this.stoneBumpTex.dispose();
    this.cliffStoneTex.dispose();
    this.cliffBumpTex.dispose();
    if (this.scene.environment) {
      this.scene.environment.dispose();
      this.scene.environment = null;
    }
    this.renderer.dispose();

    if (dom.parentNode === this.container) {
      this.container.removeChild(dom);
    }
  }
}
