'use strict';

/**
 * Executa devolução PIX venda 22 via API do processo Electron (Native Host/DLL).
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const jwt = require('jsonwebtoken');
const sqlite3 = require('sqlite3');
const { getJwtSecret } = require('../../../../backend/config/secrets');

const OUT = __dirname;
const BASE = 'http://127.0.0.1:3001';
const DB = 'C:/ProgramData/MercantilFiscal/dados/mercadao.db';

function request(method, urlPath, { token, body } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlPath, BASE);
    const payload = body != null ? JSON.stringify(body) : null;
    const req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {})
      },
      timeout: 120000
    }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        let data = {};
        try { data = raw ? JSON.parse(raw) : {}; } catch (_) { data = { raw }; }
        resolve({ status: res.statusCode, data });
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    if (payload) req.write(payload);
    req.end();
  });
}

function dbGet(sql, params = []) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(DB, sqlite3.OPEN_READONLY);
    db.get(sql, params, (err, row) => {
      db.close();
      if (err) reject(err);
      else resolve(row);
    });
  });
}

(async () => {
  const evidencia = { startedAt: new Date().toISOString() };

  const user = await dbGet(
    `SELECT id, username, role, COALESCE(perfil, 'USUARIO') AS perfil
     FROM usuarios WHERE id = 1`
  );
  const token = jwt.sign(
    {
      id: user.id,
      username: user.username,
      role: user.role,
      perfil: user.perfil
    },
    getJwtSecret(),
    { expiresIn: '30m' }
  );
  evidencia.user = { id: user.id, username: user.username };

  evidencia.statusAntes = await request('GET', '/api/tef/estorno/status?venda_id=22&tef_transacao_id=10', { token });

  // Garante sync (idempotente se já sincronizado no ledger)
  evidencia.sync = await request('POST', '/api/tef/homologacao-tef28/sincronizar-pix-confirmado', {
    token,
    body: {
      slot_id: 'TEF27-PIX',
      venda_id: 22,
      tef_transacao_id: 10,
      confirmacao_manual_operador: true
    }
  });

  evidencia.statusPosSync = await request('GET', '/api/tef/estorno/status?venda_id=22&tef_transacao_id=10', { token });

  evidencia.devolucao = await request('POST', '/api/tef/homologacao-tef28/pix/devolucao', {
    token,
    body: {
      slot_id: 'TEF27-PIX',
      venda_id: 22,
      tef_transacao_id: 10,
      confirmacao_manual_operador: true
    }
  });

  evidencia.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(OUT, 'EVIDENCIA-DEVOLUCAO-API-22.json'), JSON.stringify(evidencia, null, 2));

  const d = evidencia.devolucao.data || {};
  const ok = evidencia.devolucao.status === 200
    && (d.cancelConfirmed === true || d.sucesso === true);
  console.log(JSON.stringify({
    ok,
    syncStatus: evidencia.sync.status,
    syncOk: evidencia.sync.data && evidencia.sync.data.ok === true,
    menuAutorizado: evidencia.statusPosSync.data
      && evidencia.statusPosSync.data.tef28_menu
      && evidencia.statusPosSync.data.tef28_menu.autorizadoTef28 === true,
    modo: evidencia.statusPosSync.data && evidencia.statusPosSync.data.modo_permitido,
    devolucaoHttp: evidencia.devolucao.status,
    codigo: d.codigo || null,
    cancelConfirmed: d.cancelConfirmed === true,
    dll: d.dll_chamada === true,
    mensagem: d.mensagem || null
  }, null, 2));
  process.exit(ok ? 0 : 3);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
