# TEF-MIXED-PAYMENT-03-VALIDAÇÃO

**Tipo:** Validação operacional controlada (sem cobrança)  
**Data:** 2026-12-08 20:02 (America/Fortaleza)  
**Restrições cumpridas:** sem NativeHost/DLL, sem TX financeira, sem permit/gate/sessão, sem SEFAZ, sem alteração de banco oficial, sem commit/push.

---

## Evidência de runtime

| Item | Resultado |
|------|-----------|
| Processo Electron | **NÃO ESTÁ EM EXECUÇÃO** |
| `pdv.js` | 2026-12-08 19:56:29 — contém MIXED-02/03 |
| `pdvTef28Homologacao.js` | 2026-12-08 19:56:05 — títulos + confirmação única |
| `VendaAguardandoTefService.js` | 2026-12-08 19:57:19 — `aguardando_nao_fiscal` pós-A |
| `segregarItensFiscaisDocumento.js` | 2026-12-08 19:49:58 — isolamento XML |

**Pré-requisito:** o operador deve reiniciar o Electron **antes** de qualquer homologação visual. Enquanto o Electron estiver parado, a Etapa 1 UI fica **bloqueada** (código no disco está atualizado; UI não carregada).

---

## ETAPA 1 — Verificação sem cobrança

| # | Verificação | Método | Resultado |
|---|-------------|--------|-----------|
| 1 | PDV carrega arquivos atualizados | mtime + grep de símbolos MIXED-02/03 | **PARCIAL** — arquivos no disco OK; Electron off → UI não carregada |
| 2 | Débito sem título PIX | `tituloPreparacaoModalidade('cartao_debito')` → `Preparando pagamento DÉBITO...`; teste runtime mock (1 confirm, texto DÉBITO) | **PASS** (código + teste offline) |
| 3 | Crédito sem título PIX | idem CRÉDITO | **PASS** (código + teste offline) |
| 4 | Uma confirmação manual | `_liberacaoGateConfirmada` + `mesmaCobranca`; teste: 2ª chamada não incrementa `window.confirm` | **PASS** |
| 5 | Etapa B com saldo NF | `continuarAposRecebimentoATefPdv` → `iniciarFluxoPosVendaComNaoFiscal` quando `aguardando_nao_fiscal` / `valor_nao_fiscal > 0` | **PASS** (código + teste estrutural) |
| 6 | B pendente ≠ quitada | `statusPagamentoPosA = valorNaoFiscal > 0 ? 'aguardando_nao_fiscal' : 'quitada'` | **PASS** (código + teste) |

Testes offline Etapa 1/2/3 relevantes: **35/35 pass**  
(`tef-mixed-payment-03`, `tef-mixed-payment-02`, `fluxo-recebimento-ab`, `pagamento-nao-fiscal-idempotencia`).

---

## ETAPA 2 — Integridade (modelo esperado × código)

### Estados da venda (cenário R$ 2,99 = 1,00 F + 1,99 NF)

| Momento | `status` | `status_pagamento` | Evidência |
|---------|----------|--------------------|-----------|
| Antes de A | `aguardando_pagamento` | `aguardando_pagamento` | persistência TEF |
| Após A (TEF R$ 1,00) | `concluida` | **`aguardando_nao_fiscal`** | `confirmarPagamentoTef` |
| Após B (R$ 1,99) | `concluida` | **`quitada`** | `POST .../pagamento-nao-fiscal` |

### Recebimentos

| Etapa | Tabela / tipo | Valor esperado |
|-------|---------------|----------------|
| A | `venda_recebimentos` `fiscal` + `venda_pagamentos` tipo `A` | R$ 1,00 + `tef_transacao_id` |
| B | `venda_recebimentos` `nao_fiscal` | R$ 1,99 |
| Retomada A | mesma TEF + `aguardando_nao_fiscal` | HTTP 200 `ja_confirmada`, **sem nova cobrança** |

### Totais

| Campo | Esperado |
|-------|----------|
| Comercial | R$ 2,99 |
| Fiscal (cabeçalho / XML) | R$ 1,00 |
| Não fiscal | R$ 1,99 |

### XML (MIXED-02)

- Somente itens com parcela Motor fiscal.
- Cenário referência: `vProd = vNF = 1,00`; produto NF ausente.
- Fail-closed se header×itens divergirem ou NF entrar no conjunto.

**Resultado Etapa 2 (sem cobrança / sem DB oficial):** **PASS por contrato de código + testes offline.**  
Persistência real em banco oficial **não executada** (restrito).

---

## ETAPA 3 — `ehPagamentoMisto` (sem cobrança)

### Caminho no código

```
ehPagamentoMisto === true
  → processarPagamentosMistosTEF(pagamentosMistos)
  → confirmarVendaComTefPdv (Recebimento A / fiscal TEF)
  → continuarAposRecebimentoATefPdv
       └─ se NF > 0 → iniciarFluxoPosVendaComNaoFiscal (Recebimento B)
```

### Cobertura do valor não fiscal

| Aspecto | Resultado |
|---------|-----------|
| Fluxo A/B usa `valor_nao_fiscal` do cabeçalho | **OK** — B abre com saldo consultado em `/pagamento-nao-fiscal` |
| Parcelas não-TEF já capturadas em `pagamentosMistos` | **PENDÊNCIA** — após confirmar TEF, o handoff B abre modal novo; **não aplica automaticamente** as parcelas não-TEF já presentes em `dados.pagamentos` |
| TEF misto deve bater com `valor_fiscal` | **OK** — `confirmar-tef` rejeita TEF ≠ `valor_fiscal` (`TEF_VALOR_DIVERGENTE`) |
| Cobrança real nesta etapa | **NÃO EXECUTADA** (restrito) |

**Resultado Etapa 3:** caminho A→B **conectado**; cobertura integral automática das parcelas mistas não-TEF no B **ainda incompleta** (ver pendências).

---

## Pendências

1. **Reinício Electron obrigatório** para validação visual/UI das Etapas 1.1–1.6 no PDV.
2. **`ehPagamentoMisto`:** reconciliar `pagamentosMistos` não-TEF com `POST pagamento-nao-fiscal` (evitar reentrada manual do valor já informado no checkout misto).
3. Homologação com cobrança real / NativeHost / permits **fora deste escopo** — exige autorização explícita.
4. Conferência em banco oficial de uma venda nova pós-reinício (estados + 2 recebimentos + XML) — somente após etapa visual com Electron atualizado.

---

## Conclusão

| Camada | Status |
|--------|--------|
| Código MIXED-02/03 no disco | **Atualizado** |
| Testes offline de contrato | **35/35 PASS** |
| Runtime Electron | **Não carregado** — reiniciar manualmente |
| Cobrança / SEFAZ / DB oficial | **Não exercitados** (conforme restrições) |
| Aceite operacional UI | **PENDENTE** do reinício Electron + smoke visual |
