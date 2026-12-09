# TEF-MIXED-PAYMENT-04 — Reconciliação automática das parcelas não TEF no B

**Depende de:** MIXED-02 (isolamento XML) + MIXED-03 (A→B / confirmação única)  
**Restrições:** sem NativeHost/DLL, cobrança real, permit/gate, SEFAZ, migration, commit.

---

## 1. Causa raiz

No checkout `ehPagamentoMisto`:

1. `pagamentosMistos` / `dados.pagamentos` guardam **intenções** (ex.: dinheiro R$ 1,99).
2. Após o Recebimento A, só o TEF fiscal é persistido em `venda_recebimentos` / `venda_pagamentos`.
3. `iniciarFluxoPosVendaComNaoFiscal` consultava o saldo NF cheio e abria o modal **pedindo de novo** o valor já informado no misto.
4. Intenção ≠ recebimento confirmado: nada das parcelas não TEF era enviado ao `POST .../pagamento-nao-fiscal` automaticamente.

---

## 2. Correção

### Módulo
`frontend/pdv/js/pdvReconciliacaoRecebimentoB.js` (carregado em `index.html` antes de `pdv.js`)

| Função | Papel |
|--------|--------|
| `extrairParcelasNaoTefCheckout` | Remove TEF/`tipo fiscal`; mantém intenções NF |
| `reconciliarParcelasNaoTefParaSaldo` | Corta ao saldo real; marca excedente; calcula resto |
| `montarLoteRecebimentoB` | Monta POST (intenções + complemento); bloqueia divergência |
| `mensagemSaldoRestanteB` | Texto simples ao operador |

### PDV
- `continuarAposRecebimentoATefPdv` / handoff pós-venda → `pagamentosCheckout`
- `iniciarFluxoPosVendaComNaoFiscal`:
  - consulta saldo persistido;
  - intenções do checkout **pré-preenchem** o modal B (forma/valor);
  - **sempre exibe** o modal de cobrança B após o TEF (sem POST silencioso — bug #43);
  - saldo já zero → finaliza (idempotente, sem duplicar).
- `concluirPagamentoNaoFiscalVenda` aceita **lista** de pagamentos.

Recebimento A (TEF) permanece intacto. Modalidades originais das parcelas NF são preservadas (com normalização `cartao_*` → `cartao` para a API).

---

## 3. Testes

`tests/pdv/tef-mixed-payment-04-reconciliacao-b.test.js`

| Cenário | Resultado |
|---------|-----------|
| TEF R$1 + dinheiro R$1,99 | só dinheiro no B; cobertura integral |
| TEF R$1 + cartão não TEF R$1,99 | `cartao` no lote |
| TEF R$1 + R$1 dinheiro + R$0,99 outra | 2 parcelas; resto 0 |
| Parcelas < saldo | resto solicitado |
| Parcelas > saldo | clipa; excedente fora do lote |
| Saldo 0 | lote vazio (anti-duplicidade) |
| Lote divergente | bloqueado |
| Wiring PDV / HTML | PASS |

Regressão MIXED-02 + MIXED-03 + fluxo A→B + idempotência NF: **49/49 pass**.

---

## 4. Evidências

- **Sem duplicidade:** reconciliação usa saldo da API (só o já persistido); intenções só entram uma vez no lote do POST; saldo 0 não reenvia.
- **Reconciliação integral:** quando Σ intenções NF ≥ saldo → B sem reperguntar valores já informados.
- **UI:** mensagens do tipo “Falta R$ X,XX no Recebimento B” / “Registrando Recebimento B...”; sem permits/slots.

---

## 5. Hotfix runtime (venda #40)

**Sintoma:** modal TEF parado em “Vínculo TEF ↔ venda”; Recebimento B não visível.  
**Banco:** venda `#40` `concluida` + `aguardando_nao_fiscal`; só recebimento fiscal R$ 1,00 (TEF 18); itens F/NF corretos; NF R$ 1,99 pendente.  
**Causa UI:** ao ir para B só se notificava `TEF_VINCULADO` (sem `VENDA_CONCLUIDA`/`encerrar`), modal TEF permanece e cobre o B.  
**Correção:** `encerrar()`/`fechar(true)` + `setTimeout` antes de `iniciarFluxoPosVendaComNaoFiscal`; helper `retomarRecebimentoBPdv(vendaId)`.

## 6. Hotfix F12 × Recebimento B (vendas #40 / #41)

**Sintoma:** após A (TEF), `GET /api/vendas/:id/pagamento-nao-fiscal` → **403** com F12 ON (“Pagamentos não fiscais não estão disponíveis no modo fiscal.”); toast sumia em 3s; B não cobrava. Banco oficial: `#40` e `#41` `concluida` + `aguardando_nao_fiscal`, só recebimento fiscal R$ 1,00; NF R$ 1,99 pendente.

**Causa:** o endpoint bloqueava **qualquer** consulta/registro NF sob F12, inclusive o Recebimento B de venda mista já iniciada.

**Correção:**
- `backend/rotas/vendas.js`: GET e POST liberam NF quando `status_pagamento === 'aguardando_nao_fiscal'` (F12 ON); demais casos continuam 403.
- Toast de erro do B: prefixo com venda + duração 12s; `showNotification` danger/warning padrão 10s.
- Teste F12: bloqueio em venda quitada + liberação em `aguardando_nao_fiscal`.

**Retomada (08/12/2026):** #40 e #41 quitadas no banco oficial — NF R$ 1,99 em `dinheiro` + `status_pagamento=quitada` (A fiscal TEF preservado).

## 7. Hotfix sequência A→B (não ignorar NF)

**Evidência banco:** `#42` correta (A TEF R$1 + B cartão R$1,99). `#39` estava `quitada` só com A (snap antigo) — B R$1,99 dinheiro reparado.

**Correção:**
- `confirmar-tef`: NF = max(header, soma itens, total−fiscal); com NF > 0 → sempre `aguardando_nao_fiscal` (nunca quitar no A).
- PDV: após TEF, **encerra modal A** e inicia B com toast `Recebimento A (TEF) encerrado. Iniciando Recebimento B: R$ …` mesmo se conf vier `quitada`.
- F12: libera GET/POST se houver saldo NF pendente em venda mista (inclui `quitada` sem B).
- POST NF: reabre `aguardando_nao_fiscal` quando `quitada` com saldo NF.

## 8. Hotfix UI — cobrança B obrigatória (venda #43)

**Evidência:** `#43` `VND-AGT-20261208211938-899` — A TEF 00:20:41 e B `cartao` 00:20:42 (POST automático em ~1s). Detalhe da venda correto, mas o operador **não viu** a tela de cobrança não fiscal.

**Causa:** MIXED-04 gravava B sem modal quando as intenções do checkout cobriam o saldo (`cobreIntegralmente`).

**Correção:** após encerrar o TEF, o PDV **sempre** abre `Cobrança não fiscal — Recebimento B` (backdrop estático, botão “Confirmar cobrança B”). Intenções só pré-preenchem.

**TEF→maquininha lento:** o gate homologação já usa 1 confirm; a latência até a pinpad ocorre após a liberação (NativeHost/CRT Destaxa), fora do handoff A→B.

## 9. Latência TEF→pinpad (venda #45 / TEF 23)

**Causa principal (CDS):** em `prepararAutorizacao`, após `INIT_CLIENT`, o `sdkDetector` disparava **4 spawns síncronos de PowerShell** (V$Pague + Win32_SerialPort + Win32_PnPEntity + Get-PnpDevice) — medido **~5,1s frio** antes de `PERSISTENCIA`/`TX_START`.

**Secundário (Destaxa/V$Pague):** reopen COM5 (OPN×2), `Sequencial invalido` no 1º `iniciar`, SSL cloud sob demanda, ciclo CRT/coleta.

**Correção:** cache TTL 60s em `sdkDetector` + aquecimento ao abrir PDV (`GET /tef/fluxo-pdv` e `POST /tef/aquecer-deteccao`). Warm medido **~1ms**.

## 10. Hotfix — slot “já vinculado” (#46 / #47)

**Sintoma:** `TEF28_VENDA_DIVERGENTE` — slot `TEF27-DEBITO` em `PRONTO_PAGAMENTO` na venda #46 (TEF 24 `erro`, sem recebimento); PDV criou #47 e bloqueou.

**Reconciliação:** liberou vínculo pré-TX (#46); cancelou #46 e #47 `aguardando_pagamento`; slot → `AGUARDANDO_VINCULO` com permit ISSUED.

**Correção:** `liberarVinculoPreTxAbandonadoTef28` + `POST /tef/homologacao-tef28/liberar-vinculo-pre-tx`; PDV auto-libera e religa quando o slot está abandonado (ISSUED, sem `tefTransacaoId`).

## 11. Pendências

1. Smoke: misto TEF+dinheiro/cartão — ver modal B após TEF (com pinpad já aquecido).
2. Retomada após crash com `pagamentosMistos` limpo: B pede saldo restante (correto).
3. Ciclo CRT/Destaxa (OPN×2 / cloud idle) permanece no Client — fora do escopo CDS.
