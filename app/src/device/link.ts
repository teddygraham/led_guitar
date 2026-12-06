/**
 * The byte pipe between the app and a guitar. It mirrors the four GATT
 * characteristics in docs/spec/ble-protocol.md, so the simulator and a real
 * Bluetooth guitar are interchangeable: the app never sees anything but
 * these bytes.
 */
export interface GuitarLink {
  readonly name: string;
  /** True when the guitar is the in-app simulator. */
  readonly simulated: boolean;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  /** Write with response to `control`. */
  writeControl(bytes: Uint8Array): Promise<void>;
  /** Write without response to `song_data`. */
  writeSongData(bytes: Uint8Array): Promise<void>;
  /** Read `info`. */
  readInfo(): Promise<Uint8Array>;
  /** Called for each `events` notification. Returns an unsubscribe function. */
  onNotification(listener: (bytes: Uint8Array) => void): () => void;
  onDisconnect(listener: () => void): () => void;
}
