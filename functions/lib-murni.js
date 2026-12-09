"use strict";
/*
 * lib-murni.js — fungsi murni LytoosPay (tanpa dependensi Firebase).
 * Dipakai oleh index.js (Cloud Function) dan diuji oleh tests/smoke.test.js.
 * Logika yang sama juga tertanam di index.html (blok LP_PURE) untuk tampilan;
 * bila mengubah rumus di sini, ubah juga di index.html, dan sebaliknya.
 */
const crypto = require("crypto");

/* ---------- Uang ---------- */
function formatRupiah(n) {
  const v = Math.round(Number(n) || 0);
  return "Rp " + v.toLocaleString("id-ID");
}

/*
 * Harga jual = harga modal + markup.
 * markupMap: { default: {tipe:'persen'|'nominal', nilai:Number}, [kategori]: {...} }
 * Kategori tanpa entri memakai 'default'; tanpa markup sama sekali -> harga modal.
 */
function hitungHargaJual(hargaModal, markupMap, kategori) {
  const modal = Number(hargaModal) || 0;
  let cfg = null;
  if (markupMap && typeof markupMap === "object") {
    cfg = markupMap[kategori] || markupMap.default || null;
  }
  if (!cfg) return Math.round(modal);
  const nilai = Number(cfg.nilai) || 0;
  let jual;
  if (cfg.tipe === "nominal") jual = modal + nilai;
  else jual = modal + (modal * nilai) / 100; // bawaan: persen
  return Math.round(jual);
}

/* ---------- Nomor tujuan ---------- */
function normalisasiNomor(nomor) {
  let d = String(nomor == null ? "" : nomor).replace(/[^\d]/g, "");
  if (d.startsWith("62")) d = "0" + d.slice(2);
  return d;
}

const PREFIX_OPERATOR = {
  telkomsel: ["0811", "0812", "0813", "0821", "0822", "0823", "0851", "0852", "0853"],
  indosat: ["0814", "0815", "0816", "0855", "0856", "0857", "0858"],
  xl: ["0817", "0818", "0819", "0859", "0877", "0878"],
  axis: ["0831", "0832", "0833", "0838"],
  tri: ["0895", "0896", "0897", "0898", "0899"],
  smartfren: ["0881", "0882", "0883", "0884", "0885", "0886", "0887", "0888", "0889"],
};
const NAMA_OPERATOR = {
  telkomsel: "Telkomsel", indosat: "Indosat", xl: "XL", axis: "AXIS", tri: "Tri", smartfren: "Smartfren",
};

/* Deteksi operator dari 4 digit awal nomor HP Indonesia. */
function deteksiOperator(nomor) {
  const d = normalisasiNomor(nomor);
  if (d.length < 4) return null;
  const pre = d.slice(0, 4);
  for (const id of Object.keys(PREFIX_OPERATOR)) {
    if (PREFIX_OPERATOR[id].indexOf(pre) !== -1) return { id: id, nama: NAMA_OPERATOR[id] };
  }
  return null;
}

const KATEGORI_HP = ["pulsa", "internet", "telpon", "sms", "ewallet", "masa_aktif", "info_kartu", "voucher", "perdana"];

/*
 * Validasi nomor/ID tujuan per kategori.
 * Kembali { ok:Boolean, pesan:String, nomor:String(ternormalisasi) }.
 */
function validasiNomorTujuan(nomor, kategori) {
  const mentah = String(nomor == null ? "" : nomor).trim();
  if (!mentah) return { ok: false, pesan: "Nomor / ID tujuan wajib diisi.", nomor: "" };
  if (KATEGORI_HP.indexOf(kategori) !== -1) {
    const d = normalisasiNomor(mentah);
    if (!/^08\d{8,11}$/.test(d)) {
      return { ok: false, pesan: "Nomor HP tidak valid. Gunakan format 08xxxxxxxxxx (10-13 digit).", nomor: d };
    }
    return { ok: true, pesan: "", nomor: d };
  }
  if (kategori === "token_pln") {
    const d = mentah.replace(/[^\d]/g, "");
    if (!/^\d{8,16}$/.test(d)) return { ok: false, pesan: "Nomor meter / ID pelanggan PLN harus 8-16 digit angka.", nomor: d };
    return { ok: true, pesan: "", nomor: d };
  }
  // Kategori lain (game, tagihan, emoney, hiburan, tv_berbayar, ...): ID alfanumerik wajar.
  const bersih = mentah.replace(/\s+/g, "");
  if (bersih.length < 5) return { ok: false, pesan: "ID tujuan terlalu pendek (minimal 5 karakter).", nomor: bersih };
  return { ok: true, pesan: "", nomor: bersih };
}

/* ---------- Kriptografi ringan ---------- */
/* Tanda tangan Digiflazz: md5(username + apiKey + refId). */
function buatSignDigiflazz(username, apiKey, refId) {
  return crypto.createHash("md5").update(String(username) + String(apiKey) + String(refId)).digest("hex");
}
/* Tanda tangan cek saldo Digiflazz: md5(username + apiKey + 'depo'). */
function buatSignSaldoDigiflazz(username, apiKey) {
  return crypto.createHash("md5").update(String(username) + String(apiKey) + "depo").digest("hex");
}
/* Hash PIN transaksi: sha256(pin + ':' + uid). Klien menghitung format yang sama. */
function hashPin(pin, uid) {
  return crypto.createHash("sha256").update(String(pin) + ":" + String(uid)).digest("hex");
}

/* ---------- Status Digiflazz ---------- */
/* Normalisasi status provider menjadi 'Sukses' | 'Pending' | 'Gagal'. */
function normalisasiStatusDigiflazz(status) {
  const s = String(status || "").toLowerCase();
  if (s.includes("sukses") || s === "success" || s === "berhasil") return "Sukses";
  if (s.includes("gagal") || s === "failed" || s === "error") return "Gagal";
  return "Pending";
}

module.exports = {
  formatRupiah,
  hitungHargaJual,
  normalisasiNomor,
  deteksiOperator,
  validasiNomorTujuan,
  buatSignDigiflazz,
  buatSignSaldoDigiflazz,
  hashPin,
  normalisasiStatusDigiflazz,
  PREFIX_OPERATOR,
  KATEGORI_HP,
};
