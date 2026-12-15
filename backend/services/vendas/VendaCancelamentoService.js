'use strict';

const db = require('../../database');
const { gravarAuditoria } = require('../auditoria');
const { validarMotivoTexto } = require('../validacao/validarMotivoTexto');
const { cancelarFiscal } = require('../tef/ReversaoFiscal');
const tefContrato = require('../tef/tefContrato');
const VendaDevolucaoService = require('./VendaDevolucaoService');
const VendaFiscalService = require('./VendaFiscalService');
const { cancelarFinanceiroVenda } = require('./VendaFinanceiroService');
const { avaliarCancelamentoVenda } = require('./VendaCancelamentoAvaliacaoService');
const mpfc = require('../mpfc');
const { buscarPermissoesUsuario } = require('../../middleware/auth');
const { validarSenhaAdmin } = require('../../utils/validarSenhaAdmin');

const { devolverEstoqueItensVenda } = VendaDevolucaoService;
const { cancelarNfceAutorizadaVenda } = VendaFiscalService;

/**
 * Operador comum cancelando venda/NFC-e: exige permissão nfe_cancelar ou senha_admin.
 * Admin/supervisor/SUPER_ADMIN/ADMIN passam sem senha.
 * Sempre aplicado no cancelamento de venda (não só quando ainda há NFC-e a cancelar na SEFAZ).
 */
function garantirAutorizacaoCancelamentoVenda(req, res, formato, callback) {
  const perfil = String(req.user?.perfil || '').trim().toUpperCase();
  const bypass = req.user?.role === 'admin'
    || req.user?.role === 'supervisor'
    || ['SUPER_ADMIN', 'ADMIN'].includes(perfil);
  if (bypass) return callback();

  const usuarioId = req.user?.id ?? req.user?.usuario_id;
  const negar = (status, corpo) => res.status(status).json(
    formato === 'put'
      ? { error: corpo.error || corpo.mensagem, requer_senha_admin: corpo.requer_senha_admin === true }
      : {
        sucesso: false,
        mensagem: corpo.mensagem || corpo.error,
        requer_senha_admin: corpo.requer_senha_admin === true
      }
  );

  const aposPermissao = (temPermissao) => {
    if (temPermissao) return callback();
    validarSenhaAdmin(req.body?.senha_admin, (senhaErr, senhaValida) => {
      if (senhaErr) {
        return negar(500, { error: 'Erro ao validar credencial administrativa.' });
      }
      if (!senhaValida) {
        return negar(403, {
          error: 'Cancelamento de venda/NFC-e exige permissão específica ou senha de administrador.',
          mensagem: 'Cancelamento de venda/NFC-e exige permissão específica ou senha de administrador.',
          requer_senha_admin: true
        });
      }
      gravarAuditoria({
        usuario_id: usuarioId,
        usuario_nome: req.user?.username || req.user?.nome || null,
        modulo: 'vendas',
        acao: 'autorizar_cancelamento_venda',
        referencia_tipo: 'venda',
        referencia_id: Number(req.params?.id) || null,
        detalhes: {
          permissao: 'nfe_cancelar',
          resultado: 'PERMITIDO',
          motivo: 'CREDENCIAL_ADMIN_VALIDADA',
          ip: req.ip || null
        },
        ip_requisicao: req.ip || null
      }).catch(() => {});
      return callback();
    });
  };

  if (usuarioId == null) {
    return negar(403, {
      error: 'Identidade do usuário autenticado não identificada.',
      mensagem: 'Identidade do usuário autenticado não identificada.'
    });
  }

  buscarPermissoesUsuario(usuarioId, (err, permissoes) => {
    if (err) {
      return negar(500, { error: 'Erro ao verificar permissões.' });
    }
    aposPermissao(Array.isArray(permissoes) && permissoes.includes('nfe_cancelar'));
  });
}

/**
 * Executa `prosseguir(avaliacao)` só quando a situação fiscal permite cancelar a venda.
 * Bloqueios respondem antes de qualquer estorno TEF, estoque ou financeiro.
 */
function comAvaliacaoCancelamento(vendaId, res, formato, prosseguir) {
  avaliarCancelamentoVenda(vendaId)
    .then((avaliacao) => {
      if (avaliacao.bloqueio) {
        const corpo = formato === 'put'
          ? { error: avaliacao.mensagem, codigo: avaliacao.bloqueio.codigo, avaliacao }
          : { sucesso: false, mensagem: avaliacao.mensagem, codigo: avaliacao.bloqueio.codigo, avaliacao };
        return res.status(409).json(corpo);
      }
      return prosseguir(avaliacao);
    })
    .catch((err) => {
      const status = err.statusCode || 500;
      const msg = err.message || 'Erro ao avaliar o cancelamento.';
      res.status(status).json(formato === 'put' ? { error: msg } : { sucesso: false, mensagem: msg });
    });
}

/**
 * RC8.2.2 — política operacional da venda via snapshot (nunca configuração atual).
 */
function anexarPoliticaSnapshotAuditoria(venda, contexto) {
  const resolvido = mpfc.resolverPoliticaOperacionalDaVenda(venda, contexto);
  return {
    mpfc_snapshot_presente: resolvido.snapshotPresente,
    mpfc_fonte: resolvido.fonte,
    mpfc_politica: resolvido.payload
  };
}

function cancelarRecebimentosVenda(vendaId, callback) {
  // TEF-23: não marcar recebimento TEF como cancelado como se comprovasse estorno na adquirente.
  const {
    classificarEstadoFinanceiroTef,
    CODIGOS
  } = require('./VendaTefIntegridadeCancelamento');

  db.all(
    `
    SELECT t.id, t.venda_id, t.status, t.nsu, t.autorizacao, t.valor, t.tipo,
           t.bandeira, t.adquirente, t.provedor, t.payload_retorno,
           t.reversao_executada, t.reversao_motivo, t.reversao_data
    FROM tef_transacoes t
    WHERE t.venda_id = ?
       OR t.id = (SELECT tef_transacao_id FROM vendas WHERE id = ?)
    `,
    [vendaId, vendaId],
    (tefErr, tefs) => {
      if (tefErr) return callback(tefErr);

      for (const tef of tefs || []) {
        const classif = classificarEstadoFinanceiroTef(tef);
        if (classif.permiteCancelamentoComercialSimples === false) {
          const error = new Error(
            classif.bloqueio?.mensagem
              || 'Recebimento vinculado a TEF aprovada não pode ser baixado sem estorno financeiro confirmado.'
          );
          error.code = classif.bloqueio?.codigo || CODIGOS.TEF_APROVADA_SEM_ESTORNO_CONFIRMADO;
          error.tef_integridade = classif;
          return callback(error);
        }
      }

      db.run(`
        UPDATE venda_recebimentos
        SET status = 'cancelado'
        WHERE venda_id = ?
          AND LOWER(COALESCE(tipo_recebimento, '')) IN ('fiscal', 'a')
          AND COALESCE(status, 'aprovado') != 'cancelado'
      `, [vendaId], (errA) => {
        if (errA) return callback(errA);

        db.run(`
          UPDATE venda_recebimentos
          SET status = 'cancelado'
          WHERE venda_id = ?
            AND LOWER(COALESCE(tipo_recebimento, '')) IN ('nao_fiscal', 'b')
            AND COALESCE(status, 'aprovado') != 'cancelado'
        `, [vendaId], callback);
      });
    }
  );
}

function cancelarVendaPut(id, motivo, req, res) {
db.get('SELECT * FROM vendas WHERE id = ?', [id], (err, venda) => {
  if (err) {
    res.status(500).json({ error: err.message });
    return;
  }
  if (!venda) {
    res.status(404).json({ error: 'Venda não encontrada.' });
    return;
  }
  if (venda.status !== 'concluida') {
    res.status(400).json({ error: 'Apenas vendas concluídas podem ser canceladas.' });
    return;
  }

      gravarAuditoria({
        usuario_id: req.operadorId || req.user?.id || null,
        usuario_nome: req.user?.username || req.user?.nome || null,
        modulo: 'vendas',
        acao: 'cancelar_venda',
        referencia_tipo: 'venda',
        referencia_id: id,
        detalhes: {
          motivo_cancelamento: req.body.motivo || null,
          ip: req.ip,
          sessao_id: req.caixaSessaoId || null,
          ...anexarPoliticaSnapshotAuditoria(venda, 'cancelamento')
        },
        ip_requisicao: req.ip || null
      }).catch((auditErr) => console.error('Erro ao gravar auditoria de cancelamento de venda:', auditErr));

  const executarCancelamentoVenda = () => {
  db.serialize(() => {
    db.run('BEGIN IMMEDIATE');

    db.all('SELECT * FROM vendas_itens WHERE venda_id = ?', [id], (itErr, itens) => {
      if (itErr) {
        db.run('ROLLBACK');
        res.status(500).json({ error: itErr.message });
        return;
      }

      const finalizarCancelamento = () => {
        cancelarRecebimentosVenda(id, (recErr) => {
          if (recErr) {
            db.run('ROLLBACK');
            res.status(500).json({ error: recErr.message });
            return;
          }

        db.run(`
          UPDATE vendas
          SET status = 'cancelada',
              cancelada = 1,
              data_cancelamento = CURRENT_TIMESTAMP
          WHERE id = ?
        `, [id], (upErr) => {
          if (upErr) {
            db.run('ROLLBACK');
            res.status(500).json({ error: upErr.message });
            return;
          }

          cancelarFinanceiroVenda(id, { gerenciarTransacao: false })
            .then(() => {
              db.run(`
                INSERT INTO financeiro (
                  tipo, descricao, valor, data_movimento, categoria, forma_pagamento,
                  referencia_id, referencia_tipo, status, origem, documento, vencimento,
                  venda_id, baixado_em
                ) VALUES ('despesa', ?, ?, ?, 'estorno_venda', 'estorno', ?, 'estorno_venda', 'pago', 'cancelamento_venda', ?, ?, ?, ?)
              `, [
                `Estorno cancelamento ${venda.codigo}`,
                venda.total,
                venda.data_venda,
                id,
                venda.codigo,
                venda.data_venda,
                id,
                venda.data_venda
              ], (finErr) => {
                if (finErr) {
                  db.run('ROLLBACK');
                  res.status(500).json({ error: finErr.message });
                  return;
                }

                if (venda.forma_pagamento === 'credito' && venda.cliente_id) {
                  db.run(`
                    UPDATE clientes
                    SET credito_atual = CASE
                      WHEN (credito_atual - ?) < 0 THEN 0
                      ELSE credito_atual - ?
                    END
                    WHERE id = ?
                  `, [venda.total, venda.total, venda.cliente_id], (credErr) => {
                    if (credErr) {
                      db.run('ROLLBACK');
                      res.status(500).json({ error: credErr.message });
                      return;
                    }
                    db.run('COMMIT');
                    res.json({ message: 'Venda cancelada com sucesso' });
                  });
                } else {
                  db.run('COMMIT');
                  res.json({ message: 'Venda cancelada com sucesso' });
                }
              });
            })
            .catch((finCancelErr) => {
              db.run('ROLLBACK');
              res.status(500).json({ error: finCancelErr.message });
            });
        });
        });
      };

      devolverEstoqueItensVenda(itens, (estErr) => {
        if (estErr) {
          db.run('ROLLBACK');
          res.status(500).json({ error: estErr.message });
          return;
        }
        finalizarCancelamento();
      });
    });
  });
  };

  comAvaliacaoCancelamento(id, res, 'put', (avaliacao) => {
    garantirAutorizacaoCancelamentoVenda(req, res, 'put', () => {
      if (!avaliacao.cancelar_nfce) {
        return executarCancelamentoVenda();
      }

      const validacaoNfce = validarMotivoTexto(motivo);
      if (!validacaoNfce.valido) {
        return res.status(400).json({
          error: `${validacaoNfce.erro} (obrigatório para cancelar NFC-e autorizada)`
        });
      }

      cancelarNfceAutorizadaVenda(id, motivo, avaliacao.nfce.id)
        .then(() => executarCancelamentoVenda())
        .catch((cancelErr) => res.status(400).json({ error: cancelErr.message, sefaz: cancelErr.sefaz || null }));
    });
  });
});
}

function cancelarVendaPost(vendaId, motivo, req, res) {
db.get(
  'SELECT * FROM vendas WHERE id = ?',
  [vendaId],
  (err, venda) => {
    if (err || !venda) {
      return res.status(404).json({
        sucesso: false,
        mensagem: 'Venda não encontrada.'
      });
    }

    if (venda.cancelada === 1) {
      return res.status(400).json({
        sucesso: false,
        mensagem: 'Venda já cancelada.'
      });
    }

    const prosseguirCancelamento = (avaliacao) => {
        const executarCancelamentoLocal = () => {
          db.serialize(() => {
            db.run('BEGIN IMMEDIATE');

            db.all(
              'SELECT * FROM vendas_itens WHERE venda_id = ?',
              [vendaId],
              (errItens, itens) => {
                if (errItens) {
                  db.run('ROLLBACK');
                  return res.status(500).json({
                    sucesso: false,
                    mensagem: 'Erro ao buscar itens.'
                  });
                }

                devolverEstoqueItensVenda(itens, (estErr) => {
                  if (estErr) {
                    db.run('ROLLBACK');
                    return res.status(500).json({
                      sucesso: false,
                      mensagem: estErr.message
                    });
                  }

                  cancelarRecebimentosVenda(vendaId, (recErr) => {
                    if (recErr) {
                      db.run('ROLLBACK');
                      return res.status(500).json({
                        sucesso: false,
                        mensagem: recErr.message
                      });
                    }

                    db.run(
                      `
                      UPDATE vendas
                      SET
                        cancelada = 1,
                        status = 'cancelada',
                        data_cancelamento = CURRENT_TIMESTAMP
                      WHERE id = ?
                      `,
                      [vendaId],
                      function (errUpdate) {
                        if (errUpdate) {
                          db.run('ROLLBACK');
                          return res.status(500).json({
                            sucesso: false,
                            mensagem: errUpdate.message
                          });
                        }

                        db.run(
                          `
                          INSERT INTO vendas_canceladas (
                            venda_id,
                            motivo,
                            usuario_id
                          ) VALUES (?, ?, ?)
                          `,
                          [
                            vendaId,
                            motivo || 'Não informado',
                            req.operadorId || req.user?.id || null
                          ]
                        );

                        cancelarFinanceiroVenda(vendaId, { gerenciarTransacao: false })
                          .then(() => {
                            db.run('COMMIT');
                            gravarAuditoria({
                              usuario_id: req.operadorId || req.user?.id || null,
                              usuario_nome: req.user?.username || req.user?.nome || null,
                              modulo: 'vendas',
                              acao: 'cancelar_venda',
                              referencia_tipo: 'venda',
                              referencia_id: vendaId,
                              detalhes: {
                                motivo: motivo || null,
                                ip: req.ip || null,
                                sessao_id: req.caixaSessaoId || null,
                                ...anexarPoliticaSnapshotAuditoria(venda, 'cancelamento')
                              },
                              ip_requisicao: req.ip || null
                            }).catch((auditErr) => console.error('Erro ao gravar auditoria de cancelamento de venda:', auditErr));
                            res.json({
                              sucesso: true,
                              mensagem: avaliacao.cancelar_nfce
                                ? 'NFC-e cancelada na SEFAZ e venda cancelada com sucesso.'
                                : 'Venda cancelada com sucesso.',
                              nfce_cancelada: avaliacao.cancelar_nfce === true,
                              sefaz: avaliacao.retornoCancelamento || null
                            });
                          })
                          .catch((finCancelErr) => {
                            db.run('ROLLBACK');
                            return res.status(500).json({
                              sucesso: false,
                              mensagem: finCancelErr.message
                            });
                          });
                      }
                    );
                  });
                });
              }
            );
          });
        };

        if (!avaliacao.cancelar_nfce) {
          return executarCancelamentoLocal();
        }

        const concluirAposConfirmacaoFiscal = () => {
          const exigeEstornoFiscal =
            venda.status_pagamento === 'fiscal_pago' ||
            venda.status_pagamento === 'aguardando_nao_fiscal';
          const estornarFiscal = exigeEstornoFiscal && venda.tef_transacao_id
            ? cancelarFiscal(venda.tef_transacao_id, motivo || 'Cancelamento de venda')
            : Promise.resolve({ sucesso: true, cancelConfirmed: true });

          estornarFiscal
            .then((tefResultado) => {
              // TEF-17: sem confirmação do provedor, não baixa/estorna a venda.
              if (exigeEstornoFiscal && venda.tef_transacao_id) {
                const confirmado = tefContrato.cancelamentoConfirmado(tefResultado);
                if (!confirmado) {
                  return res.status(409).json({
                    sucesso: false,
                    mensagem: tefResultado?.mensagem
                      || 'Cancelamento TEF não confirmado pelo provedor. Estorno financeiro da venda bloqueado.',
                    codigo: tefResultado?.codigo || tefResultado?.cancelOutcome || 'TEF_CANCELAMENTO_NAO_CONFIRMADO',
                    tef: tefResultado || null
                  });
                }
              }
              return executarCancelamentoLocal();
            })
            .catch((tefErr) => {
              console.error('Erro ao estornar TEF após confirmação fiscal:', tefErr);
              res.status(500).json({
                sucesso: false,
                mensagem: 'Erro ao estornar o Recebimento A após confirmação do cancelamento fiscal.'
              });
            });
        };

        const justificativa = motivo || '';
        cancelarNfceAutorizadaVenda(vendaId, justificativa, avaliacao.nfce.id)
          .then((retorno) => {
            avaliacao.retornoCancelamento = retorno || null;
            concluirAposConfirmacaoFiscal();
          })
          .catch((cancelErr) => res.status(400).json({
            sucesso: false,
            mensagem: cancelErr.message,
            sefaz: cancelErr.sefaz || null
          }));
    };

    const iniciarCancelamento = (avaliacao) => {
    if (avaliacao.cancelar_nfce) {
      const validacaoNfceLocal = validarMotivoTexto(motivo || '');
      if (!validacaoNfceLocal.valido) {
        return res.status(400).json({
          sucesso: false,
          mensagem: `${validacaoNfceLocal.erro} (obrigatório para cancelar NFC-e autorizada)`
        });
      }
    }
    return garantirAutorizacaoCancelamentoVenda(req, res, 'post', () => prosseguirAposAuthNfce(avaliacao));
    };

    const prosseguirAposAuthNfce = (avaliacao) => {
    if (!avaliacao.cancelar_nfce && (
      venda.status_pagamento === 'fiscal_pago' ||
      venda.status_pagamento === 'aguardando_nao_fiscal'
    )) {
      const estornarFiscal = venda.tef_transacao_id
        ? cancelarFiscal(venda.tef_transacao_id, motivo || 'Cancelamento de venda')
        : Promise.resolve({ sucesso: true, cancelConfirmed: true });

      estornarFiscal
        .then((tefResultado) => {
          // TEF-17: bloqueia cancelamento local/financeiro sem confirmação TEF.
          if (venda.tef_transacao_id) {
            const confirmado = tefContrato.cancelamentoConfirmado(tefResultado);
            if (!confirmado) {
              return res.status(409).json({
                sucesso: false,
                mensagem: tefResultado?.mensagem
                  || 'Cancelamento TEF não confirmado pelo provedor. Estorno financeiro da venda bloqueado.',
                codigo: tefResultado?.codigo || tefResultado?.cancelOutcome || 'TEF_CANCELAMENTO_NAO_CONFIRMADO',
                tef: tefResultado || null
              });
            }
          }
          return prosseguirCancelamento(avaliacao);
        })
        .catch((tefErr) => {
          console.error('Erro ao estornar TEF do Recebimento A:', tefErr);
          return res.status(500).json({
            sucesso: false,
            mensagem: 'Erro ao estornar o Recebimento A.'
          });
        });
      return;
    }

    prosseguirCancelamento(avaliacao);
    };

    comAvaliacaoCancelamento(vendaId, res, 'post', iniciarCancelamento);
  }
);
}

module.exports = {
  cancelarRecebimentosVenda,
  cancelarVendaPut,
  cancelarVendaPost,
  anexarPoliticaSnapshotAuditoria
};
