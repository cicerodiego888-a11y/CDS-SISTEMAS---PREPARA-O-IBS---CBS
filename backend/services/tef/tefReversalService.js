const { obterAdapterDaTransacao } = require('./tefAdapterCiclo');
const repository = require('./tefRepository');
const tefEvents = require('./tefEvents');
const tefContrato = require('./tefContrato');
const { criarTefExternalOperationGuard } = require('./tefExternalOperationGuard');

const tefExternalOperationGuard = criarTefExternalOperationGuard(repository);

async function executarReversaoAutomatica(transacaoId, motivo = 'Reversão automática por falha na venda') {
  let operacao = null;
  let resultadoPersistido = false;
  try {
    const db = require('../../database');

    const transacao = await new Promise((resolve, reject) => {
      db.get(`
        SELECT *
        FROM tef_transacoes
        WHERE id = ?
      `, [transacaoId], (err, row) => {
        if (err) return reject(err);
        resolve(row);
      });
    });

    if (!transacao) {
      throw new Error('Transação TEF não encontrada para reversão.');
    }

    if (transacao.status !== 'aprovado') {
      throw new Error(`Transação não pode ser revertida. Status atual: ${transacao.status}`);
    }

    const ciclo = await obterAdapterDaTransacao(transacao);
    const adapter = ciclo.adapter;
    try {
      operacao = await tefExternalOperationGuard.iniciar(transacaoId, 'cancelamento', {
        statusEsperado: 'aprovado',
        evento: {
          tipo: 'REVERSAO_INICIO',
          mensagem: 'Reversão reservada antes da chamada ao provedor'
        },
        detalhes: {
          motivo: String(motivo || ''),
          provedor: String(ciclo.provedor || adapter.nome || '')
        }
      });
    } catch (guardError) {
      if ([
        'TEF_EXTERNAL_OPERATION_PENDING',
        'TEF_EXTERNAL_OPERATION_LEGACY_PENDING'
      ].includes(guardError.code)) {
        return {
          sucesso: false,
          cancelConfirmed: false,
          financialState: 'UNKNOWN',
          retryAllowed: false,
          codigo: guardError.code,
          transacao_id: transacaoId,
          status: transacao.status,
          mensagem: guardError.message
        };
      }
      throw guardError;
    }

    tefEvents.emitirEstado('PROCESSANDO', {
      acao: 'reversao',
      transacao_id: transacaoId
    });

    // MRT-13 — estorno/reversão no provedor original da transação
    const resultado = await adapter.cancelarPagamento({
      transacao_id: transacaoId,
      nsu: operacao.transaction.nsu,
      autorizacao: operacao.transaction.autorizacao,
      motivo
    });

    const confirmado = tefContrato.cancelamentoConfirmado(resultado);

    // TEF-17: sem confirmação financeira, não marca cancelado / reversao_executada.
    if (!confirmado) {
      await tefExternalOperationGuard.transicionar(
        transacaoId,
        'cancelamento',
        operacao.operationId,
        {
          state: 'UNKNOWN',
          dados: {
            financialState: resultado?.financialState || 'UNKNOWN',
            codigo: resultado?.codigo || null
          },
          evento: {
            tipo: 'REVERSAO_NAO_CONFIRMADA',
            mensagem: `Reversão não confirmada pelo provedor: ${resultado?.mensagem || motivo}`,
            payload: {
              resultado,
              statusAnterior: transacao.status,
              financialState: resultado?.financialState || 'UNKNOWN'
            }
          }
        }
      );
      resultadoPersistido = true;

      tefEvents.emitirEstado('ERRO_COMUNICACAO', {
        transacao_id: transacaoId,
        erro: resultado?.mensagem || 'Cancelamento TEF não confirmado',
        cancelOutcome: resultado?.cancelOutcome || null
      });

      return {
        sucesso: false,
        cancelConfirmed: false,
        financialState: resultado?.financialState || 'UNKNOWN',
        transacao_id: transacaoId,
        status: transacao.status,
        resultado,
        mensagem: resultado?.mensagem || 'Reversão TEF não confirmada pelo provedor — estado financeiro inalterado'
      };
    }

    await tefExternalOperationGuard.transicionar(
      transacaoId,
      'cancelamento',
      operacao.operationId,
      {
        state: 'CONFIRMED',
        status: tefContrato.STATUS.CANCELADO,
        payloadPatch: {
          cancelamento: resultado,
          financialState: 'CANCELLED'
        },
        campos: {
          reversao_executada: 1,
          reversao_motivo: motivo,
          reversao_data: new Date().toISOString()
        },
        dados: { financialState: 'CANCELLED' },
        evento: {
          tipo: 'REVERSAO_SUCESSO',
          mensagem: `Reversão automática executada: ${motivo}`,
          payload: resultado
        }
      }
    );
    resultadoPersistido = true;

    if (String(transacao.provedor || '').toLowerCase().includes('destaxa')
      && transacao.venda_id != null) {
      try {
        const { obterDestaxaSlotRecoveryService } = require('./destaxa/destaxaSlotRecoveryService');
        const recuperacao = await obterDestaxaSlotRecoveryService()
          .reconciliarVenda(transacao.venda_id, transacaoId);
        repository.registrarLog(
          transacaoId,
          'TEF28_SLOT_RECOVERY',
          `Reconciliação automática após reversão confirmada: ${recuperacao.status || 'AVALIADA'}`,
          { recuperacao }
        );
      } catch (error) {
        repository.registrarLog(
          transacaoId,
          'TEF28_SLOT_RECOVERY_ERRO',
          error.message || 'Falha ao reconciliar slot após reversão confirmada.',
          { codigo: error.codigo || error.code || null }
        );
        console.error('Falha explícita na reconciliação do slot após reversão:', error);
      }
    }

    tefEvents.emitirEstado('CANCELADO', {
      transacao_id: transacaoId,
      motivo
    });

    return {
      sucesso: true,
      cancelConfirmed: true,
      financialState: 'CANCELLED',
      transacao_id: transacaoId,
      resultado,
      mensagem: 'Reversão automática executada com sucesso'
    };

  } catch (error) {
    if ([
      'TEF_EXTERNAL_OPERATION_PENDING',
      'TEF_EXTERNAL_OPERATION_LEGACY_PENDING'
    ].includes(error.code)) {
      return {
        sucesso: false,
        cancelConfirmed: false,
        financialState: 'UNKNOWN',
        retryAllowed: false,
        codigo: error.code,
        transacao_id: transacaoId,
        mensagem: error.message
      };
    }

    console.error('Erro ao executar reversão automática:', error);
    if (operacao && !resultadoPersistido) {
      try {
        await tefExternalOperationGuard.transicionar(
          transacaoId,
          'cancelamento',
          operacao.operationId,
          {
            state: 'UNKNOWN',
            dados: {
              errorCode: error.code || null,
              errorMessage: error.message
            },
            evento: {
              tipo: 'REVERSAO_ERRO',
              mensagem: 'Reversão sem resultado local confirmado; repetição bloqueada',
              payload: {
                errorCode: error.code || null,
                errorMessage: error.message
              }
            }
          }
        );
        resultadoPersistido = true;
      } catch (persistError) {
        error.tefOutcomePersistenceError = persistError;
        console.error('Não foi possível registrar o resultado desconhecido da reversão TEF:', persistError);
      }
    } else if (!operacao) {
      repository.registrarLog(
        transacaoId,
        'REVERSAO_ERRO',
        `Erro na reversão automática: ${error.message}`,
        { error: error.message }
      );
    }

    tefEvents.emitirEstado('ERRO_COMUNICACAO', {
      transacao_id: transacaoId,
      erro: error.message
    });

    throw error;
  }
}

async function verificarReversoesPendentes() {
  try {
    const db = require('../../database');

    const transacoesPendentes = await new Promise((resolve, reject) => {
      db.all(`
        SELECT *
        FROM tef_transacoes
        WHERE status = 'aprovado'
          AND reversao_executada = 0
          AND criado_em < datetime('now', '-5 minutes')
        ORDER BY criado_em ASC
        LIMIT 10
      `, [], (err, rows) => {
        if (err) return reject(err);
        resolve(rows || []);
      });
    });

    const resultados = [];
    for (const transacao of transacoesPendentes) {
      try {
        const resultado = await executarReversaoAutomatica(
          transacao.id,
          'Reversão por timeout de confirmação da venda'
        );
        resultados.push({
          transacao_id: transacao.id,
          sucesso: resultado.sucesso === true,
          cancelConfirmed: resultado.cancelConfirmed === true,
          resultado
        });
      } catch (error) {
        resultados.push({ transacao_id: transacao.id, sucesso: false, erro: error.message });
      }
    }

    return {
      total: transacoesPendentes.length,
      processadas: resultados.length,
      resultados
    };

  } catch (error) {
    console.error('Erro ao verificar reversões pendentes:', error);
    throw error;
  }
}

async function iniciarVerificacaoReversoes() {
  const INTERVALO_VERIFICACAO = 5 * 60 * 1000; // 5 minutos

  setInterval(async () => {
    try {
      await verificarReversoesPendentes();
    } catch (error) {
      console.error('Erro na verificação periódica de reversões:', error);
    }
  }, INTERVALO_VERIFICACAO);
}

module.exports = {
  executarReversaoAutomatica,
  verificarReversoesPendentes,
  iniciarVerificacaoReversoes
};
