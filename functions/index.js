"use strict";
/*
 * LytoosPay — Jembatan Digiflazz (Firebase Cloud Functions, API v2)
 * =================================================================
 * Menggantikan jembatan Google Apps Script lama. Semua perubahan saldo
 * pengguna terjadi DI SINI (Admin SDK, melewati Security Rules) — klien
 * tidak bisa menulis saldo, transaksi, atau status apa pun.
 *
 * Satu callable `digiflazzBridge` dengan field `action`:
 *   - order          { sku, tujuan, pin, clientRequestId } -> transaksi prabayar (idempoten)
 *   - cekTagihan     { sku, tujuan }                       -> inquiry pascabayar (inq-pasca)
 *   - bayarTagihan   { inqId, pin }                        -> bayar pascabayar (pay-pasca)
 *   - cekStatus      { refId }                             -> tanya ulang status ke Digiflazz
 *   - cekPin         {}                                    -> { sudahAda } status PIN pengguna
 *   - aturPin        { pinBaru, pinLama? }                 -> buat/ganti PIN (server, scrypt)
 *   - approveDeposit { depositId }   (admin)               -> setujui deposit, saldo masuk
 *   - rejectDeposit  { depositId }   (admin)               -> tolak deposit
 *   - saldoProvider  {}              (admin)               -> cek saldo deposit di Digiflazz
 *   - statusProvider {}              (admin)               -> status kredensial (tanpa nilai rahasia)
 *   - simpanProvider { username, mode, apiKeyBaru?, secretBaru? } (admin)
 *                                                          -> tulis config/provider dari server
 *
 * CATATAN PASCABAYAR: ref_id pay-pasca WAJIB sama dengan ref_id inq-pasca
 * (spesifikasi Digiflazz) — refId transaksi pascabayar = inqId itu sendiri.
 * config/provider TIDAK bisa diakses klien (rules menolak total); Panel
 * Admin hanya lewat dua aksi admin di atas.
 * Plus HTTP webhook `digiflazzWebhook` untuk callback status dari Digiflazz.
 *
 * Konfigurasi dibaca dari Firestore:
 *   config/provider : { username, apiKey, mode: 'live'|'demo', webhookSecret } (admin)
 *   config/app      : { markup: {...}, pembayaran: {...} }
 *   config/public   : { waAdmin, providerLive } — ringkasan aman untuk publik,
 *                     ditulis oleh Panel Admin bersamaan dengan config di atas.
 *   config/admin    : { uids: [uidAdmin, ...] }
 *   userSecrets/{uid} : { pinHash } — hash PIN scrypt, HANYA Admin SDK.
 * Bila config/provider belum ada / mode != 'live', transaksi berjalan dalam
 * MODE DEMO (simulasi, berlabel jelas di aplikasi dan di dokumen transaksi).
 */
const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const admin = require("firebase-admin");
const crypto = require("crypto");
const https = require("https");
const M = require("./lib-murni");

admin.initializeApp();
const db = admin.firestore();
const TS = admin.firestore.FieldValue.serverTimestamp;
const INC = admin.firestore.FieldValue.increment;

const URL_TRANSAKSI = "https://api.digiflazz.com/v1/transaction";
const URL_SALDO = "https://api.digiflazz.com/v1/cek-saldo";
const PIN_SALAH_MAKS = 5;
const PIN_KUNCI_MS = 15 * 60 * 1000;
const INQUIRY_BERLAKU_MS = 15 * 60 * 1000;

/* ---------------- Pembantu ---------------- */
async function bacaDok(path) {
  const snap = await db.doc(path).get();
  return snap.exists ? snap.data() : null;
}
async function daftarAdmin() {
  const cfg = await bacaDok("config/admin");
  return cfg && Array.isArray(cfg.uids) ? cfg.uids : [];
}
async function adalahAdmin(uid) {
  return (await daftarAdmin()).indexOf(uid) !== -1;
}
async function modeLive() {
  const p = await bacaDok("config/provider");
  if (!p || !p.username || !p.apiKey) return { live: false, provider: p };
  return { live: p.mode === "live", provider: p };
}
function gagal(code, pesan) {
  throw new HttpsError(code, pesan);
}
/* Ringkas pesan error provider sebelum ditampilkan ke pengguna / disimpan
 * di dokumen transaksi (yang tercetak di struk): buang tag HTML (jawaban
 * 502/503 provider bisa berupa halaman HTML), rapikan spasi, batasi panjang. */
function ringkasPesanProvider(e) {
  let s = String((e && e.message) || e || "");
  s = s.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  if (s.length > 120) s = s.slice(0, 120) + "…";
  return s || "gangguan jaringan";
}

/* POST JSON memakai https bawaan Node (tanpa dependensi tambahan). */
function postJson(url, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = https.request(
      url,
      { method: "POST", headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) }, timeout: timeoutMs || 30000 },
      (res) => {
        let buf = "";
        res.on("data", (c) => (buf += c));
        res.on("end", () => {
          // Penolakan definitif Digiflazz sering tiba sebagai HTTP 4xx +
          // body JSON { data: { rc, status } }: body diteruskan ke pemanggil
          // agar status dinormalisasi (Gagal -> refund), bukan digantung
          // sebagai error jaringan. Logika tafsirnya murni & teruji:
          // M.tafsirJawabanHttp (lihat lib-murni.js, temuan audit M-01).
          const tafsir = M.tafsirJawabanHttp(res.statusCode, buf);
          if (tafsir.ok) resolve(tafsir.data);
          else reject(new Error(tafsir.pesan));
        });
      }
    );
    req.on("timeout", () => req.destroy(new Error("Provider tidak menjawab (timeout).")));
    req.on("error", reject);
    req.write(data);
    req.end();
  });
}

async function panggilTransaksiDigiflazz(provider, sku, tujuan, refId, commands) {
  const body = {
    username: provider.username,
    buyer_sku_code: sku,
    customer_no: tujuan,
    ref_id: refId,
    sign: M.buatSignDigiflazz(provider.username, provider.apiKey, refId),
  };
  if (commands) body.commands = commands;
  const hasil = await postJson(URL_TRANSAKSI, body);
  return (hasil && hasil.data) || {};
}

async function cariProduk(sku) {
  if (!M.skuValid(sku)) gagal("invalid-argument", "SKU produk tidak valid.");
  const snap = await db.doc("products/" + sku).get();
  if (snap.exists) return snap.data();
  const q = await db.collection("products").where("sku", "==", sku).limit(1).get();
  if (!q.empty) return q.docs[0].data();
  return null;
}

/*
 * Terapkan status final ke dokumen transaksi; refund saldo bila Gagal
 * dan belum pernah direfund. Dipakai order, bayarTagihan, cekStatus, webhook.
 * Keputusan refund dihitung DI DALAM callback transaksi (aman dari retry
 * callback dan dari balapan antar pemanggil).
 */
async function terapkanStatus(refId, status, sn, pesan, rc) {
  const ref = db.doc("transactions/" + refId);
  await db.runTransaction(async (t) => {
    const snap = await t.get(ref);
    if (!snap.exists) return;
    const tx = snap.data();
    if (tx.status === "Sukses" || tx.status === "Gagal") return; // sudah final
    const update = { status: status, sn: sn || tx.sn || "", pesan: pesan || tx.pesan || "", diperbaruiPada: TS() };
    if (rc) update.rc = rc;
    let perluRefund = false;
    if (status === "Gagal" && !tx.refund) {
      update.refund = true;
      perluRefund = true;
    }
    t.update(ref, update);
    if (perluRefund) {
      t.update(db.doc("users/" + tx.uid), { saldo: INC(Number(tx.hargaJual) || 0) });
    }
  });
  const akhir = await ref.get();
  return akhir.exists ? akhir.data() : null;
}

function ringkasTx(refId, tx) {
  const r = {
    refId: refId,
    sku: tx.sku, namaProduk: tx.namaProduk, kategori: tx.kategori, tujuan: tx.tujuan,
    hargaJual: tx.hargaJual, status: tx.status, sn: tx.sn || "", pesan: tx.pesan || "",
    demo: !!tx.demo,
  };
  if (tx.pascabayar) {
    r.pascabayar = true;
    r.totalTagihan = tx.totalTagihan || 0;
    r.biayaAdmin = tx.biayaAdmin || 0;
    r.namaPelanggan = tx.namaPelanggan || "";
    r.periode = tx.periode || "";
  }
  return r;
}

/* ---------------- PIN transaksi (server) ---------------- */
/*
 * PIN disimpan sebagai hash scrypt di userSecrets/{uid} yang hanya bisa
 * diakses Admin SDK. Ganti PIN wajib PIN lama; 5x salah -> kunci 15 menit.
 * PIN lama format SHA-256 di users/{uid}.pinHash diverifikasi sekali lalu
 * dimigrasikan ke format server dan dihapus dari dokumen pengguna.
 */
async function pinSudahAda(uid) {
  const rahasia = await bacaDok("userSecrets/" + uid);
  if (rahasia && rahasia.pinHash) return true;
  const user = await bacaDok("users/" + uid);
  return !!(user && user.pinHash);
}

/* Lempar error bila akun sedang terkunci PIN (dipakai semua jalur PIN). */
function pastikanTidakTerkunciPin(rahasia) {
  const kunciMs = rahasia && rahasia.terkunciSampai && typeof rahasia.terkunciSampai.toMillis === "function"
    ? rahasia.terkunciSampai.toMillis() : 0;
  if (kunciMs > Date.now()) {
    gagal("failed-precondition", "PIN terkunci sementara karena terlalu banyak percobaan salah. Coba lagi pukul " +
      new Date(kunciMs).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" }) + ".");
  }
}

/* Catat satu percobaan PIN salah secara atomik; kunci 15 menit pada
 * percobaan ke-PIN_SALAH_MAKS. Berlaku untuk SEMUA jalur verifikasi,
 * termasuk jalur migrasi PIN lama (temuan audit m-04: jalur lama dulu
 * tidak mencatat kegagalan sama sekali sehingga bebas ditebak). */
async function catatPinSalah(refRahasia) {
  await db.runTransaction(async (t) => {
    const snap = await t.get(refRahasia);
    const cur = snap.exists ? (Number(snap.data().gagalPin) || 0) : 0;
    const baru = cur + 1;
    const upd = { gagalPin: baru >= PIN_SALAH_MAKS ? 0 : baru };
    if (baru >= PIN_SALAH_MAKS) {
      upd.terkunciSampai = admin.firestore.Timestamp.fromMillis(Date.now() + PIN_KUNCI_MS);
    }
    t.set(refRahasia, upd, { merge: true });
  });
}

async function verifikasiPinAtauGagal(uid, pin) {
  const refRahasia = db.doc("userSecrets/" + uid);
  const rahasia = await bacaDok("userSecrets/" + uid);
  // Kunci berlaku lintas jalur — diperiksa sebelum verifikasi apa pun.
  pastikanTidakTerkunciPin(rahasia);
  if (rahasia && rahasia.pinHash) {
    if (M.verifikasiPinServer(pin, uid, rahasia.pinHash)) {
      if (rahasia.gagalPin) await refRahasia.update({ gagalPin: 0 }).catch(() => {});
      return;
    }
    await catatPinSalah(refRahasia);
    gagal("permission-denied", "PIN transaksi salah.");
  }
  // Migrasi format lama (SHA-256 di dokumen users) — ikut lockout yang sama.
  const userRef = db.doc("users/" + uid);
  const userSnap = await userRef.get();
  const legacy = userSnap.exists ? userSnap.data().pinHash : null;
  if (!legacy) gagal("failed-precondition", "PIN transaksi belum dibuat. Buat PIN dulu ya sebelum bertransaksi.");
  if (legacy !== M.hashPinLegacy(pin, uid)) {
    await catatPinSalah(refRahasia);
    gagal("permission-denied", "PIN transaksi salah.");
  }
  await refRahasia.set(
    { pinHash: M.buatHashPinServer(pin, uid), gagalPin: 0, dibuatPada: TS() },
    { merge: true }
  );
  await userRef.update({ pinHash: admin.firestore.FieldValue.delete() }).catch(() => {});
}

async function aksiCekPin(uid) {
  return { ok: true, sudahAda: await pinSudahAda(uid) };
}

async function aksiAturPin(uid, data) {
  const pinBaru = String(data.pinBaru || "");
  if (!/^\d{6}$/.test(pinBaru)) gagal("invalid-argument", "PIN baru harus 6 digit angka.");
  if (await pinSudahAda(uid)) {
    const pinLama = String(data.pinLama || "");
    if (!/^\d{6}$/.test(pinLama)) gagal("invalid-argument", "PIN lama wajib diisi (6 digit angka) untuk mengganti PIN.");
    await verifikasiPinAtauGagal(uid, pinLama);
  }
  await db.doc("userSecrets/" + uid).set(
    { pinHash: M.buatHashPinServer(pinBaru, uid), gagalPin: 0, terkunciSampai: null, diperbaruiPada: TS() },
    { merge: true }
  );
  // Bersihkan hash format lama dari dokumen pengguna (bila masih ada).
  await db.doc("users/" + uid).update({ pinHash: admin.firestore.FieldValue.delete() }).catch(() => {});
  return { ok: true, sudahAda: true };
}

/* ---------------- Aksi: order (prabayar, idempoten) ---------------- */
async function aksiOrder(uid, data) {
  const sku = String(data.sku || "").trim();
  if (!sku) gagal("invalid-argument", "SKU produk tidak dikenal.");
  const pin = String(data.pin || "");
  if (!/^\d{6}$/.test(pin)) gagal("invalid-argument", "PIN transaksi harus 6 digit angka.");

  // Idempotensi: refId deterministik dari clientRequestId per konfirmasi.
  let refId;
  if (data.clientRequestId != null && String(data.clientRequestId) !== "") {
    if (!M.clientRequestIdValid(String(data.clientRequestId))) {
      gagal("invalid-argument", "clientRequestId tidak valid.");
    }
    refId = M.refIdDariClientRequestId(uid, String(data.clientRequestId));
    const sudah = await db.doc("transactions/" + refId).get();
    if (sudah.exists) {
      const txAda = sudah.data();
      if (txAda.uid !== uid) gagal("permission-denied", "clientRequestId sudah dipakai akun lain.");
      return { ok: true, transaksi: ringkasTx(refId, txAda), duplikat: true };
    }
  } else {
    refId = "LP" + Date.now().toString(36).toUpperCase() + crypto.randomBytes(3).toString("hex").toUpperCase();
  }

  const produk = await cariProduk(sku);
  if (!produk) gagal("not-found", "Produk tidak ditemukan di katalog.");
  if (produk.aktif === false) gagal("failed-precondition", "Produk sedang nonaktif. Pilih produk lain.");
  if (produk.kategori === "tagihan") {
    gagal("invalid-argument", "Produk tagihan bersifat pascabayar — gunakan cekTagihan lalu bayarTagihan.");
  }

  const valid = M.validasiNomorTujuan(data.tujuan, produk.kategori, produk.provider);
  if (!valid.ok) gagal("invalid-argument", valid.pesan);
  const tujuan = valid.nomor;

  const userRef = db.doc("users/" + uid);
  const userSnap = await userRef.get();
  if (!userSnap.exists) gagal("failed-precondition", "Profil pengguna belum terdaftar. Keluar lalu masuk lagi.");
  const user = userSnap.data();

  await verifikasiPinAtauGagal(uid, pin);

  const appCfg = (await bacaDok("config/app")) || {};
  const hargaJual = M.hitungHargaJual(produk.harga, appCfg.markup || {}, produk.kategori);
  if (!(hargaJual > 0)) gagal("failed-precondition", "Harga produk belum diatur dengan benar. Hubungi admin.");
  const { live, provider } = await modeLive();

  const txRef = db.doc("transactions/" + refId);

  // Potong saldo + buat dokumen transaksi secara atomik (create: anti ganda).
  try {
    await db.runTransaction(async (t) => {
      const u = await t.get(userRef);
      const saldo = Number((u.data() || {}).saldo) || 0;
      if (saldo < hargaJual) {
        gagal("failed-precondition", "Saldo tidak cukup. Saldo kamu " + M.formatRupiah(saldo) + ", harga produk " + M.formatRupiah(hargaJual) + ". Top up dulu ya.");
      }
      t.update(userRef, { saldo: INC(-hargaJual) });
      t.create(txRef, {
        refId: refId, uid: uid,
        namaPengguna: user.nama || user.username || "",
        sku: produk.sku, namaProduk: produk.nama_produk || produk.sku,
        kategori: produk.kategori || "", provider: produk.provider || "",
        tujuan: tujuan, hargaModal: Number(produk.harga) || 0, hargaJual: hargaJual,
        status: "Pending", sn: "", pesan: live ? "Menghubungi provider..." : "MODE DEMO — transaksi simulasi.",
        demo: !live, refund: false,
        dibuatPada: TS(), diperbaruiPada: TS(),
      });
    });
  } catch (e) {
    // Balapan idempotensi: dokumen keburu dibuat panggilan kembar dengan
    // clientRequestId yang sama -> order SUDAH terproses; kembalikan yang ada.
    const ada = await txRef.get();
    if (ada.exists && ada.data().uid === uid) {
      return { ok: true, transaksi: ringkasTx(refId, ada.data()), duplikat: true };
    }
    throw e;
  }

  // Hubungi provider (atau simulasi demo).
  if (!live) {
    // Aturan demo terdokumentasi: nomor berakhiran 999 -> simulasi Gagal (uji refund).
    if (/999$/.test(tujuan)) {
      const tx = await terapkanStatus(refId, "Gagal", "", "MODE DEMO: kegagalan disimulasikan untuk nomor berakhiran 999. Saldo dikembalikan.", "DEMO");
      return { ok: true, transaksi: ringkasTx(refId, tx) };
    }
    const snDemo = "DEMO" + crypto.randomBytes(4).toString("hex").toUpperCase();
    const tx = await terapkanStatus(refId, "Sukses", snDemo, "MODE DEMO — bukan transaksi sungguhan.", "DEMO");
    return { ok: true, transaksi: ringkasTx(refId, tx) };
  }

  try {
    const d = await panggilTransaksiDigiflazz(provider, produk.sku, tujuan, refId);
    const status = M.normalisasiStatusDigiflazz(d.status, d.rc);
    const tx = await terapkanStatus(refId, status, d.sn || "", d.message || "", d.rc || "");
    return { ok: true, transaksi: ringkasTx(refId, tx) };
  } catch (e) {
    // Provider tidak menjawab: status tetap Pending (saldo TIDAK direfund —
    // transaksi bisa saja sebenarnya terkirim). Pengguna/admin dapat Cek Status.
    await txRef.update({ pesan: "Menunggu konfirmasi provider: " + ringkasPesanProvider(e), diperbaruiPada: TS() }).catch(() => {});
    const snap = await txRef.get();
    return { ok: true, transaksi: ringkasTx(refId, snap.data()) };
  }
}

/* ---------------- Pascabayar: cekTagihan + bayarTagihan ---------------- */
async function aksiCekTagihan(uid, data) {
  const sku = String(data.sku || "").trim();
  if (!sku) gagal("invalid-argument", "SKU produk tidak dikenal.");
  const produk = await cariProduk(sku);
  if (!produk) gagal("not-found", "Produk tidak ditemukan di katalog.");
  if (produk.aktif === false) gagal("failed-precondition", "Produk sedang nonaktif. Pilih produk lain.");
  if (produk.kategori !== "tagihan") gagal("invalid-argument", "Produk ini bukan tagihan pascabayar.");

  const valid = M.validasiNomorTujuan(data.tujuan, "tagihan", produk.provider);
  if (!valid.ok) gagal("invalid-argument", valid.pesan);
  const tujuan = valid.nomor;

  const appCfg = (await bacaDok("config/app")) || {};
  const { live, provider } = await modeLive();
  const inqId = "INQ" + Date.now().toString(36).toUpperCase() + crypto.randomBytes(3).toString("hex").toUpperCase();

  let namaPelanggan = "", totalTagihan = 0, periode = "", hargaModalProvider = 0;
  if (!live) {
    // Simulasi demo deterministik dari digit nomor pelanggan (bukan acak liar).
    let jumlahDigit = 0;
    for (const ch of tujuan.replace(/[^\d]/g, "")) jumlahDigit += Number(ch);
    totalTagihan = 75000 + (jumlahDigit % 24) * 12500;
    namaPelanggan = "Pelanggan Demo (simulasi)";
    periode = "Periode berjalan (demo)";
  } else {
    // Kegagalan jaringan/provider dibungkus HttpsError agar klien menerima
    // pesan Bahasa Indonesia yang jelas, bukan error mentah "INTERNAL".
    let d;
    try {
      d = await panggilTransaksiDigiflazz(provider, produk.sku, tujuan, inqId, "inq-pasca");
    } catch (e) {
      gagal("unavailable", "Provider belum bisa dihubungi saat cek tagihan. Coba lagi sebentar lagi.");
    }
    const n = M.normalisasiInquiryPascabayar(d);
    if (n.status === "Gagal") {
      gagal("unavailable", "Provider menolak cek tagihan" + (n.rc ? " (rc " + n.rc + ")" : "") + ": " + (d.message || "nomor pelanggan tidak ditemukan / tagihan tidak tersedia."));
    }
    if (!n.totalTagihan) {
      gagal("unavailable", "Total tagihan tidak terbaca dari jawaban provider. Coba lagi, atau hubungi admin.");
    }
    namaPelanggan = n.namaPelanggan;
    totalTagihan = n.totalTagihan;
    periode = n.periode;
    hargaModalProvider = n.hargaModal;
  }

  // Penjaga modal (temuan M-03): totalBayar tidak boleh di bawah modal yang
  // benar-benar dipotong Digiflazz (d.price) — biaya admin dinaikkan untuk
  // menutup selisihnya. Mode demo: modal = totalTagihan itu sendiri.
  const dasar = M.hitungTotalPascabayar(totalTagihan, produk.harga, appCfg.markup || {});
  const hitung = M.sesuaikanTotalPascabayar(dasar, live ? hargaModalProvider : totalTagihan);
  // Harga modal provider tidak terbaca pada inquiry LIVE: tolak sejak cek
  // tagihan (bukan menunggu pengguna sampai tahap bayar) — penjaga yang sama
  // tetap dipertahankan di aksiBayarTagihan.
  if (live && hitung.hargaTakLengkap) {
    gagal("unavailable", "Data harga provider untuk tagihan ini tidak lengkap, jadi cek tagihan ditahan demi keamanan. Coba lagi sebentar lagi, atau hubungi admin.");
  }
  await db.doc("inquiries/" + inqId).set({
    uid: uid, sku: produk.sku,
    namaProduk: produk.nama_produk || produk.sku,
    kategori: "tagihan", provider: produk.provider || "",
    tujuan: tujuan, namaPelanggan: namaPelanggan, periode: periode,
    totalTagihan: hitung.totalTagihan, biayaAdmin: hitung.biayaAdmin, totalBayar: hitung.totalBayar,
    hargaModalProvider: hitung.hargaModal, hargaTakLengkap: live ? hitung.hargaTakLengkap : false,
    demo: !live, dibayar: false, refId: "",
    dibuatPada: TS(),
  });
  return {
    ok: true,
    inquiry: {
      inqId: inqId, sku: produk.sku, namaProduk: produk.nama_produk || produk.sku,
      tujuan: tujuan, namaPelanggan: namaPelanggan, periode: periode,
      totalTagihan: hitung.totalTagihan, biayaAdmin: hitung.biayaAdmin, totalBayar: hitung.totalBayar,
      demo: !live,
    },
  };
}

async function aksiBayarTagihan(uid, data) {
  const inqId = String(data.inqId || "").trim();
  if (!/^[A-Za-z0-9_-]{8,40}$/.test(inqId)) gagal("invalid-argument", "inqId tidak valid.");
  const pin = String(data.pin || "");
  if (!/^\d{6}$/.test(pin)) gagal("invalid-argument", "PIN transaksi harus 6 digit angka.");

  const inqRef = db.doc("inquiries/" + inqId);
  const inqSnap = await inqRef.get();
  if (!inqSnap.exists) gagal("not-found", "Hasil cek tagihan tidak ditemukan. Cek ulang tagihannya.");
  const inq = inqSnap.data();
  if (inq.uid !== uid) gagal("permission-denied", "Hasil cek tagihan ini bukan milikmu.");

  // FATAL (audit konfirmasi): API pascabayar Digiflazz MEWAJIBKAN ref_id
  // pay-pasca SAMA PERSIS dengan ref_id inq-pasca. Maka refId transaksi =
  // inqId itu sendiri (sekaligus ID dokumen transactions) — idempotensi
  // tetap terjaga lewat t.create + flag inq.dibayar.
  const refId = inqId;
  if (inq.dibayar && inq.refId) {
    const txAda = await db.doc("transactions/" + inq.refId).get();
    if (txAda.exists) return { ok: true, transaksi: ringkasTx(inq.refId, txAda.data()), duplikat: true };
  }
  const dibuatMs = inq.dibuatPada && typeof inq.dibuatPada.toMillis === "function" ? inq.dibuatPada.toMillis() : 0;
  if (!dibuatMs || Date.now() - dibuatMs > INQUIRY_BERLAKU_MS) {
    gagal("failed-precondition", "Hasil cek tagihan sudah kedaluwarsa (lebih dari 15 menit). Cek ulang tagihannya.");
  }
  const totalBayar = Number(inq.totalBayar) || 0;
  if (!(totalBayar > 0)) gagal("failed-precondition", "Total tagihan tidak valid. Cek ulang tagihannya.");

  // Mode TIDAK boleh berubah di antara cek & bayar (temuan M-03): inquiry
  // demo tidak bisa dibayar ke provider live, dan sebaliknya.
  const { live, provider } = await modeLive();
  if (!!inq.demo === live) {
    gagal("failed-precondition", inq.demo
      ? "Tagihan ini dicek dalam MODE DEMO, tetapi provider sekarang LIVE. Cek ulang tagihannya agar pembayaran tercatat dengan benar."
      : "Tagihan ini dicek saat provider LIVE, tetapi sekarang MODE DEMO. Cek ulang tagihannya.");
  }
  // Harga modal provider tidak terbaca saat inquiry live -> jangan potong
  // saldo buta (risiko totalBayar di bawah modal). Minta cek ulang.
  if (live && inq.hargaTakLengkap) {
    gagal("failed-precondition", "Data harga provider untuk tagihan ini tidak lengkap saat dicek, jadi pembayaran ditahan demi keamanan. Cek ulang tagihannya.");
  }

  const userRef = db.doc("users/" + uid);
  const userSnap = await userRef.get();
  if (!userSnap.exists) gagal("failed-precondition", "Profil pengguna belum terdaftar. Keluar lalu masuk lagi.");
  const user = userSnap.data();

  await verifikasiPinAtauGagal(uid, pin);

  const txRef = db.doc("transactions/" + refId);
  try {
    await db.runTransaction(async (t) => {
      const inqKini = await t.get(inqRef);
      if (!inqKini.exists || inqKini.data().dibayar) {
        gagal("failed-precondition", "Tagihan ini sudah dibayar.");
      }
      const u = await t.get(userRef);
      const saldo = Number((u.data() || {}).saldo) || 0;
      if (saldo < totalBayar) {
        gagal("failed-precondition", "Saldo tidak cukup. Saldo kamu " + M.formatRupiah(saldo) + ", total tagihan " + M.formatRupiah(totalBayar) + ". Top up dulu ya.");
      }
      t.update(userRef, { saldo: INC(-totalBayar) });
      t.create(txRef, {
        refId: refId, uid: uid,
        namaPengguna: user.nama || user.username || "",
        sku: inq.sku, namaProduk: inq.namaProduk,
        kategori: "tagihan", provider: inq.provider || "",
        tujuan: inq.tujuan,
        hargaModal: Number(inq.totalTagihan) || 0, hargaJual: totalBayar,
        pascabayar: true, inqId: inqId,
        totalTagihan: Number(inq.totalTagihan) || 0, biayaAdmin: Number(inq.biayaAdmin) || 0,
        namaPelanggan: inq.namaPelanggan || "", periode: inq.periode || "",
        hargaModalProvider: Number(inq.hargaModalProvider) || 0,
        status: "Pending", sn: "", pesan: live ? "Menghubungi provider..." : "MODE DEMO — pembayaran tagihan simulasi.",
        demo: !live, refund: false,
        dibuatPada: TS(), diperbaruiPada: TS(),
      });
      t.update(inqRef, { dibayar: true, refId: refId });
    });
  } catch (e) {
    const ada = await txRef.get();
    if (ada.exists && ada.data().uid === uid) {
      return { ok: true, transaksi: ringkasTx(refId, ada.data()), duplikat: true };
    }
    throw e;
  }

  if (!live) {
    if (/999$/.test(inq.tujuan)) {
      const tx = await terapkanStatus(refId, "Gagal", "", "MODE DEMO: kegagalan disimulasikan untuk nomor berakhiran 999. Saldo dikembalikan.", "DEMO");
      return { ok: true, transaksi: ringkasTx(refId, tx) };
    }
    const snDemo = "DEMO" + crypto.randomBytes(4).toString("hex").toUpperCase();
    const tx = await terapkanStatus(refId, "Sukses", snDemo, "MODE DEMO — bukan pembayaran sungguhan.", "DEMO");
    return { ok: true, transaksi: ringkasTx(refId, tx) };
  }

  try {
    const d = await panggilTransaksiDigiflazz(provider, inq.sku, inq.tujuan, refId, "pay-pasca");
    const status = M.normalisasiStatusDigiflazz(d.status, d.rc);
    const tx = await terapkanStatus(refId, status, d.sn || "", d.message || "", d.rc || "");
    return { ok: true, transaksi: ringkasTx(refId, tx) };
  } catch (e) {
    await txRef.update({ pesan: "Menunggu konfirmasi provider: " + ringkasPesanProvider(e), diperbaruiPada: TS() }).catch(() => {});
    const snap = await txRef.get();
    return { ok: true, transaksi: ringkasTx(refId, snap.data()) };
  }
}

/* ---------------- Aksi: cekStatus ---------------- */
async function aksiCekStatus(uid, data) {
  const refId = String(data.refId || "").trim();
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(refId)) gagal("invalid-argument", "refId tidak valid.");
  const ref = db.doc("transactions/" + refId);
  const snap = await ref.get();
  if (!snap.exists) gagal("not-found", "Transaksi tidak ditemukan.");
  const tx = snap.data();
  if (tx.uid !== uid && !(await adalahAdmin(uid))) gagal("permission-denied", "Bukan transaksi milikmu.");
  if (tx.status === "Sukses" || tx.status === "Gagal" || tx.demo) return { ok: true, transaksi: ringkasTx(refId, tx) };

  const { live, provider } = await modeLive();
  if (!live) return { ok: true, transaksi: ringkasTx(refId, tx) };
  // Digiflazz bersifat idempoten per ref_id: mengirim ulang ref_id yang sama
  // mengembalikan status transaksi yang sudah ada, bukan membuat transaksi baru.
  // Pascabayar punya command khusus cek status: "status-pasca" (bukan
  // "pay-pasca" — itu command pembayaran; temuan audit M-03).
  let d;
  try {
    d = await panggilTransaksiDigiflazz(provider, tx.sku, tx.tujuan, refId, tx.pascabayar ? "status-pasca" : undefined);
  } catch (e) {
    // Kegagalan jaringan/provider dilaporkan terstruktur; status lama dipertahankan.
    const kini = await ref.get();
    return {
      ok: true,
      transaksi: ringkasTx(refId, kini.exists ? kini.data() : tx),
      pesan: "Provider belum bisa dihubungi (" + ringkasPesanProvider(e) + "). Status terakhir dipertahankan — coba lagi sebentar lagi.",
    };
  }
  const status = M.normalisasiStatusDigiflazz(d.status, d.rc);
  const akhir = await terapkanStatus(refId, status, d.sn || "", d.message || "", d.rc || "");
  return { ok: true, transaksi: ringkasTx(refId, akhir) };
}

/* ---------------- Aksi admin: deposit ---------------- */
async function aksiApproveDeposit(uid, data) {
  if (!(await adalahAdmin(uid))) gagal("permission-denied", "Hanya admin yang dapat menyetujui deposit.");
  const id = String(data.depositId || "").trim();
  if (!/^[A-Za-z0-9_-]{8,40}$/.test(id)) gagal("invalid-argument", "depositId tidak valid.");
  const ref = db.doc("deposits/" + id);
  await db.runTransaction(async (t) => {
    const snap = await t.get(ref);
    if (!snap.exists) gagal("not-found", "Permintaan deposit tidak ditemukan.");
    const dep = snap.data();
    if (dep.status !== "pending") gagal("failed-precondition", "Deposit ini sudah diproses (status: " + dep.status + ").");
    t.update(ref, { status: "approved", diprosesOleh: uid, diprosesPada: TS() });
    t.update(db.doc("users/" + dep.uid), { saldo: INC(Number(dep.nominal) || 0) });
  });
  return { ok: true };
}
async function aksiRejectDeposit(uid, data) {
  if (!(await adalahAdmin(uid))) gagal("permission-denied", "Hanya admin yang dapat menolak deposit.");
  const id = String(data.depositId || "").trim();
  if (!/^[A-Za-z0-9_-]{8,40}$/.test(id)) gagal("invalid-argument", "depositId tidak valid.");
  const ref = db.doc("deposits/" + id);
  // Dibungkus transaksi: baca + ubah status atomik, tidak balapan dengan approve.
  await db.runTransaction(async (t) => {
    const snap = await t.get(ref);
    if (!snap.exists) gagal("not-found", "Permintaan deposit tidak ditemukan.");
    if (snap.data().status !== "pending") gagal("failed-precondition", "Deposit ini sudah diproses.");
    t.update(ref, { status: "rejected", diprosesOleh: uid, diprosesPada: TS(), alasanTolak: String(data.alasan || "") });
  });
  return { ok: true };
}
/* ---------------- Aksi admin: kredensial provider (m-03) ----------------
 * config/provider TIDAK lagi bisa dibaca klien sama sekali (rules:
 * allow read, write: if false) — nilai apiKey/webhookSecret tidak pernah
 * meninggalkan server. Panel Admin membaca STATUS saja lewat aksi ini dan
 * menulis lewat aksi simpan; rahasia hanya diganti bila kolom diisi. */
function ringkasStatusProvider(p) {
  return {
    ok: true,
    username: (p && p.username) || "",
    mode: p && p.mode === "live" ? "live" : "demo",
    apiKeyTerdaftar: !!(p && p.apiKey),
    webhookSecretTerdaftar: !!(p && p.webhookSecret),
  };
}
async function aksiStatusProvider(uid) {
  if (!(await adalahAdmin(uid))) gagal("permission-denied", "Hanya admin.");
  return ringkasStatusProvider(await bacaDok("config/provider"));
}
async function aksiSimpanProvider(uid, data) {
  if (!(await adalahAdmin(uid))) gagal("permission-denied", "Hanya admin.");
  const mode = data.mode === "live" ? "live" : "demo";
  const username = String(data.username || "").trim();
  const apiKeyBaru = String(data.apiKeyBaru || "").trim();
  const secretBaru = String(data.secretBaru || "").trim();
  if (username.length > 64 || apiKeyBaru.length > 256 || secretBaru.length > 256) {
    gagal("invalid-argument", "Isian kredensial provider terlalu panjang.");
  }
  const lama = (await bacaDok("config/provider")) || {};
  const punyaKey = !!apiKeyBaru || !!lama.apiKey;
  if (mode === "live" && (!username || !punyaKey)) {
    gagal("invalid-argument", "Mode Live butuh username dan API key Digiflazz.");
  }
  // Write-only: field rahasia hanya ditimpa bila admin mengisi kolomnya.
  const prov = Object.assign({}, lama, { username: username, mode: mode });
  if (apiKeyBaru) prov.apiKey = apiKeyBaru;
  if (secretBaru) prov.webhookSecret = secretBaru;
  await db.doc("config/provider").set(prov, { merge: true });
  const live = mode === "live" && !!username && punyaKey;
  await db.doc("config/app").set({ providerLive: live }, { merge: true });
  await db.doc("config/public").set({ providerLive: live }, { merge: true });
  return ringkasStatusProvider(prov);
}

async function aksiSaldoProvider(uid) {
  if (!(await adalahAdmin(uid))) gagal("permission-denied", "Hanya admin.");
  const { provider } = await modeLive();
  if (!provider || !provider.username || !provider.apiKey) {
    return { ok: true, live: false, pesan: "Provider belum dikonfigurasi — aplikasi berjalan dalam MODE DEMO." };
  }
  // Endpoint cek saldo Digiflazz WAJIB memakai cmd "deposit".
  // Kegagalan jaringan/provider dibungkus HttpsError (pesan Bahasa
  // Indonesia), bukan error mentah "INTERNAL" ke klien.
  let hasil;
  try {
    hasil = await postJson(URL_SALDO, {
      cmd: "deposit",
      username: provider.username,
      sign: M.buatSignSaldoDigiflazz(provider.username, provider.apiKey),
    });
  } catch (e) {
    gagal("unavailable", "Provider belum bisa dihubungi saat cek saldo. Coba lagi sebentar lagi.");
  }
  const d = (hasil && hasil.data) || null;
  if (!d) gagal("unavailable", "Provider tidak mengembalikan data saldo. Coba lagi sebentar lagi.");
  const rc = d.rc == null ? "" : String(d.rc);
  if (rc && rc !== "00") {
    gagal("unavailable", "Provider menolak cek saldo (rc " + rc + "): " + (d.message || "periksa username & API key Digiflazz di Pengaturan."));
  }
  if (d.deposit == null) {
    gagal("unavailable", "Saldo provider tidak terbaca dari jawaban provider" + (d.message ? ": " + d.message : "."));
  }
  return { ok: true, live: provider.mode === "live", saldoProvider: Number(d.deposit) || 0, pesan: d.message || "" };
}

/* ---------------- Callable utama ---------------- */
exports.digiflazzBridge = onCall(async (request) => {
  const authInfo = request.auth;
  if (!authInfo) gagal("unauthenticated", "Kamu harus masuk dulu.");
  const uid = authInfo.uid;
  const data = request.data || {};
  switch (data.action) {
    case "order": return aksiOrder(uid, data);
    case "cekTagihan": return aksiCekTagihan(uid, data);
    case "bayarTagihan": return aksiBayarTagihan(uid, data);
    case "cekStatus": return aksiCekStatus(uid, data);
    case "cekPin": return aksiCekPin(uid);
    case "aturPin": return aksiAturPin(uid, data);
    case "approveDeposit": return aksiApproveDeposit(uid, data);
    case "rejectDeposit": return aksiRejectDeposit(uid, data);
    case "saldoProvider": return aksiSaldoProvider(uid);
    case "statusProvider": return aksiStatusProvider(uid);
    case "simpanProvider": return aksiSimpanProvider(uid, data);
    default: gagal("invalid-argument", "Action tidak dikenal: " + String(data.action || ""));
  }
});

/* ---------------- Webhook Digiflazz ---------------- */
exports.digiflazzWebhook = onRequest(async (req, res) => {
  try {
    const provider = await bacaDok("config/provider");
    const secret = provider && provider.webhookSecret;
    if (!secret) { res.status(503).send("webhook belum dikonfigurasi"); return; }
    // HMAC dihitung dari body MENTAH persis seperti yang dikirim Digiflazz.
    const raw = req.rawBody ? req.rawBody.toString("utf8") : JSON.stringify(req.body || {});
    const expected = "sha1=" + crypto.createHmac("sha1", secret).update(raw).digest("hex");
    const given = String(req.get("x-hub-signature") || "");
    const a = Buffer.from(expected), b = Buffer.from(given);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) { res.status(401).send("signature tidak cocok"); return; }
    const d = (req.body && req.body.data) || {};
    // ref_id dipakai sebagai ID dokumen Firestore — validasi formatnya
    // sebelum membentuk path (temuan audit m-05).
    const refIdWebhook = d.ref_id == null ? "" : String(d.ref_id);
    if (/^[A-Za-z0-9_-]{4,64}$/.test(refIdWebhook)) {
      await terapkanStatus(refIdWebhook, M.normalisasiStatusDigiflazz(d.status, d.rc), d.sn || "", d.message || "", d.rc || "");
    }
    res.status(200).send("ok");
  } catch (e) {
    res.status(500).send("error");
  }
});
