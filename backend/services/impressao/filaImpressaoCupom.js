'use strict';

/**
 * TEF-IMPRESSÃO-01 — fila serializada por impressora (puro / testável).
 * Distingue: enfileirado → enviado → concluido | falha.
 * Não reinicia automaticamente etapas já concluídas.
 */

const ETAPAS = Object.freeze(['loja', 'cliente', 'danfe']);

function criarFilaImpressaoCupom(deps = {}) {
  const impressores = new Map(); // deviceKey → { cadeia, jobs }

  function chaveImpressora(deviceName) {
    const n = String(deviceName || '').trim();
    return n || '__padrao__';
  }

  function obterSlot(deviceName) {
    const key = chaveImpressora(deviceName);
    if (!impressores.has(key)) {
      impressores.set(key, { cadeia: Promise.resolve(), jobs: new Map() });
    }
    return impressores.get(key);
  }

  /**
   * @param {{
   *   jobId: string,
   *   deviceName: string|null,
   *   etapas: Array<{ id: 'loja'|'cliente'|'danfe', html: string }>,
   *   concluidas?: string[],
   *   imprimirHtml: (html: string, deviceName: string|null) => Promise<{ sucesso: boolean, motivo?: string }>
   * }} opts
   */
  async function enfileirarSequencia(opts = {}) {
    const jobId = String(opts.jobId || '').trim();
    if (!jobId) {
      return { ok: false, codigo: 'JOB_ID_AUSENTE', etapas: [] };
    }
    const deviceName = opts.deviceName || null;
    const slot = obterSlot(deviceName);
    const concluidasSet = new Set(
      (Array.isArray(opts.concluidas) ? opts.concluidas : [])
        .map((e) => String(e || '').toLowerCase())
        .filter(Boolean)
    );

    const etapasEntrada = Array.isArray(opts.etapas) ? opts.etapas : [];
    const plano = [];
    for (const etapa of etapasEntrada) {
      const id = String(etapa && etapa.id || '').toLowerCase();
      if (!ETAPAS.includes(id)) continue;
      if (concluidasSet.has(id)) {
        plano.push({
          id,
          status: 'ja_concluida',
          enviado: false,
          concluido: true,
          pulada: true
        });
        continue;
      }
      const html = String(etapa.html || '');
      if (!html.trim()) {
        plano.push({
          id,
          status: 'ausente',
          enviado: false,
          concluido: false,
          pulada: true,
          motivo: 'HTML_AUSENTE'
        });
        continue;
      }
      plano.push({
        id,
        status: 'pendente',
        enviado: false,
        concluido: false,
        pulada: false,
        html
      });
    }

    const jobEstado = {
      jobId,
      deviceName,
      etapas: plano.map((p) => ({
        id: p.id,
        status: p.status,
        enviado: p.enviado,
        concluido: p.concluido,
        pulada: p.pulada,
        motivo: p.motivo || null
      })),
      resultado: 'enfileirado'
    };
    slot.jobs.set(jobId, jobEstado);

    const executar = async () => {
      const imprimirHtml = typeof opts.imprimirHtml === 'function'
        ? opts.imprimirHtml
        : async () => ({ sucesso: false, motivo: 'IMPRESSOR_AUSENTE' });

      const resultados = [];
      for (let i = 0; i < plano.length; i += 1) {
        const etapa = plano[i];
        if (etapa.pulada) {
          resultados.push({
            id: etapa.id,
            status: etapa.status,
            enviado: false,
            concluido: etapa.concluido === true,
            pulada: true,
            motivo: etapa.motivo || null
          });
          continue;
        }

        jobEstado.etapas[i].status = 'enviando';
        jobEstado.etapas[i].enviado = true;
        etapa.enviado = true;

        let printResult;
        try {
          printResult = await imprimirHtml(etapa.html, deviceName);
        } catch (err) {
          printResult = {
            sucesso: false,
            motivo: (err && err.message) || 'FALHA_IMPRESSAO'
          };
        }

        const ok = printResult && printResult.sucesso === true;
        if (ok) {
          etapa.status = 'concluido';
          etapa.concluido = true;
          concluidasSet.add(etapa.id);
          jobEstado.etapas[i].status = 'concluido';
          jobEstado.etapas[i].concluido = true;
          jobEstado.etapas[i].enviado = true;
          resultados.push({
            id: etapa.id,
            status: 'concluido',
            enviado: true,
            concluido: true,
            pulada: false
          });
        } else {
          const motivo = (printResult && printResult.motivo) || 'FALHA_IMPRESSAO';
          etapa.status = 'falha';
          jobEstado.etapas[i].status = 'falha';
          jobEstado.etapas[i].motivo = motivo;
          jobEstado.resultado = 'falha_parcial';
          resultados.push({
            id: etapa.id,
            status: 'falha',
            enviado: true,
            concluido: false,
            pulada: false,
            motivo
          });
          // Não reinicia a sequência; etapas seguintes ficam pendentes.
          for (let j = i + 1; j < plano.length; j += 1) {
            if (plano[j].pulada) {
              resultados.push({
                id: plano[j].id,
                status: plano[j].status,
                enviado: false,
                concluido: plano[j].concluido === true,
                pulada: true,
                motivo: plano[j].motivo || null
              });
            } else {
              jobEstado.etapas[j].status = 'adiada';
              resultados.push({
                id: plano[j].id,
                status: 'adiada',
                enviado: false,
                concluido: false,
                pulada: false,
                motivo: 'SEQUENCIA_INTERROMPIDA'
              });
            }
          }
          return {
            ok: false,
            codigo: 'IMPRESSAO_FALHOU',
            jobId,
            deviceName,
            concluidas: [...concluidasSet],
            etapas: resultados,
            pendencia: true
          };
        }
      }

      jobEstado.resultado = 'concluido';
      return {
        ok: true,
        codigo: 'IMPRESSAO_OK',
        jobId,
        deviceName,
        concluidas: [...concluidasSet],
        etapas: resultados,
        pendencia: false
      };
    };

    const promessa = slot.cadeia.then(executar, executar);
    slot.cadeia = promessa.then(
      () => undefined,
      () => undefined
    );
    return promessa;
  }

  function obterJob(jobId) {
    for (const slot of impressores.values()) {
      if (slot.jobs.has(jobId)) return slot.jobs.get(jobId);
    }
    return null;
  }

  function resetParaTestes() {
    impressores.clear();
  }

  return {
    ETAPAS,
    enfileirarSequencia,
    obterJob,
    resetParaTestes,
    chaveImpressora
  };
}

module.exports = {
  criarFilaImpressaoCupom,
  ETAPAS
};
