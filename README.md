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
  `username`, `gender`, `alamat`, `pinHash`, `fotoUrl`); rules mengunci
  nilai `saldo` agar tidak berubah oleh tulis klien mana pun. Akun baru
  hanya boleh lahir dengan saldo 0.
- `deposits/{id}`: pengguna membuat permintaan berstatus `pending`
  (nominal Rp 10.000–10.000.000) dan hanya boleh menandai "sudah bayar".
  Perubahan status hanya oleh Cloud Function saat admin approve/reject.
- `transactions/{id}`: klien tidak bisa menulis sama sekali; hanya Cloud
  Function (Admin SDK).
- `config/provider` (kredensial Digiflazz): hanya admin.
  `config/admin`: daftar UID admin.
- Satu-satunya pengubah saldo adalah Cloud Function `digiflazzBridge`:
  potong saat order, refund saat provider menyatakan gagal, tambah saat
  deposit disetujui. Semua tercatat di koleksi `transactions`/`deposits`.

PIN transaksi disimpan sebagai hash SHA-256 dari `pin:uid` — PIN asli
tidak pernah disimpan.

## Arsitektur

- `index.html` — seluruh aplikasi (tampilan, gaya, logika klien).
- `functions/` — Cloud Functions `digiflazzBridge` (callable: order,
  cekStatus, approveDeposit, rejectDeposit, saldoProvider) dan
  `digiflazzWebhook` (callback Digiflazz, verifikasi HMAC-SHA1).
  Lihat `functions/README.md` untuk langkah deploy. Menggantikan jembatan
  Google Apps Script lama (sudah tidak dipakai).
- `firestore.rules` — aturan akses + model keamanan saldo di atas.
- `manifest.webmanifest`, `sw.js`, `icon-pwa/` — lapisan PWA.
- `data/products.json` — benih katalog (306 produk; ID dokumen = SKU).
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
2. Deploy: `firebase deploy --only functions,firestore:rules`
   (detail di `functions/README.md`).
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

## Menjalankan lokal

```bash
python3 -m http.server 8000
# buka http://localhost:8000
node tests/smoke.test.js   # uji asap fungsi murni
```

## Database (Firestore)

Koleksi `products` sudah diisi: 308 dokumen (306 dari `data/products.json`
+ 2 dokumen lama pemilik `s5`, `s10`). Untuk memperbarui massal, sunting
`data/products.json` lalu impor kembali dengan field `sku`, `nama_produk`,
`provider`, `kategori`, `harga` (harga modal — harga jual dibentuk markup).

> Catatan riwayat: riwayat transaksi versi lama tersimpan di localStorage
> perangkat dan tidak dimigrasikan; riwayat baru tersimpan di Firestore
> koleksi `transactions` per pengguna.
