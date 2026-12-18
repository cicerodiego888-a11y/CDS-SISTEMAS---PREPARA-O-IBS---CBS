'use strict';

/**
 * DESTAXA-REPRINT-02/03 — localização por Data + NSU + Valor no banco da instalação.
 * Somente leitura. Não chama DLL. Não devolve texto de comprovante.
 * Escopo = instalação única (arquivo de banco). Ignora empresa_id do cliente.
 */

const CODIGOS = Object.freeze({
  CAMPOS_OBRIGATORIOS: 'TEF_REIMPRESSAO_CRITERIOS_OBRIGATORIOS',
  DATA_INVALIDA: 'TEF_REIMPRESSAO_DATA_INVALIDA',
  NSU_INVALIDO: 'TEF_REIMPRESSAO_NSU_INVALIDO',
  VALOR_INVALIDO: 'TEF_REIMPRESSAO_VALOR_INVALIDO',
  NAO_ENCONTRADA: 'TEF_REIMPRESSAO_NAO_ENCONTRADA',
  AMBIGUA: 'TEF_REIMPRESSAO_AMBIGUA',
  UNICA: 'TEF_REIMPRESSAO_UNICA',
  LEITURA_FALHOU: 'TEF_REIMPRESSAO_LEITURA_FALHOU'
});

/**
 * Aceita YYYY-MM-DD ou DD/MM/YYYY → YYYY-MM-DD.
 */
function normalizarDataConsulta(dataBruta) {
  const raw = String(dataBruta == null ? '' : dataBruta).trim();
  if (!raw) return { ok: false, codigo: CODIGOS.DATA_INVALIDA, mensagem: 'Data da transação é obrigatória.' };

  let ymd = null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (iso) {
    ymd = `${iso[1]}-${iso[2]}-${iso[3]}`;
  } else {
    const br = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(raw);
    if (br) {
      ymd = `${br[3]}-${br[2]}-${br[1]}`;
    }
  }
  if (!ymd) {
    return {
      ok: false,
      codigo: CODIGOS.DATA_INVALIDA,
      mensagem: 'Data inválida. Use AAAA-MM-DD ou DD/MM/AAAA.'
    };
  }
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return { ok: false, codigo: CODIGOS.DATA_INVALIDA, mensagem: 'Data inválida.' };
  }
  return { ok: true, data: ymd };
}

function normalizarNsuConsulta(nsuBruto) {
  const nsu = String(nsuBruto == null ? '' : nsuBruto).trim();
  if (!nsu) {
    return { ok: false, codigo: CODIGOS.NSU_INVALIDO, mensagem: 'NSU é obrigatório.' };
  }
  return { ok: true, nsu };
}

function normalizarValorConsulta(valorBruto) {
  if (valorBruto == null || valorBruto === '') {
    return { ok: false, codigo: CODIGOS.VALOR_INVALIDO, mensagem: 'Valor é obrigatório.' };
  }
  let n;
  if (typeof valorBruto === 'number') {
    n = valorBruto;
  } else {
    const s = String(valorBruto).trim().replace(/\s/g, '').replace(',', '.');
    n = Number(s);
  }
  if (!Number.isFinite(n) || n < 0) {
    return { ok: false, codigo: CODIGOS.VALOR_INVALIDO, mensagem: 'Valor inválido.' };
  }
  // Duas casas (centavos) — comparação com tolerância 0,5 centavo.
  const valor = Math.round(n * 100) / 100;
  return { ok: true, valor };
}

function validarCriterios({ data, nsu, valor }) {
  if ((data == null || String(data).trim() === '')
    || (nsu == null || String(nsu).trim() === '')
    || (valor == null || valor === '')) {
    return {
      ok: false,
      codigo: CODIGOS.CAMPOS_OBRIGATORIOS,
      mensagem: 'Informe Data, NSU e Valor para localizar o comprovante.'
    };
  }
  const d = normalizarDataConsulta(data);
  if (!d.ok) return d;
  const n = normalizarNsuConsulta(nsu);
  if (!n.ok) return n;
  const v = normalizarValorConsulta(valor);
  if (!v.ok) return v;
  return { ok: true, data: d.data, nsu: n.nsu, valor: v.valor };
}

/**
 * Metadados seguros para UI — sem texto de comprovante.
 */
function mapearCandidatoSeguro(row) {
  if (!row) return null;
  const lenCli = Number(row.len_cli != null
    ? row.len_cli
    : (row.comprovante_cliente ? String(row.comprovante_cliente).length : 0));
  const lenLoj = Number(row.len_loj != null
    ? row.len_loj
    : (row.comprovante_estabelecimento ? String(row.comprovante_estabelecimento).length : 0));
  return {
    id: Number(row.id),
    empresaId: row.empresa_id != null ? Number(row.empresa_id) : null,
    vendaId: row.venda_id != null ? Number(row.venda_id) : null,
    nsu: row.nsu != null ? String(row.nsu) : null,
    valor: row.valor != null ? Number(row.valor) : null,
    status: row.status || null,
    autorizacao: row.autorizacao || null,
    criadoEm: row.criado_em || null,
    dataHora: row.data_hora || null,
    viasDisponiveis: {
      cliente: lenCli > 0,
      loja: lenLoj > 0
    },
    // Somente comprimentos — nunca conteúdo
    lenCliente: lenCli,
    lenLoja: lenLoj
  };
}

/**
 * Localiza transações. Nunca escolhe automaticamente se houver >1.
 *
 * @param {object} criterios { data, nsu, valor, empresaId? }
 * @param {object} deps { all: (sql, params) => Promise<rows[]> }
 */
async function localizarTransacoesPorDataNsuValor(criterios, deps = {}) {
  const validacao = validarCriterios(criterios || {});
  if (!validacao.ok) {
    return {
      ok: false,
      codigo: validacao.codigo,
      mensagem: validacao.mensagem,
      candidatos: [],
      total: 0,
      dllChamada: false
    };
  }

  const all = typeof deps.all === 'function' ? deps.all : null;
  if (!all) {
    return {
      ok: false,
      codigo: CODIGOS.LEITURA_FALHOU,
      mensagem: 'Leitor de banco indisponível para localização.',
      candidatos: [],
      total: 0,
      dllChamada: false
    };
  }

  // DESTAXA-REPRINT-03 — instalação única: o banco já é o perímetro.
  // empresa_id / empresaId no critério NÃO filtram (não são autoridade).
  const sql = `
    SELECT id, empresa_id, venda_id, nsu, valor, status, autorizacao,
           criado_em, data_hora,
           length(COALESCE(comprovante_cliente, '')) AS len_cli,
           length(COALESCE(comprovante_estabelecimento, '')) AS len_loj
    FROM tef_transacoes
    WHERE TRIM(COALESCE(nsu, '')) = ?
      AND date(COALESCE(NULLIF(data_hora, ''), criado_em)) = date(?)
      AND ABS(CAST(valor AS REAL) - ?) < 0.005
    ORDER BY id ASC
  `;
  const params = [
    validacao.nsu,
    validacao.data,
    validacao.valor
  ];

  let rows;
  try {
    rows = await all(sql, params);
  } catch (error) {
    return {
      ok: false,
      codigo: error.code || CODIGOS.LEITURA_FALHOU,
      mensagem: 'Falha ao consultar transações para reimpressão.',
      candidatos: [],
      total: 0,
      dllChamada: false
    };
  }

  const lista = Array.isArray(rows) ? rows : [];
  const candidatos = lista.map(mapearCandidatoSeguro).filter(Boolean);

  if (candidatos.length === 0) {
    return {
      ok: false,
      codigo: CODIGOS.NAO_ENCONTRADA,
      mensagem: 'Nenhuma transação encontrada com a Data, NSU e Valor informados.',
      criterios: {
        data: validacao.data,
        nsu: validacao.nsu,
        valor: validacao.valor,
        nivel: 'instalacao'
      },
      candidatos: [],
      total: 0,
      dllChamada: false
    };
  }

  if (candidatos.length > 1) {
    return {
      ok: false,
      codigo: CODIGOS.AMBIGUA,
      mensagem: 'Mais de uma transação corresponde aos critérios. Selecione o registro correto antes de reimprimir.',
      criterios: {
        data: validacao.data,
        nsu: validacao.nsu,
        valor: validacao.valor,
        nivel: 'instalacao'
      },
      candidatos,
      total: candidatos.length,
      exigeSelecao: true,
      dllChamada: false
    };
  }

  return {
    ok: true,
    codigo: CODIGOS.UNICA,
    mensagem: 'Transação localizada. Escolha a via para reimpressão.',
    criterios: {
      data: validacao.data,
      nsu: validacao.nsu,
      valor: validacao.valor,
      nivel: 'instalacao'
    },
    candidato: candidatos[0],
    candidatos,
    total: 1,
    dllChamada: false
  };
}

module.exports = {
  CODIGOS,
  normalizarDataConsulta,
  normalizarNsuConsulta,
  normalizarValorConsulta,
  validarCriterios,
  mapearCandidatoSeguro,
  localizarTransacoesPorDataNsuValor
};
