# DESTAXA-PIX-05 — Nova sessão TEF-28 e permit PIX

**Data:** 2026-12-08  
**Autorização PO:** expressa (nova sessão + 1 permit PIX R$ 1,00; **sem cobrança**)  
**Resultado:** **OK** — sessão **ATIVA** + permit PIX **ISSUED** + **nenhuma** cobrança/DLL

Serviços oficiais: `ativarSessaoTef28`, `vincularVendaAoSlotTef28`.  
Evidência: `EVIDENCIA.json` · script: `emitir-sessao-e-permit-pix.js`

---

## Critérios de aceite

| Critério | Estado |
| --- | --- |
| Nova sessão ATIVA | **Sim** `sessao_b46236e883e3e212924b6bbe` |
| TTL válido | **Sim** até `2026-12-08T20:53:50.525Z` (8h) |
| Permit PIX PAGAMENTO ISSUED | **Sim** `permit_54becc9ca690ac3c9888d19c` |
| Slot `TEF27-PIX` | **Sim** — `PRONTO_PAGAMENTO` |
| Operação / valor | `PIX` / **100** centavos |
| Venda vinculada | **14** (`VND-PIX05-20261208125350`) |
| `consumidoEm` | **null** |
| Cobrança / DLL / TX_* | **Não** |
| Gate global | **OFF** |
| Allowlist | somente `CRT` (inalterada) |

---

## Pré-verificação (somente leitura de arquivo)

| Item | Antes |
| --- | --- |
| Sessão anterior | `sessao_1ad8df9c2b2cf3e68f830995` **EXPIRADA** (`TTL_SESSAO`) |
| PIX PAGAMENTO | **BLOQUEADO** (sem ISSUED utilizável) |
| Pendências `tef_transacoes` | **nenhuma** |
| Consulta com escrita TTL | **não** usada no precheck |

---

## Sessão criada

| Campo | Valor |
| --- | --- |
| ID | `sessao_b46236e883e3e212924b6bbe` |
| Status | **ATIVA** |
| Ativação | `2026-12-08T12:53:50.525Z` |
| Expira | `2026-12-08T20:53:50.525Z` |
| Frase | `CONFIRMO HOMOLOGACAO TEF28 TRES VENDAS REAIS` |
| Operador | `destaxa-pix-05-po` |

Histórico: evento `sessao.expirada` da sessão anterior **preservado** no ledger; sessão expirada **não** reutilizada.

---

## Permit PIX emitido

| Campo | Valor |
| --- | --- |
| permitId | `permit_54becc9ca690ac3c9888d19c` |
| Slot | `TEF27-PIX` |
| Fase | `PAGAMENTO` |
| Operação | `PIX` |
| Valor | R$ 1,00 (100 centavos) |
| Venda | **14** |
| Status | **ISSUED** |
| `consumidoEm` | **null** |
| Uso | one-shot (consumo só na cobrança futura autorizada) |

---

## Gate / financeira

| Item | Valor |
| --- | --- |
| `DESTAXA_REAL_TRANSACTION_ENABLED` | **OFF** (`0`) |
| Allowlist global | `['CRT']` |
| `TX_START` / `TX_CONTINUE` / `TX_FINALIZE` | **não** executados |
| NativeHost / DLL / PinPad / QR | **não** iniciados |
| Permit consumido | **não** |

---

## Preservação crédito / débito / CRT

| Item | Confirmação |
| --- | --- |
| Código CRT / débito / crédito | **Não alterado** |
| Adapters / orquestradores de cartão | **Não alterados** |
| Cobrança cartão | **Não executada** |
| Nota TEF-28 | `ativarSessaoTef28` oficial cria **3** slots com permits novos ISSUED; **somente** `TEF27-PIX` foi vinculado à venda 14. Débito/crédito ficam `AGUARDANDO_VINCULO` (sem vínculo, sem consumo). Permits históricos da sessão expirada permanecem no audit trail. |

---

## Parada

Pré-check/cobrança do primeiro PIX real **não** autorizados nesta sprint.  
Exige **nova autorização explícita do PO**.
