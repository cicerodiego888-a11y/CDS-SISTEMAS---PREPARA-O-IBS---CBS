'use strict';

const assert = require('node:assert/strict');
const { test, describe } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

const pix07 = require('../../backend/services/tef/destaxa/destaxaPix07RecuperacaoVenda');
const { OPERACOES_REAIS_PERMITIDAS } = require('../../backend/services/tef/destaxa/destaxaConstantes');

const ALVO = pix07.ALVO;

function ledgerOk(overrides = {}) {
  const agora = Date.now();
  const base = {
    versao: 1,
    atualizadoEm: new Date().toISOString(),
    sessao: {
      id: ALVO.sessaoId,
      status: 'ATIVA',
      expiraEm: new Date(agora + 60 * 60 * 1000).toISOString(),
      expiraEmMs: agora + 60 * 60 * 1000,
      slots: {
        'TEF27-PIX': {
          slotId: 'TEF27-PIX',
          estado: 'PRONTO_PAGAMENTO',
          vendaId: ALVO.vendaId,
          fases: {
            PAGAMENTO: {
              permitId: ALVO.permitId,
              status: 'ISSUED',
              operacao: 'PIX',
              valorCentavos: 100,
              consumidoEm: null
            }
          }
        }
      }
    },
    eventos: [],
    goEstReal: null
  };
  return {
    ...base,
    ...overrides,
    sessao: overrides.sessao
      ? { ...base.sessao, ...overrides.sessao }
      : base.sessao
  };
}

function vendaOk(overrides = {}) {
  return {
    id: ALVO.vendaId,
    codigo: ALVO.codigo,
    total: 1,
    status: 'aberta',
    status_pagamento: 'pendente',
    status_venda: 'ABERTA',
    forma_pagamento: 'pix_tef',
    cancelada: 0,
    tef_transacao_id: null,
    valor_fiscal: 1,
    valor_nao_fiscal: 0,
    observacao: null,
    ...overrides
  };
}

function depsHarness(opts = {}) {
  const ledger = opts.ledger || ledgerOk();
  const venda = opts.venda || vendaOk();
  let itens = opts.itens != null ? opts.itens.slice() : [];
  const runs = [];
  const financeiro = [];

  return {
    deps: {
      inspecionarGate: () => ({ habilitado: opts.gateOn === true }),
      lerLedger: () => {
        if (opts.ledgerError) throw new Error(opts.ledgerError);
        return JSON.parse(JSON.stringify(ledger));
      },
      getAsync: async (sql) => {
        if (/FROM vendas WHERE id/i.test(sql)) {
          return { ...venda, status: itens.length ? (venda.status === 'aberta' ? 'aguardando_pagamento' : venda.status) : venda.status };
        }
        if (/FROM produtos WHERE id/i.test(sql)) {
          return opts.produto || {
            id: 230,
            nome: 'PROD HOMOLOG PIX',
            codigo_barras: '789',
            preco_venda: 1,
            item_fiscal: 1
          };
        }
        return null;
      },
      allAsync: async (sql) => {
        if (/FROM vendas_itens/i.test(sql) || /JOIN produtos/i.test(sql)) {
          return itens.map((it) => ({
            ...it,
            produto_nome: it.produto_nome || 'PROD HOMOLOG PIX',
            codigo_barras: it.codigo_barras || '789'
          }));
        }
        return [];
      },
      runAsync: async (sql, params) => {
        runs.push({ sql, params });
        if (/INSERT INTO vendas_itens/i.test(sql)) {
          itens.push({
            id: itens.length + 1,
            produto_id: params[1],
            quantidade: 1,
            preco_unitario: 1,
            subtotal: 1,
            item_fiscal: 1
          });
          return { changes: 1, lastID: itens.length };
        }
        if (/UPDATE vendas/i.test(sql)) {
          venda.status = 'aguardando_pagamento';
          venda.status_pagamento = 'aguardando_pagamento';
          venda.forma_pagamento = 'pix_tef';
          return { changes: 1 };
        }
        if (/TX_|tef_transacoes|consumir|permit/i.test(sql)) {
          financeiro.push(sql);
        }
        return { changes: 0 };
      }
    },
    runs,
    financeiro,
    getItens: () => itens.slice(),
    getVenda: () => ({ ...venda })
  };
}

describe('DESTAXA-PIX-07 recuperação venda 14', () => {
  test('recupera venda 14 com identidade correta sem TX/financeiro', async () => {
    const h = depsHarness();
    const out = await pix07.recuperarVenda14PixHomologacao({
      venda_id: ALVO.vendaId,
      codigo: ALVO.codigo,
      confirmacao_manual_operador: true
    }, h.deps);
    assert.equal(out.ok, true);
    assert.equal(out.venda.id, ALVO.vendaId);
    assert.equal(out.venda.codigo, ALVO.codigo);
    assert.equal(out.venda_nova_criada, false);
    assert.equal(out.dll_chamada, false);
    assert.equal(out.tx_start, false);
    assert.equal(out.permit_consumido, false);
    assert.equal(out.cobranca_iniciada, false);
    assert.equal(out.tef28.permit.permitId, ALVO.permitId);
    assert.equal(out.tef28.slot.slotId, 'TEF27-PIX');
    assert.equal(h.financeiro.length, 0);
    assert.ok(out.itens.length >= 1);
    assert.equal(Number(out.itens[0].subtotal), 1);
  });

  test('preserva itens e valores existentes', async () => {
    const h = depsHarness({
      itens: [{
        id: 99,
        produto_id: 230,
        quantidade: 1,
        preco_unitario: 1,
        subtotal: 1,
        item_fiscal: 1,
        produto_nome: 'EXISTENTE'
      }],
      venda: vendaOk({ status: 'aguardando_pagamento', status_pagamento: 'aguardando_pagamento' })
    });
    const out = await pix07.recuperarVenda14PixHomologacao({
      venda_id: ALVO.vendaId,
      confirmacao_manual_operador: true
    }, h.deps);
    assert.equal(out.ok, true);
    assert.equal(out.preparo.itemGarantido, false);
    assert.equal(out.itens.length, 1);
    assert.equal(out.itens[0].id, 99);
    assert.equal(out.itens[0].nome, 'EXISTENTE');
    assert.equal(h.runs.filter((r) => /INSERT INTO vendas_itens/i.test(r.sql)).length, 0);
  });

  test('reabertura repetida não duplica itens', async () => {
    const h = depsHarness({ itens: [] });
    const a = await pix07.recuperarVenda14PixHomologacao({
      venda_id: ALVO.vendaId,
      confirmacao_manual_operador: true
    }, h.deps);
    const b = await pix07.recuperarVenda14PixHomologacao({
      venda_id: ALVO.vendaId,
      confirmacao_manual_operador: true
    }, h.deps);
    assert.equal(a.ok, true);
    assert.equal(b.ok, true);
    assert.equal(h.getItens().length, 1);
    assert.equal(h.runs.filter((r) => /INSERT INTO vendas_itens/i.test(r.sql)).length, 1);
  });

  test('bloqueia venda 15 ou qualquer outra', async () => {
    const out = await pix07.recuperarVenda14PixHomologacao({
      venda_id: 15,
      confirmacao_manual_operador: true
    }, depsHarness().deps);
    assert.equal(out.ok, false);
    assert.equal(out.codigo, 'PIX07_VENDA_NAO_PERMITIDA');
  });

  test('bloqueia identificador divergente', async () => {
    const out = await pix07.recuperarVenda14PixHomologacao({
      venda_id: ALVO.vendaId,
      codigo: 'VND-OUTRA',
      confirmacao_manual_operador: true
    }, depsHarness().deps);
    assert.equal(out.ok, false);
    assert.equal(out.codigo, 'PIX07_CODIGO_DIVERGENTE');
  });

  test('bloqueia valor diferente de R$ 1,00', async () => {
    const out = await pix07.recuperarVenda14PixHomologacao({
      venda_id: ALVO.vendaId,
      valor_centavos: 200,
      confirmacao_manual_operador: true
    }, depsHarness().deps);
    assert.equal(out.ok, false);
    assert.equal(out.codigo, 'PIX07_VALOR_NAO_PERMITIDO');
  });

  test('bloqueia permit ausente/consumido/revogado/expirado', async () => {
    const casos = [
      {
        nome: 'ausente',
        ledger: ledgerOk({
          sessao: {
            slots: {
              'TEF27-PIX': {
                slotId: 'TEF27-PIX',
                estado: 'PRONTO_PAGAMENTO',
                vendaId: ALVO.vendaId,
                fases: {}
              }
            }
          }
        }),
        codigo: 'PIX07_PERMIT_AUSENTE'
      },
      {
        nome: 'consumido',
        ledger: ledgerOk({
          sessao: {
            slots: {
              'TEF27-PIX': {
                slotId: 'TEF27-PIX',
                estado: 'PRONTO_PAGAMENTO',
                vendaId: ALVO.vendaId,
                fases: {
                  PAGAMENTO: {
                    permitId: ALVO.permitId,
                    status: 'ISSUED',
                    operacao: 'PIX',
                    valorCentavos: 100,
                    consumidoEm: '2026-12-08T12:00:00.000Z'
                  }
                }
              }
            }
          }
        }),
        codigo: 'PIX07_PERMIT_CONSUMIDO'
      },
      {
        nome: 'revogado',
        ledger: ledgerOk({
          sessao: {
            slots: {
              'TEF27-PIX': {
                slotId: 'TEF27-PIX',
                estado: 'PRONTO_PAGAMENTO',
                vendaId: ALVO.vendaId,
                fases: {
                  PAGAMENTO: {
                    permitId: ALVO.permitId,
                    status: 'REVOKED',
                    operacao: 'PIX',
                    valorCentavos: 100,
                    consumidoEm: null
                  }
                }
              }
            }
          }
        }),
        codigo: 'PIX07_PERMIT_NAO_ISSUED'
      }
    ];
    for (const caso of casos) {
      const out = await pix07.recuperarVenda14PixHomologacao({
        venda_id: ALVO.vendaId,
        confirmacao_manual_operador: true
      }, depsHarness({ ledger: caso.ledger }).deps);
      assert.equal(out.ok, false, caso.nome);
      assert.equal(out.codigo, caso.codigo, caso.nome);
    }
  });

  test('bloqueia sessão expirada', async () => {
    const base = ledgerOk();
    const out = await pix07.recuperarVenda14PixHomologacao({
      venda_id: ALVO.vendaId,
      confirmacao_manual_operador: true
    }, depsHarness({
      ledger: ledgerOk({
        sessao: {
          ...base.sessao,
          expiraEm: '2020-01-01T00:00:00.000Z',
          expiraEmMs: Date.now() - 1000
        }
      })
    }).deps);
    assert.equal(out.ok, false);
    assert.equal(out.codigo, 'PIX07_SESSAO_EXPIRADA');
  });

  test('bloqueia slot diferente de TEF27-PIX', async () => {
    const out = await pix07.recuperarVenda14PixHomologacao({
      venda_id: ALVO.vendaId,
      slot_id: 'TEF27-DEBITO',
      confirmacao_manual_operador: true
    }, depsHarness().deps);
    assert.equal(out.ok, false);
    assert.equal(out.codigo, 'PIX07_SLOT_NAO_PERMITIDO');
  });

  test('gate ON ou allowlist alterada bloqueiam', async () => {
    const outGate = await pix07.recuperarVenda14PixHomologacao({
      venda_id: ALVO.vendaId,
      confirmacao_manual_operador: true
    }, depsHarness({ gateOn: true }).deps);
    assert.equal(outGate.ok, false);
    assert.equal(outGate.codigo, 'PIX07_GATE_GLOBAL_ON');
    assert.deepEqual(OPERACOES_REAIS_PERMITIDAS, ['CRT']);
  });

  test('rota e frontend restritos ao alvo PIX-07 sem TX', () => {
    const rota = fs.readFileSync(path.join(__dirname, '../../backend/rotas/tef.js'), 'utf8');
    assert.match(rota, /pix07\/recuperar-venda-14/);
    assert.match(rota, /recuperarVenda14PixHomologacao/);
    assert.doesNotMatch(
      rota.slice(
        rota.indexOf('pix07/recuperar-venda-14'),
        rota.indexOf('pix07/recuperar-venda-14') + 1200
      ),
      /TX_START|TX_CONTINUE|TX_FINALIZE/
    );

    const front = fs.readFileSync(
      path.join(__dirname, '../../frontend/pdv/js/pdvPix07RecuperacaoVenda.js'),
      'utf8'
    );
    assert.match(front, new RegExp(ALVO.codigo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(front, new RegExp(`vendaId:\\s*${ALVO.vendaId}`));
    assert.doesNotMatch(front, /\$\{apiUrl\(\)\}\/tef\/pagar|fetch\([^\)]*\/tef\/pagar/);
    assert.doesNotMatch(front, /DESTAXA_REAL_TRANSACTION_ENABLED\s*=\s*['"]?1/);
    assert.match(front, /recuperar-venda-14/);

    const pdv = fs.readFileSync(path.join(__dirname, '../../frontend/pdv/js/pdv.js'), 'utf8');
    assert.match(pdv, /__pdvPix07Recuperacao/);
    assert.match(pdv, new RegExp(`reutilizando venda ${ALVO.vendaId} existente`));
    const marcador = `String(pix07.codigo) === '${ALVO.codigo}'`;
    const idx = pdv.indexOf(marcador);
    assert.ok(idx >= 0, 'gate PIX-07 ausente no pdv.js');
    const trecho = pdv.slice(idx - 250, idx + 350);
    assert.match(trecho, /formaPagamentoNormalizada === 'pix_tef'/);
    assert.match(trecho, new RegExp(`Number\\(pix07\\.vendaId\\) === ${ALVO.vendaId}`));
  });

  test('regressão: débito/crédito e allowlist CRT intactos', () => {
    const constantes = fs.readFileSync(
      path.join(__dirname, '../../backend/services/tef/destaxa/destaxaConstantes.js'),
      'utf8'
    );
    assert.match(constantes, /OPERACOES_REAIS_PERMITIDAS = Object\.freeze\(\['CRT'\]\)/);
    assert.deepEqual(OPERACOES_REAIS_PERMITIDAS, ['CRT']);

    const homolog = fs.readFileSync(
      path.join(__dirname, '../../frontend/pdv/js/pdvTef28Homologacao.js'),
      'utf8'
    );
    assert.match(homolog, /TEF27-DEBITO/);
    assert.match(homolog, /TEF27-CREDITO/);
    assert.match(homolog, /pedirLiberacaoGateHomologacao/);
    assert.match(homolog, /pedirConfirmacaoOperador/);
  });
});
