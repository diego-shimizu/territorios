/*
 * Service worker do app do publicador.
 * 1) Guarda o app no celular para abrir sem internet.
 * 2) Envia a fila de registros em segundo plano quando a internet volta, mesmo com a página fechada
 *    (Android/Chrome: "Background Sync"; no iPhone a fila vai quando o app for aberto de novo).
 *
 * Ao publicar uma versão nova dos arquivos, aumente o número abaixo.
 */
var VERSAO_APP = 'app-1';
importScripts('config.js', 'fila.js');

var ARQUIVOS = [
  './', 'index.html', 'config.js', 'fila.js', 'mapa.js', 'manifest.webmanifest',
  'lib/leaflet.js', 'lib/leaflet.css', 'lib/pmtiles.js', 'lib/protomaps-leaflet.js', 'lib/fontes.css',
  'lib/inter-latin-400-normal.woff2', 'lib/inter-latin-500-normal.woff2', 'lib/inter-latin-600-normal.woff2', 'lib/inter-latin-700-normal.woff2',
  'icones/icone-192.png', 'icones/icone-512.png', 'icones/apple-touch-icon.png'
];

self.addEventListener('install', function (ev) {
  ev.waitUntil(caches.open(VERSAO_APP).then(function (c) {
    return c.addAll(ARQUIVOS.map(function (u) { return new Request(u, { cache: 'reload' }); }));
  }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (ev) {
  ev.waitUntil(caches.keys().then(function (nomes) {
    return Promise.all(nomes.filter(function (n) { return n !== VERSAO_APP; }).map(function (n) { return caches.delete(n); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (ev) {
  var req = ev.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return; // planilha e mapa online: direto
  if (/\.pmtiles$/.test(url.pathname)) return;                             // mapa da região: guardado pelo próprio app
  if (/\/mapa\/versao\.json$/.test(url.pathname)) {                        // sempre tenta a versão mais nova
    ev.respondWith(fetch(req).then(function (r) {
      var copia = r.clone(); caches.open(VERSAO_APP).then(function (c) { c.put(req, copia); }); return r;
    }).catch(function () { return caches.match(req); }));
    return;
  }
  if (req.mode === 'navigate') {
    // abre o app guardado na hora (com ou sem internet), ignorando o ?t=… do link
    ev.respondWith(caches.match('index.html', { ignoreSearch: true }).then(function (c) {
      var rede = fetch(req).then(function (r) {
        if (r.ok) { var copia = r.clone(); caches.open(VERSAO_APP).then(function (cc) { cc.put('index.html', copia); }); }
        return r;
      }).catch(function () { return c; });
      return c || rede;
    }));
    return;
  }
  ev.respondWith(caches.match(req, { ignoreSearch: true }).then(function (c) {
    return c || fetch(req).then(function (r) {
      if (r.ok) { var copia = r.clone(); caches.open(VERSAO_APP).then(function (cc) { cc.put(req, copia); }); }
      return r;
    });
  }));
});

/* Envio em segundo plano: o navegador chama quando há internet; se falhar, ele tenta de novo mais tarde */
self.addEventListener('sync', function (ev) {
  if (ev.tag !== 'enviar-fila') return;
  ev.waitUntil(enviarFila().then(function (r) {
    if (r.restantes) {
      if (ev.lastChance) { try { self.registration.sync.register('enviar-fila'); } catch (e) {} }
      throw new Error('Ainda há registros na fila');
    }
  }));
});

/* A página pode pedir um envio (ex.: ao fechar) */
self.addEventListener('message', function (ev) {
  if (ev.data && ev.data.tipo === 'enviar') ev.waitUntil(enviarFila().catch(function () {}));
});
