// The real thing: a guitar over Web Bluetooth (Chrome and Edge on desktop
// and Android; not Safari, and not any browser on iPhone or iPad).
//
// UNTESTED: there is no firmware to talk to yet. This follows
// docs/spec/ble-protocol.md and the Web Bluetooth API, and needs a pass on
// the bench at M3.

import {
  ADVERTISED_NAME,
  CONTROL_CHAR_UUID,
  EVENTS_CHAR_UUID,
  INFO_CHAR_UUID,
  SERVICE_UUID,
  SONG_DATA_CHAR_UUID,
} from '../protocol/constants';
import type { GuitarLink } from './link';

// Minimal shapes of the Web Bluetooth API, which TypeScript's DOM library
// does not include.
interface BtCharacteristic extends EventTarget {
  value?: DataView;
  readValue(): Promise<DataView>;
  writeValueWithResponse(data: BufferSource): Promise<void>;
  writeValueWithoutResponse(data: BufferSource): Promise<void>;
  startNotifications(): Promise<unknown>;
}
interface BtService {
  getCharacteristic(uuid: string): Promise<BtCharacteristic>;
}
interface BtDevice extends EventTarget {
  name?: string;
  gatt?: {
    connected: boolean;
    connect(): Promise<{ getPrimaryService(uuid: string): Promise<BtService> }>;
    disconnect(): void;
  };
}
interface Bt {
  requestDevice(options: { filters: object[]; optionalServices: string[] }): Promise<BtDevice>;
}

export function bluetoothSupported(): boolean {
  return typeof navigator !== 'undefined' && 'bluetooth' in navigator;
}

export class WebBluetoothLink implements GuitarLink {
  name = ADVERTISED_NAME;
  readonly simulated = false;
  private device: BtDevice | null = null;
  private control!: BtCharacteristic;
  private songData!: BtCharacteristic;
  private info!: BtCharacteristic;
  private listeners = new Set<(bytes: Uint8Array) => void>();
  private disconnectListeners = new Set<() => void>();

  /** Must be called from a click, because the browser shows a device picker. */
  async connect(): Promise<void> {
    const bluetooth = (navigator as unknown as { bluetooth: Bt }).bluetooth;
    const device = await bluetooth.requestDevice({
      filters: [{ services: [SERVICE_UUID] }, { name: ADVERTISED_NAME }],
      optionalServices: [SERVICE_UUID],
    });
    if (!device.gatt) throw new Error('That device has no Bluetooth LE services.');
    const server = await device.gatt.connect();
    const service = await server.getPrimaryService(SERVICE_UUID);
    this.control = await service.getCharacteristic(CONTROL_CHAR_UUID);
    this.songData = await service.getCharacteristic(SONG_DATA_CHAR_UUID);
    this.info = await service.getCharacteristic(INFO_CHAR_UUID);
    const events = await service.getCharacteristic(EVENTS_CHAR_UUID);
    events.addEventListener('characteristicvaluechanged', () => {
      const value = events.value;
      if (!value) return;
      const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice();
      for (const listener of [...this.listeners]) listener(bytes);
    });
    await events.startNotifications();
    device.addEventListener('gattserverdisconnected', () => {
      for (const listener of [...this.disconnectListeners]) listener();
    });
    this.device = device;
    this.name = device.name || ADVERTISED_NAME;
  }

  async disconnect(): Promise<void> {
    this.device?.gatt?.disconnect();
  }

  writeControl(bytes: Uint8Array): Promise<void> {
    return this.control.writeValueWithResponse(bytes.slice());
  }

  writeSongData(bytes: Uint8Array): Promise<void> {
    return this.songData.writeValueWithoutResponse(bytes.slice());
  }

  async readInfo(): Promise<Uint8Array> {
    const value = await this.info.readValue();
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice();
  }

  onNotification(listener: (bytes: Uint8Array) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onDisconnect(listener: () => void): () => void {
    this.disconnectListeners.add(listener);
    return () => this.disconnectListeners.delete(listener);
  }
}
