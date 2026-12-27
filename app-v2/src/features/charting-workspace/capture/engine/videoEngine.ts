/**
 * Headless Video Engine — FX Freeplay
 *
 * Restored from V1: MediaRecorder lifecycle, WebM/MP4 capability-based codec
 * selection (with explicit error when requested MP4 is unsupported), quality
 * bitrate presets (3/6/10 Mbps), chunk collection, Blob creation,
 * pause/resume/stop/cancel states, track-ended handling, and width/height results.
 */

export type VideoQualityPreset = 'standard' | 'high' | 'ultra';
export type VideoFormat = 'webm' | 'mp4';
export type VideoEngineState = 'inactive' | 'recording' | 'paused';

export interface VideoEngineOptions {
  readonly fps?: 30 | 60;
  readonly quality?: VideoQualityPreset;
  readonly format?: VideoFormat;
  readonly mimeType?: string;
  readonly timesliceMs?: number;
  readonly onError?: (error: Error) => void;
}

export interface VideoEngineResult {
  readonly blob: Blob;
  readonly mimeType: string;
  readonly durationMs: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Ordered list of browser-supported WebM codecs for capability negotiation.
 */
export const PREFERRED_WEBM_MIME_TYPES = [
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
] as const;

/**
 * Prioritized detection ladder for browser-supported H.264 / MP4 codecs.
 */
export const PREFERRED_MP4_MIME_TYPES = [
  'video/mp4;codecs="avc1.42E01E"',
  'video/mp4;codecs="avc1.4D401E"',
  'video/mp4;codecs="avc1.640028"',
  'video/mp4',
] as const;

/**
 * Maps quality presets to target bitrates (bits per second).
 */
export function getBitrateForQuality(quality: VideoQualityPreset = 'high'): number {
  switch (quality) {
    case 'standard':
      return 3_000_000; // 3 Mbps
    case 'ultra':
      return 10_000_000; // 10 Mbps
    case 'high':
    default:
      return 6_000_000; // 6 Mbps
  }
}

/**
 * Detects the most capable supported MIME type for the requested format.
 * For MP4: returns the first supported MIME type from the detection ladder, or null if unsupported.
 * For WebM: returns the first supported MIME type from the detection ladder, fallback 'video/webm'.
 */
export function getSupportedVideoMimeType(format: VideoFormat = 'webm'): string | null {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return format === 'mp4' ? null : 'video/webm';
  }

  const list = format === 'mp4' ? PREFERRED_MP4_MIME_TYPES : PREFERRED_WEBM_MIME_TYPES;

  for (const mime of list) {
    if (MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }

  return format === 'mp4' ? null : 'video/webm';
}

export type VideoTargetMeta =
  | { readonly type: 'custom' }
  | { readonly type: 'workspace' }
  | { readonly type: 'canvas'; readonly symbol?: string; readonly timeframe?: string };

/**
 * Formats a clean, deterministic filename for a video recording.
 */
export function formatVideoFilename(
  formatOrTarget: VideoFormat | VideoTargetMeta,
  nowOrFormat: Date | VideoFormat = new Date(),
  nowArg: Date = new Date()
): string {
  const pad = (n: number) => String(n).padStart(2, '0');

  if (typeof formatOrTarget === 'string') {
    const now = nowOrFormat instanceof Date ? nowOrFormat : nowArg;
    const dateStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const timeStr = `${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
    return `FX-Freeplay_Recording_${dateStr}_${timeStr}.${formatOrTarget}`;
  }

  const format: VideoFormat = typeof nowOrFormat === 'string' ? nowOrFormat : 'webm';
  const now = nowArg;
  const dateStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const timeStr = `${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;

  let identifier: string;
  if (formatOrTarget.type === 'custom') {
    identifier = 'Custom_Region';
  } else if (formatOrTarget.type === 'canvas') {
    const sym = formatOrTarget.symbol?.replace(/[^a-zA-Z0-9_-]/g, '') || 'Chart';
    const tf = formatOrTarget.timeframe?.toUpperCase().replace(/[^a-zA-Z0-9_-]/g, '') || '';
    identifier = tf ? `Chart_${sym}_${tf}` : `Chart_${sym}`;
  } else {
    identifier = 'All_Canvases';
  }

  return `FX-Freeplay_${identifier}_${dateStr}_${timeStr}.${format}`;
}

/**
 * Safely revokes an object URL created for a video result.
 */
export function revokeVideoObjectUrl(url?: string | null): void {
  if (url && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore revocation errors
    }
  }
}

export class VideoEngine {
  private mediaRecorder: MediaRecorder | null = null;
  private stream: MediaStream | null = null;
  private chunks: Blob[] = [];
  private state: VideoEngineState = 'inactive';
  private startTime: number = 0;
  private pausedDuration: number = 0;
  private pauseStartTime: number = 0;
  private currentMimeType: string = 'video/webm';
  private stopPromiseResolve: ((result: VideoEngineResult) => void) | null = null;
  private stopPromiseReject: ((reason?: unknown) => void) | null = null;
  private isCancelling: boolean = false;
  private onErrorCallback: ((error: Error) => void) | null = null;

  public getState(): VideoEngineState {
    return this.state;
  }

  public getMimeType(): string {
    return this.currentMimeType;
  }

  public start(stream: MediaStream, options: VideoEngineOptions = {}): void {
    if (this.state !== 'inactive') {
      throw new Error(`Cannot start VideoEngine while in state '${this.state}'`);
    }
    if (typeof MediaRecorder === 'undefined') {
      throw new Error('MediaRecorder is not supported in this environment.');
    }
    if (!stream || (typeof stream.getVideoTracks === 'function' && stream.getVideoTracks().length === 0)) {
      throw new Error('VideoEngine.start requires a valid MediaStream with at least one active video track');
    }

    this.stream = stream;
    this.chunks = [];
    this.isCancelling = false;
    this.startTime = performance.now();
    this.pausedDuration = 0;
    this.pauseStartTime = 0;
    this.onErrorCallback = options.onError ?? null;

    const format = options.format || 'webm';

    // Negotiate supported MIME type dynamically
    if (format === 'mp4') {
      const candidateMime = options.mimeType || getSupportedVideoMimeType('mp4');
      if (
        !candidateMime ||
        (typeof MediaRecorder.isTypeSupported === 'function' && !MediaRecorder.isTypeSupported(candidateMime))
      ) {
        throw new Error(
          'Native MP4 recording is not supported by your browser. Please select WebM format in settings.'
        );
      }
      this.currentMimeType = candidateMime;
    } else {
      const candidateMime = options.mimeType || getSupportedVideoMimeType('webm') || 'video/webm';
      this.currentMimeType =
        typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(candidateMime)
          ? candidateMime
          : getSupportedVideoMimeType('webm') || 'video/webm';
    }

    const videoBitsPerSecond = getBitrateForQuality(options.quality);

    try {
      this.mediaRecorder = new MediaRecorder(stream, {
        mimeType: this.currentMimeType,
        videoBitsPerSecond,
      });
    } catch (err) {
      if (format === 'mp4') {
        throw new Error(
          `Failed to initialize MP4 MediaRecorder with codec "${this.currentMimeType}": ${
            err instanceof Error ? err.message : String(err)
          }`,
          { cause: err }
        );
      }
      this.mediaRecorder = new MediaRecorder(stream);
      this.currentMimeType = this.mediaRecorder.mimeType || 'video/webm';
    }

    this.mediaRecorder.ondataavailable = (event: BlobEvent) => {
      if (event.data && event.data.size > 0 && !this.isCancelling) {
        this.chunks.push(event.data);
      }
    };

    this.mediaRecorder.onerror = (event: Event) => {
      const errorMsg = (event as ErrorEvent).message || 'MediaRecorder runtime error';
      const err = new Error(errorMsg);
      const callback = this.onErrorCallback;

      if (this.stopPromiseReject) {
        this.stopPromiseReject(err);
        this.stopPromiseReject = null;
        this.stopPromiseResolve = null;
      }

      this.cleanup();

      if (callback) {
        callback(err);
      }
    };

    this.mediaRecorder.onstop = () => {
      if (this.pauseStartTime > 0) {
        this.pausedDuration += performance.now() - this.pauseStartTime;
        this.pauseStartTime = 0;
      }
      const durationMs = Math.max(0, performance.now() - this.startTime - this.pausedDuration);

      if (this.isCancelling) {
        this.cleanup();
        return;
      }

      const blob = new Blob(this.chunks, { type: this.currentMimeType });
      const videoTrack = typeof this.stream?.getVideoTracks === 'function'
        ? this.stream.getVideoTracks()[0]
        : undefined;
      const settings = typeof videoTrack?.getSettings === 'function' ? videoTrack.getSettings() : undefined;
      const width = settings?.width || 0;
      const height = settings?.height || 0;

      const result: VideoEngineResult = {
        blob,
        mimeType: this.currentMimeType,
        durationMs,
        width,
        height,
      };

      if (this.stopPromiseResolve) {
        this.stopPromiseResolve(result);
        this.stopPromiseResolve = null;
        this.stopPromiseReject = null;
      }

      this.cleanup();
    };

    // Listen to video track termination (e.g., source destroyed or stopped)
    const track = typeof stream.getVideoTracks === 'function' ? stream.getVideoTracks()[0] : undefined;
    if (track) {
      track.onended = () => {
        if (this.state === 'recording' || this.state === 'paused') {
          const err = new Error('Video recording stream track ended unexpectedly');
          const callback = this.onErrorCallback;

          if (this.stopPromiseReject) {
            this.stopPromiseReject(err);
            this.stopPromiseReject = null;
            this.stopPromiseResolve = null;
          }

          this.cleanup();

          if (callback) {
            callback(err);
          }
        }
      };
    }

    const timeslice = options.timesliceMs ?? 1000;
    this.mediaRecorder.start(timeslice);
    this.state = 'recording';
  }

  public pause(): void {
    if (this.state !== 'recording' || !this.mediaRecorder) return;

    if (this.mediaRecorder.state === 'recording') {
      this.mediaRecorder.pause();
      this.pauseStartTime = performance.now();
      this.state = 'paused';
    }
  }

  public resume(): void {
    if (this.state !== 'paused' || !this.mediaRecorder) return;

    if (this.mediaRecorder.state === 'paused') {
      if (this.pauseStartTime > 0) {
        this.pausedDuration += performance.now() - this.pauseStartTime;
        this.pauseStartTime = 0;
      }
      this.mediaRecorder.resume();
      this.state = 'recording';
    }
  }

  public stop(): Promise<VideoEngineResult> {
    if (this.state === 'inactive' || !this.mediaRecorder) {
      return Promise.reject(new Error('Cannot stop VideoEngine: no recording session is active'));
    }

    return new Promise<VideoEngineResult>((resolve, reject) => {
      this.stopPromiseResolve = resolve;
      this.stopPromiseReject = reject;

      try {
        if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
          this.mediaRecorder.stop();
        } else {
          resolve({
            blob: new Blob(this.chunks, { type: this.currentMimeType }),
            mimeType: this.currentMimeType,
            durationMs: 0,
            width: 0,
            height: 0,
          });
          this.cleanup();
        }
      } catch (err) {
        this.cleanup();
        reject(err);
      }
    });
  }

  public cancel(): void {
    if (this.state === 'inactive') return;

    this.isCancelling = true;
    this.onErrorCallback = null;

    if (this.stopPromiseReject) {
      this.stopPromiseReject(new Error('Recording cancelled'));
      this.stopPromiseReject = null;
      this.stopPromiseResolve = null;
    }

    try {
      if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
        this.mediaRecorder.stop();
      }
    } catch {
      // Ignored during cancellation
    }

    this.cleanup();
  }

  public cleanup(): void {
    this.state = 'inactive';
    this.chunks = [];
    this.isCancelling = false;
    this.startTime = 0;
    this.pausedDuration = 0;
    this.pauseStartTime = 0;
    this.onErrorCallback = null;

    if (this.mediaRecorder) {
      this.mediaRecorder.ondataavailable = null;
      this.mediaRecorder.onerror = null;
      this.mediaRecorder.onstop = null;
      this.mediaRecorder = null;
    }

    if (this.stream) {
      if (typeof this.stream.getTracks === 'function') {
        this.stream.getTracks().forEach((track) => {
          track.onended = null;
          track.stop();
        });
      }
      this.stream = null;
    }
  }
}
