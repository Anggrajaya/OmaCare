# Attention Alert System

Dashboard pemantauan tombol darurat kamar panti jompo (ESP32 -> Blynk -> Google Apps Script -> Dashboard).

## Menjalankan
1. `npm install`
2. `npm run build`   (TypeScript -> dist/*.js; wajib sebelum membuka halaman)
3. `npm start`       (server lokal, buka http://localhost:5173)

Jangan buka index.html lewat file:// karena ES module diblokir browser.
URL API ada di `src/api.ts` (konstanta `API_URL`). Ganti `assets/alarm.mp3` dengan suara alarm pilihan Anda jika perlu.
