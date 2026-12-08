'use strict';

/**
 * DESTAXA-REAL-DEBITO-01 — inicializa ledger TEF-28 ausente + sessão ATIVA.
 * Gate global permanece OFF. Não executa CRT/DLL/venda.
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

const OUT = path.join(__dirname, 'EVIDENCIA-TEF28-LEDGER-ATIVADO.json');

function main() {
  const evidencia = {
    registradoEm: new Date().toISOString(),
    sprint: 'DESTAXA-REAL-DEBITO-01',
    dll_chamada: false,
    vendaExecutada: false,
    gateGlobal: inspecionarGateFinanceiro(),
    ledgerPathAntes: tef28.obterCaminhoLedger(),
    ledgerExistia: fs.existsSync(tef28.obterCaminhoLedger())
  };

  if (transacaoRealHabilitada() || String(process.env[REAL_TRANSACTION_ENV] || '') === '1') {
    evidencia.ok = false;
    evidencia.codigo = 'TEF28_GATE_GLOBAL_ON';
    evidencia.mensagem = 'Gate ON — TEF-28 exige OFF';
    fs.writeFileSync(OUT, JSON.stringify(evidencia, null, 2));
    console.error(JSON.stringify(evidencia, null, 2));
    process.exit(2);
  }

  if (evidencia.ledgerExistia) {
    try {
      const status = tef28.inspecionarSessaoTef28();
      evidencia.inspecaoPrevia = {
        status: status.sessao && status.sessao.status,
        ativa: status.sessao && status.sessao.ativa,
        sessaoId: status.sessao && status.sessao.id
      };
      if (status.sessao && status.sessao.ativa) {
        evidencia.ok = true;
        evidencia.codigo = 'TEF28_SESSAO_JA_ATIVA';
        evidencia.sessao = status.sessao;
        evidencia.mensagem = 'Ledger já existia com sessão ativa — sem reinicializar.';
        fs.writeFileSync(OUT, JSON.stringify(evidencia, null, 2));
        console.log(JSON.stringify(evidencia, null, 2));
        return;
      }
      const ativacao = tef28.ativarSessaoTef28({
        confirmacao_operador: true,
        frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
        usuarioId: 1,
        usuarioNome: 'destaxa-real-debito-01'
      });
      evidencia.ativacao = {
        ok: ativacao.ok === true,
        codigo: ativacao.codigo || null,
        mensagem: ativacao.mensagem || null,
        sessaoId: ativacao.sessao && ativacao.sessao.id,
        status: ativacao.sessao && ativacao.sessao.status,
        gates: ativacao.gates || null
      };
      evidencia.ok = ativacao.ok === true;
      evidencia.codigo = ativacao.ok ? null : (ativacao.codigo || 'TEF28_ATIVACAO_FALHOU');
      evidencia.sessao = ativacao.sessao || null;
      fs.writeFileSync(OUT, JSON.stringify(evidencia, null, 2));
      console.log(JSON.stringify(evidencia, null, 2));
      process.exit(ativacao.ok ? 0 : 3);
      return;
    } catch (error) {
      evidencia.inspecaoErro = {
        codigo: error.codigo || null,
        ledgerState: error.ledgerState || null,
        mensagem: error.message
      };
    }
  }

  const autorizacaoInterna = tef28.emitirAutorizacaoInternaInicializacaoLedgerTef28();
  const init = tef28.inicializarLedgerTef28Legitimo({
    autorizacaoInterna,
    confirmacao_operador: true,
    frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
    usuarioId: 1,
    usuarioNome: 'destaxa-real-debito-01'
  });

  evidencia.inicializacao = {
    ok: init.ok === true,
    codigo: init.codigo || null,
    ledgerState: init.ledgerState || null,
    mensagem: init.mensagem || null,
    sessaoId: init.sessao && init.sessao.id,
    status: init.sessao && init.sessao.status,
    slots: init.sessao && init.sessao.slots
      ? Object.keys(init.sessao.slots)
      : null,
    gates: init.gates || null
  };
  evidencia.ok = init.ok === true;
  evidencia.codigo = init.ok ? null : (init.codigo || 'TEF28_INIT_FALHOU');
  evidencia.sessao = init.sessao || null;
  evidencia.ledgerExisteDepois = fs.existsSync(tef28.obterCaminhoLedger());

  if (init.ok) {
    const status = tef28.inspecionarSessaoTef28();
    evidencia.inspecaoPos = {
      status: status.sessao && status.sessao.status,
      ativa: status.sessao && status.sessao.ativa,
      sessaoId: status.sessao && status.sessao.id,
      debito: status.sessao && status.sessao.slots
        ? status.sessao.slots['TEF27-DEBITO']
        : null
    };
  }

  fs.writeFileSync(OUT, JSON.stringify(evidencia, null, 2));
  console.log(JSON.stringify(evidencia, null, 2));
  process.exit(init.ok ? 0 : 4);
}

main();
