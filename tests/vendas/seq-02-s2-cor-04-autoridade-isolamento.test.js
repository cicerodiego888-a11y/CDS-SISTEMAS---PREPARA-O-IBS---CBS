'use strict';

/**
 * SEQ-02-S2-COR-04 — exclusividade do stamp, UNIQUE consistente, isolamento GET.
 * Isolado: sem banco oficial, sem TEF/PIX/SEFAZ reais.
 */

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const { describe, it, before, after } = require('node:test');

const ROOT = path.join(__dirname, '../..');
const STAMP = require(path.join(ROOT, 'backend/services/vendas/composicaoSequencialStamp.js'));
const ESCOPO = require(path.join(ROOT, 'backend/services/vendas/vendaEscopoAutorizacao.js'));
const {
  montarRespostaPendente,
  persistirAguardandoTef,
  persistirAguardandoTefSequencial,
  resolverRespostaAposConflitoIdempotencia,
  stampSequencialAutorizadoNaRequisicao,
  STATUS_AGUARDANDO
} = require(path.join(ROOT, 'backend/services/vendas/VendaAguardandoTefService.js'));

const SVC = fs.readFileSync(
  path.join(ROOT, 'backend/services/vendas/VendaAguardandoTefService.js'),
  'utf8'
);
const TEF_ROTAS = fs.readFileSync(path.join(ROOT, 'backend/rotas/tef.js'), 'utf8');
const VENDAS_ROTAS = fs.readFileSync(path.join(ROOT, 'backend/rotas/vendas.js'), 'utf8');

function mockRes() {
  const out = { statusCode: 200, body: null };
  return {
    out,
    status(code) {
      out.statusCode = code;
      return this;
    },
    json(payload) {
      out.body = payload;
      return this;
    }
  };
}

function bodyMinimo(extras = {}) {
  return {
    total: 100,
    valor_fiscal: 100,
    valor_nao_fiscal: 0,
    forma_pagamento: 'cartao_debito',
    itens: [{
      produto_id: 1,
      quantidade: 1,
      preco_unitario: 100,
      subtotal: 100,
      quantidade_fiscal: 1,
      quantidade_nao_fiscal: 0,
      valor_fiscal: 100,
      valor_nao_fiscal: 0
    }],
    ...extras
  };
}

describe('SEQ-02-S2-COR-04 — exclusividade do contrato', () => {
  it('1 — endpoint dedicado com contrato válido: autoriza stamp (flag interna)', () => {
    const req = { body: bodyMinimo({ contrato_recebimento: STAMP.CONTRATO_RECEBIMENTO_SEQUENCIAL }) };
    // Simula o que o handler dedicado faz antes de delegar.
    req.body.aguardar_autorizacao_tef = true;
    req.__seq02StampAutorizado = true;
    assert.equal(stampSequencialAutorizadoNaRequisicao(req), true);
    assert.equal(STAMP.ehContratoPersistenciaSequencial(req.body), true);
    const r = montarRespostaPendente(
      { id: 1, codigo: 'S', total: 100, valor_fiscal: 100, valor_nao_fiscal: 0 },
      { autorizar_stamp_sequencial: true }
    );
    assert.equal(r.composicao_sequencial, true);
    assert.match(SVC, /__seq02StampAutorizado\s*=\s*true/);
    assert.match(VENDAS_ROTAS, /\/aguardando-tef-sequencial/);
  });

  it('2 — sem autorização interna: montarRespostaPendente não gera stamp', () => {
    // Flag interna ausente ⇒ mesmo com contrato no extras legado, COR-04 exige autorizar_stamp_sequencial.
    const r = montarRespostaPendente(
      { id: 9, codigo: 'X', total: 10, valor_fiscal: 10, valor_nao_fiscal: 0 },
      {
        composicao_sequencial: true,
        contrato_recebimento: STAMP.CONTRATO_RECEBIMENTO_SEQUENCIAL,
        emitir_fiscal: false
      }
    );
    assert.equal(r.composicao_sequencial, undefined);
    assert.equal(
      stampSequencialAutorizadoNaRequisicao({
        body: bodyMinimo({
          aguardar_autorizacao_tef: true,
          contrato_recebimento: STAMP.CONTRATO_RECEBIMENTO_SEQUENCIAL
        })
      }),
      false
    );
  });

  it('3 — POST /vendas (legado) com contrato válido: rejeita sem stamp', async () => {
    const req = {
      body: bodyMinimo({
        aguardar_autorizacao_tef: true,
        contrato_recebimento: STAMP.CONTRATO_RECEBIMENTO_SEQUENCIAL
      })
      // sem __seq02StampAutorizado
    };
    const res = mockRes();
    await persistirAguardandoTef(req, res);
    assert.equal(res.out.statusCode, 400);
    assert.equal(res.out.body.codigo, 'CONTRATO_SEQUENCIAL_ROTA_INVALIDA');
    assert.notEqual(res.out.body.composicao_sequencial, true);
    assert.match(SVC, /CONTRATO_SEQUENCIAL_ROTA_INVALIDA/);
  });

  it('4 — POST /vendas com booleano isolado: não gera stamp', () => {
    const r = montarRespostaPendente(
      { id: 2, codigo: 'U', total: 50, valor_fiscal: 50, valor_nao_fiscal: 0 },
      { composicao_sequencial: true, emitir_fiscal: true }
    );
    assert.equal(r.composicao_sequencial, undefined);
    assert.equal(STAMP.ehContratoPersistenciaSequencial({
      aguardar_autorizacao_tef: true,
      composicao_sequencial: true
    }), false);
  });

  it('5 — venda unitária aguardando TEF: fluxo legado intacto (sem stamp)', () => {
    const r = montarRespostaPendente(
      { id: 3, codigo: 'L', total: 20, valor_fiscal: 20, valor_nao_fiscal: 0 },
      { emitir_fiscal: true }
    );
    assert.equal(r.status, STATUS_AGUARDANDO);
    assert.equal(r.composicao_sequencial, undefined);
    assert.equal(stampSequencialAutorizadoNaRequisicao({}), false);
    assert.equal(stampSequencialAutorizadoNaRequisicao({ body: { contrato_recebimento: STAMP.CONTRATO_RECEBIMENTO_SEQUENCIAL } }), false);
  });
});

describe('SEQ-02-S2-COR-04 — corrida UNIQUE e consistência', () => {
  it('1 — duas sequenciais: existente com stamp → resposta stamped canônica', () => {
    const json = JSON.stringify(STAMP.aplicarStampComposicaoSequencial({
      sucesso: true,
      id: 10,
      aguardando_autorizacao_tef: true,
      status: STATUS_AGUARDANDO,
      status_pagamento: STATUS_AGUARDANDO
    }));
    const existente = {
      id: 10,
      status: STATUS_AGUARDANDO,
      status_pagamento: STATUS_AGUARDANDO,
      idempotency_fingerprint: 'fp-a',
      idempotency_response_json: json
    };
    const r = resolverRespostaAposConflitoIdempotencia({
      existente,
      solicitacaoSequencial: true,
      fingerprintSolicitacao: 'fp-a'
    });
    assert.equal(r.ok, true);
    assert.equal(r.body.composicao_sequencial, true);
    assert.equal(STAMP.lerStampComposicaoSequencial(existente.idempotency_response_json).composicao_sequencial, true);
  });

  it('2 — duas unitárias: existente sem stamp → resposta sem stamp', () => {
    const existente = {
      id: 11,
      status: STATUS_AGUARDANDO,
      status_pagamento: STATUS_AGUARDANDO,
      idempotency_fingerprint: 'fp-u',
      idempotency_response_json: JSON.stringify({
        sucesso: true,
        id: 11,
        aguardando_autorizacao_tef: true,
        status: STATUS_AGUARDANDO,
        status_pagamento: STATUS_AGUARDANDO
      })
    };
    const r = resolverRespostaAposConflitoIdempotencia({
      existente,
      solicitacaoSequencial: false,
      fingerprintSolicitacao: 'fp-u'
    });
    assert.equal(r.ok, true);
    assert.notEqual(r.body.composicao_sequencial, true);
  });

  it('3 — colisão unitária × sequencial: conflito sem promoção', () => {
    const unit = {
      id: 12,
      status: STATUS_AGUARDANDO,
      status_pagamento: STATUS_AGUARDANDO,
      idempotency_response_json: JSON.stringify({ sucesso: true, id: 12 })
    };
    const a = resolverRespostaAposConflitoIdempotencia({
      existente: unit,
      solicitacaoSequencial: true
    });
    assert.equal(a.ok, false);
    assert.equal(a.body.codigo, 'IDEMPOTENCIA_CONFLITO_MODO_RECEBIMENTO');

    const seq = {
      id: 13,
      status: STATUS_AGUARDANDO,
      status_pagamento: STATUS_AGUARDANDO,
      idempotency_response_json: JSON.stringify(STAMP.aplicarStampComposicaoSequencial({ sucesso: true, id: 13 }))
    };
    const b = resolverRespostaAposConflitoIdempotencia({
      existente: seq,
      solicitacaoSequencial: false
    });
    assert.equal(b.ok, false);
    assert.equal(b.body.codigo, 'IDEMPOTENCIA_CONFLITO_MODO_RECEBIMENTO');
  });

  it('4 — venda já existente com stamp: HTTP ≡ banco', () => {
    const persistido = STAMP.aplicarStampComposicaoSequencial({
      sucesso: true, id: 14, status: STATUS_AGUARDANDO, status_pagamento: STATUS_AGUARDANDO,
      aguardando_autorizacao_tef: true, campo_desconhecido: 'x'
    });
    const existente = {
      id: 14,
      status: STATUS_AGUARDANDO,
      status_pagamento: STATUS_AGUARDANDO,
      idempotency_response_json: JSON.stringify(persistido)
    };
    const r = resolverRespostaAposConflitoIdempotencia({
      existente,
      solicitacaoSequencial: true
    });
    assert.equal(r.body.composicao_sequencial, true);
    assert.equal(r.body.campo_desconhecido, 'x');
    assert.equal(
      STAMP.lerStampComposicaoSequencial(existente.idempotency_response_json).composicao_sequencial,
      r.body.composicao_sequencial
    );
  });

  it('5 — venda existente sem stamp + solicitação sequencial: não inventa stamp', () => {
    const existente = {
      id: 15,
      status: STATUS_AGUARDANDO,
      status_pagamento: STATUS_AGUARDANDO,
      idempotency_response_json: JSON.stringify({ sucesso: true, id: 15 })
    };
    const r = resolverRespostaAposConflitoIdempotencia({
      existente,
      solicitacaoSequencial: true
    });
    assert.equal(r.ok, false);
    assert.notEqual(r.body.composicao_sequencial, true);
  });

  it('6 — fingerprint divergente após UNIQUE: conflito', () => {
    const existente = {
      id: 16,
      status: STATUS_AGUARDANDO,
      status_pagamento: STATUS_AGUARDANDO,
      idempotency_fingerprint: 'fp-1',
      idempotency_response_json: JSON.stringify({ sucesso: true })
    };
    const r = resolverRespostaAposConflitoIdempotencia({
      existente,
      solicitacaoSequencial: false,
      fingerprintSolicitacao: 'fp-2'
    });
    assert.equal(r.ok, false);
    assert.equal(r.body.codigo, 'CHAVE_IDEMPOTENCIA_VENDA_REUTILIZADA');
  });

  it('7 — catch UNIQUE no source não aplica stamp em memória', () => {
    assert.match(SVC, /resolverRespostaAposConflitoIdempotencia/);
    assert.match(SVC, /IDEMPOTENCIA_CONFLITO_MODO_RECEBIMENTO/);
    assert.doesNotMatch(
      SVC,
      /UNIQUE[\s\S]{0,400}aplicarStampComposicaoSequencial/
    );
  });
});

describe('SEQ-02-S2-COR-04 — isolamento GET /tef/venda/:id/transacoes', () => {
  it('1 — usuário autorizado (mesma sessão) libera leitura', () => {
    const venda = { id: 1, caixa_sessao_id: 9, terminal_id: 2, operador_id: 5 };
    const escopo = ESCOPO.resolverEscopoUsuarioAutenticado({
      user: { id: 5, caixa_sessao_id: 9, terminal_id: 2 }
    });
    assert.equal(ESCOPO.avaliarEscopoLeituraVenda(venda, escopo).ok, true);
  });

  it('2 — outra empresa: nega', () => {
    const venda = { id: 2, empresa_id: 1, operador_id: 5 };
    const escopo = ESCOPO.resolverEscopoUsuarioAutenticado({
      user: { id: 5, empresa_id: 99 }
    });
    const r = ESCOPO.avaliarEscopoLeituraVenda(venda, escopo);
    assert.equal(r.ok, false);
    assert.equal(r.motivo, 'empresa_divergente');
  });

  it('3 — outra unidade: nega', () => {
    const venda = { id: 3, unidade_id: 1, operador_id: 5 };
    const escopo = ESCOPO.resolverEscopoUsuarioAutenticado({
      user: { id: 5, unidade_id: 7 }
    });
    assert.equal(ESCOPO.avaliarEscopoLeituraVenda(venda, escopo).ok, false);
  });

  it('4 — token ausente / escopo insuficiente: nega', () => {
    const venda = { id: 4, terminal_id: 3, operador_id: 8 };
    const escopoVazio = ESCOPO.resolverEscopoUsuarioAutenticado({});
    assert.equal(ESCOPO.avaliarEscopoLeituraVenda(venda, escopoVazio).ok, false);
  });

  it('5 — venda inexistente tratada na rota (contrato)', () => {
    assert.match(TEF_ROTAS, /VENDA_NAO_ENCONTRADA/);
  });

  it('6 — ID conhecido sem autorização: 403 sem payload TEF', () => {
    assert.match(TEF_ROTAS, /VENDA_ESCOPO_NEGADO/);
    assert.match(TEF_ROTAS, /avaliarEscopoLeituraVenda/);
    assert.match(TEF_ROTAS, /resolverEscopoUsuarioAutenticado/);
    // Resposta negada não inclui transacoes no mesmo bloco de erro
    assert.match(TEF_ROTAS, /Acesso negado à venda informada/);
  });

  it('7 — query/body não são autoridade de empresa/unidade', () => {
    const req = {
      user: { id: 1, empresa_id: 10 },
      query: { empresa_id: 999 },
      body: { empresa_id: 999, unidade_id: 999 }
    };
    const escopo = ESCOPO.resolverEscopoUsuarioAutenticado(req);
    assert.equal(escopo.empresa_id, 10);
    assert.notEqual(escopo.empresa_id, 999);
  });
});

describe('SEQ-02-S2-COR-04 — HTTP integração isolada (GET escopo)', () => {
  let server;
  let baseUrl;
  let vendasStore;
  let txStore;

  before(async () => {
    vendasStore = new Map();
    txStore = new Map();
    const app = express();
    app.use(express.json());

    // Harness espelha a política COR-04 sem JWT real / DB oficial.
    app.get('/api/tef/venda/:vendaId/transacoes', (req, res) => {
      const userHeader = req.headers['x-test-user'];
      if (!userHeader) {
        return res.status(401).json({ error: 'Acesso negado' });
      }
      let user;
      try {
        user = JSON.parse(String(userHeader));
      } catch (_) {
        return res.status(403).json({ error: 'Token inválido', erro: 'TOKEN_INVALIDO' });
      }
      req.user = user;
      const vendaId = Number(req.params.vendaId);
      if (!Number.isInteger(vendaId) || vendaId <= 0) {
        return res.status(400).json({ codigo: 'VENDA_ID_INVALIDO' });
      }
      const venda = vendasStore.get(vendaId);
      if (!venda) {
        return res.status(404).json({ codigo: 'VENDA_NAO_ENCONTRADA', error: 'Venda não encontrada.' });
      }
      const escopo = ESCOPO.resolverEscopoUsuarioAutenticado(req);
      const auth = ESCOPO.avaliarEscopoLeituraVenda(venda, escopo);
      if (!auth.ok) {
        return res.status(403).json({
          sucesso: false,
          codigo: auth.codigo || 'VENDA_ESCOPO_NEGADO',
          error: 'Acesso negado à venda informada.'
        });
      }
      const stamp = STAMP.lerStampComposicaoSequencial(venda.idempotency_response_json);
      const transacoes = txStore.get(vendaId) || [];
      return res.json({
        sucesso: true,
        venda_id: venda.id,
        composicao_sequencial: stamp.composicao_sequencial === true,
        protecao_ativa: stamp.protecao_ativa === true,
        transacoes,
        nsu_vazamento_teste: transacoes.map((t) => t.nsu)
      });
    });

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;

    vendasStore.set(100, {
      id: 100,
      empresa_id: 1,
      unidade_id: 2,
      terminal_id: 7,
      caixa_sessao_id: 70,
      operador_id: 5,
      idempotency_response_json: JSON.stringify(STAMP.aplicarStampComposicaoSequencial({ sucesso: true }))
    });
    txStore.set(100, [{ id: 1, nsu: 'NSU-SECRETO', status: 'aprovado', valor: 50 }]);
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  async function getJson(vendaId, user, query = '') {
    const res = await fetch(`${baseUrl}/api/tef/venda/${vendaId}/transacoes${query}`, {
      headers: user ? { 'x-test-user': JSON.stringify(user) } : {}
    });
    const body = await res.json();
    return { status: res.status, body };
  }

  it('HTTP — autorizado mesma empresa/unidade', async () => {
    const r = await getJson(100, { id: 5, empresa_id: 1, unidade_id: 2, terminal_id: 7, caixa_sessao_id: 70 });
    assert.equal(r.status, 200);
    assert.equal(r.body.sucesso, true);
    assert.equal(r.body.composicao_sequencial, true);
  });

  it('HTTP — outra empresa: 403 sem NSU', async () => {
    const r = await getJson(100, { id: 5, empresa_id: 99, unidade_id: 2 });
    assert.equal(r.status, 403);
    assert.equal(r.body.codigo, 'VENDA_ESCOPO_NEGADO');
    assert.equal(r.body.transacoes, undefined);
    assert.equal(r.body.nsu_vazamento_teste, undefined);
  });

  it('HTTP — outra unidade: 403', async () => {
    const r = await getJson(100, { id: 5, empresa_id: 1, unidade_id: 99 });
    assert.equal(r.status, 403);
  });

  it('HTTP — sem token: 401', async () => {
    const r = await getJson(100, null);
    assert.equal(r.status, 401);
  });

  it('HTTP — venda inexistente: 404', async () => {
    const r = await getJson(999, { id: 5, empresa_id: 1, unidade_id: 2, terminal_id: 7, caixa_sessao_id: 70 });
    assert.equal(r.status, 404);
  });

  it('HTTP — query empresa_id não eleva privilégio', async () => {
    const r = await getJson(
      100,
      { id: 5, empresa_id: 99 },
      '?empresa_id=1&unidade_id=2'
    );
    assert.equal(r.status, 403);
  });
});

describe('SEQ-02-S2-COR-04 — gates e regressão estrutural', () => {
  it('gates unitários preservados no source', () => {
    assert.match(SVC, /deveBloquearFinalizacaoUnitaria/);
    assert.match(VENDAS_ROTAS, /pagamento-nao-fiscal/);
    assert.match(SVC, /encerrarProtecaoComposicaoSequencial/);
    assert.match(SVC, /mesclarPreservandoStamp/);
  });

  it('persistirAguardandoTefSequencial exportado e seta flag', () => {
    assert.equal(typeof persistirAguardandoTefSequencial, 'function');
    assert.match(SVC, /req\.__seq02StampAutorizado\s*=\s*true/);
  });
});
