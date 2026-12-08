'use strict';

/**
 * DESTAXA-PIX-09 — reconcilia 2ª falha PIX (TEF#7 / venda 16) e prepara 3ª tentativa.
 *
 * Evidências:
 * - cobrança falhou novamente (QR ilegível/rejeitado — PO ciente)
 * - sem NSU / sem autorização / sem txid
 * - venda 16 sem pagamento
 * - permit CONSUMED; slot PAGAMENTO_EM_CURSO
 *
 * Não executa TX_START/CONTINUE/FINALIZE, QR ou cobrança.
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
const DB_PATH = process.env.CDS_DB_PATH
  || 'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db';
const LEDGER_PATH = tef28.obterCaminhoLedger();

const ALVO_ANTERIOR = Object.freeze({
  vendaId: 16,
  codigo: 'VND-PIX08-20261208140235',
  sessaoId: 'sessao_e2a23ce249f6abbc5cad9fc5',
  permitId: 'permit_5e8999e86c7a6c5108e891e6',
  tefId: 7,
  slotId: 'TEF27-PIX'
});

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

function lerLedgerRo() {
  return JSON.parse(fs.readFileSync(LEDGER_PATH, 'utf8'));
}

function resumirPix(sessao) {
  const slot = sessao && sessao.slots ? sessao.slots['TEF27-PIX'] : null;
  if (!slot) return null;
  const pag = slot.fases && slot.fases.PAGAMENTO ? slot.fases.PAGAMENTO : null;
  return {
    estado: slot.estado,
    vendaId: slot.vendaId,
    tefTransacaoId: slot.tefTransacaoId == null ? null : slot.tefTransacaoId,
    pagamento: pag ? {
      permitId: pag.permitId,
      status: pag.status,
      consumidoEm: pag.consumidoEm || null,
      resultado: pag.resultado || null,
      operacao: pag.operacao,
      valorCentavos: pag.valorCentavos
    } : null
  };
}

function dbOpen() {
  return new Promise((resolve, reject) => {
    const handle = new sqlite3.Database(DB_PATH, sqlite3.OPEN_READWRITE, (err) => {
      if (err) reject(err);
      else resolve(handle);
    });
  });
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

function dbClose(db) {
  return new Promise((resolve) => db.close(() => resolve()));
}

async function encerrarTefAnteriorTimeout(db) {
  const tef = await dbGet(
    db,
    `SELECT id, venda_id, tipo, valor, status, nsu, autorizacao, codigo_resposta, mensagem_resposta
     FROM tef_transacoes WHERE id = ?`,
    [ALVO_ANTERIOR.tefId]
  );
  if (!tef) {
    return { ok: false, codigo: 'PIX09_TEF_AUSENTE', tef: null };
  }
  if (Number(tef.venda_id) !== ALVO_ANTERIOR.vendaId) {
    return { ok: false, codigo: 'PIX09_TEF_VENDA_DIVERGENTE', tef };
  }
  if (tef.nsu != null || tef.autorizacao != null) {
    return { ok: false, codigo: 'PIX09_TEF_TEM_NSU_OU_AUTORIZACAO', tef };
  }
  if (String(tef.status) === 'aprovado') {
    return { ok: false, codigo: 'PIX09_TEF_APROVADO', tef };
  }

  await dbRun(
    db,
    `UPDATE tef_transacoes
     SET status = 'nao_realizada',
         codigo_resposta = '09',
         mensagem_resposta = ?,
         atualizado_em = CURRENT_TIMESTAMP
     WHERE id = ?
       AND venda_id = ?
       AND nsu IS NULL
       AND autorizacao IS NULL
       AND lower(COALESCE(status,'')) IN ('pendente','processando','iniciada','em_curso','timeout','inconclusivo')`,
    [
      'PIX-09: falha PIX sem NSU-txid (QR ilegivel/rejeitado); sem pagamento',
      ALVO_ANTERIOR.tefId,
      ALVO_ANTERIOR.vendaId
    ]
  );

  const depois = await dbGet(
    db,
    `SELECT id, venda_id, status, nsu, autorizacao, codigo_resposta, mensagem_resposta
     FROM tef_transacoes WHERE id = ?`,
    [ALVO_ANTERIOR.tefId]
  );
  return { ok: String(depois.status) === 'nao_realizada', tefAntes: tef, tefDepois: depois };
}

async function criarVendaNovaPix09(db) {
  const pendentes = await dbAll(
    db,
    `SELECT id, venda_id, tipo, status, valor
     FROM tef_transacoes
     WHERE lower(COALESCE(status,'')) IN ('pendente','processando','iniciada','em_curso')
     LIMIT 20`
  );
  if (pendentes.length > 0) {
    return { ok: false, codigo: 'PIX09_AINDA_HA_PENDENTES', pendentes };
  }

  const caixa = await dbGet(
    db,
    `SELECT id, caixa_id, terminal_id, operador_id
     FROM caixa_sessoes
     WHERE fechado_em IS NULL
       AND lower(COALESCE(status,'')) IN ('aberto','aberta','open')
     ORDER BY id DESC LIMIT 1`
  );
  const produto = await dbGet(
    db,
    `SELECT id, nome, codigo_barras, preco_venda
     FROM produtos WHERE id = 230`
  ) || await dbGet(
    db,
    `SELECT id, nome, codigo_barras, preco_venda FROM produtos ORDER BY id ASC LIMIT 1`
  );
  if (!produto) {
    return { ok: false, codigo: 'PIX09_PRODUTO_AUSENTE' };
  }

  const agora = new Date();
  const ymd = agora.toISOString().slice(0, 10);
  const stamp = agora.toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
  const codigo = `VND-PIX09-${stamp}`;

  await dbRun(db, 'BEGIN');
  try {
    const vendaIns = await dbRun(
      db,
      `INSERT INTO vendas (
         codigo, data_venda, total, desconto, forma_pagamento, status,
         caixa_id, cancelada, terminal_id, operador_id, caixa_sessao_id,
         status_pagamento, valor_fiscal, valor_nao_fiscal, tipo_venda,
         status_venda, origem, valor_outros, observacao
       ) VALUES (
         ?, ?, 1.00, 0, 'pix_tef', 'aguardando_pagamento',
         ?, 0, ?, ?, ?,
         'aguardando_pagamento', 1.00, 0, 'BALCAO',
         'ABERTA', 'DESTAXA-PIX-09', 0,
         'Homologação PIX Destaxa — 3ª tentativa; sem cobrança nesta preparação'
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
    await dbRun(
      db,
      `INSERT INTO vendas_itens (
         venda_id, produto_id, quantidade, preco_unitario, desconto_percentual, desconto_atacado,
         tipo_preco, subtotal, item_fiscal, quantidade_fiscal, quantidade_nao_fiscal,
         valor_fiscal, valor_nao_fiscal, modo_venda, tipo_venda, preco_unitario_interno,
         desconto_valor, desconto_manual, quantidade_baixa_fiscal, quantidade_baixa_nao_fiscal
       ) VALUES (?, ?, 1, 1, 0, 0, 'varejo', 1, 1, 1, 0, 1, 0, 'unidade', 'UNIDADE', 1, 0, 0, 0, 0)`,
      [vendaId, produto.id]
    );
    await dbRun(db, 'COMMIT');

    const venda = await dbGet(
      db,
      `SELECT id, codigo, total, status, status_pagamento, status_venda, forma_pagamento, cancelada, tef_transacao_id
       FROM vendas WHERE id = ?`,
      [vendaId]
    );
    const itens = await dbAll(
      db,
      `SELECT id, produto_id, quantidade, preco_unitario, subtotal FROM vendas_itens WHERE venda_id = ?`,
      [vendaId]
    );
    return { ok: true, venda, itens, produtoId: produto.id, caixaSessaoId: caixa ? caixa.id : null };
  } catch (error) {
    try { await dbRun(db, 'ROLLBACK'); } catch (_) { /* ignore */ }
    throw error;
  }
}

function atualizarAlvosPix07(alvo) {
  const backendPath = path.join(
    __dirname,
    '../../../../backend/services/tef/destaxa/destaxaPix07RecuperacaoVenda.js'
  );
  const frontPath = path.join(
    __dirname,
    '../../../../frontend/pdv/js/pdvPix07RecuperacaoVenda.js'
  );
  const backend = fs.readFileSync(backendPath, 'utf8');
  const front = fs.readFileSync(frontPath, 'utf8');

  const backendNovo = backend.replace(
    /const ALVO = Object\.freeze\(\{[\s\S]*?\}\);/,
    `const ALVO = Object.freeze({
  vendaId: ${alvo.vendaId},
  codigo: '${alvo.codigo}',
  sessaoId: '${alvo.sessaoId}',
  permitId: '${alvo.permitId}',
  slotId: 'TEF27-PIX',
  fase: 'PAGAMENTO',
  operacao: 'PIX',
  valorCentavos: VALOR_HOMOLOGACAO_CENTAVOS,
  produtoHomologacaoId: 230
});`
  );
  if (backendNovo === backend) {
    throw new Error('Falha ao substituir ALVO no backend PIX-07.');
  }

  const frontNovo = front.replace(
    /const ALVO = Object\.freeze\(\{[\s\S]*?\}\);/,
    `const ALVO = Object.freeze({
    vendaId: ${alvo.vendaId},
    codigo: '${alvo.codigo}',
    sessaoId: '${alvo.sessaoId}',
    permitId: '${alvo.permitId}',
    slotId: 'TEF27-PIX',
    valorCentavos: 100
  });`
  );
  if (frontNovo === front) {
    throw new Error('Falha ao substituir ALVO no frontend PIX-07.');
  }

  // Gate do pdv.js ainda menciona VND-PIX05 e venda 14 literalmente.
  const pdvPath = path.join(__dirname, '../../../../frontend/pdv/js/pdv.js');
  let pdv = fs.readFileSync(pdvPath, 'utf8');
  pdv = pdv
    .replace(/Number\(pix07\.vendaId\) === 14/g, `Number(pix07.vendaId) === ${alvo.vendaId}`)
    .replace(/Number\(garantia\.vendaId\) === 14/g, `Number(garantia.vendaId) === ${alvo.vendaId}`)
    .replace(/vendaAguardandoTefId = 14;/g, `vendaAguardandoTefId = ${alvo.vendaId};`)
    .replace(/__pdvVendaAguardandoTefId = 14;/g, `__pdvVendaAguardandoTefId = ${alvo.vendaId};`)
    .replace(/dados\.venda_id = 14;/g, `dados.venda_id = ${alvo.vendaId};`)
    .replace(
      /dados\.codigo = 'VND-PIX05-20261208125350';/g,
      `dados.codigo = '${alvo.codigo}';`
    )
    .replace(
      /String\(pix07\.codigo\) === 'VND-PIX05-20261208125350'/g,
      `String(pix07.codigo) === '${alvo.codigo}'`
    )
    .replace(
      /reutilizando venda 14 existente/g,
      `reutilizando venda ${alvo.vendaId} existente`
    );

  const homologPath = path.join(__dirname, '../../../../frontend/pdv/js/pdvTef28Homologacao.js');
  let homolog = fs.readFileSync(homologPath, 'utf8');
  homolog = homolog
    .replace(/Number\(slot\.vendaId\) === 14/g, `Number(slot.vendaId) === ${alvo.vendaId}`)
    .replace(/Number\(garantia\.vendaId\) === 14/g, `Number(garantia.vendaId) === ${alvo.vendaId}`)
    .replace(/venda = 14;/g, `venda = ${alvo.vendaId};`)
    .replace(/__pdvVendaAguardandoTefId = 14;/g, `__pdvVendaAguardandoTefId = ${alvo.vendaId};`)
    .replace(/venda #14/g, `venda #${alvo.vendaId}`)
    .replace(/Venda 14/g, `Venda ${alvo.vendaId}`);

  fs.writeFileSync(backendPath, backendNovo);
  fs.writeFileSync(frontPath, frontNovo);
  fs.writeFileSync(pdvPath, pdv);
  fs.writeFileSync(homologPath, homolog);

  return {
    backendPath,
    frontPath,
    pdvPath,
    homologPath,
    alvo
  };
}

async function main() {
  const evidencia = {
    registradoEm: new Date().toISOString(),
    sprint: 'DESTAXA-PIX-09',
    autorizacaoPo: '2026-12-08 — 2ª falha PIX (QR); reconciliar e preparar nova tentativa',
    dll_chamada: false,
    tx_start: false,
    tx_continue: false,
    tx_finalize: false,
    cobrancaExecutada: false,
    ledgerPath: LEDGER_PATH,
    allowlistGlobal: OPERACOES_REAIS_PERMITIDAS.slice(),
    alvoAnterior: ALVO_ANTERIOR
  };

  const ledgerAntes = lerLedgerRo();
  evidencia.precheck = {
    sessao: ledgerAntes.sessao ? {
      id: ledgerAntes.sessao.id,
      status: ledgerAntes.sessao.status,
      expiraEm: ledgerAntes.sessao.expiraEm
    } : null,
    pix: resumirPix(ledgerAntes.sessao),
    gate: {
      process: inspecionarGateFinanceiro(),
      user: getUserEnv(REAL_TRANSACTION_ENV)
    }
  };

  const pix = evidencia.precheck.pix;
  if (!pix
    || Number(pix.vendaId) !== ALVO_ANTERIOR.vendaId
    || !pix.pagamento
    || pix.pagamento.permitId !== ALVO_ANTERIOR.permitId
    || pix.pagamento.status !== 'CONSUMED'
    || !['PAGAMENTO_EM_CURSO', 'BLOQUEADO_RECONCILIACAO'].includes(pix.estado)) {
    evidencia.ok = false;
    evidencia.codigo = 'PIX09_ESTADO_NAO_CORRESPONDE';
    evidencia.mensagem = 'Estado do slot PIX não corresponde à falha da venda 16.';
    fs.writeFileSync(path.join(OUT_DIR, 'EVIDENCIA.json'), JSON.stringify(evidencia, null, 2));
    console.log(JSON.stringify(evidencia, null, 2));
    process.exit(2);
  }

  setUserEnvOff(REAL_TRANSACTION_ENV);
  evidencia.gateAposOff = {
    process: inspecionarGateFinanceiro(),
    user: getUserEnv(REAL_TRANSACTION_ENV)
  };
  if (evidencia.gateAposOff.process.habilitado === true) {
    evidencia.ok = false;
    evidencia.codigo = 'PIX09_GATE_ON';
    fs.writeFileSync(path.join(OUT_DIR, 'EVIDENCIA.json'), JSON.stringify(evidencia, null, 2));
    console.log(JSON.stringify(evidencia, null, 2));
    process.exit(2);
  }

  const db = await dbOpen();
  try {
    const encerraTef = await encerrarTefAnteriorTimeout(db);
    evidencia.tefAnterior = encerraTef;
    if (!encerraTef.ok) {
      evidencia.ok = false;
      evidencia.codigo = encerraTef.codigo || 'PIX09_TEF_FALHOU';
      fs.writeFileSync(path.join(OUT_DIR, 'EVIDENCIA.json'), JSON.stringify(evidencia, null, 2));
      console.log(JSON.stringify(evidencia, null, 2));
      process.exit(2);
    }

    const encerramento = tef28.encerrarSessaoTef28({
      motivo: 'PIX09_FALHA_PIX_SEM_NSU_QR_ILEGIVEL',
      usuarioId: 1,
      usuarioNome: 'destaxa-pix-09-po'
    });
    evidencia.encerramentoSessao = {
      ok: encerramento.ok === true,
      codigo: encerramento.codigo || null,
      mensagem: encerramento.mensagem || null,
      dll_chamada: encerramento.dll_chamada === true,
      permitsRevogados: encerramento.permitsRevogados || null,
      sessao: encerramento.sessao ? {
        id: encerramento.sessao.id,
        status: encerramento.sessao.status,
        encerradoEm: encerramento.sessao.encerradoEm,
        motivoEncerramento: encerramento.sessao.motivoEncerramento
      } : null
    };
    if (!encerramento.ok) {
      evidencia.ok = false;
      evidencia.codigo = encerramento.codigo || 'PIX09_ENCERRAR_FALHOU';
      fs.writeFileSync(path.join(OUT_DIR, 'EVIDENCIA.json'), JSON.stringify(evidencia, null, 2));
      console.log(JSON.stringify(evidencia, null, 2));
      process.exit(2);
    }

    const ativacao = tef28.ativarSessaoTef28({
      confirmacao_operador: true,
      frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
      usuarioId: 1,
      usuarioNome: 'destaxa-pix-09-po'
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
      } : null
    };
    if (!ativacao.ok) {
      evidencia.ok = false;
      evidencia.codigo = ativacao.codigo || 'PIX09_ATIVACAO_FALHOU';
      fs.writeFileSync(path.join(OUT_DIR, 'EVIDENCIA.json'), JSON.stringify(evidencia, null, 2));
      console.log(JSON.stringify(evidencia, null, 2));
      process.exit(2);
    }

    const vendaCriada = await criarVendaNovaPix09(db);
    evidencia.vendaNova = vendaCriada;
    if (!vendaCriada.ok) {
      evidencia.ok = false;
      evidencia.codigo = vendaCriada.codigo || 'PIX09_VENDA_FALHOU';
      fs.writeFileSync(path.join(OUT_DIR, 'EVIDENCIA.json'), JSON.stringify(evidencia, null, 2));
      console.log(JSON.stringify(evidencia, null, 2));
      process.exit(2);
    }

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
      evidencia.codigo = vinculo.codigo || 'PIX09_VINCULO_FALHOU';
      fs.writeFileSync(path.join(OUT_DIR, 'EVIDENCIA.json'), JSON.stringify(evidencia, null, 2));
      console.log(JSON.stringify(evidencia, null, 2));
      process.exit(2);
    }

    const ledgerDepois = lerLedgerRo();
    const pixDepois = resumirPix(ledgerDepois.sessao);
    evidencia.pos = {
      sessao: {
        id: ledgerDepois.sessao.id,
        status: ledgerDepois.sessao.status,
        ativadoEm: ledgerDepois.sessao.ativadoEm,
        expiraEm: ledgerDepois.sessao.expiraEm
      },
      pix: pixDepois
    };

    if (!pixDepois
      || pixDepois.estado !== 'PRONTO_PAGAMENTO'
      || Number(pixDepois.vendaId) !== Number(vendaCriada.venda.id)
      || !pixDepois.pagamento
      || pixDepois.pagamento.status !== 'ISSUED'
      || pixDepois.pagamento.consumidoEm != null
      || Number(pixDepois.pagamento.valorCentavos) !== VALOR_HOMOLOGACAO_CENTAVOS) {
      evidencia.ok = false;
      evidencia.codigo = 'PIX09_POS_INVALIDO';
      fs.writeFileSync(path.join(OUT_DIR, 'EVIDENCIA.json'), JSON.stringify(evidencia, null, 2));
      console.log(JSON.stringify(evidencia, null, 2));
      process.exit(2);
    }

    const alvoNovo = {
      vendaId: Number(vendaCriada.venda.id),
      codigo: String(vendaCriada.venda.codigo),
      sessaoId: String(ledgerDepois.sessao.id),
      permitId: String(pixDepois.pagamento.permitId),
      slotId: 'TEF27-PIX',
      valorCentavos: 100
    };
    evidencia.alvoNovo = alvoNovo;
    evidencia.atualizacaoPix07 = atualizarAlvosPix07(alvoNovo);

    evidencia.ok = true;
    evidencia.mensagem = 'Sessão anterior encerrada; TEF#7 marcado nao_realizada; nova sessão/permit/venda prontos para 3ª tentativa manual no PDV.';
    evidencia.instrucoesPdv = [
      'Reiniciar o PDV/ERP para carregar os novos ALVO PIX-07.',
      'Clicar PIX-07 · Venda (nova) ou recuperar via botão.',
      'Escolher PIX R$ 1,00 e confirmar TEF-53.',
      'Causa conhecida: QR ilegível/rejeitado pelo banco — ajustar captura/ambiente Destaxa se falhar de novo.'
    ];

    fs.writeFileSync(path.join(OUT_DIR, 'EVIDENCIA.json'), JSON.stringify(evidencia, null, 2));
    fs.writeFileSync(
      path.join(OUT_DIR, 'ALVO-NOVO.json'),
      JSON.stringify(alvoNovo, null, 2)
    );
    console.log(JSON.stringify({
      ok: true,
      alvoNovo,
      tefAnterior: evidencia.tefAnterior.tefDepois,
      sessao: evidencia.pos.sessao,
      pix: evidencia.pos.pix,
      instrucoesPdv: evidencia.instrucoesPdv
    }, null, 2));
  } finally {
    await dbClose(db);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
