'use strict';

/**
 * DESTAXA-REAL-DEBITO-01 — libera tentativa de crédito via TEF-28.
 * 1) Desliga gate User (TEF-28 exige OFF)
 * 2) Reativa sessão TEF-58 com TEF27-CREDITO ISSUED
 * Não executa CRT/DLL/venda.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const {
  REAL_TRANSACTION_ENV,
  inspecionarGateFinanceiro
} = require('../../../../backend/services/tef/destaxa/destaxaConstantes');
const tef28 = require('../../../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
const {
  reativarSessaoHomologacaoTef58
} = require('../../../../backend/services/tef/destaxa/destaxaHomologacaoTef58Reativacao');

const OUT = path.join(__dirname, 'EVIDENCIA-LIBERACAO-CREDITO.json');

function setUserEnv(nome, valor) {
  const literal = valor == null || valor === ''
    ? '$null'
    : `'${String(valor).replace(/'/g, "''")}'`;
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `[Environment]::SetEnvironmentVariable('${nome}',${literal},'User');`
        + `$v=[Environment]::GetEnvironmentVariable('${nome}','User');`
        + `if ($null -eq $v) { '' } else { $v }`
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 10000 }
  ).trim();
  if (valor == null || valor === '') {
    delete process.env[nome];
  } else {
    process.env[nome] = String(valor);
  }
}

function getUserEnv(nome) {
  try {
    return execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `$v=[Environment]::GetEnvironmentVariable('${nome}','User'); if ($null -eq $v) { '' } else { $v }`
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 5000 }
    ).trim();
  } catch (_) {
    return null;
  }
}

function resumirSlot(sessao, slotId) {
  const slot = sessao && sessao.slots ? sessao.slots[slotId] : null;
  if (!slot) return null;
  const pag = slot.fases && slot.fases.PAGAMENTO ? slot.fases.PAGAMENTO : null;
  return {
    estado: slot.estado,
    vendaId: slot.vendaId != null ? slot.vendaId : null,
    tefTransacaoId: slot.tefTransacaoId != null ? slot.tefTransacaoId : null,
    permitId: pag && pag.permitId,
    permitStatus: pag && pag.status,
    modalidade: slot.modalidade || null
  };
}

const evidencia = {
  registradoEm: new Date().toISOString(),
  sprint: 'DESTAXA-REAL-DEBITO-01',
  pedido: 'liberar credito agora',
  dll_chamada: false,
  vendaExecutada: false,
  gateAntes: {
    process: inspecionarGateFinanceiro(),
    user: getUserEnv(REAL_TRANSACTION_ENV)
  }
};

let snapAntes = null;
try {
  snapAntes = tef28.inspecionarSessaoTef28();
} catch (error) {
  snapAntes = { erro: error.message, codigo: error.codigo || null };
}
evidencia.tef28Antes = {
  sessaoId: snapAntes.sessao && snapAntes.sessao.id,
  status: snapAntes.sessao && snapAntes.sessao.status,
  ativa: snapAntes.sessao && snapAntes.sessao.ativa,
  credito: resumirSlot(snapAntes.sessao, 'TEF27-CREDITO'),
  debito: resumirSlot(snapAntes.sessao, 'TEF27-DEBITO'),
  erro: snapAntes.erro || null
};

// Gate User OFF — TEF-28 / TEF-58 exigem OFF
setUserEnv(REAL_TRANSACTION_ENV, null);
process.env[REAL_TRANSACTION_ENV] = '0';

evidencia.gateAposDesligar = {
  process: inspecionarGateFinanceiro(),
  user: getUserEnv(REAL_TRANSACTION_ENV)
};

const out = reativarSessaoHomologacaoTef58({
  confirmacao_operador: true,
  frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
  encerrar_sessao_anterior: true,
  motivo_encerramento: 'DESTAXA_REAL_DEBITO_01_LIBERAR_CREDITO',
  usuarioId: 1,
  usuarioNome: 'destaxa-real-debito-01'
});

const depois = tef28.inspecionarSessaoTef28();
evidencia.reativacao = {
  ok: out.ok === true,
  codigo: out.codigo || null,
  mensagem: out.mensagem || null,
  sessaoId: out.sessao && out.sessao.id,
  encerramentoOk: out.encerramento ? out.encerramento.ok === true : null
};
evidencia.gateDepois = {
  process: inspecionarGateFinanceiro(),
  user: getUserEnv(REAL_TRANSACTION_ENV)
};
evidencia.tef28Depois = {
  sessaoId: depois.sessao && depois.sessao.id,
  status: depois.sessao && depois.sessao.status,
  ativa: depois.sessao && depois.sessao.ativa,
  credito: resumirSlot(depois.sessao, 'TEF27-CREDITO'),
  debito: resumirSlot(depois.sessao, 'TEF27-DEBITO')
};

const credito = evidencia.tef28Depois.credito;
evidencia.ok = evidencia.reativacao.ok === true
  && evidencia.gateDepois.process.habilitado !== true
  && (evidencia.gateDepois.user === '' || evidencia.gateDepois.user == null)
  && evidencia.tef28Depois.ativa === true
  && credito
  && credito.estado === 'AGUARDANDO_VINCULO'
  && credito.vendaId == null
  && credito.permitStatus === 'ISSUED';

evidencia.reinicioPdvObrigatorio = true;
evidencia.restricoes = {
  modalidade: 'cartao_credito',
  slot: 'TEF27-CREDITO',
  valorCentavos: 100,
  permitUsoUnico: true,
  gateGlobal: 'OFF (obrigatório para TEF-28)',
  observacao: 'Crédito liberado só via permit TEF27-CREDITO ISSUED; gate contínuo de débito foi desligado.'
};
evidencia.mensagem = evidencia.ok
  ? 'Crédito liberado: gate User OFF + TEF-28 ATIVA com TEF27-CREDITO ISSUED. Reinicie o PDV (npm start) antes da tentativa.'
  : 'Falha ao liberar crédito.';

fs.writeFileSync(OUT, JSON.stringify(evidencia, null, 2), 'utf8');
console.log(JSON.stringify(evidencia, null, 2));
process.exit(evidencia.ok ? 0 : 2);
