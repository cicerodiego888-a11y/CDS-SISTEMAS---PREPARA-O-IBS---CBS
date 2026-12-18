'use strict';

/**
 * DESTAXA-CPF-04 — Lógica pura do CPF único do consumidor (testável).
 * Campo fiscal único: vendas.cpf_cnpj_nota.
 */

const { validarCpf, apenasDigitos } = require('../cadastro/documentoCpfCnpj');

function normalizarCpfConsumidor(valor) {
  const digitos = apenasDigitos(valor);
  if (!digitos) return { ok: false, codigo: 'CPF_VAZIO', digitos: '', mensagem: 'CPF vazio.' };
  if (digitos.length !== 11) {
    return {
      ok: false,
      codigo: 'CPF_INVALIDO',
      digitos,
      mensagem: 'CPF deve ter 11 dígitos.'
    };
  }
  if (!validarCpf(digitos)) {
    return {
      ok: false,
      codigo: 'CPF_DV_INVALIDO',
      digitos,
      mensagem: 'CPF inválido (dígitos verificadores).'
    };
  }
  return { ok: true, codigo: null, digitos, mensagem: null };
}

/**
 * DESTAXA-CPF-07 — coleta automática no início da venda foi removida.
 * Mantido para compatibilidade de testes/chamadores; sempre false.
 */
function deveOferecerColetaInicioVenda(/* { config, cpfAtual, carrinhoLength } */) {
  return false;
}

/**
 * Decide a ação do atalho manual (F5) conforme config do proprietário.
 * @returns {{ acao: 'desabilitado'|'teclado'|'pinpad', mensagem?: string }}
 */
function resolverAcaoSolicitacaoManualCpf({ config } = {}) {
  if (!config || config.solicitar !== true) {
    return {
      acao: 'desabilitado',
      mensagem: 'Identificação de CPF do consumidor está desabilitada.'
    };
  }
  if (config.modalidade === 'TECLADO') {
    return { acao: 'teclado' };
  }
  return { acao: 'pinpad' };
}

/**
 * Máquina de confirmação pós-coleta PinPad (antes de associar à venda).
 * @param {{ acao: 'confirmar'|'corrigir'|'cancelar', cpfColetado: string }}
 */
function resolverConfirmacaoCpfPinpad({ acao, cpfColetado } = {}) {
  const normalizado = normalizarCpfConsumidor(cpfColetado || '');
  if (acao === 'confirmar') {
    if (!normalizado.ok) {
      return {
        associar: false,
        recolher: false,
        descartar: true,
        cpf: null,
        codigo: normalizado.codigo,
        mensagem: normalizado.mensagem
      };
    }
    return {
      associar: true,
      recolher: false,
      descartar: false,
      cpf: normalizado.digitos
    };
  }
  if (acao === 'corrigir') {
    return { associar: false, recolher: true, descartar: true, cpf: null };
  }
  return { associar: false, recolher: false, descartar: true, cpf: null };
}

function devePularModalFiscalCpf({ cpfSessao }) {
  const digitos = apenasDigitos(cpfSessao);
  return digitos.length === 11 && validarCpf(digitos);
}

/**
 * Resolve o valor único para vendas.cpf_cnpj_nota.
 * Não sobrescreve silenciosamente: se sessão e modal diferem ambos preenchidos → conflito.
 */
function resolverCpfCnpjNotaFinalizacao({
  cpfSessao,
  cpfModalFiscal,
  emitirFiscal
}) {
  const sessao = apenasDigitos(cpfSessao);
  const modal = apenasDigitos(cpfModalFiscal);
  const sessaoOk = sessao.length === 11 && validarCpf(sessao) ? sessao : null;
  const modalOk = modal.length === 11 && validarCpf(modal)
    ? modal
    : (modal.length === 14 ? modal : null);

  if (sessaoOk && modalOk && sessaoOk !== modalOk) {
    return {
      ok: false,
      codigo: 'CPF_CONFLITO',
      valor: null,
      mensagem: 'CPF da sessão e do modal fiscal divergem. Corrija antes de finalizar.'
    };
  }

  const escolhido = sessaoOk || modalOk || null;

  // Persistência: grava na venda quando há CPF (fiscal ou não).
  // NFC-e só usa o campo no fluxo fiscal normal.
  if (escolhido) {
    return { ok: true, valor: escolhido, origem: sessaoOk ? 'sessao' : 'modal' };
  }

  if (emitirFiscal) {
    return { ok: true, valor: null, origem: null };
  }
  return { ok: true, valor: null, origem: null };
}

function limparSessaoParaNovaVenda() {
  return null;
}

/**
 * DESTAXA-CPF-12 — normaliza CPF/CNPJ do body para vendas.cpf_cnpj_nota.
 * Aceita 11 (CPF) ou 14 (CNPJ) dígitos; não inventa documento.
 */
function normalizarCpfCnpjNotaPersistencia(valor) {
  const digitos = apenasDigitos(valor);
  if (digitos.length === 11 && validarCpf(digitos)) return digitos;
  if (digitos.length === 14) return digitos;
  return null;
}

/**
 * Extrai CPF/CNPJ do grupo &lt;dest&gt; do XML NFC-e (somente leitura; não altera XML).
 */
function extrairCpfCnpjDestinatarioXml(xml) {
  const s = String(xml || '');
  if (!s) return '';
  const blocoDest = s.match(/<dest\b[^>]*>[\s\S]*?<\/dest>/i);
  if (!blocoDest) return '';
  const dest = blocoDest[0];
  const cpf = dest.match(/<CPF>\s*(\d{11})\s*<\/CPF>/i);
  if (cpf) return cpf[1];
  const cnpj = dest.match(/<CNPJ>\s*(\d{14})\s*<\/CNPJ>/i);
  if (cnpj) return cnpj[1];
  return '';
}

/**
 * Decide se deve gravar CPF na venda pendente antes da emissão.
 * Não sobrescreve documento diferente já persistido.
 */
function decidirSincronizacaoCpfAntesEmissao({ cpfAtualVenda, cpfBody } = {}) {
  const doBody = normalizarCpfCnpjNotaPersistencia(cpfBody);
  if (!doBody) {
    return { aplicar: false, valor: null, codigo: 'SEM_CPF_BODY' };
  }
  const atual = apenasDigitos(cpfAtualVenda);
  if (atual && atual === doBody) {
    return { aplicar: false, valor: doBody, codigo: 'JA_IGUAL' };
  }
  if (atual && atual !== doBody) {
    return { aplicar: false, valor: atual, codigo: 'CONFLITO_PRESERVA_VENDA' };
  }
  return { aplicar: true, valor: doBody, codigo: 'APLICAR' };
}

module.exports = {
  normalizarCpfConsumidor,
  deveOferecerColetaInicioVenda,
  resolverAcaoSolicitacaoManualCpf,
  resolverConfirmacaoCpfPinpad,
  devePularModalFiscalCpf,
  resolverCpfCnpjNotaFinalizacao,
  limparSessaoParaNovaVenda,
  normalizarCpfCnpjNotaPersistencia,
  extrairCpfCnpjDestinatarioXml,
  decidirSincronizacaoCpfAntesEmissao,
  apenasDigitos,
  validarCpf
};
