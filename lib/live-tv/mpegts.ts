import { spawn, spawnSync } from "node:child_process";

const MPEG_TS_SYNC_BYTE = 0x47;
const MPEG_TS_PACKET_SIZE = 188;

// Broadcast audio stream types incompatible with browser MSE SourceBuffer
const INCOMPATIBLE_AUDIO_STREAM_TYPES = new Set<number>([
  0x03, // MPEG-1 Audio (MP2)
  0x04, // MPEG-2 Audio (MP2)
  0x06, // Private Data (often DVB AC-3/E-AC-3)
  0x81, // ATSC AC-3 (Dolby Digital)
  0x87, // E-AC-3
]);

export interface MpegTsCodecInfo {
  streamTypes: number[];
  needsAudioTranscode: boolean;
}

let cachedFfmpegAvailable: boolean | null = null;

export function isFfmpegAvailable(): boolean {
  if (cachedFfmpegAvailable !== null) {
    return cachedFfmpegAvailable;
  }

  try {
    const res = spawnSync("ffmpeg", ["-version"], {
      stdio: "ignore",
      timeout: 3_000,
    });
    cachedFfmpegAvailable = res.status === 0;
  } catch {
    cachedFfmpegAvailable = false;
  }

  return cachedFfmpegAvailable;
}

export function isMpegTsBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength === 0) {
    return false;
  }

  if (bytes.byteLength >= MPEG_TS_PACKET_SIZE + 1) {
    const maxOffset = Math.min(
      bytes.byteLength - MPEG_TS_PACKET_SIZE - 1,
      MPEG_TS_PACKET_SIZE,
    );
    for (let offset = 0; offset <= maxOffset; offset += 1) {
      if (
        bytes[offset] === MPEG_TS_SYNC_BYTE &&
        bytes[offset + MPEG_TS_PACKET_SIZE] === MPEG_TS_SYNC_BYTE
      ) {
        return true;
      }
    }
    return false;
  }

  return bytes[0] === MPEG_TS_SYNC_BYTE;
}

export function inspectMpegTsCodecs(bytes: Uint8Array): MpegTsCodecInfo {
  let start = 0;
  while (
    start + MPEG_TS_PACKET_SIZE < bytes.byteLength &&
    !(
      bytes[start] === MPEG_TS_SYNC_BYTE &&
      bytes[start + MPEG_TS_PACKET_SIZE] === MPEG_TS_SYNC_BYTE
    )
  ) {
    start += 1;
  }

  let pmtPid: number | null = null;
  const streamTypes: number[] = [];

  for (
    let i = start;
    i + MPEG_TS_PACKET_SIZE <= bytes.byteLength;
    i += MPEG_TS_PACKET_SIZE
  ) {
    if (bytes[i] !== MPEG_TS_SYNC_BYTE) continue;
    const pusi = (bytes[i + 1] & 0x40) !== 0;
    const pid = ((bytes[i + 1] & 0x1f) << 8) | bytes[i + 2];
    const afc = (bytes[i + 3] >> 4) & 0x03;

    let pos = i + 4;
    if (afc === 2) continue;
    if (afc === 3) {
      pos += 1 + bytes[pos];
    }
    if (pusi && pos < i + MPEG_TS_PACKET_SIZE) {
      pos += 1 + bytes[pos];
    }
    if (pos + 8 >= i + MPEG_TS_PACKET_SIZE) continue;

    if (pid === 0 && pmtPid === null && bytes[pos] === 0x00) {
      const sectionLen = ((bytes[pos + 1] & 0x0f) << 8) | bytes[pos + 2];
      const end = Math.min(pos + 3 + sectionLen - 4, i + MPEG_TS_PACKET_SIZE);
      for (let p = pos + 8; p + 4 <= end; p += 4) {
        const progNum = (bytes[p] << 8) | bytes[p + 1];
        const progPid = ((bytes[p + 2] & 0x1f) << 8) | bytes[p + 3];
        if (progNum !== 0) {
          pmtPid = progPid;
          break;
        }
      }
    } else if (
      pmtPid !== null &&
      pid === pmtPid &&
      bytes[pos] === 0x02 &&
      streamTypes.length === 0
    ) {
      const sectionLen = ((bytes[pos + 1] & 0x0f) << 8) | bytes[pos + 2];
      const progInfoLen = ((bytes[pos + 10] & 0x0f) << 8) | bytes[pos + 11];
      let p = pos + 12 + progInfoLen;
      const end = Math.min(pos + 3 + sectionLen - 4, i + MPEG_TS_PACKET_SIZE);
      while (p + 5 <= end) {
        streamTypes.push(bytes[p]);
        const esInfoLen = ((bytes[p + 3] & 0x0f) << 8) | bytes[p + 4];
        p += 5 + esInfoLen;
      }
      break;
    }
  }

  const needsAudioTranscode = streamTypes.some((t) =>
    INCOMPATIBLE_AUDIO_STREAM_TYPES.has(t),
  );
  return { streamTypes, needsAudioTranscode };
}

export function createMpegTsAudioRemuxStream(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  initialChunks: Uint8Array[],
  signal?: AbortSignal,
  onEnd?: () => void,
): ReadableStream<Uint8Array> {
  // Normalize broadcast DVB MPEG-TS (often interlaced PAFF H.264 / MPEG-2 + MP2/AC-3 audio)
  // into progressive Constrained Baseline H.264 + AAC-LC MPEG-TS compatible with browser MSE.
  const ff = spawn(
    "ffmpeg",
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-fflags",
      "+genpts+discardcorrupt",
      "-analyzeduration",
      "2000000",
      "-probesize",
      "1000000",
      "-i",
      "pipe:0",
      "-map",
      "0:v:0",
      "-map",
      "0:a:0?",
      "-vf",
      "yadif=0:-1:0",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-tune",
      "zerolatency",
      "-pix_fmt",
      "yuv420p",
      "-profile:v",
      "baseline",
      "-level",
      "3.1",
      "-crf",
      "23",
      "-maxrate",
      "3500k",
      "-bufsize",
      "7000k",
      "-g",
      "60",
      "-keyint_min",
      "30",
      "-sc_threshold",
      "0",
      "-c:a",
      "aac",
      "-b:a",
      "128k",
      "-ac",
      "2",
      "-ar",
      "48000",
      "-muxdelay",
      "0",
      "-muxpreload",
      "0",
      "-f",
      "mpegts",
      "pipe:1",
    ],
    { stdio: ["pipe", "pipe", "ignore"] },
  );

  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    signal?.removeEventListener("abort", cleanup);
    reader.cancel().catch(() => undefined);
    try {
      if (!ff.stdin.destroyed) ff.stdin.end();
    } catch {
      // Ignore stdin close errors
    }
    if (!ff.killed) {
      try {
        ff.kill("SIGKILL");
      } catch {
        // Process already exited
      }
    }
    onEnd?.();
  };

  signal?.addEventListener("abort", cleanup);
  ff.stdin.on("error", () => undefined);
  ff.on("error", () => cleanup());

  // Pump upstream TS chunks into ffmpeg stdin
  void (async () => {
    try {
      for (const chunk of initialChunks) {
        if (cleanedUp || ff.stdin.destroyed) return;
        if (!ff.stdin.write(chunk)) {
          await new Promise<void>((resolve) => ff.stdin.once("drain", resolve));
        }
      }

      while (!cleanedUp && !ff.stdin.destroyed) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          if (!ff.stdin.write(value)) {
            await new Promise<void>((resolve) => ff.stdin.once("drain", resolve));
          }
        }
      }
    } catch {
      // Upstream ended or aborted
    } finally {
      try {
        if (!ff.stdin.destroyed) ff.stdin.end();
      } catch {
        // Ignore
      }
    }
  })();

  return new ReadableStream<Uint8Array>({
    start(ctrl) {
      ff.stdout.on("data", (chunk: Buffer) => {
        if (cleanedUp) return;
        try {
          ctrl.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
        } catch {
          cleanup();
        }
      });

      ff.stdout.on("end", () => {
        if (!cleanedUp) {
          try {
            ctrl.close();
          } catch {
            // Already closed
          }
        }
        cleanup();
      });

      ff.stdout.on("error", () => {
        if (!cleanedUp) {
          try {
            ctrl.close();
          } catch {
            // Already closed
          }
        }
        cleanup();
      });
    },
    cancel() {
      cleanup();
    },
  });
}
