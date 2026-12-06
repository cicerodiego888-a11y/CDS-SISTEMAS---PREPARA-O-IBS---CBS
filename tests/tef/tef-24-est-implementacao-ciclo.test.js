'use strict';

/**
 * TEF24-EST-IMPLEMENTAÇÃO — ciclo EST mockado (Biblioteca Destaxa pp.10–19 / 24–25).
 * Sem DLL real, sem alterar TEF-14/venda 86, sem habilitar flag comercial.
 */

const assert = require('assert');

const {
  CONTRATO_EST_DESTAXA,
  ESTADOS_PERSISTENTES_EST,
  avaliarPrazoMesmoDia,
  criteriosStatus,
  validarEstPedido
} = require('../../backend/services/tef/destaxa/destaxaEstContrato');

const {
  CONTRATO_CANCELAMENTO_DESTAXA
} = require('../../backend/services/tef/destaxa/destaxaCancelamentoPolitica');

const {
  CICLO_EST_ERROS,
  executarCicloEst,
  mensagemIntermediariaNaoConclui
} = require('../../backend/services/tef/destaxa/destaxaEstCicloOrquestracao');

const {
  ESTADOS_FINANCEIROS_CDS,
  classificarEstadoFinanceiroTef
} = require('../../backend/services/vendas/VendaTefIntegridadeCancelamento');

function hojeYmd(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function hojeDdMmYy(d = new Date()) {
  const y = String(d.getFullYear()).slice(-2);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${day}/${m}/${y}`;
}

function ontemYmd(d = new Date()) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1);
  return hojeYmd(x);
}

/**
 * Driver scriptado: fila de respostas {codigo, saida} para inicia/continua/finaliza.
 */
function criarDriverScript(script) {
  const fila = [...script.iniciaContinua];
  let finalizaResp = script.finaliza;
  return {
    async iniciaTransacaoDestaxa() {
      const step = fila.shift();
      if (!step) throw new Error('script inicia/continua esgotado');
      return step;
    },
    async continuaTransacaoDestaxa() {
      const step = fila.shift();
      if (!step) throw new Error('script continua esgotado');
      return step;
    },
    async finalizaTransacaoDestaxa() {
      if (finalizaResp == null) throw new Error('script finaliza ausente');
      const r = finalizaResp;
      finalizaResp = null;
      return r;
    }
  };
}

let ok = 0;
let falhas = 0;

function test(nome, fn) {
  return Promise.resolve()
    .then(() => fn())
    .then(() => {
      ok += 1;
      console.log(`  OK  ${nome}`);
    })
    .catch((err) => {
      falhas += 1;
      console.error(`  FAIL  ${nome}`);
      console.error(`        ${err && err.stack ? err.stack : err}`);
    });
}

async function main() {
  console.log('\n=== TEF24-EST-IMPLEMENTAÇÃO — Ciclo EST mockado ===\n');

  await test('flag comercial permanece desabilitada', () => {
    assert.strictEqual(CONTRATO_CANCELAMENTO_DESTAXA.estornoComercialHabilitadoNoCds, false);
    assert.strictEqual(CONTRATO_EST_DESTAXA.execucaoHabilitadaNoCds, false);
  });

  await test('sem permitirSimulacao: recusa execução real', async () => {
    const r = await executarCicloEst({
      transacao_data: hojeYmd(),
      transacao_nsu: '2904',
      transacao_valor: '1.00'
    }, { driver: criarDriverScript({ iniciaContinua: [{ codigo: '00', saida: '' }], finaliza: { codigo: '00' } }) });
    assert.strictEqual(r.codigo, CICLO_EST_ERROS.EXECUCAO_DESABILITADA);
    assert.strictEqual(r.cancelConfirmed, false);
  });

  await test('1) EST com data, NSU e valor previamente informados → confirma', async () => {
    const driver = criarDriverScript({
      iniciaContinua: [
        { codigo: '99', saida: 'mensagem=Confirma o cancelamento desta transacao ?...;opcao=Sim;Nao;tipo=X' },
        { codigo: '99', saida: 'mensagem=Solicitando autorizacao, aguarde...;timeout=120' },
        { codigo: '99', saida: 'mensagem=O cancelamento do PIX foi concluido e o pagamento foi devolvido.;timeout=120' },
        {
          codigo: '00',
          saida: 'transacao_nsu=EST9001;transacao_comprovante_1via=VIA1;transacao_comprovante_2via=VIA2'
        }
      ],
      finaliza: { codigo: '00', saida: '' }
    });

    const r = await executarCicloEst({
      transacao_data: hojeYmd(),
      transacao_nsu: '079321',
      transacao_valor: '10.00',
      venda_id: 100,
      tef_transacao_id: 50
    }, {
      permitirSimulacao: true,
      driver,
      respostasInterativas: { confirmacao: 'Sim' },
      tefOriginal: { id: 50, venda_id: 100, nsu: '079321', autorizacao: 'ABC', valor: 10 }
    });

    assert.strictEqual(r.cancelConfirmed, true);
    assert.strictEqual(r.estado, ESTADOS_PERSISTENTES_EST.CONFIRMADO);
    assert.strictEqual(r.dadosCancelamento.recebidosAposCodigo00, true);
    assert.strictEqual(r.vinculo.nsu_original, '079321');
    assert.ok(r.passos.some((p) => p.api === 'finalizaTransacaoDestaxa' && p.codigo === '00'));
  });

  await test('2) EST com coleta interativa (menu)', async () => {
    const driver = criarDriverScript({
      iniciaContinua: [
        { codigo: '99', saida: 'mensagem=Data Transacao Original;mascara=dd/MM/yy;chave=transacao_data;tipo=D;timeout=120' },
        { codigo: '99', saida: 'mensagem=Numero do Documento;chave=transacao_nsu;tipo=N;timeout=120' },
        { codigo: '99', saida: 'mensagem=Valor da Transacao;mascara=.##;chave=transacao_valor;tipo=N;timeout=120' },
        { codigo: '99', saida: 'mensagem=Confirma o cancelamento desta transacao ?...;opcao=Sim;Nao;tipo=X' },
        { codigo: '99', saida: 'mensagem=CANCELAMENTO OK;timeout=120' },
        { codigo: '00', saida: 'transacao_nsu=EST770;transacao_comprovante_1via=C1' }
      ],
      finaliza: { codigo: '00' }
    });

    const r = await executarCicloEst({}, {
      permitirSimulacao: true,
      driver,
      fluxoColetaInterativa: true,
      respostasInterativas: {
        transacao_data: hojeDdMmYy(),
        transacao_nsu: '054312',
        transacao_valor: '10.00',
        confirmacao: 'Sim'
      }
    });

    assert.strictEqual(r.cancelConfirmed, true);
    assert.ok(r.acoes.some((a) => a.mensagemIntermediariaNaoConclui === true));
  });

  await test('3) vários 99 até 00', async () => {
    const driver = criarDriverScript({
      iniciaContinua: [
        { codigo: '99', saida: 'mensagem=aguarde 1' },
        { codigo: '99', saida: 'mensagem=aguarde 2' },
        { codigo: '99', saida: 'mensagem=aguarde 3' },
        { codigo: '00', saida: 'transacao_nsu=X1' }
      ],
      finaliza: { codigo: '00' }
    });
    const r = await executarCicloEst({
      transacao_data: hojeYmd(),
      transacao_nsu: '1',
      transacao_valor: '1.00'
    }, { permitirSimulacao: true, driver });
    assert.strictEqual(r.cancelConfirmed, true);
    assert.ok(r.passos.filter((p) => p.api === 'continuaTransacaoDestaxa').length >= 3);
  });

  await test('4) CANCELAMENTO OK com 99 não conclui', async () => {
    assert.strictEqual(
      mensagemIntermediariaNaoConclui('mensagem=CANCELAMENTO OK;timeout=120'),
      true
    );
    const driver = criarDriverScript({
      iniciaContinua: [
        { codigo: '99', saida: 'mensagem=CANCELAMENTO OK;timeout=120' },
        { codigo: '00', saida: 'transacao_nsu=Z9' }
      ],
      finaliza: { codigo: '00' }
    });
    const r = await executarCicloEst({
      transacao_data: hojeYmd(),
      transacao_nsu: '1',
      transacao_valor: '1.00'
    }, { permitirSimulacao: true, driver });
    const passoOk99 = r.passos.find((p) => /CANCELAMENTO OK/i.test(p.saida || ''));
    assert.ok(passoOk99);
    assert.strictEqual(passoOk99.codigo, '99');
    assert.strictEqual(r.cancelConfirmed, true); // só após 00+finaliza
    assert.ok(r.acoes[0].mensagemIntermediariaNaoConclui);
    assert.strictEqual(r.acoes[0].cancelConfirmed, false);
  });

  await test('5) 00 + finaliza 00 confirma', async () => {
    const driver = criarDriverScript({
      iniciaContinua: [{ codigo: '00', saida: 'transacao_nsu=OK1;transacao_comprovante_1via=A' }],
      finaliza: { codigo: '00' }
    });
    const r = await executarCicloEst({
      transacao_data: hojeYmd(),
      transacao_nsu: '2904',
      transacao_valor: '1.00'
    }, { permitirSimulacao: true, driver });
    assert.strictEqual(r.estado, ESTADOS_PERSISTENTES_EST.CONFIRMADO);
    assert.strictEqual(r.financialState, 'CANCELLED');
  });

  await test('6) falha na finalização não confirma', async () => {
    const driver = criarDriverScript({
      iniciaContinua: [{ codigo: '00', saida: 'transacao_nsu=OK2' }],
      finaliza: { codigo: '08', saida: '' }
    });
    const r = await executarCicloEst({
      transacao_data: hojeYmd(),
      transacao_nsu: '2904',
      transacao_valor: '1.00'
    }, { permitirSimulacao: true, driver });
    assert.strictEqual(r.cancelConfirmed, false);
    assert.strictEqual(r.codigo, CICLO_EST_ERROS.FINALIZA_FALHOU);
    assert.strictEqual(r.estado, ESTADOS_PERSISTENTES_EST.SOLICITADO);
    assert.strictEqual(r.retryFinanceiroProibido, true);
  });

  await test('7) timeout → desconhecido e bloqueia repetição automática', async () => {
    const driver = criarDriverScript({
      iniciaContinua: [{ codigo: '08', saida: 'mensagem=timeout' }],
      finaliza: { codigo: '00' }
    });
    const r = await executarCicloEst({
      transacao_data: hojeYmd(),
      transacao_nsu: '2904',
      transacao_valor: '1.00'
    }, { permitirSimulacao: true, driver });
    assert.strictEqual(r.cancelConfirmed, false);
    assert.strictEqual(r.estado, ESTADOS_PERSISTENTES_EST.DESCONHECIDO);
    assert.strictEqual(r.retryFinanceiroProibido, true);

    const bloqueioRetry = await executarCicloEst({
      transacao_data: hojeYmd(),
      transacao_nsu: '2904',
      transacao_valor: '1.00'
    }, {
      permitirSimulacao: true,
      driver: criarDriverScript({
        iniciaContinua: [{ codigo: '00', saida: 'transacao_nsu=X' }],
        finaliza: { codigo: '00' }
      }),
      estornoAnteriorNaoResolvido: true
    });
    assert.strictEqual(bloqueioRetry.codigo, CICLO_EST_ERROS.EST_ANTERIOR_NAO_RESOLVIDO);
  });

  await test('8) data fora do mesmo dia bloqueada antes de iniciar', async () => {
    const driver = criarDriverScript({
      iniciaContinua: [{ codigo: '00', saida: '' }],
      finaliza: { codigo: '00' }
    });
    const r = await executarCicloEst({
      transacao_data: ontemYmd(),
      transacao_nsu: '2904',
      transacao_valor: '1.00'
    }, { permitirSimulacao: true, driver });
    assert.strictEqual(r.codigo, CICLO_EST_ERROS.PRAZO_FORA_DO_DIA);
    assert.strictEqual(r.cancelConfirmed, false);
    assert.deepStrictEqual(r.passos, []);
    assert.strictEqual(avaliarPrazoMesmoDia(ontemYmd()).ok, false);
    assert.strictEqual(avaliarPrazoMesmoDia(hojeYmd()).ok, true);
  });

  await test('9) A0 e A1 impedem início de nova operação financeira', async () => {
    const a0 = await executarCicloEst({
      transacao_data: hojeYmd(),
      transacao_nsu: '1',
      transacao_valor: '1.00'
    }, {
      permitirSimulacao: true,
      codigoPreInit: 'A0',
      driver: criarDriverScript({ iniciaContinua: [{ codigo: '00' }], finaliza: { codigo: '00' } })
    });
    assert.strictEqual(a0.codigo, CICLO_EST_ERROS.A0_A1_BLOQUEADO);

    const a1 = await executarCicloEst({
      transacao_data: hojeYmd(),
      transacao_nsu: '1',
      transacao_valor: '1.00'
    }, { permitirSimulacao: true, bloqueioA0A1: true, driver: {} });
    assert.strictEqual(a1.codigo, CICLO_EST_ERROS.A0_A1_BLOQUEADO);
  });

  await test('H-EST critérios técnicos atualizados; H-EST-06 pendente', () => {
    const status = criteriosStatus();
    const byId = Object.fromEntries(status.map((c) => [c.id, c]));
    assert.strictEqual(byId['H-EST-01'].satisfeitoContratoTecnico, true);
    assert.strictEqual(byId['H-EST-02'].satisfeitoContratoTecnico, true);
    assert.strictEqual(byId['H-EST-03'].satisfeitoContratoTecnico, true);
    assert.strictEqual(byId['H-EST-04'].satisfeitoContratoTecnico, true);
    assert.strictEqual(byId['H-EST-07'].satisfeitoContratoTecnico, true);
    assert.strictEqual(byId['H-EST-06'].satisfeitoContratoTecnico, false);
  });

  await test('regressão TEF-23: TEF aprovada sem estorno', () => {
    const c = classificarEstadoFinanceiroTef({ id: 14, status: 'aprovado', nsu: '2904', autorizacao: '211139' });
    assert.strictEqual(c.estado, ESTADOS_FINANCEIROS_CDS.TEF_APROVADA_SEM_ESTORNO);
    assert.strictEqual(c.permiteCancelamentoComercialSimples, false);
  });

  await test('validação payload oficial do dia', () => {
    const r = validarEstPedido({
      transacao_data: hojeYmd(),
      transacao_nsu: '2904',
      transacao_valor: 1
    });
    assert.strictEqual(r.valido, true);
    assert.strictEqual(r.execucaoPermitida, false);
  });

  console.log(`\n${ok} ok, ${falhas} falha(s)`);
  console.log('======================================');
  if (falhas > 0) process.exit(1);
}

main();
