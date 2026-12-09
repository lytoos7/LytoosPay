/*
 * LytoosPay — Service Worker
 * Strategi aman:
 *  - Hanya menangani request GET dari origin yang sama (shell aplikasi:
 *    index.html, app-config.js, ikon, logo, banner).
 *  - Jalur /__/ (handler autentikasi Firebase) TIDAK PERNAH disentuh.
 *  - Navigasi: network-first (hanya respons OK yang disimpan ke cache),
 *    jatuh ke cache index.html saat offline.
 *  - Aset statis: stale-while-revalidate (hanya respons OK yang di-cache).
 *  - Gambar yang gagal dimuat dari jaringan jatuh ke logo lokal.
 *  - Request lintas origin (Firebase Auth/Firestore/Functions, CDN font &
 *    ikon) TIDAK PERNAH di-cache — selalu jaringan, agar data saldo &
 *    transaksi selalu segar dan tidak ada respons API basi.
 */
const CACHE = "lytoospay-shell-v2";
const SHELL = [
  "./",
  "./index.html",
  "./app-config.js",
  "./manifest.webmanifest",
  "./icon-pwa/icon-192.png",
  "./icon-pwa/icon-512.png",
  "./icon-pwa/icon-maskable-512.png",
  "./icon-pwa/apple-touch-icon.png",
  "./logo/logo-lytoospay.png",
  "./logo/logo-lytoospay2.png",
];
const GAMBAR_CADANGAN = "./logo/logo-lytoospay.png";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return; // POST/callable tidak disentuh
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // API/CDN: jaringan langsung
  if (url.pathname.startsWith("/__/")) return; // handler auth Firebase: jangan disentuh

  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((cache) => cache.put("./index.html", copy));
          }
          return res;
        })
        .catch(() => caches.match("./index.html"))
    );
    return;
  }

  event.respondWith(
    caches.match(req).then((cached) => {
      const jaringan = fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(() => {
          if (cached) return cached;
          // Gambar yang gagal total: pakai logo lokal sebagai cadangan.
          if (req.destination === "image") return caches.match(GAMBAR_CADANGAN);
          return Response.error();
        });
      return cached || jaringan;
    })
  );
});
