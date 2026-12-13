"use strict";
/*
 * lib-murni.js — fungsi murni LytoosPay (tanpa dependensi Firebase).
 * Dipakai oleh index.js (Cloud Function) dan diuji oleh tests/smoke.test.js.
 * Sebagian logika yang sama juga tertanam di index.html (blok LP_PURE)
 * untuk tampilan; bila mengubah rumus di sini, ubah juga di index.html,
 * dan sebaliknya.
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

/*
 * Total pembayaran pascabayar = tagihan asli provider + biaya admin.
 * Biaya admin dibentuk dari harga dasar produk tagihan (field `harga` di
 * katalog = biaya admin dasar) ditambah markup kategori 'tagihan' yang
 * diatur admin — memakai rumus hitungHargaJual yang sama seperti prabayar.
 */
function hitungTotalPascabayar(totalTagihan, biayaAdminDasar, markupMap) {
  const tagihan = Math.max(0, Math.round(Number(totalTagihan) || 0));
  const biayaAdmin = hitungHargaJual(biayaAdminDasar, markupMap, "tagihan");
  return { totalTagihan: tagihan, biayaAdmin: biayaAdmin, totalBayar: tagihan + biayaAdmin };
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

/* Kategori yang tujuannya WAJIB nomor HP Indonesia (08...). */
const KATEGORI_HP = ["pulsa", "internet", "telpon", "sms", "masa_aktif", "info_kartu", "perdana"];
/*
 * Kategori yang tujuannya BOLEH nomor HP atau ID alfanumerik:
 * - ewallet: akun Maxim (driver) dan beberapa dompet memakai ID non-08.
 * - voucher: kode voucher / nomor kartu bukan nomor HP.
 */
const KATEGORI_HP_ATAU_ID = ["ewallet", "voucher"];

/*
 * Validasi nomor/ID tujuan per kategori.
 * Kembali { ok:Boolean, pesan:String, nomor:String(ternormalisasi) }.
 */
function validasiNomorTujuan(nomor, kategori, provider) {
  const mentah = String(nomor == null ? "" : nomor).trim();
  if (!mentah) return { ok: false, pesan: "Nomor / ID tujuan wajib diisi.", nomor: "" };
  // DANA Bebas Nominal berkategori tagihan (alur pasca) tetapi tujuannya
  // nomor HP: wajib validasi + normalisasi HP, bukan fallback alfanumerik.
  if (KATEGORI_HP.indexOf(kategori) !== -1 || provider === "ewallet_bebas") {
    if (/[A-Za-z]/.test(mentah)) return { ok: false, pesan: "Nomor HP tidak valid. Gunakan format 08xxxxxxxxxx (10-13 digit).", nomor: "" };
    const d = normalisasiNomor(mentah);
    if (!/^08\d{8,11}$/.test(d)) {
      return { ok: false, pesan: "Nomor HP tidak valid. Gunakan format 08xxxxxxxxxx (10-13 digit).", nomor: d };
    }
    return { ok: true, pesan: "", nomor: d };
  }
  if (KATEGORI_HP_ATAU_ID.indexOf(kategori) !== -1) {
    // Nomor HP tetap diterima apa adanya (dinormalisasi)…
    const d = normalisasiNomor(mentah);
    if (/^08\d{8,11}$/.test(d)) return { ok: true, pesan: "", nomor: d };
    // …selain itu terima ID alfanumerik wajar (ID Maxim, kode voucher, dll).
    const bersih = mentah.replace(/\s+/g, "");
    if (!/^[A-Za-z0-9._-]{5,32}$/.test(bersih)) {
      return { ok: false, pesan: "Tujuan tidak valid. Isi nomor HP (08...) atau ID tujuan minimal 5 karakter.", nomor: bersih };
    }
    return { ok: true, pesan: "", nomor: bersih };
  }
  if (kategori === "token_pln" || kategori === "token_gas") {
    if (/[A-Za-z]/.test(mentah)) return { ok: false, pesan: "Nomor meter / ID pelanggan harus angka saja.", nomor: "" };
    const d = mentah.replace(/[^\d]/g, "");
    if (!/^\d{8,16}$/.test(d)) return { ok: false, pesan: "Nomor meter / ID pelanggan harus 8-16 digit angka.", nomor: d };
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

/*
 * Hash PIN transaksi — HANYA di server (koleksi userSecrets, Admin SDK).
 * Format tersimpan: "scrypt$<saltHex>$<hashHex>" (scrypt N=16384, kunci 32 byte).
 * PIN diikat ke UID agar hash tidak bisa dipindah antar akun.
 */
function buatHashPinServer(pin, uid, saltHex) {
  const salt = saltHex ? Buffer.from(saltHex, "hex") : crypto.randomBytes(16);
  const turunan = crypto.scryptSync(String(pin) + ":" + String(uid), salt, 32);
  return "scrypt$" + salt.toString("hex") + "$" + turunan.toString("hex");
}
function verifikasiPinServer(pin, uid, tersimpan) {
  try {
    const bagian = String(tersimpan || "").split("$");
    if (bagian.length !== 3 || bagian[0] !== "scrypt") return false;
    const salt = Buffer.from(bagian[1], "hex");
    const diharapkan = Buffer.from(bagian[2], "hex");
    if (diharapkan.length !== 32) return false;
    const turunan = crypto.scryptSync(String(pin) + ":" + String(uid), salt, 32);
    return crypto.timingSafeEqual(turunan, diharapkan);
  } catch (e) {
    return false;
  }
}
/*
 * Hash PIN format LAMA (SHA-256 pin:uid) — hanya untuk memverifikasi PIN
 * pengguna lama saat migrasi ke format server; jangan dipakai menyimpan baru.
 */
function hashPinLegacy(pin, uid) {
  return crypto.createHash("sha256").update(String(pin) + ":" + String(uid)).digest("hex");
}

/* ---------- Idempotensi order ---------- */
/*
 * refId transaksi diturunkan secara deterministik dari clientRequestId yang
 * dibuat klien per tampilan konfirmasi. Panggilan ulang (klik ganda, retry
 * jaringan) menghasilkan refId yang sama -> dokumen transaksi yang sama,
 * saldo tidak terpotong dua kali.
 */
function refIdDariClientRequestId(uid, clientRequestId) {
  const h = crypto.createHash("sha256").update(String(uid) + ":" + String(clientRequestId)).digest("hex");
  return "LP" + h.slice(0, 20).toUpperCase();
}
function clientRequestIdValid(v) {
  return typeof v === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(v);
}
/* SKU dipakai sebagai ID dokumen Firestore — tolak karakter jalur. */
function skuValid(v) {
  return typeof v === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(v) && v.indexOf("/") === -1 && v !== "." && v !== "..";
}

/* ---------- Status Digiflazz ---------- */
/*
 * Kode rc Digiflazz yang merupakan PENOLAKAN FINAL yang jelas (transaksi
 * pasti tidak diproses — aman dinyatakan Gagal & refund):
 *   "41" tanda tangan / akses tidak valid, "44" saldo Digiflazz tidak cukup,
 *   "45" nomor tujuan / produk tidak valid.
 * Kode bermasalah SEMENTARA yang TIDAK boleh memicu refund:
 *   "03" transaksi sedang diproses, "99" DF Router Issue (gangguan router
 *   Digiflazz — transaksi bisa tetap berlanjut & sukses beberapa saat lagi).
 */
const RC_TOLAK_FINAL = ["41", "44", "45"];
const RC_BELUM_FINAL = ["03", "99"];

/*
 * Normalisasi status provider menjadi 'Sukses' | 'Pending' | 'Gagal'.
 * Aturan (audit konfirmasi 9 Des 2026, temuan M-02):
 *   - String status eksplisit selalu menang: "Sukses" -> Sukses,
 *     "Gagal" -> Gagal.
 *   - String "Pending" DILINDUNGI: tidak pernah diubah menjadi Gagal hanya
 *     karena rc — provider menyatakan transaksi belum final; status akhir
 *     datang lewat webhook / cek status. (Refund prematur = kerugian nyata
 *     bila transaksi ternyata sukses sesudahnya.)
 *   - rc "00" -> Sukses; rc "03"/"99" -> Pending.
 *   - Tanpa string status yang jelas: rc penolakan final -> Gagal;
 *     rc lain / kosong / tak dikenal -> Pending (aman: tidak refund prematur).
 */
function normalisasiStatusDigiflazz(status, rc) {
  const s = String(status || "").toLowerCase();
  if (s.includes("sukses") || s === "success" || s === "berhasil") return "Sukses";
  if (s.includes("gagal") || s === "failed" || s === "error") return "Gagal";
  const r = rc == null ? "" : String(rc).trim();
  if (r === "00") return "Sukses";
  if (RC_BELUM_FINAL.indexOf(r) !== -1) return "Pending";
  if (s.includes("pending")) return "Pending";
  if (RC_TOLAK_FINAL.indexOf(r) !== -1) return "Gagal";
  return "Pending";
}

/*
 * Tafsir jawaban HTTP dari provider (dipakai postJson di index.js).
 * Digiflazz kerap menjawab penolakan DEFINITIF dengan HTTP 4xx berisi body
 * JSON { data: { status, rc, message } } — body itu harus diteruskan ke
 * pemanggil agar status bisa dinormalisasi (Gagal -> refund), BUKAN dibuang
 * sebagai error jaringan (yang akan menggantungkan transaksi di Pending
 * selamanya). Error jaringan murni — timeout, koneksi putus, HTTP 5xx,
 * body non-JSON — tetap diperlakukan sebagai error (status Pending aman).
 * Mengembalikan { ok:true, data } atau { ok:false, pesan }.
 */
function tafsirJawabanHttp(statusCode, buf) {
  const teks = String(buf == null ? "" : buf);
  let parsed = null;
  try { parsed = JSON.parse(teks); } catch (e) { parsed = null; }
  if (statusCode >= 400 && statusCode < 500) {
    if (parsed && parsed.data && typeof parsed.data === "object" &&
        (parsed.data.rc != null || parsed.data.status != null)) {
      return { ok: true, data: parsed };
    }
    return { ok: false, pesan: "Provider menjawab HTTP " + statusCode + ": " + teks.slice(0, 200) };
  }
  if (statusCode >= 400) {
    return { ok: false, pesan: "Provider menjawab HTTP " + statusCode + ": " + teks.slice(0, 200) };
  }
  if (parsed) return { ok: true, data: parsed };
  return { ok: false, pesan: "Jawaban provider tidak terbaca: " + teks.slice(0, 200) };
}

/* ---------- Pascabayar ---------- */
/*
 * Tafsir satu string nominal provider menjadi angka.
 * Aturan (didokumentasikan — angka mentah provider tidak selalu konsisten):
 *  - "." dan "," dua-duanya ada: format id-ID penuh, titik = ribuan dan
 *    koma = desimal ("1.234.567,89" -> 1234567.89).
 *  - Koma saja: koma = desimal ("98500,50" -> 98500.5).
 *  - Banyak titik: pemisah ribuan id-ID ("1.234.567" -> 1234567).
 *  - Satu titik: ribuan id-ID HANYA bila tepat 3 digit sesudah titik dan
 *    bagian bulatnya <= 3 digit ("98.500" -> 98500); selain itu titik adalah
 *    desimal standar ("100000.00" -> 100000, BUKAN 10000000).
 */
function tafsirAngkaString(v) {
  const s = String(v).replace(/[^\d.,-]/g, "");
  if (!s) return 0;
  const titik = (s.match(/\./g) || []).length;
  const koma = (s.match(/,/g) || []).length;
  let norm = s;
  if (titik && koma) {
    norm = s.replace(/\./g, "").replace(",", ".");
  } else if (koma) {
    norm = s.replace(",", ".");
  } else if (titik > 1) {
    norm = s.replace(/\./g, "");
  } else if (titik === 1) {
    const bagian = s.split(".");
    if (bagian[1].length === 3 && bagian[0].replace("-", "").length <= 3) {
      norm = s.replace(".", "");
    }
  }
  const n = Number(norm);
  return isFinite(n) ? n : 0;
}
function angkaPertama(kandidat) {
  // Angka JS dipakai apa adanya; string ditafsir per aturan tafsirAngkaString.
  // Nominal rupiah pada akhirnya dibulatkan oleh pemanggil (Math.round).
  for (const v of kandidat) {
    if (v == null || v === "") continue;
    if (typeof v === "number") {
      if (isFinite(v) && v > 0) return v;
      continue;
    }
    const n = tafsirAngkaString(v);
    if (isFinite(n) && n > 0) return n;
  }
  return 0;
}
/*
 * Normalisasi jawaban inquiry pascabayar Digiflazz (commands "inq-pasca")
 * menjadi { namaPelanggan, totalTagihan, periode, status, rc, sn,
 *           hargaModal, hargaJualProvider }.
 * Field Digiflazz tersebar di data.* dan data.desc.* — dicari toleran.
 * hargaModal = d.price (yang benar-benar dipotong Digiflazz dari saldo
 * deposit penjual); hargaJualProvider = d.selling_price (saran harga jual
 * dari Digiflazz). Keduanya dipakai penjaga modal di sesuaikanTotalPascabayar.
 */
function normalisasiInquiryPascabayar(d) {
  d = d || {};
  const desc = d.desc && typeof d.desc === "object" ? d.desc : {};
  const total = angkaPertama([
    d.bill_amount, d.total_bill, d.amount, d.nominal_tagihan, d.tagihan,
    desc.bill_amount, desc.total_bill, desc.amount, desc.nominal, desc.tagihan,
    d.price,
  ]);
  return {
    namaPelanggan: String(d.customer_name || desc.customer_name || d.customerName || ""),
    totalTagihan: Math.round(total),
    periode: String(d.period || desc.period || d.periode || ""),
    status: normalisasiStatusDigiflazz(d.status, d.rc),
    rc: d.rc == null ? "" : String(d.rc),
    sn: String(d.sn || ""),
    hargaModal: Math.round(angkaPertama([d.price, desc.price])),
    hargaJualProvider: Math.round(angkaPertama([d.selling_price, desc.selling_price])),
  };
}

/*
 * Penjaga modal pascabayar (audit konfirmasi 9 Des 2026, temuan M-03):
 * totalBayar ke pelanggan TIDAK BOLEH lebih rendah dari hargaModal provider
 * (d.price) — bila biaya admin hasil markup belum menutup selisihnya, biaya
 * admin dinaikkan tepat sebesar kekurangan itu. Bila hargaModal tidak
 * terbaca (0), hasil ditandai hargaTakLengkap agar pemanggil bisa
 * memperlakukannya secara aman (jangan memotong saldo buta).
 * `hitung` = hasil hitungTotalPascabayar(). Tidak mengubah argumen.
 */
function sesuaikanTotalPascabayar(hitung, hargaModal) {
  const modal = Math.max(0, Math.round(Number(hargaModal) || 0));
  const hasil = {
    totalTagihan: hitung.totalTagihan,
    biayaAdmin: hitung.biayaAdmin,
    totalBayar: hitung.totalBayar,
    hargaModal: modal,
    hargaTakLengkap: modal <= 0,
    disesuaikan: false,
  };
  if (modal > 0 && hasil.totalBayar < modal) {
    hasil.biayaAdmin += modal - hasil.totalBayar;
    hasil.totalBayar = modal;
    hasil.disesuaikan = true;
  }
  return hasil;
}

module.exports = {
  formatRupiah,
  hitungHargaJual,
  hitungTotalPascabayar,
  normalisasiNomor,
  deteksiOperator,
  validasiNomorTujuan,
  buatSignDigiflazz,
  buatSignSaldoDigiflazz,
  buatHashPinServer,
  verifikasiPinServer,
  hashPinLegacy,
  refIdDariClientRequestId,
  clientRequestIdValid,
  skuValid,
  normalisasiStatusDigiflazz,
  tafsirJawabanHttp,
  normalisasiInquiryPascabayar,
  sesuaikanTotalPascabayar,
  angkaPertama,
  RC_TOLAK_FINAL,
  RC_BELUM_FINAL,
  PREFIX_OPERATOR,
  KATEGORI_HP,
  KATEGORI_HP_ATAU_ID,
};
