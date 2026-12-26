import { SongStreamServer } from "./song-streams";

const scope = globalThis as unknown as {
  onmessage(event: MessageEvent): void;
  postMessage(message: unknown, transfer: ArrayBuffer[]): void;
};
const server = new SongStreamServer((message, transfer) => scope.postMessage(message, transfer));
scope.onmessage = (event) => void server.receive(event.data);
