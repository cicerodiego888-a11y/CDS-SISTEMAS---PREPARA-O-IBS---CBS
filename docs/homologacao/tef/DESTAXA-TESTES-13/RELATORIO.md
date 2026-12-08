# DESTAXA-TESTES-13 — Hardening de payload ilegível e trilha de auditoria

**Data:** 2026-12-07  
**Tipo:** Correção localizada + testes automatizados  
**Pré-condição:** DESTAXA-TESTES-12 (auditoria)  
**Banco oficial / TEF #1 / stores / chave:** **não modificados**  
**Operações financeiras / permits / decrypt / rewrap:** **Não**

---

## 1. Objetivo cumprido

Impedir que payloads históricos indecifráveis sejam interpretados como estados financeiros confiáveis; adicionar auditoria deduplicada; documentar TEF #1 e lacuna forense sem alterar dados.

---

## 2. Matriz de consumidores (Bloco A)

| Consumidor | Uso | Guard |
| --- | --- | --- |
| `decodificarPayloadsTransacao` → `listarTransacoesPendentes` / `listarTransacoesFinalizadas` | Soft-fail de listagem | `montarLinhaPayloadIndecifravel` — `payload_retorno: null` + flags |
| `obterTransacaoPorId` | Leitura pontual | Idem |
| `listarOperacoesExternasParaRecuperacao` | Recovery externa | Idem + `_payloadError` (contrato bloqueante preservado) |
| `TefManager.identidadeTransacaoPersistida` | Identidade | Ignora payload se ilegível |
| `TefManager.validarRegistroReconciliacao` | Reconciliação | Hard-fail `TEF_PAYLOAD_INDECIFRAVEL` |
| `TefManager.reconciliarResultadoTardio` | Reconciliação operador | `exigirPayloadFinanceiroLegivel` |
| `TefManager._criarBootstrapSeguranca` (EST) | Permit EST | Só `aprovado` **e** legível |
| `TefManager` blockedIdentities | Bootstrap | `UNKNOWN` se ilegível; sem financialState sintético |
| `tefExternalOperationGuard` iniciar/transicionar | Cancelamento/externas | Recusa `TEF_PAYLOAD_INDECIFRAVEL` |
| `tefAdapterCiclo.lerPayloadTransacao` | Ciclo adapter | Retorna `{}` se ilegível |
| `DestaxaRealAdapter` evidências 00 | Persistência pós-00 | Bloqueia se ilegível |

**Contrato:** marcador de integridade **não** embute `financialState` em `payload_retorno`.  
`blockedIdentities` / recovery externa **preservados** (pendente ilegível + `PAYLOAD_UNREADABLE` continuam bloqueando).

---

## 3. Auditoria automática (Bloco B)

Módulo: `backend/services/tef/tefPayloadIntegridade.js`

| Campo | Valor |
| --- | --- |
| Tipo log | `TEF_PAYLOAD_INDECIFRAVEL` |
| Conteúdo | `correlacaoId`, `codigoFalha`, `origemConsulta`, `integridadePayload=INDECIFRAVEL`, `registradoEm`, `idempotency_key` opcional |
| Proibido | plaintext, chave, ciphertext |
| Efeito financeiro | **Nenhum** (não altera status da TEF) |
| Dedup | Em processo por `(transacaoId, codigoFalha, origemConsulta)` — leituras repetidas da mesma origem não reinserem |

---

## 4. TEF #1 (Bloco C) — sem alteração

| Aspecto | Classificação documentada |
| --- | --- |
| Encerramento operacional CDS | `nao_realizada` (TESTES-11) — **preservado** |
| Aprovação no CDS | **Ausente** (CRT `99`, sem NSU/auth) |
| Confirmação externa Destaxa | **INCONCLUSIVA** — sem consulta nesta sprint |
| Esta sprint | **Não** modificou a linha; **não** reconciliou; **não** consultou adquirente |

---

## 5. Lacuna forense (Bloco D)

| Item | Estado |
| --- | --- |
| Ciphertext TEF #1 | Descartado na TESTES-11 (`payload_retorno = NULL`) |
| Hash SHA do blob anterior | **Ausente** |
| Backup do ciphertext | **Ausente** |
| Autorização PO específica do descarte | **Ausente** (citou-se apenas `CRIAR_NOVA`) |
| Evidências remanescentes | Logs `#8`/`#11`, `EVIDENCIA-ENCERRAR-PENDENTE`, `EVIDENCIA-DESCARTAR-CIPHERTEXT`, plen histórico `2849` |
| Recuperação do conteúdo | **Irreversível** nesta estação |
| Esta sprint | Não reconstruiu, não fabricou hash, não alterou logs históricos |

---

## 6. Código tocado

- `backend/services/tef/tefPayloadIntegridade.js` (**novo**)
- `backend/services/tef/tefRepository.js`
- `backend/services/tef/TefManager.js`
- `backend/services/tef/tefExternalOperationGuard.js`
- `backend/services/tef/tefAdapterCiclo.js`
- `backend/services/tef/adapters/DestaxaRealAdapter.js`
- `tests/tef/tef-payload-integridade-13.test.js` (**novo**)

---

## 7. Testes

```text
node --test tests/tef/tef-payload-integridade-13.test.js \
  tests/tef/tefExternalOperationRecovery.test.js \
  tests/tef/tefRepository-transactions.test.js
→ 32 pass / 0 fail
```

Critérios cobertos: ilegível ≠ financeiro; guards; externas bloqueadas; auditoria + dedup; payload válido intacto; regressão recovery/repository.

Amostra NativeHost:
- `mrt-49-bootstrap-isolado.test.js` — **pass**
- `mrt-45-protecao-unknown.test.js` — **fail de ambiente** (`TEF_CRIPTOGRAFIA_INDISPONIVEL` / chave pública de reconciliação ausente no harness; sem relação com `payloadIndecifravel`)

---

## 8. Restrições cumpridas

Sem TX real, permits, leases, decrypt/rewrap, rotação de chave, alteração de TEF #1/stores/banco oficial, migrations, commit/push.

---

## 9. Aceite

| Critério | Status |
| --- | --- |
| Matriz de consumidores | OK |
| Guard de integridade | OK |
| Auditoria automática testada | OK |
| Sem alteração retroativa TEF #1/ciphertext | OK |
| Hard-fail / permits / blockedIdentities | Preservados |
| Relatório | Este arquivo |

**Parar. Aguardar auditoria do Tech Lead.**
