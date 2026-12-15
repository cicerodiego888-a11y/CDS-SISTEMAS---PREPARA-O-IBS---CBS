# SEQ-02-S2-COR-03 — Stamp server-side da composição sequencial

**Data:** 2026-12-10  
**Status:** IMPLEMENTAÇÃO CONCLUÍDA — **AGUARDAR AUDITORIA DO TECH LEAD**  
**S3:** **NÃO AUTORIZADA / NÃO INICIADA**

---

## 1. Contrato de entrada

| Item | Valor |
|---|---|
| Contrato | `contrato_recebimento: SEQ_02_PAGAMENTO_SEQUENCIAL_PDV` |
| Endpoint explícito | `POST /api/vendas/aguardando-tef-sequencial` |
| Handler | `persistirAguardandoTefSequencial` → reutiliza `persistirAguardandoTef` |
| Endpoint unitário legado | `POST /api/vendas` + `aguardar_autorizacao_tef` **sem** contrato → **sem stamp** |

**Regra:** booleano genérico `composicao_sequencial: true` **sozinho** **não** autentica a entrada (`ehContratoPersistenciaSequencial`).

PDV sequencial: `persistirVendaAguardandoTefSequencialPdv` → endpoint dedicado.

---

## 2. Persistência do stamp

Gravado atomicamente em `vendas.idempotency_response_json` na mesma TX do INSERT da venda aguardando:

```json
{
  "sucesso": true,
  "aguardando_autorizacao_tef": true,
  "composicao_sequencial": true,
  "contrato_recebimento": "SEQ_02_PAGAMENTO_SEQUENCIAL_PDV",
  "composicao_sequencial_stamp_em": "<ISO>",
  "...campos existentes..."
}
```

Módulo: `backend/services/vendas/composicaoSequencialStamp.js`  
- `aplicarStampComposicaoSequencial`  
- `mesclarPreservandoStamp` (impede remoção acidental em updates)  
- `encerrarProtecaoComposicaoSequencial` (cancelamento)  
- `deveBloquearFinalizacaoUnitaria`

---

## 3. Consulta

`GET /api/tef/venda/:vendaId/transacoes` passa a expor:

- estado da venda  
- `transacoes` / `aprovados`  
- `composicao_sequencial`, `protecao_ativa`, `protecao_encerrada`, `contrato_recebimento`  
- `quantidade_aprovados`, `soma_aprovados`, `soma_coincide_valor_fiscal`  
- `estado_confirmacao`  
- `eh_multi_tef_aprovado` (**informativo**; não substitui o stamp)

Hint COR-02 (`localStorage`) = **auxiliar** para descobrir `venda_id`; autoridade = stamp.

---

## 4. Gates de finalização

| Caminho | Comportamento |
|---|---|
| `confirmarPagamentoTef` | Se proteção ativa → **409** `SEQ_AGUARDA_CONFIRMACAO_MULTI_TEF` |
| `POST .../pagamento-nao-fiscal` | Mesmo código se stamp ativo (aguardando / atalho anômalo) |
| Venda **sem** stamp | Fluxo unitário **inalterado** |
| Confirmação multi-TEF | **Não implementada** (S3) |

---

## 5. Cancelamento e recuperação

- Cancelamento `cancelar-aguardando-tef` **permitido**.  
- Após sucesso: `protecao_encerrada: true` + motivo/timestamp; **`composicao_sequencial` permanece** (histórico).  
- Evidências TEF preservadas (comportamento existente).  
- Estorno de TEF aprovado continua exigido nos fluxos já existentes (`liberar-forma-tef`).  
- Recuperação inconclusiva PDV / idempotência TEF **preservadas**.  
- Limpeza de carrinho / update genérico de JSON **não remove** o stamp (`mesclarPreservandoStamp`).

---

## 6. Arquivos

| Arquivo | Papel |
|---|---|
| `backend/services/vendas/composicaoSequencialStamp.js` | **Novo** — contrato/stamp/gates puros |
| `backend/services/vendas/VendaAguardandoTefService.js` | Persistência sequencial, gate confirm, encerrar no cancel, merge JSON |
| `backend/rotas/vendas.js` | Rota `/aguardando-tef-sequencial` + gate NF |
| `backend/rotas/tef.js` | GET transacoes com stamp + soma |
| `frontend/pdv/js/pdv.js` | `persistirVendaAguardandoTefSequencialPdv` |
| `frontend/pdv/js/pdvSeqMultiTefProtecao.js` | Rehidratação prioriza stamp |
| `tests/vendas/seq-02-s2-cor-03-stamp-server.test.js` | **Novo** |
| `tests/pdv/seq-02-s2-cor-02-*.test.js` | Ajuste à autoridade do stamp |

**Sem** migration / schema / Destaxa / CRT / MIDP / NFC-e / multi-pagamento definitivo.

---

## 7. Testes

```
node --test tests/pdv/seq-02-s1-*.test.js \
  tests/pdv/seq-02-s2-*.test.js \
  tests/vendas/seq-02-s2-cor-03-stamp-server.test.js
```

| Suite | Resultado |
|---|---|
| Regressão S1+S2+COR-01+COR-02 | **67 PASS** |
| COR-03 | **13 PASS** |
| **Total** | **80 PASS / 0 FAIL** |

Cobertura dos 14 itens obrigatórios: entrada stamp / unitário sem stamp / preservação JSON / GET / bloqueio confirm / unitário OK / 1 parcial / 2+ / COUNT não autoridade / soma inconsistente / cancel / recuperação / finalizadores / regressão 67.

---

## 8. Limitações restantes

1. **S3** — confirmação multi-TEF / N `venda_pagamentos` / estoque / NFC-e.  
2. Itens do payload sequencial ainda usam `valor_fiscal = total` simplificado (sem pré-cálculo fiscal completo do unitário).  
3. Homologação live do endpoint/stamp no banco de produção não executada nesta entrega.  
4. Liberação da proteção após confirmação multi permanece na S3 (cancelamento já encerra).

---

## 9. Confirmações

| Item | Status |
|---|---|
| Migration / schema | **Não** |
| TX TEF/PIX / NativeHost / SEFAZ | **Não** |
| `confirmarPagamentoTef` multi | **Não** (só gate de bloqueio) |
| Commit / push / reset | **Não** |
| S3 | **Não iniciada** |
| Worktree | **Preservada** |

---

**STATUS FINAL: AGUARDAR AUDITORIA DO TECH LEAD. NÃO INICIAR S3.**
