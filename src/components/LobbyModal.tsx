import {
  Check,
  Copy,
  DoorOpen,
  Globe,
  Lock,
  Play,
  RefreshCw,
  Send,
  Share2,
  Users,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { LEVELS } from '../game/levels';
import type { PlayerId } from '../game/types';
import type {
  RoomChatMessage,
  RoomSnapshot,
  RoomSummary,
} from '../multiplayer/protocol';
import type { ConnectionState, TransportKind } from '../multiplayer/socket';

interface LobbyModalProps {
  connected: boolean;
  connectionState: ConnectionState;
  transport: TransportKind;
  onReconnect: () => void;
  clientId: string;
  playerName: string;
  onChangeName: (name: string) => void;
  rooms: RoomSummary[];
  currentRoom: RoomSnapshot | null;
  chatMessages: RoomChatMessage[];
  errorText: string | null;
  onClearError: () => void;
  onCreateRoom: (roomName: string, levelIndex: number, isPublic: boolean) => void;
  onJoinRoom: (code: string) => void;
  onLeaveRoom: () => void;
  onChooseSlot: (slot: PlayerId) => void;
  onToggleReady: (ready: boolean) => void;
  onSetLevel: (levelIndex: number) => void;
  onStartGame: () => void;
  onSendChat: (text: string) => void;
  onClose: () => void;
}

export function LobbyModal({
  connected,
  connectionState,
  transport,
  onReconnect,
  clientId,
  playerName,
  onChangeName,
  rooms,
  currentRoom,
  chatMessages,
  errorText,
  onClearError,
  onCreateRoom,
  onJoinRoom,
  onLeaveRoom,
  onChooseSlot,
  onToggleReady,
  onSetLevel,
  onStartGame,
  onSendChat,
  onClose,
}: LobbyModalProps) {
  const [roomNameInput, setRoomNameInput] = useState('');
  const [selectedLevel, setSelectedLevel] = useState(0);
  const [isPublic, setIsPublic] = useState(true);
  const [joinCodeInput, setJoinCodeInput] = useState('');
  const [joining, setJoining] = useState(false);
  const [chatInput, setChatInput] = useState('');
  const [copied, setCopied] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  useEffect(() => {
    if (currentRoom || errorText) {
      setJoining(false);
    }
  }, [currentRoom, errorText]);

  const normalizeCodeInput = (raw: string): string => {
    const trimmed = raw.trim();
    const urlMatch = trimmed.match(/[?&]room=([A-Za-z0-9]{4,8})/i);
    if (urlMatch) return urlMatch[1].toUpperCase().slice(0, 6);
    return trimmed.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  };

  const handleSubmitJoin = (raw: string) => {
    const clean = normalizeCodeInput(raw);
    if (!connected || joining || clean.length < 4) return;
    onClearError();
    setJoinCodeInput(clean);
    setJoining(true);
    onJoinRoom(clean);
  };

  const me = currentRoom?.members.find((m) => m.clientId === clientId);
  const isHost = currentRoom?.hostId === clientId;

  const handleCopyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleShareLink = async (code: string) => {
    const shareUrl = `${window.location.origin}${window.location.pathname}?room=${code}`;
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'Pepelo Mini — Co-op Puzzle 3D',
          text: `Ayo main bareng! Gabung ke room ${code}:`,
          url: shareUrl,
        });
        return;
      } catch {
        // user cancelled or share unavailable — fall through to clipboard
      }
    }
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleChatSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = chatInput.trim();
    if (!trimmed) return;
    onSendChat(trimmed);
    setChatInput('');
  };

  return (
    <div className="fixed inset-0 z-30 flex items-center justify-center bg-slate-950/55 p-4">
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-900/10 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
          <div>
            <h2 className="font-display text-xl font-bold text-slate-900">
              {currentRoom ? currentRoom.name : 'Lobby Multiplayer Online'}
            </h2>
            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <span
                className={
                  connected
                    ? 'font-medium text-emerald-700'
                    : connectionState === 'failed'
                      ? 'font-medium text-red-700'
                      : 'font-medium text-amber-700'
                }
              >
                {connected
                  ? transport === 'relay'
                    ? 'Terhubung (Cloud Relay · 4G/5G Ready)'
                    : 'Terhubung ke server'
                  : connectionState === 'failed'
                    ? 'Server tidak terjangkau'
                    : connectionState === 'reconnecting'
                      ? 'Menyambung ulang...'
                      : 'Menghubungkan ke server...'}
              </span>
              {!connected && (
                <button
                  type="button"
                  onClick={onReconnect}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                >
                  <RefreshCw className="h-3 w-3" />
                  <span>Coba Ulang</span>
                </button>
              )}
              {currentRoom && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    Kode:{' '}
                    <strong className="font-mono-num text-slate-900">
                      {currentRoom.code}
                    </strong>
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{currentRoom.members.length}/2 Pemain</span>
                </>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900"
          >
            <X className="h-4 w-4" />
            <span>Tutup</span>
          </button>
        </div>

        {/* Connection failed notice (e.g. poor 4G/5G or static host without backend) */}
        {!connected && connectionState === 'failed' && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-200 bg-amber-50 px-6 py-2.5 text-xs text-amber-900">
            <span>
              Gagal terhubung ke server WebSocket. Pastikan sinyal 4G/5G stabil,
              atau jika dibuka di Netlify, atur{' '}
              <code className="rounded bg-amber-100 px-1 py-0.5 font-mono text-[11px]">
                VITE_WS_URL
              </code>{' '}
              ke server Node.js (Cloud Run / Render / Railway).
            </span>
          </div>
        )}

        {/* Error notice */}
        {errorText && (
          <div className="flex items-center justify-between border-b border-red-200 bg-red-50 px-6 py-2.5 text-xs font-medium text-red-800">
            <span>{errorText}</span>
            <button
              type="button"
              onClick={onClearError}
              className="rounded px-2 py-0.5 hover:bg-red-100"
            >
              Oke
            </button>
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6">
          {!currentRoom ? (
            <div className="space-y-6">
              {/* Nickname */}
              <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <label
                    htmlFor="lobby-nickname"
                    className="text-xs font-semibold text-slate-700"
                  >
                    Nama Pemain Kamu
                  </label>
                  <p className="text-xs text-slate-500">
                    Nama ini akan terlihat oleh partner co-op di room.
                  </p>
                </div>
                <input
                  id="lobby-nickname"
                  type="text"
                  maxLength={18}
                  value={playerName}
                  onChange={(e) => onChangeName(e.target.value)}
                  placeholder="Contoh: Budi"
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-medium text-slate-900 outline-none focus:border-blue-500 focus:bg-white sm:w-56"
                />
              </div>

              <div className="grid gap-6 md:grid-cols-2">
                {/* Left: Create Room & Join by Code */}
                <div className="space-y-5">
                  <div className="rounded-xl border border-slate-200 p-4">
                    <h3 className="font-display text-base font-bold text-slate-900">
                      Buat Room Baru
                    </h3>
                    <div className="mt-3 space-y-3">
                      <div>
                        <label className="block text-xs font-medium text-slate-600">
                          Nama Room
                        </label>
                        <input
                          type="text"
                          maxLength={28}
                          value={roomNameInput}
                          onChange={(e) => setRoomNameInput(e.target.value)}
                          placeholder={`Room ${playerName || 'Kamu'}`}
                          className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 outline-none focus:border-blue-500"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-slate-600">
                          Level Awal
                        </label>
                        <select
                          value={selectedLevel}
                          onChange={(e) =>
                            setSelectedLevel(Number(e.target.value))
                          }
                          className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-blue-500"
                        >
                          {LEVELS.map((lv, idx) => (
                            <option key={lv.id} value={idx}>
                              Level {lv.id} · {lv.title}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setIsPublic(true)}
                          className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors ${
                            isPublic
                              ? 'border-blue-600 bg-blue-50 text-blue-700'
                              : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                          }`}
                        >
                          <Globe className="h-3.5 w-3.5" />
                          <span>Publik</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setIsPublic(false)}
                          className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors ${
                            !isPublic
                              ? 'border-slate-900 bg-slate-100 text-slate-900'
                              : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                          }`}
                        >
                          <Lock className="h-3.5 w-3.5" />
                          <span>Privat (Kode)</span>
                        </button>
                      </div>

                      <button
                        type="button"
                        disabled={!connected}
                        onClick={() =>
                          onCreateRoom(
                            roomNameInput.trim() ||
                              `Room ${playerName.trim() || 'Co-op'}`,
                            selectedLevel,
                            isPublic,
                          )
                        }
                        className="w-full rounded-lg bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-slate-800 disabled:opacity-50"
                      >
                        Buat Room
                      </button>
                    </div>
                  </div>

                  {/* Join by Code */}
                  <div className="rounded-xl border border-slate-200 p-4">
                    <h3 className="font-display text-base font-bold text-slate-900">
                      Gabung Pakai Kode
                    </h3>
                    <div className="mt-2.5 flex gap-2">
                      <input
                        type="text"
                        autoCapitalize="characters"
                        autoCorrect="off"
                        spellCheck={false}
                        value={joinCodeInput}
                        onChange={(e) =>
                          setJoinCodeInput(normalizeCodeInput(e.target.value))
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleSubmitJoin(joinCodeInput);
                          }
                        }}
                        placeholder="Kode 5 huruf atau tempel link"
                        className="font-mono-num flex-1 rounded-lg border border-slate-200 px-3 py-2 text-sm uppercase text-slate-900 outline-none focus:border-blue-500"
                      />
                      <button
                        type="button"
                        disabled={
                          !connected ||
                          joining ||
                          normalizeCodeInput(joinCodeInput).length < 4
                        }
                        onClick={() => handleSubmitJoin(joinCodeInput)}
                        className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-50"
                      >
                        {joining ? 'Mencari...' : 'Gabung'}
                      </button>
                    </div>
                  </div>
                </div>

                {/* Right: Public Rooms List */}
                <div className="flex flex-col rounded-xl border border-slate-200 p-4">
                  <div className="flex items-center justify-between">
                    <h3 className="font-display text-base font-bold text-slate-900">
                      Room Tersedia
                    </h3>
                    <span className="font-mono-num text-xs text-slate-500">
                      {rooms.length} room
                    </span>
                  </div>

                  <div className="mt-3 flex-1 space-y-2.5 overflow-y-auto">
                    {rooms.length === 0 ? (
                      <div className="flex h-48 flex-col items-center justify-center rounded-lg border border-dashed border-slate-200 p-4 text-center">
                        <Users className="h-6 w-6 text-slate-400" />
                        <p className="mt-2 text-xs font-medium text-slate-600">
                          Belum ada room publik aktif.
                        </p>
                        <p className="mt-0.5 text-xs text-slate-400">
                          Buat room baru atau gabung pakai kode/link undangan
                          untuk bermain berdua.
                        </p>
                      </div>
                    ) : (
                      rooms.map((rm) => {
                        const isFull = rm.playerCount >= rm.maxPlayers;
                        return (
                          <div
                            key={rm.code}
                            className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50/70 px-3.5 py-2.5"
                          >
                            <div className="min-w-0">
                              <p className="truncate text-sm font-semibold text-slate-900">
                                {rm.name}
                              </p>
                              <p className="mt-0.5 text-xs text-slate-500">
                                Host: {rm.hostName} · Level {rm.levelIndex + 1}{' '}
                                ·{' '}
                                <span className="font-mono-num">
                                  {rm.playerCount}/{rm.maxPlayers}
                                </span>
                              </p>
                            </div>
                            <button
                              type="button"
                              disabled={!connected || isFull}
                              onClick={() => onJoinRoom(rm.code)}
                              className="shrink-0 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-slate-800 disabled:bg-slate-300"
                            >
                              {isFull ? 'Penuh' : 'Gabung'}
                            </button>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              </div>
            </div>
          ) : (
            /* Inside Room Waiting View */
            <div className="space-y-5">
              {/* Room Code Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
                <div className="text-xs text-slate-600">
                  Bagikan kode room ke temanmu:{' '}
                  <strong className="font-mono-num text-sm text-slate-900">
                    {currentRoom.code}
                  </strong>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleShareLink(currentRoom.code)}
                    className="flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
                  >
                    {copiedLink ? (
                      <>
                        <Check className="h-3.5 w-3.5" />
                        <span>Link Tersalin</span>
                      </>
                    ) : (
                      <>
                        <Share2 className="h-3.5 w-3.5" />
                        <span>Bagikan Link</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCopyCode(currentRoom.code)}
                    className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    {copied ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-600" />
                        <span>Tersalin</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        <span>Salin Kode</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={onLeaveRoom}
                    className="flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-50"
                  >
                    <DoorOpen className="h-3.5 w-3.5" />
                    <span>Keluar Room</span>
                  </button>
                </div>
              </div>

              {/* Character Slots */}
              <div className="grid gap-4 sm:grid-cols-2">
                {([1, 2] as PlayerId[]).map((slot) => {
                  const occupant = currentRoom.members.find(
                    (m) => m.slot === slot,
                  );
                  const isBiru = slot === 1;
                  const isMine = occupant?.clientId === clientId;

                  return (
                    <div
                      key={slot}
                      className={`rounded-xl border p-4 ${
                        isBiru
                          ? 'border-blue-200 bg-blue-50/40'
                          : 'border-orange-200 bg-orange-50/40'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span
                          className={`text-xs font-bold ${
                            isBiru ? 'text-blue-700' : 'text-orange-700'
                          }`}
                        >
                          {isBiru ? 'Karakter Biru (P1)' : 'Karakter Oranye (P2)'}
                        </span>
                        {occupant && (
                          <span
                            className={`text-xs font-semibold ${
                              occupant.ready
                                ? 'text-emerald-700'
                                : 'text-slate-500'
                            }`}
                          >
                            {occupant.ready ? 'Siap' : 'Menunggu'}
                          </span>
                        )}
                      </div>

                      {occupant ? (
                        <div className="mt-3">
                          <p className="text-base font-bold text-slate-900">
                            {occupant.name}{' '}
                            {isMine && (
                              <span className="text-xs font-medium text-slate-500">
                                (Kamu)
                              </span>
                            )}
                          </p>
                          <p className="mt-0.5 text-xs text-slate-500">
                            {occupant.clientId === currentRoom.hostId
                              ? 'Host Room'
                              : 'Partner Co-op'}
                          </p>
                        </div>
                      ) : (
                        <div className="mt-3 flex items-center justify-between">
                          <span className="text-xs text-slate-500">
                            Slot kosong · Menunggu pemain
                          </span>
                          {currentRoom.phase === 'waiting' && (
                            <button
                              type="button"
                              onClick={() => onChooseSlot(slot)}
                              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                            >
                              Pindah ke sini
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Level & Chat Grid */}
              <div className="grid gap-4 md:grid-cols-2">
                <div className="rounded-xl border border-slate-200 p-4">
                  <p className="text-xs font-semibold text-slate-700">
                    Level yang Dimainkan
                  </p>
                  {isHost && currentRoom.phase === 'waiting' ? (
                    <select
                      value={currentRoom.levelIndex}
                      onChange={(e) => onSetLevel(Number(e.target.value))}
                      className="mt-2 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-blue-500"
                    >
                      {LEVELS.map((lv, idx) => (
                        <option key={lv.id} value={idx}>
                          Level {lv.id} · {lv.title}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <p className="mt-2 text-sm font-semibold text-slate-900">
                      Level {currentRoom.levelIndex + 1} ·{' '}
                      {LEVELS[currentRoom.levelIndex]?.title}
                    </p>
                  )}
                  <p className="mt-1.5 text-xs text-slate-500">
                    {LEVELS[currentRoom.levelIndex]?.subtitle}
                  </p>

                  {/* Action buttons */}
                  <div className="mt-4 flex items-center gap-2.5">
                    {me && currentRoom.phase === 'waiting' && (
                      <button
                        type="button"
                        onClick={() => onToggleReady(!me.ready)}
                        className={`flex-1 rounded-lg px-4 py-2.5 text-xs font-semibold transition-colors ${
                          me.ready
                            ? 'border border-emerald-300 bg-emerald-50 text-emerald-800'
                            : 'border border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
                        }`}
                      >
                        {me.ready ? 'Sudah Siap' : 'Tandai Siap'}
                      </button>
                    )}

                    {isHost && currentRoom.phase === 'waiting' && (
                      <button
                        type="button"
                        disabled={currentRoom.members.length < 2}
                        onClick={onStartGame}
                        className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-slate-800 disabled:bg-slate-300"
                      >
                        <Play className="h-3.5 w-3.5" />
                        <span>
                          {currentRoom.members.length < 2
                            ? 'Butuh 2 Pemain'
                            : 'Mulai Game'}
                        </span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Room Chat */}
                <div className="flex h-56 flex-col rounded-xl border border-slate-200 p-3.5">
                  <p className="text-xs font-semibold text-slate-700">
                    Obrolan Room
                  </p>
                  <div className="mt-2 flex-1 space-y-1.5 overflow-y-auto pr-1 text-xs">
                    {chatMessages.map((msg) => (
                      <div key={msg.id} className="leading-snug">
                        <span
                          className={`font-semibold ${
                            msg.slot === 1
                              ? 'text-blue-700'
                              : msg.slot === 2
                                ? 'text-orange-700'
                                : 'text-slate-500'
                          }`}
                        >
                          {msg.sender}:{' '}
                        </span>
                        <span className="text-slate-800">{msg.text}</span>
                      </div>
                    ))}
                  </div>
                  <form onSubmit={handleChatSubmit} className="mt-2 flex gap-2">
                    <input
                      type="text"
                      maxLength={140}
                      value={chatInput}
                      onChange={(e) => setChatInput(e.target.value)}
                      placeholder="Tulis pesan..."
                      className="flex-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-900 outline-none focus:border-blue-500"
                    />
                    <button
                      type="submit"
                      className="flex items-center justify-center rounded-lg bg-slate-900 px-3 py-1.5 text-white hover:bg-slate-800"
                      aria-label="Kirim pesan"
                    >
                      <Send className="h-3.5 w-3.5" />
                    </button>
                  </form>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
