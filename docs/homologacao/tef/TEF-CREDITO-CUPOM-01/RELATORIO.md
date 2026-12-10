# TEF-CREDITO-CUPOM-01 — Parcelamento no DANFE NFC-e e cupom térmico

**Data:** 2026-12-09  
**Tipo:** correção de apresentação (DANFE / térmica)  
**Sem** TX TEF · **Sem** transmissão SEFAZ · **Sem** migration · **Sem** alteração de gates/permits · **Sem** commit/push

---

## Causa raiz

1. O PDV já envia `parcelas` no `POST /tef/pagar` e o authorize grava em `tef_transacoes.parcelas`.  
2. Na confirmação, `venda_pagamentos` / `venda_recebimentos` **não** têm coluna de parcelas (e não houve migration).  
3. O emissor do DANFE fazia `LEFT JOIN tef_transacoes` **sem** selecionar `tt.parcelas`.  
4. `obterPagamentosComerciaisDanfe` agregava só `forma_pagamento` + `valor`, descartando qualquer metadado de parcelas.  
5. HTML/texto do cupom renderizavam apenas `Cartão Crédito: R$ total`.

Resultado: comprovante fiscal mostrava só **CARTÃO CRÉDITO** + valor total, mesmo em 2–12×.

---

## Correção

| Camada | Mudança |
|---|---|
| `emissor.js` | SELECT `tt.parcelas AS tef_parcelas` nos JOINs de pagamentos |
| `tefPagamentoHydrator.js` | Promove `tef_parcelas` → `pagamento.parcelas` / `tef.parcelas` |
| `danfe.js` | Preserva parcelas na agregação; `montarLinhasPagamentoCupom` gera `PARCELAMENTO: Nx DE R$ …` se crédito e `parcelas > 1` |
| `DanfeTermicoRenderer.js` | Texto e HTML térmico usam o mesmo bloco |
| `VendaAguardandoTefService.js` | Lê `parcelas` do TEF e espelha em `idempotency_response_json` da venda (sem alterar a TX) |

**XML SEFAZ:** inalterado (`tPag`/`vPag`/`card` iguais). Parcelamento é **só** apresentação do cupom/DANFE.

### Formato

- **Parcelado:**  
  `CARTÃO CRÉDITO`  
  `PARCELAMENTO: 3x DE R$ 33,33`
- **À vista (1x):** `Cartão Crédito: R$ …` (igual ao anterior)
- Valor da parcela = `floor(totalCentavos / N) / 100` (última absorve resto)

Fonte das parcelas: dado **já persistido** em `tef_transacoes.parcelas` no authorize (vínculo da venda), sem nova consulta à DLL.

---

## Arquivos modificados

- `backend/services/fiscal/danfe.js`
- `backend/services/fiscal/DanfeTermicoRenderer.js`
- `backend/services/fiscal/emissor.js`
- `backend/services/fiscal/tefPagamentoHydrator.js`
- `backend/services/vendas/VendaAguardandoTefService.js`
- `tests/fiscal/tef-credito-cupom-01-parcelamento.test.js` (**novo**)
- `docs/homologacao/tef/TEF-CREDITO-CUPOM-01/*`

---

## Testes

```text
node --test tests/fiscal/tef-credito-cupom-01-parcelamento.test.js
→ 11/11 OK
```

Cobertura: 1×; 2/3/6/12×; arredondamento 100/3; hydrator; DANFE HTML; térmico; regressão débito/dinheiro/PIX.

---

## Pendências

- Vendas **anteriores** sem `tef_transacoes.parcelas` preenchido continuam sem linha PARCELAMENTO (dado ausente).  
- Coluna dedicada em `venda_pagamentos.parcelas` ficaria mais explícita, mas exige migration (fora do escopo).  
- Validar impressão física na próxima NFC-e de crédito parcelado real.
