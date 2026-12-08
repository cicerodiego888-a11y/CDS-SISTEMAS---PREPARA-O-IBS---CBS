'use strict';

/**
 * DESTAXA-REAL-DEBITO-01 — gate financeiro indeterminado (User=1).
 * Encerra sessão TEF-28 (slot PRONTO_REVERSAO pós venda #8 aprovada).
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

const OUT = path.join(__dirname, 'EVIDENCIA-GATE-INDETERMINADO.json');

function setUserEnv(nome, valor) {
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `[Environment]::SetEnvironmentVariable('${nome}','${valor}','User');`
        + `[Environment]::GetEnvironmentVariable('${nome}','User')`
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 10000 }
  ).trim();
  process.env[nome] = valor;
}

function getUserEnv(nome) {
  try {
    return execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `[Environment]::GetEnvironmentVariable('${nome}','User')`
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 5000 }
    ).trim();
  } catch (_) {
    return null;
  }
}

function resumirDebito(sessao) {
  const slot = sessao && sessao.slots ? sessao.slots['TEF27-DEBITO'] : null;
  if (!slot) return null;
  const pag = slot.fases && slot.fases.PAGAMENTO ? slot.fases.PAGAMENTO : null;
  return {
    estado: slot.estado,
    vendaId: slot.vendaId,
    tefTransacaoId: slot.tefTransacaoId,
    permitStatus: pag && pag.status,
    resultado: pag && pag.resultado
  };
}

const evidencia = {
  registradoEm: new Date().toISOString(),
  sprint: 'DESTAXA-REAL-DEBITO-01',
  pedido: 'libere o gate financeiro por tempo indeterminado',
  dll_chamada: false,
  vendaExecutada: false,
  contextoDebitoRealPrevio: {
    vendaId: 8,
    tefId: 2,
    statusDb: 'aprovado/concluida',
    slotAntesEsperado: 'PRONTO_REVERSAO / PAGAMENTO CONSUMED'
  },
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
  debito: resumirDebito(snapAntes.sessao),
  erro: snapAntes.erro || null
};

if (snapAntes.sessao && snapAntes.sessao.status === tef28.ESTADOS_SESSAO.ATIVA) {
  evidencia.encerramento = tef28.encerrarSessaoTef28({
    motivo: 'DESTAXA_REAL_DEBITO_01_GATE_INDETERMINADO',
    usuarioId: 1,
    usuarioNome: 'destaxa-real-debito-01'
  });
} else {
  evidencia.encerramento = {
    ok: true,
    codigo: 'TEF28_JA_INATIVA',
    mensagem: 'Nenhuma sessão ATIVA para encerrar.'
  };
}

setUserEnv(REAL_TRANSACTION_ENV, '1');

evidencia.gateDepois = {
  process: inspecionarGateFinanceiro(),
  user: getUserEnv(REAL_TRANSACTION_ENV)
};

let snapDepois = null;
try {
  snapDepois = tef28.inspecionarSessaoTef28();
} catch (error) {
  snapDepois = { erro: error.message };
}
evidencia.tef28Depois = {
  sessaoId: snapDepois.sessao && snapDepois.sessao.id,
  status: snapDepois.sessao && snapDepois.sessao.status,
  ativa: snapDepois.sessao && snapDepois.sessao.ativa,
  debito: resumirDebito(snapDepois.sessao)
};

evidencia.restricoesPersistentesAdapter = {
  valorCentavos: 100,
  operacoesPermitidasGate: ['CRT'],
  pixExigeTef28: true,
  observacao: 'Gate ON libera CRT R$1,00 de forma contínua até desligar User/Process'
};

evidencia.ok = evidencia.gateDepois.process.habilitado === true
  && evidencia.gateDepois.user === '1'
  && evidencia.encerramento && evidencia.encerramento.ok === true
  && evidencia.tef28Depois.ativa !== true;

evidencia.reinicioPdvObrigatorio = true;
evidencia.mensagem = evidencia.ok
  ? 'Gate User=1 persistido; sessão TEF-28 encerrada. Reinicie o PDV (npm start) para o processo carregar o gate.'
  : 'Falha ao liberar gate indeterminado.';

fs.writeFileSync(OUT, JSON.stringify(evidencia, null, 2), 'utf8');
console.log(JSON.stringify(evidencia, null, 2));
process.exit(evidencia.ok ? 0 : 2);
