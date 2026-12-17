/*
 * Mapa de fundo do app do publicador.
 * - Com internet: mapa detalhado do OpenStreetMap (igual ao da gestão).
 * - Sem internet: mapa da região (mapa/regiao.pmtiles, gerado pela ação "Gerar mapa da região" no GitHub),
 *   com cada trecho guardado no aparelho. Ao abrir o território com internet, o app já baixa a área do
 *   território (e um pouco em volta) para usar depois sem sinal.
 */
var MAPA_ARQ = 'mapa/regiao.pmtiles';

/* Versão do arquivo da região (null se ainda não foi gerado). Sem internet, usa a última conhecida. */
function infoMapaRegiao() {
  var guardada = null;
  try { guardada = JSON.parse(localStorage.getItem('mapaRegiao') || 'null'); } catch (e) {}
  return fetch('mapa/versao.json', { cache: 'no-store' })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (i) {
      if (i && i.versao) { try { localStorage.setItem('mapaRegiao', JSON.stringify(i)); } catch (e) {} return i; }
      return null;
    })
    .catch(function () { return guardada; });
}

/* Fonte do arquivo da região: lê cada trecho do aparelho; o que faltar vem da internet e fica guardado. */
function FonteGuardada(url, versao) { this.url = url; this.versao = String(versao); }
FonteGuardada.prototype.getKey = function () { return this.url + '#' + this.versao; };
FonteGuardada.prototype.getBytes = function (inicio, tamanho, sinal) {
  var self_ = this, chave = this.versao + ':' + inicio + ':' + tamanho;
  return bdLer('mapa', chave).catch(function () { return null; }).then(function (guardado) {
    if (guardado) return { data: guardado };
    return fetch(self_.url, { headers: { Range: 'bytes=' + inicio + '-' + (inicio + tamanho - 1) }, signal: sinal })
      .then(function (r) {
        if (r.status !== 206 && r.status !== 200) throw new Error('Mapa da região: HTTP ' + r.status);
        return r.arrayBuffer().then(function (buf) {
          if (r.status === 200 && buf.byteLength > tamanho) buf = buf.slice(inicio, inicio + tamanho); // servidor sem "Range"
          bdPor('mapa', buf, chave).catch(function () {});
          return { data: buf };
        });
      });
  });
};

/* Apaga trechos de versões antigas do arquivo da região */
function limpaMapaAntigo(versao) {
  return abreBD().then(function (db) {
    return new Promise(function (ok) {
      var tx = db.transaction('mapa', 'readwrite'), st = tx.objectStore('mapa'), pre = String(versao) + ':';
      var c = st.openKeyCursor ? st.openKeyCursor() : st.openCursor();
      c.onsuccess = function () { var cur = c.result; if (!cur) return; if (String(cur.key).indexOf(pre) !== 0) st.delete(cur.key); cur.continue(); };
      tx.oncomplete = tx.onerror = tx.onabort = function () { ok(); };
    });
  }).catch(function () {});
}

/*
 * Mapa de fundo em duas camadas:
 * - por cima, o mapa detalhado do OpenStreetMap (o mesmo da gestão: nomes de todas as ruas, ícones, cores);
 *   os quadros já vistos ficam no cache do navegador e costumam aparecer até sem sinal;
 * - por baixo, só quando falta internet, o mapa da região guardado no aparelho (mais simples, mas sempre disponível).
 * Devolve { pm, info } quando existe o arquivo da região (usado para baixar a área do território).
 */
function camadaFundo(m) {
  return infoMapaRegiao().then(function (info) {
    var pm = null, vetor = null;
    if (info && info.versao && self.pmtiles && self.protomapsL) {
      pm = new pmtiles.PMTiles(new FonteGuardada(MAPA_ARQ, info.versao));
      limpaMapaAntigo(info.versao);
    }
    var poeMapaRegiao = function () {
      if (!pm || vetor) return;
      vetor = protomapsL.leafletLayer({ url: pm, flavor: 'light', lang: 'pt', maxDataZoom: info.maxzoom || 15, zIndex: 1 }).addTo(m);
    };
    var osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      { maxZoom: 19, attribution: '© OpenStreetMap', keepBuffer: 1, updateWhenIdle: true, zIndex: 2 }).addTo(m);
    // quadro do mapa detalhado que não carregou (sem sinal): o mapa da região aparece por baixo
    var falhas = 0;
    osm.on('tileerror', function () { if (++falhas >= 2) poeMapaRegiao(); });
    if (navigator.onLine === false) poeMapaRegiao();
    window.addEventListener('offline', poeMapaRegiao);
    return pm ? { pm: pm, info: info } : null;
  });
}

/* Baixa a área do território (com ~400 m de folga), do zoom 12 até o máximo do arquivo, para usar sem internet */
function preCarregaArea(fundo, pontos, chave) {
  if (!fundo || !pontos.length) return Promise.resolve(0);
  var marca = 'mapaOK_' + chave + '_' + fundo.info.versao;
  try { if (localStorage.getItem(marca)) return Promise.resolve(0); } catch (e) {}
  var la = pontos.map(function (p) { return p[0]; }), lo = pontos.map(function (p) { return p[1]; });
  var f = 0.004, n = Math.max.apply(null, la) + f, s = Math.min.apply(null, la) - f, o = Math.min.apply(null, lo) - f, l = Math.max.apply(null, lo) + f;
  var tx = function (lon, z) { return Math.floor((lon + 180) / 360 * Math.pow(2, z)); };
  var ty = function (lat, z) { var r = lat * Math.PI / 180; return Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * Math.pow(2, z)); };
  var lista = [], zmax = fundo.info.maxzoom || 15;
  for (var z = 12; z <= zmax; z++)
    for (var x = tx(o, z); x <= tx(l, z); x++)
      for (var y = ty(n, z); y <= ty(s, z); y++) lista.push([z, x, y]);
  lista = lista.slice(0, 1500);
  var i = 0, falhas = 0;
  var trabalhador = function () {
    if (i >= lista.length) return Promise.resolve();
    var t = lista[i++];
    return fundo.pm.getZxy(t[0], t[1], t[2]).catch(function () { falhas++; }).then(trabalhador);
  };
  return Promise.all([trabalhador(), trabalhador(), trabalhador(), trabalhador()]).then(function () {
    if (!falhas) try { localStorage.setItem(marca, '1'); } catch (e) {}
    return lista.length - falhas;
  });
}
