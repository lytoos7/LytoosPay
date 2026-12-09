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
const K = new Function(kodeKlien + "\nreturn { formatRupiah, hitungHargaJual, normalisasiNomor, deteksiOperator, validasiNomorTujuan };")();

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
  // Kode penolakan jelas -> Gagal (layak refund), bukan Pending permanen.
  assert.strictEqual(M.normalisasiStatusDigiflazz("", "41"), "Gagal");
  assert.strictEqual(M.normalisasiStatusDigiflazz("Pending", "44"), "Gagal");
  assert.strictEqual(M.normalisasiStatusDigiflazz("", "45"), "Gagal");
  // String eksplisit selalu menang atas rc.
  assert.strictEqual(M.normalisasiStatusDigiflazz("Sukses", "41"), "Sukses");
  assert.strictEqual(M.normalisasiStatusDigiflazz("Gagal", "00"), "Gagal");
  // rc kosong / tak dikenal tanpa string -> Pending (aman).
  assert.strictEqual(M.normalisasiStatusDigiflazz("", ""), "Pending");
  assert.strictEqual(M.normalisasiStatusDigiflazz("", null), "Pending");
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

console.log("\nSelesai: " + lolos + " kelompok uji lolos" + (process.exitCode ? " — ADA KEGAGALAN" : " semua."));
