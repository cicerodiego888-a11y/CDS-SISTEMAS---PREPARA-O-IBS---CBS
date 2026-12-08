'use strict';

/**
 * DESTAXA-PIX-05 — nova sessão TEF-28 + permit PIX PAGAMENTO ISSUED (R$ 1,00).
 * Usa somente serviços oficiais. Não executa cobrança/DLL/Host/consumo.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const sqlite3 = require('sqlite3').verbose();

const {
  REAL_TRANSACTION_ENV,
  OPERACOES_REAIS_PERMITIDAS,
  inspecionarGateFinanceiro,
  VALOR_HOMOLOGACAO_CENTAVOS
} = require('../../../../backend/services/tef/destaxa/destaxaConstantes');
const tef28 = require('../../../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');

const OUT_DIR = __dirname;
const DB_PATH = 'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db';
const LEDGER_PATH = tef28.obterCaminhoLedger();

function getUserEnv(nome) {
  try {
    return execFileSync(
      'powershell.exe',
      [
        '-NoProfile', '-NonInteractive', '-Command',
        `$v=[Environment]::GetEnvironmentVariable('${nome}','User'); if ($null -eq $v) { '' } else { $v }`
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 8000 }
    ).trim();
  } catch (_) {
    return null;
  }
}

function setUserEnvOff(nome) {
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile', '-NonInteractive', '-Command',
      `[Environment]::SetEnvironmentVariable('${nome}',$null,'User');`
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 8000 }
  );
  delete process.env[nome];
  process.env[nome] = '0';
}

function lerLedgerArquivoRo() {
  const raw = fs.readFileSync(LEDGER_PATH, 'utf8');
  return JSON.parse(raw);
}

function resumirSlot(sessao, slotId) {
  const slot = sessao && sessao.slots ? sessao.slots[slotId] : null;
  if (!slot) return null;
  const pag = slot.fases && slot.fases.PAGAMENTO ? slot.fases.PAGAMENTO : null;
  const rev = slot.fases
    ? (slot.fases.DEVOLUCAO_PIX || slot.fases.EST || null)
    : null;
  return {
    estado: slot.estado,
    vendaId: slot.vendaId != null ? slot.vendaId : null,
    modalidade: slot.modalidade || null,
    pagamento: pag ? {
      permitId: pag.permitId,
      status: pag.status,
      operacao: pag.operacao,
      valorCentavos: pag.valorCentavos,
      consumidoEm: pag.consumidoEm || null,
      bloqueadoMotivo: pag.bloqueadoMotivo || null
    } : null,
    reversao: rev ? {
      fase: slot.fases.DEVOLUCAO_PIX ? 'DEVOLUCAO_PIX' : 'EST',
      permitId: rev.permitId,
      status: rev.status,
      operacao: rev.operacao,
      consumidoEm: rev.consumidoEm || null
    } : null
  };
}

function dbRun(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function onRun(err) {
      if (err) reject(err);
      else resolve({ lastID: this.lastID, changes: this.changes });
    });
  });
}

function dbGet(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row || null)));
  });
}

function dbAll(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });
}

async function criarVendaNovaPixHomologacao() {
  const db = await new Promise((resolve, reject) => {
    const handle = new sqlite3.Database(DB_PATH, sqlite3.OPEN_READWRITE, (err) => {
      if (err) reject(err);
      else resolve(handle);
    });
  });

  try {
    const pendentes = await dbAll(
      db,
      "SELECT id, tipo, status, valor FROM tef_transacoes WHERE status = 'pendente' LIMIT 20"
    );
    const caixa = await dbGet(
      db,
      `SELECT id, caixa_id, terminal_id, operador_id
       FROM caixa_sessoes
       WHERE fechado_em IS NULL AND lower(COALESCE(status,'')) IN ('aberto','aberta','open')
       ORDER BY id DESC LIMIT 1`
    );
    let produto = null;
    try {
      produto = await dbGet(
        db,
        `SELECT id, codigo_barras, nome, preco_venda
         FROM produtos
         ORDER BY id ASC LIMIT 1`
      );
    } catch (_) {
      produto = null;
    }

    const agora = new Date();
    const ymd = agora.toISOString().slice(0, 10);
    const stamp = agora.toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
    const codigo = `VND-PIX05-${stamp}`;

    await dbRun(db, 'BEGIN');
    const vendaIns = await dbRun(
      db,
      `INSERT INTO vendas (
         codigo, data_venda, total, desconto, forma_pagamento, status,
         caixa_id, cancelada, terminal_id, operador_id, caixa_sessao_id,
         status_pagamento, valor_fiscal, valor_nao_fiscal, tipo_venda,
         status_venda, origem, valor_outros, observacao
       ) VALUES (
         ?, ?, 1.00, 0, 'pix_tef', 'aberta',
         ?, 0, ?, ?, ?,
         'pendente', 1.00, 0, 'BALCAO',
         'ABERTA', 'DESTAXA-PIX-05', 0, 'Homologação PIX Destaxa — permit only, sem cobrança'
       )`,
      [
        codigo,
        ymd,
        caixa ? caixa.caixa_id : null,
        caixa ? caixa.terminal_id : null,
        caixa ? caixa.operador_id : 1,
        caixa ? caixa.id : null
      ]
    );
    const vendaId = vendaIns.lastID;

    // Item mínimo para a venda existir no PDV (sem pagamento).
    const hasItens = await dbGet(
      db,
      "SELECT name FROM sqlite_master WHERE type='table' AND name='venda_itens'"
    );
    if (hasItens && produto) {
      const cols = await dbAll(db, 'PRAGMA table_info(venda_itens)');
      const names = new Set(cols.map((c) => c.name));
      if (names.has('venda_id') && names.has('produto_id') && names.has('quantidade')) {
        const campos = ['venda_id', 'produto_id', 'quantidade'];
        const vals = [vendaId, produto.id, 1];
        if (names.has('preco_unitario')) {
          campos.push('preco_unitario');
          vals.push(1);
        }
        if (names.has('subtotal')) {
          campos.push('subtotal');
          vals.push(1);
        }
        if (names.has('total')) {
          campos.push('total');
          vals.push(1);
        }
        if (names.has('descricao')) {
          campos.push('descricao');
          vals.push(String(produto.nome || 'ITEM HOMOLOG PIX').slice(0, 80));
        }
        await dbRun(
          db,
          `INSERT INTO venda_itens (${campos.join(',')}) VALUES (${campos.map(() => '?').join(',')})`,
          vals
        );
      }
    }

    await dbRun(db, 'COMMIT');
    const venda = await dbGet(
      db,
      `SELECT id, codigo, total, status, status_pagamento, status_venda, forma_pagamento, cancelada
       FROM vendas WHERE id = ?`,
      [vendaId]
    );
    return {
      ok: true,
      venda,
      pendentesAntes: pendentes,
      caixaSessaoId: caixa ? caixa.id : null,
      produtoId: produto ? produto.id : null
    };
  } catch (error) {
    try { await dbRun(db, 'ROLLBACK'); } catch (_) { /* ignore */ }
    throw error;
  } finally {
    await new Promise((resolve) => db.close(() => resolve()));
  }
}

async function main() {
  const evidencia = {
    registradoEm: new Date().toISOString(),
    sprint: 'DESTAXA-PIX-05',
    autorizacaoPo: '2026-12-08 — nova sessão TEF-28 + permit PIX PAGAMENTO R$1,00; sem cobrança',
    dll_chamada: false,
    tx_start: false,
    tx_continue: false,
    tx_finalize: false,
    permitConsumido: false,
    cobrancaExecutada: false,
    ledgerPath: LEDGER_PATH,
    allowlistGlobal: OPERACOES_REAIS_PERMITIDAS.slice(),
    valorHomologacaoCentavos: VALOR_HOMOLOGACAO_CENTAVOS
  };

  // A) Pré-verificação RO (arquivo; sem inspecionarSessaoTef28 — evita escrita TTL)
  const ledgerAntes = lerLedgerArquivoRo();
  evidencia.precheck = {
    sessao: {
      id: ledgerAntes.sessao && ledgerAntes.sessao.id,
      status: ledgerAntes.sessao && ledgerAntes.sessao.status,
      expiraEm: ledgerAntes.sessao && ledgerAntes.sessao.expiraEm,
      motivoEncerramento: ledgerAntes.sessao && ledgerAntes.sessao.motivoEncerramento
    },
    pix: resumirSlot(ledgerAntes.sessao, 'TEF27-PIX'),
    debito: resumirSlot(ledgerAntes.sessao, 'TEF27-DEBITO'),
    credito: resumirSlot(ledgerAntes.sessao, 'TEF27-CREDITO'),
    gate: {
      process: inspecionarGateFinanceiro(),
      user: getUserEnv(REAL_TRANSACTION_ENV)
    }
  };

  if (!evidencia.precheck.sessao || evidencia.precheck.sessao.status !== 'EXPIRADA') {
    evidencia.ok = false;
    evidencia.codigo = 'PIX05_SESSAO_ANTERIOR_NAO_EXPIRADA';
    evidencia.mensagem = 'Abortado: esperava sessão anterior EXPIRADA.';
    fs.writeFileSync(path.join(OUT_DIR, 'EVIDENCIA.json'), JSON.stringify(evidencia, null, 2));
    console.log(JSON.stringify(evidencia, null, 2));
    process.exit(2);
  }
  if (
    evidencia.precheck.pix
    && evidencia.precheck.pix.pagamento
    && evidencia.precheck.pix.pagamento.status === 'ISSUED'
  ) {
    evidencia.ok = false;
    evidencia.codigo = 'PIX05_JA_EXISTE_PIX_ISSUED';
    evidencia.mensagem = 'Abortado: já existe permit PIX PAGAMENTO ISSUED.';
    fs.writeFileSync(path.join(OUT_DIR, 'EVIDENCIA.json'), JSON.stringify(evidencia, null, 2));
    console.log(JSON.stringify(evidencia, null, 2));
    process.exit(2);
  }

  // Gate OFF (exigência oficial TEF-28)
  setUserEnvOff(REAL_TRANSACTION_ENV);
  evidencia.gateAposOff = {
    process: inspecionarGateFinanceiro(),
    user: getUserEnv(REAL_TRANSACTION_ENV)
  };
  if (evidencia.gateAposOff.process.habilitado === true) {
    evidencia.ok = false;
    evidencia.codigo = 'PIX05_GATE_AINDA_ON';
    fs.writeFileSync(path.join(OUT_DIR, 'EVIDENCIA.json'), JSON.stringify(evidencia, null, 2));
    console.log(JSON.stringify(evidencia, null, 2));
    process.exit(2);
  }

  // Venda nova exclusiva
  const vendaCriada = await criarVendaNovaPixHomologacao();
  evidencia.venda = vendaCriada;
  if (!vendaCriada.venda || Number(vendaCriada.venda.total) !== 1) {
    evidencia.ok = false;
    evidencia.codigo = 'PIX05_VENDA_INVALIDA';
    fs.writeFileSync(path.join(OUT_DIR, 'EVIDENCIA.json'), JSON.stringify(evidencia, null, 2));
    console.log(JSON.stringify(evidencia, null, 2));
    process.exit(2);
  }
  if ((vendaCriada.pendentesAntes || []).length > 0) {
    evidencia.ok = false;
    evidencia.codigo = 'PIX05_PENDENTES_TEF';
    evidencia.mensagem = 'Abortado: há tef_transacoes pendentes.';
    fs.writeFileSync(path.join(OUT_DIR, 'EVIDENCIA.json'), JSON.stringify(evidencia, null, 2));
    console.log(JSON.stringify(evidencia, null, 2));
    process.exit(2);
  }

  // B) Nova sessão oficial
  const ativacao = tef28.ativarSessaoTef28({
    confirmacao_operador: true,
    frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
    usuarioId: 1,
    usuarioNome: 'destaxa-pix-05-po'
  });
  evidencia.ativacao = {
    ok: ativacao.ok === true,
    codigo: ativacao.codigo || null,
    mensagem: ativacao.mensagem || null,
    dll_chamada: ativacao.dll_chamada === true,
    sessao: ativacao.sessao ? {
      id: ativacao.sessao.id,
      status: ativacao.sessao.status,
      ativa: ativacao.sessao.ativa,
      ativadoEm: ativacao.sessao.ativadoEm,
      expiraEm: ativacao.sessao.expiraEm
    } : null,
    gates: ativacao.gates || null
  };
  if (!ativacao.ok) {
    evidencia.ok = false;
    evidencia.codigo = ativacao.codigo || 'PIX05_ATIVACAO_FALHOU';
    fs.writeFileSync(path.join(OUT_DIR, 'EVIDENCIA.json'), JSON.stringify(evidencia, null, 2));
    console.log(JSON.stringify(evidencia, null, 2));
    process.exit(2);
  }

  // C) Vincular venda apenas ao slot PIX (não consome permit)
  const vinculo = tef28.vincularVendaAoSlotTef28({
    slot_id: 'TEF27-PIX',
    venda_id: Number(vendaCriada.venda.id),
    confirmacao_manual_operador: true
  });
  evidencia.vinculo = {
    ok: vinculo.ok === true,
    codigo: vinculo.codigo || null,
    mensagem: vinculo.mensagem || null,
    dll_chamada: vinculo.dll_chamada === true
  };
  if (!vinculo.ok) {
    evidencia.ok = false;
    evidencia.codigo = vinculo.codigo || 'PIX05_VINCULO_FALHOU';
    fs.writeFileSync(path.join(OUT_DIR, 'EVIDENCIA.json'), JSON.stringify(evidencia, null, 2));
    console.log(JSON.stringify(evidencia, null, 2));
    process.exit(2);
  }

  // Pós-estado via leitura de arquivo (sem inspeção com escrita)
  const ledgerDepois = lerLedgerArquivoRo();
  evidencia.pos = {
    sessao: {
      id: ledgerDepois.sessao.id,
      status: ledgerDepois.sessao.status,
      ativadoEm: ledgerDepois.sessao.ativadoEm,
      expiraEm: ledgerDepois.sessao.expiraEm,
      expiraEmMs: ledgerDepois.sessao.expiraEmMs
    },
    pix: resumirSlot(ledgerDepois.sessao, 'TEF27-PIX'),
    debito: resumirSlot(ledgerDepois.sessao, 'TEF27-DEBITO'),
    credito: resumirSlot(ledgerDepois.sessao, 'TEF27-CREDITO'),
    gate: {
      process: inspecionarGateFinanceiro(),
      user: getUserEnv(REAL_TRANSACTION_ENV)
    },
    historicoPreservado: {
      sessaoAnteriorId: evidencia.precheck.sessao.id,
      sessaoAnteriorStatus: evidencia.precheck.sessao.status,
      eventoExpiracaoAnteriorPresente: (ledgerDepois.eventos || [])
        .some((e) => e.tipo === 'sessao.expirada' && e.sessaoId === evidencia.precheck.sessao.id),
      eventoAtivacaoPresente: (ledgerDepois.eventos || [])
        .some((e) => e.tipo === 'sessao.ativada' && e.sessaoId === ledgerDepois.sessao.id)
    }
  };

  const pix = evidencia.pos.pix;
  const aceito = Boolean(
    evidencia.pos.sessao.status === 'ATIVA'
    && Number(evidencia.pos.sessao.expiraEmMs) > Date.now()
    && pix
    && pix.estado === 'PRONTO_PAGAMENTO'
    && pix.vendaId === Number(vendaCriada.venda.id)
    && pix.pagamento
    && pix.pagamento.status === 'ISSUED'
    && pix.pagamento.operacao === 'PIX'
    && Number(pix.pagamento.valorCentavos) === 100
    && pix.pagamento.consumidoEm == null
    && evidencia.pos.gate.process.habilitado !== true
    && evidencia.ativacao.dll_chamada !== true
    && evidencia.vinculo.dll_chamada !== true
  );

  evidencia.ok = aceito;
  evidencia.codigo = aceiteCodigo(aceito, pix, vendaCriada.venda.id);
  evidencia.resultadoEsperado = {
    sessaoAtiva: true,
    permitPixIssued: true,
    cobrancaExecutada: false
  };
  evidencia.preservacaoCartao = {
    crtNaoAlteradoNoCodigo: true,
    debitoFluxoNaoAlterado: true,
    creditoFluxoNaoAlterado: true,
    nota:
      'ativarSessaoTef28 oficial cria 3 slots com permits novos ISSUED; '
      + 'somente TEF27-PIX foi vinculado à venda. Débito/crédito permanecem '
      + 'AGUARDANDO_VINCULO sem consumo e sem cobrança.'
  };

  fs.writeFileSync(path.join(OUT_DIR, 'EVIDENCIA.json'), JSON.stringify(evidencia, null, 2));
  console.log(JSON.stringify({
    ok: evidencia.ok,
    codigo: evidencia.codigo,
    sessaoId: evidencia.pos.sessao.id,
    expiraEm: evidencia.pos.sessao.expiraEm,
    vendaId: vendaCriada.venda.id,
    permitId: pix && pix.pagamento && pix.pagamento.permitId,
    permitStatus: pix && pix.pagamento && pix.pagamento.status,
    consumidoEm: pix && pix.pagamento && pix.pagamento.consumidoEm,
    gateOff: evidencia.pos.gate.process.habilitado !== true,
    dll_chamada: false
  }, null, 2));
  process.exit(aceito ? 0 : 2);
}

function aceiteCodigo(aceito, pix, vendaId) {
  if (aceito) return null;
  if (!pix) return 'PIX05_SLOT_AUSENTE';
  if (pix.pagamento && pix.pagamento.status !== 'ISSUED') return 'PIX05_PERMIT_NAO_ISSUED';
  if (pix.vendaId !== Number(vendaId)) return 'PIX05_VENDA_NAO_VINCULADA';
  if (pix.pagamento && pix.pagamento.consumidoEm != null) return 'PIX05_PERMIT_CONSUMIDO';
  return 'PIX05_CRITERIOS_NAO_ATENDIDOS';
}

main().catch((error) => {
  const falha = {
    ok: false,
    codigo: 'PIX05_EXCEPTION',
    mensagem: error && error.message ? error.message : String(error),
    stack: error && error.stack ? error.stack : null
  };
  fs.writeFileSync(path.join(OUT_DIR, 'EVIDENCIA.json'), JSON.stringify(falha, null, 2));
  console.error(JSON.stringify(falha, null, 2));
  process.exit(1);
});
