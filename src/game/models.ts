import * as THREE from 'three';
import type { PlayerId, SwitchSymbol } from './types';

export const STEP_H = 0.85;
export const TILE_BASE_DEPTH = 1.4;

export interface CharacterRig {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  headGroup: THREE.Group;
  leftLeg: THREE.Group;
  rightLeg: THREE.Group;
  leftArm: THREE.Group;
  rightArm: THREE.Group;
  halo: THREE.Mesh;
  shadowDisc: THREE.Mesh;
}

function seededNoise(i: number, salt: number): number {
  const x = Math.sin(i * 127.1 + salt * 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

export function createStoneTexture(
  baseHex: string,
  accentHex: string,
  maxAnisotropy: number,
  variant: 0 | 1 = 0,
): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  // Base stone slab fill
  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, size, size);

  // Soft cloudy mineral patches for organic stone variation
  for (let i = 0; i < 28; i++) {
    const rx = seededNoise(i, 1 + variant * 17) * size;
    const ry = seededNoise(i, 2 + variant * 17) * size;
    const rad = 16 + seededNoise(i, 3 + variant * 17) * 34;
    const isLight = i % 2 === 0;
    const grad = ctx.createRadialGradient(rx, ry, 2, rx, ry, rad);
    grad.addColorStop(
      0,
      isLight ? 'rgba(255, 255, 255, 0.11)' : 'rgba(15, 23, 42, 0.11)',
    );
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(rx, ry, rad, 0, Math.PI * 2);
    ctx.fill();
  }

  // Fine mineral grain & mica speckles
  for (let i = 0; i < 240; i++) {
    const gx = seededNoise(i, 5 + variant * 23) * (size - 16) + 8;
    const gy = seededNoise(i, 6 + variant * 23) * (size - 16) + 8;
    const w = 1.5 + seededNoise(i, 7 + variant * 23) * 3.2;
    const h = 1.5 + seededNoise(i, 8 + variant * 23) * 2.8;
    const roll = seededNoise(i, 9 + variant * 23);
    ctx.fillStyle =
      roll > 0.62
        ? 'rgba(255, 255, 255, 0.2)'
        : roll > 0.25
          ? accentHex
          : 'rgba(15, 23, 42, 0.24)';
    ctx.globalAlpha = roll > 0.25 && roll <= 0.62 ? 0.32 : 1;
    ctx.fillRect(gx, gy, w, h);
  }
  ctx.globalAlpha = 1;

  // Chiseled stone bevel: bright sunlit top-left rim, shadowed bottom-right rim
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.26)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(8, size - 8);
  ctx.lineTo(8, 8);
  ctx.lineTo(size - 8, 8);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(15, 23, 42, 0.28)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(size - 8, 8);
  ctx.lineTo(size - 8, size - 8);
  ctx.lineTo(8, size - 8);
  ctx.stroke();

  // Outer carved mortar groove
  ctx.strokeStyle = accentHex;
  ctx.lineWidth = 6;
  ctx.strokeRect(3, 3, size - 6, size - 6);

  // Subtle internal masonry seam (variant-specific so adjacent tiles feel hand-laid)
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.16)';
  ctx.lineWidth = 2.2;
  ctx.lineCap = 'round';
  ctx.beginPath();
  if (variant === 0) {
    // Diagonal mineral hairline & corner chip
    ctx.moveTo(42, 54);
    ctx.lineTo(78, 72);
    ctx.lineTo(106, 66);
    ctx.moveTo(164, 186);
    ctx.lineTo(196, 174);
    ctx.lineTo(220, 198);
  } else {
    // Subtle dressed-stone split line & weathering mark
    ctx.moveTo(16, 132);
    ctx.lineTo(94, 128);
    ctx.lineTo(148, 134);
    ctx.lineTo(240, 130);
    ctx.moveTo(132, 18);
    ctx.lineTo(128, 78);
  }
  ctx.stroke();

  // Subtle highlight next to hairline crack for 3D chipped edge feel
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  if (variant === 0) {
    ctx.moveTo(43, 56);
    ctx.lineTo(79, 74);
    ctx.lineTo(107, 68);
  } else {
    ctx.moveTo(16, 135);
    ctx.lineTo(94, 131);
    ctx.lineTo(148, 137);
    ctx.lineTo(240, 133);
  }
  ctx.stroke();

  // Tiny weathered moss/lichen dots near corners so stones feel alive
  const mossSpots =
    variant === 0
      ? [
          [20, 22],
          [26, 18],
          [232, 228],
        ]
      : [
          [228, 24],
          [24, 232],
          [31, 226],
        ];
  ctx.fillStyle = 'rgba(74, 124, 72, 0.24)';
  for (const [mx, my] of mossSpots) {
    ctx.beginPath();
    ctx.arc(mx, my, 4.5, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

export function createStoneBumpTexture(
  maxAnisotropy: number,
): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#888888';
  ctx.fillRect(0, 0, size, size);

  // Raised chiseled inner face
  ctx.fillStyle = '#9c9c9c';
  ctx.fillRect(10, 10, size - 20, size - 20);

  // Stone pitting and grain height variation
  for (let i = 0; i < 280; i++) {
    const gx = seededNoise(i, 41) * (size - 24) + 12;
    const gy = seededNoise(i, 42) * (size - 24) + 12;
    const r = 1 + seededNoise(i, 43) * 3.5;
    const shade = seededNoise(i, 44) > 0.5 ? '#b4b4b4' : '#6e6e6e';
    ctx.fillStyle = shade;
    ctx.globalAlpha = 0.35;
    ctx.fillRect(gx, gy, r, r);
  }
  ctx.globalAlpha = 1;

  // Recessed outer mortar edge
  ctx.strokeStyle = '#3c3c3c';
  ctx.lineWidth = 8;
  ctx.strokeRect(4, 4, size - 8, size - 8);

  const tex = new THREE.CanvasTexture(canvas);
  tex.anisotropy = maxAnisotropy;
  return tex;
}

export function createCliffStoneTexture(
  maxAnisotropy: number,
): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  // Neutral bright-mid stone base so theme color tint multiplies cleanly
  ctx.fillStyle = '#d4d4d4';
  ctx.fillRect(0, 0, size, size);

  // Stratified masonry / rock courses
  const rows = 4;
  const rowH = size / rows;
  for (let r = 0; r < rows; r++) {
    const y0 = r * rowH;
    // Slight per-course shade shift
    ctx.fillStyle = r % 2 === 0 ? 'rgba(255,255,255,0.09)' : 'rgba(0,0,0,0.08)';
    ctx.fillRect(0, y0, size, rowH);

    // Horizontal stratum shadow & highlight
    ctx.fillStyle = 'rgba(0, 0, 0, 0.24)';
    ctx.fillRect(0, y0, size, 4);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.fillRect(0, y0 + 4, size, 3);

    // Offset vertical block joints
    const jointOffset = (r % 2) * 64 + 32;
    for (let j = jointOffset; j < size; j += 128) {
      ctx.fillStyle = 'rgba(0, 0, 0, 0.22)';
      ctx.fillRect(j, y0, 4, rowH);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
      ctx.fillRect(j + 4, y0, 2, rowH);
    }
  }

  // Rock grain speckles
  for (let i = 0; i < 260; i++) {
    const gx = seededNoise(i, 71) * size;
    const gy = seededNoise(i, 72) * size;
    const w = 2 + seededNoise(i, 73) * 5;
    const h = 1.5 + seededNoise(i, 74) * 3;
    ctx.fillStyle =
      seededNoise(i, 75) > 0.5 ? 'rgba(255,255,255,0.16)' : 'rgba(0,0,0,0.16)';
    ctx.fillRect(gx, gy, w, h);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

export function createCliffBumpTexture(
  maxAnisotropy: number,
): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#969696';
  ctx.fillRect(0, 0, size, size);

  const rows = 4;
  const rowH = size / rows;
  for (let r = 0; r < rows; r++) {
    const y0 = r * rowH;
    ctx.fillStyle = '#484848';
    ctx.fillRect(0, y0, size, 5);
    const jointOffset = (r % 2) * 64 + 32;
    for (let j = jointOffset; j < size; j += 128) {
      ctx.fillRect(j, y0, 5, rowH);
    }
  }

  for (let i = 0; i < 220; i++) {
    const gx = seededNoise(i, 91) * size;
    const gy = seededNoise(i, 92) * size;
    const w = 2 + seededNoise(i, 93) * 4;
    const h = 2 + seededNoise(i, 94) * 3;
    ctx.fillStyle = seededNoise(i, 95) > 0.5 ? '#b8b8b8' : '#707070';
    ctx.fillRect(gx, gy, w, h);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

export function createCrateTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#c88d55';
  ctx.fillRect(0, 0, 128, 128);

  // Wood planks
  ctx.strokeStyle = '#9c6635';
  ctx.lineWidth = 3;
  for (let y = 32; y < 128; y += 32) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(128, y);
    ctx.stroke();
  }

  // Outer timber frame
  ctx.strokeStyle = '#7c4d25';
  ctx.lineWidth = 14;
  ctx.strokeRect(7, 7, 114, 114);

  // Diagonal cross brace
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.moveTo(16, 16);
  ctx.lineTo(112, 112);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

export function createSymbolTexture(
  symbol: SwitchSymbol,
  colorHex: string,
  bgHex: string,
  maxAnisotropy: number,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = bgHex;
  ctx.fillRect(0, 0, 128, 128);

  ctx.strokeStyle = colorHex;
  ctx.fillStyle = colorHex;
  ctx.lineWidth = 10;
  ctx.lineJoin = 'round';

  const cx = 64;
  const cy = 64;
  const r = 34;

  ctx.beginPath();
  if (symbol === 'circle') {
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
  } else if (symbol === 'diamond') {
    ctx.moveTo(cx, cy - r);
    ctx.lineTo(cx + r, cy);
    ctx.lineTo(cx, cy + r);
    ctx.lineTo(cx - r, cy);
    ctx.closePath();
  } else if (symbol === 'triangle') {
    ctx.moveTo(cx, cy - r);
    ctx.lineTo(cx + r, cy + r * 0.8);
    ctx.lineTo(cx - r, cy + r * 0.8);
    ctx.closePath();
  } else {
    for (let i = 0; i < 6; i++) {
      const a = (Math.PI / 3) * i - Math.PI / 6;
      const px = cx + Math.cos(a) * r;
      const py = cy + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
  }
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

export function createContactShadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(32, 32, 4, 32, 32, 30);
  grad.addColorStop(0, 'rgba(15, 23, 42, 0.45)');
  grad.addColorStop(0.6, 'rgba(15, 23, 42, 0.16)');
  grad.addColorStop(1, 'rgba(15, 23, 42, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createCharacterRig(
  playerId: PlayerId,
  shadowTex: THREE.Texture,
): CharacterRig {
  const isP1 = playerId === 1;
  const primaryColor = isP1 ? 0x2563eb : 0xea580c;
  const secondaryColor = isP1 ? 0x60a5fa : 0xfdba74;
  const darkTrim = isP1 ? 0x1e3a8a : 0x9a3412;
  const visorColor = 0x0f172a;
  const eyeColor = isP1 ? 0x7dd3fc : 0xfef08a;

  const root = new THREE.Group();
  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  const suitMat = new THREE.MeshStandardMaterial({
    color: primaryColor,
    roughness: 0.55,
    metalness: 0.08,
  });
  const trimMat = new THREE.MeshStandardMaterial({
    color: secondaryColor,
    roughness: 0.35,
    metalness: 0.15,
  });
  const bootMat = new THREE.MeshStandardMaterial({
    color: darkTrim,
    roughness: 0.75,
    metalness: 0.1,
  });
  const visorMat = new THREE.MeshStandardMaterial({
    color: visorColor,
    roughness: 0.18,
    metalness: 0.45,
  });
  const eyeMat = new THREE.MeshStandardMaterial({
    color: eyeColor,
    emissive: eyeColor,
    emissiveIntensity: 0.9,
    roughness: 0.2,
  });

  // Legs (pivot at hip y = 0.24)
  const makeLeg = (xOffset: number) => {
    const legPivot = new THREE.Group();
    legPivot.position.set(xOffset, 0.24, 0);

    const upper = new THREE.Mesh(
      new THREE.BoxGeometry(0.14, 0.14, 0.14),
      suitMat,
    );
    upper.position.y = -0.07;
    upper.castShadow = true;
    legPivot.add(upper);

    const boot = new THREE.Mesh(
      new THREE.BoxGeometry(0.16, 0.11, 0.21),
      bootMat,
    );
    boot.position.set(0, -0.185, 0.03);
    boot.castShadow = true;
    legPivot.add(boot);

    return legPivot;
  };

  const leftLeg = makeLeg(-0.11);
  const rightLeg = makeLeg(0.11);
  bodyGroup.add(leftLeg, rightLeg);

  // Torso
  const torso = new THREE.Mesh(
    new THREE.BoxGeometry(0.38, 0.3, 0.28),
    suitMat,
  );
  torso.position.y = 0.39;
  torso.castShadow = true;
  torso.receiveShadow = true;
  bodyGroup.add(torso);

  // Belt / chest band
  const belt = new THREE.Mesh(
    new THREE.BoxGeometry(0.4, 0.06, 0.3),
    trimMat,
  );
  belt.position.y = 0.3;
  belt.castShadow = true;
  bodyGroup.add(belt);

  // Backpack
  const pack = new THREE.Mesh(
    new THREE.BoxGeometry(0.28, 0.24, 0.12),
    bootMat,
  );
  pack.position.set(0, 0.4, -0.18);
  pack.castShadow = true;
  bodyGroup.add(pack);

  const packLight = new THREE.Mesh(
    new THREE.BoxGeometry(0.14, 0.05, 0.03),
    eyeMat,
  );
  packLight.position.set(0, 0.46, -0.24);
  bodyGroup.add(packLight);

  // Arms (pivot at shoulder y = 0.5)
  const makeArm = (xOffset: number) => {
    const armPivot = new THREE.Group();
    armPivot.position.set(xOffset, 0.5, 0);
    const arm = new THREE.Mesh(
      new THREE.BoxGeometry(0.11, 0.23, 0.11),
      suitMat,
    );
    arm.position.y = -0.1;
    arm.castShadow = true;
    armPivot.add(arm);

    const glove = new THREE.Mesh(
      new THREE.BoxGeometry(0.12, 0.09, 0.12),
      trimMat,
    );
    glove.position.y = -0.22;
    glove.castShadow = true;
    armPivot.add(glove);
    return armPivot;
  };

  const leftArm = makeArm(-0.25);
  const rightArm = makeArm(0.25);
  bodyGroup.add(leftArm, rightArm);

  // Head
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 0.56, 0);
  bodyGroup.add(headGroup);

  const head = new THREE.Mesh(
    new THREE.BoxGeometry(0.42, 0.34, 0.36),
    suitMat,
  );
  head.position.y = 0.17;
  head.castShadow = true;
  head.receiveShadow = true;
  headGroup.add(head);

  const visor = new THREE.Mesh(
    new THREE.BoxGeometry(0.34, 0.18, 0.05),
    visorMat,
  );
  visor.position.set(0, 0.17, 0.17);
  headGroup.add(visor);

  const leftEye = new THREE.Mesh(
    new THREE.BoxGeometry(0.06, 0.07, 0.03),
    eyeMat,
  );
  leftEye.position.set(-0.08, 0.17, 0.195);
  const rightEye = new THREE.Mesh(
    new THREE.BoxGeometry(0.06, 0.07, 0.03),
    eyeMat,
  );
  rightEye.position.set(0.08, 0.17, 0.195);
  headGroup.add(leftEye, rightEye);

  if (isP1) {
    // Antenna for P1 (Biru)
    const stem = new THREE.Mesh(
      new THREE.CylinderGeometry(0.02, 0.025, 0.14, 8),
      bootMat,
    );
    stem.position.set(0, 0.4, 0);
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.05, 10, 10), eyeMat);
    tip.position.set(0, 0.48, 0);
    headGroup.add(stem, tip);
  } else {
    // Cute twin ear-fins for P2 (Oranye)
    const earGeo = new THREE.BoxGeometry(0.08, 0.12, 0.1);
    const earL = new THREE.Mesh(earGeo, trimMat);
    earL.position.set(-0.16, 0.37, 0);
    earL.rotation.z = 0.22;
    const earR = new THREE.Mesh(earGeo, trimMat);
    earR.position.set(0.16, 0.37, 0);
    earR.rotation.z = -0.22;
    headGroup.add(earL, earR);
  }

  // Active character halo ring at feet
  const haloMat = new THREE.MeshBasicMaterial({
    color: isP1 ? 0x38bdf8 : 0xfb923c,
    transparent: true,
    opacity: 0.85,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const halo = new THREE.Mesh(
    new THREE.RingGeometry(0.32, 0.4, 24),
    haloMat,
  );
  halo.rotation.x = -Math.PI / 2;
  halo.position.y = 0.025;
  root.add(halo);

  // Soft contact shadow disc
  const shadowMat = new THREE.MeshBasicMaterial({
    map: shadowTex,
    transparent: true,
    depthWrite: false,
    opacity: 0.7,
  });
  const shadowDisc = new THREE.Mesh(
    new THREE.PlaneGeometry(0.85, 0.85),
    shadowMat,
  );
  shadowDisc.rotation.x = -Math.PI / 2;
  shadowDisc.position.y = 0.018;
  root.add(shadowDisc);

  return {
    root,
    bodyGroup,
    headGroup,
    leftLeg,
    rightLeg,
    leftArm,
    rightArm,
    halo,
    shadowDisc,
  };
}

export function createCrateGroup(crateTex: THREE.Texture): THREE.Group {
  const group = new THREE.Group();

  const woodMat = new THREE.MeshStandardMaterial({
    map: crateTex,
    roughness: 0.82,
    metalness: 0.05,
  });
  const metalMat = new THREE.MeshStandardMaterial({
    color: 0x475569,
    roughness: 0.35,
    metalness: 0.65,
  });

  // Core crate cube (0.82 x 0.82 x 0.82) grounded at y=0
  const core = new THREE.Mesh(
    new THREE.BoxGeometry(0.82, 0.82, 0.82),
    woodMat,
  );
  core.position.y = 0.41;
  core.castShadow = true;
  core.receiveShadow = true;
  group.add(core);

  // Corner metal caps for multi-part silhouette & roughness contrast
  const capGeo = new THREE.BoxGeometry(0.14, 0.14, 0.14);
  const offsets = [-0.36, 0.36];
  for (const ox of offsets) {
    for (const oy of [0.07, 0.75]) {
      for (const oz of offsets) {
        const cap = new THREE.Mesh(capGeo, metalMat);
        cap.position.set(ox, oy, oz);
        cap.castShadow = true;
        group.add(cap);
      }
    }
  }

  return group;
}

export function createPortalGroup(
  playerId: PlayerId,
): { group: THREE.Group; ring: THREE.Mesh; core: THREE.Mesh; gem: THREE.Mesh } {
  const isP1 = playerId === 1;
  const accent = isP1 ? 0x2563eb : 0xea580c;
  const glow = isP1 ? 0x38bdf8 : 0xfb923c;

  const group = new THREE.Group();

  const stoneMat = new THREE.MeshStandardMaterial({
    color: 0x334155,
    roughness: 0.7,
    metalness: 0.2,
  });
  const trimMat = new THREE.MeshStandardMaterial({
    color: accent,
    roughness: 0.3,
    metalness: 0.4,
  });
  const glowMat = new THREE.MeshStandardMaterial({
    color: glow,
    emissive: glow,
    emissiveIntensity: 0.9,
    roughness: 0.2,
    transparent: true,
    opacity: 0.82,
    side: THREE.DoubleSide,
  });

  // Base pad
  const pad = new THREE.Mesh(
    new THREE.CylinderGeometry(0.42, 0.46, 0.08, 20),
    stoneMat,
  );
  pad.position.y = 0.04;
  pad.receiveShadow = true;
  group.add(pad);

  // Glowing ring on pad
  const ring = new THREE.Mesh(
    new THREE.TorusGeometry(0.35, 0.035, 8, 24),
    trimMat,
  );
  ring.rotation.x = Math.PI / 2;
  ring.position.y = 0.09;
  group.add(ring);

  // Twin arch pillars
  const pillarGeo = new THREE.BoxGeometry(0.1, 0.85, 0.12);
  const pLeft = new THREE.Mesh(pillarGeo, stoneMat);
  pLeft.position.set(-0.34, 0.44, 0);
  pLeft.castShadow = true;
  const pRight = new THREE.Mesh(pillarGeo, stoneMat);
  pRight.position.set(0.34, 0.44, 0);
  pRight.castShadow = true;

  const lintel = new THREE.Mesh(
    new THREE.BoxGeometry(0.84, 0.12, 0.16),
    trimMat,
  );
  lintel.position.set(0, 0.9, 0);
  lintel.castShadow = true;
  group.add(pLeft, pRight, lintel);

  // Shimmering portal curtain inside arch
  const core = new THREE.Mesh(new THREE.PlaneGeometry(0.56, 0.74), glowMat);
  core.position.set(0, 0.47, 0);
  group.add(core);

  // Floating diamond indicator above arch
  const gem = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.12, 0),
    new THREE.MeshStandardMaterial({
      color: glow,
      emissive: glow,
      emissiveIntensity: 1.1,
      roughness: 0.15,
      metalness: 0.3,
    }),
  );
  gem.position.set(0, 1.22, 0);
  group.add(gem);

  return { group, ring, core, gem };
}

export function createFragileTexture(
  isSnow: boolean,
  isNight: boolean,
  maxAnisotropy: number,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;

  const base = isSnow ? '#9abbd6' : isNight ? '#475569' : '#f1d3a8';
  const rim = isSnow ? '#3b82f6' : isNight ? '#38bdf8' : '#d97706';
  const crack = isSnow ? '#1e3a5f' : isNight ? '#0f172a' : '#78350f';

  ctx.fillStyle = base;
  ctx.fillRect(0, 0, 128, 128);

  // Dashed caution border
  ctx.strokeStyle = rim;
  ctx.lineWidth = 8;
  ctx.setLineDash([14, 10]);
  ctx.strokeRect(8, 8, 112, 112);
  ctx.setLineDash([]);

  // Crisp crack network across tile face
  ctx.strokeStyle = crack;
  ctx.lineWidth = 3.2;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(18, 22);
  ctx.lineTo(48, 52);
  ctx.lineTo(42, 74);
  ctx.lineTo(66, 68);
  ctx.lineTo(106, 104);
  ctx.moveTo(48, 52);
  ctx.lineTo(84, 34);
  ctx.lineTo(108, 18);
  ctx.moveTo(42, 74);
  ctx.lineTo(22, 108);
  ctx.moveTo(66, 68);
  ctx.lineTo(88, 72);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

export function createTeleporterGroup(colorHex: string): {
  group: THREE.Group;
  core: THREE.Mesh;
  ringA: THREE.Mesh;
  ringB: THREE.Mesh;
} {
  const group = new THREE.Group();
  const color = new THREE.Color(colorHex);

  const baseMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    roughness: 0.45,
    metalness: 0.55,
  });
  const base = new THREE.Mesh(
    new THREE.CylinderGeometry(0.42, 0.46, 0.08, 16),
    baseMat,
  );
  base.position.y = 0.04;
  base.receiveShadow = true;
  base.castShadow = true;
  group.add(base);

  const rimMat = new THREE.MeshStandardMaterial({
    color,
    emissive: color,
    emissiveIntensity: 0.75,
    roughness: 0.25,
    metalness: 0.35,
  });
  const rim = new THREE.Mesh(
    new THREE.TorusGeometry(0.36, 0.035, 8, 20),
    rimMat,
  );
  rim.rotation.x = Math.PI / 2;
  rim.position.y = 0.085;
  group.add(rim);

  const coreMat = new THREE.MeshStandardMaterial({
    color,
    emissive: color,
    emissiveIntensity: 1.2,
    roughness: 0.15,
    transparent: true,
    opacity: 0.82,
  });
  const core = new THREE.Mesh(
    new THREE.CylinderGeometry(0.32, 0.32, 0.025, 18),
    coreMat,
  );
  core.position.y = 0.08;
  group.add(core);

  const ringMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    emissive: color,
    emissiveIntensity: 1.15,
    roughness: 0.2,
    transparent: true,
    opacity: 0.78,
  });
  const ringA = new THREE.Mesh(
    new THREE.TorusGeometry(0.28, 0.018, 6, 18),
    ringMat,
  );
  ringA.rotation.x = Math.PI / 2;
  ringA.position.y = 0.26;
  group.add(ringA);

  const ringB = new THREE.Mesh(
    new THREE.TorusGeometry(0.2, 0.016, 6, 16),
    ringMat,
  );
  ringB.rotation.x = Math.PI / 2;
  ringB.position.y = 0.44;
  group.add(ringB);

  return { group, core, ringA, ringB };
}

export function createCheckpointGroup(): {
  group: THREE.Group;
  ring: THREE.Mesh;
  flag: THREE.Mesh;
  orb: THREE.Mesh;
} {
  const group = new THREE.Group();

  const padMat = new THREE.MeshStandardMaterial({
    color: 0x334155,
    roughness: 0.55,
    metalness: 0.35,
  });
  const pad = new THREE.Mesh(
    new THREE.CylinderGeometry(0.4, 0.44, 0.06, 16),
    padMat,
  );
  pad.position.y = 0.03;
  pad.receiveShadow = true;
  group.add(pad);

  const ringMat = new THREE.MeshStandardMaterial({
    color: 0x94a3b8,
    emissive: 0x10b981,
    emissiveIntensity: 0.18,
    roughness: 0.3,
    metalness: 0.25,
  });
  const ring = new THREE.Mesh(
    new THREE.TorusGeometry(0.34, 0.03, 8, 20),
    ringMat,
  );
  ring.rotation.x = Math.PI / 2;
  ring.position.y = 0.065;
  group.add(ring);

  const poleMat = new THREE.MeshStandardMaterial({
    color: 0xe2e8f0,
    roughness: 0.35,
    metalness: 0.6,
  });
  const pole = new THREE.Mesh(
    new THREE.CylinderGeometry(0.028, 0.034, 1.05, 8),
    poleMat,
  );
  pole.position.set(-0.22, 0.55, -0.22);
  pole.castShadow = true;
  group.add(pole);

  const flagMat = new THREE.MeshStandardMaterial({
    color: 0x94a3b8,
    emissive: 0x10b981,
    emissiveIntensity: 0.12,
    roughness: 0.4,
    side: THREE.DoubleSide,
  });
  const flag = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.22, 0.028), flagMat);
  flag.position.set(-0.04, 0.52, -0.22);
  flag.castShadow = true;
  group.add(flag);

  const orbMat = new THREE.MeshStandardMaterial({
    color: 0xcbd5e1,
    emissive: 0x34d399,
    emissiveIntensity: 0.15,
    roughness: 0.2,
    metalness: 0.3,
  });
  const orb = new THREE.Mesh(new THREE.OctahedronGeometry(0.085, 0), orbMat);
  orb.position.set(-0.22, 1.14, -0.22);
  group.add(orb);

  return { group, ring, flag, orb };
}

export function createSpikeGroup(isCycle: boolean): {
  group: THREE.Group;
  cluster: THREE.Group;
  rimMat: THREE.MeshStandardMaterial;
} {
  const group = new THREE.Group();

  const baseMat = new THREE.MeshStandardMaterial({
    color: 0x334155,
    roughness: 0.55,
    metalness: 0.4,
  });
  const base = new THREE.Mesh(
    new THREE.BoxGeometry(0.76, 0.06, 0.76),
    baseMat,
  );
  base.position.y = 0.03;
  base.receiveShadow = true;
  group.add(base);

  const rimColor = isCycle ? 0xf59e0b : 0xef4444;
  const rimMat = new THREE.MeshStandardMaterial({
    color: rimColor,
    emissive: rimColor,
    emissiveIntensity: isCycle ? 0.25 : 0.45,
    roughness: 0.35,
    metalness: 0.25,
  });
  const rim = new THREE.Mesh(
    new THREE.BoxGeometry(0.82, 0.035, 0.82),
    rimMat,
  );
  rim.position.y = 0.018;
  group.add(rim);

  const cluster = new THREE.Group();
  const coneGeo = new THREE.ConeGeometry(0.115, 0.46, 6);
  const coneMat = new THREE.MeshStandardMaterial({
    color: 0xe2e8f0,
    emissive: isCycle ? 0x92400e : 0x991b1b,
    emissiveIntensity: 0.2,
    roughness: 0.25,
    metalness: 0.7,
  });
  const offsets: Array<[number, number]> = [
    [-0.19, -0.19],
    [0.19, -0.19],
    [-0.19, 0.19],
    [0.19, 0.19],
  ];
  for (const [ox, oz] of offsets) {
    const spike = new THREE.Mesh(coneGeo, coneMat);
    spike.position.set(ox, 0.24, oz);
    spike.castShadow = true;
    cluster.add(spike);
  }
  group.add(cluster);

  return { group, cluster, rimMat };
}

export function createMoverGroup(colorHex = '#14b8a6'): {
  group: THREE.Group;
  thruster: THREE.Mesh;
} {
  const group = new THREE.Group();
  const accent = new THREE.Color(colorHex);

  const deckMat = new THREE.MeshStandardMaterial({
    color: 0xf1f5f9,
    roughness: 0.48,
    metalness: 0.15,
  });
  const deck = new THREE.Mesh(
    new THREE.BoxGeometry(0.94, 0.16, 0.94),
    deckMat,
  );
  deck.position.y = -0.08;
  deck.castShadow = true;
  deck.receiveShadow = true;
  group.add(deck);

  const trimMat = new THREE.MeshStandardMaterial({
    color: accent,
    emissive: accent,
    emissiveIntensity: 0.35,
    roughness: 0.35,
    metalness: 0.35,
  });
  const trim = new THREE.Mesh(
    new THREE.BoxGeometry(0.98, 0.08, 0.98),
    trimMat,
  );
  trim.position.y = -0.18;
  group.add(trim);

  const thruster = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.14, 0),
    trimMat,
  );
  thruster.position.y = -0.32;
  group.add(thruster);

  return { group, thruster };
}

export function createBouncePadGroup(colorHex = '#22c55e'): {
  group: THREE.Group;
  cap: THREE.Mesh;
  ringMat: THREE.MeshStandardMaterial;
} {
  const group = new THREE.Group();
  const color = new THREE.Color(colorHex);

  const baseMat = new THREE.MeshStandardMaterial({
    color: 0x334155,
    roughness: 0.5,
    metalness: 0.45,
  });
  const base = new THREE.Mesh(
    new THREE.CylinderGeometry(0.4, 0.45, 0.07, 14),
    baseMat,
  );
  base.position.y = 0.035;
  base.receiveShadow = true;
  group.add(base);

  const ringMat = new THREE.MeshStandardMaterial({
    color,
    emissive: color,
    emissiveIntensity: 0.75,
    roughness: 0.25,
    metalness: 0.25,
  });
  const cap = new THREE.Mesh(
    new THREE.CylinderGeometry(0.32, 0.34, 0.08, 14),
    ringMat,
  );
  cap.position.y = 0.1;
  cap.castShadow = true;
  group.add(cap);

  const ring = new THREE.Mesh(
    new THREE.TorusGeometry(0.22, 0.028, 6, 16),
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0xffffff,
      emissiveIntensity: 0.6,
      roughness: 0.2,
    }),
  );
  ring.rotation.x = Math.PI / 2;
  ring.position.y = 0.145;
  group.add(ring);

  return { group, cap, ringMat };
}



