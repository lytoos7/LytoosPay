# LytoosPay

Aplikasi web agen pulsa & PPOB (pulsa, paket data, token PLN, e-wallet,
tagihan, voucher game, dll.) berbasis satu file `index.html` — tanpa proses
build, siap tayang di GitHub Pages, dan dapat dipasang sebagai aplikasi
(PWA) di Android dan iOS.

**Live:** https://lytoos7.github.io/LytoosPay/

## Fitur

**Pengunjung (belum login)**
- Halaman publik: penjelasan layanan, keunggulan, kategori produk, cara
  kerja deposit & transaksi, FAQ, kontak admin WhatsApp, footer.
- Halaman Syarat & Ketentuan, Kebijakan Privasi, dan Bantuan di dalam
  aplikasi; meta SEO + Open Graph.

**Pengguna**
- Login Google, Facebook, atau nomor HP (OTP SMS).
- Katalog 300+ produk per kategori & operator, deteksi operator otomatis
  dari nomor tujuan, harga jual transparan (modal + markup).
- Pembelian aman: konfirmasi rincian → PIN transaksi 6 digit → diproses
  server (`digiflazzBridge`) → status Sukses/Pending/Gagal + SN asli.
  Order bersifat idempoten: klik ganda / retry tidak memotong saldo dua kali.
- Tagihan pascabayar dua tahap: **Cek Tagihan** menampilkan nama pelanggan,
  total tagihan asli, dan biaya admin → konfirmasi → **Bayar** memotong
  saldo sebesar total tagihan + biaya admin (markup kategori tagihan).
- Deposit saldo: buat permintaan → transfer/QRIS → tandai sudah bayar →
  admin menyetujui → saldo masuk. Minimal Rp 10.000.
- Riwayat & struk digital tersimpan di server (Firestore), dapat dibagikan
  dan dicetak; tombol Cek Status untuk transaksi pending.
- Refund otomatis: transaksi yang dinyatakan Gagal oleh provider
  mengembalikan saldo penuh.

**Admin (Panel Admin di menu Profil)**
- Ringkasan: deposit menunggu, jumlah pengguna, transaksi hari ini, saldo
  Digiflazz.
- Deposit: setujui (saldo pengguna bertambah lewat server) / tolak.
- Produk: tambah/ubah/hapus, harga modal, aktif/nonaktif.
- Markup per kategori (persen atau nominal) yang membentuk harga jual.
- Daftar pengguna + saldo, semua transaksi.
- Pengaturan: rekening/QRIS tujuan deposit, WhatsApp admin, kredensial
  Digiflazz + mode Demo/Live, daftar UID admin.

## Model keamanan saldo

Saldo **tidak bisa ditulis dari klien** — diatur di `firestore.rules`:

- `users/{uid}`: pemilik hanya boleh mengubah field profil (`nama`,
  `username`, `gender`, `alamat`, `fotoUrl`); rules mengunci
  nilai `saldo` agar tidak berubah oleh tulis klien mana pun. Akun baru
  hanya boleh lahir dengan saldo 0.
- `userSecrets/{uid}`: hash PIN transaksi (scrypt) — klien tidak punya
  akses sama sekali; hanya Cloud Function. Ganti PIN wajib PIN lama;
  5× salah PIN mengunci verifikasi selama 15 menit.
- `config/public`: ringkasan aman yang boleh dibaca tanpa login
  (`waAdmin`, `providerLive`) untuk tombol WhatsApp landing & status demo.
- `deposits/{id}`: pengguna membuat permintaan berstatus `pending`
  (nominal Rp 10.000–10.000.000) dan hanya boleh menandai "sudah bayar".
  Perubahan status hanya oleh Cloud Function saat admin approve/reject.
- `transactions/{id}`: klien tidak bisa menulis sama sekali; hanya Cloud
  Function (Admin SDK).
- `config/provider` (kredensial Digiflazz): klien tidak punya akses sama
  sekali — hanya Cloud Function (Admin SDK) yang membaca & menulisnya.
  Panel Admin memakai aksi server `statusProvider`/`simpanProvider`,
  jadi nilai API key & webhook secret tidak pernah sampai ke browser.
  `config/admin`: daftar UID admin.
- Satu-satunya pengubah saldo adalah Cloud Function `digiflazzBridge`:
  potong saat order, refund saat provider menyatakan gagal, tambah saat
  deposit disetujui. Semua tercatat di koleksi `transactions`/`deposits`.

PIN transaksi disimpan sebagai hash **scrypt** di server (`userSecrets`),
diverifikasi hanya oleh Cloud Function — PIN asli tidak pernah disimpan
dan hash-nya tidak pernah dikirim ke aplikasi klien. (PIN lama format
SHA-256 dari versi sebelumnya diverifikasi sekali lalu otomatis
dimigrasikan ke format server saat transaksi pertama.)

## Arsitektur

- `index.html` — seluruh aplikasi (tampilan, gaya, logika klien).
- `app-config.js` — konfigurasi Firebase web (terpisah dari kode;
  pembeli menggantinya dengan proyek Firebase sendiri).
- `functions/` — Cloud Functions v2 (Node.js 20) `digiflazzBridge`
  (callable: order, cekTagihan, bayarTagihan, cekStatus, cekPin, aturPin,
  approveDeposit, rejectDeposit, saldoProvider, statusProvider,
  simpanProvider) dan `digiflazzWebhook`
  (callback Digiflazz, verifikasi HMAC-SHA1).
  Lihat `functions/README.md` untuk langkah deploy. Menggantikan jembatan
  Google Apps Script lama (sudah tidak dipakai).
- `firestore.rules` — aturan akses + model keamanan saldo di atas.
- `firestore.indexes.json` — indeks komposit (uid + dibuatPada desc)
  untuk riwayat transaksi & deposit.
- `scripts/seed-products.js` — isi katalog Firestore dari
  `data/products.json` memakai Admin SDK (ID dokumen = SKU).
- `manifest.webmanifest`, `sw.js`, `icon-pwa/` — lapisan PWA.
- `data/products.json` — benih katalog (308 produk; ID dokumen = SKU).
- `tests/smoke.test.js` — uji asap fungsi murni: `node tests/smoke.test.js`.
- `logo/`, `icon/`, `banner*.png` — aset gambar.

**Mode DEMO:** selama `config/provider` belum diisi kredensial Digiflazz
atau mode bukan `live`, semua transaksi adalah simulasi berlabel jelas
"MODE DEMO" (SN diawali `DEMO`, saldo tetap dipotong mengikuti alur asli;
nomor berakhiran `999` disimulasikan gagal untuk uji refund). Aplikasi
aman didemokan/dijual sebelum pemilik punya akun Digiflazz.

## Memasang di HP (pengguna akhir)

- **Android (Chrome):** buka situs → tombol "Pasang Aplikasi di HP" (di
  halaman masuk / Profil / Bantuan) → "Instal". Atau menu ⋮ Chrome →
  "Instal aplikasi".
- **iPhone/iPad (Safari):** buka situs → tombol Bagikan → "Tambahkan ke
  Layar Utama" → "Tambah".
- Ikon LytoosPay muncul di layar utama dan berjalan layar penuh seperti
  aplikasi biasa. Jalur lanjutan ke Play Store/App Store (TWA/Capacitor
  dari PWA yang sama) adalah langkah pemilik berikutnya bila dibutuhkan.

## Langkah pemilik (sekali saja)

1. **Upgrade Firebase ke plan Blaze** — syarat Cloud Functions. Tanpa
   Blaze, Auth + Firestore + Pages tetap jalan tetapi tombol beli tidak
   dapat memproses (fungsi belum ter-deploy).
2. Deploy: `firebase deploy --only functions,firestore`
   (rules + indeks + functions sekaligus; detail di `functions/README.md`).
3. **Jadikan diri admin:** Firebase Console → Authentication → salin UID
   akunmu → Firestore → buat dokumen `config/admin` berisi
   `{ uids: ["UID-KAMU"] }`. Setelah itu Panel Admin muncul di menu Profil
   dan daftar admin bisa dikelola dari aplikasi.
4. **Atur pembayaran:** Panel Admin → Pengaturan → isi rekening tujuan,
   URL gambar QRIS, dan nomor WhatsApp admin.
5. **Akun Digiflazz:** daftar di digiflazz.com, isi deposit, ambil
   username + API key production → Panel Admin → Pengaturan → isi
   kredensial, ubah mode ke **Live**. Cocokkan SKU katalog dengan pricelist
   Digiflazz (SKU yang tidak ada di pricelist ditolak provider). Harga
   tagihan pascabayar pada benih adalah biaya admin; nominal akhir
   mengikuti tagihan asli provider.
6. (Opsional) Daftarkan webhook di panel Digiflazz ke
   `https://us-central1-lytoospay-66a22.cloudfunctions.net/digiflazzWebhook`
   dengan secret yang sama seperti di Pengaturan.

## Panduan instalasi pembeli (proyek Firebase sendiri)

Untuk memakai LytoosPay dengan merek & data Anda sendiri:

1. **Buat proyek Firebase** di https://console.firebase.google.com
   (plan Blaze diperlukan agar Cloud Functions bisa berjalan).
2. **Aktifkan Authentication** → Sign-in method: **Google**, **Facebook**
   (isi App ID/Secret aplikasi Facebook Anda), dan **Phone**.
3. **Buat Firestore Database** (mode produksi).
4. **Daftarkan Web App** di Project settings → Your apps → Web, lalu salin
   seluruh nilai konfigurasinya ke **`app-config.js`** (ganti nilai bawaan
   proyek demo penjual di berkas itu).
5. **Deploy backend** dari folder repo ini:
   ```bash
   npm install -g firebase-tools
   firebase login
   firebase use <project-id-anda>
   cd functions && npm install && cd ..
   firebase deploy --only functions,firestore
   ```
6. **Isi katalog produk:** unduh kunci service account (Project settings →
   Service accounts → Generate new private key), lalu:
   ```bash
   npm install firebase-admin
   GOOGLE_APPLICATION_CREDENTIALS=/path/ke/kunci.json node scripts/seed-products.js
   ```
   (Jangan pernah membagikan / meng-commit berkas kunci itu.)
7. **Jadikan diri Anda admin:** masuk ke aplikasi dengan akun Anda →
   Firebase Console → Authentication → salin UID Anda → Firestore → buat
   dokumen `config/admin` berisi `{ uids: ["UID-ANDA"] }`. Panel Admin akan
   muncul di menu Profil.
8. **Atur pembayaran & provider** di Panel Admin → Pengaturan: rekening/
   QRIS tujuan deposit, WhatsApp admin, lalu kredensial Digiflazz + mode
   Live bila sudah punya akun Digiflazz (selama belum, aplikasi berjalan
   dalam MODE DEMO yang aman untuk dicoba).
9. **Tayangkan aplikasinya:** repo ini siap GitHub Pages (Settings → Pages
   → branch `main`), atau hosting statis apa pun — cukup berkas
   `index.html`, `app-config.js`, `sw.js`, `manifest.webmanifest`, folder
   `icon/`, `icon-pwa/`, `logo/`, dan `banner*.png`.

## Menjalankan lokal

```bash
python3 -m http.server 8000
# buka http://localhost:8000
node tests/smoke.test.js   # uji asap fungsi murni
```

## Database (Firestore)

Koleksi `products` diisi dari `data/products.json` (308 produk) memakai
`scripts/seed-products.js` — ID dokumen = SKU huruf besar, konsisten.
(Di deployment lama penjual masih ada 2 dokumen warisan ber-ID huruf kecil
`s5`, `s10`; aplikasi men-dedupe tampilannya per SKU, dan Panel Admin
mengedit dokumen lama pada ID yang sama tanpa membuat duplikat.) Untuk
memperbarui massal, sunting `data/products.json` lalu jalankan seed lagi —
field: `sku`, `nama_produk`, `provider`, `kategori`, `harga`
(harga modal — harga jual dibentuk markup; khusus kategori `tagihan`,
`harga` adalah biaya admin dasar karena nominal tagihan mengikuti
provider).

> Catatan riwayat: riwayat transaksi versi lama tersimpan di localStorage
> perangkat dan tidak dimigrasikan; riwayat baru tersimpan di Firestore
> koleksi `transactions` per pengguna.
