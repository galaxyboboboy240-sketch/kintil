export interface MusicTrackInfo {
  id: string;
  title: string;
  mood: string;
  src: string;
}

export const MUSIC_TRACKS: MusicTrackInfo[] = [
  {
    id: 'slow-stride',
    title: 'Slow Stride',
    mood: 'Santai & hangat',
    src: '/assets/aistudio/Slow_Stride_Loop_0f2a2217.ogg',
  },
  {
    id: 'a-simple-trifle',
    title: 'A Simple Trifle',
    mood: 'Piano ceria & ringan',
    src: '/assets/aistudio/ASimpleTrifle_40353641.ogg',
  },
  {
    id: 'just-you-and-me',
    title: 'Just You and Me',
    mood: 'Melodi co-op yang ceria',
    src: '/assets/aistudio/Just_you_and_me_9e541c7e.mp3',
  },
  {
    id: 'night-escape',
    title: 'Night Escape',
    mood: 'Petualangan malam yang mengalir',
    src: '/assets/aistudio/Night_Escape_4be00f71.mp3',
  },
  {
    id: 'classical-pop',
    title: 'Classical Pop',
    mood: 'Simfoni pop ceria & ringan',
    src: '/assets/aistudio/ClassicalPop__Instrumental__81423ea3.mp3',
  },
  {
    id: 'town-theme',
    title: 'Town Theme',
    mood: 'Gitar akustik & suling santai',
    src: '/assets/aistudio/Town_3_7018ca0c.mp3',
  },
];

// Default track index mapped across all 10 game levels (0..9)
const LEVEL_TRACK_MAP = [1, 2, 4, 5, 1, 2, 0, 4, 0, 3];

export function getDefaultTrackForLevel(levelIndex: number): number {
  if (levelIndex < 0) return 0;
  return LEVEL_TRACK_MAP[levelIndex % LEVEL_TRACK_MAP.length] ?? 0;
}

export class MusicEngine {
  private audio: HTMLAudioElement | null = null;
  private currentSrc: string | null = null;
  private objectUrl: string | null = null;

  private trackIndex = 0;
  private autoTrack = true;
  private enabled = true;
  private muted = false;
  private volume = 0.42;
  private playStarted = false;

  private activeCustomId: string | null = null;
  private onCustomPlayError: ((msg: string) => void) | null = null;

  public setCustomErrorHandler(cb: ((msg: string) => void) | null) {
    this.onCustomPlayError = cb;
  }

  public getActiveCustomId(): string | null {
    return this.activeCustomId;
  }

  public isPlaying(): boolean {
    return (
      !this.enabled ||
      this.muted ||
      (this.playStarted && this.audio !== null && !this.audio.paused)
    );
  }

  private getEffectiveVolume(): number {
    if (!this.enabled || this.muted || this.volume <= 0.001) return 0;
    return Math.max(0, Math.min(1, this.volume * 0.85));
  }

  private disposeAudio() {
    if (this.audio) {
      this.audio.pause();
      this.audio.removeAttribute('src');
      this.audio.load();
      this.audio = null;
    }
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }
    this.currentSrc = null;
    this.playStarted = false;
  }

  private loadBuiltInAudio(index: number) {
    const safe =
      ((index % MUSIC_TRACKS.length) + MUSIC_TRACKS.length) % MUSIC_TRACKS.length;
    this.trackIndex = safe;
    const track = MUSIC_TRACKS[safe];

    if (
      this.activeCustomId === null &&
      this.audio &&
      this.currentSrc === track.src
    ) {
      this.syncPlaybackState();
      return;
    }

    this.activeCustomId = null;
    this.disposeAudio();

    if (typeof Audio === 'undefined') return;
    const audio = new Audio(track.src);
    audio.loop = true;
    audio.preload = 'auto';
    audio.volume = this.getEffectiveVolume();

    this.audio = audio;
    this.currentSrc = track.src;
    this.tryPlay();
  }

  private tryPlay() {
    if (!this.audio) return;
    this.audio.volume = this.getEffectiveVolume();
    if (!this.enabled || this.muted || document.hidden) return;
    if (!this.audio.paused) {
      this.playStarted = true;
      return;
    }
    this.audio
      .play()
      .then(() => {
        this.playStarted = true;
      })
      .catch((err) => {
        if (
          this.activeCustomId !== null &&
          err instanceof DOMException &&
          err.name === 'NotSupportedError'
        ) {
          this.onCustomPlayError?.(
            'Codec .ogg ini tidak didukung browser Anda. Coba .ogg Opus, .mp3, atau .wav.',
          );
        }
      });
  }

  private syncPlaybackState() {
    if (!this.audio) {
      if (this.activeCustomId === null) {
        this.loadBuiltInAudio(this.trackIndex);
      }
      return;
    }
    this.audio.volume = this.getEffectiveVolume();
    if (this.enabled && !this.muted && !document.hidden) {
      this.tryPlay();
    } else {
      this.audio.pause();
    }
  }

  public async playCustomBlob(id: string, blob: Blob): Promise<boolean> {
    this.disposeAudio();
    this.activeCustomId = id;
    this.autoTrack = false;

    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    audio.loop = true;
    audio.preload = 'auto';
    audio.volume = this.getEffectiveVolume();

    audio.addEventListener('error', () => {
      if (this.audio !== audio) return;
      this.onCustomPlayError?.(
        'Format audio tidak didukung browser ini. Coba .ogg (Opus/Vorbis), .mp3, atau .wav.',
      );
    });

    this.objectUrl = url;
    this.currentSrc = url;
    this.audio = audio;

    if (this.enabled && !this.muted && !document.hidden) {
      try {
        await audio.play();
        this.playStarted = true;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'NotSupportedError') {
          this.onCustomPlayError?.(
            'Codec .ogg ini tidak didukung browser Anda. Coba .ogg Opus, .mp3, atau .wav.',
          );
          return false;
        }
      }
    }
    return true;
  }

  public clearCustomTrack(resumeBuiltIn = true) {
    if (this.activeCustomId === null) return;
    this.activeCustomId = null;
    this.disposeAudio();
    if (resumeBuiltIn && this.enabled) {
      this.loadBuiltInAudio(this.trackIndex);
    }
  }

  public bindContext(_ctx: AudioContext) {
    if (this.activeCustomId === null && !this.audio) {
      this.loadBuiltInAudio(this.trackIndex);
    }
  }

  public onContextRunning() {
    if (this.activeCustomId === null && !this.audio) {
      this.loadBuiltInAudio(this.trackIndex);
      return;
    }
    this.syncPlaybackState();
  }

  public setEnabled(enabled: boolean) {
    this.enabled = enabled;
    this.syncPlaybackState();
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setMuted(muted: boolean) {
    this.muted = muted;
    this.syncPlaybackState();
  }

  public setVolume(vol: number) {
    this.volume = Math.max(0, Math.min(1, vol));
    if (this.audio) {
      this.audio.volume = this.getEffectiveVolume();
    }
  }

  public getVolume(): number {
    return this.volume;
  }

  public setAutoTrack(auto: boolean, currentLevelIndex?: number) {
    this.autoTrack = auto;
    if (auto) {
      this.activeCustomId = null;
      if (typeof currentLevelIndex === 'number') {
        this.loadBuiltInAudio(getDefaultTrackForLevel(currentLevelIndex));
      } else if (this.enabled) {
        this.loadBuiltInAudio(this.trackIndex);
      }
    }
  }

  public isAutoTrack(): boolean {
    return this.autoTrack;
  }

  public getTrackIndex(): number {
    return this.trackIndex;
  }

  public syncLevel(levelIndex: number) {
    if (!this.autoTrack || this.activeCustomId !== null) return;
    const desired = getDefaultTrackForLevel(levelIndex);
    if (desired !== this.trackIndex || !this.audio) {
      this.loadBuiltInAudio(desired);
    }
  }

  public setTrack(index: number) {
    this.activeCustomId = null;
    this.loadBuiltInAudio(index);
  }

  public nextTrack(): number {
    this.autoTrack = false;
    const next = (this.trackIndex + 1) % MUSIC_TRACKS.length;
    this.setTrack(next);
    return next;
  }

  public pauseForVisibility(hidden: boolean) {
    if (!this.audio) return;
    if (hidden) {
      this.audio.pause();
    } else if (this.enabled && !this.muted) {
      this.tryPlay();
    }
  }
}

export const music = new MusicEngine();
