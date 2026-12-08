# DESTAXA-PIX-19 — Validação final da classificação e completude PIX

**Data:** 2026-12-08  
**Status:** implementação + testes concluídos — **aguardar auditoria do Tech Lead**  
**Proibições (Bloco D):** somente leitura/testes isolados; sem cobrança; sem DLL financeira; sem FINALIZE(9); sem consumo de permits; sem escrita no banco oficial; sem migrations; sem gates/allowlist; sem alterar venda 25 / TEF #11; sem commit/push

---

## 1. Classificação de todos os estados (Bloco A)

Fonte: `CLASSIFICACAO_ESTADOS_PIX` + `classificarEstadoFinanceiroPix` em `destaxaPixRecuperacaoConsulta.js`.

| Status | Significado no CDS | Evidência terminal | Exige reconciliação | Nova cobrança |
| --- | --- | --- | --- | --- |
| `pendente` | Cobrança/autorização em aberto | NSU/autorização, negação ou cancel confirmado | sim | não |
| `pending` | Sinônimo EN de pendente | Idem | sim | não |
| `processando` | Processamento no adapter/host | Desfecho persistido | sim | não |
| `iniciada` | TX iniciada sem quitação | Desfecho financeiro | sim | não |
| `em_curso` | Continuidade CRT/PIX | FINALIZE/negação/cancel protocolar | sim | não |
| `aguardando_pagamento` | Aguardando liquidação/QR | NSU/txid ou recusa/cancel | sim | não |
| `timeout` | Timeout local — **≠ cancel** e **≠ ausência de pagamento** | Reconciliação com evidência | sim | não |
| `inconclusivo` | Resultado indeterminado | Evidência financeira ou inexistência conclusiva | sim | não |
| `unknown` | UNKNOWN de recovery/timeout | Reclassificação com evidência | sim | não |
| `erro` / `error` | Erro técnico (pode haver cobrança lateral) | Reconciliação SoT | sim | não |
| `aprovado` | Pagamento aprovado | NSU e/ou autorização (preservar) | não | **não** |
| `negado` | Negado pela adquirente/fluxo | Registro de negação | não | sim |
| `cancelado` | Cancelamento confirmado (≠ estorno) | Confirmação protocolar | não | sim |
| `nao_realizada` | **Administrativo** — não presume que o PSP não cobrou | Ver regras abaixo | **sim*** | **não*** |

\*Exceto com evidência conclusiva de inexistência (`INEXISTENT` / flag explícita).

### Atenção especial: `nao_realizada`

| Evidência | Classificação | Ciclo | Nova cobrança |
| --- | --- | --- | --- |
| NSU ou autorização presente | Conflito `NAO_REALIZADA_COM_NSU_OU_AUTORIZACAO` | `RECONCILIACAO_PENDENTE` | não |
| Sem prova financeira e sem inexistência conclusiva | Não presume ausência no PSP | `RECONCILIACAO_PENDENTE` | não |
| `financialState` INEXISTENT / flag conclusiva | Terminal administrativo | `NEGADO` | sim |

`derivarEstadoDeOficial` passou a usar essa classificação (não mapeia mais `nao_realizada` → `NEGADO` às cegas).

---

## 2. Comportamento no limite de páginas (Bloco B)

`coletarTodasPaginasPix`:

- Se a última página de um escopo sai **cheia** e `maxPaginas` esgota → `consultaIncompleta: true`, `recuperacaoConcluida: false`.
- Meta registra `totalPaginas`, `ultimoCursorProcessado`, `escopos[].afterIdFinal`, `maxPaginasAtingido`.
- Bootstrap (`destaxaPixCicloBootstrap`):
  - **não** trata recuperação como concluída;
  - **não** faz rebuild como sucesso (`CONSULTA_PIX_INCOMPLETA`);
  - **bloqueia** nova cobrança (`consultaIncompletaBloqueiaNovaCobranca`);
  - zero comandos financeiros.

Regra: paginação incompleta **nunca** classifica inconclusivo omitido como resolvido.

---

## 3. Testes

`tests/tef/destaxa-pix19-classificacao-completude.test.js`

| # | Cenário |
| --- | --- |
| 1 | Catálogo Bloco A completo |
| 2 | `nao_realizada` + evidência conclusiva |
| 3 / 3b | `nao_realizada` sem evidência / com NSU |
| 4 | UNKNOWN antigo |
| 5 | timeout antigo |
| 6 | limite de páginas |
| 7 | recuperação incompleta no bootstrap |
| 8 | repetição idempotente |
| 9–10 | completa + contrato |

Regressão PIX-10…19 (concorrência 1):

```text
125 tests / 125 pass / 0 fail
```

---

## 4. Correção auxiliar

Migração automática LOCALAPPDATA → destino só com `CDS_TEF_PIX_CICLO_USE_PROGRAMDATA=1`.  
`CDS_TEF_PIX_CICLO_DIR` (override/testes) **não** copia legado silenciosamente.

---

## 5. Arquivos

| Arquivo | Papel |
| --- | --- |
| `destaxaPixRecuperacaoConsulta.js` | Classificação + meta incompleta |
| `destaxaPixCicloAutomacao.js` | `derivarEstadoDeOficial` alinhado |
| `destaxaPixCicloBootstrap.js` | Bloqueio se consulta incompleta; migração ProgramData-only |
| `tests/tef/destaxa-pix19-classificacao-completude.test.js` | Suite Bloco C |
| `docs/homologacao/tef/DESTAXA-PIX-19/RELATORIO.md` | Este relatório |

---

## Critérios de aceite

| Critério | Status |
| --- | --- |
| Estados documentados + classificados | OK |
| `nao_realizada` sem presunção | OK |
| maxPaginas → incompleta ≠ concluída | OK |
| Bloqueio de inconclusivos | OK |
| Zero escrita / zero financeiro real | OK |
| Regressão 10–18 | OK (125/125) |
| Aguardar TL | Pendente |
