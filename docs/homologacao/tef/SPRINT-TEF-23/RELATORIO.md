# TEF-23 — Integridade financeira pós-CRT e cancelamento com TEF aprovada

**Data:** 2026-12-01  
**Modo:** diagnóstico READ-ONLY + proteção de código (sem operação financeira Destaxa)  
**Banco oficial (somente SELECT):** `C:/ProgramData/MercantilFiscal/dados/mercadao.db`  
**Evidência snapshot:** `DIAG-TEF14-READONLY.json`  
**Restrições cumpridas:** sem estorno/CRT; sem alterar TEF-14 / venda 86 / banco oficial; sem NFC-e; sem commit.

---

## Resumo

A divergência da venda 86 veio do **cancelamento comercial local** (~7 min após CRT) sem qualquer estorno Destaxa/Userede: TEF-14 permanece `aprovado` (NSU 2904 / aut. 211139), enquanto venda e recebimento foram baixados localmente.

Proteção TEF-23 implementada: **cancelamento comercial simples bloqueado** quando há TEF aprovada sem estorno confirmado; status TEF **não** é convertido por cancelamento local; recebimento TEF **não** pode ser marcado cancelado como prova de estorno na adquirente.

**Não se declara homologação comercial/fiscal completa.**

---

## Bloco A — Diagnóstico READ-ONLY

### 1. Fluxo de cancelamento pós-TEF aprovada (antes da proteção)

1. Avaliação (`avaliarCancelamentoVenda`) considerava sobretudo a situação **fiscal** (NFC-e).
2. Venda 86: `status_pagamento=quitada`, **SEM_DOCUMENTO** → cancelamento comercial permitido.
3. `cancelarVenda` gravava `vendas_canceladas`, marcava `vendas.cancelada=1` / `status=cancelada`.
4. `cancelarRecebimentosVenda` atualizava `venda_recebimentos.status='cancelado'`.
5. **Nenhum** passo alterava `tef_transacoes` nem chamava Destaxa EST.

### 2. Atualização de `vendas_canceladas` e `venda_recebimentos`

| Tabela | Efeito na venda 86 | Evidência |
|--------|--------------------|-----------|
| `vendas_canceladas` | INSERT id=25, motivo `apenas teste de venda`, 17:19:31 | TEF-22 / snapshot TEF-23 |
| `venda_recebimentos` | id=83 → `status=cancelado` (NSU/aut. preservados) | TEF-22 |
| `tef_transacoes` | **inalterada** `aprovado` | TEF-14 |

### 3. Integração oficial de cancelamento/estorno Destaxa

| Item | Estado no CDS |
|------|----------------|
| Operação | `EST` (estorno de transação) — `destaxaConstantes.OPERACOES.EST` |
| Contrato | `CONTRATO_CANCELAMENTO_DESTAXA` em `destaxaCancelamentoPolitica.js` |
| Habilitação | `estornoComercialHabilitadoNoCds: false` |
| Motivo | Campos de entrada da EST não documentados oficialmente (bloqueio TEF-17) |
| Outcome padrão se forçado | `NAO_SUPORTADO` |

**Conclusão:** existe contrato/política de EST no código, mas **não há fluxo oficial executável** de estorno comercial Destaxa no CDS nesta data.

### 4. Distinção de estados (TEF-23)

| Estado CDS | Significado |
|------------|-------------|
| `SEM_TEF` | Sem vínculo TEF — cancelamento comercial segue regras fiscais |
| cancelamento comercial | Operação local (venda/estoque/recebimento) |
| `TEF_APROVADA_SEM_ESTORNO` | Cobrança ativa; cancelamento simples **bloqueado** |
| `ESTORNO_SOLICITADO` | Pedido sem confirmação — bloqueia; retry financeiro proibido |
| `ESTORNO_CONFIRMADO` | Estorno/cancelamento financeiro confirmado — permite concluir comercial |
| `ESTORNO_RECUSADO_OU_INCONCLUSIVO` | Preserva TEF aprovada; impede falsa baixa |
| `TEF_PENDENTE_OU_DESCONHECIDO` | Timeout/UNKNOWN — exige reconciliação |
| `DIVERGENCIA_VENDA_CANCELADA_TEF_APROVADA` | Venda já cancelada localmente com TEF ainda aprovada |

### 5. Estado atual TEF-14 (sem operação nova nesta sprint)

```text
id=14  venda_id=86  status=aprovado  valor=1  tipo=cartao_debito
nsu=2904  autorizacao=211139  bandeira=Visa  adquirente=Userede  provedor=destaxa
atualizado_em=2026-12-01 17:12:32  (inalterado desde CRT)
classificação TEF-23: TEF_APROVADA_SEM_ESTORNO / financialState=UNCHANGED
evidência de reversão externa Destaxa/Userede: NENHUMA
TEF-13: nao_realizada | pendentes=0
```

### 6. Ponto exato da divergência (venda 86)

**Causa raiz:** gate de cancelamento avaliava só o fiscal. Com NFC-e ausente e pagamento quitado, o cancelamento comercial simples foi aceito **sem** checagem de TEF aprovada / estorno confirmado.

**Sequência:**
1. 17:12:32 — TEF-14 aprovada (CRT Destaxa).
2. 17:19:31 — cancelamento local (`apenas teste de venda`) → venda + recebimento cancelados.
3. TEF-14 permanece `aprovado` — assimetria comercial × financeira.

---

## Bloco B — Proteção implementada

### Regras

- Bloquear cancelamento comercial simples com TEF aprovada sem estorno financeiro confirmado.
- Não converter status TEF `aprovado` → `cancelado` só porque a venda foi cancelada localmente.
- Não marcar recebimento como cancelado como prova de estorno na adquirente.
- Exigir fluxo explícito/auditável de estorno (quando o contrato Destaxa for habilitado).
- Timeout / UNKNOWN / pendente → bloquear retry financeiro e exigir reconciliação.
- Preservar venda, TEF, NSU, autorização, comprovantes e trilha.

### Arquivos

| Arquivo | Papel |
|---------|--------|
| `backend/services/vendas/VendaTefIntegridadeCancelamento.js` | **Novo** — estados, classificação, avaliação, guarda de recebimento |
| `backend/services/vendas/VendaCancelamentoAvaliacaoService.js` | Gate TEF **antes** do fiscal; reporta `divergencia_tef` se venda já cancelada |
| `backend/services/vendas/VendaCancelamentoService.js` | Guarda em `cancelarRecebimentosVenda` |
| `tests/tef/tef-23-integridade-cancelamento-tef-aprovada.test.js` | 7 cenários + checagem de fonte |

**Não alterados nesta sprint:** TEF-14, venda 86, banco oficial, política Destaxa EST (permanece desabilitada).

---

## Testes

Comando: `node tests/tef/tef-23-integridade-cancelamento-tef-aprovada.test.js`  
Também: `node tests/tef/tef-21-reconciliacao-inexistent.test.js` (regressão)

| # | Cenário | Resultado |
|---|---------|-----------|
| — | Contrato Destaxa: estorno comercial desabilitado | **OK** |
| 1 | Venda sem TEF: cancelamento comercial permitido | **OK** |
| 2 | TEF aprovada: cancelamento simples bloqueado | **OK** |
| 3 | Estorno confirmado (TEF cancelada): permite concluir comercial | **OK** |
| 4 | Estorno recusado: preserva TEF aprovada; impede falsa baixa | **OK** |
| 5 | Desconhecido/timeout/pendente: bloqueia retry; exige reconciliação | **OK** |
| 6 | Venda cancelada local + TEF aprovada: divergência sem mudar TEF | **OK** |
| 7 | Regressão TEF-13 INEXISTENT + TEF-14 aprovada | **OK** |
| — | Avaliação fiscal integra bloqueio TEF (fonte) | **OK** |

**TEF-23:** 9 ok, 0 falha(s)  
**TEF-21 regressão:** 8 ok, 0 falha(s)

---

## Fluxo oficial de estorno (disponível vs habilitado)

| Camada | Situação |
|--------|----------|
| Documentação/contrato CDS | Operação `EST` reconhecida |
| Execução comercial no CDS | **Bloqueada** (`estornoComercialHabilitadoNoCds=false`) |
| Pós TEF-23 | Cancelamento comercial **não** substitui EST; exige estorno confirmado antes de baixa local |

Próximo passo (fora desta sprint): homologar payload oficial EST Destaxa e só então habilitar fluxo explícito auditável.

---

## Conclusão

| Dimensão | Avaliação |
|----------|-----------|
| Causa exata divergência venda 86 | Cancelamento comercial sem gate TEF / sem EST |
| Fluxo oficial estorno Destaxa no CDS | Contrato presente; **execução desabilitada** |
| Proteção TEF-23 | **Implementada** (avaliação + recebimentos) |
| Estado financeiro TEF-14 | `aprovado` / UNCHANGED — **sem operação nova** |
| Homologação completa | **Não declarar** |

**Veredito TEF-23:**  
**INTEGRIDADE PÓS-CRT PROTEGIDA NO CÓDIGO · TEF-14 FINANCEIRAMENTE INALTERADA · ESTORNO DESTAXA AINDA NÃO HABILITADO · NÃO DECLARAR HOMOLOGAÇÃO COMPLETA**
