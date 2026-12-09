# Functions — Jembatan Digiflazz LytoosPay

Cloud Functions ini adalah satu-satunya jalur perubahan saldo di LytoosPay.
Klien (index.html) tidak bisa menulis saldo/transaksi; semua lewat fungsi ini
dengan Admin SDK. Menggantikan jembatan Google Apps Script lama.

## Isi

- `digiflazzBridge` (callable, butuh login) — field `action`:
  `order`, `cekStatus`, `approveDeposit`, `rejectDeposit`, `saldoProvider`.
- `digiflazzWebhook` (HTTP) — callback status dari Digiflazz, diverifikasi
  HMAC-SHA1 (`x-hub-signature`) memakai `webhookSecret` di `config/provider`.
- `lib-murni.js` — logika murni (harga jual/markup, validasi nomor, deteksi
  operator, tanda tangan Digiflazz, hash PIN) — diuji di `tests/smoke.test.js`.

## Mode DEMO

Bila dokumen `config/provider` belum ada, kosong, atau `mode` bukan `live`,
semua order berjalan sebagai simulasi berlabel **MODE DEMO** (dokumen
transaksi berfield `demo: true`, SN diawali `DEMO`). Saldo tetap dipotong
seperti alur asli agar pemilik bisa mendemokan aplikasi secara utuh;
nomor tujuan berakhiran `999` disimulasikan **Gagal** untuk mendemokan
refund otomatis.

## Langkah deploy (pemilik)

Prasyarat jujur: **Cloud Functions butuh Firebase plan Blaze** (pay as you
go). Tanpa upgrade ke Blaze, `firebase deploy --only functions` akan gagal.
Plan Spark tetap cukup untuk Auth + Firestore + GitHub Pages saja.

```bash
npm install -g firebase-tools        # bila belum ada
firebase login
cd <folder repo ini>
firebase use lytoospay-66a22
cd functions && npm install && cd ..
firebase deploy --only functions,firestore:rules
```

Fungsi ter-deploy di region bawaan `us-central1` — klien memanggil region
yang sama, jadi tidak ada pengaturan tambahan.

## Setelah deploy

1. Di aplikasi: masuk sebagai pemilik → menu Profil → **Panel Admin** →
   tab **Pengaturan** → isi username + API key Digiflazz, mode `live`,
   dan (opsional) webhook secret dari panel Digiflazz.
2. Daftarkan URL webhook di panel Digiflazz:
   `https://us-central1-lytoospay-66a22.cloudfunctions.net/digiflazzWebhook`
   dengan secret yang sama seperti langkah 1.
3. Uji satu transaksi nominal terkecil, lalu cek statusnya di tab Transaksi.
