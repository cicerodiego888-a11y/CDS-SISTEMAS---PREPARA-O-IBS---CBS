# DESTAXA-TESTES-11 — Host VALIDATED + INIT após chave nova

**Data:** 2026-12-07  
**Pré-condição:** KEY-RECOVERY-04 (`fingerprint` `abfd6c4be7598aa8`); ERP abriu normalmente  
**Gate real:** `DESTAXA_REAL_TRANSACTION_ENABLED=0`  
**Resultado:** **HOST_VALIDATED_INIT_OK**  
**Cobrança / débito / crédito / PIX:** **Não**

---

## 1. Objetivo

Validar Native Host Destaxa no banco oficial `dados` após criação da chave nova: bootstrap `SECURITY_BOOTSTRAP_VALIDATED`, `LOAD`, `INIT_CLIENT` código `00`, gate OFF, sem operação financeira.

---

## 2. Bloqueios encontrados e correções

| Etapa | Problema | Ação |
| --- | --- | --- |
| Bootstrap | `listarTransacoesPendentes` abortava em payload cifrado com chave antiga (`TEF_CRYPTO_DECRYPTION_FAILED`) | Soft-fail por linha em `tefRepository.decodificarPayloadsTransacao` / `obterTransacaoPorId` (alinhado a `listarOperacoesExternasParaRecuperacao`) |
| Pendência órfã | TEF `#1` (`credito`, `mrt36_…`, 2026-10-30) status `pendente`, ciphertext irrecuperável | Encerrada como `nao_realizada` + log `RECONCILIACAO_ADMINISTRATIVA_KEY_RECOVERY` — sem FINALIZE DLL, sem NSU |
| Ciphertext residual | Payload ilegível gerava `TEF_EXTERNAL_OPERATION_PAYLOAD_UNREADABLE` → `SECURITY_BLOCKED` | Ciphertext descartado (`payload_retorno = NULL`) + log `PAYLOAD_CIPHERTEXT_DESCARTADO_KEY_RECOVERY` |

Evidências: `EVIDENCIA-ENCERRAR-PENDENTE.json`, `EVIDENCIA-DESCARTAR-CIPHERTEXT.json`.

---

## 3. Resultado Host

| Check | Valor |
| --- | --- |
| Fingerprint | `abfd6c4be7598aa8` |
| Crypto config | `DISPONIVEL` |
| Claims `securityState` | `SECURITY_BOOTSTRAP_VALIDATED` |
| `blockedIdentities` | `0` |
| LOAD | OK |
| INIT_CLIENT | `00` / `clientInitialized: true` |
| STATUS gateReal | `false` |
| STATUS operacaoAtiva | `null` |
| DLL | loaded |
| Encerramento Host | controlado |
| Classificação | `HOST_VALIDATED_INIT_OK` |

Evidência: `EVIDENCIA-BOOTSTRAP-HOST.json`.

---

## 4. Código tocado

- `backend/services/tef/tefRepository.js` — soft-fail de decrypt na listagem / obtenção por id (não aborta bootstrap inteiro).

Scripts de sprint (somente homologação): `diag-bootstrap-e-host.js`, `encerrar-pendente-indecifravel.js`, `descartar-ciphertext-indecifravel.js`.

---

## 5. Fora de escopo / próximo

- Débito/crédito PDV real e permits: **aguardam autorização PO explícita**.
- Payloads históricos no `dados-bc stire novo` (TEFs finalizadas) continuam cifrados com a chave antiga; listagem finalizada soft-faila linha a linha. Não bloqueiam VALIDATED (zero pendentes).
- Commit/push: **não** nesta sprint.
