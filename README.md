# Toko Topup (LANZ STORE ID API)

Jalankan (butuh Node.js 18+, tanpa npm install):

    npm start

- Toko:  http://localhost:3000
- Admin: http://localhost:3000/admin  (password = ADMIN_PASSWORD di file .env)

Alur: pelanggan pilih layanan -> bayar QRIS (QRISGO) -> server cek status ke gateway -> jika lunas otomatis kirim ke API LANZ (Saldo LS terpotong).
Daftarkan IP server di whitelist akun QRISGO (maks 2 IP), kalau tidak gateway menolak dengan "IP Tidak Diizinkan".
Profit diatur di admin > Atur profit (default, per jenis) dan admin > Katalog (per layanan).
Jangan commit file .env. Untuk online, jalankan di VPS/hosting Node.js dan pasang HTTPS.
