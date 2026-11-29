import { API_URL, fetchRoomData } from "./api.js";
import { ALARM_SRC, AlarmController } from "./alarm.js";
import { AlertStore, DashboardView, isCallActive, toRoomId } from "./dashboard.js";
import type { ConnectionState, RoomData, RoomView } from "./types.js";

const POLL_INTERVAL_MS = 5000;
const PAUSE_BG_KEY = "aas.pauseInBackground.v1";

/* ---------- state aplikasi ---------- */
const store = new AlertStore();
let latestRooms: RoomData[] = [];
let hasData = false;
let connection: ConnectionState = "CONNECTING";
let lastUpdated: Date | null = null;
let isFetching = false;
let pollTimer: number | null = null;
let clockTimer: number | null = null;
let pauseInBackground = readPauseSetting();

function readPauseSetting(): boolean {
  try {
    return localStorage.getItem(PAUSE_BG_KEY) === "1";
  } catch {
    return false;
  }
}

/* ---------- modul ---------- */
const alarm: AlarmController = new AlarmController((state) => dashboard.setSound(state), ALARM_SRC);

const dashboard: DashboardView = new DashboardView({
  onAcknowledge(room) {
    store.acknowledge(room);
    refreshUi();
  },
  onResolve(room) {
    store.resolve(room);
    refreshUi();
  },
  onActivateSound() {
    void alarm.enable().then(refreshUi);
  },
  onClearHistory() {
    if (window.confirm("Hapus seluruh riwayat panggilan yang tersimpan di browser ini?")) {
      store.clearHistory();
      refreshUi();
    }
  },
  onRefresh() {
    void fetchDashboardData();
  },
  onPauseInBackgroundChange(enabled) {
    pauseInBackground = enabled;
    try {
      localStorage.setItem(PAUSE_BG_KEY, enabled ? "1" : "0");
    } catch {
      /* abaikan */
    }
    if (document.hidden) {
      if (enabled) stopPolling();
      else startPolling();
    }
  },
});

/* ---------- render ---------- */
function buildViews(): RoomView[] {
  const views: RoomView[] = latestRooms.map((data) => ({
    data,
    roomId: toRoomId(data.room),
    alert: store.get(data.room),
    deviceState: "NORMAL", // diisi di bawah
  }));
  for (const v of views) {
    const latched = v.alert !== null && v.alert.handling !== "RESOLVED";
    // Panggilan yang belum di-Resolve tetap tampil ALERT walau tombol fisik sudah NORMAL.
    v.deviceState = !v.data.online ? "OFFLINE" : v.data.status === "ALERT" || latched ? "ALERT" : "NORMAL";
  }
  // Panggilan aktif paling atas, lalu urut nama kamar.
  return views.sort((a, b) => {
    const diff = Number(isCallActive(b)) - Number(isCallActive(a));
    return diff !== 0 ? diff : a.data.room.localeCompare(b.data.room, "id", { numeric: true });
  });
}

function refreshUi(): void {
  const views = buildViews();
  // Saat koneksi gagal, data terakhir dipertahankan sehingga alarm tidak berubah sendiri.
  alarm.sync(views.filter(isCallActive).length);
  dashboard.render({ rooms: views, history: store.getHistory(), hasData, connection, lastUpdated });
}

/* ---------- fetch ---------- */
async function fetchDashboardData(): Promise<void> {
  if (isFetching) return; // cegah request tumpang tindih
  isFetching = true;
  dashboard.setLoading(true);

  try {
    const rooms = await fetchRoomData();
    latestRooms = rooms;
    hasData = true;
    connection = "CONNECTED";
    lastUpdated = new Date();
    store.reconcile(rooms);
    dashboard.showError(null);
  } catch (err) {
    connection = "ERROR";
    const reason = err instanceof Error ? err.message : "Kesalahan tidak diketahui.";
    dashboard.showError(
      `Koneksi gagal: ${reason} Status kamar yang tampil belum terverifikasi. Mencoba lagi otomatis…`,
    );
  } finally {
    isFetching = false;
    dashboard.setLoading(false);
    refreshUi();
  }
}

/* ---------- polling ---------- */
function startPolling(): void {
  if (pollTimer !== null) return;
  pollTimer = window.setInterval(fetchDashboardData, POLL_INTERVAL_MS);
}

function stopPolling(): void {
  if (pollTimer === null) return;
  window.clearInterval(pollTimer);
  pollTimer = null;
}

function startClock(): void {
  if (clockTimer !== null) return;
  dashboard.tick();
  clockTimer = window.setInterval(() => dashboard.tick(), 1000);
}

function stopClock(): void {
  if (clockTimer === null) return;
  window.clearInterval(clockTimer);
  clockTimer = null;
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    if (pauseInBackground) stopPolling();
  } else {
    void fetchDashboardData(); // ambil data terbaru saat kembali ke tab
    startPolling();
  }
});

window.addEventListener("pagehide", () => {
  stopPolling();
  stopClock();
  alarm.disable();
});

window.addEventListener("pageshow", (event) => {
  if (event.persisted) {
    startClock();
    void fetchDashboardData();
    startPolling();
  }
});

window.addEventListener("online", () => void fetchDashboardData());

/* ---------- start ---------- */
function init(): void {
  dashboard.setApiUrl(API_URL);
  dashboard.setPauseInBackground(pauseInBackground);
  dashboard.setSound(alarm.getState());
  startClock();
  refreshUi();
  void fetchDashboardData(); // fetch pertama saat halaman dibuka
  startPolling();
}

init();
