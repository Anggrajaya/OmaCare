/** === KONFIGURASI API: ganti URL ini dengan URL Web App Google Apps Script Anda === */
export const API_URL = "https://script.google.com/macros/s/AKfycbwbNR2hzOsRO3Mq7mLRCqcX-aAfEnfNctMGvSgogGW8ETraOpZ9KMTYBa6pxVErjnJNag/exec";
const REQUEST_TIMEOUT_MS = 10_000;
export class ApiError extends Error {
    constructor(message) {
        super(message);
        this.name = "ApiError";
    }
}
function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
function parseBoolean(value) {
    if (typeof value === "boolean")
        return value;
    if (typeof value === "string") {
        const v = value.trim().toLowerCase();
        if (v === "true")
            return true;
        if (v === "false")
            return false;
    }
    return null;
}
/** Validasi satu objek kamar. Melempar ApiError jika format tidak sesuai. */
export function parseRoomData(raw) {
    if (!isRecord(raw))
        throw new ApiError("Data kamar bukan objek JSON.");
    if (typeof raw.room !== "string" || raw.room.trim() === "") {
        throw new ApiError('Field "room" wajib berupa teks.');
    }
    const status = typeof raw.status === "string" ? raw.status.trim().toUpperCase() : "";
    if (status !== "NORMAL" && status !== "ALERT") {
        throw new ApiError(`Field "status" tidak valid: ${String(raw.status)} (harus NORMAL atau ALERT).`);
    }
    const online = parseBoolean(raw.online);
    if (online === null)
        throw new ApiError('Field "online" wajib berupa true/false.');
    return { room: raw.room.trim(), status, online };
}
/**
 * Menerima satu objek kamar (versi 1 kamar), array objek, atau { rooms: [...] }
 * (versi 20 kamar), lalu mengembalikannya sebagai array RoomData.
 */
export function parseDashboardResponse(raw) {
    if (isRecord(raw) && typeof raw.error === "string") {
        throw new ApiError(`API mengembalikan error: ${raw.error}`);
    }
    if (Array.isArray(raw))
        return raw.map(parseRoomData);
    if (isRecord(raw) && Array.isArray(raw.rooms))
        return raw.rooms.map(parseRoomData);
    return [parseRoomData(raw)];
}
/** Satu request GET ke Google Apps Script (tanpa header kustom agar tidak memicu CORS preflight). */
export async function fetchRoomData() {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
        const response = await fetch(API_URL, {
            method: "GET",
            cache: "no-store",
            redirect: "follow",
            signal: controller.signal,
        });
        if (!response.ok)
            throw new ApiError(`Server merespons HTTP ${response.status}.`);
        const text = await response.text();
        let json;
        try {
            json = JSON.parse(text);
        }
        catch {
            throw new ApiError('Respons bukan JSON valid. Pastikan Web App di-deploy dengan akses "Anyone" dan URL berakhiran /exec.');
        }
        return parseDashboardResponse(json);
    }
    catch (err) {
        if (err instanceof ApiError)
            throw err;
        if (err instanceof DOMException && err.name === "AbortError") {
            throw new ApiError(`Permintaan melebihi batas waktu ${REQUEST_TIMEOUT_MS / 1000} detik.`);
        }
        if (!navigator.onLine)
            throw new ApiError("Perangkat tidak terhubung ke internet.");
        throw new ApiError("Tidak dapat menghubungi Google Apps Script (jaringan/CORS/URL salah).");
    }
    finally {
        window.clearTimeout(timer);
    }
}
//# sourceMappingURL=api.js.map