"use strict";
/*
 * Uji asap LytoosPay — fungsi murni (tanpa Firebase, tanpa jaringan).
 * Jalankan: node tests/smoke.test.js
 * Menguji functions/lib-murni.js DAN blok LP_PURE di index.html agar
 * logika server dan tampilan klien tidak pernah berbeda rumus.
 */
const assert = require("assert");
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
cek("tanda tangan Digiflazz = md5(username+apikey+refId)", () => {
  // md5("abc") adalah vektor uji yang dikenal publik.
  assert.strictEqual(M.buatSignDigiflazz("a", "b", "c"), "900150983cd24fb0d6963f7d28e17f72");
  assert.strictEqual(M.buatSignSaldoDigiflazz("a", "b"), M.buatSignDigiflazz("a", "b", "depo"));
});
cek("hash PIN konsisten & berbentuk sha256 hex", () => {
  const h = M.hashPin("123456", "uid-1");
  assert(/^[0-9a-f]{64}$/.test(h));
  assert.strictEqual(h, M.hashPin("123456", "uid-1"));
  assert.notStrictEqual(h, M.hashPin("123456", "uid-2"));
  assert.notStrictEqual(h, M.hashPin("654321", "uid-1"));
});
cek("normalisasi status provider", () => {
  assert.strictEqual(M.normalisasiStatusDigiflazz("Sukses"), "Sukses");
  assert.strictEqual(M.normalisasiStatusDigiflazz("Gagal"), "Gagal");
  assert.strictEqual(M.normalisasiStatusDigiflazz("Pending"), "Pending");
  assert.strictEqual(M.normalisasiStatusDigiflazz(""), "Pending");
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

console.log("\nSelesai: " + lolos + " kelompok uji lolos" + (process.exitCode ? " — ADA KEGAGALAN" : " semua."));
