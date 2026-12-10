'use strict';

/**
 * TEF-HML-DEBITO-01 — reativa sessão TEF-28 para Teste 01 Destaxa
 * (5 vendas de débito à vista, valores variáveis).
 *
 * - Gate global OFF (não liga DESTAXA_REAL_TRANSACTION_ENABLED).
 * - Não chama DLL / CRT / pinpad / SEFAZ.
 * - Não executa venda.
 * - Após quitação confirmada, o PDV rearma o slot (PDV_REARME_AUTO_POS_QUITACAO).
 */
const fs = require('fs');
const path = require('path');

process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';

const {
  REAL_TRANSACTION_ENV,
  transacaoRealHabilitada,
  inspecionarGateFinanceiro
} = require('../../../../backend/services/tef/destaxa/destaxaConstantes');
const tef28 = require('../../../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');

const OUT = path.join(__dirname, 'EVIDENCIA-TEF28-ATIVADO.json');

function resumirDebito(sessao) {
  const slot = sessao && sessao.slots ? sessao.slots['TEF27-DEBITO'] : null;
  if (!slot) return null;
  const pag = slot.fases && slot.fases.PAGAMENTO ? slot.fases.PAGAMENTO : null;
  return {
    estado: slot.estado,
    vendaId: slot.vendaId != null ? slot.vendaId : null,
    tefTransacaoId: slot.tefTransacaoId != null ? slot.tefTransacaoId : null,
    permitId: pag ? pag.permitId : null,
    permitStatus: pag ? pag.status : null
  };
}

function main() {
  const evidencia = {
    registradoEm: new Date().toISOString(),
    sprint: 'TEF-HML-DEBITO-01',
    objetivo: 'Preparar 5 CRT débito à vista reais (sem executar TX nesta sprint)',
    dll_chamada: false,
    vendaExecutada: false,
    gateGlobal: inspecionarGateFinanceiro(),
    ledgerPath: tef28.obterCaminhoLedger(),
    frase: tef28.FRASE_CONFIRMACAO_ATIVACAO
  };

  if (transacaoRealHabilitada() || String(process.env[REAL_TRANSACTION_ENV] || '') === '1') {
    evidencia.ok = false;
    evidencia.codigo = 'TEF28_GATE_GLOBAL_ON';
    evidencia.mensagem = 'Gate ON — TEF-28 exige OFF + permits tipados.';
    fs.writeFileSync(OUT, JSON.stringify(evidencia, null, 2), 'utf8');
    console.error(JSON.stringify(evidencia, null, 2));
    process.exit(2);
  }

  let snapAntes;
  try {
    snapAntes = tef28.inspecionarSessaoTef28();
  } catch (error) {
    evidencia.ok = false;
    evidencia.codigo = error.codigo || 'TEF28_LEDGER_ERRO';
    evidencia.ledgerState = error.ledgerState || null;
    evidencia.mensagem = error.message;
    fs.writeFileSync(OUT, JSON.stringify(evidencia, null, 2), 'utf8');
    console.error(JSON.stringify(evidencia, null, 2));
    process.exit(3);
  }

  evidencia.antes = {
    sessaoId: snapAntes.sessao && snapAntes.sessao.id,
    status: snapAntes.sessao && snapAntes.sessao.status,
    ativa: snapAntes.sessao && snapAntes.sessao.ativa,
    debito: resumirDebito(snapAntes.sessao)
  };

  let encerramento = null;
  if (snapAntes.sessao && snapAntes.sessao.status === tef28.ESTADOS_SESSAO.ATIVA) {
    encerramento = tef28.encerrarSessaoTef28({
      motivo: 'TEF_HML_DEBITO_01_REATIVACAO_PARA_CINCO_VENDAS',
      usuarioId: 1,
      usuarioNome: 'tef-hml-debito-01'
    });
    evidencia.encerramento = {
      ok: encerramento.ok === true,
      codigo: encerramento.codigo || null,
      mensagem: encerramento.mensagem || null
    };
    if (!encerramento.ok) {
      evidencia.ok = false;
      evidencia.codigo = encerramento.codigo || 'TEF28_ENCERRAMENTO_FALHOU';
      fs.writeFileSync(OUT, JSON.stringify(evidencia, null, 2), 'utf8');
      console.error(JSON.stringify(evidencia, null, 2));
      process.exit(4);
    }
  }

  const ativacao = tef28.ativarSessaoTef28({
    confirmacao_operador: true,
    frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
    usuarioId: 1,
    usuarioNome: 'tef-hml-debito-01'
  });

  evidencia.ativacao = {
    ok: ativacao.ok === true,
    codigo: ativacao.codigo || null,
    mensagem: ativacao.mensagem || null,
    sessaoId: ativacao.sessao && ativacao.sessao.id,
    status: ativacao.sessao && ativacao.sessao.status,
    expiraEm: ativacao.sessao && ativacao.sessao.expiraEm,
    gates: ativacao.gates || null
  };

  const depois = tef28.inspecionarSessaoTef28();
  evidencia.depois = {
    sessaoId: depois.sessao && depois.sessao.id,
    status: depois.sessao && depois.sessao.status,
    ativa: depois.sessao && depois.sessao.ativa === true,
    expiraEm: depois.sessao && depois.sessao.expiraEm,
    debito: resumirDebito(depois.sessao),
    credito: depois.sessao && depois.sessao.slots
      ? {
          estado: depois.sessao.slots['TEF27-CREDITO']?.estado,
          permitStatus: depois.sessao.slots['TEF27-CREDITO']?.fases?.PAGAMENTO?.status
        }
      : null,
    pix: depois.sessao && depois.sessao.slots
      ? {
          estado: depois.sessao.slots['TEF27-PIX']?.estado,
          permitStatus: depois.sessao.slots['TEF27-PIX']?.fases?.PAGAMENTO?.status
        }
      : null
  };

  const deb = evidencia.depois.debito;
  evidencia.ok = ativacao.ok === true
    && evidencia.depois.ativa === true
    && deb
    && deb.estado === 'AGUARDANDO_VINCULO'
    && deb.vendaId == null
    && deb.permitStatus === 'ISSUED';

  evidencia.instrucaoOperador = {
    modalidade: 'cartao_debito',
    quantidadePlanejada: 5,
    passos: [
      'Feche o modal de erro e inicie VENDA NOVA (não reutilize a venda travada).',
      'Pagamento: Cartão de débito à vista — valores diferentes e positivos (ex.: 5,59 e outros).',
      'Confirme TEF-53 (Sim) quando o PDV pedir liberação restrita.',
      'Aguarde pinpad / CRT Destaxa; após quitação, o PDV rearma o slot automaticamente.',
      'Repita até completar 5 vendas. Se aparecer SLOT_QUITADO_REARMAR, feche e abra nova venda.',
      'Não execute crédito/PIX/estorno neste roteiro.'
    ]
  };

  if (!evidencia.ok) {
    evidencia.codigo = evidencia.codigo
      || ativacao.codigo
      || 'TEF28_DEBITO_NAO_PRONTO';
  }

  fs.writeFileSync(OUT, JSON.stringify(evidencia, null, 2), 'utf8');
  console.log(JSON.stringify(evidencia, null, 2));
  process.exit(evidencia.ok ? 0 : 5);
}

main();
