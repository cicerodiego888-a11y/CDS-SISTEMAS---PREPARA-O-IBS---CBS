'use strict';

/**
 * Protocolo de parâmetros Destaxa 1.83 (fonte: docs oficiais 06/07/08/09/10).
 * Formato entrada/saída: chave=valor;chave=valor
 *
 * Identificação de ações no retorno 99 (doc 07 + Anexo I):
 * - OPÇÃO: presença do campo `opcao` (lista separada por `|`)
 * - COLETA: presença do campo `tipo` (sem `opcao`)
 * - DISPLAY: presença de `mensagem` sem `tipo` e sem `opcao`
 *
 * NÃO usar `acao=DISPLAY|COLETA|OPCAO` — esse formato NÃO está na documentação.
 */

const {
  CODIGO_ACAO_SOLICITADA,
  CODIGO_CLIENT_OK,
  CODIGOS_RESULTADO,
  CLASSIFICACAO_CODIGO,
  ESTADOS_TRANSACAO,
  TIPOS_ACAO,
  CAMPOS_META_ENTRADA
} = require('./destaxaConstantes');
const {
  classificarCodigoFinanceiro
} = require('../tefFinancialSafetyPolicy');

function comSegurancaFinanceira(resultado) {
  return {
    ...resultado,
    ...classificarCodigoFinanceiro(resultado.codigo, resultado.estadoTransacao)
  };
}

/** Chaves Destaxa que delimitam o fim do payload após `mensagem=QRCODE;`. */
const CHAVES_DELIMITADOR_QRCODE = Object.freeze([
  'tipo', 'timeout', 'chave', 'opcao', 'mascara'
]);

/**
 * DESTAXA-PIX-14 — detecta envelope documentado `mensagem=QRCODE;<payload>;tipo=...`
 * (ou `QRCODE;<payload>;...` no início). Não inventa payload; só separa segmentos.
 * @returns {{ payload: string, prefixo: string, sufixo: string }|null}
 */
function detectarEnvelopeQrcodeDestaxa(texto) {
  const bruto = String(texto || '');
  if (!bruto.trim()) return null;

  // `mensagem=QRCODE;<payload>;tipo=...` ou truncado `mensagem=QRCODE` / `mensagem=QRCODE;`
  const reMensagem = /(?:^|;)\s*mensagem=QRCODE(?=;|$)/i;
  const mMsg = reMensagem.exec(bruto);
  if (mMsg) {
    const aposMarcador = bruto.slice(mMsg.index + mMsg[0].length);
    const apos = aposMarcador.startsWith(';') ? aposMarcador.slice(1) : aposMarcador;
    // Se o próximo token já é chave=valor (payload ausente): mensagem=QRCODE;tipo=TXT
    const reInicioChave = new RegExp(
      `^(${CHAVES_DELIMITADOR_QRCODE.join('|')})=`,
      'i'
    );
    if (reInicioChave.test(apos.trim())) {
      return {
        payload: '',
        prefixo: bruto.slice(0, mMsg.index),
        sufixo: apos.trim()
      };
    }
    const reTerm = new RegExp(
      `;(${CHAVES_DELIMITADOR_QRCODE.join('|')})=`,
      'i'
    );
    const mTerm = reTerm.exec(apos);
    const fimPayload = mTerm ? mTerm.index : apos.length;
    return {
      payload: apos.slice(0, fimPayload).trim(),
      prefixo: bruto.slice(0, mMsg.index),
      sufixo: mTerm ? apos.slice(mTerm.index + 1) : ''
    };
  }

  const reBare = /^\s*QRCODE;/i;
  const mBare = reBare.exec(bruto);
  if (mBare) {
    const apos = bruto.slice(mBare.index + mBare[0].length);
    const reTerm = new RegExp(
      `;(${CHAVES_DELIMITADOR_QRCODE.join('|')})=`,
      'i'
    );
    const mTerm = reTerm.exec(apos);
    const fimPayload = mTerm ? mTerm.index : apos.length;
    return {
      payload: apos.slice(0, fimPayload).trim(),
      prefixo: '',
      sufixo: mTerm ? apos.slice(mTerm.index + 1) : ''
    };
  }

  return null;
}

function parseParesDestaxaSimples(texto, mapa) {
  for (const parte of String(texto || '').split(';')) {
    const p = parte.trim();
    if (!p || !p.includes('=')) continue;
    const idx = p.indexOf('=');
    const chave = p.slice(0, idx).trim();
    const valor = p.slice(idx + 1).trim();
    if (chave) mapa[chave] = valor;
  }
  return mapa;
}

function parseParametrosDestaxa(texto) {
  const mapa = {};
  if (!texto || !String(texto).trim()) return mapa;

  // DESTAXA-PIX-14 — preservar segmentos do envelope QRCODE (payload ≠ marcador "QRCODE").
  const envelope = detectarEnvelopeQrcodeDestaxa(texto);
  if (envelope) {
    parseParesDestaxaSimples(envelope.prefixo, mapa);
    parseParesDestaxaSimples(envelope.sufixo, mapa);
    mapa.mensagem = envelope.payload;
    mapa.qrcode_envelope = true;
    mapa.qrcode_payload = envelope.payload;
    return mapa;
  }

  return parseParesDestaxaSimples(texto, mapa);
}

/**
 * Monta string Destaxa "chave=valor;chave=valor".
 * Remove chaves de metadado do adapter (operacao/funcao/campos) — não fazem parte
 * do parâmetro `entrada` da DLL (operacao é parâmetro separado em iniciaTransacaoDestaxa).
 * Ordem: não confirmado na doc como obrigatória; usa ordem de inserção do objeto.
 */
function buildTransactionInput(campos = {}) {
  const pares = [];
  const chaves = [];
  for (const [chave, valor] of Object.entries(campos || {})) {
    if (CAMPOS_META_ENTRADA.has(chave)) continue;
    if (valor == null) continue;
    if (typeof valor === 'object') continue;
    const texto = String(valor).trim();
    if (!texto || texto === 'undefined' || texto === 'null') continue;
    pares.push(`${chave}=${texto}`);
    chaves.push(chave);
  }
  return {
    texto: pares.join(';'),
    chaves,
    campos: { ...campos }
  };
}

/**
 * Converte valor em reais (número ou texto "1.00"/"1,00") para centavos inteiros.
 * Retorna null quando o valor não é um montante monetário positivo com até 2 casas.
 */
function valorReaisParaCentavos(valor) {
  if (valor == null || typeof valor === 'object') return null;
  const texto = String(valor).trim().replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(texto)) return null;
  const [inteiro, fracao = ''] = texto.split('.');
  const centavos = Number(inteiro) * 100 + Number(fracao.padEnd(2, '0'));
  return Number.isSafeInteger(centavos) && centavos > 0 ? centavos : null;
}

function erroValorNaoPermitido() {
  const erro = new Error('valorCentavos deve ser inteiro positivo');
  erro.codigo = 'DESTAXA_VALOR_NAO_PERMITIDO';
  return erro;
}

/**
 * Conversão única valor interno CDS (centavos inteiros) → `transacao_valor` Destaxa.
 * Formato oficial (docs/06 "Ex: 100.99"; exemplos dotnet/java/clang "100.00", "23.49"):
 * reais com ponto decimal e 2 casas. 100 centavos → "1.00".
 */
function formatarValorDestaxa(valorCentavos) {
  if (!Number.isSafeInteger(valorCentavos) || valorCentavos <= 0) {
    throw erroValorNaoPermitido();
  }
  const reais = Math.floor(valorCentavos / 100);
  const centavos = String(valorCentavos % 100).padStart(2, '0');
  return `${reais}.${centavos}`;
}

/**
 * Valores de `transacao_tipo_cartao` alinhados aos examples oficiais Destaxa 1.83
 * (java/dotnet) e ao token de docs/07 (`Debito|Credito`).
 * MRT-50.73: literal canônico CDS = `Debito` (ASCII), não `Débito` (docs/06).
 * `Credito` permanece sem acento.
 */
const TIPOS_CARTAO_CRT_DOCUMENTADOS = Object.freeze({
  DEBITO: 'Debito',
  CREDITO: 'Credito'
});

/** Valores documentados em docs/06 para `transacao_pagamento`. */
const FORMAS_PAGAMENTO_CRT_DOCUMENTADAS = Object.freeze({
  A_VISTA: 'A vista',
  PARCELADO: 'Parcelado',
  PRE_DATADO: 'Pré-datado'
});

/** RTF Destaxa DLL 1.83 — `transacao_financiado` (somente Parcelado). */
const FINANCIADORES_CRT_DOCUMENTADOS = Object.freeze({
  ESTABELECIMENTO: 'Estabelecimento',
  ADMINISTRADORA: 'Administradora'
});

/** Limites CDS para quantidade enviada em `transacao_parcela` (crédito). */
const PARCELAS_CRT_MIN = 1;
const PARCELAS_CRT_MAX = 12;

function normalizarTipoPdvParaCrt(tipoPdv) {
  return String(tipoPdv || '')
    .toLowerCase()
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

/**
 * Mapeia a classificação já feita no PDV/CDS para o campo oficial Destaxa.
 * `cartao`/`tef` genéricos → null (Client pode solicitar via 99).
 * Não inventa Voucher nem outros rótulos fora da doc 1.83.
 */
function mapearTipoCartaoCrt(tipoPdv) {
  const tipo = normalizarTipoPdvParaCrt(tipoPdv);
  if (!tipo) return null;
  if (tipo.includes('debito')) return TIPOS_CARTAO_CRT_DOCUMENTADOS.DEBITO;
  if (tipo.includes('credito')) return TIPOS_CARTAO_CRT_DOCUMENTADOS.CREDITO;
  return null;
}

/**
 * Forma de pagamento Destaxa a partir da modalidade CDS.
 * Debito → `A vista`. Crédito com parcelas > 1 → `Parcelado`; senão `A vista`.
 * `Pré-datado` só entra se o chamador informar explicitamente o valor documentado.
 */
function mapearFormaPagamentoCrt(tipoPdv, parcelas) {
  const tipoCartao = mapearTipoCartaoCrt(tipoPdv);
  if (tipoCartao === TIPOS_CARTAO_CRT_DOCUMENTADOS.DEBITO) {
    return FORMAS_PAGAMENTO_CRT_DOCUMENTADAS.A_VISTA;
  }
  if (tipoCartao === TIPOS_CARTAO_CRT_DOCUMENTADOS.CREDITO) {
    const qtd = Number(parcelas);
    if (Number.isFinite(qtd) && qtd > 1) {
      return FORMAS_PAGAMENTO_CRT_DOCUMENTADAS.PARCELADO;
    }
    return FORMAS_PAGAMENTO_CRT_DOCUMENTADAS.A_VISTA;
  }
  return null;
}

function valorCampoCrtDocumentado(valor, permitidos) {
  const texto = String(valor || '').trim();
  return Object.values(permitidos).includes(texto) ? texto : null;
}

function erroParcelasCrtInvalidas(parcelas) {
  const erro = new Error(
    `Quantidade de parcelas CRT inválida (${parcelas}). `
      + `Informe inteiro entre ${PARCELAS_CRT_MIN} e ${PARCELAS_CRT_MAX}.`
  );
  erro.codigo = 'DESTAXA_PARCELAS_CRT_INVALIDAS';
  return erro;
}

function erroFinanciadoAdministradoraNaoImplementado() {
  const erro = new Error(
    'Parcelamento pela Administradora não está implementado no CDS. '
      + 'Use financiado=Estabelecimento.'
  );
  erro.codigo = 'DESTAXA_FINANCIADO_ADMINISTRADORA_NAO_IMPLEMENTADO';
  return erro;
}

/**
 * Normaliza `parcelas` informadas para CRT crédito.
 * `null`/`undefined`/'' → null (omitido; Client pode coletar via 99).
 * Caso contrário: inteiro 1..12 ou lança DESTAXA_PARCELAS_CRT_INVALIDAS.
 */
function normalizarParcelasCrtInformadas(parcelas) {
  if (parcelas == null || parcelas === '') return null;
  const qtd = typeof parcelas === 'number' ? parcelas : Number(parcelas);
  if (!Number.isInteger(qtd) || qtd < PARCELAS_CRT_MIN || qtd > PARCELAS_CRT_MAX) {
    throw erroParcelasCrtInvalidas(parcelas);
  }
  return qtd;
}

/**
 * Entrada CRT (parâmetro `entrada` de iniciaTransacaoDestaxa).
 * Campos docs/06 + RTF 1.83: valor, tipo, forma; quando Parcelado crédito 2–12x,
 * também `transacao_parcela` + `transacao_financiado=Estabelecimento`.
 * `operacao=CRT` NÃO entra aqui — é parâmetro separado da DLL.
 * Compatível com retorno 99: campos omitidos podem ser solicitados pelo Client;
 * campos explícitos preservam a escolha do PDV e não substituem coletas restantes
 * (senha PinPad, etc.).
 */
function buildCrtInput({
  valorCentavos,
  tipoPdv = null,
  parcelas = null,
  tipoCartao = null,
  formaPagamento = null,
  financiado = null
} = {}) {
  const campos = {
    transacao_valor: formatarValorDestaxa(valorCentavos)
  };
  const tipo = valorCampoCrtDocumentado(tipoCartao, TIPOS_CARTAO_CRT_DOCUMENTADOS)
    || mapearTipoCartaoCrt(tipoPdv);
  const forma = valorCampoCrtDocumentado(formaPagamento, FORMAS_PAGAMENTO_CRT_DOCUMENTADAS)
    || mapearFormaPagamentoCrt(tipoPdv, parcelas);
  if (tipo) campos.transacao_tipo_cartao = tipo;
  if (forma) campos.transacao_pagamento = forma;

  // Crédito: valida quantidade quando informada (1 = à vista; 2–12 = parcelado).
  const qtdParcelas = tipo === TIPOS_CARTAO_CRT_DOCUMENTADOS.CREDITO
    || forma === FORMAS_PAGAMENTO_CRT_DOCUMENTADAS.PARCELADO
    ? normalizarParcelasCrtInformadas(parcelas)
    : null;

  // RTF 1.83: parcela + financiado somente com pagamento Parcelado.
  // TEF-CREDITO-PROTOCOLO-01: financiador fixo Estabelecimento (sem juros CDS;
  // Administradora fora de escopo).
  if (forma === FORMAS_PAGAMENTO_CRT_DOCUMENTADAS.PARCELADO
    && tipo === TIPOS_CARTAO_CRT_DOCUMENTADOS.CREDITO) {
    if (qtdParcelas == null || qtdParcelas < 2) {
      throw erroParcelasCrtInvalidas(parcelas);
    }
    const finInformado = valorCampoCrtDocumentado(financiado, FINANCIADORES_CRT_DOCUMENTADOS);
    if (finInformado === FINANCIADORES_CRT_DOCUMENTADOS.ADMINISTRADORA) {
      throw erroFinanciadoAdministradoraNaoImplementado();
    }
    campos.transacao_parcela = String(qtdParcelas);
    campos.transacao_financiado = FINANCIADORES_CRT_DOCUMENTADOS.ESTABELECIMENTO;
  }

  return buildTransactionInput(campos);
}

/**
 * Entrada PIX (docs/06 + RTF §3 Digital Pagar).
 * Campo documentado na entrada de exemplo: somente `transacao_valor`.
 * `operacao=PIX` é parâmetro separado da DLL — não entra em `entrada`.
 * Não inventa campos de cartão/pagamento para PIX.
 */
function buildPixInput({ valorCentavos } = {}) {
  return buildTransactionInput({
    transacao_valor: formatarValorDestaxa(valorCentavos)
  });
}

/**
 * Tokens de `tipo` Destaxa (aceita `|` ou `;`, ex.: TXT;PNG;TXT).
 */
function tokensTipoDadoQr(tipoBruto) {
  return String(tipoBruto || '')
    .toUpperCase()
    .split(/[|;]/)
    .map((t) => t.trim())
    .filter(Boolean);
}

/**
 * Classifica payload QR já separado do marcador QRCODE.
 * Não inventa EMV/PNG: só reconhece formatos explícitos / magic bytes.
 */
function classificarPayloadQrPix(payloadBruto, tipoBruto) {
  const payload = String(payloadBruto == null ? '' : payloadBruto).trim();
  const tokens = tokensTipoDadoQr(tipoBruto);
  const sugerePng = tokens.includes('PNG');
  const sugereTxt = tokens.includes('TXT');
  const { TIPOS_DADO_COLETA_PIX_QR } = require('./destaxaConstantes');

  if (!payload || /^QRCODE$/i.test(payload)) {
    return {
      pixCopiaCola: null,
      pixQrPngBase64: null,
      exibirQrTela: false,
      tipoQr: null,
      formatoDetectado: 'INVALIDO_MARCADOR_OU_VAZIO'
    };
  }

  if (/^00020\d/.test(payload)) {
    return {
      pixCopiaCola: payload,
      pixQrPngBase64: null,
      exibirQrTela: true,
      tipoQr: sugereTxt ? TIPOS_DADO_COLETA_PIX_QR.TXT : 'EMV',
      formatoDetectado: 'EMV'
    };
  }

  if (/^data:image\/png;base64,/i.test(payload) || /^iVBOR/i.test(payload)) {
    const b64 = payload.replace(/^data:image\/png;base64,/i, '');
    return {
      pixCopiaCola: null,
      pixQrPngBase64: b64 || null,
      exibirQrTela: Boolean(b64),
      tipoQr: TIPOS_DADO_COLETA_PIX_QR.PNG,
      formatoDetectado: 'PNG_BASE64'
    };
  }

  // PNG em hex (magic 89 50 4E 47) — mesma sequência de bytes; só muda encoding p/ data URL.
  const hexCompacto = payload.replace(/\s+/g, '');
  if (/^89504E47/i.test(hexCompacto) && /^[0-9A-Fa-f]+$/.test(hexCompacto) && hexCompacto.length % 2 === 0) {
    try {
      const b64 = Buffer.from(hexCompacto, 'hex').toString('base64');
      return {
        pixCopiaCola: null,
        pixQrPngBase64: b64,
        exibirQrTela: Boolean(b64),
        tipoQr: TIPOS_DADO_COLETA_PIX_QR.PNG,
        formatoDetectado: 'PNG_HEX'
      };
    } catch (_) {
      return {
        pixCopiaCola: null,
        pixQrPngBase64: null,
        exibirQrTela: false,
        tipoQr: null,
        formatoDetectado: 'PNG_HEX_INVALIDO'
      };
    }
  }

  if (sugerePng && /^[A-Za-z0-9+/=\s]+$/.test(payload) && payload.replace(/\s/g, '').length >= 32) {
    const b64 = payload.replace(/\s/g, '');
    return {
      pixCopiaCola: null,
      pixQrPngBase64: b64,
      exibirQrTela: true,
      tipoQr: TIPOS_DADO_COLETA_PIX_QR.PNG,
      formatoDetectado: 'PNG_BASE64_TIPO'
    };
  }

  if (sugereTxt) {
    return {
      pixCopiaCola: payload,
      pixQrPngBase64: null,
      exibirQrTela: true,
      tipoQr: TIPOS_DADO_COLETA_PIX_QR.TXT,
      formatoDetectado: 'TXT'
    };
  }

  return {
    pixCopiaCola: null,
    pixQrPngBase64: null,
    exibirQrTela: false,
    tipoQr: null,
    formatoDetectado: 'INVALIDO_OU_INCOMPLETO'
  };
}

/**
 * Extrai QR/string PIX da saída 99 (RTF §3 + envelope QRCODE;payload;tipo=...).
 * Campos oficiais: `mensagem`, `tipo`. Não reconstrói PIX por inferência.
 * @returns {{ pixCopiaCola: string|null, pixQrPngBase64: string|null, exibirQrTela: boolean, tipoQr: string|null, formatoDetectado?: string }}
 */
function extrairQrPixDaAcao(acaoOuSaida = null) {
  const vazio = {
    pixCopiaCola: null,
    pixQrPngBase64: null,
    exibirQrTela: false,
    tipoQr: null,
    formatoDetectado: null
  };
  if (acaoOuSaida == null) return vazio;

  let acao = acaoOuSaida;
  let saidaBruta = null;
  if (typeof acaoOuSaida === 'string') {
    saidaBruta = acaoOuSaida;
    acao = parseAcaoSolicitada(acaoOuSaida);
  }
  if (!acao || typeof acao !== 'object') return vazio;

  const tipoBruto = String(
    acao.tipoDado
    || acao.parametros?.tipo
    || ''
  ).trim();

  let mensagem = String(
    acao.parametros?.qrcode_payload
    || acao.mensagem
    || ''
  ).trim();

  // Se a ação ainda trouxe o marcador cru, tentar envelope na saída / mensagem.
  if (!mensagem || /^QRCODE$/i.test(mensagem) || /^QRCODE;/i.test(mensagem)) {
    const fonte = saidaBruta
      || (acao.parametros && acao.parametros.saidaOriginal)
      || (typeof acao.saida === 'string' ? acao.saida : null)
      || (mensagem && /^QRCODE;/i.test(mensagem) ? mensagem : null);
    if (fonte) {
      const env = detectarEnvelopeQrcodeDestaxa(fonte);
      if (env) {
        mensagem = env.payload;
        if (!tipoBruto && env.sufixo) {
          const tmp = {};
          parseParesDestaxaSimples(env.sufixo, tmp);
          return classificarPayloadQrPix(mensagem, tmp.tipo || '');
        }
      }
    }
  }

  if (!mensagem) return vazio;
  return classificarPayloadQrPix(mensagem, tipoBruto);
}

/** True quando a ação 99 deve exibir QR PIX no PDV (ack vazio após exibir). */
function ehExibicaoQrPix(acao = null) {
  const qr = extrairQrPixDaAcao(acao);
  return qr.exibirQrTela === true;
}

/**
 * Aborto Destaxa por timeout/rede do Client (ex.: resposta 078 / mensagem de tempo).
 * Não é aprovação, nem cancelamento explícito do operador/cliente humano.
 * Código DLL 09 sozinho NÃO basta — exige evidência em saida/parametros.
 */
function evidenciarAbortoTimeoutDestaxa(saidaOuParametros = null, codigo = null) {
  const codigoNorm = String(codigo || '').trim().toUpperCase();
  if (codigoNorm === '08') return true;
  const parametros = typeof saidaOuParametros === 'string'
    ? parseParametrosDestaxa(saidaOuParametros)
    : (saidaOuParametros && typeof saidaOuParametros === 'object' ? saidaOuParametros : {});
  const respostaBruta = String(
    parametros.transacao_resposta
      || parametros.resposta
      || parametros.coletaTransacaoResposta
      || ''
  ).trim();
  const resposta = respostaBruta.replace(/^0+/, '') || (respostaBruta === '0' ? '0' : '');
  if (resposta === '78') return true;
  const mensagem = String(parametros.mensagem || '').toLowerCase();
  if (/tempo de resposta foi excedido|tempo limite|timeout|excedid[oa].*tente novamente|problema de conex[aã]o/.test(mensagem)) {
    return true;
  }
  return false;
}

function classificarCodigoTransacao(codigo, opcoes = null) {
  const chave = String(codigo || '').trim().toUpperCase();
  const meta = CODIGOS_RESULTADO[chave] || null;
  const saidaOuParametros = opcoes && typeof opcoes === 'object'
    ? (opcoes.parametros || opcoes.saida || opcoes)
    : opcoes;
  const timeoutAbort = evidenciarAbortoTimeoutDestaxa(saidaOuParametros, chave);

  if (chave === CODIGO_CLIENT_OK) {
    return comSegurancaFinanceira({
      codigo: chave,
      classificacao: CLASSIFICACAO_CODIGO.SUCCESS,
      estadoTransacao: ESTADOS_TRANSACAO.SUCCESS,
      conhecido: true,
      descricao: meta?.descricao || 'API executada com sucesso'
    });
  }
  if (chave === CODIGO_ACAO_SOLICITADA) {
    return comSegurancaFinanceira({
      codigo: chave,
      classificacao: CLASSIFICACAO_CODIGO.ACTION_REQUIRED,
      estadoTransacao: ESTADOS_TRANSACAO.WAITING_ACTION,
      conhecido: true,
      descricao: meta?.descricao || 'Client solicita uma ação da AC'
    });
  }
  if (chave === '08' || (chave === '09' && timeoutAbort)) {
    const parametros = typeof saidaOuParametros === 'string'
      ? parseParametrosDestaxa(saidaOuParametros)
      : (saidaOuParametros && typeof saidaOuParametros === 'object' && !Array.isArray(saidaOuParametros)
        ? saidaOuParametros
        : {});
    const mensagemTimeout = String(parametros.mensagem || '').trim();
    return comSegurancaFinanceira({
      codigo: chave,
      classificacao: CLASSIFICACAO_CODIGO.TIMEOUT,
      estadoTransacao: ESTADOS_TRANSACAO.TIMEOUT,
      conhecido: true,
      descricao: mensagemTimeout
        || meta?.descricao
        || 'Tempo limite de espera excedido',
      timeoutAbortClient: true
    });
  }
  if (['03', '04', '09'].includes(chave)) {
    return comSegurancaFinanceira({
      codigo: chave,
      classificacao: CLASSIFICACAO_CODIGO.DENIED,
      estadoTransacao: ESTADOS_TRANSACAO.DENIED,
      conhecido: Boolean(meta),
      descricao: meta?.descricao || 'Transação cancelada'
    });
  }
  if (chave === 'A0') {
    return comSegurancaFinanceira({
      codigo: chave,
      classificacao: CLASSIFICACAO_CODIGO.UNCONFIRMED,
      estadoTransacao: ESTADOS_TRANSACAO.UNCONFIRMED,
      conhecido: true,
      descricao: meta?.descricao || 'Uma ou mais transações não foram confirmadas corretamente'
    });
  }
  if (chave === 'A1') {
    return comSegurancaFinanceira({
      codigo: chave,
      classificacao: CLASSIFICACAO_CODIGO.BLOCKED,
      estadoTransacao: ESTADOS_TRANSACAO.BLOCKED,
      conhecido: true,
      descricao: meta?.descricao || 'Existem transações não confirmadas'
    });
  }
  if (['FF', 'F0', 'F1', 'F2', 'FE', '05', '06', '07'].includes(chave)) {
    return comSegurancaFinanceira({
      codigo: chave,
      classificacao: CLASSIFICACAO_CODIGO.ERROR,
      estadoTransacao: ESTADOS_TRANSACAO.ERROR,
      conhecido: Boolean(meta),
      descricao: meta?.descricao || 'Erro'
    });
  }
  return comSegurancaFinanceira({
    codigo: chave || '??',
    classificacao: CLASSIFICACAO_CODIGO.UNKNOWN,
    estadoTransacao: ESTADOS_TRANSACAO.UNKNOWN,
    conhecido: false,
    descricao: 'Código Destaxa não documentado em 09-tabela-codigos-de-retorno'
  });
}

/**
 * Interpreta saída do retorno 99 conforme docs/07 e Anexo I (docs/10).
 * Extensão CDS: `chave` sem `tipo`/`opcao` (ex.: coleta PinPad
 * `transacao_cartao_numero`) é COLETA — não DISPLAY. Evita display_ack
 * indevido e preserva ack PinPad (`informacao=`).
 */
function parseAcaoSolicitada(saidaBruta) {
  const parametros = parseParametrosDestaxa(saidaBruta);
  // Envelope QRCODE: mensagem já é o payload; marcar COLETA mesmo se tipo vier ambíguo.
  const mensagem = parametros.mensagem || '';
  const temOpcao = Object.prototype.hasOwnProperty.call(parametros, 'opcao');
  const temTipo = Object.prototype.hasOwnProperty.call(parametros, 'tipo');
  const temQrcodeEnvelope = parametros.qrcode_envelope === true;
  const chave = parametros.chave != null && String(parametros.chave).trim()
    ? String(parametros.chave).trim()
    : null;

  if (temOpcao) {
    const opcoes = String(parametros.opcao || '')
      .split('|')
      .map((o) => o.trim())
      .filter(Boolean);
    return {
      tipo: TIPOS_ACAO.OPCAO,
      mensagem,
      opcoes,
      tipoDado: parametros.tipo || null,
      mascara: parametros.mascara || null,
      chave,
      timeout: parametros.timeout || null,
      parametros
    };
  }

  if (temTipo || chave || temQrcodeEnvelope) {
    return {
      tipo: TIPOS_ACAO.COLETA,
      mensagem,
      tipoDado: parametros.tipo || null,
      mascara: parametros.mascara || null,
      chave,
      timeout: parametros.timeout || null,
      parametros
    };
  }

  if (mensagem) {
    return {
      tipo: TIPOS_ACAO.DISPLAY,
      mensagem,
      parametros
    };
  }

  return {
    tipo: null,
    mensagem: '',
    parametros,
    acaoDesconhecida: true,
    observacao: 'saida 99 sem mensagem/tipo/opcao — formato não reconhecido pela doc 07'
  };
}

function estadoPorAcao(acao) {
  if (!acao?.tipo) return ESTADOS_TRANSACAO.WAITING_ACTION;
  if (acao.tipo === TIPOS_ACAO.DISPLAY) return ESTADOS_TRANSACAO.DISPLAY;
  if (acao.tipo === TIPOS_ACAO.COLETA) return ESTADOS_TRANSACAO.COLLECT;
  if (acao.tipo === TIPOS_ACAO.OPCAO) return ESTADOS_TRANSACAO.OPTION;
  return ESTADOS_TRANSACAO.WAITING_ACTION;
}

/**
 * Monta entrada de continuaTransacaoDestaxa após ação 99.
 * Doc 07: coleta → informacao=<valor>; display → entrada vazia.
 * Resposta de opção: não confirmado se deve usar `informacao` ou `opcao` — doc cita
 * informacao para coleta; para opção o valor selecionado também usa informacao
 * quando a AC digitou/escolheu (inferência não feita — preferir informacao se valor dado).
 */
function buildContinuaInput(resposta = {}) {
  if (resposta == null || resposta === '') {
    return buildTransactionInput({});
  }
  if (typeof resposta === 'string') {
    // Se já veio no formato Destaxa, preservar; se for só o valor coletado, usar informacao=
    if (resposta.includes('=')) {
      return { texto: resposta, chaves: ['raw'], campos: { raw: resposta } };
    }
    return buildTransactionInput({ informacao: resposta });
  }
  if (resposta.informacao != null) {
    return buildTransactionInput({ informacao: resposta.informacao });
  }
  if (resposta.entradaVazia === true || resposta.displayAck === true) {
    return buildTransactionInput({});
  }
  // Não inventar alias valor→informacao sem doc; aceitar apenas chaves Destaxa explícitas
  return buildTransactionInput(resposta);
}

/**
 * TEF-DESTAXA-51.54 — CNPJ da credenciadora/rede a partir do campo oficial CRT
 * `transacao_rede_cnpj` (docs/06 saída). Nunca deduz de comprovante, provedor,
 * conf Destaxa (18.760.540/0001-39) ou configuração do estabelecimento.
 * @returns {string|null} 14 dígitos ou null
 */
function normalizarCnpjCredenciadoraDestaxa(valor) {
  if (valor == null) return null;
  const digitos = String(valor).replace(/\D/g, '');
  return digitos.length === 14 ? digitos : null;
}

/**
 * Extrai CNPJ fiscal validado dos parâmetros Destaxa (somente `transacao_rede_cnpj`).
 */
function extrairCnpjCredenciadoraDeParametros(parametros = {}) {
  if (!parametros || typeof parametros !== 'object') return null;
  if (!Object.prototype.hasOwnProperty.call(parametros, 'transacao_rede_cnpj')) {
    return null;
  }
  return normalizarCnpjCredenciadoraDestaxa(parametros.transacao_rede_cnpj);
}

/**
 * DESTAXA-REPRINT-09 — identifica rótulo semântico no texto da via.
 * Não altera o conteúdo; só classifica.
 * @returns {{ rotulo: 'cliente'|'estabelecimento'|null, motivo: string|null }}
 */
function identificarRotuloViaComprovante(texto) {
  if (texto == null || String(texto).trim() === '') {
    return { rotulo: null, motivo: 'ausente' };
  }
  const bruto = String(texto);
  const temCliente = /via\s+cliente/i.test(bruto);
  const temEstabelecimento = /via\s+estabelecimento/i.test(bruto);
  if (temCliente && temEstabelecimento) {
    return { rotulo: null, motivo: 'conflito_interno' };
  }
  if (temCliente) return { rotulo: 'cliente', motivo: null };
  if (temEstabelecimento) return { rotulo: 'estabelecimento', motivo: null };
  return { rotulo: null, motivo: 'sem_rotulo' };
}

/**
 * DESTAXA-REPRINT-09 — associa vias CDS por rótulo textual, independente da ordem Destaxa.
 * Conclusivo só com um Cliente e um Estabelecimento inequívocos.
 * Caso contrário: fallback 1via→cliente / 2via→loja (comportamento legado).
 */
function classificarViasComprovanteDestaxa(comprovante1via, comprovante2via) {
  const texto1 = comprovante1via != null && String(comprovante1via).trim() !== ''
    ? String(comprovante1via)
    : null;
  const texto2 = comprovante2via != null && String(comprovante2via).trim() !== ''
    ? String(comprovante2via)
    : null;

  const r1 = identificarRotuloViaComprovante(texto1);
  const r2 = identificarRotuloViaComprovante(texto2);

  const fallback = {
    conclusivo: false,
    estrategia: 'fallback_ordem_destaxa',
    comprovanteCliente: texto1,
    comprovanteLoja: texto2,
    via1Rotulo: r1.rotulo,
    via2Rotulo: r2.rotulo,
    via1Motivo: r1.motivo,
    via2Motivo: r2.motivo,
    motivo: null
  };

  if (!texto1 || !texto2) {
    fallback.motivo = 'incompleto';
    return fallback;
  }
  if (r1.motivo === 'conflito_interno' || r2.motivo === 'conflito_interno') {
    fallback.motivo = 'rotulo_conflitante';
    return fallback;
  }
  if (!r1.rotulo || !r2.rotulo) {
    fallback.motivo = r1.motivo === 'sem_rotulo' || r2.motivo === 'sem_rotulo'
      ? 'rotulo_ausente'
      : 'incompleto';
    return fallback;
  }
  if (r1.rotulo === r2.rotulo) {
    fallback.motivo = 'rotulos_duplicados';
    return fallback;
  }

  return {
    conclusivo: true,
    estrategia: 'rotulo_semantico',
    comprovanteCliente: r1.rotulo === 'cliente' ? texto1 : texto2,
    comprovanteLoja: r1.rotulo === 'estabelecimento' ? texto1 : texto2,
    via1Rotulo: r1.rotulo,
    via2Rotulo: r2.rotulo,
    via1Motivo: null,
    via2Motivo: null,
    motivo: null
  };
}

function registrarDiagnosticoClassificacaoVias(classificacao) {
  if (!classificacao || classificacao.conclusivo === true) return;
  try {
    console.warn('[TEF-VIAS] classificacao nao conclusiva', {
      motivo: classificacao.motivo || 'inconclusivo',
      estrategia: classificacao.estrategia,
      via1Rotulo: classificacao.via1Rotulo,
      via2Rotulo: classificacao.via2Rotulo,
      via1Motivo: classificacao.via1Motivo,
      via2Motivo: classificacao.via2Motivo
    });
  } catch (_) {
    // Diagnóstico nunca interrompe a captura.
  }
}

/**
 * TEF-DESTAXA-51.25 — extrai evidências oficiais do retorno 00 (docs/06).
 * TEF-DESTAXA-51.54 — inclui `transacao_rede_cnpj` / cnpj_credenciadora normalizado.
 * DESTAXA-REPRINT-09 — associa comprovanteCliente/Loja por rótulo semântico quando inequívoco.
 * Preserva nomes/formatos Destaxa; não inventa campos nem altera textos.
 * @param {object|string|null} resultadoOuSaida - resposta do ciclo (com .saida) ou string chave=valor
 */
function extrairEvidenciasRetorno00(resultadoOuSaida = null) {
  const saida = typeof resultadoOuSaida === 'string'
    ? resultadoOuSaida
    : (resultadoOuSaida?.saida
      || resultadoOuSaida?.evidencias?.saidaOriginal
      || '');
  const parametros = typeof resultadoOuSaida === 'object' && resultadoOuSaida?.parametros
    && typeof resultadoOuSaida.parametros === 'object'
    ? { ...resultadoOuSaida.parametros }
    : parseParametrosDestaxa(saida);

  const nsu = Object.prototype.hasOwnProperty.call(parametros, 'transacao_nsu')
    ? parametros.transacao_nsu
    : null;
  const autorizacao = Object.prototype.hasOwnProperty.call(parametros, 'transacao_autorizacao')
    ? parametros.transacao_autorizacao
    : null;
  const comprovante1via = Object.prototype.hasOwnProperty.call(parametros, 'transacao_comprovante_1via')
    ? parametros.transacao_comprovante_1via
    : null;
  const comprovante2via = Object.prototype.hasOwnProperty.call(parametros, 'transacao_comprovante_2via')
    ? parametros.transacao_comprovante_2via
    : null;
  const redeCnpjBruto = Object.prototype.hasOwnProperty.call(parametros, 'transacao_rede_cnpj')
    ? parametros.transacao_rede_cnpj
    : null;
  const cnpjCredenciadora = extrairCnpjCredenciadoraDeParametros(parametros);
  const rede = Object.prototype.hasOwnProperty.call(parametros, 'transacao_rede')
    ? parametros.transacao_rede
    : null;
  const administradora = Object.prototype.hasOwnProperty.call(parametros, 'transacao_administradora')
    ? parametros.transacao_administradora
    : null;

  const nsuOk = nsu != null && String(nsu).trim() !== '';
  const autorizacaoOk = autorizacao != null && String(autorizacao).trim() !== '';
  const via1Ok = comprovante1via != null && String(comprovante1via).trim() !== '';
  const via2Ok = comprovante2via != null && String(comprovante2via).trim() !== '';

  const viasClassificadas = classificarViasComprovanteDestaxa(
    via1Ok ? comprovante1via : null,
    via2Ok ? comprovante2via : null
  );
  registrarDiagnosticoClassificacaoVias(viasClassificadas);

  return {
    transacao_nsu: nsuOk ? String(nsu) : (nsu == null ? null : String(nsu)),
    transacao_autorizacao: autorizacaoOk ? String(autorizacao) : (autorizacao == null ? null : String(autorizacao)),
    transacao_comprovante_1via: via1Ok ? String(comprovante1via) : (comprovante1via == null ? null : String(comprovante1via)),
    transacao_comprovante_2via: via2Ok ? String(comprovante2via) : (comprovante2via == null ? null : String(comprovante2via)),
    transacao_rede_cnpj: redeCnpjBruto == null ? null : String(redeCnpjBruto),
    transacao_rede: rede == null ? null : String(rede).trim() || null,
    transacao_administradora: administradora == null ? null : String(administradora).trim() || null,
    nsu: nsuOk ? String(nsu) : null,
    autorizacao: autorizacaoOk ? String(autorizacao) : null,
    comprovanteCliente: viasClassificadas.comprovanteCliente,
    comprovanteLoja: viasClassificadas.comprovanteLoja,
    viasClassificacao: {
      conclusivo: viasClassificadas.conclusivo === true,
      estrategia: viasClassificadas.estrategia,
      motivo: viasClassificadas.motivo || null
    },
    cnpj_credenciadora: cnpjCredenciadora,
    adquirente: rede == null ? null : String(rede).trim() || null,
    bandeira: administradora == null ? null : String(administradora).trim() || null,
    parametros,
    saidaOriginal: saida == null ? '' : String(saida),
    completa: nsuOk === true,
    parcial: nsuOk !== true
      || (Object.prototype.hasOwnProperty.call(parametros, 'transacao_autorizacao') && !autorizacaoOk)
      || (Object.prototype.hasOwnProperty.call(parametros, 'transacao_comprovante_1via') && !via1Ok)
      || (Object.prototype.hasOwnProperty.call(parametros, 'transacao_comprovante_2via') && !via2Ok)
  };
}

/**
 * TEF-DESTAXA-51.25 — classificação técnica de A1 sem finalização automática.
 * @param {'iniciaClientDestaxa'|'iniciaTransacaoDestaxa'|string} origemApi
 */
function classificarRetornoA1(origemApi, detalhes = {}) {
  const origem = String(origemApi || '').trim() || 'desconhecida';
  return {
    codigo: 'A1',
    classificacao: CLASSIFICACAO_CODIGO.BLOCKED,
    financialState: 'BLOCKED',
    retryAllowed: false,
    finalizacaoAutomatica: false,
    origemApi: origem,
    mensagem: CODIGOS_RESULTADO.A1?.descricao
      || 'Existem transações não confirmadas. Confirmar ou cancelar antes de novas transações.',
    exigeIdentificacaoPendencia: true,
    exigeAutorizacaoExplicita: true,
    ...detalhes
  };
}

/**
 * Teste 16 — timeout da leitura do QR PIX sem captura.
 * Código 08/09 (ou TIMEOUT) sem NSU/TXID encerra a transação.
 * Cartão com 09/UNKNOWN (Teste 14) não entra aqui.
 */
function timeoutLeituraQrPixSemCaptura(retornoBruto = {}, tipoOperacao = '') {
  const tipo = String(
    tipoOperacao || retornoBruto.tipo || retornoBruto.operacao || retornoBruto.modalidade || ''
  ).toUpperCase();
  if (!tipo.includes('PIX')) return false;
  if (retornoBruto.requerContinuacao === true) return false;
  if (String(retornoBruto.nsu || '').trim() || String(retornoBruto.autorizacao || '').trim()) return false;
  const payload = retornoBruto.payloadRetorno || retornoBruto.payload_retorno || {};
  if (String(retornoBruto.txid || payload.txid || payload.pix_txid || '').trim()) return false;
  const codigoBruto = String(
    payload.codigoDestaxa || retornoBruto.codigoDestaxa || ''
  ).trim().toUpperCase();
  const codigo = /^\d+$/.test(codigoBruto) ? (codigoBruto.replace(/^0+/, '') || '0') : codigoBruto;
  if (codigo === '99') return false;
  const classificacao = String(retornoBruto.classificacao || payload.classificacao || '').toUpperCase();
  const estado = String(retornoBruto.estado || '').toUpperCase();
  const financeiro = String(retornoBruto.financialState || '').toUpperCase();
  const timeoutCliente = codigo === '8' || codigo === '9'
    || classificacao === 'TIMEOUT'
    || estado === 'TIMEOUT'
    || financeiro === 'TIMEOUT'
    || retornoBruto.timeoutQrPix === true
    || (financeiro === 'INEXISTENT' && classificacao === 'TIMEOUT')
    || evidenciarAbortoTimeoutDestaxa(payload.parametros || payload.saida || retornoBruto.saida, codigoBruto);
  if (!timeoutCliente) return false;
  retornoBruto.status = 'nao_realizada';
  retornoBruto.sucesso = false;
  retornoBruto.inconclusivo = false;
  retornoBruto.reconciliacaoObrigatoria = false;
  retornoBruto.timeoutQrPix = true;
  retornoBruto.financialState = 'INEXISTENT';
  retornoBruto.mensagem = 'Tempo esgotado na leitura do QR Code. Transação finalizada sem cobrança.';
  return true;
}

module.exports = {
  parseParametrosDestaxa,
  detectarEnvelopeQrcodeDestaxa,
  classificarPayloadQrPix,
  buildTransactionInput,
  buildContinuaInput,
  buildCrtInput,
  buildPixInput,
  mapearTipoCartaoCrt,
  mapearFormaPagamentoCrt,
  normalizarParcelasCrtInformadas,
  TIPOS_CARTAO_CRT_DOCUMENTADOS,
  FORMAS_PAGAMENTO_CRT_DOCUMENTADAS,
  FINANCIADORES_CRT_DOCUMENTADOS,
  PARCELAS_CRT_MIN,
  PARCELAS_CRT_MAX,
  formatarValorDestaxa,
  valorReaisParaCentavos,
  evidenciarAbortoTimeoutDestaxa,
  timeoutLeituraQrPixSemCaptura,
  classificarCodigoTransacao,
  parseAcaoSolicitada,
  estadoPorAcao,
  extrairQrPixDaAcao,
  ehExibicaoQrPix,
  extrairEvidenciasRetorno00,
  identificarRotuloViaComprovante,
  classificarViasComprovanteDestaxa,
  classificarRetornoA1,
  normalizarCnpjCredenciadoraDestaxa,
  extrairCnpjCredenciadoraDeParametros
};
