# Execução GO — reconciliação TEF-13 (NÃO COBRADA)

**Data:** 2026-12-01  
**Autorização:** GO do responsável pela homologação — classificação **NÃO COBRADA / NÃO HOUVE COBRANÇA**  
**Plano:** `SPRINT-TEF-20/PLANO-RECONCILIACAO-TEF13.md` (não há cópia em SPRINT-TEF-19)

---

## 1. Payload / enum confirmados pelo contrato

| Campo | Valor |
|-------|--------|
| Endpoint | `POST /api/tef/transacao/13/reconciliar` |
| `financialState` para “não cobrada” | **`INEXISTENT`** (`FINANCIAL_STATES` / `ESTADOS_FINANCEIROS_RECONCILIACAO`) |
| `confirmacao_explicita` | `true` |
| `observacao` | texto GO homologação (sem inventar NSU) |
| Usuário | operador autenticado (API) / `homologacao-po` na invocação de serviço |

**Não usados (não inventar equivalência):**

- `CANCELLED` — cancelamento financeiro efetivo; plano proíbe usá-lo por conveniência para “nunca cobrou”
- Path admin `tefReconciliacaoAdministrativaInexistente` — **somente id=1**

Enums que o `reconciliarResultadoTardio` **persiste** via `STATUS_POR_RECONCILIACAO`: apenas `CONFIRMED_SUCCESS` | `CONFIRMED_DENIED` | `CANCELLED`.

---

## 2. Execução

- API HTTP local (**porta 3000/3333**): **indisponível** (sem servidor).  
- Invocação: **mesmo serviço** do endpoint (`tefPendenciasService.reconciliarExplicita`) no banco oficial.  
- **Sem** UPDATE direto em `tef_transacoes`.  
- Evidência: `EXEC-RECONCILIAR-TEF13.json`

### Erro retornado (sem contorno)

```text
code: TEF_CRYPTO_KEY_UNAVAILABLE
message: Chave TEF indisponível.
```

Causa: processo Cursor/CLI **não** possui `TEF_ENCRYPTION_KEY` (provisionada pelo Electron/PDV). A reconciliação oficial exige descriptografar o payload da TEF-13.

### Barreira de contrato adicional (mesmo com chave)

Mesmo após provisionar a chave no PDV, `financialState=INEXISTENT` tende a falhar em:

```text
TEF_RECONCILIACAO_INVALIDA
Estado de reconciliação inválido: INEXISTENT
```

porque `STATUS_POR_RECONCILIACAO` **não** inclui `INEXISTENT` (comentário em `tefPendenciasService`: INEXISTENT não entra em `reconciliarResultadoTardio`).

---

## 3–5. Estado após tentativa

| Item | Resultado |
|------|-----------|
| TEF-13 status | **`pendente`** (inalterado) |
| Payload / idempotency / logs | preservados |
| Venda 83 | `cancelada` / `status_pagamento=cancelada` |
| Pendentes | id **13** |
| Bloqueio `criarTransacaoExclusiva` | **ATIVO** |

---

## 6–7. Nova CRT / PDV

| | |
|--|--|
| Nova venda comercial (≠ 83) | possível na UI |
| Nova CRT / TEF R$ 1,00 | **bloqueada** pela TEF-13 pendente |
| Pagamento real nesta sprint | **não** iniciado |

---

## Veredito

# AINDA BLOQUEADO

**Motivo imediato:** `TEF_CRYPTO_KEY_UNAVAILABLE` — reconciliação precisa rodar **no PDV/Electron** (ou API do app) com `TEF_ENCRYPTION_KEY` provisionada e operador autenticado.

**Motivo de contrato (próximo obstáculo):** o endpoint oficial **não persiste** `INEXISTENT` para id 13; path admin INEXISTENT é só id=1. Para “não cobrada” em id 13 é necessário:

1. Autorizar execução **pelo PDV** do `POST …/reconciliar` **ou**  
2. Autorizar sprint para estender o fluxo oficial (espelho 51.27 para id 13 / aceitar `INEXISTENT` em `STATUS_POR_RECONCILIACAO`) **ou**  
3. Autorizar explicitamente outro `financialState` aceito (`CANCELLED` / `CONFIRMED_DENIED`) se a Destaxa reformular a classificação.
