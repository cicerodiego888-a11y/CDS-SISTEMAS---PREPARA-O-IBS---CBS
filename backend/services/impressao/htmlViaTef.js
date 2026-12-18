'use strict';

/**
 * TEF-IMPRESSÃO-01 — HTML térmico de uma via TEF (texto original intacto).
 * Não inventa campos fiscais; só envelopa o comprovante persistido.
 */

function escapeHtml(texto) {
  return String(texto == null ? '' : texto)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * @param {{ titulo: string, texto: string, papelMm?: 58|80 }} opts
 * @returns {string} HTML completo para impressão silenciosa
 */
function montarHtmlViaTef(opts = {}) {
  const titulo = String(opts.titulo || 'COMPROVANTE TEF').trim() || 'COMPROVANTE TEF';
  const texto = String(opts.texto || '');
  const papelMm = Number(opts.papelMm) === 58 ? 58 : 80;
  const utilMm = papelMm === 58 ? 48 : 72;
  const fs = papelMm === 58 ? '9px' : '11px';

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8" />
<title>${escapeHtml(titulo)}</title>
<style>
  @page { size: ${papelMm}mm auto; margin: 0; }
  html, body {
    margin: 0; padding: 0;
    width: ${utilMm}mm; max-width: ${utilMm}mm;
    background: #fff; color: #000;
  }
  .tef-via-cupom {
    width: ${utilMm}mm; max-width: ${utilMm}mm;
    margin: 0;
    padding: ${papelMm === 58 ? '1mm 2mm' : '1.2mm 3mm'};
    box-sizing: border-box;
    font-family: "Segoe UI", "Helvetica Neue", Arial, sans-serif;
    font-size: ${fs};
    line-height: 1.2;
    font-weight: 600;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .tef-via-titulo {
    text-align: center;
    font-weight: 800;
    font-size: ${papelMm === 58 ? '10px' : '12px'};
    margin: 0 0 1mm;
    text-transform: uppercase;
  }
  .tef-via-sep {
    border: 0;
    border-top: 1px solid #000;
    margin: 0.8mm 0;
  }
  .tef-via-texto {
    margin: 0;
    white-space: pre-wrap;
    word-break: break-word;
    font-family: "Consolas", "Courier New", monospace;
    font-size: ${papelMm === 58 ? '8.5px' : '10px'};
    font-weight: 600;
    line-height: 1.25;
  }
  .marca-cds {
    text-align: center;
    font-weight: 800;
    font-size: ${papelMm === 58 ? '8px' : '9px'};
    margin-top: 1.6mm;
  }
</style>
</head>
<body>
<main class="tef-via-cupom">
  <div class="tef-via-titulo">${escapeHtml(titulo)}</div>
  <hr class="tef-via-sep" />
  <pre class="tef-via-texto">${escapeHtml(texto)}</pre>
  <div class="marca-cds">CDS SISTEMAS</div>
</main>
</body>
</html>`;
}

module.exports = {
  montarHtmlViaTef,
  escapeHtml
};
