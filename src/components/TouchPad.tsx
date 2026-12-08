import { ArrowUp, Repeat } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { PlayerId } from '../game/types';

interface AnalogStickProps {
  playerId: PlayerId;
  label?: string;
  size?: number;
  onMove: (playerId: PlayerId, dx: number, dz: number) => void;
}

export function AnalogStick({
  playerId,
  label,
  size = 116,
  onMove,
}: AnalogStickProps) {
  const baseRef = useRef<HTMLDivElement | null>(null);
  const knobRef = useRef<HTMLDivElement | null>(null);
  const activePointerId = useRef<number | null>(null);
  const [active, setActive] = useState(false);

  const maxRadius = size * 0.36;
  const knobSize = Math.max(32, Math.round(size * 0.41));
  const ringSize = Math.max(26, Math.round(size * 0.34));
  const isP1 = playerId === 1;
  const ringBorder = isP1 ? 'border-blue-500/40' : 'border-orange-500/40';
  const knobColor = isP1
    ? 'bg-blue-600 shadow-blue-600/30'
    : 'bg-orange-600 shadow-orange-600/30';

  const applyKnobTransform = (x: number, y: number) => {
    const el = knobRef.current;
    if (!el) return;
    el.style.transform = `translate3d(${x}px, ${y}px, 0)`;
  };

  const updateFromClient = (clientX: number, clientY: number) => {
    const el = baseRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;

    let dx = clientX - cx;
    let dy = clientY - cy;
    const dist = Math.hypot(dx, dy);

    if (dist > maxRadius) {
      dx = (dx / dist) * maxRadius;
      dy = (dy / dist) * maxRadius;
    }

    applyKnobTransform(dx, dy);

    const normX = dx / maxRadius;
    const normZ = dy / maxRadius;
    const mag = Math.hypot(normX, normZ);
    if (mag < 0.12) {
      onMove(playerId, 0, 0);
    } else {
      onMove(playerId, normX, normZ);
    }
  };

  const resetStick = () => {
    activePointerId.current = null;
    setActive(false);
    applyKnobTransform(0, 0);
    onMove(playerId, 0, 0);
  };

  useEffect(() => {
    const el = baseRef.current;
    const pid = activePointerId.current;
    if (el && pid !== null && el.hasPointerCapture(pid)) {
      el.releasePointerCapture(pid);
    }
    activePointerId.current = null;
    setActive(false);
    applyKnobTransform(0, 0);
  }, [playerId]);

  return (
    <div className="pointer-events-auto flex flex-col items-center gap-1">
      <div
        ref={baseRef}
        role="slider"
        aria-label={label ? `Analog ${label}` : `Analog Pemain ${playerId}`}
        aria-valuetext={active ? 'Aktif' : 'Netral'}
        onPointerDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
          activePointerId.current = e.pointerId;
          e.currentTarget.setPointerCapture(e.pointerId);
          setActive(true);
          updateFromClient(e.clientX, e.clientY);
        }}
        onPointerMove={(e) => {
          if (activePointerId.current !== e.pointerId) return;
          e.stopPropagation();
          updateFromClient(e.clientX, e.clientY);
        }}
        onPointerUp={(e) => {
          if (activePointerId.current !== e.pointerId) return;
          e.stopPropagation();
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
          resetStick();
        }}
        onPointerCancel={(e) => {
          if (activePointerId.current !== e.pointerId) return;
          resetStick();
        }}
        style={{ width: size, height: size }}
        className={`relative flex touch-none items-center justify-center rounded-full border-2 ${ringBorder} bg-white/90 shadow-lg select-none`}
      >
        {/* Subtle directional guide notches */}
        <span className="pointer-events-none absolute top-1.5 h-1.5 w-1.5 rounded-full bg-slate-300" />
        <span className="pointer-events-none absolute bottom-1.5 h-1.5 w-1.5 rounded-full bg-slate-300" />
        <span className="pointer-events-none absolute left-1.5 h-1.5 w-1.5 rounded-full bg-slate-300" />
        <span className="pointer-events-none absolute right-1.5 h-1.5 w-1.5 rounded-full bg-slate-300" />

        {/* Inner deadzone ring */}
        <div
          style={{ width: ringSize, height: ringSize }}
          className="pointer-events-none rounded-full border border-slate-200/90"
        />

        {/* Draggable Thumb Knob (GPU-composited via direct DOM transform) */}
        <div
          ref={knobRef}
          style={{
            width: knobSize,
            height: knobSize,
            transform: 'translate3d(0px, 0px, 0)',
            transition: active
              ? 'none'
              : 'transform 140ms cubic-bezier(0.16, 1, 0.3, 1)',
          }}
          className={`pointer-events-none absolute flex items-center justify-center rounded-full shadow-md will-change-transform ${knobColor}`}
        >
          <div
            style={{
              width: Math.round(knobSize * 0.42),
              height: Math.round(knobSize * 0.42),
            }}
            className="rounded-full bg-white/25"
          />
        </div>
      </div>

      {label && (
        <span className="rounded-md bg-white/90 px-2 py-0.5 text-[10px] font-semibold text-slate-700 shadow-xs sm:text-[11px]">
          {label}
        </span>
      )}
    </div>
  );
}

interface ActionButtonsProps {
  playerId: PlayerId;
  label?: string;
  showSwap?: boolean;
  compact?: boolean;
  onJump: (playerId: PlayerId) => void;
  onSwap?: () => void;
}

export function ActionButtons({
  playerId,
  label,
  showSwap = false,
  compact = false,
  onJump,
  onSwap,
}: ActionButtonsProps) {
  const isP1 = playerId === 1;
  const jumpStyle = isP1
    ? 'bg-blue-600 hover:bg-blue-700 active:scale-95 text-white border-blue-700/30'
    : 'bg-orange-600 hover:bg-orange-700 active:scale-95 text-white border-orange-700/30';

  const jumpSizeClass = compact
    ? 'h-14 w-14'
    : 'h-16 w-16 sm:h-20 sm:w-20';

  return (
    <div className="pointer-events-auto flex items-end gap-2 sm:gap-3">
      {showSwap && onSwap && (
        <button
          type="button"
          onPointerDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onSwap();
          }}
          className="flex h-12 w-12 touch-none flex-col items-center justify-center gap-0.5 rounded-full border border-slate-900/10 bg-white/95 text-slate-800 shadow-lg transition-transform select-none active:scale-95 sm:h-14 sm:w-14"
          title="Ganti Karakter (Tab)"
        >
          <Repeat className="h-4 w-4" />
          <span className="text-[10px] font-bold">Ganti</span>
        </button>
      )}

      <div className="flex flex-col items-center gap-1">
        <button
          type="button"
          aria-label={label ? `Lompat ${label}` : `Lompat Pemain ${playerId}`}
          onPointerDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onJump(playerId);
          }}
          className={`flex ${jumpSizeClass} touch-none flex-col items-center justify-center gap-0.5 rounded-full border-2 shadow-lg transition-transform select-none ${jumpStyle}`}
        >
          <ArrowUp className={compact ? 'h-5 w-5 stroke-[2.5]' : 'h-5 w-5 stroke-[2.5] sm:h-6 sm:w-6'} />
          <span className={compact ? 'text-[10px] font-bold' : 'text-[11px] font-bold tracking-wide sm:text-xs'}>
            Lompat
          </span>
        </button>
        {label && (
          <span className="rounded-md bg-white/90 px-2 py-0.5 text-[10px] font-semibold text-slate-700 shadow-xs sm:text-[11px]">
            {label}
          </span>
        )}
      </div>
    </div>
  );
}
