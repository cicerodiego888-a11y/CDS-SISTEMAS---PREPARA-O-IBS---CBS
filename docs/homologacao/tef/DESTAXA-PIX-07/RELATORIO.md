# DESTAXA-PIX-07 — Recuperar venda 14 no fluxo PIX de homologação

**Data:** 2026-12-08  
**Autorização PO:** recuperação explícita da venda 14 para o 1º teste PIX  
**Cursor:** implementação + testes isolados — **sem** `TX_START`, QR, consumo de permit ou cobrança

---

## Resultado

| Campo | Valor |
| --- | --- |
| Venda 14 recuperável no PDV | **Sim** (botão `PIX-07 · Venda 14` + `PdvPix07RecuperacaoVenda.recuperarNoPdv()`) |
| Identidade preservada | `14` / `VND-PIX05-20261208125350` |
| Venda nova na recuperação | **Não** |
| Cobrança / QR / TX / consumo permit | **Não** nesta sprint |
| Gate / allowlist | **OFF** / somente **CRT** |
| Sessão / permit (RO) | ATIVA / ISSUED / `consumidoEm=null` / slot `TEF27-PIX` → venda 14 |
| Testes isolados | **12/12 pass** (`tests/tef/destaxa-pix07-recuperacao-venda14.test.js`) |

Estado final: venda 14 recuperável no PDV, pronta para confirmação manual do operador (TEF-53), **sem** iniciar transação financeira nesta sprint.

---

## 1. Diagnóstico (ponto mínimo)

Fluxo real do PDV:

1. Carrinho → finalização → `persistirVendaAguardandoTefPdv` (`POST /vendas`) cria **nova** venda.
2. `processarPagamentoTEF` → `PdvTef28Homologacao.prepararPagamentoHomologacaoTef28`.
3. Slot `TEF27-PIX` já está `PRONTO_PAGAMENTO` com `vendaId=14` → qualquer venda nova gera `TEF28_VENDA_DIVERGENTE`.

Ponto mínimo de intervenção (sem autorização genérica de reabrir qualquer venda):

- Backend restrito: localiza **somente** a venda 14 + revalida ledger/permit RO.
- Frontend: carrega carrinho da venda 14 e marca `__pdvPix07Recuperacao`.
- `pdv.js`: se flag PIX-07 ativa + `pix_tef` + identidade 14, **pula** `POST /vendas` e reutiliza `venda_id=14`.

---

## 2. Identificadores (revalidados RO)

| Campo | Valor | Check |
| --- | --- | --- |
| Venda | `14` | OK |
| Código | `VND-PIX05-20261208125350` | OK |
| Sessão | `sessao_b46236e883e3e212924b6bbe` | ATIVA |
| TTL | até `2026-12-08T20:53:50.525Z` | válido no momento do RO |
| Permit | `permit_54becc9ca690ac3c9888d19c` | ISSUED |
| Slot | `TEF27-PIX` / `PRONTO_PAGAMENTO` | vendaId=14 |
| Operação / fase / valor | PIX / PAGAMENTO / 100 centavos | OK |
| `consumidoEm` | `null` | OK |

Gate: `DESTAXA_REAL_TRANSACTION_ENABLED` **OFF**.  
Allowlist: somente **`CRT`**.

Observação pré-recuperação: venda 14 existia **sem** linhas em `vendas_itens` (efeito colateral do insert PIX-05 com nome de tabela incorreto). A recuperação garante **idempotentemente** 1 item R$ 1,00 (produto 230) se a tabela estiver vazia; não duplica em reaberturas.

---

## 3. Arquivos alterados / criados

| Arquivo | Papel |
| --- | --- |
| `backend/services/tef/destaxa/destaxaPix07RecuperacaoVenda.js` | **Novo** — recuperação restrita venda 14 (sem TX/DLL) |
| `backend/rotas/tef.js` | Rota `POST /tef/homologacao-tef28/pix07/recuperar-venda-14` |
| `backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao.js` | Export de `lerLedgerSnapshotReadOnly` (somente leitura) |
| `frontend/pdv/js/pdvPix07RecuperacaoVenda.js` | **Novo** — UI/API PDV + flag de recuperação |
| `frontend/pdv/index.html` | Inclui o script PIX-07 |
| `frontend/pdv/js/pdv.js` | Gate estrito: reutiliza venda 14 só com flag PIX-07 + `pix_tef`; limpa flag no limpar carrinho |
| `tests/tef/destaxa-pix07-recuperacao-venda14.test.js` | **Novo** — harness isolado |
| `docs/homologacao/tef/DESTAXA-PIX-07/RELATORIO.md` | Este relatório |

---

## 4. Comportamento implementado

1. Operador confirma no diálogo PIX-07 (não é cobrança).
2. Backend exige `confirmacao_manual_operador=true`, gate OFF, allowlist CRT, venda **14**, código alvo, slot `TEF27-PIX`, valor 100 centavos.
3. Ledger lido **somente** via snapshot RO — sem renovar/consumir/substituir sessão ou permit.
4. Persistência mínima na venda 14: item homologação se ausente; status alinhado a `aguardando_pagamento` se elegível.
5. PDV recebe `carrinho_pdv`, marca `__pdvPix07Recuperacao`, abre modal de pagamento.
6. Na finalização com `pix_tef`, **não** cria venda substituta; usa `venda_id=14`.
7. Diálogos TEF-53 (`PdvTef28Homologacao`) permanecem obrigatórios antes de qualquer `/tef/pagar`.
8. Recuperação **não** chama `/tef/pagar`, DLL, QR nem consome permit.

Bloqueios explícitos: venda ≠ 14, código divergente, valor ≠ R$ 1,00, slot ≠ `TEF27-PIX`, sessão inativa/expirada/divergente, permit ausente/consumido/não-ISSUED/divergente, gate ON.

---

## 5. Testes

Comando:

```bash
node --test tests/tef/destaxa-pix07-recuperacao-venda14.test.js
```

| Caso | Resultado |
| --- | --- |
| Recuperação venda 14 + identidade | PASS |
| Preservação de itens/valores | PASS |
| Reabertura sem duplicar itens | PASS |
| Bloqueio venda 15 | PASS |
| Bloqueio identificador divergente | PASS |
| Bloqueio valor ≠ R$ 1,00 | PASS |
| Bloqueio permit ausente/consumido/revogado | PASS |
| Bloqueio sessão expirada | PASS |
| Bloqueio slot ≠ TEF27-PIX | PASS |
| Gate ON bloqueia | PASS |
| Rota/frontend sem `/tef/pagar` na recuperação | PASS |
| Regressão débito/crédito + allowlist CRT | PASS |

**12/12 pass.** Harness com deps injetadas — sem declarar homologação real por cópia de banco.

---

## 6. Proteções respeitadas

- Sem `TX_START` / `TX_CONTINUE` / `TX_FINALIZE`
- Sem QR Code / cobrança / consumo de permit
- Sem `DESTAXA_REAL_TRANSACTION_ENABLED=1`
- Sem ampliar `OPERACOES_REAIS_PERMITIDAS` (permanece `['CRT']`)
- Sem nova sessão/permit; sem revogar históricos
- Sem alteração de débito/crédito/CRT/estorno
- Sem schema/migrations/seeds
- Sem commit/push

Alteração compartilhada em `pdv.js`: **estritamente gated** à flag PIX-07 + venda 14 + `pix_tef`. Fluxo comum de vendas e pagamentos débito/crédito permanece no caminho original (`POST /vendas`).

---

## 7. Como o operador usa

1. Recarregar o PDV (script PIX-07).
2. Clicar **`PIX-07 · Venda 14`** (ou `PdvPix07RecuperacaoVenda.recuperarNoPdv()` no console).
3. Confirmar o diálogo de recuperação (ainda **sem** cobrança).
4. No modal de pagamento, escolher **PIX** e seguir os diálogos TEF-53 manuais.
5. Somente após as confirmações do operador o PDV poderá chamar `/tef/pagar` (fora do escopo desta sprint de recuperação).

---

## 8. Critérios de aceite

| Critério | Status |
| --- | --- |
| Venda 14 recuperável pela interface do PDV | **OK** |
| Identidade original preservada | **OK** |
| Nenhuma venda nova na recuperação | **OK** |
| Fluxo de pagamento apresenta PIX para a venda 14 | **OK** (carrinho + modal + flag) |
| TEF-28 reconhece vínculo existente | **OK** (slot já em `PRONTO_PAGAMENTO`/venda 14) |
| Divergências bloqueadas antes de qualquer TX | **OK** |
| Gate OFF / allowlist CRT | **OK** |
| Sem cobrança/QR/consumo nesta sprint | **OK** |
| Débito/crédito/CRT inalterados | **OK** |
