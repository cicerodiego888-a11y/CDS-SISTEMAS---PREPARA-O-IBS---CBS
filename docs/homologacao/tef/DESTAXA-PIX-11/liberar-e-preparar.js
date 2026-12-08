'use strict';

/**
 * DESTAXA-PIX-11 — libera TEF27-PIX (PRONTO_REVERSAO / pendencias) e prepara proxima.
 * Sem TX_START, TX_CONTINUE, QR ou cobranca.
 */
const path = require('path');
const fs = require('fs');
const {
  liberarEPrepararProximaTentativa,
  loopAtivo,
  setLoopAtivo
} = require('../../../../backend/services/tef/destaxa/destaxaPixLoopHomologacao');

const OUT = __dirname;

(async () => {
  setLoopAtivo(true);
  const resultado = await liberarEPrepararProximaTentativa({
    motivo: 'PIX11_LIBERAR_ATE_SEGUNDA_ORDEM',
    forcar: true
  });
  fs.writeFileSync(path.join(OUT, 'EVIDENCIA.json'), JSON.stringify(resultado, null, 2));
  if (resultado.ok && resultado.alvo) {
    fs.writeFileSync(path.join(OUT, 'ALVO-NOVO.json'), JSON.stringify(resultado.alvo, null, 2));
  }
  console.log(JSON.stringify({
    ok: resultado.ok === true,
    loopAtivo: loopAtivo(),
    codigo: resultado.codigo || null,
    alvo: resultado.alvo || null,
    mensagem: resultado.evidencia && resultado.evidencia.mensagem
  }, null, 2));
  process.exit(resultado.ok ? 0 : 2);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
