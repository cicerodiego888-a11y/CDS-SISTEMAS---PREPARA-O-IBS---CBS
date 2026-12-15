# SEQ-02-S2-COR-01 — Correções pós-auditoria

**Data:** 2026-12-10  
**Status:** CORREÇÃO CONCLUÍDA — **AGUARDAR NOVA AUDITORIA DO TECH LEAD**  
**S3:** **NÃO AUTORIZADA / NÃO INICIADA**

---

## 1. Objetivo

Corrigir as pendências da auditoria técnica da S2 (`SEQ-02-S2-AUDITORIA-TECH-LEAD.md`):

1. Identificação/bloqueio de PIX por provedor na composição sequencial  
2. Recuperação explícita da operação inconclusiva (handoff da `idempotency_key` na UI)  
3. Isolamento mínimo contra finalização legada da venda sequencial com eletrônico  
4. Teste de integração isolado TEF-28 (simulado — sem HML real)

---

## 2. Arquivos alterados

| Arquivo | Mudança |
|---|---|
| `frontend/pdv/js/pdvPagamentoSequencial.js` | Bloqueio PIX MP; `prepararRecuperacaoInconclusiva`; gate `RECUPERACAO_OBRIGATORIA`; rótulos por provedor |
| `frontend/pdv/js/pdvPagamentoSequencialEletronico.js` | `resolverDisponibilidadePixSequencial`; sem mapeamento silencioso `pix`→`pix_tef`; recuperação com chave |
| `frontend/pdv/js/pdvRecebimentoSequencialUi.js` | Botões PIX TEF / PIX MP distintos; botão Recuperar; indicadores |
| `frontend/pdv/js/pdv.js` | Disponibilidade PIX; handoff `recuperarInconclusivoSequencialPdv`; marca `__pdvSeqAguardaConfirmacaoMultiTef`; guard em `confirmarVendaComTefPdv` |
| `tests/pdv/seq-02-s1-pagamento-sequencial.test.js` | Alinhamento a `pix_tef` + asserts UI COR-01 |
| `tests/pdv/seq-02-s2-pagamento-eletronico-parcial.test.js` | `pix_tef` + recuperação via `prepararRecuperacaoInconclusiva` |
| `tests/pdv/seq-02-s2-cor-01.test.js` | **Novo** — suíte COR-01 |
| `docs/auditorias/.../SEQ-02-S2-COR-01-RELATORIO.md` | Este relatório |

**Não alterados:** `confirmarPagamentoTef`, Destaxa, CRT, gates/permits/allowlist, schema/DB, MIDP, motor fiscal, XML NFC-e, NativeHost/DLL.

---

## 3. Correção do PIX

### Comportamento

| Provedor | Sequencial parcial | Como aparece |
|---|---|---|
| **PIX Mercado Pago** | Sempre **indisponível** | Botão desabilitado + motivo; `escolherForma('pix')` → `PIX_MP_PARCIAL_INDISPONIVEL` |
| **PIX TEF (Destaxa)** | Só se `obterTefHabilitadoConfig()` = true | Botão `pix_tef` com rótulo “PIX TEF (Destaxa)” |
| Encaminhamento silencioso | **Proibido** | Orquestrador rejeita forma `pix` genérica (`PIX_PROVEDOR_NAO_IDENTIFICADO`) |

Flag `pagamento_sequencial_pdv` OFF: fluxo legado intacto (`pixAutomaticoHabilitado` → MP ou `pix_tef` unitário).

### Evidências de teste

- COR-01 PIX #1–#4 PASS  
- Sem alteração de provedores / integração PIX

---

## 4. Recuperação explícita pela UI

### Fluxo

```
timeout/inconclusivo
  → registrarInconclusivo (preserva idempotency_key)
  → exigeRecuperacaoInconclusiva = true
  → nova forma eletrônica bloqueada (RECUPERACAO_OBRIGATORIA)
  → UI: botão "Recuperar operação inconclusiva (mesma chave)"
  → prepararRecuperacaoInconclusiva()
  → executarEletronicoParcialSequencialPdv({ idempotency_key, novaOperacao: false, recuperacao: true })
  → processarPagamentoTEF com a mesma chave
```

- Sem nova venda / sem nova persistência  
- Sem cobrança automática pós-timeout  
- Sem chave comprovada → `CHAVE_INCONCLUSIVA_AUSENTE` + bloqueio de nova operação eletrônica  
- Pagamentos já confirmados preservados  
- Nova operação eletrônica só após resultado conclusivo (aprovado/recusa) da pendente

### Evidências de teste

- COR-01 recuperação #1–#7 + chave ausente PASS  
- S2 #7 atualizado para usar `prepararRecuperacaoInconclusiva` PASS

---

## 5. Isolamento contra finalização por fluxo legado

| Mecanismo | Função |
|---|---|
| `marcarComposicaoSequencialEletronicaPendentePdv(vendaId)` | Após eletrônico aprovado; também ao limpar sessão com eletrônico |
| `window.__pdvSeqAguardaConfirmacaoMultiTef` | Marca sticky (sobrevive abandono da UI sequencial) |
| `obterBloqueioConfirmacaoLegadoSequencialPdv` | Consulta sessão ativa + marca |
| Guard em `confirmarVendaComTefPdv` | Lança `SEQ_AGUARDA_CONFIRMACAO_MULTI_TEF` — bloqueia misto/unitário legado |
| `podeFinalizar()` | Continua `false` com eletrônico (S3) |

**Não** implementa confirmação multi-TEF (S3).

---

## 6. TEF-28

- Mecanismo atual **preservado** (`prepararPagamentoHomologacaoTef28` / `rearmarCobrancaSlotTef28` dentro de `processarPagamentoTEF`).  
- Teste COR-01: integração **isolada/simulada** — mock de `processarPagamentoTEF` registra prep + rearme quando `novaOperacao`.  
- **Não** é homologação operacional. NativeHost/DLL **não** iniciados.

---

## 7. Testes e resultados

```
node --test tests/pdv/seq-02-s1-pagamento-sequencial.test.js \
  tests/pdv/seq-02-s2-pagamento-eletronico-parcial.test.js \
  tests/pdv/seq-02-s2-cor-01.test.js
```

| Suite | Resultado |
|---|---|
| S1 | 25 PASS |
| S2 eletrônico + regressão | 16 PASS |
| COR-01 | 18 PASS |
| **Total** | **59 PASS / 0 FAIL** |

---

## 8. Pendências restantes (fora desta correção)

1. **S3** — `confirmarPagamentoTef` multi / N `venda_pagamentos` / estoque / NFC-e  
2. Homologação CE com TX TEF/PIX real  
3. Evidência live de `TefIdempotencia` + TEF-28 rearme em HML  
4. Liberação explícita da marca `__pdvSeqAguardaConfirmacaoMultiTef` após S3 (hoje sticky até ciclo futuro)

---

## 9. Confirmações

| Item | Status |
|---|---|
| Transação TEF/PIX real | **Não** |
| NativeHost / DLL Destaxa | **Não** |
| SEFAZ | **Não** |
| Schema / banco oficial | **Não alterado** |
| Gates / permits / allowlist / CRT | **Intocados** |
| `confirmarPagamentoTef` / multi-pagamento definitivo | **Não implementado** |
| Baixa estoque / emissão fiscal / XML | **Não alterados** |
| Commit / push / reset | **Não realizados** |
| S3 | **Não iniciada** |
| Worktree pré-existente | **Preservada** |

---

**STATUS FINAL: AGUARDAR NOVA AUDITORIA DO TECH LEAD. NÃO INICIAR S3.**
