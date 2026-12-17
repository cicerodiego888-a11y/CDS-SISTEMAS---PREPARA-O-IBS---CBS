'use strict';

/**
 * TEF-25 — Entrada PDV do EST.
 *
 * - Mock: quando estorno operacional/comercial OFF.
 * - Operacional: flag `estorno_tef_operacional` / CDS_ESTORNO_TEF_OPERACIONAL ON
 *   → EST Destaxa real via `/tef/estorno/iniciar` (sem sessão TEF-28 / GO).
 * - Homologação TEF-28: rota dedicada com permits/GO (isolada).
 * Tentativas de contorno por payload/UI (forcar_real etc.) são ignoradas.
 */

const db = require('../../../database');
const {
  CONTRATO_CANCELAMENTO_DESTAXA,
  isEstornoTefOperacionalAtivo,
  estornoRealLiberadoNoCds,
  avaliarPedidoCancelamento
} = require('./destaxaCancelamentoPolitica');
const {
  CONTRATO_EST_DESTAXA,
  ESTADOS_PERSISTENTES_EST,
  criteriosStatus
} = require('./destaxaEstContrato');
const {
  CICLO_EST_ERROS,
  executarCicloEst
} = require('./destaxaEstCicloOrquestracao');
const { homologacaoDiaHabilitada } = require('./destaxaHomologacaoDia');

/** Tentativas mock em memória (teste/UI) — não grava banco oficial. */
const tentativasMockMemoria = new Map();

const ROTULOS_ESTADO_PDV = Object.freeze({
  [ESTADOS_PERSISTENTES_EST.NAO_SOLICITADO]: 'NÃO SOLICITADO',
  [ESTADOS_PERSISTENTES_EST.SOLICITADO]: 'ESTORNO SOLICITADO',
  [ESTADOS_PERSISTENTES_EST.CONFIRMADO]: 'ESTORNO CONFIRMADO',
  [ESTADOS_PERSISTENTES_EST.RECUSADO]: 'ESTORNO RECUSADO',
  [ESTADOS_PERSISTENTES_EST.DESCONHECIDO]: 'ESTORNO DESCONHECIDO / TIMEOUT',
  [ESTADOS_PERSISTENTES_EST.JA_REALIZADO]: 'ESTORNO JÁ REALIZADO',
  [ESTADOS_PERSISTENTES_EST.NAO_LOCALIZADA]: 'TRANSAÇÃO ORIGINAL NÃO LOCALIZADA'
});

/**
 * Desenho técnico da persistência futura (não aplicado nesta sprint).
 */
const DESENHO_PERSISTENCIA_FUTURA = Object.freeze({
  tabela: 'tef_transacoes',
  estrategia: 'atualizar payload_retorno da TEF original + eventual linha filha de estorno',
  camposPropostos: Object.freeze({
    payload_retorno_estorno: {
      solicitado_em: 'ISO-8601',
      estado: 'ESTADOS_PERSISTENTES_EST',
      financialState: 'UNCHANGED|CANCELLED',
      cancelConfirmed: 'boolean',
      nsu_original: 'string',
      autorizacao_original: 'string',
      nsu_estorno: 'string|null',
      comprovantes: 'ciphertext/refs',
      passos: 'array auditoria ciclo',
      vinculo: '{ tef_transacao_id_original, venda_id }'
    },
    status_apos_confirmacao: 'cancelado somente se cancelConfirmed===true',
    proibido: [
      'alterar status TEF aprovado só porque o operador abriu o modal EST',
      'cancelar venda comercial só porque EST foi solicitado',
      'gravar cancelConfirmed sem 00 + finaliza(0)=00'
    ]
  }),
  observacao: 'TEF-25 não cria migração nem escreve no banco oficial.'
});

function dbGet(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row || null)));
  });
}

function hojeYmd(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function gateEstornoRealAtivo() {
  return estornoRealLiberadoNoCds() === true;
}

/**
 * Permit one-shot em memória para ENABLE_REAL do EST operacional (sem ledger TEF-28/GO).
 * Não liga DESTAXA_REAL_TRANSACTION_ENABLED.
 */
function mintPermitEstornoOperacional({ valorCentavos, tipoPdv, tefTransacaoId, vendaId } = {}) {
  const { OPERACOES } = require('./destaxaConstantes');
  const tipo = String(tipoPdv || 'cartao_debito').trim() || 'cartao_debito';
  return {
    exceptional: true,
    oneShot: true,
    estornoOperacional: true,
    operacao: OPERACOES.EST,
    valorCentavos: Number(valorCentavos) || 0,
    tipoPermitido: [tipo],
    tefTransacaoId: tefTransacaoId != null ? Number(tefTransacaoId) : null,
    vendaId: vendaId != null ? Number(vendaId) : null,
    purpose: 'ESTORNO_OPERACIONAL_CDS'
  };
}

/**
 * Persiste SoT de estorno/devolução confirmada na TEF original.
 * Necessário para o ERP liberar cancelamento de NFC-e (payload pode estar cifrado).
 */
function persistirEstornoFinanceiroConfirmadoNaTef(tef, { motivo, caminho } = {}) {
  if (!tef || tef.id == null) {
    return Promise.resolve({ ok: false, codigo: 'TEF_AUSENTE' });
  }
  const repository = require('../tefRepository');
  const motivoFinal = String(motivo || caminho || 'estorno_tef28_confirmado').slice(0, 180);
  return new Promise((resolve) => {
    repository.atualizarTransacao(
      tef.id,
      {
        status: 'estornado',
        reversao_executada: 1,
        reversao_motivo: motivoFinal,
        reversao_data: new Date().toISOString()
      },
      (err, result) => {
        if (err) {
          repository.registrarLog(
            tef.id,
            'ESTORNO_FINANCEIRO_PERSISTENCIA_ERRO',
            err.message || 'Falha ao gravar reversao_executada',
            { caminho: caminho || null }
          );
          return resolve({ ok: false, erro: err.message });
        }
        repository.registrarLog(
          tef.id,
          'ESTORNO_FINANCEIRO_CONFIRMADO',
          `Estorno/devolução confirmado persistido (${motivoFinal}) — cancelamento fiscal liberado no ERP`,
          {
            caminho: caminho || null,
            venda_id: tef.venda_id || null,
            changes: result && result.changes
          }
        );
        return resolve({ ok: true, changes: result && result.changes });
      }
    );
  });
}

function statusBloqueioPdv(opcoes = {}) {
  const realHabilitado = gateEstornoRealAtivo();
  const operacionalAtivo = isEstornoTefOperacionalAtivo() === true;
  const {
    avaliarAcaoEstornoMenuTef28,
    diagnosticarProntidaoEstTef28
  } = require('./destaxaHomologacaoTef28Ativacao');
  const vendaId = opcoes.venda_id != null ? opcoes.venda_id : opcoes.vendaId;
  const tefId = opcoes.tef_transacao_id != null ? opcoes.tef_transacao_id : opcoes.tefTransacaoId;
  const modalidade = opcoes.modalidade || opcoes.tipo_tef || opcoes.tipoTef || null;
  const menuTef28 = avaliarAcaoEstornoMenuTef28({
    venda_id: vendaId,
    tef_transacao_id: tefId,
    modalidade
  });
  const diagnostico = diagnosticarProntidaoEstTef28({
    venda_id: vendaId,
    tef_transacao_id: tefId,
    slot_id: opcoes.slot_id || opcoes.slotId,
    modalidade
  });

  const hmlDiaMenu = homologacaoDiaHabilitada() === true;
  // TEF-28 (homolog) tem prioridade quando autorizado; senão caminho operacional diário.
  // Dia de homologação: EST/PIX pelo PDV sem sessão/slot TEF-28.
  const caminhoTef28 = !hmlDiaMenu && menuTef28.autorizadoTef28 === true;
  const caminhoPix = menuTef28.caminho === 'tef28_devolucao_pix'
    || diagnostico.modalidade === 'pix'
    || String(modalidade || '').toLowerCase().includes('pix');
  const caminhoOperacional = !caminhoTef28 && realHabilitado;
  const motivoCodigo = caminhoTef28 || caminhoOperacional
    ? null
    : (menuTef28.codigo || (diagnostico.passos_pendentes[0] && diagnostico.passos_pendentes[0].codigo) || 'TEF28_EST_BLOQUEADO');
  const mensagemBloqueio = caminhoTef28
    ? menuTef28.mensagem
    : (caminhoOperacional
      ? 'Estorno operacional liberado — confirme no PDV para executar EST Destaxa (sem sessão TEF-28 / GO).'
      : (diagnostico.mensagem
        || menuTef28.mensagem
        || 'EST TEF-28 não autorizado — ver passos pendentes.'));

  return {
    sucesso: true,
    estorno_real_habilitado: realHabilitado,
    estornoComercialHabilitadoNoCds: CONTRATO_CANCELAMENTO_DESTAXA.estornoComercialHabilitadoNoCds === true,
    estorno_operacional_habilitado: operacionalAtivo,
    bloqueado: !caminhoTef28 && !caminhoOperacional,
    mensagem: mensagemBloqueio,
    motivo_bloqueio: motivoCodigo,
    modo_permitido: caminhoTef28
      ? (caminhoPix ? 'tef28_devolucao_pix' : 'tef28_homologacao')
      : (caminhoOperacional ? 'operacional' : 'diagnostico_tef28'),
    rotulo_menu: caminhoTef28
      ? menuTef28.rotuloMenu
      : (caminhoOperacional
        ? 'Estorno TEF'
        : (caminhoPix
          ? 'Devolução PIX (indisponível)'
          : 'Estorno TEF (indisponível)')),
    tef28_menu: menuTef28,
    diagnostico_tef28: diagnostico,
    passos_pendentes: caminhoOperacional ? [] : diagnostico.passos_pendentes,
    slot_tef27: diagnostico.slot_tef27,
    slot_tef27_debito: diagnostico.slot_tef27_debito,
    slot_tef27_credito: diagnostico.slot_tef27_credito,
    slot_tef27_pix: diagnostico.slot_tef27_pix,
    venda_id: vendaId != null ? Number(vendaId) : null,
    tef_transacao_id: tefId != null ? Number(tefId) : null,
    estados: ROTULOS_ESTADO_PDV,
    criterios: criteriosStatus(),
    contrato: {
      operacao: CONTRATO_EST_DESTAXA.operacao,
      statusHomologacao: CONTRATO_EST_DESTAXA.statusHomologacao,
      prazoMesmoDiaObrigatorio: true
    },
    persistencia_futura: DESENHO_PERSISTENCIA_FUTURA
  };
}

/**
 * TEF-33 — status completo para o modal EST (resumo TEF + prontidão do driver).
 * Não consome permit e não executa EST/CRT.
 */
async function montarStatusEstornoPdvCompleto(opcoes = {}) {
  const vendaId = opcoes.venda_id != null ? opcoes.venda_id : opcoes.vendaId;
  let tefId = opcoes.tef_transacao_id != null ? opcoes.tef_transacao_id : opcoes.tefTransacaoId;
  if (tefId === '' || tefId === 'null' || tefId === 'undefined') tefId = null;

  let tefResumo = null;
  try {
    const { venda, tef } = await carregarVinculoVendaTef({
      vendaId,
      tefTransacaoId: tefId
    });
    if (tef) {
      tefResumo = {
        id: tef.id,
        venda_id: tef.venda_id,
        status: tef.status,
        valor: tef.valor,
        tipo: tef.tipo,
        nsu: tef.nsu,
        autorizacao: tef.autorizacao,
        bandeira: tef.bandeira,
        adquirente: tef.adquirente,
        reversao_executada: Number(tef.reversao_executada) === 1,
        reversao_motivo: tef.reversao_motivo || null,
        reversao_data: tef.reversao_data || null,
        venda_status: venda ? venda.status : null,
        venda_total: venda ? venda.total : null
      };
      // TEF-36 — histórico pode abrir sem data-tef-id; usa vínculo real da venda.
      if (tefId == null && tef.id != null) tefId = tef.id;
    }
  } catch (_) {
    tefResumo = null;
  }

  const tipoTef = tefResumo?.tipo || opcoes.modalidade || opcoes.tipo_tef || null;
  const base = statusBloqueioPdv({
    ...opcoes,
    venda_id: vendaId,
    tef_transacao_id: tefId,
    modalidade: tipoTef,
    tipo_tef: tipoTef
  });

  // Fallback: slot TEF-28 (venda 87 / TEF 15) quando a listagem não traz tef_transacao_id.
  if (tefId == null) {
    try {
      const { inspecionarSessaoTef28 } = require('./destaxaHomologacaoTef28Ativacao');
      const snap = inspecionarSessaoTef28();
      const slots = Object.values(snap?.sessao?.slots || {});
      const vinculados = slots.filter((slot) => vendaId != null
        && Number(slot.vendaId) === Number(vendaId));
      const slot = vinculados.length === 1 ? vinculados[0] : null;
      if (slot?.tefTransacaoId != null) {
        tefId = slot.tefTransacaoId;
      }
    } catch (_) { /* best-effort */ }
  }

  let driverEst = null;
  try {
    // Diagnóstico runtime: STATUS + LOAD (não financeiro). Sem inicia/EST.
    const diag = await diagnosticarDisponibilidadeDriverEstTef28({
      tef_transacao_id: tefId,
      permitirLoadDiagnostico: true,
      sincronizarHostSeguranca: opcoes.sincronizarHostSeguranca !== false
    });
    driverEst = {
      pronto: diag.driverProntoParaEst === true,
      codigo: diag.codigo || null,
      fonte: diag.fonteDriver || null,
      origem: diag.origem || 'runtime',
      dll_nativa: diag.dllLoaded === true || diag.fonteDriver === 'native_host_bridge',
      dllLoaded: diag.dllLoaded === true,
      causaDllLoadedFalse: diag.causaDllLoadedFalse || null,
      exportsValid: diag.exportsValid === true,
      bridgeDisponivel: diag.bridgeDisponivel === true,
      bridgeConectado: diag.bridgeConectado === true,
      nativeHostEstado: diag.nativeHostEstado || null,
      execucaoNativa: diag.execucaoNativa || null,
      contratoEst: diag.contratoEst || null,
      contratoEstDisponivel: diag.contratoEstDisponivel === true,
      contextoTefManagerRegistrado: diag.contextoTefManagerRegistrado === true,
      intentAutorizado: diag.intentAutorizado === true,
      txStartAutorizado: diag.txStartAutorizado === true,
      driverProntoParaEst: diag.driverProntoParaEst === true,
      segurancaTxStart: diag.segurancaTxStart || null,
      permitLedger: diag.permitLedger || null,
      goEstReal: diag.goEstReal || null,
      autorizacao_seguranca: diag.autorizacao_seguranca === true,
      execucao_financeira_autorizada: diag.execucao_financeira_autorizada === true,
      mensagem: diag.mensagem || null,
      dll_chamada_financeira: false,
      est_executado: false
    };
  } catch (error) {
    driverEst = {
      pronto: false,
      codigo: 'TEF28_EST_DRIVER_FALHA',
      fonte: null,
      dll_nativa: false,
      dllLoaded: false,
      bridgeDisponivel: false,
      mensagem: error.message || 'Falha ao inspecionar driver.',
      dll_chamada_financeira: false,
      est_executado: false
    };
  }

  const rotaPix = base.modo_permitido === 'tef28_devolucao_pix'
    || String(tefResumo?.tipo || '').toLowerCase().includes('pix');
  const tipoTefLower = String(tefResumo?.tipo || '').toLowerCase();
  const ehPix = tipoTefLower.includes('pix');
  const hmlDia = homologacaoDiaHabilitada() === true;
  const nsuOk = tefResumo?.nsu != null && String(tefResumo.nsu).trim() !== '';
  const autOk = tefResumo?.autorizacao != null && String(tefResumo.autorizacao).trim() !== '';
  const elegivelOperacional = base.modo_permitido === 'operacional'
    && tefResumo != null
    && tefResumo.reversao_executada !== true
    && String(tefResumo.status || '').toLowerCase() === 'aprovado'
    && nsuOk
    && (hmlDia ? true : autOk)
    && (!ehPix || hmlDia);

  return {
    ...base,
    tef_transacao_id: tefId != null ? Number(tefId) : (base.tef_transacao_id ?? null),
    tef_resumo: tefResumo,
    driver_est: driverEst,
    homologacaoDia: hmlDia,
    elegivel_est_operacional: elegivelOperacional,
    rota_est_operacional: base.modo_permitido === 'operacional'
      ? '/api/tef/estorno/iniciar'
      : null,
    rota_est_tef28: base.modo_permitido === 'tef28_homologacao'
      ? '/api/tef/homologacao-tef28/estorno/iniciar'
      : (rotaPix && base.modo_permitido === 'tef28_devolucao_pix'
        ? '/api/tef/homologacao-tef28/pix/devolucao'
        : null),
    rota_devolucao_pix_tef28: rotaPix
      ? '/api/tef/homologacao-tef28/pix/devolucao'
      : null,
    est_autoexecuta: false,
    crt_chamada: false,
    dll_chamada_financeira: false,
    est_executado: false
  };
}

async function carregarVinculoVendaTef({ vendaId, tefTransacaoId }) {
  let tef = null;
  let venda = null;

  if (tefTransacaoId) {
    tef = await dbGet(
      `SELECT id, venda_id, status, valor, tipo, nsu, autorizacao, bandeira, adquirente, provedor,
              criado_em, reversao_executada, reversao_motivo, reversao_data
       FROM tef_transacoes WHERE id = ?`,
      [Number(tefTransacaoId)]
    );
  }

  const vId = vendaId || tef?.venda_id;
  if (vId) {
    venda = await dbGet(
      `SELECT id, status, cancelada, tef_transacao_id, total, status_pagamento
       FROM vendas WHERE id = ?`,
      [Number(vId)]
    );
  }

  if (!tef && venda?.tef_transacao_id) {
    tef = await dbGet(
      `SELECT id, venda_id, status, valor, tipo, nsu, autorizacao, bandeira, adquirente, provedor,
              criado_em, reversao_executada, reversao_motivo, reversao_data
       FROM tef_transacoes WHERE id = ?`,
      [Number(venda.tef_transacao_id)]
    );
  }

  return { venda, tef };
}

function criarDriverMockBibliotecaFluxoRapido({ nsu, valor }) {
  const fila = [
    {
      codigo: '99',
      saida: 'mensagem=Confirma o cancelamento desta transacao ?...;opcao=Sim;Nao;tipo=X'
    },
    {
      codigo: '99',
      saida: 'mensagem=Solicitando autorizacao, aguarde...;timeout=120'
    },
    {
      codigo: '99',
      saida: 'mensagem=CANCELAMENTO OK;timeout=120'
    },
    {
      codigo: '00',
      saida: `transacao_nsu=MOCKEST${nsu || '0'};transacao_comprovante_1via=MOCK_VIA1;transacao_comprovante_2via=MOCK_VIA2;transacao_valor=${valor || '1.00'}`
    }
  ];
  return {
    tipo: 'mock_pdv_tef25',
    async iniciaTransacaoDestaxa() {
      return fila.shift();
    },
    async continuaTransacaoDestaxa() {
      return fila.shift() || { codigo: 'FE', saida: 'mensagem=script mock esgotado' };
    },
    async finalizaTransacaoDestaxa() {
      return { codigo: '00', saida: '' };
    }
  };
}

function criarDriverMockTimeout() {
  return {
    tipo: 'mock_pdv_tef25_timeout',
    async iniciaTransacaoDestaxa() {
      return { codigo: '08', saida: 'mensagem=Tempo limite de espera excedido.', timeout: true };
    },
    async continuaTransacaoDestaxa() {
      return { codigo: '08', timeout: true };
    },
    async finalizaTransacaoDestaxa() {
      return { codigo: '00' };
    }
  };
}

/**
 * Recusa qualquer tentativa de execução real no ponto de entrada.
 */
function valorTruthyContorno(v) {
  return v === true || v === 1 || v === '1' || v === 'true' || v === 'TRUE' || v === 'yes';
}

function rejeitarContornoReal(body = {}) {
  const tentativas = [
    body.forcar_real,
    body.forcarExecucaoReal,
    body.forcar_execucao_real,
    body.execucao_real,
    body.habilitar_estorno,
    body.estornoComercialHabilitadoNoCds,
    body.carregar_dll,
    body.usar_client_real,
    body.nativeHost,
    body.usar_native_host,
    body.driver_real,
    body.permitirSimulacaoProvedor
  ];
  if (tentativas.some((v) => valorTruthyContorno(v))) return true;
  // Objeto driver / bridge injetado via JSON não é aceito.
  if (body.driver != null || body.bridge != null || body.native_host != null) return true;
  const modo = String(body.modo || '').trim().toLowerCase();
  if (modo === 'real' || modo === 'dll' || modo === 'native' || modo === 'producao' || modo === 'produção') {
    return true;
  }
  return false;
}

/**
 * Inicia ciclo EST no PDV.
 * Com flag false: só mock (e apenas se confirmar_operador + modo=mock).
 */
async function iniciarEstornoPdv(body = {}, ctx = {}) {
  const gate = statusBloqueioPdv();

  if (rejeitarContornoReal(body)) {
    return {
      sucesso: false,
      cancelConfirmed: false,
      estado: ESTADOS_PERSISTENTES_EST.NAO_SOLICITADO,
      estado_rotulo: ROTULOS_ESTADO_PDV[ESTADOS_PERSISTENTES_EST.NAO_SOLICITADO],
      codigo: 'DESTAXA_EST_CONTORNO_RECUSADO',
      mensagem: 'Tentativa de ativar EST real pelo frontend/payload foi recusada pelo backend.',
      gate,
      dll_chamada: false,
      venda_cancelada: false
    };
  }

  if (!gate.estorno_real_habilitado) {
    // Caminho mock UI — nunca DLL
    if (body.modo !== 'mock') {
      return {
        sucesso: false,
        cancelConfirmed: false,
        estado: ESTADOS_PERSISTENTES_EST.NAO_SOLICITADO,
        estado_rotulo: ROTULOS_ESTADO_PDV[ESTADOS_PERSISTENTES_EST.NAO_SOLICITADO],
        codigo: CICLO_EST_ERROS.EXECUCAO_DESABILITADA,
        mensagem: gate.mensagem,
        gate,
        dll_chamada: false,
        venda_cancelada: false,
        exige_confirmacao_operador: true
      };
    }

    if (body.confirmar_operador !== true) {
      return {
        sucesso: false,
        cancelConfirmed: false,
        estado: ESTADOS_PERSISTENTES_EST.NAO_SOLICITADO,
        estado_rotulo: ROTULOS_ESTADO_PDV[ESTADOS_PERSISTENTES_EST.NAO_SOLICITADO],
        codigo: 'DESTAXA_EST_CONFIRMACAO_OPERADOR_OBRIGATORIA',
        mensagem: 'Confirmação explícita do operador é obrigatória antes do fluxo EST mockado.',
        gate,
        dll_chamada: false,
        venda_cancelada: false
      };
    }

    const { venda, tef } = await carregarVinculoVendaTef({
      vendaId: body.venda_id,
      tefTransacaoId: body.tef_transacao_id
    });

    if (!tef) {
      return {
        sucesso: false,
        cancelConfirmed: false,
        estado: ESTADOS_PERSISTENTES_EST.NAO_LOCALIZADA,
        estado_rotulo: ROTULOS_ESTADO_PDV[ESTADOS_PERSISTENTES_EST.NAO_LOCALIZADA],
        codigo: 'DESTAXA_EST_TEF_NAO_LOCALIZADA',
        mensagem: 'TEF original não localizada para vínculo do EST.',
        gate,
        dll_chamada: false,
        venda_cancelada: false
      };
    }

    const cenario = String(body.cenario_mock || 'fluxo_rapido').toLowerCase();
    const driver = cenario === 'timeout'
      ? criarDriverMockTimeout()
      : criarDriverMockBibliotecaFluxoRapido({
        nsu: tef.nsu,
        valor: tef.valor != null ? Number(tef.valor).toFixed(2) : '1.00'
      });

    const pedido = {
      transacao_data: body.transacao_data || hojeYmd(),
      transacao_nsu: body.transacao_nsu || tef.nsu,
      transacao_valor: body.transacao_valor != null ? body.transacao_valor : tef.valor,
      autorizacao: body.autorizacao || tef.autorizacao,
      tef_transacao_id: tef.id,
      venda_id: venda?.id || tef.venda_id
    };

    const ciclo = await executarCicloEst(pedido, {
      permitirSimulacao: true,
      driver,
      respostasInterativas: { confirmacao: 'Sim' },
      tefOriginal: tef,
      vendaId: venda?.id || tef.venda_id,
      nsuEsperado: tef.nsu,
      valorEsperado: tef.valor,
      estornoAnteriorNaoResolvido: body.estorno_anterior_nao_resolvido === true
    });

    const registro = {
      id: `mock-${Date.now()}`,
      criado_em: new Date().toISOString(),
      usuario_id: ctx.usuarioId || null,
      venda_id: venda?.id || tef.venda_id,
      tef_transacao_id: tef.id,
      estado: ciclo.estado,
      cancelConfirmed: ciclo.cancelConfirmed === true,
      financialState: ciclo.financialState,
      passos: ciclo.passos || [],
      acoes: (ciclo.acoes || []).map((a) => ({
        tipo: a.tipo || null,
        mensagem: a.mensagem || null,
        mensagemIntermediariaNaoConclui: a.mensagemIntermediariaNaoConclui === true,
        cancelConfirmed: false
      })),
      vinculo: ciclo.vinculo || {
        tef_transacao_id_original: tef.id,
        venda_id: venda?.id || tef.venda_id,
        nsu_original: tef.nsu,
        autorizacao_original: tef.autorizacao
      },
      persistido_banco_oficial: false,
      venda_alterada: false,
      tef_alterada: false,
      temporario_em_memoria: true,
      registro_financeiro_persistente: false,
      nao_e_registro_financeiro_persistente: true
    };

    tentativasMockMemoria.set(registro.id, registro);

    return {
      sucesso: ciclo.sucesso === true,
      cancelConfirmed: ciclo.cancelConfirmed === true,
      estado: ciclo.estado,
      estado_rotulo: ROTULOS_ESTADO_PDV[ciclo.estado] || ciclo.estado,
      financialState: ciclo.financialState,
      codigo: ciclo.codigo,
      mensagem: ciclo.mensagem,
      mensagens_client: (ciclo.passos || [])
        .map((p) => {
          const m = String(p.saida || '').match(/mensagem=([^;]*)/i);
          return m ? {
            api: p.api,
            codigo: p.codigo,
            mensagem: m[1],
            intermediaria: p.codigo === '99',
            nao_e_aprovacao: p.codigo === '99'
          } : null;
        })
        .filter(Boolean),
      gate,
      dll_chamada: false,
      modo: 'mock',
      venda_cancelada: false,
      venda_status: venda?.status || null,
      tef_status_inalterado: tef.status,
      tentativa_id: registro.id,
      vinculo: registro.vinculo,
      passos: ciclo.passos,
      temporario_em_memoria: true,
      registro_financeiro_persistente: false,
      nao_e_registro_financeiro_persistente: true,
      persistencia: {
        aplicada: false,
        temporaria_em_memoria: true,
        registro_financeiro_persistente: false,
        desenho: DESENHO_PERSISTENCIA_FUTURA
      }
    };
  }

  // Caminho operacional/comercial: EST Destaxa real sem sessão TEF-28 / GO TEF-37.
  if (body.confirmar_operador !== true) {
    return {
      sucesso: false,
      cancelConfirmed: false,
      estado: ESTADOS_PERSISTENTES_EST.NAO_SOLICITADO,
      estado_rotulo: ROTULOS_ESTADO_PDV[ESTADOS_PERSISTENTES_EST.NAO_SOLICITADO],
      codigo: 'DESTAXA_EST_CONFIRMACAO_OPERADOR_OBRIGATORIA',
      mensagem: 'Confirmação explícita do operador é obrigatória antes do EST operacional.',
      gate,
      dll_chamada: false,
      venda_cancelada: false
    };
  }

  const { venda, tef } = await carregarVinculoVendaTef({
    vendaId: body.venda_id,
    tefTransacaoId: body.tef_transacao_id
  });

  if (!tef) {
    return {
      sucesso: false,
      cancelConfirmed: false,
      estado: ESTADOS_PERSISTENTES_EST.NAO_LOCALIZADA,
      estado_rotulo: ROTULOS_ESTADO_PDV[ESTADOS_PERSISTENTES_EST.NAO_LOCALIZADA],
      codigo: 'DESTAXA_EST_TEF_NAO_LOCALIZADA',
      mensagem: 'TEF original não localizada para o EST operacional.',
      gate,
      dll_chamada: false,
      venda_cancelada: false
    };
  }

  if (Number(tef.reversao_executada) === 1) {
    return {
      sucesso: false,
      cancelConfirmed: true,
      estado: ESTADOS_PERSISTENTES_EST.JA_REALIZADO,
      estado_rotulo: ROTULOS_ESTADO_PDV[ESTADOS_PERSISTENTES_EST.JA_REALIZADO],
      codigo: 'DESTAXA_EST_JA_REALIZADO',
      mensagem: 'EST já confirmado nesta TEF (reversao_executada=1) — não iniciar novamente.',
      gate,
      dll_chamada: false,
      venda_cancelada: false,
      tef_transacao_id: tef.id
    };
  }

  const statusTef = String(tef.status || '').trim().toLowerCase();
  if (statusTef !== 'aprovado') {
    return {
      sucesso: false,
      cancelConfirmed: false,
      estado: ESTADOS_PERSISTENTES_EST.NAO_SOLICITADO,
      estado_rotulo: ROTULOS_ESTADO_PDV[ESTADOS_PERSISTENTES_EST.NAO_SOLICITADO],
      codigo: 'DESTAXA_EST_TEF_NAO_APROVADA',
      mensagem: `TEF ${tef.id} não está aprovada (status=${tef.status}).`,
      gate,
      dll_chamada: false,
      venda_cancelada: false
    };
  }

  if (String(tef.tipo || '').toLowerCase().includes('pix') && !homologacaoDiaHabilitada()) {
    return {
      sucesso: false,
      cancelConfirmed: false,
      estado: ESTADOS_PERSISTENTES_EST.NAO_SOLICITADO,
      estado_rotulo: ROTULOS_ESTADO_PDV[ESTADOS_PERSISTENTES_EST.NAO_SOLICITADO],
      codigo: 'DESTAXA_EST_PIX_USE_DEVOLUCAO',
      mensagem: 'PIX usa devolução oficial (caminho TEF-28 / devolução), não EST cartão operacional.',
      gate,
      dll_chamada: false,
      venda_cancelada: false
    };
  }

  const ehPixTef = String(tef.tipo || '').toLowerCase().includes('pix');
  const autorizacaoEst = body.autorizacao || tef.autorizacao
    || ((homologacaoDiaHabilitada() && ehPixTef) ? (tef.nsu || 'PIX') : null);
  const avaliacao = avaliarPedidoCancelamento({
    nsu: body.transacao_nsu || tef.nsu,
    autorizacao: autorizacaoEst,
    valor: body.transacao_valor != null ? body.transacao_valor : tef.valor,
    data: body.transacao_data || hojeYmd()
  });
  if (!avaliacao.podeExecutarNoProvedor) {
    return {
      sucesso: false,
      cancelConfirmed: false,
      estado: ESTADOS_PERSISTENTES_EST.NAO_SOLICITADO,
      estado_rotulo: ROTULOS_ESTADO_PDV[ESTADOS_PERSISTENTES_EST.NAO_SOLICITADO],
      codigo: avaliacao.codigo || 'DESTAXA_EST_DADOS_INSUFICIENTES',
      mensagem: avaliacao.mensagem || 'Dados insuficientes para EST operacional (NSU/autorização).',
      gate,
      dll_chamada: false,
      venda_cancelada: false,
      avaliacao
    };
  }

  const driverRes = await resolverDriverEstTef28ServerSide(ctx);
  if (!driverRes.ok || !driverRes.driver) {
    return {
      sucesso: false,
      cancelConfirmed: false,
      estado: ESTADOS_PERSISTENTES_EST.NAO_SOLICITADO,
      estado_rotulo: ROTULOS_ESTADO_PDV[ESTADOS_PERSISTENTES_EST.NAO_SOLICITADO],
      codigo: driverRes.codigo || 'DESTAXA_EST_AMBIENTE_SEM_DRIVER',
      mensagem: driverRes.mensagem || 'Driver Destaxa indisponível para EST operacional.',
      gate,
      dll_chamada: false,
      venda_cancelada: false
    };
  }

  const tefManager = require('../TefManager');
  if (typeof tefManager.executarNoEnvelopeEstHomologacaoTef28 !== 'function') {
    return {
      sucesso: false,
      cancelConfirmed: false,
      estado: ESTADOS_PERSISTENTES_EST.NAO_SOLICITADO,
      estado_rotulo: ROTULOS_ESTADO_PDV[ESTADOS_PERSISTENTES_EST.NAO_SOLICITADO],
      codigo: 'DESTAXA_EST_ENVELOPE_AUSENTE',
      mensagem: 'Envelope TefManager para TX_START EST indisponível.',
      gate,
      dll_chamada: false,
      venda_cancelada: false
    };
  }

  const vendaIdEst = venda?.id || tef.venda_id;
  return tefManager.executarNoEnvelopeEstHomologacaoTef28({
    tefTransacaoId: tef.id,
    vendaId: vendaIdEst
  }, async () => {
    let initClientEst = null;
    if (driverRes.dll_nativa === true) {
      const bridgePre = driverRes.bridge;
      if (!bridgePre || typeof bridgePre.habilitarTransacaoReal !== 'function') {
        return {
          sucesso: false,
          cancelConfirmed: false,
          estado: ESTADOS_PERSISTENTES_EST.NAO_SOLICITADO,
          estado_rotulo: ROTULOS_ESTADO_PDV[ESTADOS_PERSISTENTES_EST.NAO_SOLICITADO],
          codigo: 'DESTAXA_EST_ENABLE_REAL_AUSENTE',
          mensagem: 'Native Host Bridge sem ENABLE_REAL — EST operacional bloqueado.',
          gate: statusBloqueioPdv(),
          dll_chamada: false,
          venda_cancelada: false
        };
      }

      initClientEst = await garantirInitClientDestaxaParaEst(bridgePre, {
        ambienteTesteHomologacao: ctx.ambienteTesteHomologacao === true,
        pularVerificacaoVsPague: ctx.pularVerificacaoVsPague === true,
        sdkDetector: ctx.sdkDetector || null,
        configClient: ctx.configClient || bridgePre.config || null
      });
      if (!initClientEst.ok) {
        return {
          sucesso: false,
          cancelConfirmed: false,
          estado: ESTADOS_PERSISTENTES_EST.NAO_SOLICITADO,
          estado_rotulo: ROTULOS_ESTADO_PDV[ESTADOS_PERSISTENTES_EST.NAO_SOLICITADO],
          codigo: initClientEst.codigo || 'DESTAXA_CLIENT_INIT_FAILED',
          mensagem: initClientEst.mensagem || 'INIT_CLIENT Destaxa falhou — EST operacional bloqueado.',
          gate: statusBloqueioPdv(),
          dll_chamada: false,
          venda_cancelada: false,
          init_client: initClientEst
        };
      }

      const valorCentavos = tef.valor != null
        ? Math.round(Number(tef.valor) * 100)
        : 0;
      const permitOp = mintPermitEstornoOperacional({
        valorCentavos,
        tipoPdv: tef.tipo || 'cartao_debito',
        tefTransacaoId: tef.id,
        vendaId: vendaIdEst
      });
      const habilitacao = await bridgePre.habilitarTransacaoReal({
        exceptionalPermit: permitOp
      });
      if (!habilitacao || habilitacao.sucesso !== true) {
        return {
          sucesso: false,
          cancelConfirmed: false,
          estado: ESTADOS_PERSISTENTES_EST.NAO_SOLICITADO,
          estado_rotulo: ROTULOS_ESTADO_PDV[ESTADOS_PERSISTENTES_EST.NAO_SOLICITADO],
          codigo: habilitacao?.codigo || 'DESTAXA_EST_ENABLE_REAL_RECUSADO',
          mensagem: habilitacao?.mensagem || 'ENABLE_REAL recusado para EST operacional.',
          gate: statusBloqueioPdv(),
          dll_chamada: false,
          venda_cancelada: false,
          init_client: initClientEst,
          enable_real: habilitacao || null
        };
      }
    }

    const pedido = {
      transacao_data: body.transacao_data || hojeYmd(),
      transacao_nsu: tef.nsu,
      transacao_valor: tef.valor,
      autorizacao: autorizacaoEst,
      tef_transacao_id: tef.id,
      venda_id: vendaIdEst
    };

    const ciclo = await executarCicloEst(pedido, {
      permitirSimulacao: false,
      driver: driverRes.driver,
      tefOriginal: tef,
      vendaId: vendaIdEst,
      nsuEsperado: tef.nsu,
      valorEsperado: tef.valor,
      estornoAnteriorNaoResolvido: body.estorno_anterior_nao_resolvido === true
    });

    if (ciclo.cancelConfirmed === true) {
      await persistirEstornoFinanceiroConfirmadoNaTef(tef, {
        motivo: 'EST operacional confirmado (finaliza 0=00)',
        caminho: 'estorno_operacional'
      });
    }

    const dllChamada = driverRes.dll_nativa === true
      && ciclo.execucaoRealRecusada !== true
      && Array.isArray(ciclo.passos)
      && ciclo.passos.length > 0;

    return {
      sucesso: ciclo.sucesso === true,
      cancelConfirmed: ciclo.cancelConfirmed === true,
      estado: ciclo.estado,
      estado_rotulo: ROTULOS_ESTADO_PDV[ciclo.estado] || ciclo.estado,
      financialState: ciclo.financialState,
      codigo: ciclo.codigo,
      mensagem: ciclo.mensagem,
      mensagens_client: (ciclo.passos || [])
        .map((p) => {
          const m = String(p.saida || '').match(/mensagem=([^;]*)/i);
          return m ? {
            api: p.api,
            codigo: p.codigo,
            mensagem: m[1],
            intermediaria: p.codigo === '99',
            nao_e_aprovacao: p.codigo === '99'
          } : null;
        })
        .filter(Boolean),
      gate: statusBloqueioPdv({
        venda_id: vendaIdEst,
        tef_transacao_id: tef.id,
        modalidade: tef.tipo
      }),
      dll_chamada: dllChamada,
      dll_chamada_financeira: dllChamada,
      modo: 'operacional',
      caminho: 'operacional',
      autorizacao_seguranca: true,
      execucao_financeira: true,
      driver_fonte: driverRes.fonte,
      venda_cancelada: false,
      cancelamento_fiscal_automatico: false,
      tef_transacao_id: tef.id,
      venda_id: vendaIdEst,
      vinculo: {
        tef_transacao_id_original: tef.id,
        venda_id: vendaIdEst,
        nsu_original: tef.nsu,
        autorizacao_original: tef.autorizacao
      },
      passos: ciclo.passos,
      init_client: initClientEst,
      est_executado: dllChamada,
      crt_chamada: false
    };
  });
}

function obterTentativaMock(id) {
  const row = tentativasMockMemoria.get(String(id)) || null;
  if (!row) return null;
  return {
    ...row,
    temporario_em_memoria: true,
    registro_financeiro_persistente: false,
    nao_e_registro_financeiro_persistente: true
  };
}

function limparTentativasMock() {
  tentativasMockMemoria.clear();
}

function normalizarRetornoBridgeParaCicloEst(out) {
  if (!out || typeof out !== 'object') {
    return { codigo: 'FF', saida: '' };
  }
  return {
    ...out,
    codigo: String(out.codigo || out.codigoDestaxa || out.resultado || out.resultCode || '').trim(),
    saida: out.saida != null
      ? String(out.saida)
      : (out.output != null ? String(out.output) : '')
  };
}

function montarCamposEstDoPedido(pedido = {}) {
  const dto = pedido.pedido && typeof pedido.pedido === 'object' ? pedido.pedido : {};
  const campos = {};
  if (dto.transacao_data) campos.transacao_data = dto.transacao_data;
  if (dto.transacao_nsu) campos.transacao_nsu = dto.transacao_nsu;
  if (dto.transacao_valor) campos.transacao_valor = dto.transacao_valor;
  if (Object.keys(campos).length) return campos;

  const { parseParametrosDestaxa } = require('./destaxaProtocolo');
  const parseados = parseParametrosDestaxa(pedido.entrada || '');
  if (parseados.transacao_data) campos.transacao_data = parseados.transacao_data;
  if (parseados.transacao_nsu) campos.transacao_nsu = parseados.transacao_nsu;
  if (parseados.transacao_valor) campos.transacao_valor = parseados.transacao_valor;
  return campos;
}

/**
 * Driver EST no contrato do ciclo (`inicia/continua/finaliza` com objeto).
 * Fonte oficial: DestaxaHostBridge (Native Host) ou exports in-process.
 */
function criarDriverEstFromBridge(bridge) {
  if (!bridge) return null;

  const nativo = bridge._nativo || bridge.nativo || null;
  const exportsNativos = nativo && nativo.exports ? nativo.exports : null;
  if (exportsNativos && typeof exportsNativos.iniciaTransacaoDestaxa === 'function') {
    const { criarDriverTransacaoNativo } = require('./DestaxaNativeBridge');
    const nativoDriver = criarDriverTransacaoNativo(exportsNativos);
    return {
      tipo: 'destaxa_tef28_est_inprocess',
      fonte: 'native_bridge_inprocess',
      iniciaTransacaoDestaxa(pedido = {}) {
        const operacao = pedido.operacao || require('./destaxaConstantes').OPERACOES.EST;
        const entrada = typeof pedido.entrada === 'string' ? pedido.entrada : '';
        return normalizarRetornoBridgeParaCicloEst(
          nativoDriver.iniciaTransacaoDestaxa(operacao, entrada)
        );
      },
      continuaTransacaoDestaxa(pedido = {}) {
        const entrada = typeof pedido.entrada === 'string' ? pedido.entrada : '';
        return normalizarRetornoBridgeParaCicloEst(
          nativoDriver.continuaTransacaoDestaxa(entrada)
        );
      },
      finalizaTransacaoDestaxa(pedido = {}) {
        const conf = pedido && typeof pedido === 'object' && Object.prototype.hasOwnProperty.call(pedido, 'confirmacao')
          ? pedido.confirmacao
          : pedido;
        return normalizarRetornoBridgeParaCicloEst(
          nativoDriver.finalizaTransacaoDestaxa(conf)
        );
      }
    };
  }

  if (typeof bridge.iniciarTransacaoDestaxa !== 'function'
    || typeof bridge.continuarTransacaoDestaxa !== 'function'
    || typeof bridge.finalizarTransacaoDestaxa !== 'function') {
    return null;
  }

  const { OPERACOES } = require('./destaxaConstantes');
  return {
    tipo: 'destaxa_tef28_est_host',
    fonte: 'native_host_bridge',
    async iniciaTransacaoDestaxa(pedido = {}) {
      const operacao = pedido.operacao || OPERACOES.EST;
      const campos = montarCamposEstDoPedido(pedido);
      const transactionId = pedido.transactionId != null
        ? pedido.transactionId
        : (pedido.pedido && pedido.pedido.tef_transacao_id != null
          ? pedido.pedido.tef_transacao_id
          : null);
      const out = await bridge.iniciarTransacaoDestaxa(operacao, campos, {
        transactionId: transactionId != null ? String(transactionId) : null
      });
      return normalizarRetornoBridgeParaCicloEst(out);
    },
    async continuaTransacaoDestaxa(pedido = {}) {
      const resposta = typeof pedido.entrada === 'string' ? pedido.entrada : (pedido.resposta || '');
      const out = await bridge.continuarTransacaoDestaxa(resposta, {
        transactionId: pedido.transactionId != null ? String(pedido.transactionId) : null
      });
      return normalizarRetornoBridgeParaCicloEst(out);
    },
    async finalizaTransacaoDestaxa(pedido = {}) {
      const conf = pedido && typeof pedido === 'object' && Object.prototype.hasOwnProperty.call(pedido, 'confirmacao')
        ? pedido.confirmacao
        : pedido;
      const out = await bridge.finalizarTransacaoDestaxa(conf, {
        transactionId: pedido && pedido.transactionId != null ? String(pedido.transactionId) : null
      });
      return normalizarRetornoBridgeParaCicloEst(out);
    }
  };
}

/**
 * Obtém bridge Destaxa do adapter real via Native Host compartilhado (mesmo CRT).
 */
async function tentarObterBridgeDestaxaServerSide() {
  try {
    const { obterAdapter } = require('../tefFactory');
    const { obterClienteCompartilhado } = require('./DestaxaNativeHostClient');
    const adapter = await obterAdapter({
      adapterOpcoes: {
        executionMode: 'native-host',
        hostClient: obterClienteCompartilhado()
      }
    });
    if (adapter && adapter.bridge) {
      return { bridge: adapter.bridge, adapter };
    }
  } catch (_) { /* ignore */ }
  return { bridge: null, adapter: null };
}

/**
 * Diagnóstico de prontidão do bootstrap de segurança para TX_START EST.
 * Usa o envelope oficial TefManager (TEF-35). Sem TX_START / sem DLL financeira
 * quando sincronizarHost=false (padrão nos testes).
 */
async function diagnosticarProntidaoSegurancaEstTef28({
  tef_transacao_id = null,
  sincronizarHost = false,
  linhaTransacaoOverride = null,
  jaNoEnvelope = false
} = {}) {
  const tefId = tef_transacao_id != null ? String(tef_transacao_id) : null;
  try {
    const tefManager = require('../TefManager');
    if (typeof tefManager.diagnosticarAutorizacaoTxStartEstTef28 === 'function') {
      const diag = await tefManager.diagnosticarAutorizacaoTxStartEstTef28({
        tefTransacaoId: tefId,
        sincronizarHost: sincronizarHost === true,
        linhaTransacaoOverride,
        jaNoEnvelope: jaNoEnvelope === true
      });
      return {
        autorizavel: diag.autorizavel === true,
        emExecucao: diag.contextoTefManagerRegistrado === true,
        contextoTefManagerRegistrado: diag.contextoTefManagerRegistrado === true,
        intentAutorizado: diag.intentAutorizado === true,
        txStartAutorizado: diag.txStartAutorizado === true,
        intentTransactionId: diag.transactionId || tefId,
        allowedOperations: diag.allowedOperations || null,
        purpose: diag.purpose || null,
        hostBootstrap: diag.hostBootstrap || null,
        motivo: diag.motivo || diag.mensagem || null,
        tx_start_enviado: false,
        dll_chamada_financeira: false
      };
    }
    return {
      autorizavel: false,
      emExecucao: false,
      contextoTefManagerRegistrado: false,
      intentAutorizado: false,
      txStartAutorizado: false,
      intentTransactionId: null,
      allowedOperations: null,
      motivo: 'TefManager sem diagnosticarAutorizacaoTxStartEstTef28.',
      tx_start_enviado: false,
      dll_chamada_financeira: false
    };
  } catch (error) {
    return {
      autorizavel: false,
      emExecucao: false,
      contextoTefManagerRegistrado: false,
      intentAutorizado: false,
      txStartAutorizado: false,
      intentTransactionId: null,
      allowedOperations: null,
      motivo: error.message || 'Falha ao inspecionar TefManager.',
      tx_start_enviado: false,
      dll_chamada_financeira: false
    };
  }
}

/**
 * Diagnóstico de disponibilidade do driver EST (sem TX financeira / sem EST).
 * STATUS (+ LOAD opcional não financeiro). Nunca inicia/continua/finaliza.
 */
async function diagnosticarDisponibilidadeDriverEstTef28(ctx = {}) {
  const out = {
    ok: false,
    bridgeDisponivel: false,
    bridgeConectado: false,
    execucaoNativa: null,
    nativeHostEstado: null,
    dllLoaded: false,
    causaDllLoadedFalse: null,
    loadDiagnostico: null,
    exportsValid: false,
    exports: null,
    dllPath: null,
    driverResolvido: false,
    fonteDriver: null,
    contratoEst: null,
    contratoEstDisponivel: false,
    driverProntoParaEst: false,
    segurancaTxStart: null,
    diagnosticoHost: null,
    permitLedger: null,
    codigo: null,
    mensagem: null,
    dll_chamada_financeira: false,
    est_executado: false,
    crt_chamada: false,
    origem: 'runtime'
  };

  try {
    let bridge = ctx.bridgeDestaxaServerSide || null;
    let adapter = null;
    if (!bridge) {
      const got = await tentarObterBridgeDestaxaServerSide();
      bridge = got.bridge;
      adapter = got.adapter;
    }
    out.bridgeDisponivel = Boolean(bridge);
    out.bridgeConectado = Boolean(bridge);
    out.execucaoNativa = adapter && adapter.execucaoNativa
      ? adapter.execucaoNativa
      : (bridge && bridge._nativo ? 'in-process' : (bridge ? 'native-host' : null));
    out.fonteDriver = out.execucaoNativa === 'native-host' ? 'native_host_bridge' : out.fonteDriver;

    try {
      const { obterClienteCompartilhado } = require('./DestaxaNativeHostClient');
      const client = obterClienteCompartilhado();
      out.nativeHostEstado = client && client._estado ? client._estado : null;
    } catch (_) {
      out.nativeHostEstado = null;
    }

    if (!bridge) {
      out.codigo = 'TEF28_EST_AMBIENTE_SEM_DRIVER';
      out.mensagem = 'Bridge Destaxa server-side ausente (adapter/host).';
      out.causaDllLoadedFalse = 'bridge_ausente';
      return out;
    }

    const lerDiag = async () => {
      if (typeof bridge.getDiagnostics === 'function') {
        out.diagnosticoHost = await bridge.getDiagnostics();
        out.dllLoaded = out.diagnosticoHost?.dllLoaded === true;
        out.exportsValid = out.diagnosticoHost?.exportsValid === true;
        out.exports = out.diagnosticoHost?.exports || null;
        out.dllPath = out.diagnosticoHost?.dllPath || null;
      } else if (typeof bridge.isLoaded === 'function') {
        out.dllLoaded = await bridge.isLoaded() === true;
      }
    };

    await lerDiag();

    // LOAD não financeiro: só STATUS/LOAD; nunca TX_START / inicia EST.
    if (!out.dllLoaded && ctx.permitirLoadDiagnostico === true && typeof bridge.load === 'function') {
      try {
        out.loadDiagnostico = await bridge.load();
        await lerDiag();
        if (!out.dllLoaded) {
          out.causaDllLoadedFalse = out.diagnosticoHost?.estado
            || out.loadDiagnostico?.codigo
            || 'load_sem_dllLoaded';
        }
      } catch (error) {
        out.loadDiagnostico = { erro: error.message };
        out.causaDllLoadedFalse = error.message || 'load_falhou';
      }
    } else if (!out.dllLoaded) {
      out.causaDllLoadedFalse = out.diagnosticoHost?.estado
        || (out.nativeHostEstado && out.nativeHostEstado !== 'READY' && out.nativeHostEstado !== 'BUSY'
          ? `host_estado_${out.nativeHostEstado}`
          : 'dll_nao_carregada_no_host_use_load_diagnostico');
    }

    const driver = criarDriverEstFromBridge(bridge);
    out.driverResolvido = Boolean(
      driver
      && typeof driver.iniciaTransacaoDestaxa === 'function'
      && typeof driver.continuaTransacaoDestaxa === 'function'
      && typeof driver.finalizaTransacaoDestaxa === 'function'
    );
    out.fonteDriver = driver ? (driver.fonte || driver.tipo) : out.fonteDriver;
    out.contratoEst = {
      inicia: Boolean(driver && typeof driver.iniciaTransacaoDestaxa === 'function'),
      continua: Boolean(driver && typeof driver.continuaTransacaoDestaxa === 'function'),
      finaliza: Boolean(driver && typeof driver.finalizaTransacaoDestaxa === 'function')
    };
    out.contratoEstDisponivel = out.contratoEst.inicia
      && out.contratoEst.continua
      && out.contratoEst.finaliza;

    out.segurancaTxStart = await diagnosticarProntidaoSegurancaEstTef28({
      tef_transacao_id: ctx.tef_transacao_id,
      sincronizarHost: ctx.sincronizarHostSeguranca === true,
      linhaTransacaoOverride: ctx.linhaTransacaoOverride || null
    });

    // Relê estado após bootstrap (pode ter reiniciado CRASHED→READY).
    try {
      const { obterClienteCompartilhado } = require('./DestaxaNativeHostClient');
      const client = obterClienteCompartilhado();
      out.nativeHostEstado = client && client._estado ? client._estado : out.nativeHostEstado;
    } catch (_) { /* mantém valor anterior */ }

    try {
      const { inspecionarSessaoTef28, FASES } = require('./destaxaHomologacaoTef28Ativacao');
      const snap = inspecionarSessaoTef28();
      const slot = snap?.sessao?.slots?.['TEF27-DEBITO'] || null;
      const faseEst = slot?.fases?.[FASES.EST] || slot?.fases?.EST || null;
      out.permitLedger = slot
        ? {
          slotId: slot.slotId,
          estado: slot.estado,
          vendaId: slot.vendaId,
          tefTransacaoId: slot.tefTransacaoId,
          estStatus: faseEst?.status || null,
          estResultado: faseEst?.resultado || null,
          estMensagem: faseEst?.resultadoMensagem || null,
          pagamentoStatus: slot.fases?.PAGAMENTO?.status || null
        }
        : null;
    } catch (_) {
      out.permitLedger = null;
    }

    out.contextoTefManagerRegistrado = out.segurancaTxStart?.contextoTefManagerRegistrado === true;
    out.intentAutorizado = out.segurancaTxStart?.intentAutorizado === true;
    out.txStartAutorizado = out.segurancaTxStart?.txStartAutorizado === true
      || out.segurancaTxStart?.autorizavel === true;

    try {
      const { inspecionarGoEstRealTef37 } = require('./destaxaHomologacaoTef37GoEst');
      out.goEstReal = inspecionarGoEstRealTef37();
      out.autorizacao_seguranca = out.txStartAutorizado === true;
      out.execucao_financeira_autorizada = out.goEstReal?.estado === 'ISSUED';
    } catch (_) {
      out.goEstReal = null;
      out.autorizacao_seguranca = out.txStartAutorizado === true;
      out.execucao_financeira_autorizada = false;
    }

    out.driverProntoParaEst = out.bridgeConectado
      && out.dllLoaded
      && out.contratoEstDisponivel
      && out.txStartAutorizado === true;

    if (out.bridgeConectado && out.dllLoaded && out.contratoEstDisponivel && out.driverProntoParaEst) {
      out.ok = true;
      out.codigo = null;
      out.mensagem = 'Bridge+DLL+contrato EST+intent TefManager+TX_START autorizados (sem EST executado neste diagnóstico).';
      return out;
    }

    if (out.bridgeConectado && out.dllLoaded && out.contratoEstDisponivel) {
      out.ok = false;
      out.codigo = 'TEF28_EST_SEGURANCA_BLOQUEADA';
      out.mensagem = out.segurancaTxStart?.motivo
        || 'DLL e contrato EST ok, mas TX_START EST ainda não autorizado pelo envelope TefManager.';
      return out;
    }

    out.codigo = 'TEF28_EST_AMBIENTE_SEM_DRIVER';
    if (!out.contratoEstDisponivel) {
      out.mensagem = 'Bridge presente, mas contrato EST (inicia/continua/finaliza) não pôde ser montado.';
    } else {
      out.mensagem = `DLL Destaxa não carregada no Native Host (dllLoaded=false; causa=${out.causaDllLoadedFalse || 'desconhecida'}).`;
    }
    return out;
  } catch (error) {
    out.codigo = 'TEF28_EST_DRIVER_FALHA';
    out.mensagem = error.message || 'Falha no diagnóstico do driver EST.';
    out.causaDllLoadedFalse = error.message || 'excecao';
    return out;
  }
}

/**
 * TEF-38 — garante LOAD + INIT_CLIENT=00 antes de ENABLE_REAL no EST.
 * Não chama TX_START / iniciaTransacaoDestaxa / ciclo financeiro.
 * Se Client já estiver CLIENT_INITIALIZED com código 00, não reinsere INIT.
 */
async function garantirInitClientDestaxaParaEst(bridge, ctx = {}) {
  const { CODIGO_CLIENT_OK, ERROS } = require('./destaxaConstantes');
  const ordem = [];

  if (!bridge) {
    return {
      ok: false,
      codigo: 'TEF37_BRIDGE_AUSENTE',
      mensagem: 'Bridge Destaxa ausente para INIT_CLIENT do EST.',
      ordem,
      initPulado: false,
      dll_chamada_financeira: false,
      est_executado: false,
      crt_chamada: false
    };
  }

  // 1) Native Host READY (BUSY também aceito: host vivo em operação).
  let hostEstado = null;
  if (typeof bridge.getHostStatus === 'function') {
    const hs = await bridge.getHostStatus();
    if (hs && hs.disponivel === false) {
      return {
        ok: false,
        codigo: 'TEF37_HOST_INDISPONIVEL',
        mensagem: hs.erro?.mensagem || hs.erro?.code || 'Native Host indisponível.',
        ordem,
        initPulado: false,
        dll_chamada_financeira: false,
        est_executado: false,
        crt_chamada: false
      };
    }
    hostEstado = hs?.estado || null;
  }
  if (!hostEstado && bridge.client && typeof bridge.client.getEstado === 'function') {
    try {
      hostEstado = bridge.client.getEstado()?.estado || null;
    } catch (_) { /* ignore */ }
  }
  if (hostEstado && hostEstado !== 'READY' && hostEstado !== 'BUSY') {
    return {
      ok: false,
      codigo: 'TEF37_HOST_NAO_READY',
      mensagem: `Native Host não está READY (estado=${hostEstado}).`,
      ordem: [...ordem, { passo: 'host_ready', ok: false, estado: hostEstado }],
      initPulado: false,
      dll_chamada_financeira: false,
      est_executado: false,
      crt_chamada: false
    };
  }
  ordem.push({ passo: 'host_ready', ok: true, estado: hostEstado || 'ok' });

  // 2) V$PagueClient ativo (pulável só em harness de teste explícito).
  if (ctx.ambienteTesteHomologacao !== true && ctx.pularVerificacaoVsPague !== true) {
    // sdkDetector.js exporta instância singleton (não a classe) — nunca usar `new`.
    const detector = ctx.sdkDetector || require('../sdkDetector');
    const vs = detector && typeof detector.detectarVsPagueClient === 'function'
      ? detector.detectarVsPagueClient()
      : { detectado: false, executando: false };
    if (!vs.detectado || !vs.executando) {
      return {
        ok: false,
        codigo: ERROS.DESTAXA_VSPAGUE_INDISPONIVEL,
        mensagem: 'V$PagueClient não está ativo — INIT_CLIENT/EST bloqueados.',
        vspague: vs,
        ordem: [...ordem, { passo: 'vspague', ok: false }],
        initPulado: false,
        dll_chamada_financeira: false,
        est_executado: false,
        crt_chamada: false
      };
    }
    ordem.push({ passo: 'vspague', ok: true, pid: vs.pid || null });
  } else {
    ordem.push({ passo: 'vspague', pulado: true });
  }

  // 3) LOAD se necessário (não é TX financeira).
  let diag = typeof bridge.getDiagnostics === 'function'
    ? await bridge.getDiagnostics()
    : {};
  if (diag.dllLoaded !== true) {
    if (typeof bridge.load !== 'function') {
      return {
        ok: false,
        codigo: 'TEF28_EST_AMBIENTE_SEM_DRIVER',
        mensagem: 'Bridge sem LOAD e DLL não carregada.',
        ordem: [...ordem, { passo: 'load', ok: false }],
        initPulado: false,
        dll_chamada_financeira: false,
        est_executado: false,
        crt_chamada: false
      };
    }
    const carga = await bridge.load();
    ordem.push({
      passo: 'load',
      acao: 'executar',
      sucesso: !(carga && carga.sucesso === false)
    });
    if (carga && carga.sucesso === false) {
      return {
        ok: false,
        codigo: carga.codigo || ERROS.DESTAXA_DLL_LOAD_FAILED,
        mensagem: carga.mensagem || 'Falha no LOAD da DLL Destaxa.',
        ordem,
        initPulado: false,
        dll_chamada_financeira: false,
        est_executado: false,
        crt_chamada: false
      };
    }
    diag = typeof bridge.getDiagnostics === 'function'
      ? await bridge.getDiagnostics()
      : diag;
  } else {
    ordem.push({ passo: 'load', ja_carregado: true });
  }
  if (diag.dllLoaded !== true) {
    return {
      ok: false,
      codigo: 'TEF28_EST_AMBIENTE_SEM_DRIVER',
      mensagem: 'DLL Destaxa não carregada no Native Host após LOAD.',
      ordem,
      diagnostico: diag,
      initPulado: false,
      dll_chamada_financeira: false,
      est_executado: false,
      crt_chamada: false
    };
  }

  // 4) INIT_CLIENT — exige 00; não duplica se já inicializado.
  const codigoJa = String(diag.clientResultCode || diag.ultimoCodigoClient || '');
  if (diag.clientInitialized === true && codigoJa === CODIGO_CLIENT_OK) {
    ordem.push({
      passo: 'init_client',
      pulado: true,
      motivo: 'ja_inicializado',
      codigo: CODIGO_CLIENT_OK
    });
    return {
      ok: true,
      codigo: CODIGO_CLIENT_OK,
      initPulado: true,
      ordem,
      diagnostico: diag,
      dll_chamada_financeira: false,
      est_executado: false,
      crt_chamada: false
    };
  }

  if (typeof bridge.iniciarClient !== 'function') {
    return {
      ok: false,
      codigo: 'TEF37_INIT_CLIENT_AUSENTE',
      mensagem: 'Bridge sem iniciarClient — não é possível INIT_CLIENT oficial.',
      ordem,
      initPulado: false,
      dll_chamada_financeira: false,
      est_executado: false,
      crt_chamada: false
    };
  }

  const init = await bridge.iniciarClient(bridge.config || ctx.configClient || {});
  diag = typeof bridge.getDiagnostics === 'function'
    ? await bridge.getDiagnostics()
    : diag;
  const codigoInit = String(
    init?.codigo
    || init?.clientResultCode
    || (diag && (diag.clientResultCode || diag.ultimoCodigoClient))
    || ''
  );
  const initOk = init
    && init.sucesso === true
    && codigoInit === CODIGO_CLIENT_OK
    && (diag.clientInitialized === true || init.estado === 'CLIENT_INITIALIZED');

  if (!initOk) {
    ordem.push({
      passo: 'init_client',
      ok: false,
      codigo: codigoInit || init?.codigo || null
    });
    return {
      ok: false,
      codigo: init?.codigo || ERROS.DESTAXA_CLIENT_INIT_FAILED,
      mensagem: init?.mensagem
        || `INIT_CLIENT não retornou 00/CLIENT_INITIALIZED (codigo=${codigoInit || '—'}).`,
      ordem,
      init,
      diagnostico: diag,
      initPulado: false,
      dll_chamada_financeira: false,
      est_executado: false,
      crt_chamada: false
    };
  }

  ordem.push({ passo: 'init_client', ok: true, codigo: CODIGO_CLIENT_OK });
  return {
    ok: true,
    codigo: CODIGO_CLIENT_OK,
    initPulado: false,
    ordem,
    init,
    diagnostico: diag,
    dll_chamada_financeira: false,
    est_executado: false,
    crt_chamada: false
  };
}

/**
 * TEF-29/33 — resolve driver EST somente no servidor.
 * - Harness de teste: ctx.ambienteTesteHomologacao + driverEst (nunca do body).
 * - Produção: DestaxaHostBridge (mesmo Native Host do CRT) ou exports in-process.
 */
async function resolverDriverEstTef28ServerSide(ctx = {}) {
  if (ctx.ambienteTesteHomologacao === true) {
    if (!ctx.driverEst || typeof ctx.driverEst.iniciaTransacaoDestaxa !== 'function') {
      return {
        ok: false,
        codigo: 'TEF28_EST_DRIVER_TESTE_AUSENTE',
        mensagem: 'Harness TEF-28 sem driverEst de teste.',
        driver: null,
        fonte: null
      };
    }
    return {
      ok: true,
      driver: ctx.driverEst,
      bridge: ctx.bridgeDestaxaServerSide || null,
      fonte: 'teste_homologacao',
      // Permite testes mockarem LOAD→INIT→ENABLE_REAL sem DLL real.
      dll_nativa: ctx.simularDllNativaEst === true
    };
  }

  try {
    let bridge = ctx.bridgeDestaxaServerSide || null;
    if (!bridge) {
      const got = await tentarObterBridgeDestaxaServerSide();
      bridge = got.bridge;
    }
    if (!bridge) {
      return {
        ok: false,
        codigo: 'TEF28_EST_AMBIENTE_SEM_DRIVER',
        mensagem: 'Bridge Destaxa server-side indisponível — permit não consumido; sem DLL.',
        driver: null,
        fonte: null
      };
    }

    // Garante LOAD no Native Host se ainda não carregou (não inicia EST/CRT).
    let dllLoaded = false;
    if (typeof bridge.isLoaded === 'function') {
      dllLoaded = await bridge.isLoaded() === true;
      if (!dllLoaded && typeof bridge.load === 'function') {
        await bridge.load();
        dllLoaded = await bridge.isLoaded() === true;
      }
    } else if (bridge._nativo && bridge._nativo.exports) {
      dllLoaded = true;
    }

    const driver = criarDriverEstFromBridge(bridge);
    if (!driver
      || typeof driver.iniciaTransacaoDestaxa !== 'function'
      || typeof driver.continuaTransacaoDestaxa !== 'function'
      || typeof driver.finalizaTransacaoDestaxa !== 'function') {
      return {
        ok: false,
        codigo: 'TEF28_EST_AMBIENTE_SEM_DRIVER',
        mensagem: 'Driver EST Destaxa indisponível no servidor — permit não consumido; sem DLL.',
        driver: null,
        fonte: null
      };
    }

    if (!dllLoaded) {
      return {
        ok: false,
        codigo: 'TEF28_EST_AMBIENTE_SEM_DRIVER',
        mensagem: 'DestaxaHostBridge acessível, mas DLL não carregada no Native Host — permit não consumido.',
        driver: null,
        fonte: driver.fonte || null
      };
    }

    return {
      ok: true,
      driver,
      bridge,
      fonte: driver.fonte || 'destaxa_server_bridge',
      dll_nativa: true,
      dllLoaded: true
    };
  } catch (error) {
    return {
      ok: false,
      codigo: 'TEF28_EST_DRIVER_FALHA',
      mensagem: error.message || 'Falha ao resolver driver EST TEF-28.',
      driver: null,
      fonte: null
    };
  }
}

function valorTefEhHomologacaoValido(tef) {
  if (!tef) return false;
  const centavos = tef.valor != null ? Math.round(Number(tef.valor) * 100) : null;
  // TEF-HML-VALOR-01 — EST acompanha o valor original (positivo); sem teto R$1,00.
  const { ehValorHomologacaoCentavosValido } = require('./destaxaConstantes');
  return ehValorHomologacaoCentavosValido(centavos);
}

function tefAprovadaParaEstTef28(tef, vendaIdEsperada) {
  if (!tef) {
    return { ok: false, codigo: 'TEF28_TEF_NAO_LOCALIZADA', mensagem: 'TEF original não localizada.' };
  }
  const status = String(tef.status || '').trim().toLowerCase();
  if (status !== 'aprovado') {
    return {
      ok: false,
      codigo: 'TEF28_TEF_NAO_APROVADA',
      mensagem: `TEF ${tef.id} não está aprovada (status=${tef.status}).`
    };
  }
  if (Number(tef.venda_id) !== Number(vendaIdEsperada)) {
    return {
      ok: false,
      codigo: 'TEF28_TEF_VENDA_DIVERGENTE',
      mensagem: 'TEF não vinculada à venda do slot TEF-28.'
    };
  }
  if (!valorTefEhHomologacaoValido(tef)) {
    return {
      ok: false,
      codigo: 'TEF28_VALOR_FORA_DO_ESCOPO',
      mensagem: 'EST TEF-28 exige TEF original com valor positivo válido (centavos inteiros).'
    };
  }
  return { ok: true };
}

/**
 * TEF-28/29 — EST Destaxa via permit tipado (sem ligar flag comercial global).
 * Só entra com ctx.origemTef28Autenticada === true (rota autenticada).
 * NÃO confia em forcar_real / modo / executarCicloReal do body.
 *
 * TEF-29: decide ciclo real server-side; consome permit só com driver resolvido;
 * confirmação financeira só com 00 + finaliza(0)=00.
 */
async function iniciarEstornoHomologacaoTef28(body = {}, ctx = {}) {
  if (ctx.origemTef28Autenticada !== true) {
    return {
      sucesso: false,
      cancelConfirmed: false,
      codigo: 'TEF28_ORIGEM_NAO_AUTENTICADA',
      mensagem: 'EST TEF-28 exige rota autenticada (origemTef28Autenticada).',
      dll_chamada: false,
      venda_cancelada: false
    };
  }

  const {
    avaliarCaminhoEstTef28,
    consumirPermitFaseTef28Atomico,
    restaurarPermitEstPreTxAtomico,
    registrarResultadoFaseTef28,
    detectarContornoCliente,
    FASES,
    ehTefProibida
  } = require('./destaxaHomologacaoTef28Ativacao');
  const { VALOR_HOMOLOGACAO_CENTAVOS } = require('./destaxaConstantes');

  // Contorno pelo payload (inclui executarCicloReal / driver injetado pelo cliente).
  if (rejeitarContornoReal(body) || detectarContornoCliente(body)) {
    return {
      sucesso: false,
      cancelConfirmed: false,
      codigo: 'DESTAXA_EST_CONTORNO_RECUSADO',
      mensagem: 'Contorno por payload recusado no EST TEF-28/29 (inclui executarCicloReal/modo/driver).',
      dll_chamada: false,
      venda_cancelada: false,
      autorizacao_financeira_via_payload: false
    };
  }

  // Ignorar qualquer tentativa de armar ciclo via body (mesmo se detectarContorno falhar).
  if (Object.prototype.hasOwnProperty.call(body, 'executarCicloReal')
    || Object.prototype.hasOwnProperty.call(body, 'executar_ciclo_real')
    || Object.prototype.hasOwnProperty.call(body, 'permitirExecucaoEstReal')
    || Object.prototype.hasOwnProperty.call(body, 'permitir_execucao_est_real')) {
    return {
      sucesso: false,
      cancelConfirmed: false,
      codigo: 'TEF28_CONTORNO_CLIENTE_RECUSADO',
      mensagem: 'Flags financeiras no payload não autorizam EST — decisão exclusiva do servidor (TEF-37 GO).',
      dll_chamada: false
    };
  }

  const elegivel = avaliarCaminhoEstTef28({
    slot_id: body.slot_id,
    confirmacao_manual_operador: body.confirmacao_manual_operador,
    modalidade: body.modalidade
  });
  if (!elegivel.aplicavel) {
    return {
      sucesso: false,
      cancelConfirmed: false,
      codigo: elegivel.codigo,
      mensagem: elegivel.mensagem,
      dll_chamada: false,
      venda_cancelada: false
    };
  }

  const tefId = body.tef_transacao_id != null
    ? Number(body.tef_transacao_id)
    : elegivel.tefTransacaoId;
  const vendaCtxEst = body.venda_id != null ? Number(body.venda_id) : elegivel.vendaId;
  if (tefId == null || ehTefProibida(tefId, vendaCtxEst)) {
    return {
      sucesso: false,
      cancelConfirmed: false,
      codigo: tefId == null ? 'TEF28_TEF_NAO_VINCULADA' : 'TEF28_TEF_PROIBIDA',
      mensagem: tefId == null ? 'tef_transacao_id obrigatório.' : 'Par TEF/venda histórico proibido (TEF-27).',
      dll_chamada: false
    };
  }
  if (Number(tefId) !== Number(elegivel.tefTransacaoId)) {
    return {
      sucesso: false,
      cancelConfirmed: false,
      codigo: 'TEF28_TEF_NAO_VINCULADA',
      mensagem: 'tef_transacao_id diverge do vinculado ao slot.',
      dll_chamada: false
    };
  }

  let venda;
  let tef;
  if (ctx.ambienteTesteHomologacao === true && ctx.tefVinculoOverride) {
    venda = ctx.tefVinculoOverride.venda || null;
    tef = ctx.tefVinculoOverride.tef || null;
  } else {
    ({ venda, tef } = await carregarVinculoVendaTef({
      vendaId: elegivel.vendaId,
      tefTransacaoId: tefId
    }));
  }
  const checkTef = tefAprovadaParaEstTef28(tef, elegivel.vendaId);
  if (!checkTef.ok) {
    return {
      sucesso: false,
      cancelConfirmed: false,
      codigo: checkTef.codigo,
      mensagem: checkTef.mensagem,
      dll_chamada: false,
      venda_cancelada: false
    };
  }

  // Decisão server-side: origem autenticada + elegibilidade + gates OFF ⇒ ciclo autorizado.
  // Nunca lê body.executarCicloReal.
  const autorizacaoCicloServerSide = ctx.origemTef28Autenticada === true
    && elegivel.aplicavel === true
    && elegivel.gates
    && elegivel.gates.confirmadoGatesGlobaisOff === true;

  if (!autorizacaoCicloServerSide) {
    return {
      sucesso: false,
      cancelConfirmed: false,
      codigo: 'TEF28_EST_NAO_AUTORIZADO_SERVER',
      mensagem: 'Servidor não autorizou ciclo EST TEF-28.',
      dll_chamada: false
    };
  }

  const driverRes = await resolverDriverEstTef28ServerSide(ctx);
  if (!driverRes.ok || !driverRes.driver) {
    return {
      sucesso: false,
      cancelConfirmed: false,
      codigo: driverRes.codigo || 'TEF28_EST_AMBIENTE_SEM_DRIVER',
      mensagem: driverRes.mensagem,
      dll_chamada: false,
      permit_consumido: false,
      venda_cancelada: false
    };
  }

  // TEF-35 — ciclo sob envelope oficial TefManager (intent+_emExecucao).
  // Permit só após autorização de segurança; testes podem injetar driver sem DLL.
  const tefManager = require('../TefManager');
  if (typeof tefManager.executarNoEnvelopeEstHomologacaoTef28 !== 'function') {
    return {
      sucesso: false,
      cancelConfirmed: false,
      codigo: 'TEF35_ENVELOPE_AUSENTE',
      mensagem: 'TefManager sem envelope EST TEF-28.',
      dll_chamada: false,
      permit_consumido: false,
      venda_cancelada: false
    };
  }

  return tefManager.executarNoEnvelopeEstHomologacaoTef28({
    tefTransacaoId: tefId,
    vendaId: elegivel.vendaId
  }, async () => {
    const seg = await diagnosticarProntidaoSegurancaEstTef28({
      tef_transacao_id: tefId,
      // TEF-36 — `sincronizarHostSeguranca: true` força bootstrap mesmo em harness;
      // padrão de teste (ambienteTeste sem flag) continua sem sync de host.
      sincronizarHost: ctx.sincronizarHostSeguranca === true
        || (ctx.ambienteTesteHomologacao !== true && ctx.sincronizarHostSeguranca !== false),
      jaNoEnvelope: true,
      linhaTransacaoOverride: ctx.tefVinculoOverride?.tef
        ? {
          id: tefId,
          status: ctx.tefVinculoOverride.tef.status || 'aprovado',
          venda_id: ctx.tefVinculoOverride.tef.venda_id
        }
        : (ctx.linhaTransacaoOverride || null)
    });
    if (!seg.autorizavel) {
      return {
        sucesso: false,
        cancelConfirmed: false,
        codigo: 'TEF28_EST_SEGURANCA_BLOQUEADA',
        mensagem: seg.motivo,
        dll_chamada: false,
        dll_chamada_financeira: false,
        permit_consumido: false,
        venda_cancelada: false,
        segurancaTxStart: seg,
        envelope_tef35: true
      };
    }

    // TEF-37 — GO explícito no servidor (ledger ISSUED ou harness). Nunca do body.
    const {
      avaliarGoEstRealTef37,
      consumirGoEstRealTef37,
      restaurarGoEstRealPreTxTef37,
      inspecionarGoEstRealTef37
    } = require('./destaxaHomologacaoTef37GoEst');

    const valorGoCentavos = tef && tef.valor != null
      ? Math.round(Number(tef.valor) * 100)
      : (elegivel.valorCentavos != null ? Number(elegivel.valorCentavos) : null);
    const goEval = avaliarGoEstRealTef37({
      slotId: elegivel.slotId,
      vendaId: elegivel.vendaId,
      tefTransacaoId: tefId,
      nsu: tef.nsu,
      autorizacao: tef.autorizacao,
      valorCentavos: valorGoCentavos,
      confirmacao_manual_operador: body.confirmacao_manual_operador === true,
      permitirExecucaoEstRealHarness: ctx.ambienteTesteHomologacao === true
        && ctx.permitirExecucaoEstReal === true
    });

    if (goEval.autorizado !== true) {
      const estadoGo = goEval.go?.status || 'AUSENTE';
      return {
        sucesso: true,
        cancelConfirmed: false,
        codigo: 'TEF35_TX_START_AUTORIZADO_SEM_EXECUCAO',
        mensagem: goEval.motivo
          || 'TX_START EST autorizado pelo envelope oficial TefManager; EST financeiro não executado (aguardando GO TEF-37).',
        dll_chamada: false,
        dll_chamada_financeira: false,
        permit_consumido: false,
        venda_cancelada: false,
        envelope_tef35: true,
        segurancaTxStart: seg,
        autorizacao_seguranca: true,
        execucao_financeira: false,
        goEstReal: {
          ...goEval,
          estado: estadoGo,
          motivo: goEval.motivo || null
        },
        tx_start_autorizado: true,
        est_executado: false,
        crt_chamada: false
      };
    }

    // Pré-checagem ENABLE_REAL + INIT_CLIENT=00 antes de consumir permit/GO.
    let initClientEst = null;
    if (driverRes.dll_nativa === true) {
      const bridgePre = driverRes.bridge;
      if (!bridgePre || typeof bridgePre.habilitarTransacaoReal !== 'function') {
        return {
          sucesso: false,
          cancelConfirmed: false,
          codigo: 'TEF37_ENABLE_REAL_AUSENTE',
          mensagem: 'Native Host Bridge sem ENABLE_REAL — permit/GO NÃO consumidos (pré-TX).',
          dll_chamada: false,
          dll_chamada_financeira: false,
          permit_consumido: false,
          venda_cancelada: false,
          envelope_tef35: true,
          autorizacao_seguranca: true,
          execucao_financeira: false,
          reconciliacao_obrigatoria: false,
          goEstReal: goEval,
          est_executado: false,
          crt_chamada: false
        };
      }

      initClientEst = await garantirInitClientDestaxaParaEst(bridgePre, {
        ambienteTesteHomologacao: ctx.ambienteTesteHomologacao === true,
        pularVerificacaoVsPague: ctx.pularVerificacaoVsPague === true,
        sdkDetector: ctx.sdkDetector || null,
        configClient: ctx.configClient || bridgePre.config || null
      });
      if (!initClientEst.ok) {
        return {
          sucesso: false,
          cancelConfirmed: false,
          codigo: initClientEst.codigo || 'DESTAXA_CLIENT_INIT_FAILED',
          mensagem: initClientEst.mensagem || 'INIT_CLIENT Destaxa falhou — EST bloqueado antes de TX_START.',
          dll_chamada: false,
          dll_chamada_financeira: false,
          permit_consumido: false,
          venda_cancelada: false,
          envelope_tef35: true,
          autorizacao_seguranca: true,
          execucao_financeira: false,
          reconciliacao_obrigatoria: false,
          init_client: initClientEst,
          goEstReal: goEval,
          est_executado: false,
          crt_chamada: false
        };
      }
    }

    // TEF-HML-VALOR-02 — EST consome com o valor da TEF original (não força 100).
    const valorEstCentavos = tef && tef.valor != null
      ? Math.round(Number(tef.valor) * 100)
      : (elegivel.valorCentavos != null ? Number(elegivel.valorCentavos) : VALOR_HOMOLOGACAO_CENTAVOS);
    const consumo = consumirPermitFaseTef28Atomico({
      slot_id: elegivel.slotId,
      fase: FASES.EST,
      modalidade: elegivel.modalidade || body.modalidade,
      valor_centavos: valorEstCentavos,
      venda_id: elegivel.vendaId,
      tef_transacao_id: tefId,
      confirmacao_manual_operador: body.confirmacao_manual_operador === true
    });
    if (!consumo.ok || !consumo.permit) {
      return {
        sucesso: false,
        cancelConfirmed: false,
        codigo: consumo.codigo,
        mensagem: consumo.mensagem,
        dll_chamada: false,
        permit_consumido: false,
        venda_cancelada: false,
        envelope_tef35: true,
        autorizacao_seguranca: true,
        execucao_financeira: false,
        goEstReal: goEval
      };
    }

    // Consome GO one-shot após permit; falha pré-TX restaura permit (não marca RECUSADO).
    let goConsumo = { ok: true, fonte: goEval.fonte };
    if (goEval.fonte === 'ledger_go_issued') {
      goConsumo = consumirGoEstRealTef37({ goId: goEval.go?.goId || null });
      if (!goConsumo.ok) {
        const inspGo = inspecionarGoEstRealTef37();
        const estadoReal = goConsumo.estado || inspGo.estado || 'AUSENTE';
        const motivoReal = goConsumo.motivo || goConsumo.mensagem
          || `GO indisponível para consumo (estado real: ${estadoReal}).`;
        const rollback = restaurarPermitEstPreTxAtomico({
          slot_id: elegivel.slotId,
          motivo: `TEF37_GO_INDISPONIVEL:${motivoReal}`
        });
        return {
          sucesso: false,
          cancelConfirmed: false,
          codigo: goConsumo.codigo || 'TEF37_GO_CONSUMO_FALHOU',
          mensagem: motivoReal,
          dll_chamada: false,
          dll_chamada_financeira: false,
          permit_consumido: false,
          permit_restaurado_pre_tx: rollback.ok === true,
          rollback_permit: rollback,
          venda_cancelada: false,
          envelope_tef35: true,
          autorizacao_seguranca: true,
          execucao_financeira: false,
          reconciliacao_obrigatoria: rollback.ok !== true,
          goEstReal: {
            ...goEval,
            autorizado: false,
            estado: estadoReal,
            go: inspGo.go || goConsumo.go || null,
            motivo: motivoReal,
            consumo: goConsumo
          },
          est_executado: false,
          crt_chamada: false
        };
      }
    }

    // ENABLE_REAL somente após INIT_CLIENT=00; falha restaura permit+GO (sem RECUSADO).
    if (driverRes.dll_nativa === true) {
      const bridge = driverRes.bridge;
      const habilitacao = await bridge.habilitarTransacaoReal({
        exceptionalPermit: consumo.permit
      });
      if (!habilitacao || habilitacao.sucesso !== true) {
        const motivoHab = habilitacao?.mensagem || 'ENABLE_REAL recusado — sem TX_START EST.';
        const rbPermit = restaurarPermitEstPreTxAtomico({
          slot_id: elegivel.slotId,
          motivo: `TEF37_ENABLE_REAL_RECUSADO:${motivoHab}`
        });
        let rbGo = { ok: true, fonte: goEval.fonte };
        if (goEval.fonte === 'ledger_go_issued' && goEval.go?.goId) {
          rbGo = restaurarGoEstRealPreTxTef37({
            goId: goEval.go.goId,
            motivo: `TEF37_ENABLE_REAL_RECUSADO:${motivoHab}`
          });
        }
        return {
          sucesso: false,
          cancelConfirmed: false,
          codigo: habilitacao?.codigo || 'TEF37_ENABLE_REAL_RECUSADO',
          mensagem: motivoHab,
          dll_chamada: false,
          dll_chamada_financeira: false,
          permit_consumido: false,
          permit_restaurado_pre_tx: rbPermit.ok === true,
          go_restaurado_pre_tx: rbGo.ok === true,
          rollback_permit: rbPermit,
          rollback_go: rbGo,
          venda_cancelada: false,
          envelope_tef35: true,
          autorizacao_seguranca: true,
          execucao_financeira: false,
          init_client: initClientEst,
          enable_real: habilitacao || null,
          reconciliacao_obrigatoria: rbPermit.ok !== true,
          goEstReal: goEval,
          est_executado: false,
          crt_chamada: false
        };
      }
    }

    const pedido = {
      transacao_data: body.transacao_data || hojeYmd(),
      transacao_nsu: tef.nsu,
      transacao_valor: tef.valor,
      autorizacao: tef.autorizacao,
      tef_transacao_id: tef.id,
      venda_id: venda?.id || tef.venda_id
    };

    const ciclo = await executarCicloEst(pedido, {
      permitirSimulacao: false,
      permitTef28: consumo.permit,
      driver: driverRes.driver,
      tefOriginal: tef,
      vendaId: venda?.id || tef.venda_id,
      nsuEsperado: tef.nsu,
      valorEsperado: tef.valor
    });

    const resultadoAudit = ciclo.cancelConfirmed === true
      ? 'CONFIRMADO'
      : (ciclo.estado === ESTADOS_PERSISTENTES_EST.RECUSADO ? 'RECUSADO' : 'DESCONHECIDO');
    registrarResultadoFaseTef28({
      slot_id: elegivel.slotId,
      fase: FASES.EST,
      resultado: resultadoAudit,
      mensagem: ciclo.mensagem || null
    });
    if (resultadoAudit === 'CONFIRMADO') {
      await persistirEstornoFinanceiroConfirmadoNaTef(tef, {
        motivo: 'EST TEF-28 confirmado (finaliza 0=00)',
        caminho: 'tef28_est'
      });
    }
    if (resultadoAudit === 'CONFIRMADO' && tef.venda_id != null) {
      try {
        const { obterDestaxaSlotRecoveryService } = require('./destaxaSlotRecoveryService');
        const recuperacao = await obterDestaxaSlotRecoveryService()
          .reconciliarVenda(tef.venda_id, tef.id);
        require('../tefRepository').registrarLog(
          tef.id,
          'TEF28_SLOT_RECOVERY',
          `Reconciliação automática após EST confirmado: ${recuperacao.status || 'AVALIADA'}`,
          { recuperacao }
        );
      } catch (error) {
        require('../tefRepository').registrarLog(
          tef.id,
          'TEF28_SLOT_RECOVERY_ERRO',
          error.message || 'Falha ao reconciliar slot após EST confirmado.',
          { codigo: error.codigo || error.code || null }
        );
        console.error('Falha explícita na reconciliação do slot após EST confirmado:', error);
      }
    }

    const dllChamada = driverRes.dll_nativa === true
      && ciclo.execucaoRealRecusada !== true
      && Array.isArray(ciclo.passos)
      && ciclo.passos.length > 0;

    return {
      sucesso: ciclo.sucesso === true,
      cancelConfirmed: ciclo.cancelConfirmed === true,
      estado: ciclo.estado,
      estado_rotulo: ROTULOS_ESTADO_PDV[ciclo.estado] || ciclo.estado,
      financialState: ciclo.financialState,
      codigo: ciclo.codigo,
      mensagem: ciclo.mensagem,
      gate: statusBloqueioPdv(),
      dll_chamada: dllChamada,
      dll_chamada_financeira: dllChamada,
      modo: driverRes.fonte === 'teste_homologacao' ? 'tef28_est_teste' : 'tef28_est_real',
      autorizacao_ciclo_server_side: true,
      autorizacao_financeira_via_payload: false,
      autorizacao_seguranca: true,
      execucao_financeira: true,
      goEstReal: { ...goEval, consumido: goConsumo.ok === true, consumo: goConsumo },
      driver_fonte: driverRes.fonte,
      venda_cancelada: false,
      cancelamento_fiscal_automatico: false,
      exige_finaliza_00: true,
      cancelamento_ok_nao_confirma: true,
      envelope_tef35: true,
      segurancaTxStart: seg,
      permit_consumido: true,
      est_executado: true,
      crt_chamada: false,
      reconciliacao_obrigatoria: resultadoAudit === 'DESCONHECIDO',
      permit_id: consumo.permit.permitId,
      vinculo: {
        tef_transacao_id_original: tef.id,
        venda_id: venda?.id || tef.venda_id,
        slot_id: elegivel.slotId
      },
      passos: ciclo.passos
    };
  });
}

/**
 * TEF-30 — sincroniza CRT já confirmado (venda/TEF do banco) no slot TEF-28.
 * Não cria CRT, não executa EST, não liga gates.
 */
async function sincronizarCrtConfirmadoHomologacaoTef28(body = {}, ctx = {}) {
  if (ctx.origemTef28Autenticada !== true) {
    return {
      ok: false,
      codigo: 'TEF28_ORIGEM_NAO_AUTENTICADA',
      mensagem: 'Sincronização exige rota autenticada.',
      dll_chamada: false,
      crt_chamada: false
    };
  }
  const {
    sincronizarCrtConfirmadoNoSlotTef28,
    detectarContornoCliente,
    ehVendaProibida,
    ehTefProibida
  } = require('./destaxaHomologacaoTef28Ativacao');
  const { VALOR_HOMOLOGACAO_CENTAVOS } = require('./destaxaConstantes');

  if (rejeitarContornoReal(body) || detectarContornoCliente(body)) {
    return {
      ok: false,
      codigo: 'TEF28_CONTORNO_CLIENTE_RECUSADO',
      mensagem: 'Contorno por payload recusado na sincronização.',
      dll_chamada: false,
      crt_chamada: false
    };
  }

  const vendaId = Number(body.venda_id);
  const tefId = Number(body.tef_transacao_id);
  const slotId = String(body.slot_id || 'TEF27-DEBITO').trim().toUpperCase();

  if (ehVendaProibida(vendaId) || ehTefProibida(tefId, vendaId)) {
    return {
      ok: false,
      codigo: 'TEF28_IDS_PROIBIDOS',
      mensagem: 'Par TEF/venda histórico não pode ser sincronizado (TEF-27).',
      dll_chamada: false,
      crt_chamada: false
    };
  }

  const { venda, tef } = await carregarVinculoVendaTef({
    vendaId,
    tefTransacaoId: tefId
  });
  const check = tefAprovadaParaEstTef28(tef, vendaId);
  if (!check.ok) {
    return {
      ok: false,
      codigo: check.codigo,
      mensagem: check.mensagem,
      dll_chamada: false,
      crt_chamada: false
    };
  }
  if (!venda || Number(venda.tef_transacao_id) !== Number(tef.id)) {
    return {
      ok: false,
      codigo: 'TEF28_VENDA_TEF_DIVERGENTE',
      mensagem: 'Venda não aponta para a TEF informada.',
      dll_chamada: false,
      crt_chamada: false
    };
  }

  const tipo = String(tef.tipo || '').toLowerCase();
  // TEF-HML-VALOR-02 — sincroniza o valor efetivo da TEF (âncoras históricas seguem 100 se for o caso).
  const valorSyncCentavos = tef && tef.valor != null
    ? Math.round(Number(tef.valor) * 100)
    : VALOR_HOMOLOGACAO_CENTAVOS;
  const out = sincronizarCrtConfirmadoNoSlotTef28({
    slot_id: slotId,
    venda_id: vendaId,
    tef_transacao_id: tefId,
    modalidade: tipo,
    valor_centavos: valorSyncCentavos,
    confirmacao_manual_operador: body.confirmacao_manual_operador === true
  });

  return {
    ...out,
    tef: {
      id: tef.id,
      status: tef.status,
      valor: tef.valor,
      tipo: tef.tipo,
      nsu: tef.nsu,
      autorizacao: tef.autorizacao
    },
    venda: { id: venda.id, tef_transacao_id: venda.tef_transacao_id },
    crt_chamada: false,
    est_executado: false,
    dll_chamada: false
  };
}

/**
 * Sincroniza PIX já confirmado (venda/TEF do banco) no slot TEF27-PIX.
 * Não cria cobrança, não executa devolução, não liga gates.
 */
async function sincronizarPixConfirmadoHomologacaoTef28(body = {}, ctx = {}) {
  if (ctx.origemTef28Autenticada !== true) {
    return {
      ok: false,
      codigo: 'TEF28_ORIGEM_NAO_AUTENTICADA',
      mensagem: 'Sincronização PIX exige rota autenticada.',
      dll_chamada: false,
      crt_chamada: false
    };
  }
  const {
    sincronizarPixConfirmadoNoSlotTef28,
    detectarContornoCliente,
    ehVendaProibida,
    ehTefProibida
  } = require('./destaxaHomologacaoTef28Ativacao');

  if (rejeitarContornoReal(body) || detectarContornoCliente(body)) {
    return {
      ok: false,
      codigo: 'TEF28_CONTORNO_CLIENTE_RECUSADO',
      mensagem: 'Contorno por payload recusado na sincronização PIX.',
      dll_chamada: false,
      crt_chamada: false
    };
  }

  const vendaId = Number(body.venda_id);
  const tefId = Number(body.tef_transacao_id);
  const slotId = String(body.slot_id || 'TEF27-PIX').trim().toUpperCase();

  if (ehVendaProibida(vendaId) || ehTefProibida(tefId, vendaId)) {
    return {
      ok: false,
      codigo: 'TEF28_IDS_PROIBIDOS',
      mensagem: 'Par TEF/venda histórico não pode ser sincronizado (TEF-27).',
      dll_chamada: false,
      crt_chamada: false
    };
  }

  const { venda, tef } = await carregarVinculoVendaTef({
    vendaId,
    tefTransacaoId: tefId
  });
  const check = tefAprovadaParaEstTef28(tef, vendaId);
  if (!check.ok) {
    return {
      ok: false,
      codigo: check.codigo,
      mensagem: check.mensagem,
      dll_chamada: false,
      crt_chamada: false
    };
  }
  const tipo = String(tef.tipo || '').toLowerCase();
  if (!tipo.includes('pix')) {
    return {
      ok: false,
      codigo: 'TEF28_MODALIDADE_DIVERGENTE',
      mensagem: 'Sincronização PIX exige TEF tipo pix/pix_tef.',
      dll_chamada: false,
      crt_chamada: false
    };
  }
  if (!venda || Number(venda.tef_transacao_id) !== Number(tef.id)) {
    return {
      ok: false,
      codigo: 'TEF28_VENDA_TEF_DIVERGENTE',
      mensagem: 'Venda não aponta para a TEF informada.',
      dll_chamada: false,
      crt_chamada: false
    };
  }

  const { VALOR_HOMOLOGACAO_CENTAVOS: valorRefPixSync } = require('./destaxaConstantes');
  const valorPixSyncCentavos = tef && tef.valor != null
    ? Math.round(Number(tef.valor) * 100)
    : valorRefPixSync;
  const out = sincronizarPixConfirmadoNoSlotTef28({
    slot_id: slotId,
    venda_id: vendaId,
    tef_transacao_id: tefId,
    modalidade: tipo,
    valor_centavos: valorPixSyncCentavos,
    confirmacao_manual_operador: body.confirmacao_manual_operador === true
  });

  return {
    ...out,
    tef: {
      id: tef.id,
      status: tef.status,
      valor: tef.valor,
      tipo: tef.tipo,
      nsu: tef.nsu,
      autorizacao: tef.autorizacao
    },
    venda: { id: venda.id, tef_transacao_id: venda.tef_transacao_id },
    crt_chamada: false,
    est_executado: false,
    dll_chamada: false
  };
}

/**
 * TEF-28 — devolução PIX via slot TEF27-PIX / fase DEVOLUCAO_PIX.
 * Ledger nunca usa EST de cartão; a reversão Destaxa usa opcode EST + NSU.
 */
async function iniciarDevolucaoPixHomologacaoTef28(body = {}, ctx = {}) {
  if (ctx.origemTef28Autenticada !== true) {
    return {
      sucesso: false,
      cancelConfirmed: false,
      codigo: 'TEF28_ORIGEM_NAO_AUTENTICADA',
      mensagem: 'Devolução PIX TEF-28 exige rota autenticada.',
      dll_chamada: false,
      est_destaxa_chamado: false,
      venda_cancelada: false
    };
  }

  const {
    avaliarCaminhoDevolucaoPixTef28,
    consumirPermitFaseTef28Atomico,
    restaurarPermitEstPreTxAtomico,
    registrarResultadoFaseTef28,
    detectarContornoCliente,
    FASES,
    ehTefProibida
  } = require('./destaxaHomologacaoTef28Ativacao');
  const { VALOR_HOMOLOGACAO_CENTAVOS } = require('./destaxaConstantes');

  if (rejeitarContornoReal(body) || detectarContornoCliente(body)) {
    return {
      sucesso: false,
      cancelConfirmed: false,
      codigo: 'TEF28_CONTORNO_CLIENTE_RECUSADO',
      mensagem: 'Contorno por payload recusado na devolução PIX.',
      dll_chamada: false,
      est_destaxa_chamado: false,
      venda_cancelada: false
    };
  }
  if (String(body.fase || '').toUpperCase() === 'EST'
    || String(body.slot_id || '').toUpperCase() === 'TEF27-DEBITO'
    || String(body.slot_id || '').toUpperCase() === 'TEF27-CREDITO') {
    return {
      sucesso: false,
      cancelConfirmed: false,
      codigo: 'TEF28_PIX_SEM_EST_CARTAO',
      mensagem: 'PIX não usa EST de cartão; use DEVOLUCAO_PIX no TEF27-PIX.',
      dll_chamada: false,
      est_destaxa_chamado: false
    };
  }

  const elegivel = avaliarCaminhoDevolucaoPixTef28({
    slot_id: body.slot_id || 'TEF27-PIX',
    confirmacao_manual_operador: body.confirmacao_manual_operador,
    modalidade: 'pix'
  });
  if (!elegivel.aplicavel) {
    return {
      sucesso: false,
      cancelConfirmed: false,
      codigo: elegivel.codigo,
      mensagem: elegivel.mensagem,
      dll_chamada: false,
      est_destaxa_chamado: false,
      venda_cancelada: false
    };
  }

  const tefId = body.tef_transacao_id != null
    ? Number(body.tef_transacao_id)
    : elegivel.tefTransacaoId;
  const vendaCtxPix = body.venda_id != null ? Number(body.venda_id) : elegivel.vendaId;
  if (tefId == null || ehTefProibida(tefId, vendaCtxPix)) {
    return {
      sucesso: false,
      cancelConfirmed: false,
      codigo: tefId == null ? 'TEF28_TEF_NAO_VINCULADA' : 'TEF28_TEF_PROIBIDA',
      mensagem: tefId == null ? 'tef_transacao_id obrigatório.' : 'Par TEF/venda histórico proibido (TEF-27).',
      dll_chamada: false,
      est_destaxa_chamado: false
    };
  }
  if (Number(tefId) !== Number(elegivel.tefTransacaoId)) {
    return {
      sucesso: false,
      cancelConfirmed: false,
      codigo: 'TEF28_TEF_NAO_VINCULADA',
      mensagem: 'tef_transacao_id diverge do vinculado ao slot PIX.',
      dll_chamada: false,
      est_destaxa_chamado: false
    };
  }

  let venda;
  let tef;
  if (ctx.ambienteTesteHomologacao === true && ctx.tefVinculoOverride) {
    venda = ctx.tefVinculoOverride.venda || null;
    tef = ctx.tefVinculoOverride.tef || null;
  } else {
    ({ venda, tef } = await carregarVinculoVendaTef({
      vendaId: elegivel.vendaId,
      tefTransacaoId: tefId
    }));
  }
  const checkTef = tefAprovadaParaEstTef28(tef, elegivel.vendaId);
  if (!checkTef.ok) {
    return {
      sucesso: false,
      cancelConfirmed: false,
      codigo: checkTef.codigo,
      mensagem: checkTef.mensagem,
      dll_chamada: false,
      est_destaxa_chamado: false,
      venda_cancelada: false
    };
  }
  if (!String(tef.tipo || '').toLowerCase().includes('pix')) {
    return {
      sucesso: false,
      cancelConfirmed: false,
      codigo: 'TEF28_MODALIDADE_DIVERGENTE',
      mensagem: 'Devolução PIX exige TEF tipo pix/pix_tef.',
      dll_chamada: false,
      est_destaxa_chamado: false
    };
  }

  const autorizacaoCicloServerSide = ctx.origemTef28Autenticada === true
    && elegivel.aplicavel === true
    && elegivel.gates
    && elegivel.gates.confirmadoGatesGlobaisOff === true;
  if (!autorizacaoCicloServerSide) {
    return {
      sucesso: false,
      cancelConfirmed: false,
      codigo: 'TEF28_PIX_NAO_AUTORIZADO_SERVER',
      mensagem: 'Servidor não autorizou ciclo DEVOLUCAO_PIX TEF-28.',
      dll_chamada: false,
      est_destaxa_chamado: false
    };
  }

  const driverRes = await resolverDriverEstTef28ServerSide(ctx);
  if (!driverRes.ok || !driverRes.driver) {
    return {
      sucesso: false,
      cancelConfirmed: false,
      codigo: driverRes.codigo || 'TEF28_EST_AMBIENTE_SEM_DRIVER',
      mensagem: driverRes.mensagem,
      dll_chamada: false,
      est_destaxa_chamado: false,
      permit_consumido: false,
      venda_cancelada: false
    };
  }

  const tefManager = require('../TefManager');
  if (typeof tefManager.executarNoEnvelopeEstHomologacaoTef28 !== 'function') {
    return {
      sucesso: false,
      cancelConfirmed: false,
      codigo: 'TEF35_ENVELOPE_AUSENTE',
      mensagem: 'TefManager sem envelope EST TEF-28.',
      dll_chamada: false,
      est_destaxa_chamado: false,
      permit_consumido: false,
      venda_cancelada: false
    };
  }

  return tefManager.executarNoEnvelopeEstHomologacaoTef28({
    tefTransacaoId: tefId,
    vendaId: elegivel.vendaId
  }, async () => {
    const seg = await diagnosticarProntidaoSegurancaEstTef28({
      tef_transacao_id: tefId,
      sincronizarHost: ctx.sincronizarHostSeguranca === true
        || (ctx.ambienteTesteHomologacao !== true && ctx.sincronizarHostSeguranca !== false),
      jaNoEnvelope: true,
      linhaTransacaoOverride: ctx.tefVinculoOverride?.tef
        ? {
          id: tefId,
          status: ctx.tefVinculoOverride.tef.status || 'aprovado',
          venda_id: ctx.tefVinculoOverride.tef.venda_id
        }
        : (ctx.linhaTransacaoOverride || null)
    });
    if (!seg.autorizavel) {
      return {
        sucesso: false,
        cancelConfirmed: false,
        codigo: 'TEF28_EST_SEGURANCA_BLOQUEADA',
        mensagem: seg.motivo,
        dll_chamada: false,
        dll_chamada_financeira: false,
        est_destaxa_chamado: false,
        permit_consumido: false,
        venda_cancelada: false,
        segurancaTxStart: seg,
        envelope_tef35: true
      };
    }

    let initClientEst = null;
    if (driverRes.dll_nativa === true) {
      const bridgePre = driverRes.bridge;
      if (!bridgePre || typeof bridgePre.habilitarTransacaoReal !== 'function') {
        return {
          sucesso: false,
          cancelConfirmed: false,
          codigo: 'TEF37_ENABLE_REAL_AUSENTE',
          mensagem: 'Native Host Bridge sem ENABLE_REAL — permit NÃO consumido (pré-TX).',
          dll_chamada: false,
          dll_chamada_financeira: false,
          est_destaxa_chamado: false,
          permit_consumido: false,
          venda_cancelada: false,
          envelope_tef35: true
        };
      }
      initClientEst = await garantirInitClientDestaxaParaEst(bridgePre, {
        ambienteTesteHomologacao: ctx.ambienteTesteHomologacao === true,
        pularVerificacaoVsPague: ctx.pularVerificacaoVsPague === true,
        sdkDetector: ctx.sdkDetector || null,
        configClient: ctx.configClient || bridgePre.config || null
      });
      if (!initClientEst.ok) {
        return {
          sucesso: false,
          cancelConfirmed: false,
          codigo: initClientEst.codigo || 'DESTAXA_CLIENT_INIT_FAILED',
          mensagem: initClientEst.mensagem || 'INIT_CLIENT Destaxa falhou — devolução PIX bloqueada antes de TX_START.',
          dll_chamada: false,
          dll_chamada_financeira: false,
          est_destaxa_chamado: false,
          permit_consumido: false,
          venda_cancelada: false,
          envelope_tef35: true,
          init_client: initClientEst
        };
      }
    }

    // TEF-HML-VALOR-02 — devolução PIX consome com o valor da TEF original.
    const valorDevCentavos = tef && tef.valor != null
      ? Math.round(Number(tef.valor) * 100)
      : (elegivel.valorCentavos != null ? Number(elegivel.valorCentavos) : VALOR_HOMOLOGACAO_CENTAVOS);
    const consumo = consumirPermitFaseTef28Atomico({
      slot_id: elegivel.slotId,
      fase: FASES.DEVOLUCAO_PIX,
      modalidade: 'pix',
      valor_centavos: valorDevCentavos,
      venda_id: elegivel.vendaId,
      tef_transacao_id: tefId,
      confirmacao_manual_operador: body.confirmacao_manual_operador === true
    });
    if (!consumo.ok || !consumo.permit) {
      return {
        sucesso: false,
        cancelConfirmed: false,
        codigo: consumo.codigo,
        mensagem: consumo.mensagem,
        dll_chamada: false,
        est_destaxa_chamado: false,
        permit_consumido: false,
        venda_cancelada: false,
        envelope_tef35: true
      };
    }

    if (driverRes.dll_nativa === true) {
      const bridge = driverRes.bridge;
      const habilitacao = await bridge.habilitarTransacaoReal({
        exceptionalPermit: consumo.permit
      });
      if (!habilitacao || habilitacao.sucesso !== true) {
        const motivoHab = habilitacao?.mensagem || 'ENABLE_REAL recusado — sem TX_START devolução PIX.';
        const rbPermit = restaurarPermitEstPreTxAtomico({
          slot_id: elegivel.slotId,
          fase: FASES.DEVOLUCAO_PIX,
          motivo: `TEF28_PIX_ENABLE_REAL_RECUSADO:${motivoHab}`
        });
        return {
          sucesso: false,
          cancelConfirmed: false,
          codigo: habilitacao?.codigo || 'TEF37_ENABLE_REAL_RECUSADO',
          mensagem: motivoHab,
          dll_chamada: false,
          dll_chamada_financeira: false,
          est_destaxa_chamado: false,
          permit_consumido: false,
          permit_restaurado_pre_tx: rbPermit.ok === true,
          rollback_permit: rbPermit,
          venda_cancelada: false,
          envelope_tef35: true,
          init_client: initClientEst,
          enable_real: habilitacao || null
        };
      }
    }

    const pedido = {
      transacao_data: body.transacao_data || hojeYmd(),
      transacao_nsu: tef.nsu,
      transacao_valor: tef.valor,
      autorizacao: tef.autorizacao,
      tef_transacao_id: tef.id,
      venda_id: venda?.id || tef.venda_id
    };

    const ciclo = await executarCicloEst(pedido, {
      permitirSimulacao: false,
      permitTef28: consumo.permit,
      driver: driverRes.driver,
      respostasInterativas: { confirmacao: 'Sim' },
      tefOriginal: tef,
      vendaId: venda?.id || tef.venda_id,
      nsuEsperado: tef.nsu,
      valorEsperado: tef.valor
    });

    const resultadoAudit = ciclo.cancelConfirmed === true
      ? 'CONFIRMADO'
      : (ciclo.estado === ESTADOS_PERSISTENTES_EST.RECUSADO ? 'RECUSADO' : 'DESCONHECIDO');
    registrarResultadoFaseTef28({
      slot_id: elegivel.slotId,
      fase: FASES.DEVOLUCAO_PIX,
      resultado: resultadoAudit,
      mensagem: ciclo.mensagem || null
    });

    if (resultadoAudit === 'CONFIRMADO') {
      await persistirEstornoFinanceiroConfirmadoNaTef(tef, {
        motivo: 'Devolução PIX TEF-28 confirmada (finaliza 0=00)',
        caminho: 'tef28_devolucao_pix'
      });
    }
    if (resultadoAudit === 'CONFIRMADO' && tef.venda_id != null) {
      try {
        const { obterDestaxaSlotRecoveryService } = require('./destaxaSlotRecoveryService');
        const recuperacao = await obterDestaxaSlotRecoveryService()
          .reconciliarVenda(tef.venda_id, tef.id);
        require('../tefRepository').registrarLog(
          tef.id,
          'TEF28_PIX_DEVOLUCAO_RECOVERY',
          `Reconciliação automática após devolução PIX confirmada: ${recuperacao.status || 'AVALIADA'}`,
          { recuperacao }
        );
      } catch (error) {
        require('../tefRepository').registrarLog(
          tef.id,
          'TEF28_PIX_DEVOLUCAO_RECOVERY_ERRO',
          error.message || 'Falha ao reconciliar após devolução PIX.',
          { codigo: error.codigo || error.code || null }
        );
      }
      // Só após devolução confirmada o loop pode rearmar a próxima tentativa (TEF-27).
      try {
        const pixLoop = require('./destaxaPixLoopHomologacao');
        if (typeof pixLoop.aposDevolucaoPixPrepararProxima === 'function'
          && pixLoop.loopAtivo() === true) {
          setImmediate(() => {
            pixLoop.aposDevolucaoPixPrepararProxima({
              vendaId: tef.venda_id,
              tefTransacaoId: tef.id
            }).then((prep) => {
              if (prep && prep.ok === true) {
                console.log('[DESTAXA-PIX-LOOP] pós-devolução: próxima pronta', prep.alvo || null);
              } else {
                console.warn('[DESTAXA-PIX-LOOP] pós-devolução', prep && prep.codigo);
              }
            }).catch((errPrep) => {
              console.error('[DESTAXA-PIX-LOOP] falha pós-devolução', errPrep);
            });
          });
        }
      } catch (errLoop) {
        console.error('[DESTAXA-PIX-LOOP] hook pós-devolução indisponível', errLoop);
      }
    }

    const dllChamada = driverRes.dll_nativa === true
      && ciclo.execucaoRealRecusada !== true
      && Array.isArray(ciclo.passos)
      && ciclo.passos.length > 0;

    return {
      sucesso: ciclo.sucesso === true,
      cancelConfirmed: ciclo.cancelConfirmed === true,
      estado: ciclo.estado,
      estado_rotulo: ROTULOS_ESTADO_PDV[ciclo.estado] || ciclo.estado,
      financialState: ciclo.financialState,
      codigo: ciclo.codigo,
      mensagem: ciclo.mensagem,
      dll_chamada: dllChamada,
      dll_chamada_financeira: dllChamada,
      est_destaxa_chamado: dllChamada,
      modo: driverRes.fonte === 'teste_homologacao' ? 'tef28_pix_teste' : 'tef28_pix_real',
      autorizacao_ciclo_server_side: true,
      autorizacao_financeira_via_payload: false,
      autorizacao_seguranca: true,
      execucao_financeira: true,
      driver_fonte: driverRes.fonte,
      venda_cancelada: false,
      cancelamento_fiscal_automatico: false,
      exige_finaliza_00: true,
      envelope_tef35: true,
      segurancaTxStart: seg,
      permit_consumido: true,
      est_executado: false,
      devolucao_pix_executada: true,
      crt_chamada: false,
      reconciliacao_obrigatoria: resultadoAudit === 'DESCONHECIDO',
      permit_id: consumo.permit.permitId,
      vinculo: {
        tef_transacao_id_original: tef.id,
        venda_id: venda?.id || tef.venda_id,
        slot_id: elegivel.slotId
      },
      procedimento: 'devolucao_pix_destaxa_nsu',
      passos: ciclo.passos
    };
  });
}

module.exports = {
  ROTULOS_ESTADO_PDV,
  DESENHO_PERSISTENCIA_FUTURA,
  statusBloqueioPdv,
  montarStatusEstornoPdvCompleto,
  iniciarEstornoPdv,
  iniciarEstornoHomologacaoTef28,
  iniciarDevolucaoPixHomologacaoTef28,
  sincronizarCrtConfirmadoHomologacaoTef28,
  sincronizarPixConfirmadoHomologacaoTef28,
  criarDriverEstFromBridge,
  diagnosticarDisponibilidadeDriverEstTef28,
  diagnosticarProntidaoSegurancaEstTef28,
  garantirInitClientDestaxaParaEst,
  resolverDriverEstTef28ServerSide,
  tentarObterBridgeDestaxaServerSide,
  tefAprovadaParaEstTef28,
  obterTentativaMock,
  limparTentativasMock,
  rejeitarContornoReal,
  gateEstornoRealAtivo,
  mintPermitEstornoOperacional,
  _memoria: tentativasMockMemoria
};
