/*
 * Dados guardados no aparelho e fila de envio (IndexedDB).
 * Usado pela página (index.html) e pelo service worker (sw.js), para que a fila seja enviada
 * mesmo com a página fechada (Android/Chrome) ou na próxima vez que o app abrir (iPhone).
 *
 * Lojas:
 *   fila   — registros feitos no celular e ainda não confirmados pela planilha (na ordem em que foram feitos)
 *   terr   — última cópia do território recebida da planilha, por link (token)
 *   recusas — registros que a planilha recusou (ex.: link que não vale mais), para avisar o publicador
 *   mapa   — trechos do mapa da região já baixados
 */
var BD_NOME = 'cartoes-territorio', BD_VERSAO = 1;
var _bd = null;
function abreBD() {
  if (_bd) return _bd;
  _bd = new Promise(function (ok, erro) {
    var r = indexedDB.open(BD_NOME, BD_VERSAO);
    r.onupgradeneeded = function () {
      var db = r.result;
      if (!db.objectStoreNames.contains('fila')) db.createObjectStore('fila', { keyPath: 'seq', autoIncrement: true });
      if (!db.objectStoreNames.contains('terr')) db.createObjectStore('terr', { keyPath: 'token' });
      if (!db.objectStoreNames.contains('recusas')) db.createObjectStore('recusas', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('mapa')) db.createObjectStore('mapa');
    };
    r.onsuccess = function () { var db = r.result; db.onversionchange = function () { db.close(); _bd = null; }; ok(db); };
    r.onerror = function () { _bd = null; erro(r.error); };
  });
  return _bd;
}
function bd(loja, modo, fn) {
  return abreBD().then(function (db) {
    return new Promise(function (ok, erro) {
      var tx = db.transaction(loja, modo), st = tx.objectStore(loja), res;
      var p = fn(st);
      if (p) p.onsuccess = function () { res = p.result; };
      tx.oncomplete = function () { ok(res); };
      tx.onerror = tx.onabort = function () { erro(tx.error); };
    });
  });
}
var bdTodos = function (loja) { return bd(loja, 'readonly', function (st) { return st.getAll(); }); };
var bdLer = function (loja, chave) { return bd(loja, 'readonly', function (st) { return st.get(chave); }); };
var bdPor = function (loja, valor, chave) { return bd(loja, 'readwrite', function (st) { return chave === undefined ? st.put(valor) : st.put(valor, chave); }); };
var bdApagar = function (loja, chave) { return bd(loja, 'readwrite', function (st) { return st.delete(chave); }); };

/* ---------- fila ---------- */
function novoIdLocal(prefixo) {
  var a = new Uint8Array(10); (self.crypto || crypto).getRandomValues(a);
  return prefixo + Array.prototype.map.call(a, function (b) { return (b % 36).toString(36); }).join('');
}
function filaAdicionar(token, item) {
  item.token = token; item.feitoEm = Date.now();
  return bdPor('fila', item);
}
function filaDoLink(token) {
  return bdTodos('fila').then(function (l) { return l.filter(function (i) { return i.token === token; }).sort(function (a, b) { return a.seq - b.seq; }); });
}

/* ---------- conversa com a planilha (Apps Script) ---------- */
function ErroRede(msg) { this.name = 'ErroRede'; this.message = msg || 'Sem internet'; }
ErroRede.prototype = Object.create(Error.prototype);
function chamaPlanilha(corpo, limiteMs) {
  var c = new AbortController(), t = setTimeout(function () { c.abort(); }, limiteMs || 45000);
  // texto simples, sem cabeçalhos extras: o navegador não precisa perguntar antes (sem "preflight")
  return fetch(CONFIG.API, { method: 'POST', body: JSON.stringify(corpo), signal: c.signal, cache: 'no-store', redirect: 'follow' })
    .then(function (r) { if (!r.ok) throw new ErroRede('HTTP ' + r.status); return r.text(); })
    .then(function (txt) {
      try { return JSON.parse(txt); } catch (e) { throw new ErroRede('Resposta inesperada da planilha'); }
    }, function (e) { throw e instanceof ErroRede ? e : new ErroRede(e && e.message); })
    .finally(function () { clearTimeout(t); });
}

/* Avisa as páginas abertas (e o service worker) que a fila mudou */
var _canal = null;
function canalFila() { try { if (!_canal && self.BroadcastChannel) _canal = new BroadcastChannel('fila-territorio'); } catch (e) {} return _canal; }
function avisaMudanca(info) { var c = canalFila(); if (c) try { c.postMessage(info || { tipo: 'fila' }); } catch (e) {} }

/*
 * Envia tudo o que está na fila, um lote por link, na ordem em que foi feito.
 * Para no primeiro problema de conexão (o resto fica para a próxima tentativa).
 * Devolve { enviados, recusados, restantes, semRede }.
 */
var _enviando = null;
function enviarFila() {
  var faz = function () { return _enviarFila(); };
  if (self.navigator && navigator.locks && navigator.locks.request) {
    return navigator.locks.request('envio-fila-territorio', faz); // página e service worker nunca enviam ao mesmo tempo
  }
  if (_enviando) return _enviando;
  _enviando = faz().finally(function () { _enviando = null; });
  return _enviando;
}
function _enviarFila() {
  var res = { enviados: 0, recusados: 0, restantes: 0, semRede: false };
  return bdTodos('fila').then(function (todos) {
    todos.sort(function (a, b) { return a.seq - b.seq; });
    var tokens = [];
    todos.forEach(function (i) { if (tokens.indexOf(i.token) < 0) tokens.push(i.token); });
    var cadeia = Promise.resolve();
    tokens.forEach(function (token) {
      cadeia = cadeia.then(function () {
        if (res.semRede) return;
        var itens = todos.filter(function (i) { return i.token === token; });
        var corpo = itens.map(function (i) { var o = {}; for (var k in i) if (k !== 'seq' && k !== 'token' && k !== 'feitoEm') o[k] = i[k]; return o; });
        return chamaPlanilha({ acao: 'enviar', token: token, itens: corpo }).then(function (r) {
          if (!r.ok) {
            if (r.temporario) { res.restantes += itens.length; return; }
            // recusado por inteiro (ex.: link que não vale mais)
            return Promise.all(itens.map(function (i) {
              res.recusados++;
              return bdApagar('fila', i.seq).then(function () { return bdPor('recusas', { id: i.id, token: token, tipo: i.tipo, erro: r.erro, em: Date.now() }); });
            }));
          }
          var por = {}; (r.resultados || []).forEach(function (x) { por[x.id] = x; });
          var passos = itens.map(function (i) {
            var x = por[i.id];
            if (!x || x.estado === 'adiado') { res.restantes++; return Promise.resolve(); }
            if (x.estado === 'ok') { res.enviados++; return bdApagar('fila', i.seq); }
            res.recusados++;
            return bdApagar('fila', i.seq).then(function () { return bdPor('recusas', { id: i.id, token: token, tipo: i.tipo, erro: x.erro, em: Date.now() }); });
          });
          return Promise.all(passos).then(function () {
            if (r.dados) return bdPor('terr', { token: token, dados: r.dados, em: Date.now() });
          });
        }, function (e) {
          if (e instanceof ErroRede) { res.semRede = true; res.restantes += itens.length; return; }
          throw e;
        });
      });
    });
    return cadeia;
  }).then(function () {
    return bdTodos('fila').then(function (l) { res.restantes = l.length; avisaMudanca({ tipo: 'fila', res: res }); return res; });
  });
}
