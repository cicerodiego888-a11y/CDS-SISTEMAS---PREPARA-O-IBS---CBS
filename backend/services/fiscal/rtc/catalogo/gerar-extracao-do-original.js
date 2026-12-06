'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const XLSX = require('xlsx');

const root = __dirname;
const originalDir = path.join(root, 'original');
fs.mkdirSync(originalDir, { recursive: true });

const xlsxName = 'Tabela IT 2025.002 v.1.71 - cClassTrib.xlsx';
const pdfName = 'IT 2025.002 v.1.71 - Tabelas de Classificacao do IBS e da CBS.pdf';

function ensureOriginal(fileName) {
  const dst = path.join(originalDir, fileName);
  if (fs.existsSync(dst)) return dst;
  const src = path.join(root, fileName);
  if (!fs.existsSync(src)) {
    throw new Error(`Arquivo original ausente: ${fileName}`);
  }
  fs.renameSync(src, dst);
  return dst;
}

const xlsxDst = ensureOriginal(xlsxName);
const pdfDst = ensureOriginal(pdfName);

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

const xlsxHash = sha256(xlsxDst);
const pdfHash = sha256(pdfDst);
const obtidoEm = new Date().toISOString();

const wb = XLSX.readFile(xlsxDst, { raw: false, cellText: true });
const sheetCClass = wb.Sheets['cClass 2026-09-01'];
const sheetCst = wb.Sheets['CST 2026-09-01'];
if (!sheetCClass || !sheetCst) {
  throw new Error('Abas esperadas ausentes no arquivo oficial.');
}

const cclassRows = XLSX.utils.sheet_to_json(sheetCClass, { defval: null, raw: false });
const cstRows = XLSX.utils.sheet_to_json(sheetCst, { defval: null, raw: false });

function normCode(v) {
  if (v == null || v === '') return null;
  return String(v).trim();
}

const cst = [];
for (const row of cstRows) {
  const codigo = normCode(row['CST-IBS/CBS']);
  if (!codigo) continue;
  if (!/^\d{3}$/.test(codigo)) {
    throw new Error(`CST inválido no original: ${codigo}`);
  }
  cst.push({
    cstIbsCbs: codigo,
    descricao: row['Descrição CST-IBS/CBS'] == null ? null : String(row['Descrição CST-IBS/CBS'])
  });
}

const cClassTrib = [];
for (const row of cclassRows) {
  const cstCodigo = normCode(row['CST-IBS/CBS']);
  const codigo = normCode(row['cClassTrib']);
  if (!codigo) continue;
  if (!/^\d{6}$/.test(codigo)) {
    throw new Error(`cClassTrib inválido no original: ${codigo}`);
  }
  if (!cstCodigo || !/^\d{3}$/.test(cstCodigo)) {
    throw new Error(`CST associado inválido para cClassTrib ${codigo}: ${cstCodigo}`);
  }
  cClassTrib.push({
    cstIbsCbs: cstCodigo,
    descricaoCst: row['Descrição CST-IBS/CBS'] == null ? null : String(row['Descrição CST-IBS/CBS']),
    cClassTrib: codigo,
    nome: row['Nome cClassTrib'] == null ? null : String(row['Nome cClassTrib']),
    descricao: row['Descrição cClassTrib'] == null ? null : String(row['Descrição cClassTrib'])
  });
}

const inconsistenciasPrefixo = cClassTrib.filter((r) => !r.cClassTrib.startsWith(r.cstIbsCbs));
if (inconsistenciasPrefixo.length) {
  throw new Error(`Prefixo CST/cClassTrib inconsistente: ${JSON.stringify(inconsistenciasPrefixo[0])}`);
}

const extracao = {
  informeTecnico: 'IT 2025.002',
  versao: '1.71',
  fonteArquivoOriginal: `original/${xlsxName}`,
  abasUtilizadas: ['CST 2026-09-01', 'cClass 2026-09-01'],
  observacao: 'Extração fiel dos códigos e descrições do arquivo oficial. Sem códigos inventados.',
  lacunas: [
    {
      dominio: 'Imposto Seletivo (CSTIS / cClassTribIS)',
      status: 'AUSENTE_NESTA_TABELA',
      detalhe: 'A planilha oficial IT 2025.002 v1.71 de classificação IBS/CBS não contém tabela de CSTIS ou cClassTribIS. Não completar com códigos inventados.'
    },
    {
      dominio: 'cCredPres',
      status: 'ARQUIVO_SEPARADO',
      detalhe: 'Crédito presumido é publicado em tabela/arquivo distinto no portal DF-e; não incorporado nesta sprint RTC-03A.'
    }
  ],
  cst,
  cClassTrib,
  totais: {
    cst: cst.length,
    cClassTrib: cClassTrib.length
  }
};

const metadados = {
  informeTecnico: 'IT 2025.002',
  versaoInforme: '1.71',
  titulo: 'Tabelas de Classificação do IBS e da CBS (CST e cClassTrib)',
  dataPublicacao: '2026-10-30',
  dataObtencao: obtidoEm,
  origemOficial: {
    portal: 'Portal DF-e SVRS / Operador Nacional dos Estados',
    paginaDocumentos: 'https://dfe-portal.svrs.rs.gov.br/One/Documentos',
    consultaOnline: 'https://dfe-portal.svrs.rs.gov.br/CFF/ClassificacaoTributaria',
    downloadTabela: 'https://dfe-portal.svrs.rs.gov.br/DFE/DownloadArquivoEstatico/?sistema=DFE&tipoArquivo=12&nomeArquivo=Tabela%20IT%202025.002%20v.1.71%20-%20cClassTrib.xlsx',
    downloadInformePdf: 'https://dfe-portal.svrs.rs.gov.br/DFE/DownloadArquivoEstatico/?sistema=DFE&tipoArquivo=16&nomeArquivo=IT%202025.002%20v.1.71%20-%20Tabelas%20de%20Classifica%C3%A7%C3%A3o%20do%20IBS%20e%20da%20CBS.pdf',
    referenciaPortalNacionalNFe: 'https://www.nfe.fazenda.gov.br/portal/principal.aspx'
  },
  arquivosOriginais: [
    {
      caminho: `original/${xlsxName}`,
      tipo: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      bytes: fs.statSync(xlsxDst).size,
      sha256: xlsxHash
    },
    {
      caminho: `original/${pdfName}`,
      tipo: 'application/pdf',
      bytes: fs.statSync(pdfDst).size,
      sha256: pdfHash
    }
  ],
  extracaoDerivada: 'extracao-cst-cclasstrib-v1.71.json',
  politica: {
    validacaoAutomatica: false,
    classificacaoProduto: false,
    alteracaoCodigos: false,
    observacao: 'RTC-03A apenas incorpora o catálogo. Não implementa validação RTC-03 nem classifica produtos.'
  }
};

fs.writeFileSync(path.join(root, 'metadados-it-2025.002-v1.71.json'), `${JSON.stringify(metadados, null, 2)}\n`, 'utf8');
fs.writeFileSync(path.join(root, 'extracao-cst-cclasstrib-v1.71.json'), `${JSON.stringify(extracao, null, 2)}\n`, 'utf8');

console.log(JSON.stringify({
  xlsxHash,
  pdfHash,
  cst: cst.length,
  cClassTrib: cClassTrib.length,
  inconsistenciasPrefixo: inconsistenciasPrefixo.length
}, null, 2));
