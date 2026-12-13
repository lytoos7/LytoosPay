"use strict";
/*
 * Uji asap LytoosPay — fungsi murni (tanpa Firebase, tanpa jaringan).
 * Jalankan: node tests/smoke.test.js
 * Menguji functions/lib-murni.js DAN blok LP_PURE di index.html agar
 * logika server dan tampilan klien tidak pernah berbeda rumus.
 */
const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const M = require("../functions/lib-murni");

let lolos = 0;
function cek(nama, fn) {
  try { fn(); lolos++; console.log("  ✓ " + nama); }
  catch (e) { console.error("  ✗ " + nama + " -> " + e.message); process.exitCode = 1; }
}

/* ---- Ambil blok LP_PURE dari index.html ---- */
const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const awal = html.indexOf("/* LP_PURE_START");
const akhir = html.indexOf("/* LP_PURE_END */");
assert(awal !== -1 && akhir !== -1, "Penanda LP_PURE tidak ditemukan di index.html");
const kodeKlien = html.slice(awal, akhir);
const K = new Function(kodeKlien + "\nreturn { formatRupiah, hitungHargaJual, normalisasiNomor, deteksiOperator, validasiNomorTujuan, cocokPencarianProduk, cocokFrasaKamus, produkSaldoNominal, produkMasukKelompok, buatKelompokProduk, saringIndeksProduk, kodeTampil, kodeTampilDaftar, esc, bandingProduk };")();

console.log("== lib-murni (server) ==");
cek("formatRupiah dasar", () => {
  assert.strictEqual(M.formatRupiah(16000), "Rp 16.000");
  assert.strictEqual(M.formatRupiah(0), "Rp 0");
  assert.strictEqual(M.formatRupiah(1002500), "Rp 1.002.500");
});
cek("markup persen", () => {
  assert.strictEqual(M.hitungHargaJual(10000, { default: { tipe: "persen", nilai: 10 } }, "pulsa"), 11000);
  assert.strictEqual(M.hitungHargaJual(24500, { default: { tipe: "persen", nilai: 5 } }, "pulsa"), 25725);
});
cek("markup nominal & override per kategori", () => {
  const map = { default: { tipe: "persen", nilai: 10 }, pulsa: { tipe: "nominal", nilai: 500 } };
  assert.strictEqual(M.hitungHargaJual(10000, map, "pulsa"), 10500);
  assert.strictEqual(M.hitungHargaJual(10000, map, "game"), 11000);
});
cek("tanpa markup -> harga modal", () => {
  assert.strictEqual(M.hitungHargaJual(7000, {}, "pulsa"), 7000);
  assert.strictEqual(M.hitungHargaJual(7000, null, "pulsa"), 7000);
});
cek("normalisasi nomor", () => {
  assert.strictEqual(M.normalisasiNomor("+62 812-3456-7890"), "081234567890");
  assert.strictEqual(M.normalisasiNomor("0812 3456"), "08123456");
});
cek("deteksi operator", () => {
  assert.strictEqual(M.deteksiOperator("081234567890").id, "telkomsel");
  assert.strictEqual(M.deteksiOperator("085712345678").id, "indosat");
  assert.strictEqual(M.deteksiOperator("089612345678").id, "tri");
  assert.strictEqual(M.deteksiOperator("083812345678").id, "axis");
  assert.strictEqual(M.deteksiOperator("088112345678").id, "smartfren");
  assert.strictEqual(M.deteksiOperator("021123456"), null);
});
cek("validasi nomor per kategori", () => {
  assert.strictEqual(M.validasiNomorTujuan("081234567890", "pulsa").ok, true);
  assert.strictEqual(M.validasiNomorTujuan("+6281234567890", "internet").nomor, "081234567890");
  assert.strictEqual(M.validasiNomorTujuan("12345", "pulsa").ok, false);
  assert.strictEqual(M.validasiNomorTujuan("", "pulsa").ok, false);
  assert.strictEqual(M.validasiNomorTujuan("123456789012", "token_pln").ok, true);
  assert.strictEqual(M.validasiNomorTujuan("123", "token_pln").ok, false);
  assert.strictEqual(M.validasiNomorTujuan("123456789012", "token_gas").ok, true);
  assert.strictEqual(M.validasiNomorTujuan("123", "token_gas").ok, false);
  // Batas panjang nomor meter token gas: 7/17 ditolak, 8/16 diterima, huruf ditolak.
  assert.strictEqual(M.validasiNomorTujuan("1234567", "token_gas").ok, false);
  assert.strictEqual(M.validasiNomorTujuan("12345678", "token_gas").ok, true);
  assert.strictEqual(M.validasiNomorTujuan("1234567890123456", "token_gas").ok, true);
  assert.strictEqual(M.validasiNomorTujuan("12345678901234567", "token_gas").ok, false);
  assert.strictEqual(M.validasiNomorTujuan("abc12345678", "token_gas").ok, false);
  // DANA Bebas Nominal (tagihan/ewallet_bebas): nomor HP ternormalisasi, huruf ditolak.
  assert.strictEqual(M.validasiNomorTujuan("+6281234567890", "tagihan", "ewallet_bebas").nomor, "081234567890");
  assert.strictEqual(M.validasiNomorTujuan("0812-3456-7890", "tagihan", "ewallet_bebas").nomor, "081234567890");
  assert.strictEqual(M.validasiNomorTujuan("0812abc3456789", "tagihan", "ewallet_bebas").ok, false);
  assert.strictEqual(M.validasiNomorTujuan("123456789012", "tagihan", "pdam").ok, true);
  assert.strictEqual(M.validasiNomorTujuan("userML123", "game").ok, true);
  assert.strictEqual(M.validasiNomorTujuan("ab", "game").ok, false);
});
cek("validasi ewallet & voucher dilonggarkan (ID non-08 diterima)", () => {
  // Nomor HP tetap jalan untuk e-wallet.
  assert.strictEqual(M.validasiNomorTujuan("081234567890", "ewallet").ok, true);
  assert.strictEqual(M.validasiNomorTujuan("+6281234567890", "ewallet").nomor, "081234567890");
  // ID Maxim / akun non-08 diterima.
  assert.strictEqual(M.validasiNomorTujuan("MAXDRV-8899", "ewallet").ok, true);
  // Kode voucher alfanumerik diterima; terlalu pendek ditolak.
  assert.strictEqual(M.validasiNomorTujuan("VCHR-2026-OK", "voucher").ok, true);
  assert.strictEqual(M.validasiNomorTujuan("ab", "voucher").ok, false);
  assert.strictEqual(M.validasiNomorTujuan("kode spasi panjang", "voucher").nomor, "kodespasipanjang");
});
cek("tanda tangan Digiflazz = md5(username+apikey+refId)", () => {
  // md5("abc") adalah vektor uji yang dikenal publik.
  assert.strictEqual(M.buatSignDigiflazz("a", "b", "c"), "900150983cd24fb0d6963f7d28e17f72");
  assert.strictEqual(M.buatSignSaldoDigiflazz("a", "b"), M.buatSignDigiflazz("a", "b", "depo"));
});
cek("hash PIN server (scrypt): buat & verifikasi", () => {
  const salt = "00112233445566778899aabbccddeeff";
  const h = M.buatHashPinServer("123456", "uid-1", salt);
  assert(h.startsWith("scrypt$" + salt + "$"), "format hash harus scrypt$salt$hash");
  assert.strictEqual(M.verifikasiPinServer("123456", "uid-1", h), true);
  assert.strictEqual(M.verifikasiPinServer("654321", "uid-1", h), false);
  assert.strictEqual(M.verifikasiPinServer("123456", "uid-2", h), false);
  assert.strictEqual(M.verifikasiPinServer("123456", "uid-1", "bukan-hash"), false);
  assert.strictEqual(M.verifikasiPinServer("123456", "uid-1", ""), false);
  // Salt acak: dua hash untuk PIN sama berbeda, keduanya terverifikasi.
  const h2 = M.buatHashPinServer("123456", "uid-1");
  assert.notStrictEqual(h2, h);
  assert.strictEqual(M.verifikasiPinServer("123456", "uid-1", h2), true);
});
cek("hash PIN legacy = sha256(pin:uid) untuk migrasi", () => {
  const harap = crypto.createHash("sha256").update("123456:uid-1").digest("hex");
  assert.strictEqual(M.hashPinLegacy("123456", "uid-1"), harap);
});
cek("normalisasi status provider (string saja)", () => {
  assert.strictEqual(M.normalisasiStatusDigiflazz("Sukses"), "Sukses");
  assert.strictEqual(M.normalisasiStatusDigiflazz("Gagal"), "Gagal");
  assert.strictEqual(M.normalisasiStatusDigiflazz("Pending"), "Pending");
  assert.strictEqual(M.normalisasiStatusDigiflazz(""), "Pending");
});
cek("normalisasi status memakai rc Digiflazz", () => {
  assert.strictEqual(M.normalisasiStatusDigiflazz("", "00"), "Sukses");
  assert.strictEqual(M.normalisasiStatusDigiflazz("Pending", "00"), "Sukses");
  assert.strictEqual(M.normalisasiStatusDigiflazz("", "03"), "Pending");
  assert.strictEqual(M.normalisasiStatusDigiflazz("Pending", "03"), "Pending");
  // Kode penolakan final yang jelas (tanpa string status) -> Gagal (refund).
  assert.strictEqual(M.normalisasiStatusDigiflazz("", "41"), "Gagal");
  assert.strictEqual(M.normalisasiStatusDigiflazz("", "44"), "Gagal");
  assert.strictEqual(M.normalisasiStatusDigiflazz("", "45"), "Gagal");
  // String eksplisit selalu menang atas rc.
  assert.strictEqual(M.normalisasiStatusDigiflazz("Sukses", "41"), "Sukses");
  assert.strictEqual(M.normalisasiStatusDigiflazz("Gagal", "00"), "Gagal");
  assert.strictEqual(M.normalisasiStatusDigiflazz("Gagal", "44"), "Gagal");
  // rc kosong / tak dikenal tanpa string -> Pending (aman, anti refund prematur).
  assert.strictEqual(M.normalisasiStatusDigiflazz("", ""), "Pending");
  assert.strictEqual(M.normalisasiStatusDigiflazz("", null), "Pending");
  assert.strictEqual(M.normalisasiStatusDigiflazz("", "77"), "Pending");
});
cek("status Pending & rc 99 DILINDUNGI dari refund prematur (audit M-02)", () => {
  // rc 99 = DF Router Issue: gangguan sementara, transaksi bisa tetap sukses.
  assert.strictEqual(M.normalisasiStatusDigiflazz("", "99"), "Pending");
  assert.strictEqual(M.normalisasiStatusDigiflazz("Pending", "99"), "Pending");
  // String "Pending" eksplisit tidak diubah rc apa pun menjadi Gagal —
  // yang dilindungi adalah status Pending; Gagal hanya dari string "Gagal"
  // atau rc penolakan final TANPA string status.
  assert.strictEqual(M.normalisasiStatusDigiflazz("Pending", "44"), "Pending");
  assert.strictEqual(M.normalisasiStatusDigiflazz("Pending", "41"), "Pending");
});
cek("tafsir jawaban HTTP provider: 4xx JSON diteruskan, sisanya error (audit M-01)", () => {
  const ok200 = M.tafsirJawabanHttp(200, JSON.stringify({ data: { status: "Sukses", rc: "00" } }));
  assert.strictEqual(ok200.ok, true);
  assert.strictEqual(ok200.data.data.rc, "00");
  // Penolakan definitif Digiflazz sering tiba sebagai HTTP 400 + body JSON:
  // WAJIB diteruskan agar pemanggil bisa menormalisasi -> Gagal + refund.
  const tolak = M.tafsirJawabanHttp(400, JSON.stringify({ data: { status: "Gagal", rc: "44", message: "Saldo tidak cukup" } }));
  assert.strictEqual(tolak.ok, true);
  assert.strictEqual(M.normalisasiStatusDigiflazz(tolak.data.data.status, tolak.data.data.rc), "Gagal");
  const tolak41 = M.tafsirJawabanHttp(422, JSON.stringify({ data: { rc: "41" } }));
  assert.strictEqual(tolak41.ok, true);
  // 4xx tanpa data terstruktur / non-JSON -> error jaringan (tetap Pending).
  assert.strictEqual(M.tafsirJawabanHttp(400, JSON.stringify({ error: "bad" })).ok, false);
  assert.strictEqual(M.tafsirJawabanHttp(400, "<html>Bad Request</html>").ok, false);
  assert.strictEqual(M.tafsirJawabanHttp(404, "not found").ok, false);
  // 5xx selalu error walau body-nya JSON (gangguan server provider).
  assert.strictEqual(M.tafsirJawabanHttp(500, JSON.stringify({ data: { rc: "44" } })).ok, false);
  assert.strictEqual(M.tafsirJawabanHttp(503, "").ok, false);
  // 200 non-JSON -> error baca.
  assert.strictEqual(M.tafsirJawabanHttp(200, "bukan json").ok, false);
});
cek("idempotensi: refId deterministik dari clientRequestId", () => {
  const a = M.refIdDariClientRequestId("uid-1", "req-abc12345");
  const b = M.refIdDariClientRequestId("uid-1", "req-abc12345");
  const c = M.refIdDariClientRequestId("uid-1", "req-lain9999");
  const d = M.refIdDariClientRequestId("uid-2", "req-abc12345");
  assert.strictEqual(a, b);
  assert.notStrictEqual(a, c);
  assert.notStrictEqual(a, d);
  assert(/^LP[0-9A-F]{20}$/.test(a), "format refId harus LP + 20 hex besar");
  assert.strictEqual(M.clientRequestIdValid("req-abc12345"), true);
  assert.strictEqual(M.clientRequestIdValid("pendek"), false);
  assert.strictEqual(M.clientRequestIdValid("ada spasi disini"), false);
  assert.strictEqual(M.clientRequestIdValid(123), false);
});
cek("skuValid menolak karakter jalur dokumen", () => {
  assert.strictEqual(M.skuValid("TSEL25"), true);
  assert.strictEqual(M.skuValid("PLN-PASCA_1"), true);
  assert.strictEqual(M.skuValid("a/b"), false);
  assert.strictEqual(M.skuValid(".."), false);
  assert.strictEqual(M.skuValid(""), false);
});
cek("normalisasi inquiry pascabayar Digiflazz", () => {
  const n1 = M.normalisasiInquiryPascabayar({ customer_name: "BUDI SANTOSO", bill_amount: 152500, period: "DES 2026", status: "Sukses", rc: "00", sn: "SN1" });
  assert.strictEqual(n1.namaPelanggan, "BUDI SANTOSO");
  assert.strictEqual(n1.totalTagihan, 152500);
  assert.strictEqual(n1.periode, "DES 2026");
  assert.strictEqual(n1.status, "Sukses");
  // Varian desc.* + nominal berformat string ribuan.
  const n2 = M.normalisasiInquiryPascabayar({ desc: { customer_name: "SITI", bill_amount: "98.500" }, rc: "03" });
  assert.strictEqual(n2.namaPelanggan, "SITI");
  assert.strictEqual(n2.totalTagihan, 98500);
  assert.strictEqual(n2.status, "Pending");
  // Fallback ke price; jawaban kosong aman.
  assert.strictEqual(M.normalisasiInquiryPascabayar({ price: 44000 }).totalTagihan, 44000);
  assert.strictEqual(M.normalisasiInquiryPascabayar(null).totalTagihan, 0);
  assert.strictEqual(M.normalisasiInquiryPascabayar({ rc: "41" }).status, "Gagal");
  // Modal provider (price) & saran harga jual (selling_price) ikut terbaca.
  const n3 = M.normalisasiInquiryPascabayar({ bill_amount: 100000, price: 102500, selling_price: 105000, rc: "00", status: "Sukses" });
  assert.strictEqual(n3.totalTagihan, 100000);
  assert.strictEqual(n3.hargaModal, 102500);
  assert.strictEqual(n3.hargaJualProvider, 105000);
  assert.strictEqual(M.normalisasiInquiryPascabayar({ bill_amount: 50000 }).hargaModal, 0);
});
cek("penjaga modal pascabayar: totalBayar tidak boleh di bawah modal (audit M-03)", () => {
  // Biaya admin hasil markup sudah menutup modal -> tidak berubah.
  const aman = M.sesuaikanTotalPascabayar(M.hitungTotalPascabayar(100000, 2500, {}), 101000);
  assert.strictEqual(aman.totalBayar, 102500);
  assert.strictEqual(aman.biayaAdmin, 2500);
  assert.strictEqual(aman.disesuaikan, false);
  assert.strictEqual(aman.hargaTakLengkap, false);
  // Modal provider (102.500) di atas total awal (102.500-2.500=100.000+0):
  // biaya admin dinaikkan tepat menutup selisih.
  const naik = M.sesuaikanTotalPascabayar(M.hitungTotalPascabayar(100000, 0, {}), 102500);
  assert.strictEqual(naik.totalBayar, 102500);
  assert.strictEqual(naik.biayaAdmin, 2500);
  assert.strictEqual(naik.disesuaikan, true);
  // Modal tidak terbaca -> ditandai tak lengkap (pemanggil menahan pembayaran).
  const kosong = M.sesuaikanTotalPascabayar(M.hitungTotalPascabayar(100000, 2500, {}), 0);
  assert.strictEqual(kosong.hargaTakLengkap, true);
  assert.strictEqual(kosong.totalBayar, 102500);
});
cek("angkaPertama: desimal standar tidak terkalikan 100 (pemolesan terakhir)", () => {
  // Desimal standar: titik = desimal.
  assert.strictEqual(M.angkaPertama(["100000.00"]), 100000);
  assert.strictEqual(M.angkaPertama(["44000.50"]), 44000.5);
  assert.strictEqual(M.angkaPertama(["98500,50"]), 98500.5);
  // Ribuan id-ID tetap benar: titik = pemisah ribuan.
  assert.strictEqual(M.angkaPertama(["98.500"]), 98500);
  assert.strictEqual(M.angkaPertama(["1.234.567"]), 1234567);
  assert.strictEqual(M.angkaPertama(["1.234.567,89"]), 1234567.89);
  // Angka JS apa adanya; kandidat kosong/0 dilewati.
  assert.strictEqual(M.angkaPertama([44000]), 44000);
  assert.strictEqual(M.angkaPertama([0, "", null, "150.000"]), 150000);
  assert.strictEqual(M.angkaPertama([null, ""]), 0);
  // Lewat normalisasi: price desimal standar terbaca sebagai modal yang benar.
  const n = M.normalisasiInquiryPascabayar({ bill_amount: "100000.00", price: "102500.00", rc: "00", status: "Sukses" });
  assert.strictEqual(n.totalTagihan, 100000);
  assert.strictEqual(n.hargaModal, 102500);
});
cek("hitung total pascabayar = tagihan + biaya admin bermarkup", () => {
  const t1 = M.hitungTotalPascabayar(100000, 2500, { tagihan: { tipe: "nominal", nilai: 500 } });
  assert.strictEqual(t1.biayaAdmin, 3000);
  assert.strictEqual(t1.totalBayar, 103000);
  const t2 = M.hitungTotalPascabayar(100000, 2500, { default: { tipe: "persen", nilai: 10 } });
  assert.strictEqual(t2.biayaAdmin, 2750);
  assert.strictEqual(t2.totalBayar, 102750);
  const t3 = M.hitungTotalPascabayar(0, 2500, {});
  assert.strictEqual(t3.totalBayar, 2500);
});

console.log("== Regresi audit konfirmasi (sumber functions & rules) ==");
const sumberFungsi = fs.readFileSync(path.join(__dirname, "..", "functions", "index.js"), "utf8");
const sumberRules = fs.readFileSync(path.join(__dirname, "..", "firestore.rules"), "utf8");
cek("FATAL: ref_id pay-pasca = inqId (sama dengan inq-pasca)", () => {
  assert(sumberFungsi.indexOf('refIdDariClientRequestId(uid, "inq-"') === -1,
    "aksiBayarTagihan tidak boleh lagi menurunkan refId LP... dari inqId");
  assert(sumberFungsi.indexOf("const refId = inqId;") !== -1,
    "aksiBayarTagihan harus memakai inqId langsung sebagai refId");
  assert(sumberFungsi.indexOf('"pay-pasca")') !== -1, "pay-pasca tetap dipakai untuk pembayaran");
});
cek("M-03: cek status pascabayar memakai commands status-pasca", () => {
  assert(sumberFungsi.indexOf('"status-pasca"') !== -1);
  assert(sumberFungsi.indexOf('tx.pascabayar ? "pay-pasca"') === -1,
    "cekStatus tidak boleh memakai pay-pasca");
});
cek("M-01: postJson menafsir jawaban HTTP lewat lib-murni", () => {
  assert(sumberFungsi.indexOf("M.tafsirJawabanHttp(res.statusCode, buf)") !== -1);
});
cek("m-03: config/provider tertutup total untuk klien di rules", () => {
  const blok = sumberRules.slice(sumberRules.indexOf("match /config/provider"));
  assert(blok.indexOf("allow read, write: if false;") !== -1);
  assert(sumberFungsi.indexOf('case "statusProvider"') !== -1);
  assert(sumberFungsi.indexOf('case "simpanProvider"') !== -1);
});
cek("m-05: rules deposits mewajibkan nominal int & batas panjang string", () => {
  assert(sumberRules.indexOf("nominal is int") !== -1);
  assert(sumberRules.indexOf("nama.size() <= 100") !== -1);
  assert(sumberRules.indexOf("catatan.size() <= 200") !== -1);
});
cek("pemolesan: batas metode rules 120 selaras klien; update cek sudahBayar bool", () => {
  assert(sumberRules.indexOf("metode.size() <= 120") !== -1, "rules metode harus <= 120");
  assert(sumberRules.indexOf("metode.size() <= 50") === -1, "batas lama 50 harus hilang");
  assert((sumberRules.match(/sudahBayar is bool/g) || []).length >= 2,
    "sudahBayar is bool wajib di create DAN update");
  assert(html.indexOf('id="dep-catatan" maxlength="200"') !== -1, "input catatan klien wajib maxlength 200");
});
cek("pemolesan: error provider dibungkus HttpsError & pesan disanitasi", () => {
  assert(sumberFungsi.indexOf('gagal("unavailable", "Provider belum bisa dihubungi saat cek tagihan.') !== -1);
  assert(sumberFungsi.indexOf('gagal("unavailable", "Provider belum bisa dihubungi saat cek saldo.') !== -1);
  assert(sumberFungsi.indexOf('"Menunggu konfirmasi provider: " + e.message') === -1,
    "e.message mentah tidak boleh lagi masuk pesan transaksi");
  assert(sumberFungsi.indexOf("ringkasPesanProvider(e)") !== -1);
});
cek("pemolesan: hargaTakLengkap live ditolak sejak cek tagihan", () => {
  const blokCek = sumberFungsi.slice(sumberFungsi.indexOf("async function aksiCekTagihan"), sumberFungsi.indexOf("async function aksiBayarTagihan"));
  assert(blokCek.indexOf("hitung.hargaTakLengkap") !== -1, "aksiCekTagihan harus menolak hargaTakLengkap");
});
cek("pemolesan: klien menampilkan pesan server cekStatus & memetakan error auth", () => {
  assert(html.indexOf("hasil.data.pesan") !== -1, "cekStatusTx harus menampilkan pesan server");
  assert(html.indexOf("pesanErrorAuth") !== -1, "error Firebase Auth harus dipetakan ke Bahasa Indonesia");
  assert(html.indexOf("esc(e.message)") === -1 || html.indexOf("loginGoogle") === -1, "login tidak boleh menampilkan e.message mentah");
});

console.log("== LP_PURE (klien, dari index.html) ==");
cek("klien: formatRupiah sama dengan server", () => {
  [0, 500, 16000, 1002500, 999999999].forEach((n) => assert.strictEqual(K.formatRupiah(n), M.formatRupiah(n)));
});
cek("klien: hitungHargaJual sama dengan server", () => {
  const map = { default: { tipe: "persen", nilai: 7 }, pulsa: { tipe: "nominal", nilai: 750 }, game: { tipe: "persen", nilai: 3 } };
  [1000, 5750, 24500, 1002500].forEach((modal) => {
    ["pulsa", "game", "tagihan", "token_pln"].forEach((kat) => {
      assert.strictEqual(K.hitungHargaJual(modal, map, kat), M.hitungHargaJual(modal, map, kat), modal + "/" + kat);
    });
  });
});
cek("klien: validasi & deteksi operator sama dengan server", () => {
  ["081234567890", "+6285712345678", "089612345678", "123", ""].forEach((n) => {
    assert.deepStrictEqual(K.validasiNomorTujuan(n, "pulsa"), M.validasiNomorTujuan(n, "pulsa"));
    assert.deepStrictEqual(K.deteksiOperator(n), M.deteksiOperator(n));
  });
});
cek("klien: validasi ewallet & voucher sama dengan server", () => {
  [["081234567890", "ewallet"], ["+6281234567890", "ewallet"], ["MAXDRV-8899", "ewallet"], ["VCHR-2026-OK", "voucher"], ["ab", "voucher"], ["kode spasi panjang", "voucher"]].forEach(([n, k]) => {
    assert.deepStrictEqual(K.validasiNomorTujuan(n, k), M.validasiNomorTujuan(n, k), n + "/" + k);
  });
});

console.log("== Pencarian & chip kelompok produk (klien) ==");
// Contoh nyata K-Vision (108 produk menumpuk): Cling/Joss/Olahraga/Liga 1/
// BeIN/Sultan/Euro/VisionKu + saldo nominal polos "K-VISION 5.000".
const namaKVision = [
  "K-Vision & GOL Paket CLING (CL01) 30 Hari",
  "K-Vision & GOL Paket CLING Super 1 Bulan",
  "K-Vision & GOL Paket CLING 6 Bulan + Liga1 1 Bulan",
  "K-Vision & GOL Paket JOSS (180 Hari)",
  "K-VISION & GOL PAKET OLAHRAGA (G01) 30 Hari",
  "K-Vision & GOL Paket Olahraga + Liga 1 (GLIGA1) 30 Hari",
  "K-VISION & GOL Paket Liga 1 (LIGA1) 30 Hari",
  "K-VISION & GOL PAKET BEIN + LIGA 1 1 Bulan",
  "K-VISION & GOL Paket Sultan 30 Hari",
  "K-Vision & GOL Paket Euro",
  "VisionKu Basic 30 Hari",
  "Visionku Gaspol Paket EURO",
  "K-VISION 5.000",
  "K-VISION 10.000",
  "K-VISION 50.000"
];
cek("pencarian: semua kata harus cocok, tidak peka huruf", () => {
  assert.strictEqual(K.cocokPencarianProduk("K-Vision & GOL Paket CLING (CL01) 30 Hari", "cling"), true);
  assert.strictEqual(K.cocokPencarianProduk("K-Vision & GOL Paket CLING (CL01) 30 Hari", "CLING 30"), true);
  assert.strictEqual(K.cocokPencarianProduk("K-Vision & GOL Paket CLING (CL01) 30 Hari", "cling 90"), false);
  assert.strictEqual(K.cocokPencarianProduk("Apa Pun", ""), true);
  // "liga 1" menemukan ejaan rapat "Liga1" juga.
  assert.strictEqual(K.cocokPencarianProduk("Paket CLING 6 Bulan + Liga1 1 Bulan", "liga 1"), true);
});
cek("kelompok K-Vision: Cling/Joss/Olahraga/Liga 1/BeIN/Sultan/Euro/VisionKu/Saldo muncul", () => {
  // Daftar diperbesar melewati 40 agar kelompok beranggota satu tetap tampil.
  const besar = namaKVision.concat(Array.from({ length: 30 }, (_, i) => "K-VISION " + (1000 * (i + 1))));
  const kelompok = K.buatKelompokProduk(besar);
  const label = kelompok.map((g) => g.label);
  ["Cling", "Joss", "Olahraga", "Liga 1", "BeIN", "Sultan", "Euro", "VisionKu", "Saldo / Nominal"].forEach((l) =>
    assert(label.indexOf(l) !== -1, "kelompok " + l + " harus ada, dapat: " + label.join(", ")));
  // Urut dari anggota terbanyak.
  for (let i = 1; i < kelompok.length; i++) assert(kelompok[i - 1].jumlah >= kelompok[i].jumlah);
  assert.strictEqual(kelompok[0].label, "Saldo / Nominal");
});
cek("saldo nominal polos dikenali, paket tidak", () => {
  assert.strictEqual(K.produkSaldoNominal("K-VISION 5.000"), true);
  assert.strictEqual(K.produkSaldoNominal("DANA 50.000"), true);
  assert.strictEqual(K.produkSaldoNominal("K-Vision & GOL Paket CLING (CL01) 30 Hari"), false);
  assert.strictEqual(K.produkSaldoNominal("Mobile Legends 86 Diamond"), false);
});
cek("kamus kelompok: frasa utuh batas kata, bukan potongan lintas kata", () => {
  // Positif palsu yang ditemukan audit eksternal:
  assert.strictEqual(K.produkMasukKelompok("K-Vision & GOL Decoder", "gold"), false, "GOL+Decoder bukan Gold");
  assert.strictEqual(K.produkMasukKelompok("K-Vision Refresh Box", "hbo"), false, "RefresH+BOx bukan HBO");
  assert.strictEqual(K.produkMasukKelompok("Paket Liga Eropa 1 Bulan", "liga-1"), false, "liga dan 1 terpisah bukan Liga 1");
  // Yang benar tetap masuk, termasuk ejaan rapat satu token:
  assert.strictEqual(K.produkMasukKelompok("Mobile Legends Gold Member", "gold"), true);
  assert.strictEqual(K.produkMasukKelompok("Paket HBO Asia 30 Hari", "hbo"), true);
  assert.strictEqual(K.produkMasukKelompok("Paket Liga 1 (LIGA1) 30 Hari", "liga-1"), true);
  assert.strictEqual(K.produkMasukKelompok("Paket CLING + Liga1 1 Bulan", "liga-1"), true, "ejaan rapat Liga1");
  assert.strictEqual(K.produkMasukKelompok("Paket Gila Bola 30 Hari", "gila-bola"), true);
  assert.strictEqual(K.produkMasukKelompok("Paket GilaBola 30 Hari", "gila-bola"), true, "ejaan rapat GilaBola");
  assert.strictEqual(K.cocokFrasaKamus("Apa Pun", ""), false);
});
cek("saldo nominal: satuan menempel angka bukan saldo polos", () => {
  assert.strictEqual(K.produkSaldoNominal("Axis 10GB"), false);
  assert.strictEqual(K.produkSaldoNominal("Telkomsel 30hari"), false);
  assert.strictEqual(K.produkSaldoNominal("XL 100menit"), false);
  assert.strictEqual(K.produkSaldoNominal("Indosat 5 GB"), false);
  // Satuan game/durasi singkat (audit konfirmasi n1), pisah maupun menempel:
  ["PUBG Mobile 60 UC", "PUBG60UC", "Free Fire 70 DM", "HOK 80 Token",
   "eFootball 100 Koin", "Magic Chess 50 Coin", "Paket 30hr", "Paket 1bln",
   "Paket 1thn", "Tri 100 SMS", "Axis 500KB", "Voucher 10.000"].forEach((n) =>
    assert.strictEqual(K.produkSaldoNominal(n), false, n + " bukan saldo polos"));
  assert.strictEqual(K.produkSaldoNominal("K-VISION 5.000"), true, "nominal polos tetap saldo");
  assert.strictEqual(K.produkSaldoNominal("DANA 50.000"), true);
});
cek("saring: indeks ASLI dipertahankan (pilihProduk tidak salah produk)", () => {
  // Cari "cling": indeks 0,1,2 — bukan 0,1,2 hasil urut ulang yang kebetulan sama;
  // buktikan dengan saringan yang hasilnya bukan awalan daftar.
  assert.deepStrictEqual(K.saringIndeksProduk(namaKVision, "cling", "semua"), [0, 1, 2]);
  assert.deepStrictEqual(K.saringIndeksProduk(namaKVision, "", "liga-1"), [2, 5, 6, 7]);
  assert.deepStrictEqual(K.saringIndeksProduk(namaKVision, "", "saldo"), [12, 13, 14]);
  // Chip + pencarian digabung: di kelompok Liga 1, cari "bein" -> hanya indeks 7.
  assert.deepStrictEqual(K.saringIndeksProduk(namaKVision, "bein", "liga-1"), [7]);
  assert.deepStrictEqual(K.saringIndeksProduk(namaKVision, "tidakada", "semua"), []);
  // Setiap indeks hasil saringan menunjuk nama yang memang cocok.
  K.saringIndeksProduk(namaKVision, "30 hari", "semua").forEach((i) =>
    assert(K.cocokPencarianProduk(namaKVision[i], "30 hari")));
});
cek("daftar kecil tidak diberi chip; token tersering jadi kelompok pelengkap", () => {
  assert.deepStrictEqual(K.buatKelompokProduk(namaKVision.slice(0, 8)), []);
  const pdam = Array.from({ length: 15 }, (_, i) => "PDAM Kota Contoh" + i)
    .concat(Array.from({ length: 10 }, (_, i) => "PDAM Kab Contoh" + i))
    .concat(Array.from({ length: 5 }, (_, i) => "PDAM Tirta Contoh" + i));
  const label = K.buatKelompokProduk(pdam).map((g) => g.label);
  assert(label.indexOf("KOTA") !== -1 && label.indexOf("KAB") !== -1, "chip KOTA/KAB harus ada: " + label.join(", "));
  assert(label.indexOf("PDAM") === -1, "token di semua produk tidak boleh jadi chip");
});
cek("beranda: tidak ada menu DANA Bebas terpisah, kartu bebas ada di halaman DANA", () => {
  assert(html.indexOf("<span>DANA Bebas</span>") === -1, "menu DANA Bebas terpisah harus hilang dari beranda");
  assert(html.indexOf('id="kartu-dana-bebas"') !== -1, "kartu bebas nominal harus ada");
  assert(html.indexOf("Bebas Nominal — isi nominal sendiri") !== -1);
  assert(html.indexOf("function bukaDanaBebas()") !== -1);
});

cek("halaman Game: 6 game pilihan, beranda satu menu Semua Game + jalan pintas", () => {
  assert(html.indexOf("bukaNavBertingkat('game')") !== -1, "menu Semua Game harus membuka halaman Game");
  assert(html.indexOf("'game': { title: 'Pilih Game'") !== -1, "DATA_ROUTING game harus ada");
  ["ml", "ff", "pubgm", "magicchess", "hok", "efootball"].forEach((id) =>
    assert(html.indexOf("{ id: '" + id + "'") !== -1, "game " + id + " harus ada di halaman Game"));
  ["Mobile Legends", "Free Fire", "PUBG Mobile", "Magic Chess", "Honor of Kings", "eFootball"].forEach((n) =>
    assert(html.indexOf("name: '" + n + "'") !== -1, n + " harus tampil di halaman Game"));
  // Kembali dari form game me-render ulang halaman pilihan (bukan basi).
  assert(html.indexOf("bukaNavBertingkat(currentSelectedCategory)") !== -1);
});

console.log("== Kode tampil produk (klien) ==");
cek("kode tampil: awalan per layanan + 5 digit, mis. MLBBxxxxx", () => {
  const kasus = [
    [{ provider: "ml", kategori: "game", sku: "ML86" }, "MLBB"],
    [{ provider: "ff", kategori: "game", sku: "FF70" }, "FF"],
    [{ provider: "pubgm", kategori: "game", sku: "PUBG60" }, "PUBGM"],
    [{ provider: "magicchess", kategori: "game", sku: "MC1" }, "MC"],
    [{ provider: "hok", kategori: "game", sku: "HOK1" }, "HOK"],
    [{ provider: "efootball", kategori: "game", sku: "EFB1" }, "EFB"],
    [{ provider: "dana", kategori: "ewallet", sku: "DANA50" }, "DANA"],
    [{ provider: "ewallet_bebas", kategori: "tagihan", sku: "post123" }, "DANA"],
    [{ provider: "ovo", kategori: "ewallet", sku: "OVO50" }, "OVO"],
    [{ provider: "gopay", kategori: "ewallet", sku: "GP50" }, "GOPAY"],
    [{ provider: "shopeepay", kategori: "ewallet", sku: "SP50" }, "SPAY"],
    [{ provider: "linkaja", kategori: "ewallet", sku: "LA50" }, "LINKAJA"],
    [{ provider: "isaku", kategori: "ewallet", sku: "IS50" }, "ISAKU"],
    [{ provider: "kvision", kategori: "tv_berbayar", sku: "pre32438630" }, "KVSN"],
    [{ provider: "nexmedia", kategori: "tv_berbayar", sku: "NEX1" }, "NEX"],
    [{ provider: "transvision", kategori: "tv_berbayar", sku: "TR1" }, "TRANS"],
    [{ provider: "matrix", kategori: "tv_berbayar", sku: "MX1" }, "MATRIX"],
    [{ provider: "telkomsel", kategori: "pulsa", sku: "S5" }, "TSEL"],
    [{ provider: "indosat", kategori: "pulsa", sku: "I5" }, "ISAT"],
    [{ provider: "xl", kategori: "pulsa", sku: "X5" }, "XL"],
    [{ provider: "axis", kategori: "pulsa", sku: "A5" }, "AXIS"],
    [{ provider: "tri", kategori: "pulsa", sku: "T5" }, "TRI"],
    [{ provider: "by.u", kategori: "pulsa", sku: "BYU5" }, "BYU"],
    [{ provider: "smartfren", kategori: "pulsa", sku: "SF5" }, "SMART"],
    [{ provider: "pln", kategori: "token_pln", sku: "PLN20" }, "PLN"],
    [{ provider: "pdam", kategori: "tagihan", sku: "post709" }, "PDAM"],
    [{ provider: "bpjs", kategori: "tagihan", sku: "BPJS1" }, "BPJS"],
    // Fallback: provider tak dikenal -> huruf-angka kapital maks 6.
    [{ provider: "jawara-vision-x", kategori: "tv_berbayar", sku: "J1" }, "JAWARA"],
    [{ provider: "", kategori: "token_pln", sku: "PLN50" }, "PLN"]
  ];
  kasus.forEach(([produk, awalan]) => {
    const kode = K.kodeTampil(produk);
    assert(new RegExp("^" + awalan + "\\d{5}$").test(kode), produk.provider + " -> " + kode + " harus " + awalan + " + 5 digit");
  });
});
cek("kode tampil: deterministik, SKU asli tidak berubah", () => {
  const p = { provider: "ml", kategori: "game", sku: "pre32438630" };
  assert.strictEqual(K.kodeTampil(p), K.kodeTampil({ provider: "ml", kategori: "game", sku: "pre32438630" }));
  assert.strictEqual(K.kodeTampil(p), K.kodeTampil({ provider: "ml", kategori: "game", sku: "PRE32438630" }), "tidak peka huruf SKU");
  assert.strictEqual(p.sku, "pre32438630", "SKU asli utuh untuk order server");
  assert.notStrictEqual(K.kodeTampil(p), K.kodeTampil({ provider: "ml", kategori: "game", sku: "pre32438631" }));
});
cek("kode tampil daftar: tabrakan digeser sampai unik dalam satu daftar", () => {
  // Cari dua SKU berbeda yang hash-nya bertabrakan pada awalan sama.
  const terlihat = {};
  let a = null, b = null;
  for (let i = 0; i < 200000 && !b; i++) {
    const sku = "TABRAK" + i;
    const kode = K.kodeTampil({ provider: "ml", kategori: "game", sku });
    if (terlihat[kode]) { a = terlihat[kode]; b = sku; } else terlihat[kode] = sku;
  }
  assert(b, "pasangan tabrakan harus ketemu untuk uji ini");
  const daftar = [a, b].map((sku) => ({ provider: "ml", kategori: "game", sku }));
  const kode = K.kodeTampilDaftar(daftar);
  assert.notStrictEqual(kode[0], kode[1], "tidak boleh ada dua kode sama di satu daftar");
  assert.strictEqual(kode[0], K.kodeTampil(daftar[0]), "produk pertama mempertahankan kode dasarnya");
  // Daftar besar: semua unik.
  const besar = Array.from({ length: 500 }, (_, i) => ({ provider: "ml", kategori: "game", sku: "MLSKU" + i }));
  const kodeBesar = K.kodeTampilDaftar(besar);
  assert.strictEqual(new Set(kodeBesar).size, 500, "500 produk ML semua berkode unik");
  assert.deepStrictEqual(K.kodeTampilDaftar(besar), kodeBesar, "hasil daftar deterministik");
});
cek("pencarian menemukan produk lewat kode tampil", () => {
  const nama = ["Mobile Legends 86 Diamond", "Mobile Legends 172 Diamond", "Free Fire 70 Diamond"];
  const produk = [
    { provider: "ml", kategori: "game", sku: "ML86" },
    { provider: "ml", kategori: "game", sku: "ML172" },
    { provider: "ff", kategori: "game", sku: "FF70" }
  ];
  const kode = K.kodeTampilDaftar(produk);
  assert.deepStrictEqual(K.saringIndeksProduk(nama, "MLBB", "semua", kode), [0, 1]);
  assert.deepStrictEqual(K.saringIndeksProduk(nama, kode[1], "semua", kode), [1]);
  assert.deepStrictEqual(K.saringIndeksProduk(nama, kode[1].slice(4), "semua", kode), [1], "angka kodenya saja ketemu");
  assert.deepStrictEqual(K.saringIndeksProduk(nama, "diamond", "semua", kode), [0, 1, 2], "cari nama tetap jalan");
  // Tanpa daftar kode, perilaku lama utuh.
  assert.deepStrictEqual(K.saringIndeksProduk(nama, "MLBB", "semua"), []);
});
cek("kartu pelanggan menampilkan Kode tampil, admin tetap SKU asli", () => {
  assert(html.indexOf("Kode: ${esc(produk._kodeTampil") !== -1, "kartu produk harus menampilkan kode tampil");
  assert(html.indexOf("SKU: ${esc(produk.sku)}") === -1, "SKU acak Digiflazz tidak boleh tampil ke pelanggan");
  assert(html.indexOf("SKU (kode Digiflazz)") !== -1, "admin tetap melihat SKU asli");
});

cek("esc(): semua karakter HTML berbahaya ter-escape (dari blok LP_PURE)", () => {
  const esc = K.esc;
  assert.strictEqual(typeof esc, "function", "esc harus diekspor blok LP_PURE");
  assert.strictEqual(esc('<script>alert("x")</script>'), "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
  assert.strictEqual(esc("a & b 'c'"), "a &amp; b &#39;c&#39;");
  assert.strictEqual(esc(null), "");
  assert.strictEqual(esc(undefined), "");
  assert.strictEqual(esc(123), "123");
});
cek("urut produk: harga naik, seri dipecah SKU (deterministik)", () => {
  const daftar = [
    { sku: "B2", hargaJual: 10000 }, { sku: "A1", hargaJual: 10000 },
    { sku: "C3", hargaJual: 5000 }, { sku: "A0", hargaJual: 10000 }
  ];
  assert.deepStrictEqual(daftar.slice().sort(K.bandingProduk).map((p) => p.sku),
    ["C3", "A0", "A1", "B2"]);
  assert.deepStrictEqual(daftar.slice().reverse().sort(K.bandingProduk).map((p) => p.sku),
    ["C3", "A0", "A1", "B2"], "urutan awal tidak memengaruhi hasil");
  assert(html.indexOf("listProduk.sort(bandingProduk)") !== -1, "daftar produk memakai pembanding ini");
});
cek("muat daftar: token urut permintaan, hasil lama diabaikan", () => {
  assert(html.indexOf("const token = ++_tokenMuatProduk;") !== -1);
  assert(html.split("if (token !== _tokenMuatProduk) return;").length - 1 >= 2, "penjaga token di then dan catch");
});
cek("DANA Bebas lewat jalur inisialisasi bersama, nomor + flag dipulihkan", () => {
  const awalFn = html.indexOf("function bukaDanaBebas()");
  const badan = html.slice(awalFn, html.indexOf("\n    }", awalFn));
  assert(badan.indexOf("bukaFormNominalDirect('tagihan', 'ewallet_bebas', 'DANA Bebas Nominal')") !== -1);
  assert(badan.indexOf("_dariDanaBebas = true;") > badan.indexOf("bukaFormNominalDirect"), "flag dipasang sesudah jalur bersama");
  assert(badan.indexOf("muatDaftarNominalFirestore") === -1, "tidak ada inisialisasi duplikat");
});
cek("Semua Game ikon generik, placeholder pencarian netral/dinamis", () => {
  const menu = html.slice(html.indexOf("bukaNavBertingkat('game')"), html.indexOf("<span>Semua Game</span>"));
  assert(menu.indexOf("fa-gamepad") !== -1 && menu.indexOf("logo-ml") === -1, "ikon Semua Game bukan logo ML");
  assert(html.indexOf('placeholder="Cari produk atau kode..."') !== -1, "placeholder awal netral");
  assert(html.indexOf('"Cari produk atau kode di " + judulForm') !== -1, "placeholder dinamis per halaman");
});

console.log("\nSelesai: " + lolos + " kelompok uji lolos" + (process.exitCode ? " — ADA KEGAGALAN" : " semua."));
