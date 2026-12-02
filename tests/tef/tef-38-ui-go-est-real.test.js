'use strict';

/**
 * TEF-38 — UI GO TEF-37 (sem EST/CRT/DLL financeira).
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';

const tef28 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
const go37 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef37GoEst');
const ui = require('../../frontend/pdv/js/pdvTefEstornoUi.js');

let ok = 0;
let falhas = 0;

function test(nome, fn) {
  return Promise.resolve()
    .then(() => fn())
    .then(() => {
      ok += 1;
      console.log(`  OK  ${nome}`);
    })
    .catch((err) => {
      falhas += 1;
      console.error(`  FAIL  ${nome}`);
      console.error(`        ${err && err.stack ? err.stack : err}`);
    });
}

function prepararSlot(ledgerPath) {
  const raw = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
  raw.sessao.slots['TEF27-DEBITO'].vendaId = 87;
  raw.sessao.slots['TEF27-DEBITO'].tefTransacaoId = 15;
  raw.sessao.slots['TEF27-DEBITO'].estado = tef28.ESTADOS_SLOT.PRONTO_REVERSAO;
  raw.sessao.slots['TEF27-DEBITO'].fases.PAGAMENTO.status = tef28.ESTADOS_PERMIT.CONSUMED;
  raw.sessao.slots['TEF27-DEBITO'].fases.EST.status = tef28.ESTADOS_PERMIT.ISSUED;
  raw.sessao.slots['TEF27-DEBITO'].fases.EST.consumidoEm = null;
  raw.sessao.slots['TEF27-DEBITO'].fases.EST.resultado = null;
  raw.goEstReal = null;
  fs.writeFileSync(ledgerPath, JSON.stringify(raw, null, 2));
}

async function main() {
  console.log('\n=== TEF-38 — UI GO TEF-37 ===\n');

  const ledgerTmp = path.join(os.tmpdir(), `tef38-${process.pid}.json`);
  tef28.configurarCaminhoLedgerParaTeste(ledgerTmp);
  const uiSrc = fs.readFileSync(
    path.join(__dirname, '../../frontend/pdv/js/pdvTefEstornoUi.js'),
    'utf8'
  );

  try {
    await test('UI expõe botão GO separado e não inicia EST no clique do GO', () => {
      assert.match(uiSrc, /Autorizar GO TEF-37 — EST real/);
      assert.match(uiSrc, /\/tef\/homologacao-tef28\/go-est-real/);
      assert.match(uiSrc, /btnAutorizarGoTef37/);
      assert.match(uiSrc, /btnIniciarEstPdv/);
      assert.ok(!/btnAutorizarGoTef37[\s\S]{0,400}estorno\/iniciar/.test(uiSrc)
        || uiSrc.indexOf('btnConfirmarEmissaoGoTef37') < uiSrc.indexOf('btnIniciarEstPdv'));
      assert.doesNotMatch(
        uiSrc.slice(uiSrc.indexOf('btnConfirmarEmissaoGoTef37'), uiSrc.indexOf('btnIniciarEstPdv')),
        /estorno\/iniciar/
      );
    });

    await test('GO ISSUED — UI desabilita reemissão e mostra GO existente', () => {
      assert.match(uiSrc, /GO já está <code>ISSUED<\/code>/);
      assert.match(uiSrc, /emissão bloqueada/);
      assert.match(uiSrc, /estadoAtual === 'ISSUED' \|\| estadoAtual === 'CONSUMED'/);
      assert.match(uiSrc, /dataset\.emAndamento/);
      assert.match(uiSrc, /EST concluído/);
    });

    await test('UI não envia permitirExecucaoEstReal / driver / modo no GO', () => {
      const inicioHandler = uiSrc.indexOf("btnConfirmarGo.addEventListener('click'");
      assert.ok(inicioHandler > 0, 'handler de confirmação GO ausente');
      const trechoGo = uiSrc.slice(inicioHandler, uiSrc.indexOf('const btnIniciar', inicioHandler));
      assert.doesNotMatch(trechoGo, /permitirExecucaoEstReal\s*:/);
      assert.doesNotMatch(trechoGo, /driver\s*:/);
      assert.doesNotMatch(trechoGo, /modo\s*:\s*['"]real['"]/);
      assert.match(trechoGo, /confirmacao_go/);
      assert.match(trechoGo, /confirmacao_manual_operador:\s*true/);
      assert.match(trechoGo, /method:\s*'POST'/);
      assert.match(trechoGo, /go-est-real/);
      assert.doesNotMatch(trechoGo, /estorno\/iniciar/);
    });

    await test('normalizarEstadoGo cobre AUSENTE/ISSUED/CONSUMED', () => {
      assert.strictEqual(ui.normalizarEstadoGo(null), 'AUSENTE');
      assert.strictEqual(ui.normalizarEstadoGo('issued'), 'ISSUED');
      assert.strictEqual(ui.normalizarEstadoGo('CONSUMED'), 'CONSUMED');
      assert.strictEqual(ui.FRASE_GO_TEF37_PADRAO, go37.FRASE_GO_EST_REAL);
    });

    await test('GO ausente no ledger', () => {
      const ativ = tef28.ativarSessaoTef28({
        confirmacao_operador: true,
        frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
        usuarioId: 1,
        usuarioNome: 't38'
      });
      assert.strictEqual(ativ.ok, true, ativ.mensagem);
      prepararSlot(ledgerTmp);
      const insp = go37.inspecionarGoEstRealTef37();
      assert.strictEqual(insp.estado, go37.ESTADOS_GO.AUSENTE);
      assert.strictEqual(insp.est_executado, false);
      assert.strictEqual(insp.crt_chamada, false);
    });

    await test('emissão GO compatível → ISSUED (sem EST)', () => {
      prepararSlot(ledgerTmp);
      const r = go37.emitirGoEstRealTef37({
        confirmacao_manual_operador: true,
        confirmacao_go: go37.FRASE_GO_EST_REAL,
        slot_id: 'TEF27-DEBITO',
        venda_id: 87,
        tef_transacao_id: 15,
        nsu: '2906',
        autorizacao: '211139'
      });
      assert.strictEqual(r.ok, true, r.mensagem);
      assert.strictEqual(r.est_executado, false);
      assert.strictEqual(r.crt_chamada, false);
      assert.strictEqual(go37.inspecionarGoEstRealTef37().estado, 'ISSUED');
    });

    await test('escopo incompatível recusa GO', () => {
      prepararSlot(ledgerTmp);
      const r = go37.emitirGoEstRealTef37({
        confirmacao_manual_operador: true,
        confirmacao_go: go37.FRASE_GO_EST_REAL,
        slot_id: 'TEF27-DEBITO',
        venda_id: 99,
        tef_transacao_id: 15,
        nsu: '2906',
        autorizacao: '211139'
      });
      assert.strictEqual(r.ok, false);
      assert.strictEqual(r.codigo, 'TEF37_ALVO_DIVERGENTE');
      assert.strictEqual(go37.inspecionarGoEstRealTef37().estado, 'AUSENTE');
    });

    await test('GO já consumido permanece CONSUMED / sem reuso automático na inspeção', () => {
      prepararSlot(ledgerTmp);
      const emit = go37.emitirGoEstRealTef37({
        confirmacao_manual_operador: true,
        confirmacao_go: go37.FRASE_GO_EST_REAL,
        slot_id: 'TEF27-DEBITO',
        venda_id: 87,
        tef_transacao_id: 15,
        nsu: '2906',
        autorizacao: '211139'
      });
      assert.strictEqual(emit.ok, true, emit.mensagem);
      const cons = go37.consumirGoEstRealTef37({ goId: emit.goId });
      assert.strictEqual(cons.ok, true, cons.mensagem);
      assert.strictEqual(go37.inspecionarGoEstRealTef37().estado, 'CONSUMED');

      const aval = go37.avaliarGoEstRealTef37({
        slotId: 'TEF27-DEBITO',
        vendaId: 87,
        tefTransacaoId: 15,
        nsu: '2906',
        autorizacao: '211139',
        confirmacao_manual_operador: true
      });
      assert.strictEqual(aval.autorizado, false);
      assert.match(String(aval.motivo || ''), /consumido/i);
    });

    await test('UI não emite GO ao abrir/atualizar (só GET de inspeção no open)', () => {
      assert.match(uiSrc, /fetchJson\('\/tef\/homologacao-tef28\/go-est-real'\)/);
      const openTrecho = uiSrc.slice(
        uiSrc.indexOf('async function abrirEstornoTefPdv'),
        uiSrc.indexOf('btnAutorizarGoTef37')
      );
      assert.doesNotMatch(openTrecho, /method:\s*'POST'[\s\S]{0,80}go-est-real/);
    });

    await test('UI exibe frase oficial + Copiar frase; campo vazio; validação só com trim', () => {
      assert.match(uiSrc, /CONFIRMO GO TEF37 EST REAL VENDA87 TEF15 NSU2906/);
      assert.match(uiSrc, /btnCopiarFraseGoTef37/);
      assert.match(uiSrc, />Copiar frase</);
      assert.match(uiSrc, /txtFraseOficialGoTef37/);
      assert.match(uiSrc, /placeholder="Cole aqui a frase copiada"/);
      assert.match(uiSrc, /id="txtFraseGoTef37"[\s\S]{0,120}value=""/);
      assert.match(uiSrc, /clipboard\.writeText\(fraseEsperada\)/);
      assert.match(uiSrc, /\.trim\(\)/);
      assert.match(uiSrc, /frase !== fraseEsperada/);
      assert.match(uiSrc, /A frase não corresponde à oficial/);
      assert.doesNotMatch(
        uiSrc.slice(uiSrc.indexOf('btnGo.addEventListener'), uiSrc.indexOf('btnCopiarFrase')),
        /txt\.value\s*=\s*fraseEsperada|txt\.value\s*=\s*FRASE_GO/
      );
    });
  } finally {
    tef28.limparCaminhoLedgerDeTeste();
    try { fs.unlinkSync(ledgerTmp); } catch (_) { /* ok */ }
  }

  console.log(`\n${ok} ok, ${falhas} falha(s)`);
  process.exit(falhas ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
