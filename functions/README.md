# Functions — Jembatan Digiflazz LytoosPay

Cloud Functions ini adalah satu-satunya jalur perubahan saldo di LytoosPay.
Klien (index.html) tidak bisa menulis saldo/transaksi; semua lewat fungsi ini
dengan Admin SDK. Menggantikan jembatan Google Apps Script lama.
Runtime: **Node.js 20**, firebase-functions **v2** (`onCall`/`onRequest`).

## Isi

- `digiflazzBridge` (callable, butuh login) — field `action`:
  - `order` `{ sku, tujuan, pin, clientRequestId }` — transaksi prabayar.
    **Idempoten:** refId diturunkan deterministik dari `clientRequestId`
    (satu per tampilan konfirmasi di klien); panggilan ulang mengembalikan
    transaksi yang sama tanpa memotong saldo lagi.
  - `cekTagihan` `{ sku, tujuan }` — inquiry pascabayar Digiflazz
    (`commands: "inq-pasca"`); hasil disimpan di koleksi `inquiries`
    (berlaku 15 menit) dan dikembalikan: nama pelanggan, total tagihan,
    biaya admin (harga dasar produk + markup kategori `tagihan`), total bayar.
  - `bayarTagihan` `{ inqId, pin }` — pembayaran pascabayar
    (`commands: "pay-pasca"`); saldo dipotong sebesar total tagihan +
    biaya admin; idempoten per `inqId`.
  - `cekStatus` `{ refId }` — tanya ulang status (idempoten per ref_id di
    Digiflazz); kegagalan jaringan dilaporkan terstruktur tanpa mengubah status.
  - `cekPin` `{}` → `{ sudahAda }`; `aturPin` `{ pinBaru, pinLama? }` —
    PIN disimpan sebagai hash **scrypt** di `userSecrets/{uid}` (hanya
    Admin SDK). Ganti PIN wajib PIN lama; 5× salah → kunci 15 menit.
    PIN lama format SHA-256 di dokumen users dimigrasikan otomatis.
  - `approveDeposit` / `rejectDeposit` `{ depositId }` (admin) — baca+ubah
    status atomik dalam transaksi Firestore.
  - `saldoProvider` `{}` (admin) — cek saldo Digiflazz dengan
    `cmd: "deposit"`; rc selain `00` dikembalikan sebagai error yang jelas.
- `digiflazzWebhook` (HTTP) — callback status dari Digiflazz, diverifikasi
  HMAC-SHA1 (`x-hub-signature`) memakai `webhookSecret` di `config/provider`.
- Normalisasi status memakai string status **dan** rc Digiflazz:
  `00` Sukses, `03` Pending, kode penolakan lain → Gagal (+ refund).
- `lib-murni.js` — logika murni (harga jual/markup, total pascabayar,
  validasi nomor, deteksi operator, tanda tangan Digiflazz, hash PIN
  server, normalisasi status & inquiry) — diuji di `tests/smoke.test.js`.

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
firebase use <project-id-anda>       # contoh penjual: lytoospay-66a22
cd functions && npm install && cd ..
firebase deploy --only functions,firestore
```

(`firestore` sekaligus men-deploy rules + `firestore.indexes.json` —
indeks komposit uid+dibuatPada untuk riwayat & deposit.)

Fungsi ter-deploy di region bawaan `us-central1` — klien memanggil region
yang sama, jadi tidak ada pengaturan tambahan.

## Setelah deploy

1. Di aplikasi: masuk sebagai pemilik → menu Profil → **Panel Admin** →
   tab **Pengaturan** → isi username + API key Digiflazz, mode `live`,
   dan (opsional) webhook secret dari panel Digiflazz. API key & secret
   bersifat **write-only**: tidak pernah ditampilkan kembali di formulir.
2. Daftarkan URL webhook di panel Digiflazz:
   `https://us-central1-<project-id-anda>.cloudfunctions.net/digiflazzWebhook`
   dengan secret yang sama seperti langkah 1.
3. Uji satu transaksi nominal terkecil, lalu cek statusnya di tab Transaksi.
   Uji juga satu tagihan pascabayar (menu Tagihan) dalam mode demo/live.
