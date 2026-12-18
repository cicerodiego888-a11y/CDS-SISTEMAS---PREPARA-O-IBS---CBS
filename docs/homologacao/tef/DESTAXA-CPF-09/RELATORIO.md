# DESTAXA-CPF-09 — Permit não financeiro para coleta CPF

**Data:** 2026-12-18  
**Autorização:** proprietário do projeto  
**Referência:** `DESTAXA-CPF-08/RELATORIO-DIAGNOSTICO.md`  
**Tipo:** correção de autorização Native Host (coleta administrativa)

---

## Veredito

Coleta CPF passa a usar identidade **`cpf-coleta:<hex>`** + intent `CPF_COLETA_ADMINISTRATIVA` + permit one-shot de `TX_START`/`TX_CONTINUE`/`TX_FINALIZE`, **sem** `tef_transacoes` e **sem** incluir CPF em `OPERACOES_REAIS_PERMITIDAS`.

Pendências financeiras (`blockedIdentities`) **continuam bloqueando** qualquer `TX_START`, inclusive CPF. CRT/PIX não foram enfraquecidos.

Homologação física PinPad/DLL: **não declarada** (testes isolados/mocks).

---

## Arquivos alterados

| Arquivo | Alteração |
|---|---|
| `backend/services/tef/tefNativeHostIntentCpf.js` | **Novo** — mint identidade, validação de intent, TTL, isolamento CPF×financeiro |
| `backend/services/tef/TefManager.js` | Bootstrap emite permit CPF quando Host limpo; `coletarCpfPinpad` sob `runWithNativeHostIntent` |
| `backend/services/tef/destaxa/DestaxaNativeHost.js` | Isolamento opcode + TTL; mantém bloqueio por `blockedIdentities` |
| `backend/services/tef/destaxa/DestaxaHostBridge.js` | Identidade `cpf-coleta:*` dispensa persistência financeira |
| `backend/services/tef/adapters/DestaxaRealAdapter.js` | Propaga `transactionId` da coleta no bridge |
| `tests/tef/destaxa-cpf09-permit-nao-financeiro.test.js` | **Novo** — 18 critérios |
| `docs/homologacao/tef/DESTAXA-CPF-09/RELATORIO.md` | Este relatório |

---

## Modelo da identidade não financeira

| Campo | Valor |
|---|---|
| Forma | `cpf-coleta:` + 32 hex |
| Purpose (ALS) | `CPF_COLETA_ADMINISTRATIVA` |
| Operações | `TX_START`, `TX_CONTINUE`, `TX_FINALIZE` |
| Persistência | **Não** grava `tef_transacoes` |
| Escopo | Somente opcode Destaxa `CPF` |
| TTL permit | 120 s a partir de `claims.issuedAt` do bootstrap |
| Consumo | One-shot (`permitId` em `_securityPermitUsed`) |

---

## Ciclo emissão → validação → consumo

```text
POST /tef/cpf/coletar-pinpad
  → TefManager.coletarCpfPinpad
  → mintIdentidadeCpfColeta()
  → runWithNativeHostIntent({ purpose: CPF_COLETA_ADMINISTRATIVA, allowedOperations: TX_* })
       ※ registra _emExecucao + ALS
  → Adapter driver com transactionId = identidade
  → HostBridge TX_START { operacao: CPF, coleta_pinpad_formato: 1 }
  → Client SECURITY_BOOTSTRAP
  → TefManager._criarBootstrapSeguranca
       ※ execucaoAutorizadaCpf && linhasParaBloqueio.length === 0 → permit
       ※ se há pendências financeiras → permit=null (sem limpar identidades)
  → Host._autorizarOperacaoTransacional
       ※ blockedIdentities.size>0 → BLOCKED
       ※ permit match + TTL + isolamento CPF/CRT
       ※ consome permit
  → DLL / ciclo 99→00→finaliza(0)
  → finally: _emExecucao.delete(identidade)
```

PDV (CPF-07): confirmação no computador permanece após o ciclo.

---

## Isolamento CPF × CRT × PIX

| Regra | Evidência |
|---|---|
| CPF ∉ `OPERACOES_REAIS_PERMITIDAS` | Continua só `['CRT']` |
| CPF ∈ `OPERACOES_COLETA_PERMITIDAS` | `['CPF']` |
| Identidade CPF + opcode CRT/PIX | Host `HOST_SECURITY_OPERATION_BLOCKED` |
| Identidade financeira + opcode CPF | Idem |
| Permit CRT numérico | Continua exigindo linha/`_emExecucao`/intent financeiro |

---

## Testes executados (resultado real)

```text
node tests/tef/destaxa-cpf09-permit-nao-financeiro.test.js
→ Resultado CPF-09: 18 ok, 0 falha(s)

node tests/tef/destaxa-cpf02-ciclo-pinpad.test.js
→ 15 ok, 0 falha(s)

node tests/tef/destaxa-cpf07-solicitacao-operador.test.js
→ 14 ok, 0 falha(s)

node tests/tef/destaxa-cpf04-consumidor-config-fiscal.test.js
→ 14 ok, 0 falha(s)

node tests/tef/tef-destaxa-51-19-host-security-continue.test.js
→ 18 ok, 0 falhou
```

| # | Critério | Resultado |
|---|---|---|
| 1 | CPF com Host limpo | OK |
| 2 | Bloqueio com `blockedIdentities` | OK |
| 3 | CRT exige identidade financeira | OK |
| 4 | PIX inalterado | OK |
| 5 | Permit CPF ↛ CRT | OK |
| 6 | Permit CRT ↛ CPF | OK |
| 7 | Permit expirado | OK |
| 8 | Permit consumido | OK |
| 9 | Identidade CPF não inicia outra op | OK |
| 10 | Falha START limpa envelope | OK |
| 11 | Retorno 99 / CONTINUE | OK |
| 12 | Retorno 00 + finaliza(0) | OK |
| 13 | Cancelamento limpa identidade | OK |
| 14 | Exceção/timeout + finally | OK |
| 15 | Concorrência (ids distintos) | OK |
| 16 | Sem `tef_transacoes` | OK |
| 17 | Sem caminho CPF→CRT/PIX | OK |
| 18 | Regressão CPF-02…07 / Host 51.19 | OK |

---

## Limpeza em falhas / timeout / concorrência

- Envelope `runWithNativeHostIntent` sempre remove `_emExecucao` no `finally`.
- Permit one-shot: reuso do mesmo `permitId` → bloqueio.
- Identidades mintadas por ciclo (UUID hex) — sem compartilhamento.
- TTL 120 s no Host para identidades `cpf-coleta:*`.

---

## Pendências de homologação física

- Coleta real no PinPad (DLL / NativeHost / V$Pague) **não** executada.
- Ambiente com TEF `pendente` ainda bloqueia `TX_START` (esperado) — exige reconciliação administrativa **separada**, sem limpeza automática.
- Não declarar coleta física aprovada com base nestes mocks.

---

## Restrições respeitadas

Sem bypass de bootstrap; sem ignorar `blockedIdentities`; sem alterar allowlist financeira CRT; sem migrations/banco oficial; sem TX/SEFAZ reais; sem commit/push.
