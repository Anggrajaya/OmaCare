import type {
  ActiveAlert,
  AlarmState,
  AlertHistoryEntry,
  ConnectionState,
  DeviceState,
  HandlingStatus,
  HistoryOutcome,
  RoomData,
  RoomView,
  ViewName,
} from "./types.js";

/* =====================================================================
 * 1. HELPER
 * ===================================================================== */

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function esc(value: string): string {
  return value.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c] ?? c);
}

export function toRoomId(room: string): string {
  const digits = room.match(/\d+/);
  if (digits) return `ROOM-${digits[0].padStart(2, "0")}`;
  const slug = room.trim().toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return `ROOM-${slug || "X"}`;
}

/**
 * Panggilan aktif = ada panggilan yang belum di-Resolve petugas.
 * Panggilan "terkunci" (latched): tetap aktif dan alarm tetap berbunyi walau tombol fisik
 * sudah kembali NORMAL, sampai petugas menekan Resolve.
 */
export function isCallActive(view: RoomView): boolean {
  return view.alert !== null && view.alert.handling !== "RESOLVED";
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString("en-GB", { hour12: false });
}

function formatDate(ts: number): string {
  return new Date(ts).toLocaleDateString("id-ID", { day: "2-digit", month: "short", year: "numeric" });
}

function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(sec).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function refreshIcons(): void {
  const lib = (window as unknown as { lucide?: { createIcons: () => void } }).lucide;
  lib?.createIcons();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/* =====================================================================
 * 2. PENYIMPANAN LOKAL (localStorage) — status penanganan & riwayat demo
 *    Catatan: ini BUKAN data historis permanen dari Blynk.
 * ===================================================================== */

const ACTIVE_KEY = "aas.activeAlerts.v1";
const HISTORY_KEY = "aas.alertHistory.v1";
const MAX_HISTORY = 200;

function isHandling(v: unknown): v is HandlingStatus {
  return v === "WAITING" || v === "ACKNOWLEDGED" || v === "RESOLVED";
}

function isActiveAlert(v: unknown): v is ActiveAlert {
  return (
    isRecord(v) &&
    typeof v.room === "string" &&
    typeof v.startedAt === "number" &&
    isHandling(v.handling) &&
    (v.acknowledgedAt === null || typeof v.acknowledgedAt === "number")
  );
}

function isHistoryEntry(v: unknown): v is AlertHistoryEntry {
  return (
    isRecord(v) &&
    typeof v.id === "string" &&
    typeof v.room === "string" &&
    typeof v.startedAt === "number" &&
    typeof v.endedAt === "number" &&
    typeof v.durationSec === "number" &&
    (v.outcome === "RESOLVED" || v.outcome === "CLEARED") &&
    typeof v.acknowledged === "boolean"
  );
}

function loadArray<T>(key: string, guard: (v: unknown) => v is T): T[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(guard) : [];
  } catch {
    return [];
  }
}

function saveJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* penyimpanan penuh / diblokir: dashboard tetap berjalan tanpa persistensi */
  }
}

export class AlertStore {
  private active = new Map<string, ActiveAlert>();
  private history: AlertHistoryEntry[];

  constructor() {
    for (const a of loadArray(ACTIVE_KEY, isActiveAlert)) {
      this.active.set(a.room, { ...a, deviceNormal: a.deviceNormal === true });
    }
    this.history = loadArray(HISTORY_KEY, isHistoryEntry);
  }

  /** Cocokkan status terbaru dari API dengan panggilan yang sedang dilacak. */
  reconcile(rooms: readonly RoomData[], now: number = Date.now()): void {
    let changed = false;
    for (const r of rooms) {
      if (!r.online) continue; // OFFLINE: status tidak dapat dipercaya, jangan ubah apa pun
      const current = this.active.get(r.room);
      if (r.status === "ALERT") {
        if (!current) {
          this.active.set(r.room, {
            room: r.room,
            startedAt: now,
            handling: "WAITING",
            acknowledgedAt: null,
            deviceNormal: false,
          });
          changed = true;
        } else if (current.deviceNormal) {
          current.deviceNormal = false; // tombol ditekan lagi sebelum Resolve
          changed = true;
        }
      } else if (current) {
        if (current.handling === "RESOLVED") {
          this.active.delete(r.room); // sudah di-Resolve dan tombol fisik sudah NORMAL
          changed = true;
        } else if (!current.deviceNormal) {
          current.deviceNormal = true; // alarm TETAP aktif sampai Resolve diklik
          changed = true;
        }
      }
    }
    if (changed) this.persist();
  }

  get(room: string): ActiveAlert | null {
    return this.active.get(room) ?? null;
  }

  acknowledge(room: string, now: number = Date.now()): void {
    const a = this.active.get(room);
    if (!a || a.handling !== "WAITING") return;
    a.handling = "ACKNOWLEDGED";
    a.acknowledgedAt = now;
    this.persist();
  }

  resolve(room: string, now: number = Date.now()): void {
    const a = this.active.get(room);
    if (!a || a.handling === "RESOLVED") return;
    this.addHistory(a, now, "RESOLVED");
    if (a.deviceNormal) {
      this.active.delete(room); // tombol fisik sudah NORMAL: panggilan selesai total
    } else {
      a.handling = "RESOLVED"; // tombol fisik masih ALERT: tunggu sampai kembali NORMAL
    }
    this.persist();
  }

  getHistory(): readonly AlertHistoryEntry[] {
    return this.history;
  }

  clearHistory(): void {
    this.history = [];
    this.persist();
  }

  private addHistory(a: ActiveAlert, endedAt: number, outcome: HistoryOutcome): void {
    this.history.unshift({
      id: `${endedAt}-${a.room}`,
      room: a.room,
      startedAt: a.startedAt,
      endedAt,
      durationSec: Math.max(0, Math.round((endedAt - a.startedAt) / 1000)),
      outcome,
      acknowledged: a.handling === "ACKNOWLEDGED" || a.acknowledgedAt !== null,
    });
    if (this.history.length > MAX_HISTORY) this.history.length = MAX_HISTORY;
  }

  private persist(): void {
    saveJson(ACTIVE_KEY, [...this.active.values()]);
    saveJson(HISTORY_KEY, this.history);
  }
}

/* =====================================================================
 * 3. TAMPILAN (rendering UI)
 * ===================================================================== */

export interface DashboardHandlers {
  onAcknowledge(room: string): void;
  onResolve(room: string): void;
  onActivateSound(): void;
  onClearHistory(): void;
  onRefresh(): void;
  onPauseInBackgroundChange(enabled: boolean): void;
}

export interface DashboardModel {
  rooms: RoomView[];
  history: readonly AlertHistoryEntry[];
  hasData: boolean;
  connection: ConnectionState;
  lastUpdated: Date | null;
}

const VIEW_SECTIONS: Record<ViewName, string[]> = {
  dashboard: ["summary", "active", "rooms", "history"],
  rooms: ["active", "rooms"],
  history: ["history"],
  settings: ["settings"],
};

const VIEW_TITLES: Record<ViewName, string> = {
  dashboard: "Dashboard",
  rooms: "Room Monitoring",
  history: "Alert History",
  settings: "Settings",
};

const ALL_SECTIONS = ["summary", "active", "rooms", "history", "settings"];

const STATE_STYLE: Record<DeviceState, { badge: string; dot: string }> = {
  NORMAL: { badge: "bg-emerald-50 text-emerald-700 ring-emerald-600/20", dot: "bg-emerald-500" },
  ALERT: { badge: "bg-red-50 text-red-700 ring-red-600/20", dot: "bg-red-500" },
  OFFLINE: { badge: "bg-slate-100 text-slate-600 ring-slate-500/20", dot: "bg-slate-400" },
};

const HANDLING_STYLE: Record<HandlingStatus, string> = {
  WAITING: "bg-amber-50 text-amber-700 ring-amber-600/20",
  ACKNOWLEDGED: "bg-sky-50 text-sky-700 ring-sky-600/20",
  RESOLVED: "bg-emerald-50 text-emerald-700 ring-emerald-600/20",
};

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Elemen #${id} tidak ditemukan di index.html`);
  return node as T;
}

function badge(text: string, classes: string): string {
  return `<span class="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${classes}">${text}</span>`;
}

function stateBadge(state: DeviceState): string {
  const s = STATE_STYLE[state];
  const pulse =
    state === "ALERT"
      ? `<span class="relative flex h-2 w-2"><span class="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-500 opacity-75"></span><span class="relative inline-flex h-2 w-2 rounded-full bg-red-500"></span></span>`
      : `<span class="h-2 w-2 rounded-full ${s.dot}"></span>`;
  return badge(`${pulse}${state}`, s.badge);
}

function actionButtons(view: RoomView, large: boolean): string {
  const active = isCallActive(view);
  const canAck = active && view.alert?.handling === "WAITING";
  const room = esc(view.data.room);
  const size = large ? "px-5 py-3 text-base" : "px-3.5 py-2 text-sm";
  const base = `inline-flex items-center justify-center gap-2 rounded-xl font-semibold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-40 ${size}`;
  return `<div class="flex flex-wrap gap-2">
    <button type="button" data-action="acknowledge" data-room="${room}" ${canAck ? "" : "disabled"}
      class="${base} border border-navy-700 bg-white text-navy-800 hover:bg-navy-50 focus-visible:ring-navy-600">
      <i data-lucide="check" class="h-4 w-4"></i>Acknowledge</button>
    <button type="button" data-action="resolve" data-room="${room}" ${active ? "" : "disabled"}
      class="${base} bg-emerald-600 text-white hover:bg-emerald-700 focus-visible:ring-emerald-600">
      <i data-lucide="shield-check" class="h-4 w-4"></i>Resolve</button>
  </div>`;
}

export class DashboardView {
  private sound: AlarmState = { enabled: false, playing: false, error: null };
  private lastModel: DashboardModel | null = null;
  private signatures: Record<string, string> = {};

  private readonly sidebar = el<HTMLElement>("sidebar");
  private readonly overlay = el<HTMLElement>("sidebarOverlay");
  private readonly loadingBar = el<HTMLElement>("loadingBar");

  constructor(private readonly handlers: DashboardHandlers) {
    this.bindEvents();
    this.setView("dashboard");
    this.setSound(this.sound);
    refreshIcons();
  }

  /* ---------- konfigurasi tampilan ---------- */

  setApiUrl(url: string): void {
    el("settingApiUrl").textContent = url;
  }

  setPauseInBackground(enabled: boolean): void {
    el<HTMLInputElement>("settingPauseBg").checked = enabled;
  }

  setLoading(loading: boolean): void {
    this.loadingBar.classList.toggle("hidden", !loading);
    document.querySelectorAll<HTMLElement>("[data-refresh]").forEach((b) => b.classList.toggle("is-loading", loading));
  }

  showError(message: string | null): void {
    const banner = el("errorBanner");
    if (message === null) {
      banner.classList.add("hidden");
      return;
    }
    el("errorMessage").textContent = message;
    banner.classList.remove("hidden");
  }

  setSound(state: AlarmState): void {
    this.sound = state;
    const btn = el<HTMLButtonElement>("btnSound");
    const icon = state.enabled ? "volume-2" : "volume-x";
    const label = state.enabled ? "Sound Active" : "Activate Sound";
    const cls = state.enabled
      ? "bg-emerald-600 text-white hover:bg-emerald-700"
      : "bg-amber-500 text-white hover:bg-amber-600";
    this.patch("sound-btn", `${state.enabled}`, btn, () => {
      btn.className = `inline-flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold shadow-sm transition ${cls}`;
      return `<i data-lucide="${icon}" class="h-4 w-4"></i><span class="hidden sm:inline">${label}</span>`;
    });
    const status = state.error
      ? state.error
      : state.enabled
        ? state.playing
          ? "Aktif — alarm sedang berbunyi."
          : "Aktif — alarm akan berbunyi saat ada panggilan."
        : "Belum aktif — klik Activate Sound.";
    el("settingSound").textContent = status;
    if (this.lastModel) this.render(this.lastModel);
  }

  /** Dipanggil tiap detik: jam real-time dan durasi panggilan aktif. */
  tick(now: Date = new Date()): void {
    el("clockDate").textContent = now.toLocaleDateString("id-ID", {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
    });
    el("clockTime").textContent = now.toLocaleTimeString("en-GB", { hour12: false });
    document.querySelectorAll<HTMLElement>("[data-since]").forEach((node) => {
      const since = Number(node.dataset.since);
      if (Number.isFinite(since)) node.textContent = formatDuration((now.getTime() - since) / 1000);
    });
  }

  setView(view: ViewName): void {
    el("pageTitle").textContent = VIEW_TITLES[view];
    document.title = `${VIEW_TITLES[view]} · Attention Alert System`;
    const visible = new Set(VIEW_SECTIONS[view]);
    for (const name of ALL_SECTIONS) {
      document.querySelector<HTMLElement>(`[data-section="${name}"]`)?.classList.toggle("hidden", !visible.has(name));
    }
    document.querySelectorAll<HTMLElement>("[data-nav]").forEach((btn) => {
      const on = btn.dataset.nav === view;
      btn.classList.toggle("bg-white/10", on);
      btn.classList.toggle("text-white", on);
      btn.classList.toggle("text-slate-300", !on);
      btn.setAttribute("aria-current", on ? "page" : "false");
    });
    this.closeSidebar();
  }

  /* ---------- render utama ---------- */

  render(model: DashboardModel): void {
    this.lastModel = model;
    this.renderConnection(model);
    this.renderSummary(model);
    this.renderActive(model);
    this.renderRooms(model);
    this.renderHistory(model);
  }

  private renderConnection(model: DashboardModel): void {
    const pill = el("connPill");
    const time = model.lastUpdated ? formatTime(model.lastUpdated.getTime()) : "-";
    this.patch("conn", `${model.connection}|${time}`, pill, () => {
      const map: Record<ConnectionState, { text: string; cls: string; dot: string }> = {
        CONNECTING: { text: "Menghubungkan…", cls: "bg-sky-50 text-sky-700 ring-sky-600/20", dot: "bg-sky-500" },
        CONNECTED: { text: "Terhubung", cls: "bg-emerald-50 text-emerald-700 ring-emerald-600/20", dot: "bg-emerald-500" },
        ERROR: { text: "Koneksi gagal", cls: "bg-red-50 text-red-700 ring-red-600/20", dot: "bg-red-500" },
      };
      const m = map[model.connection];
      pill.className = `inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-semibold ring-1 ring-inset ${m.cls}`;
      pill.title = `Update terakhir: ${time}`;
      const icon = model.connection === "ERROR" ? "wifi-off" : "wifi";
      return `<i data-lucide="${icon}" class="h-4 w-4"></i><span class="hidden sm:inline">${m.text}</span><span class="h-2 w-2 rounded-full ${m.dot}"></span>`;
    });
    el("lastUpdated").textContent = model.lastUpdated ? `Update terakhir ${time}` : "Belum ada data";
  }

  private renderSummary(model: DashboardModel): void {
    const rooms = model.rooms;
    const known = model.hasData;
    const total = rooms.length;
    const online = rooms.filter((r) => r.data.online).length;
    const active = rooms.filter(isCallActive).length;
    const resolved = model.history.filter((h) => h.outcome === "RESOLVED").length;
    const show = (n: number): string => (known ? String(n) : "—");
    el("statTotal").textContent = show(total);
    el("statOnline").textContent = show(online);
    el("statOnlineSub").textContent = known ? `dari ${total} perangkat` : "menunggu data";
    el("statActive").textContent = show(active);
    el("statResolved").textContent = String(resolved);
    el("statActiveCard").classList.toggle("ring-2", active > 0);
    el("statActiveCard").classList.toggle("ring-red-400", active > 0);
  }

  private renderActive(model: DashboardModel): void {
    const target = el("activePanel");
    const active = model.rooms.filter(isCallActive);
    const stale = model.connection === "ERROR";
    const sig = JSON.stringify([
      model.hasData,
      stale,
      this.sound.enabled,
      this.sound.error,
      active.map((v) => [v.data.room, v.data.status, v.data.online, v.alert?.startedAt, v.alert?.handling]),
    ]);

    this.patch("active", sig, target, () => {
      if (active.length === 0) {
        if (!model.hasData) {
          return this.calmPanel("bg-slate-50 border-slate-200", "text-slate-500", "loader", "Menunggu data perangkat", "Status panggilan akan tampil setelah data pertama diterima.");
        }
        if (stale) {
          return this.calmPanel("bg-amber-50 border-amber-200", "text-amber-600", "wifi-off", "Status belum terverifikasi", "Koneksi gagal. Tidak ada panggilan pada data terakhir, namun kondisi saat ini tidak diketahui.");
        }
        return this.calmPanel("bg-emerald-50 border-emerald-200", "text-emerald-600", "shield-check", "Tidak ada panggilan aktif", "Seluruh kamar dalam kondisi aman.");
      }

      const soundWarn = !this.sound.enabled
        ? `<div class="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-red-700 px-4 py-3 text-white">
            <p class="text-sm font-semibold">${esc(this.sound.error ?? "Suara alarm belum aktif — petugas bisa melewatkan panggilan.")}</p>
            <button type="button" data-action="activate-sound" class="rounded-lg bg-white px-3 py-1.5 text-sm font-bold text-red-700 hover:bg-red-50">AKTIFKAN SUARA</button>
          </div>`
        : "";

      const cards = active
        .map((v) => {
          const a = v.alert as ActiveAlert;
          return `<article class="alert-pulse rounded-2xl border-2 border-red-400 bg-white p-5 shadow-lg sm:p-6">
            <div class="flex flex-wrap items-start justify-between gap-4">
              <div class="flex items-center gap-4">
                <div class="flex h-14 w-14 items-center justify-center rounded-2xl bg-red-600 text-white"><i data-lucide="bell-ring" class="h-7 w-7"></i></div>
                <div>
                  <p class="text-xs font-bold uppercase tracking-widest text-red-600">Panggilan darurat</p>
                  <h3 class="text-2xl font-extrabold text-navy-900 sm:text-3xl">${esc(v.data.room)}</h3>
                  <p class="text-xs text-slate-500">${esc(v.roomId)}</p>
                </div>
              </div>
              ${badge(esc(a.handling), HANDLING_STYLE[a.handling])}
            </div>
            <dl class="mt-5 grid grid-cols-2 gap-4 rounded-xl bg-red-50 p-4">
              <div><dt class="text-xs font-medium text-slate-500">Waktu panggilan</dt><dd class="text-lg font-bold text-navy-900">${formatTime(a.startedAt)}</dd></div>
              <div><dt class="text-xs font-medium text-slate-500">Durasi</dt><dd class="font-mono text-lg font-bold text-red-700" data-since="${a.startedAt}">${formatDuration((Date.now() - a.startedAt) / 1000)}</dd></div>
            </dl>
            ${
              v.data.status === "NORMAL" && v.data.online
                ? `<p class="mt-4 rounded-xl bg-amber-50 px-4 py-2 text-sm font-medium text-amber-800 ring-1 ring-amber-200">Tombol fisik sudah kembali NORMAL, tetapi alarm tetap berbunyi sampai Anda menekan Resolve.</p>`
                : !v.data.online
                  ? `<p class="mt-4 rounded-xl bg-slate-100 px-4 py-2 text-sm text-slate-700">Perangkat sedang offline. Alarm tetap aktif sampai Resolve ditekan.</p>`
                  : ""
            }
            <div class="mt-5">${actionButtons(v, true)}</div>
          </article>`;
        })
        .join("");

      return `<div class="space-y-4">${soundWarn}${stale ? this.staleNote() : ""}<div class="grid gap-4 ${active.length > 1 ? "lg:grid-cols-2" : ""}">${cards}</div></div>`;
    });
  }

  private calmPanel(box: string, iconCls: string, icon: string, title: string, text: string): string {
    return `<div class="flex items-center gap-4 rounded-2xl border p-5 ${box}">
      <i data-lucide="${icon}" class="h-9 w-9 shrink-0 ${iconCls}"></i>
      <div><p class="font-semibold text-navy-900">${title}</p><p class="text-sm text-slate-600">${text}</p></div></div>`;
  }

  private staleNote(): string {
    return `<p class="rounded-xl bg-amber-50 px-4 py-2 text-sm text-amber-800 ring-1 ring-amber-200">Koneksi gagal — data di bawah adalah status terakhir yang diketahui.</p>`;
  }

  private renderRooms(model: DashboardModel): void {
    const target = el("roomsGrid");
    const stale = model.connection === "ERROR";
    const sig = JSON.stringify([
      model.hasData,
      model.connection === "CONNECTING",
      stale,
      model.rooms.map((v) => [v.data.room, v.deviceState, v.data.status, v.data.online, v.alert?.startedAt, v.alert?.handling]),
    ]);

    this.patch("rooms", sig, target, () => {
      if (!model.hasData) {
        if (model.connection === "CONNECTING") {
          return `<div class="h-44 animate-pulse rounded-2xl bg-slate-200/70"></div>`;
        }
        return `<div class="col-span-full rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-slate-500">
          <i data-lucide="wifi-off" class="mx-auto mb-3 h-8 w-8"></i>
          <p class="font-semibold text-navy-900">Data kamar belum tersedia</p>
          <p class="text-sm">Dashboard belum berhasil membaca API. Status kamar tidak diasumsikan NORMAL.</p></div>`;
      }
      return model.rooms.map((v) => this.roomCard(v, stale)).join("");
    });
  }

  private roomCard(v: RoomView, stale: boolean): string {
    const active = isCallActive(v);
    const online = v.data.online;
    const callTime = v.deviceState === "ALERT" && v.alert ? formatTime(v.alert.startedAt) : "—";
    const border = active ? "alert-pulse border-red-400" : v.deviceState === "OFFLINE" ? "border-slate-200" : "border-slate-200";
    const iconBg =
      v.deviceState === "ALERT" ? "bg-red-100 text-red-600" : v.deviceState === "OFFLINE" ? "bg-slate-100 text-slate-500" : "bg-emerald-100 text-emerald-600";
    const handling =
      v.deviceState === "ALERT" && v.alert
        ? `<div class="flex items-center justify-between"><dt class="text-slate-500">Penanganan</dt><dd>${badge(esc(v.alert.handling), HANDLING_STYLE[v.alert.handling])}</dd></div>`
        : "";
    const note =
      active && v.data.online && v.data.status === "NORMAL"
        ? `<p class="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">Tombol fisik sudah NORMAL. Alarm tetap aktif sampai Resolve ditekan.</p>`
        : active && !v.data.online
          ? `<p class="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">Perangkat offline. Alarm tetap aktif sampai Resolve ditekan.</p>`
          : v.deviceState === "ALERT" && v.alert?.handling === "RESOLVED"
        ? `<p class="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">Sudah diselesaikan petugas. Menunggu tombol fisik kembali NORMAL.</p>`
        : v.deviceState === "OFFLINE"
          ? `<p class="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">Perangkat offline — status tombol tidak dapat dipastikan.</p>`
          : "";

    return `<article class="rounded-2xl border bg-white p-5 shadow-sm ${border} ${stale ? "opacity-75" : ""}" data-room-card="${esc(v.data.room)}">
      <div class="flex items-start justify-between gap-3">
        <div class="flex items-center gap-3">
          <div class="flex h-11 w-11 items-center justify-center rounded-xl ${iconBg}"><i data-lucide="bed-double" class="h-5 w-5"></i></div>
          <div><h3 class="font-bold text-navy-900">${esc(v.data.room)}</h3><p class="text-xs text-slate-500">${esc(v.roomId)}</p></div>
        </div>
        ${stateBadge(v.deviceState)}
      </div>
      <dl class="mt-4 space-y-2 text-sm">
        <div class="flex items-center justify-between"><dt class="text-slate-500">Perangkat</dt><dd class="font-semibold ${online ? "text-emerald-700" : "text-slate-500"}">${online ? "ONLINE" : "OFFLINE"}</dd></div>
        <div class="flex items-center justify-between"><dt class="text-slate-500">Tombol</dt><dd class="font-semibold text-navy-900">${v.data.online ? v.data.status : "—"}</dd></div>
        <div class="flex items-center justify-between"><dt class="text-slate-500">Waktu panggilan</dt><dd class="font-semibold text-navy-900">${callTime}</dd></div>
        ${handling}
      </dl>
      ${note}
      <div class="mt-4 border-t border-slate-100 pt-4">${actionButtons(v, false)}</div>
    </article>`;
  }

  private renderHistory(model: DashboardModel): void {
    const body = el("historyBody");
    const rows = model.history.slice(0, 100);
    const sig = JSON.stringify(rows.map((r) => r.id));
    this.patch("history", sig, body, () => {
      if (rows.length === 0) {
        return `<tr><td colspan="6" class="px-4 py-10 text-center text-slate-500">Belum ada riwayat panggilan di browser ini.</td></tr>`;
      }
      return rows
        .map((r, i) => {
          const status =
            r.outcome === "RESOLVED"
              ? badge("Resolved", "bg-emerald-50 text-emerald-700 ring-emerald-600/20")
              : badge("Cleared", "bg-slate-100 text-slate-600 ring-slate-500/20"); // entri lama dari versi sebelumnya
          return `<tr class="hover:bg-slate-50">
            <td class="px-4 py-3 text-slate-500">${i + 1}</td>
            <td class="px-4 py-3 font-semibold text-navy-900">${esc(r.room)}</td>
            <td class="whitespace-nowrap px-4 py-3">${formatDate(r.startedAt)}</td>
            <td class="whitespace-nowrap px-4 py-3">${formatTime(r.startedAt)}</td>
            <td class="whitespace-nowrap px-4 py-3 font-mono">${formatDuration(r.durationSec)}</td>
            <td class="px-4 py-3">${status}</td></tr>`;
        })
        .join("");
    });
  }

  /* ---------- internal ---------- */

  /** Render ulang hanya jika signature berubah (mencegah kedip & animasi ter-reset tiap polling). */
  private patch(key: string, signature: string, target: HTMLElement, build: () => string): void {
    if (this.signatures[key] === signature) return;
    this.signatures[key] = signature;
    target.innerHTML = build();
    refreshIcons();
  }

  private openSidebar(): void {
    this.sidebar.classList.remove("-translate-x-full");
    this.overlay.classList.remove("hidden");
  }

  private closeSidebar(): void {
    this.sidebar.classList.add("-translate-x-full");
    this.overlay.classList.add("hidden");
  }

  private bindEvents(): void {
    document.addEventListener("click", (event) => {
      const origin = event.target;
      if (!(origin instanceof Element)) return;

      const nav = origin.closest<HTMLElement>("[data-nav]");
      if (nav?.dataset.nav) {
        this.setView(nav.dataset.nav as ViewName);
        return;
      }

      const trigger = origin.closest<HTMLElement>("[data-action]");
      if (!trigger || (trigger as HTMLButtonElement).disabled) return;
      const room = trigger.dataset.room ?? "";
      switch (trigger.dataset.action) {
        case "acknowledge":
          this.handlers.onAcknowledge(room);
          break;
        case "resolve":
          this.handlers.onResolve(room);
          break;
        case "activate-sound":
          this.handlers.onActivateSound();
          break;
        case "clear-history":
          this.handlers.onClearHistory();
          break;
        case "refresh":
          this.handlers.onRefresh();
          break;
        case "open-sidebar":
          this.openSidebar();
          break;
        case "close-sidebar":
          this.closeSidebar();
          break;
        default:
          break;
      }
    });

    el<HTMLInputElement>("settingPauseBg").addEventListener("change", (e) => {
      this.handlers.onPauseInBackgroundChange((e.target as HTMLInputElement).checked);
    });
  }
}
