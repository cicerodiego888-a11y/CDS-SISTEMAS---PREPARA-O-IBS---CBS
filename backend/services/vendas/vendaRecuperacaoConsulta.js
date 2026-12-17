'use strict';

/**
 * REC-01 — consulta somente leitura de vendas aguardando_pagamento.
 * Não altera venda, recebimento, estoque, TEF, fiscal ou adquirente.
 * Autoridade: banco + usuário do token. Query/body não escolhem operador nem empresa.
 */

const { obterTerminalIdDaRequisicao } = require('../../utils/multiCaixa');
const { obterCaixaTurnoId } = require('../../utils/caixaSessaoHelpers');
const {
  parsePositiveInteger,
  resolverEscopoUsuarioAutenticado
} = require('./vendaEscopoAutorizacao');
const { avaliacaoComercial, cancelamentoSemCapturaPermitido } = require('./vendaRecuperacaoComercial');
const { decidirResultado, RESULTADOS } = require('./vendaReconciliacaoInterrompida');

const ROTULOS = {
  RECEBIMENTO_ABERTO: 'Recebimento aberto',
  TRANSACAO_COM_NSU: 'Transação com NSU',
  PAGAMENTO_INCONCLUSIVO: 'Pagamento inconclusivo',
  PAGAMENTO_APROVADO: 'Pagamento aprovado',
  TENTATIVAS_REGISTRADAS: 'Tentativas registradas'
};

function allAsync(database, sql, params) {
  return new Promise((resolve, reject) => {
    database.all(sql, params || [], (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });
}

function texto(valor) {
  return String(valor == null ? '' : valor).trim();
}

function nsuRegistrado(valor) {
  return texto(valor);
}

function classificarTentativa(bruto = {}) {
  const nsu = nsuRegistrado(bruto.nsu);
  const status = texto(bruto.status).toLowerCase();
  const estado = texto(bruto.estado_financeiro).toUpperCase();
  const base = {
    origem: bruto.origem || 'tef',
    id: bruto.id != null ? Number(bruto.id) : null,
    venda_id: bruto.venda_id != null ? Number(bruto.venda_id) : null,
    tipo: bruto.tipo || bruto.forma_pagamento || null,
    valor: bruto.valor != null ? Number(bruto.valor) : null,
    parcelas: bruto.parcelas != null ? Number(bruto.parcelas) : null,
    status_registrado: status || null,
    estado_financeiro_registrado: estado || null,
    nsu: nsu || null,
    autorizacao: texto(bruto.autorizacao) || null,
    bandeira: bruto.bandeira || null,
    nsu_registrado: Boolean(nsu),
    aprovacao_inferida_pelo_nsu: false,
    resultado_financeiro: (bruto.origem === 'recebimento' || bruto.origem === 'pagamento')
      ? null
      : decidirResultado({
        status: bruto.status,
        nsu: bruto.nsu,
        autorizacao: bruto.autorizacao,
        financialState: bruto.estado_financeiro || bruto.financialState,
        codigoDestaxa: bruto.codigoDestaxa,
        parametros: bruto.parametros
      }),
    criado_em: bruto.criado_em || null
  };

  if (nsu) {
    return {
      ...base,
      classificacao: 'TRANSACAO_COM_NSU',
      rotulo: ROTULOS.TRANSACAO_COM_NSU
    };
  }

  const estadoAprovado = estado === 'APPROVED'
    || estado === 'APROVADO'
    || estado === 'SUCESSO_CONFIRMADO';
  if (base.origem === 'tef' && (status === 'aprovado' || estadoAprovado)) {
    return {
      ...base,
      classificacao: 'PAGAMENTO_APROVADO',
      rotulo: ROTULOS.PAGAMENTO_APROVADO
    };
  }

  if (base.origem === 'recebimento' || base.origem === 'pagamento') {
    const pendente = !status || status === 'pendente' || status === 'aguardando';
    if (pendente) {
      return {
        ...base,
        classificacao: 'PAGAMENTO_INCONCLUSIVO',
        rotulo: ROTULOS.PAGAMENTO_INCONCLUSIVO
      };
    }
    return {
      ...base,
      classificacao: 'TENTATIVAS_REGISTRADAS',
      rotulo: ROTULOS.TENTATIVAS_REGISTRADAS
    };
  }

  const definitivoSemAprovacao = status === 'negado'
    || status === 'cancelado'
    || status === 'nao_realizada'
    || status === 'recusado';
  if (!definitivoSemAprovacao) {
    return {
      ...base,
      classificacao: 'PAGAMENTO_INCONCLUSIVO',
      rotulo: ROTULOS.PAGAMENTO_INCONCLUSIVO
    };
  }

  return {
    ...base,
    classificacao: 'TENTATIVAS_REGISTRADAS',
    rotulo: ROTULOS.TENTATIVAS_REGISTRADAS
  };
}

function classificarVendaInterrompida(venda, tentativas) {
  const lista = Array.isArray(tentativas) ? tentativas.map((item) => (
    item.classificacao ? item : classificarTentativa(item)
  )) : [];
  const temNsu = lista.some((item) => item.nsu_registrado === true || nsuRegistrado(item.nsu));
  const temInconclusivo = lista.some((item) => item.classificacao === 'PAGAMENTO_INCONCLUSIVO');
  const temAprovado = lista.some((item) => item.classificacao === 'PAGAMENTO_APROVADO');

  let classificacao = 'RECEBIMENTO_ABERTO';
  if (temNsu) classificacao = 'TRANSACAO_COM_NSU';
  else if (temInconclusivo) classificacao = 'PAGAMENTO_INCONCLUSIVO';
  else if (temAprovado) classificacao = 'PAGAMENTO_APROVADO';
  else if (lista.length > 0) classificacao = 'TENTATIVAS_REGISTRADAS';

  const tefs = lista.filter((item) => item.origem === 'tef' || item.origem == null);
  let pagoCentavos = 0;
  let bloqueia = false;
  tefs.forEach((item) => {
    if (item.resultado_financeiro === RESULTADOS.APROVADO_CONFIRMADO) {
      pagoCentavos += Math.round(Number(item.valor || 0) * 100);
    }
    if (item.resultado_financeiro === RESULTADOS.INCONCLUSIVO
      || item.resultado_financeiro === RESULTADOS.AGUARDANDO_CONSULTA) {
      bloqueia = true;
    }
  });
  const pago = pagoCentavos / 100;
  const total = Number(venda.total || 0);
  const saldo = Math.max(0, Math.round((total - pago) * 100) / 100);
  const cobre = total > 0 && pagoCentavos >= Math.round(total * 100);
  const situacao = bloqueia
    ? 'AGUARDAR_RECONCILIACAO'
    : (cobre ? 'VALOR_COBERTO' : 'CONTINUAR_RECEBIMENTO');
  const comprovada = tefs.find((item) => item.resultado_financeiro === RESULTADOS.APROVADO_CONFIRMADO);

  return {
    venda_id: Number(venda.id),
    codigo: venda.codigo || null,
    data_venda: venda.data_venda || null,
    created_at: venda.created_at || null,
    total: Number(venda.total || 0),
    desconto: Number(venda.desconto || 0),
    valor_fiscal: Number(venda.valor_fiscal || 0),
    forma_pagamento: venda.forma_pagamento || null,
    status: venda.status || null,
    status_pagamento: venda.status_pagamento || null,
    tef_transacao_id: venda.tef_transacao_id != null ? Number(venda.tef_transacao_id) : null,
    operador_id: parsePositiveInteger(venda.operador_id),
    caixa_id: parsePositiveInteger(venda.caixa_id),
    caixa_sessao_id: parsePositiveInteger(venda.caixa_sessao_id),
    terminal_id: parsePositiveInteger(venda.terminal_id),
    confirmacao_comercial: false,
    pago_comprovado: pago,
    saldo_restante: saldo,
    quantidade_cartoes: tefs.length,
    bloqueia_nova_cobranca: bloqueia,
    continuar_recebimento_permitido: !bloqueia,
    estorno_primeira_compra_permitido: pago > 0 && saldo > 0,
    tef_estorno_id: comprovada ? Number(comprovada.id) : null,
    situacao_recuperacao: situacao,
    classificacao,
    rotulo: ROTULOS[classificacao] || classificacao,
    mais_de_uma_tentativa: lista.length > 1,
    observacao_nsu: temNsu
      ? 'NSU registrado. A presença do NSU não confirma nem nega o pagamento.'
      : null,
    tentativas: lista
  };
}

function vendaNoContexto(venda, contexto) {
  const operador = parsePositiveInteger(venda.operador_id);
  if (operador == null || operador !== contexto.usuario_id) return false;

  if (contexto.empresa_coluna && contexto.empresa_id != null) {
    const empresa = parsePositiveInteger(venda.empresa_id);
    if (empresa == null || empresa !== contexto.empresa_id) return false;
  }
  if (contexto.unidade_coluna && contexto.unidade_id != null) {
    const unidade = parsePositiveInteger(venda.unidade_id != null ? venda.unidade_id : venda.filial_id);
    if (unidade == null || unidade !== contexto.unidade_id) return false;
  }

  const sessaoVenda = parsePositiveInteger(venda.caixa_sessao_id);
  if (sessaoVenda == null || sessaoVenda !== contexto.caixa_sessao_id) return false;

  const caixaVenda = parsePositiveInteger(venda.caixa_id);
  if (caixaVenda != null && contexto.caixa_id != null && caixaVenda !== contexto.caixa_id) {
    return false;
  }
  return true;
}

async function resolverCaixaLeitura(database, req) {
  const terminalId = obterTerminalIdDaRequisicao(req);
  const multi = req && req.multiCaixaAtivo === true;
  if (!terminalId && multi) {
    const erro = new Error('terminal_id é obrigatório no modo multi-caixa.');
    erro.status = 400;
    erro.codigo = 'TERMINAL_ID_OBRIGATORIO';
    throw erro;
  }
  const sql = terminalId
    ? `SELECT id, caixa_id, caixa_turno_id, terminal_id, operador_id, status
       FROM caixa_sessoes
       WHERE status = 'aberto' AND terminal_id = ?
       ORDER BY id DESC LIMIT 1`
    : `SELECT id, caixa_id, caixa_turno_id, terminal_id, operador_id, status
       FROM caixa_sessoes
       WHERE status = 'aberto'
       ORDER BY id DESC LIMIT 1`;
  const rows = await allAsync(database, sql, terminalId ? [terminalId] : []);
  return { terminalId: terminalId || null, sessao: rows[0] || null };
}

async function listarVendasInterrompidas(database, req) {
  const escopo = resolverEscopoUsuarioAutenticado(req || {});
  if (escopo.usuario_id == null) {
    const erro = new Error('Operador não identificado.');
    erro.status = 401;
    erro.codigo = 'OPERADOR_NAO_IDENTIFICADO';
    throw erro;
  }

  const colunas = await allAsync(database, 'PRAGMA table_info(vendas)', []);
  const nomes = new Set((colunas || []).map((col) => String(col.name || '')));
  const extras = [];
  if (nomes.has('empresa_id')) extras.push('empresa_id');
  if (nomes.has('unidade_id')) extras.push('unidade_id');
  if (nomes.has('filial_id')) extras.push('filial_id');

  const caixa = await resolverCaixaLeitura(database, req);
  const turnoId = obterCaixaTurnoId(caixa.sessao);
  const contexto = {
    usuario_id: escopo.usuario_id,
    empresa_id: escopo.empresa_id,
    unidade_id: escopo.unidade_id,
    empresa_coluna: nomes.has('empresa_id'),
    unidade_coluna: nomes.has('unidade_id') || nomes.has('filial_id'),
    caixa_sessao_id: parsePositiveInteger(caixa.sessao && caixa.sessao.id),
    caixa_id: parsePositiveInteger(turnoId),
    terminal_id: parsePositiveInteger(caixa.terminalId || (caixa.sessao && caixa.sessao.terminal_id))
  };

  const vazio = {
    somente_leitura: true,
    acoes_financeiras: false,
    escopo: {
      usuario_id: contexto.usuario_id,
      empresa_id: contexto.empresa_id,
      empresa_coluna: contexto.empresa_coluna,
      caixa_sessao_id: contexto.caixa_sessao_id,
      caixa_id: contexto.caixa_id,
      terminal_id: contexto.terminal_id,
      operador_obrigatorio: true
    },
    vendas: []
  };

  if (contexto.caixa_sessao_id == null) return vazio;

  const vendas = await allAsync(
    database,
    `SELECT id, codigo, data_venda, created_at, total, desconto, forma_pagamento,
            status, status_pagamento, tef_transacao_id, operador_id, caixa_id,
            caixa_sessao_id, terminal_id, valor_fiscal, valor_nao_fiscal
            ${extras.length ? `, ${extras.join(', ')}` : ''}
     FROM vendas
     WHERE (LOWER(COALESCE(status, '')) = 'aguardando_pagamento'
        OR LOWER(COALESCE(status_pagamento, '')) = 'aguardando_pagamento')
       AND COALESCE(cancelada, 0) = 0
     ORDER BY id DESC`,
    []
  );

  const visiveis = vendas.filter((venda) => vendaNoContexto(venda, contexto));
  if (!visiveis.length) return vazio;

  const ids = visiveis.map((venda) => Number(venda.id));
  const marcas = ids.map(() => '?').join(',');
  const tefs = await allAsync(
    database,
    `SELECT id, venda_id, status, tipo, valor, parcelas, nsu, autorizacao,
            bandeira, adquirente, criado_em,
            CASE WHEN json_valid(payload_retorno) THEN json_extract(payload_retorno, '$.financialState') ELSE NULL END AS estado_financeiro
     FROM tef_transacoes
     WHERE venda_id IN (${marcas})
     ORDER BY id ASC`,
    ids
  );
  const recebimentos = await allAsync(
    database,
    `SELECT id, venda_id, forma_pagamento, valor, status, tipo_recebimento
     FROM venda_recebimentos
     WHERE venda_id IN (${marcas})
     ORDER BY id ASC`,
    ids
  );
  const pagamentos = await allAsync(
    database,
    `SELECT id, venda_id, forma_pagamento, valor, tef_nsu, tef_autorizacao, tef_transacao_id, tipo_recebimento
     FROM venda_pagamentos
     WHERE venda_id IN (${marcas})
     ORDER BY id ASC`,
    ids
  );

  const porVenda = new Map(ids.map((id) => [id, []]));
  for (const linha of tefs) {
    const lista = porVenda.get(Number(linha.venda_id));
    if (lista) lista.push(classificarTentativa({ ...linha, origem: 'tef' }));
  }
  for (const linha of recebimentos) {
    const lista = porVenda.get(Number(linha.venda_id));
    if (lista) {
      lista.push(classificarTentativa({
        id: linha.id,
        venda_id: linha.venda_id,
        origem: 'recebimento',
        tipo: linha.forma_pagamento,
        forma_pagamento: linha.forma_pagamento,
        valor: linha.valor,
        status: linha.status,
        nsu: null
      }));
    }
  }
  for (const linha of pagamentos) {
    const lista = porVenda.get(Number(linha.venda_id));
    if (lista) {
      lista.push(classificarTentativa({
        id: linha.id,
        venda_id: linha.venda_id,
        origem: 'pagamento',
        tipo: linha.forma_pagamento,
        valor: linha.valor,
        status: 'registrado',
        nsu: linha.tef_nsu,
        autorizacao: linha.tef_autorizacao
      }));
    }
  }

  return {
    ...vazio,
    vendas: visiveis.map((venda) => {
      const item = classificarVendaInterrompida(venda, porVenda.get(Number(venda.id)) || []);
      const tefsVenda = tefs.filter((linha) => Number(linha.venda_id) === Number(venda.id));
      const qtdRecebimentos = recebimentos.filter((linha) => Number(linha.venda_id) === Number(venda.id)).length;
      const qtdPagamentos = pagamentos.filter((linha) => Number(linha.venda_id) === Number(venda.id)).length;
      item.regularizacao_comercial_permitida = avaliacaoComercial(
        venda,
        tefsVenda,
        qtdRecebimentos,
        qtdPagamentos
      );
      item.cancelamento_sem_captura_permitido = cancelamentoSemCapturaPermitido(
        venda,
        tefsVenda,
        qtdRecebimentos,
        qtdPagamentos
      );
      return item;
    })
  };
}

module.exports = {
  ROTULOS,
  classificarTentativa,
  classificarVendaInterrompida,
  vendaNoContexto,
  listarVendasInterrompidas
};
