'use strict';

/**
 * SEQ-02-S2-COR-02 — proteção persistente multi-TEF pendente (pós-F5).
 * Sem NativeHost, DLL, TEF/PIX real, banco oficial ou SEFAZ.
 */

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { describe, it, beforeEach, afterEach } = require('node:test');

const ROOT = path.join(__dirname, '../..');
const PROT = require(path.join(ROOT, 'frontend/pdv/js/pdvSeqMultiTefProtecao.js'));
const PDV = fs.readFileSync(path.join(ROOT, 'frontend/pdv/js/pdv.js'), 'utf8');
const TEF_ROTAS = fs.readFileSync(path.join(ROOT, 'backend/rotas/tef.js'), 'utf8');
const INDEX = fs.readFileSync(path.join(ROOT, 'frontend/pdv/index.html'), 'utf8');

const memStore = new Map();

function instalarLocalStorageFake() {
  global.localStorage = {
    getItem(k) { return memStore.has(k) ? memStore.get(k) : null; },
    setItem(k, v) { memStore.set(k, String(v)); },
    removeItem(k) { memStore.delete(k); },
    clear() { memStore.clear(); }
  };
  global.window = global;
}

describe('SEQ-02-S2-COR-02 — proteção persistente', () => {
  beforeEach(() => {
    memStore.clear();
    instalarLocalStorageFake();
    localStorage.setItem('user', JSON.stringify({ id: 7, username: 'op' }));
  });

  afterEach(() => {
    memStore.clear();
  });

  it('1 — proteção preservada após reload (hint + reavaliação)', () => {
    const salvo = PROT.salvarHint({ vendaId: 501 });
    assert.equal(salvo.ok, true);

    // Simula F5: perde marca window, mantém localStorage.
    const hintPosReload = PROT.lerHint();
    assert.ok(hintPosReload);
    assert.equal(hintPosReload.vendaId, 501);
    assert.equal(hintPosReload.composicaoSequencial, true);

    const estado = {
      venda_id: 501,
      aguardando_pagamento: true,
      status_pagamento: 'aguardando_pagamento',
      composicao_sequencial: true,
      protecao_ativa: true,
      quantidade_aprovados: 2,
      tem_tef_aprovado_nao_confirmado: true,
      eh_multi_tef_aprovado: true
    };
    const aval = PROT.avaliarRehidratacao(hintPosReload, estado);
    assert.equal(aval.proteger, true);
    assert.equal(aval.vendaId, 501);
    assert.equal(aval.codigo, 'REHIDRATAR_PROTECAO_STAMP');
  });

  it('2 — recuperação da venda_id correta', () => {
    PROT.salvarHint({ vendaId: 777 });
    const hint = PROT.lerHint();
    assert.equal(hint.vendaId, 777);
    const aval = PROT.avaliarRehidratacao(hint, {
      venda_id: 777,
      aguardando_pagamento: true,
      composicao_sequencial: true,
      protecao_ativa: true,
      quantidade_aprovados: 1,
      tem_tef_aprovado_nao_confirmado: true
    });
    assert.equal(aval.vendaId, 777);

    const divergente = PROT.avaliarRehidratacao(hint, {
      venda_id: 778,
      aguardando_pagamento: true,
      composicao_sequencial: true,
      protecao_ativa: true,
      quantidade_aprovados: 1
    });
    assert.equal(divergente.proteger, false);
    assert.equal(divergente.codigo, 'VENDA_ID_DIVERGENTE');
  });

  it('3 — venda sem eletrônico pendente não bloqueada', () => {
    // Sem stamp: unitário aguardando não é tratado como multi-TEF sequencial.
    const semStamp = PROT.avaliarRehidratacao(null, {
      venda_id: 10,
      aguardando_pagamento: true,
      quantidade_aprovados: 1,
      tem_tef_aprovado_nao_confirmado: true
    });
    assert.equal(semStamp.proteger, false);
    assert.equal(semStamp.codigo, 'SEM_STAMP_SEQUENCIAL');

    // Hint auxiliar sem stamp server-side.
    PROT.salvarHint({ vendaId: 11 });
    const soHint = PROT.avaliarRehidratacao(PROT.lerHint(), {
      venda_id: 11,
      aguardando_pagamento: true,
      quantidade_aprovados: 0,
      tem_tef_aprovado_nao_confirmado: false
    });
    assert.equal(soHint.proteger, false);
    assert.equal(soHint.codigo, 'HINT_SEM_STAMP');

    const marca = { ativo: true, vendaId: 99 };
    assert.equal(PROT.deveBloquearFinalizacaoLegada(null, 10).bloqueado, false);
    assert.equal(PROT.deveBloquearFinalizacaoLegada({ ativo: false }, 10).bloqueado, false);
    assert.equal(PROT.deveBloquearFinalizacaoLegada(marca, 100).bloqueado, false);
  });

  it('4 — multi-TEF pendente bloqueada no legado após reload', () => {
    PROT.salvarHint({ vendaId: 88 });
    const aval = PROT.avaliarRehidratacao(PROT.lerHint(), {
      venda_id: 88,
      status_pagamento: 'aguardando_pagamento',
      aguardando_pagamento: true,
      composicao_sequencial: true,
      protecao_ativa: true,
      quantidade_aprovados: 2,
      tem_tef_aprovado_nao_confirmado: true
    });
    assert.equal(aval.proteger, true);
    const marcaRehid = { ativo: true, vendaId: aval.vendaId };
    const bloq = PROT.deveBloquearFinalizacaoLegada(marcaRehid, 88);
    assert.equal(bloq.bloqueado, true);
    assert.equal(bloq.codigo, 'SEQ_AGUARDA_CONFIRMACAO_MULTI_TEF');
  });

  it('5 — reentrada no PDV preserva proteção (contrato de boot)', () => {
    assert.match(PDV, /rehidratarProtecaoSequencialMultiTefPdv/);
    assert.match(PDV, /garantirProtecaoSequencialMultiTefPdv/);
    assert.match(PDV, /consultarEstadoTefVendaSequencialPdv/);
    assert.match(PDV, /function inicializarPDV/);
    const idxInit = PDV.indexOf('function inicializarPDV');
    const idxRehid = PDV.indexOf('rehidratarProtecaoSequencialMultiTefPdv', idxInit);
    assert.ok(idxRehid > idxInit);
    assert.match(INDEX, /pdvSeqMultiTefProtecao\.js/);
  });

  it('6 — endpoints alternativos sem finalização indevida (contrato)', () => {
    assert.match(PDV, /async function confirmarVendaComTefPdv/);
    assert.match(PDV, /await garantirProtecaoSequencialMultiTefPdv\(vendaId\)/);
    assert.match(PDV, /async function concluirPagamentoNaoFiscalVenda/);
    // Guard também no pagamento não fiscal
    const idxNf = PDV.indexOf('async function concluirPagamentoNaoFiscalVenda');
    const idxGuardNf = PDV.indexOf('garantirProtecaoSequencialMultiTefPdv', idxNf);
    assert.ok(idxGuardNf > idxNf && idxGuardNf - idxNf < 800);
    assert.match(TEF_ROTAS, /\/venda\/:vendaId\/transacoes/);
    assert.match(TEF_ROTAS, /tem_tef_aprovado_nao_confirmado/);
    assert.match(TEF_ROTAS, /SEQ-02-S2-COR-02/);
    // Não altera confirmarPagamentoTef
    assert.doesNotMatch(PDV, /async function confirmarPagamentoTef\b/);
  });

  it('7 — cancelamento legítimo tratado separadamente', () => {
    const cancel = PROT.deveBloquearCancelamentoAguardando();
    assert.equal(cancel.bloqueado, false);
    assert.equal(cancel.codigo, 'CANCELAMENTO_LEGITIMO_PERMITIDO');
    assert.match(PDV, /limparProtecaoSequencialMultiTefAposCancelamentoPdv/);
    assert.match(PDV, /cancelarVendaAguardandoTefPdv/);
    const idxCancel = PDV.indexOf('async function cancelarVendaAguardandoTefPdv');
    const idxLimpar = PDV.indexOf('limparProtecaoSequencialMultiTefAposCancelamentoPdv', idxCancel);
    assert.ok(idxLimpar > idxCancel);
  });

  it('hint expirado / venda não aguardando limpa proteção', () => {
    PROT.salvarHint({ vendaId: 55 });
    const encerrada = PROT.avaliarRehidratacao(PROT.lerHint(), {
      venda_id: 55,
      aguardando_pagamento: false,
      status_pagamento: 'cancelada',
      composicao_sequencial: true,
      protecao_ativa: false,
      protecao_encerrada: true
    });
    assert.equal(encerrada.proteger, false);
    assert.equal(encerrada.limparHint, true);

    // Sem backend não autoriza proteção
    const semBackend = PROT.avaliarRehidratacao(PROT.lerHint(), null);
    assert.equal(semBackend.proteger, false);
    assert.equal(semBackend.codigo, 'BACKEND_AUSENTE');
  });
});
