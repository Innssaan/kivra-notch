# KIVRA

Notch ala Dynamic Island untuk Windows. Duduk di tepi atas layar sebagai kapsul kecil dengan sepasang mata yang hidup, lalu membesar saat disorot mouse menjadi panel berisi media, notifikasi, todo, AI, dan lainnya.

Dibuat dengan Tauri 2 (Rust) + React + TypeScript. Ringan: saat diam bebannya sekitar 2–3 ms per detik.

## Fitur

- **Media**: lagu yang sedang diputar (Spotify, browser, dll.), sampul, kontrol, volume, dan lirik tersinkron.
- **Notifikasi**: notifikasi aplikasi lain muncul di notch, lengkap dengan ikon aslinya.
- **Todo + kalender**, pengingat, dan statistik fokus (timer Pomodoro).
- **AI (Gemini)**: tanya jawab, terjemahan, dan perintah suara ("buka Discord", "tutup Spotify", "tambah tugas…").
- **Widget**: jadwal sholat, cuaca, jam dunia, kalender Hijriah.
- **Sistem**: CPU, RAM, baterai, jaringan, dan baterai gamepad.
- **Alat**: kalkulator, riwayat clipboard, launcher aplikasi.
- **Tampilan**: 7 tema warna (Biru dongker, Hitam, Merah, Ungu, Zamrud, Senja, Grafit), posisi kiri/tengah/kanan, ukuran 60–160%, tiga gaya animasi.
- Multi-monitor, mode gaming (sembunyi saat fullscreen), shortcut global, bahasa Indonesia/Inggris, jalan otomatis saat Windows menyala.

## Pasang

Unduh `KIVRA_x.y.z_x64-setup.exe` dari halaman [Releases](../../releases), lalu jalankan.

- Installer belum ditandatangani, jadi Windows SmartScreen akan memperingatkan. Klik **More info → Run anyway**.
- Tidak perlu hak admin; terpasang per pengguna.
- Fitur AI dan suara butuh API key Gemini milikmu sendiri (gratis). Buka **Pengaturan → AI → Ambil API key gratis**. Key disimpan di Windows Credential Manager, tidak di file.

Butuh Windows 10/11 64-bit dengan WebView2 (sudah ada di Windows modern; kalau belum, installer akan mengunduhnya).

## Build dari source

Butuh [Node.js](https://nodejs.org) 20+, [Rust](https://rustup.rs) stable, dan Visual Studio Build Tools (C++).

```powershell
npm install
npm run tauri dev      # mode pengembangan
npm test               # unit test frontend
npx tauri build        # installer di src-tauri/target/release/bundle/nsis
```

## Privasi

Semua data (todo, setelan, statistik fokus) disimpan lokal di `%APPDATA%\app.kivra.desktop`. Yang keluar ke internet hanya: Gemini (kalau kamu pakai AI), cuaca (Open-Meteo), dan lirik (LRCLIB). Riwayat clipboard hanya di memori dan hilang saat KIVRA ditutup.

## Lisensi

[MIT](LICENSE)
