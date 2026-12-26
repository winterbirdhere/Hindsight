import { openPcmWave } from "./PcmWave";
import { resampledSong } from "./resample";
import { SongStretcher, StereoSamples } from "./song-stretch";

/** A song at a fixed speed, handed out from start to end. */
export interface SongStream {
  next(count: number): Promise<StereoSamples>;
  close(): void;
}

export interface SongStreams {
  /** `from` is a sample frame of the song at `sampleRate`. */
  open(wave: Blob, from: number, rate: number, sampleRate: number): SongStream;
}

let configured: SongStreams | undefined;

/** Without this, the browser changes the speed of songs itself. */
export function configureSongStreams(streams: SongStreams | undefined): void {
  configured = streams;
}

export function configuredSongStreams(): SongStreams | undefined {
  return configured;
}

type Request =
  | { kind: "open"; id: number; wave: Blob; from: number; rate: number; sampleRate: number }
  | { kind: "next"; id: number; count: number }
  | { kind: "close"; id: number };

type Reply = { id: number; sides: StereoSamples } | { id: number; error: string };

/** The worker's side: stretching takes too long for the thread that draws the picture. */
export class SongStreamServer {
  private readonly songs = new Map<number, Promise<SongStretcher>>();

  constructor(private readonly reply: (message: Reply, transfer: ArrayBuffer[]) => void) {}

  async receive(request: Request): Promise<void> {
    const { id } = request;
    if (request.kind === "close") {
      this.songs.delete(id);
      return;
    }
    if (request.kind === "open") {
      const { wave, from, rate, sampleRate } = request;
      const song = openPcmWave(wave).then((opened) => new SongStretcher(resampledSong(opened, sampleRate), from, rate));
      song.catch(() => undefined); // The first request for samples reports it.
      this.songs.set(id, song);
      return;
    }
    try {
      const song = await this.songs.get(id);
      // Seeking quickly closes many streams before their song was even read.
      if (!song || !this.songs.has(id)) return;
      const sides = await song.next(request.count);
      // Both sides of a mono song are the same samples.
      this.reply({ id, sides }, [...new Set(sides.map((side) => side.buffer as ArrayBuffer))]);
    } catch (error) {
      this.reply({ id, error: error instanceof Error ? error.message : String(error) }, []);
    }
  }
}

interface Waiting {
  resolve(sides: StereoSamples): void;
  reject(error: Error): void;
}

export class WorkerSongStreams implements SongStreams {
  private worker?: Worker;
  private lastId = 0;
  private readonly waiting = new Map<number, Waiting>();

  constructor(private readonly createWorker: () => Worker) {}

  open(wave: Blob, from: number, rate: number, sampleRate: number): SongStream {
    const worker = (this.worker ??= this.startWorker());
    const id = ++this.lastId;
    const send = (request: Request) => worker.postMessage(request);
    send({ kind: "open", id, wave, from, rate, sampleRate });
    return {
      next: (count) =>
        new Promise((resolve, reject) => {
          this.waiting.set(id, { resolve, reject });
          send({ kind: "next", id, count });
        }),
      close: () => {
        this.waiting.delete(id);
        send({ kind: "close", id });
      },
    };
  }

  private startWorker(): Worker {
    const worker = this.createWorker();
    worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      const waiting = this.waiting.get(data.id);
      this.waiting.delete(data.id);
      if ("error" in data) waiting?.reject(new Error(data.error));
      else waiting?.resolve(data.sides);
    };
    worker.onerror = ({ message }) => {
      worker.terminate();
      if (this.worker === worker) this.worker = undefined;
      const lost = [...this.waiting.values()];
      this.waiting.clear();
      lost.forEach(({ reject }) => reject(new Error(message || "The song worker stopped.")));
    };
    return worker;
  }
}
