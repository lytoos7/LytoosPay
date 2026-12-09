"use strict";
/*
 * seed-products.js — Isi / perbarui katalog Firestore dari data/products.json
 * ============================================================================
 * Menulis satu dokumen per produk ke koleksi `products` dengan ID dokumen
 * = SKU (huruf besar, konsisten). Aman dijalankan berulang: dokumen yang
 * sudah ada diperbarui (merge), tidak diduplikasi. Dokumen lama ber-ID
 * huruf kecil (mis. `s5`, `s10` bawaan impor pertama) TIDAK disentuh —
 * hapus manual di Firebase Console bila ingin bersih total.
 *
 * Syarat:
 *   1. Node.js 18+ dan dependensi:  npm install firebase-admin
 *      (jalankan dari folder repo ini, atau folder mana pun yang punya
 *      node_modules firebase-admin).
 *   2. Kunci service account proyek Firebase ANDA SENDIRI:
 *      Firebase Console → Project settings → Service accounts →
 *      Generate new private key → simpan sebagai berkas JSON, lalu:
 *        export GOOGLE_APPLICATION_CREDENTIALS=/path/ke/kunci.json
 *      JANGAN commit berkas kunci itu ke git.
 *
 * Pakai:
 *   GOOGLE_APPLICATION_CREDENTIALS=/path/ke/kunci.json node scripts/seed-products.js
 */
const fs = require("fs");
const path = require("path");

let admin;
try {
  admin = require("firebase-admin");
} catch (e) {
  console.error("firebase-admin belum terpasang. Jalankan: npm install firebase-admin");
  process.exit(1);
}

if (!process.env.GOOGLE_APPLICATION_CREDENTIALS) {
  console.error("Env GOOGLE_APPLICATION_CREDENTIALS belum diatur — arahkan ke berkas kunci service account proyek Firebase Anda.");
  process.exit(1);
}

const berkasProduk = path.join(__dirname, "..", "data", "products.json");
const daftar = JSON.parse(fs.readFileSync(berkasProduk, "utf8"));
if (!Array.isArray(daftar) || !daftar.length) {
  console.error("data/products.json kosong / bukan array.");
  process.exit(1);
}

admin.initializeApp({ credential: admin.credential.applicationDefault() });
const db = admin.firestore();

(async () => {
  let batch = db.batch();
  let dalamBatch = 0;
  let total = 0;
  for (const p of daftar) {
    const sku = String(p.sku || "").trim().toUpperCase();
    if (!sku) continue;
    const ref = db.collection("products").doc(sku);
    batch.set(ref, {
      sku: sku,
      nama_produk: String(p.nama_produk || sku),
      provider: String(p.provider || ""),
      kategori: String(p.kategori || ""),
      harga: Number(p.harga) || 0,
    }, { merge: true });
    dalamBatch++;
    total++;
    if (dalamBatch >= 400) {
      await batch.commit();
      batch = db.batch();
      dalamBatch = 0;
    }
  }
  if (dalamBatch > 0) await batch.commit();
  console.log("Selesai: " + total + " produk ditulis ke koleksi products (ID dokumen = SKU).");
  process.exit(0);
})().catch((e) => {
  console.error("Gagal seed:", e.message);
  process.exit(1);
});
