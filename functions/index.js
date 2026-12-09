"use strict";
/*
 * LytoosPay — Jembatan Digiflazz (Firebase Cloud Functions)
 * =========================================================
 * Menggantikan jembatan Google Apps Script lama. Semua perubahan saldo
 * pengguna terjadi DI SINI (Admin SDK, melewati Security Rules) — klien
 * tidak bisa menulis saldo, transaksi, atau status apa pun.
 *
 * Satu callable `digiflazzBridge` dengan field `action`:
 *   - order          { sku, tujuan, pin }        -> buat transaksi PPOB
 *   - cekStatus      { refId }                   -> tanya ulang status ke Digiflazz
 *   - approveDeposit { depositId }   (admin)     -> setujui deposit, saldo masuk
 *   - rejectDeposit  { depositId }   (admin)     -> tolak deposit
 *   - saldoProvider  {}              (admin)     -> cek saldo deposit di Digiflazz
 * Plus HTTP webhook `digiflazzWebhook` untuk callback status dari Digiflazz.
 *
 * Konfigurasi dibaca dari Firestore:
 *   config/provider : { username, apiKey, mode: 'live'|'demo', webhookSecret }
 *   config/app      : { markup: {...}, pembayaran: {...} }
 *   config/admin    : { uids: [uidAdmin, ...] }
 * Bila config/provider belum ada / mode != 'live', transaksi berjalan dalam
 * MODE DEMO (simulasi, berlabel jelas di aplikasi dan di dokumen transaksi).
 */
const functions = require("firebase-functions");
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
  throw new functions.https.HttpsError(code, pesan);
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
          try { resolve(JSON.parse(buf)); }
          catch (e) { reject(new Error("Jawaban provider tidak terbaca: " + buf.slice(0, 200))); }
        });
      }
    );
    req.on("timeout", () => req.destroy(new Error("Provider tidak menjawab (timeout).")));
    req.on("error", reject);
    req.write(data);
    req.end();
  });
}

async function panggilTransaksiDigiflazz(provider, sku, tujuan, refId) {
  const hasil = await postJson(URL_TRANSAKSI, {
    username: provider.username,
    buyer_sku_code: sku,
    customer_no: tujuan,
    ref_id: refId,
    sign: M.buatSignDigiflazz(provider.username, provider.apiKey, refId),
  });
  return (hasil && hasil.data) || {};
}

/*
 * Terapkan status final ke dokumen transaksi; refund saldo bila Gagal
 * dan belum pernah direfund. Dipakai order, cekStatus, dan webhook.
 */
async function terapkanStatus(refId, status, sn, pesan, rc) {
  const ref = db.doc("transactions/" + refId);
  let perluRefund = false;
  await db.runTransaction(async (t) => {
    const snap = await t.get(ref);
    if (!snap.exists) return;
    const tx = snap.data();
    if (tx.status === "Sukses" || tx.status === "Gagal") return; // sudah final
    const update = { status: status, sn: sn || tx.sn || "", pesan: pesan || tx.pesan || "", diperbaruiPada: TS() };
    if (rc) update.rc = rc;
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
  return {
    refId: refId,
    sku: tx.sku, namaProduk: tx.namaProduk, kategori: tx.kategori, tujuan: tx.tujuan,
    hargaJual: tx.hargaJual, status: tx.status, sn: tx.sn || "", pesan: tx.pesan || "",
    demo: !!tx.demo,
  };
}

/* ---------------- Aksi: order ---------------- */
async function aksiOrder(uid, data) {
  const sku = String(data.sku || "").trim();
  if (!sku) gagal("invalid-argument", "SKU produk tidak dikenal.");
  const pin = String(data.pin || "");
  if (!/^\d{6}$/.test(pin)) gagal("invalid-argument", "PIN transaksi harus 6 digit angka.");

  const prodSnap = await db.doc("products/" + sku).get();
  let produk = prodSnap.exists ? prodSnap.data() : null;
  if (!produk) {
    const q = await db.collection("products").where("sku", "==", sku).limit(1).get();
    if (!q.empty) produk = q.docs[0].data();
  }
  if (!produk) gagal("not-found", "Produk tidak ditemukan di katalog.");
  if (produk.aktif === false) gagal("failed-precondition", "Produk sedang nonaktif. Pilih produk lain.");

  const valid = M.validasiNomorTujuan(data.tujuan, produk.kategori);
  if (!valid.ok) gagal("invalid-argument", valid.pesan);
  const tujuan = valid.nomor;

  const userRef = db.doc("users/" + uid);
  const userSnap = await userRef.get();
  if (!userSnap.exists) gagal("failed-precondition", "Profil pengguna belum terdaftar. Keluar lalu masuk lagi.");
  const user = userSnap.data();
  if (!user.pinHash) gagal("failed-precondition", "PIN_BELUM_DIBUAT");
  if (user.pinHash !== M.hashPin(pin, uid)) gagal("permission-denied", "PIN transaksi salah.");

  const appCfg = (await bacaDok("config/app")) || {};
  const hargaJual = M.hitungHargaJual(produk.harga, appCfg.markup || {}, produk.kategori);
  const { live, provider } = await modeLive();

  const refId = "LP" + Date.now().toString(36).toUpperCase() + crypto.randomBytes(3).toString("hex").toUpperCase();
  const txRef = db.doc("transactions/" + refId);

  // Potong saldo + buat dokumen transaksi secara atomik.
  await db.runTransaction(async (t) => {
    const u = await t.get(userRef);
    const saldo = Number((u.data() || {}).saldo) || 0;
    if (saldo < hargaJual) {
      gagal("failed-precondition", "Saldo tidak cukup. Saldo kamu " + M.formatRupiah(saldo) + ", harga produk " + M.formatRupiah(hargaJual) + ". Top up dulu ya.");
    }
    t.update(userRef, { saldo: INC(-hargaJual) });
    t.set(txRef, {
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
    const status = M.normalisasiStatusDigiflazz(d.status);
    const tx = await terapkanStatus(refId, status, d.sn || "", d.message || "", d.rc || "");
    return { ok: true, transaksi: ringkasTx(refId, tx) };
  } catch (e) {
    // Provider tidak menjawab: status tetap Pending (saldo TIDAK direfund —
    // transaksi bisa saja sebenarnya terkirim). Pengguna/admin dapat Cek Status.
    await txRef.update({ pesan: "Menunggu konfirmasi provider: " + e.message, diperbaruiPada: TS() }).catch(() => {});
    const snap = await txRef.get();
    return { ok: true, transaksi: ringkasTx(refId, snap.data()) };
  }
}

/* ---------------- Aksi: cekStatus ---------------- */
async function aksiCekStatus(uid, data) {
  const refId = String(data.refId || "").trim();
  if (!refId) gagal("invalid-argument", "refId kosong.");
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
  const d = await panggilTransaksiDigiflazz(provider, tx.sku, tx.tujuan, refId);
  const status = M.normalisasiStatusDigiflazz(d.status);
  const akhir = await terapkanStatus(refId, status, d.sn || "", d.message || "", d.rc || "");
  return { ok: true, transaksi: ringkasTx(refId, akhir) };
}

/* ---------------- Aksi admin: deposit ---------------- */
async function aksiApproveDeposit(uid, data) {
  if (!(await adalahAdmin(uid))) gagal("permission-denied", "Hanya admin yang dapat menyetujui deposit.");
  const id = String(data.depositId || "").trim();
  if (!id) gagal("invalid-argument", "depositId kosong.");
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
  if (!id) gagal("invalid-argument", "depositId kosong.");
  const ref = db.doc("deposits/" + id);
  const snap = await ref.get();
  if (!snap.exists) gagal("not-found", "Permintaan deposit tidak ditemukan.");
  if (snap.data().status !== "pending") gagal("failed-precondition", "Deposit ini sudah diproses.");
  await ref.update({ status: "rejected", diprosesOleh: uid, diprosesPada: TS(), alasanTolak: String(data.alasan || "") });
  return { ok: true };
}
async function aksiSaldoProvider(uid) {
  if (!(await adalahAdmin(uid))) gagal("permission-denied", "Hanya admin.");
  const { provider } = await modeLive();
  if (!provider || !provider.username || !provider.apiKey) {
    return { ok: true, live: false, pesan: "Provider belum dikonfigurasi — aplikasi berjalan dalam MODE DEMO." };
  }
  const hasil = await postJson(URL_SALDO, { username: provider.username, sign: M.buatSignSaldoDigiflazz(provider.username, provider.apiKey) });
  const d = (hasil && hasil.data) || {};
  return { ok: true, live: provider.mode === "live", saldoProvider: Number(d.deposit) || 0, pesan: d.message || "" };
}

/* ---------------- Callable utama ---------------- */
exports.digiflazzBridge = functions.https.onCall(async (data, context) => {
  if (!context.auth) gagal("unauthenticated", "Kamu harus masuk dulu.");
  const uid = context.auth.uid;
  data = data || {};
  switch (data.action) {
    case "order": return aksiOrder(uid, data);
    case "cekStatus": return aksiCekStatus(uid, data);
    case "approveDeposit": return aksiApproveDeposit(uid, data);
    case "rejectDeposit": return aksiRejectDeposit(uid, data);
    case "saldoProvider": return aksiSaldoProvider(uid);
    default: gagal("invalid-argument", "Action tidak dikenal: " + String(data.action || ""));
  }
});

/* ---------------- Webhook Digiflazz ---------------- */
exports.digiflazzWebhook = functions.https.onRequest(async (req, res) => {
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
    if (d.ref_id) {
      await terapkanStatus(String(d.ref_id), M.normalisasiStatusDigiflazz(d.status), d.sn || "", d.message || "", d.rc || "");
    }
    res.status(200).send("ok");
  } catch (e) {
    res.status(500).send("error");
  }
});
