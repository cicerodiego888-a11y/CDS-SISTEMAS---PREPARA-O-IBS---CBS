# DESTAXA-PIX-09 — Reconciliar 2ª falha PIX e preparar 3ª tentativa

**Data:** 2026-12-08  
**Autorização PO:** 2ª cobrança falhou (QR ilegível); reconciliar + deixar pronto de novo  
**Cursor:** **sem** nova cobrança nesta preparação

---

## Resultado

| Campo | Valor |
| --- | --- |
| TEF `#7` (venda 16) | `nao_realizada` / código `09` / sem NSU |
| Sessão anterior | Encerrada (`PIX09_FALHA_PIX_SEM_NSU_QR_ILEGIVEL`) |
| Nova sessão | `sessao_f89177d26bd5837586b905e8` **ATIVA** |
| Novo permit PIX | `permit_36f639129918cf33c7a2f66f` **ISSUED** |
| Nova venda | **18** / `VND-PIX09-20261208142733` / R$ 1,00 |
| Slot | `TEF27-PIX` → `PRONTO_PAGAMENTO` → venda **18** |
| Cobrança nesta sprint | **Não** |
| Gate / allowlist | **OFF** / somente **CRT** |

---

## 1. Causa da falha anterior

- PO confirma: QR não lido / rejeitado pelo banco (mesma causa da tentativa PIX-08).
- Permit `permit_5e8999e86c7a6c5108e891e6` **CONSUMED**; slot `PAGAMENTO_EM_CURSO`.
- TEF `#7` pendente sem NSU/autorização/txid — venda **16** sem pagamento.

---

## 2. O que foi feito

1. TEF `#7` marcado `nao_realizada` (09, sem NSU).
2. Sessão TEF-28 anterior encerrada.
3. Nova sessão TEF-28 ativada (frase oficial).
4. Venda **18** criada com item R$ 1,00 e vinculada ao `TEF27-PIX`.
5. ALVO do fluxo PIX-07 atualizado para a venda **18** (backend + PDV).

Evidência: `docs/homologacao/tef/DESTAXA-PIX-09/EVIDENCIA.json`  
Alvo: `docs/homologacao/tef/DESTAXA-PIX-09/ALVO-NOVO.json`

---

## 3. Como testar de novo no PDV

1. **Reiniciar** o ERP/PDV (carregar JS novo).
2. Botão **`PIX-07 · Venda 18`** → confirmar recuperação.
3. Escolher **PIX** R$ 1,00 → confirmar TEF-53.
4. Causa conhecida do QR: se o banco recusar outra vez, tratar como ambiente Destaxa/captura — não como bug de vínculo da venda.

---

## 4. Proteções

- Sem `TX_*` / QR / cobrança nesta preparação
- Gate OFF; allowlist CRT
- Débito/crédito/CRT não alterados
- Sem commit/push
