# DESTAXA-PIX-08 — Reconciliar timeout PIX e preparar 2ª tentativa

**Data:** 2026-12-08  
**Autorização PO:** reconciliar inconclusivo + preparar nova tentativa real no PDV  
**Cursor:** **sem** nova cobrança nesta preparação

---

## Resultado

| Campo | Valor |
| --- | --- |
| TEF `#6` (venda 14) | `nao_realizada` / código `09` / sem NSU |
| Sessão anterior | Encerrada (`PIX08_TIMEOUT_09_SEM_NSU_TXID_QR_REJEITADO`) |
| Nova sessão | `sessao_e2a23ce249f6abbc5cad9fc5` **ATIVA** |
| Novo permit PIX | `permit_5e8999e86c7a6c5108e891e6` **ISSUED** |
| Nova venda | **16** / `VND-PIX08-20261208140235` / R$ 1,00 |
| Slot | `TEF27-PIX` → `PRONTO_PAGAMENTO` → venda **16** |
| Cobrança nesta sprint | **Não** |
| Gate / allowlist | **OFF** / somente **CRT** |

---

## 1. Causa da falha anterior

- QR exibido na maquininha; banco: “Não é possível pagar com esse QR code”.
- `TX_CONTINUE` → **TIMEOUT / 09** (~195 s), sem NSU/txid.
- HTTP **422** = resposta do backend ao desfecho inconclusivo.
- Permit antigo consumido; slot ficou `PAGAMENTO_EM_CURSO`.

---

## 2. O que foi feito

1. TEF `#6` marcado `nao_realizada` (09, sem NSU).
2. Sessão TEF-28 anterior encerrada (permits ISSUED restantes revogados).
3. Nova sessão TEF-28 ativada (frase oficial).
4. Venda **16** criada com item R$ 1,00 e vinculada ao `TEF27-PIX`.
5. ALVO do fluxo PIX-07 atualizado para a venda **16** (backend + PDV).

Evidência: `docs/homologacao/tef/DESTAXA-PIX-08/EVIDENCIA.json`  
Alvo: `docs/homologacao/tef/DESTAXA-PIX-08/ALVO-NOVO.json`

---

## 3. Como testar de novo no PDV

1. **Reiniciar** o ERP/PDV (carregar JS novo).
2. Botão **`PIX-07 · Venda 16`** → confirmar recuperação.
3. Escolher **PIX** R$ 1,00 → confirmar TEF-53.
4. Se o banco recusar o QR outra vez: **não é bug da venda** — escalar Destaxa (chave/ambiente PIX).

---

## 4. Proteções

- Sem `TX_*` / QR / cobrança nesta preparação
- Gate OFF; allowlist CRT
- Débito/crédito/CRT não alterados
- Sem commit/push
