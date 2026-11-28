export const ALARM_SRC = "assets/alarm.mp3";
/**
 * Mengatur alarm suara memakai HTML Audio API.
 * - Browser wajib mendapat interaksi pengguna dulu -> enable() dipanggil dari klik tombol.
 * - sync(jumlahPanggilanAktif) dipanggil setiap render; alarm hanya mulai/berhenti saat
 *   kondisinya berubah, sehingga tidak diputar ulang pada tiap polling.
 */
export class AlarmController {
    onChange;
    audio;
    enabled = false;
    playing = false;
    starting = false;
    activeCount = 0;
    error = null;
    constructor(onChange, src = ALARM_SRC) {
        this.onChange = onChange;
        this.audio = new Audio(src);
        this.audio.loop = true;
        this.audio.preload = "auto";
    }
    getState() {
        return { enabled: this.enabled, playing: this.playing, error: this.error };
    }
    /** Harus dipanggil dari event klik pengguna. */
    async enable() {
        try {
            await this.audio.play();
            this.enabled = true;
            this.error = null;
            if (this.activeCount > 0) {
                this.playing = true; // sudah ada panggilan aktif, biarkan terus berbunyi
            }
            else {
                this.audio.pause();
                this.audio.currentTime = 0;
            }
        }
        catch (err) {
            this.enabled = false;
            this.playing = false;
            this.error = this.describeError(err);
        }
        this.emit();
    }
    disable() {
        this.enabled = false;
        this.stop();
    }
    /** Sinkronkan alarm dengan jumlah panggilan aktif saat ini. */
    sync(activeCount) {
        this.activeCount = activeCount;
        if (!this.enabled)
            return;
        if (activeCount > 0 && !this.playing && !this.starting) {
            void this.start();
        }
        else if (activeCount === 0 && (this.playing || this.starting)) {
            this.stop();
        }
    }
    async start() {
        this.starting = true;
        try {
            await this.audio.play();
            if (this.activeCount === 0) {
                this.stop(); // panggilan selesai saat audio baru mulai
            }
            else {
                this.playing = true;
                this.error = null;
            }
        }
        catch (err) {
            if (!(err instanceof DOMException && err.name === "AbortError")) {
                this.playing = false;
                this.enabled = false;
                this.error = this.describeError(err);
            }
        }
        finally {
            this.starting = false;
            this.emit();
        }
    }
    stop() {
        this.audio.pause();
        this.audio.currentTime = 0;
        this.playing = false;
        this.emit();
    }
    describeError(err) {
        if (err instanceof DOMException && err.name === "NotSupportedError") {
            return `File ${ALARM_SRC} tidak ditemukan atau formatnya tidak didukung.`;
        }
        return "Browser memblokir suara. Klik Activate Sound lagi.";
    }
    emit() {
        this.onChange(this.getState());
    }
}
//# sourceMappingURL=alarm.js.map