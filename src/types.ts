/** Format data dari Google Apps Script (satu objek per kamar). */
export interface RoomData {
  room: string;
  status: "NORMAL" | "ALERT";
  online: boolean;
}

/** Status yang ditampilkan di UI (OFFLINE menggantikan status tombol jika perangkat mati). */
export type DeviceState = "NORMAL" | "ALERT" | "OFFLINE";

/** Status penanganan panggilan (hanya tampilan lokal, tidak ditulis ke Blynk). */
export type HandlingStatus = "WAITING" | "ACKNOWLEDGED" | "RESOLVED";

/** Panggilan yang sedang/pernah aktif dan dilacak oleh dashboard. */
export interface ActiveAlert {
  room: string;
  startedAt: number; // epoch ms, saat dashboard pertama kali melihat status ALERT
  handling: HandlingStatus;
  acknowledgedAt: number | null;
  /** true jika tombol fisik sudah kembali NORMAL, tetapi panggilan belum di-Resolve (alarm tetap berbunyi). */
  deviceNormal: boolean;
}

export type HistoryOutcome = "RESOLVED" | "CLEARED";

/** Satu baris riwayat lokal (localStorage). */
export interface AlertHistoryEntry {
  id: string;
  room: string;
  startedAt: number;
  endedAt: number;
  durationSec: number;
  outcome: HistoryOutcome; // RESOLVED = ditandai petugas, CLEARED = tombol fisik kembali NORMAL
  acknowledged: boolean;
}

export type ConnectionState = "CONNECTING" | "CONNECTED" | "ERROR";

export type ViewName = "dashboard" | "rooms" | "history" | "settings";

/** Gabungan data kamar dari API + status penanganan lokal, siap dirender. */
export interface RoomView {
  data: RoomData;
  roomId: string;
  deviceState: DeviceState;
  alert: ActiveAlert | null;
}

export interface AlarmState {
  enabled: boolean;
  playing: boolean;
  error: string | null;
}
