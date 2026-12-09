'use strict';

/**
 * TEF aprovado → emissão NFC-e (mocks).
 * Sem CRT, NativeHost, SEFAZ, venda real ou alteração de ledger/gates.
 *
 * Executar: node tests/vendas/tef-confirmacao-emissao-nfce.test.js
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const {
  resolverIntencaoEmitirFiscal,
  montarRespostaPendente,
  aplicarEmissaoFiscalAposConfirmacaoTef,
  STATUS_AGUARDANDO
} = require('../../backend/services/vendas/VendaAguardandoTefService');

let ok = 0;
let falhas = 0;

async function test(nome, fn) {
  try {
    await fn();
    ok += 1;
    console.log(`  OK  ${nome}`);
  } catch (err) {
    falhas += 1;
    console.error(`  FAIL  ${nome}`);
    console.error(`        ${err && err.stack ? err.stack : err}`);
  }
}

function ler(rel) {
  return fs.readFileSync(path.join(__dirname, '../..', rel), 'utf8');
}

async function main() {
  console.log('\n=== TEF confirmação → NFC-e (mocks) ===\n');

  await test('preserva intenção fiscal na resposta pendente', () => {
    const r = montarRespostaPendente({
      id: 101,
      codigo: 'VND-AGT-T',
      total: 1,
      valor_fiscal: 1,
      valor_nao_fiscal: 0
    }, { emitir_fiscal: true });
    assert.strictEqual(r.status, STATUS_AGUARDANDO);
    assert.strictEqual(r.emitir_fiscal, true);
    assert.strictEqual(r.fluxo_venda, 'fiscal');
    assert.strictEqual(r.fiscal, null);
  });

  await test('resolverIntencaoEmitirFiscal: body / fluxo / pendente', () => {
    assert.strictEqual(resolverIntencaoEmitirFiscal({ body: { emitir_fiscal: true } }), true);
    assert.strictEqual(resolverIntencaoEmitirFiscal({ body: { fluxo_venda: 'fiscal' } }), true);
    assert.strictEqual(resolverIntencaoEmitirFiscal({ body: { fluxo_venda: 'nao_fiscal' } }), false);
    assert.strictEqual(resolverIntencaoEmitirFiscal({
      body: {},
      pendente: { emitir_fiscal: true }
    }), true);
    assert.strictEqual(resolverIntencaoEmitirFiscal({ body: {} }), false);
  });

  await test('TEF aprovado + NFC-e autorizada (mock emissor)', async () => {
    let chamado = 0;
    let vinculoDeps = null;
    const emitir = async (vendaId, flag, venda) => {
      chamado += 1;
      assert.strictEqual(vendaId, 200);
      assert.strictEqual(flag, true);
      assert.strictEqual(Number(venda.valor_fiscal), 1);
      // Simula núcleo oficial: emitir + vincular só se autorizada
      vinculoDeps = { vendaId, numero: 55, chave: 'NFe...' };
      return {
        success: true,
        status: 'autorizada',
        numero: 55,
        chave: 'NFe...',
        reused: false
      };
    };
    const out = await aplicarEmissaoFiscalAposConfirmacaoTef({
      vendaId: 200,
      emitirFiscal: true,
      venda: { valor_fiscal: 1, status_pagamento: 'quitada' },
      resposta: {
        sucesso: true,
        venda_id: 200,
        status: 'concluida',
        status_pagamento: 'quitada',
        fiscal: null
      },
      emitirFiscalSeSolicitado: emitir
    });
    assert.strictEqual(chamado, 1);
    assert.strictEqual(out.fiscal.success, true);
    assert.strictEqual(out.fiscal.status, 'autorizada');
    assert.strictEqual(out.emitir_fiscal, true);
    assert.ok(vinculoDeps);
  });

  await test('falha fiscal após pagamento TEF — venda permanece confirmada', async () => {
    const out = await aplicarEmissaoFiscalAposConfirmacaoTef({
      vendaId: 201,
      emitirFiscal: true,
      venda: { valor_fiscal: 1 },
      resposta: {
        sucesso: true,
        venda_id: 201,
        status: 'concluida',
        status_pagamento: 'quitada',
        message: 'Venda confirmada com TEF aprovado.',
        fiscal: null
      },
      emitirFiscalSeSolicitado: async () => ({
        success: false,
        status: 'erro_emissao',
        message: 'SEFAZ indisponível (mock)'
      })
    });
    assert.strictEqual(out.sucesso, true);
    assert.strictEqual(out.status, 'concluida');
    assert.strictEqual(out.fiscal.success, false);
    assert.strictEqual(out.fiscal.status, 'erro_emissao');
  });

  await test('repetição da confirmação — reutiliza NFC-e (reused), sem segunda emissão real', async () => {
    let chamadas = 0;
    const emitir = async () => {
      chamadas += 1;
      return {
        success: true,
        status: 'autorizada',
        reused: chamadas > 1,
        numero: 77,
        chave: 'CHAVE77'
      };
    };
    const r1 = await aplicarEmissaoFiscalAposConfirmacaoTef({
      vendaId: 202,
      emitirFiscal: true,
      venda: { valor_fiscal: 1 },
      resposta: { sucesso: true, fiscal: null },
      emitirFiscalSeSolicitado: emitir
    });
    const r2 = await aplicarEmissaoFiscalAposConfirmacaoTef({
      vendaId: 202,
      emitirFiscal: true,
      venda: { valor_fiscal: 1 },
      resposta: { sucesso: true, ja_confirmada: true, fiscal: null },
      emitirFiscalSeSolicitado: emitir
    });
    assert.strictEqual(chamadas, 2);
    assert.strictEqual(r1.fiscal.reused, false);
    assert.strictEqual(r2.fiscal.reused, true);
    assert.strictEqual(r2.fiscal.numero, 77);
  });

  await test('venda não fiscal — não chama emissor', async () => {
    let chamado = false;
    const out = await aplicarEmissaoFiscalAposConfirmacaoTef({
      vendaId: 203,
      emitirFiscal: false,
      venda: { valor_fiscal: 1 },
      resposta: { sucesso: true, fiscal: null },
      emitirFiscalSeSolicitado: async () => {
        chamado = true;
        throw new Error('não deve emitir');
      }
    });
    assert.strictEqual(chamado, false);
    assert.strictEqual(out.fiscal, null);
    assert.strictEqual(out.emitir_fiscal, false);
  });

  await test('valor_fiscal <= 0 — não chama emissor mesmo com intenção fiscal', async () => {
    let chamado = false;
    const out = await aplicarEmissaoFiscalAposConfirmacaoTef({
      vendaId: 204,
      emitirFiscal: true,
      venda: { valor_fiscal: 0 },
      resposta: { sucesso: true },
      emitirFiscalSeSolicitado: async () => {
        chamado = true;
        return { success: true };
      }
    });
    assert.strictEqual(chamado, false);
    assert.strictEqual(out.fiscal, null);
  });

  await test('contrato código: emissão após COMMIT; vincular só via núcleo fiscal', () => {
    const src = ler('backend/services/vendas/VendaAguardandoTefService.js');
    const iFn = src.indexOf('async function confirmarPagamentoTef');
    assert.ok(iFn > 0);
    const bloco = src.slice(iFn, src.indexOf('async function liberarFormaPagamentoTef', iFn));
    const iCommit = bloco.indexOf("await execAsync('COMMIT');");
    const iEmitPosCommit = bloco.indexOf('aplicarEmissaoFiscalAposConfirmacaoTef({', iCommit);
    assert.ok(iCommit > 0);
    assert.ok(iEmitPosCommit > iCommit, 'emissão do caminho feliz deve ser após COMMIT');
    assert.match(bloco.slice(iCommit, iCommit + 500), /Emissão oficial somente após COMMIT/);
    assert.match(src, /emitirFiscalSeSolicitado/);
    assert.match(src, /resolverIntencaoEmitirFiscal/);
    // Não deve chamar SEFAZ/CRT direto neste serviço
    assert.doesNotMatch(src, /iniciaTransacaoDestaxa|TX_START|transmitirSefaz/i);
  });

  await test('contrato PDV: preserva emitir_fiscal e trata fiscal pós-TEF', () => {
    const src = ler('frontend/pdv/js/pdv.js');
    assert.match(src, /emitir_fiscal:\s*dadosVenda && dadosVenda\.emitir_fiscal === true/);
    assert.match(src, /async function confirmarVendaComTefPdv\(vendaId, retornoTef, opcoes = \{\}\)/);
    assert.match(src, /emitir_fiscal:\s*emitirFiscal/);
    assert.match(src, /continuarAposRecebimentoATefPdv/);
    assert.match(src, /processarFiscalPosPagamentoPosVenda\(/);
    assert.doesNotMatch(
      src.slice(src.indexOf('async function persistirVendaAguardandoTefPdv'), src.indexOf('async function confirmarVendaComTefPdv')),
      /emitir_fiscal:\s*false/
    );
  });

  await test('VendaFiscalService: vincularNfce só após success+numero+chave', () => {
    const src = ler('backend/services/vendas/VendaFiscalService.js');
    assert.match(src, /async function vincularNfceTransacoesVenda/);
    assert.match(src, /if \(!fiscal\?\.success \|\| !fiscal\?\.numero \|\| !fiscal\?\.chave\)/);
    assert.match(src, /await vincularNfceTransacoesVenda\(vendaId, fiscal\)/);
  });

  console.log(`\n${ok} ok, ${falhas} falha(s)`);
  process.exit(falhas ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
