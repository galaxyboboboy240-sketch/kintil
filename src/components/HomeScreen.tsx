import {
  ArrowRight,
  BookOpen,
  ChevronDown,
  ChevronUp,
  Globe,
  Layers,
  Music,
  Play,
  User,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useState } from 'react';
import { LEVELS } from '../game/levels';

interface HomeScreenProps {
  completedLevels: number[];
  currentLevelIndex: number;
  muted: boolean;
  musicEnabled: boolean;
  customMusicName?: string | null;
  onToggleMute: () => void;
  onOpenMusic: () => void;
  onPlaySolo: (levelIndex: number) => void;
  onPlayCoop: (levelIndex: number) => void;
  onOpenOnline: () => void;
  onOpenLevels: () => void;
}

export function HomeScreen({
  completedLevels,
  currentLevelIndex,
  muted,
  musicEnabled,
  customMusicName,
  onToggleMute,
  onOpenMusic,
  onPlaySolo,
  onPlayCoop,
  onOpenOnline,
  onOpenLevels,
}: HomeScreenProps) {
  const [showGuide, setShowGuide] = useState(false);

  const nextUnfinishedIndex = LEVELS.findIndex(
    (_, idx) => !completedLevels.includes(idx),
  );
  const recommendedLevelIndex =
    completedLevels.length === 0
      ? currentLevelIndex
      : nextUnfinishedIndex !== -1
        ? nextUnfinishedIndex
        : 0;
  const recommendedLevel = LEVELS[recommendedLevelIndex] ?? LEVELS[0];
  const hasProgress = completedLevels.length > 0;

  return (
    <div className="fixed inset-0 z-20 flex flex-col justify-between overflow-y-auto bg-slate-950/25 p-4 backdrop-blur-[2px] sm:p-6">
      {/* Top-right discreet audio controls */}
      <div className="flex w-full items-center justify-end">
        <div className="flex items-center gap-1 rounded-xl border border-slate-900/10 bg-white/95 p-1 shadow-sm">
          <button
            type="button"
            onClick={onOpenMusic}
            className={`flex min-h-[40px] items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${
              musicEnabled && !muted
                ? 'text-emerald-700 hover:bg-slate-100'
                : 'text-slate-500 hover:bg-slate-100'
            }`}
            aria-label="Pengaturan & upload musik latar"
          >
            <Music className="h-3.5 w-3.5" />
            <span className="max-w-[140px] truncate">
              {!musicEnabled
                ? 'Musik Mati'
                : customMusicName
                  ? customMusicName
                  : 'Pilih / Upload Musik'}
            </span>
          </button>
          <button
            type="button"
            onClick={onToggleMute}
            className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg p-2 text-slate-700 transition-colors hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
            aria-label={muted ? 'Nyalakan suara' : 'Matikan suara'}
            title={muted ? 'Nyalakan suara' : 'Matikan suara'}
          >
            {muted ? (
              <VolumeX className="h-4 w-4" />
            ) : (
              <Volume2 className="h-4 w-4" />
            )}
          </button>
        </div>
      </div>

      {/* Center Home Card */}
      <div className="my-auto flex w-full items-center justify-center py-4">
        <main className="w-full max-w-xl rounded-2xl border border-slate-900/10 bg-white/95 p-6 shadow-2xl sm:p-8">
          {/* Quiet unboxed metadata line */}
          <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-500">
            <span>Puzzle Co-op 3D</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono-num">
              {completedLevels.length}/{LEVELS.length} Level Selesai
            </span>
            <span aria-hidden="true">·</span>
            <span>Solo, 2P Lokal & Online</span>
          </div>

          <h1 className="font-display mt-2 text-3xl font-extrabold tracking-tight text-slate-900 text-balance sm:text-4xl">
            Pepelo Mini
          </h1>
          <p className="mt-2 max-w-lg text-sm leading-relaxed text-slate-600">
            Gerakkan Karakter Biru dan Oranye bekerja sama menekan tombol,
            mendorong kotak, menaiki lift, dan masuk portal secara bersamaan.
          </p>

          {/* Dominant Primary Action: Solo / Continue */}
          <div className="mt-6">
            <button
              type="button"
              onClick={() => onPlaySolo(recommendedLevelIndex)}
              className="flex min-h-[52px] w-full items-center justify-between gap-4 rounded-xl bg-slate-900 px-5 py-3.5 text-left text-white transition-colors hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
            >
              <div className="flex items-center gap-3.5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white/15">
                  <Play className="h-4 w-4 fill-current" />
                </span>
                <div>
                  <span className="block text-sm font-bold leading-tight whitespace-nowrap">
                    {hasProgress
                      ? `Lanjutkan Solo · Level ${recommendedLevel.id}`
                      : 'Mulai Main Solo'}
                  </span>
                  <span className="mt-0.5 block text-xs text-slate-300">
                    {recommendedLevel.title} · Tukar Biru & Oranye bergantian
                  </span>
                </div>
              </div>
              <ArrowRight className="h-4 w-4 shrink-0 text-slate-300" />
            </button>
          </div>

          {/* Secondary Play Modes */}
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => onPlayCoop(recommendedLevelIndex)}
              className="flex min-h-[52px] items-start gap-3 rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3 text-left transition-colors hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
            >
              <Users className="mt-0.5 h-4 w-4 shrink-0 text-orange-600" />
              <div>
                <span className="block text-xs font-bold text-slate-900 whitespace-nowrap">
                  2 Pemain Lokal
                </span>
                <span className="mt-0.5 block text-xs text-slate-500">
                  Satu keyboard (WASD + Panah) atau 2 stik layar
                </span>
              </div>
            </button>

            <button
              type="button"
              onClick={onOpenOnline}
              className="flex min-h-[52px] items-start gap-3 rounded-xl border border-blue-200 bg-blue-50/60 px-4 py-3 text-left transition-colors hover:bg-blue-100/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
            >
              <Globe className="mt-0.5 h-4 w-4 shrink-0 text-blue-700" />
              <div>
                <span className="block text-xs font-bold text-blue-950 whitespace-nowrap">
                  Multiplayer Online
                </span>
                <span className="mt-0.5 block text-xs text-blue-800/80">
                  Buat room atau gabung pakai kode 5 huruf
                </span>
              </div>
            </button>
          </div>

          {/* Utility Row: Level Select & How to Play */}
          <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-4">
            <button
              type="button"
              onClick={onOpenLevels}
              className="flex min-h-[40px] items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-800 whitespace-nowrap shrink-0 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
            >
              <Layers className="h-3.5 w-3.5 text-slate-600" />
              <span>Pilih Level ({LEVELS.length} Misi)</span>
            </button>

            <button
              type="button"
              onClick={() => setShowGuide((v) => !v)}
              aria-expanded={showGuide}
              className="flex min-h-[40px] items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold text-slate-600 whitespace-nowrap shrink-0 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
            >
              <BookOpen className="h-3.5 w-3.5" />
              <span>Cara Main & Kontrol</span>
              {showGuide ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>
          </div>

          {/* Expandable Controls & Mechanics Guide */}
          {showGuide && (
            <div className="mt-4 space-y-3 border-t border-slate-100 pt-4 text-xs text-slate-600">
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <p className="flex items-center gap-1.5 font-semibold text-slate-900">
                    <User className="h-3.5 w-3.5 text-blue-600" />
                    <span>Kontrol Keyboard & Layar</span>
                  </p>
                  <ul className="mt-1.5 space-y-1 leading-relaxed">
                    <li>
                      <strong className="font-mono-num text-slate-800">
                        WASD / Panah
                      </strong>{' '}
                      · Gerak (Solo / P1 & P2 di 2P)
                    </li>
                    <li>
                      <strong className="font-mono-num text-slate-800">
                        Space / Enter
                      </strong>{' '}
                      · Lompat (atau tombol lompat di layar)
                    </li>
                    <li>
                      <strong className="font-mono-num text-slate-800">
                        Tab / Q
                      </strong>{' '}
                      · Tukar Biru & Oranye (mode Solo)
                    </li>
                    <li>
                      <strong className="font-mono-num text-slate-800">
                        V / R
                      </strong>{' '}
                      · Ganti sudut kamera / Ulang level
                    </li>
                  </ul>
                </div>

                <div>
                  <p className="font-semibold text-slate-900">
                    Mekanik Puzzle Co-op
                  </p>
                  <ul className="mt-1.5 space-y-1 leading-relaxed">
                    <li>
                      <strong className="text-slate-800">Tombol</strong> · Ada
                      yang perlu ditahan, dikunci permanen, dan berbatas waktu.
                    </li>
                    <li>
                      <strong className="text-slate-800">Naik Kepala</strong> ·
                      Lompat ke atas kepala teman untuk meraih tebing tinggi.
                    </li>
                    <li>
                      <strong className="text-slate-800">Lantai Rapuh</strong> ·
                      Terus bergerak sebelum retak dan runtuh sementara.
                    </li>
                    <li>
                      <strong className="text-slate-800">Kotak & Warp</strong> ·
                      Dorong kotak ke tombol, atau masuk portal pindah tempat.
                    </li>
                  </ul>
                </div>
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Subtle bottom spacer for balanced vertical centering */}
      <div className="h-4 shrink-0" aria-hidden="true" />
    </div>
  );
}
