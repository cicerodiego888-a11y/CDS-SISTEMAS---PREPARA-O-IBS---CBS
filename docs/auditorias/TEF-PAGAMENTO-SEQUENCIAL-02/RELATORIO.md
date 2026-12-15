# TEF-PAGAMENTO-SEQUENCIAL-02 — Auditoria Split Tender / pagamento sequencial

**Data:** 2026-12-09  
**Projeto:** CDS Sistemas — ERP + PDV  
**Fase:** auditoria técnica exclusiva (sem implementação)  
**Referência prévia:** `docs/homologacao/tef/TEF-PAGAMENTO-MULTIPLO-AUDIT-01/RELATORIO.md`  
**Decisão PO (UX):** preservar estrutura da tela de formas; remover apenas “Pagamento Misto”; exibir total, valor em aberto e lista dinâmica de operações; repetir modalidade livremente.

---

## 1. Arquitetura atual encontrada

### 1.1 Camadas relevantes

| Camada | Papel atual |
|---|---|
| UI PDV | `#modalPagamentoPDV` + `selecionarPagamentoPDV` → dinheiro / PIX / débito / crédito / misto / prazo |
| Finalização | `executarFinalizacaoVenda` → distribuição F×NF → TEF (se aplicável) → POST venda / confirmar-tef / A–B |
| TEF PDV | `processarPagamentoTEF` → prep TEF-28 → `POST /tef/pagar` → continuidade CRT → idempotência |
| TEF misto (lote) | `processarPagamentosMistosTEF` chama `processarPagamentoTEF` **em série** sobre lista **já fechada** |
| Persistência pré-TEF | `persistirVendaAguardandoTefPdv` → `POST /vendas` com `aguardar_autorizacao_tef` |
| Confirmação | `confirmarVendaComTefPdv` → `POST /vendas/:id/confirmar-tef` → `VendaAguardandoTefService.confirmarPagamentoTef` |
| Homologação CE | `PdvTef28Homologacao.prepararPagamentoHomologacaoTef28` (confirm, vínculo, restore pré-TX, rearme) |
| Adapter | `DestaxaRealAdapter` + ciclo CRT / PIX Destaxa (não redesenhar) |
| PIX MP | `/pix/*` (Mercado Pago) — caminho paralelo ao TEF |
| Fiscal | `decidirFluxoRecebimentosAB` + emissor/`xmlBuilder` + hydrator TEF |

### 1.2 Modelo de dados (já existente)

| Entidade | Capacidade |
|---|---|
| `vendas` | Uma venda; `tef_transacao_id` **único** no header; `status` / `status_pagamento` (`aguardando_*`, `quitada`, …); `mpfc_politica_snapshot` |
| `tef_transacoes` | N linhas; `venda_id`; `valor`; `tipo`; `parcelas`; `nsu`; `autorizacao`; `idempotency_key` UNIQUE |
| `venda_pagamentos` | N linhas por `venda_id`; cada uma pode ter `tef_transacao_id`, NSU, autorização, bandeira, adquirente, comprovantes, `tipo_recebimento` |
| `venda_recebimentos` | Recebimentos A/B (fiscal / não fiscal) com vínculo TEF |

**Conclusão de schema:** a estrutura **já permite** uma venda com várias `tef_transacoes` e várias linhas em `venda_pagamentos`. **Não há evidência de necessidade imediata de migration** para Split Tender básico. O gargalo está na **orquestração PDV** e no **contrato de confirmação** (hoje monoteórico no header).

### 1.3 UX misto legado vs Split Tender desejado

| Aspecto | Misto atual | Split Tender (PO) |
|---|---|---|
| Entrada | Botão “Pagamento Misto” + combo de valores em lote | Formas individuais; sem botão Misto |
| Momento TEF | Após fechar todos os valores | Após cada valor, operação a operação |
| Repetir modalidade | Não (um campo por forma no combo) | Sim (N débitos / N PIX / N créditos) |
| Saldo em aberto | Só no modal misto (pré-TEF) | Contínuo na tela de recebimento |
| Lista de operações | Implícita nos campos | Lista dinâmica com situação |

---

## 2. Fluxo completo do recebimento (hoje)

```
abrirTelaPagamentoBalcao
  → selecionarPagamentoPDV(forma)
       → zera pagamentosMistos
       → dinheiro → modal troco → decisão fiscal / finalização
       → pix → PIX MP automático OU pix_tef → decisão fiscal
       → crédito → PdvCreditoParcelas (1–12) → decisão fiscal
       → débito → decisão fiscal
       → misto → pagamentoMistoModal (lote) → decisão fiscal
       → prazo → cliente prazo

mostrarModalDecisaoFiscal / CPF / NFC-e
  → executarFinalizacaoVenda
       → decidirFluxoRecebimentosAB (A fiscal / B gerencial)
       → se TEF:
            persistirVendaAguardandoTefPdv  (1×)
            se misto: processarPagamentosMistosTEF (loop)
            senão: processarPagamentoTEF(valor A)
            confirmarVendaComTefPdv (1 TEF no body)
            continuarAposRecebimentoATefPdv → B se NF
       → senão: POST /vendas direto / fluxos manuais
```

**Ponto de inserção do Split Tender:** entre a seleção de forma e o avanço “cego” para decisão fiscal com valor total — introduzindo ciclo:

```
forma → [valor desta operação] → [autorizar só este valor] → registrar se confirmado
     → atualizar em aberto → lista → forma … até saldo ≈ 0
     → então decisão fiscal / confirmar-tef agregando N TEFs / A–B
```

A estrutura visual da tela de formas permanece; remove-se só o botão Misto; acrescentam-se total, em aberto e lista (conforme tela aprovada pelo PO — sem redesenho nesta auditoria).

---

## 3. Contratos TEF reutilizáveis

### 3.1 Reutilizar diretamente (orquestrar, não reescrever)

| Contrato | Motivo |
|---|---|
| `processarPagamentoTEF(tipo, valor, parcelas, opcoes)` | Já aceita valor parcial + `venda_id` + `novaOperacao` + parcelas crédito |
| `POST /tef/pagar` | Uma TX por chamada; NSU/autorização/idempotency próprios |
| `__tefPagamentoEmAndamento` | Bloqueia concorrência |
| `TefIdempotencia` | Reusa chave se inconclusivo; `novaOperacao: true` gera chave nova após sucesso/negado |
| `PdvTef28Homologacao.prepararPagamentoHomologacaoTef28` | Confirm + vínculo + restore pré-TX + **rearme** se CONSUMED |
| `DestaxaRealAdapter` / CRT / PIX Destaxa | Motor intacto |
| `PdvTefProcessamentoModal` / continuidade CRT | UX de coleta por operação |
| `PdvCreditoParcelas` | Modal 1–12 **por** operação de crédito |
| `liberarFormaPagamentoTef` | Tentativa falha sem apagar venda aguardando |
| PIX MP `/pix/criar-cobranca` | Pode ser chamado com valor parcial (`iniciarPixAutomaticoPDV(valorPix)`) |

### 3.2 Reutilizar com adaptação leve

| Contrato | Adaptação |
|---|---|
| `processarPagamentosMistosTEF` | Já é loop sequencial; falta falha parcial (hoje `throw` aborta o lote) e UX pré-lista; servir de referência, não de UX final |
| `persistirVendaAguardandoTefPdv` | **Reaproveitável 1×** no início da composição eletrônica; payload atual ok desde que `total`/itens reflitam a venda; não criar uma venda por fatia |
| `confirmarVendaComTefPdv` / `confirmarPagamentoTef` | Hoje: **um** `tef_transacao_id`; grava `venda_pagamentos` com `valor = venda.valor_fiscal` (não a fatia); marca venda `concluida`. Precisa aceitar **lista de pagamentos confirmados** (N TEFs) **ou** gravar fatias antes e só “fechar” ao zerar saldo |
| Header `vendas.tef_transacao_id` | Pode permanecer como “TEF principal / último”; detalhe fiscal em `venda_pagamentos` (emissor já faz JOIN) |
| Snapshot `localStorage` venda aberta | Inclui `pagamentosMistos`; estender para sessão Split (saldo, parcelas confirmadas, `venda_id` aguardando) |

### 3.3 Não reimplementar

Motor Destaxa, Adapter, CRT, NativeHost/DLL, permits TEF-28, provedores PIX, gates/allowlist.

---

## 4. Compatibilidade da persistência

### 4.0 O que já funciona

1. **N `tef_transacoes` por `venda_id`** — schema e authorize já gravam por operação.  
2. **N `venda_pagamentos`** — emissor NFC-e lê múltiplas linhas + hydrator TEF (`emissor.js` JOIN).  
3. **Repetir modalidade** — sem UNIQUE `(venda_id, forma)`; só o UI misto impede.  
4. **Idempotência TEF** — `idempotency_key` UNIQUE por TX.  
5. **Recusa / liberação** — `liberarFormaPagamentoTef` preserva venda; aprovado exige estorno formal.  
6. **Testes offline** — `tef-mixed-payment-03`, recuperação, fiscal gate (sem TX real).

### 4.1 Lacunas de ciclo de vida (críticas para Split)

| Lacuna | Evidência | Impacto |
|---|---|---|
| Confirmar-tef é “tudo ou nada” | `confirmarPagamentoTef` seta `status=concluida`, baixa estoque e emite com **um** TEF | Não pode ser chamado após cada fatia |
| Valor gravado ≠ fatia | INSERT `venda_pagamentos` usa `Number(venda.valor_fiscal)` | Multi-TEF no misto atual pode sub-representar fatias no XML se só o header for usado |
| Misto PDV pós-loop | `confirmarVendaComTefPdv` recebe só o **primeiro** TEF encontrado na lista | Gap conhecido entre loop TEF e confirmação |
| Sessão PDV mid-split | Snapshot não guarda `vendaAguardandoTefId` + fatias TEF confirmadas | Crash mid-composição exige recuperação explícita |
| TEF-28 1 slot/modalidade | Rearme necessário entre 2º débito/PIX/crédito | Já tratado no prep; orquestrador deve chamar prep a cada fatia |

### 4.2 Estratégia recomendada (sem migration na 1ª entrega)

```
1. Persistência única: persistirVendaAguardandoTefPdv no 1º eletrônico
   (venda permanece aguardando_pagamento enquanto saldo > 0)

2. Sessão PDV: lista de operações confirmadas em memória (+ snapshot local)
   cada item: forma, valor, status, tef_transacao_id, nsu, aut, parcelas

3. Por fatia eletrônica:
   prep TEF-28 → processarPagamentoTEF(..., { venda_id, novaOperacao: true após sucesso anterior })
   só push na lista se aprovado

4. Ao saldo ≈ 0 e todas eletrônicas confirmadas:
   confirmar-tef ADAPTADO para body.pagamentos[] (N linhas)
   OU gravar N venda_pagamentos e um fechar-composição
   → então A–B / emissão / estoque (uma vez)
```

`persistirVendaAguardandoTefPdv` **pode ser reaproveitada** sem contrato incompatível, desde que a venda **não** seja concluída até o fim da composição.

---

## 5. Riscos de regressão

| Fluxo | Risco | Mitigação |
|---|---|---|
| Dinheiro / PIX / débito / crédito unitários | Quebrar atalho “valor = total” | Feature flag; caminho unitário = Split com uma operação = total |
| Crédito parcelado | Perder modal 1–12 | Manter `PdvCreditoParcelas` por operação |
| PIX Mercado Pago | Usar total da venda em vez do parcial | Passar `valorPix` explícito |
| PIX TEF | 2º PIX sem rearme | Sempre `prepararPagamentoHomologacaoTef28` |
| Prazo | Entrar no sequencial indevido | Manter ramo `prazo` fora do Split |
| Misto legado | Remoção do botão vs código | Remover UI; manter funções atrás de flag/testes até homologar Split |
| Recuperação TEF / UNKNOWN | Nova cobrança após timeout | Reusar `TefIdempotencia` + `retryAllowed: false` |
| Confirmação / estoque / SEFAZ | Baixa/emissão no meio do Split | Só após composição completa |
| A/B fiscal | Abrir B antes de zerar A | `decidirFluxoRecebimentosAB` só após lista final |

---

## 6. Lacunas identificadas

1. **Ausência de sessão de composição** (saldo + lista + estados) no PDV.  
2. **Sem modal de valor por operação** no fluxo das formas simples (exceto troco / misto lote).  
3. **`selecionarPagamentoPDV` zera `pagamentosMistos` e assume quitação única.**  
4. **`confirmarPagamentoTef` monoteórico** e conclui a venda.  
5. **Falha no misto lote** aborta sem UX de “continuar saldo”.  
6. **Botão Misto** conflita com UX PO (remover).  
7. **Recuperação pós-crash** incompleta para mid-split com TEFs já aprovados.  
8. **Correspondência XML ↔ N fatias** depende de gravar N `venda_pagamentos` corretos na confirmação final.

Regras operacionais (auditoria de comportamento atual × alvo):

| # | Regra | Hoje | Split |
|---|---|---|---|
| 1 | Dinheiro só após confirmação operador | Modal troco / confirmação | Manter |
| 2 | PIX só após confirmação efetiva | MP poll / TEF aprovado | Manter por fatia |
| 3 | Débito/crédito só após autorização | `aprovado` em `processarPagamentoTEF` | Manter |
| 4 | Recusa não reduz saldo | Unitário: cancela/libera; misto: throw | Lista: não push |
| 5 | Timeout sem nova cobrança auto | Idempotência inconclusiva | Manter + UI |
| 6 | Aprovados não apagados por falha posterior | Parcial no misto (throw) | Explícito na sessão |
| 7 | Sem TEF concorrente | `__tefPagamentoEmAndamento` | Manter |
| 8 | Sem reuso permit/NSU | Prep + TX novas | Rearme + nova chave |
| 9 | Repetir modalidade | UI misto não | Sim |
| 10 | Quitação só com saldo 0 + eletrônicos OK | Implícito no total | Gate `podeFinalizar` |

---

## 7. Arquivos e funções envolvidos

### Frontend PDV

| Arquivo | Funções |
|---|---|
| `frontend/pdv/js/pdv.js` | `selecionarPagamentoPDV`, `abrirTelaPagamentoBalcao`, UI Misto, `executarFinalizacaoVenda`, `processarPagamentoTEF`, `processarPagamentosMistosTEF`, `persistirVendaAguardandoTefPdv`, `confirmarVendaComTefPdv`, `cancelarVendaAguardandoTefPdv`, `decidirFluxoRecebimentosAB`, `continuarAposRecebimentoATefPdv`, `iniciarPixAutomaticoPDV`, snapshot venda aberta |
| `frontend/pdv/js/pdvTef28Homologacao.js` | `prepararPagamentoHomologacaoTef28`, `rearmarCobrancaSlotTef28`, restore pré-TX |
| `frontend/pdv/js/pdvTefProcessamentoModal.js` | Modal / SSE |
| Crédito UI | `PdvCreditoParcelas` |
| `frontend/shared/js/tefFluxoPagamento.js` | Resolução TEF / formas |
| `frontend/shared/js/tefIdempotencia.js` | Chaves / inconclusivo / `novaOperacao` |

### Backend

| Arquivo | Funções |
|---|---|
| `backend/rotas/tef.js` | `/tef/pagar`, recuperação, vínculos |
| `backend/services/tef/adapters/DestaxaRealAdapter.js` | Authorize |
| `backend/services/tef/destaxa/*` | CRT, PIX, TEF-28 ledger |
| `backend/services/vendas/VendaAguardandoTefService.js` | `confirmarPagamentoTef`, `liberarFormaPagamentoTef`, cancelar aguardando |
| `backend/services/fiscal/emissor.js` / `xmlBuilder.js` / `tefPagamentoHydrator.js` | N `detPag` |

### Testes existentes (amostra)

| Arquivo | Cobertura útil |
|---|---|
| `tests/tef/tef-mixed-payment-03-continuidade-ab.test.js` | A/B pós-TEF, confirmar único |
| `tests/tef/tef-recovery-01-timeout-modal.test.js` | Timeout / misto call site |
| `tests/tef/tef-fiscal-gate.test.js` | Gate fiscal + misto |
| `tests/vendas/venda-mista-pagamento-integral.test.js` | Split F/NF em `venda_pagamentos` |
| `tests/vendas/sprint-recebimentos-ab.test.js` | Continuidade A+B |
| Testes TEF-28 / 2º PIX (homolog) | Rearme / valor variável |

---

## 8. Matriz de testes proposta (não executada com TX real)

| # | Cenário | Tipo | Esperado |
|---|---|---|---|
| 1 | Uma modalidade = total | Regressão + unit | 1 TEF; quitada; paridade com fluxo atual |
| 2 | Dois débitos consecutivos | Isolado + HML autorizada | 2 CRT; 2 NSU; rearme; saldo 0 |
| 3 | Dois PIX consecutivos | Isolado + HML | 2 PIX; permits distintos |
| 4 | Débito + PIX | Isolado + HML | Ordem preservada |
| 5 | Crédito + débito | Isolado + HML | Modal parcelas + 2 TX |
| 6 | Crédito N× + PIX | Isolado + HML | Parcelas estab. + PIX |
| 7 | Recusa na 2ª | Isolado | 1ª preservada; em aberto = 2ª |
| 8 | Timeout na 2ª | Isolado | Sem nova cobrança auto; mesma idempotency |
| 9 | Cancelar tentativa | Isolado | Lista inalterada |
| 10 | Recuperação venda / crash PDV | Isolado | Venda aguardando + fatias aprovadas recuperáveis |
| 11 | Saldo pendente | Unit | Bloqueia finalizar / confirmar-tef |
| 12 | Saldo zerado | Unit | Libera fechamento |
| 13 | Reimpressão / reconciliação | Isolado | N comprovantes / N linhas |
| 14 | Dinheiro + eletrônico | Isolado | Confirmação dinheiro + TEF |
| 15 | A/B fiscal+NF | Isolado | A com N detPag; B modal NF |
| 16 | Prazo | Regressão | Fora do Split |
| 17 | PIX MP parcial | Isolado | Cobrança no valor da fatia |
| 18 | Unitários (flag off) | Regressão | Caminhos atuais intactos |

**Regra de evidência:** testes automatizados apenas offline/isolados; sem NativeHost, DLL, banco oficial, SEFAZ ou cobrança real nesta fase.

---

## 9. Arquitetura recomendada

### 9.1 Camada orquestradora (nova) — sem substituir TEF

```
PdvPagamentoSequencial (estado)
  - totalVenda, emAberto, operacoes[]
  - adicionarSomenteSeConfirmado(op)
  - podeFinalizar()
  - exportarPagamentos() → contrato de fechar venda

PdvInteracaoRecebimento (UI na tela PO)
  - total + em aberto + lista (forma, valor, situação)
  - ao escolher forma: modal valor (crédito: valor + parcelas 1–12)
  - dinheiro / PIX MP / TEF conforme regras existentes por fatia
  - voltar à escolha até podeFinalizar

Fechamento
  - 1× persistirVendaAguardandoTefPdv (se ainda não)
  - confirmar composição → confirmar-tef multi-pagamentos
  - decidirFluxoRecebimentosAB / emissão / estoque (existente)
```

### 9.2 Princípios

1. Orquestração **antes** do motor TEF.  
2. Uma venda, N TX.  
3. Confirmação fiscal/estoque **uma vez** no fim.  
4. Feature flag (`pagamento_sequencial_pdv` ou similar) — **não alterar nesta auditoria**.  
5. Remover botão Misto da UI; código legado permanece até desligar flag de regressão.  
6. Não alterar MIDP / seleção fiscal de produtos nesta etapa.

### 9.3 Compatibilidade com `decidirFluxoRecebimentosAB`

Após composição: calcular A/B a partir do total fiscal/gerencial da venda (como hoje). Pagamentos da lista alimentam o XML fiscal (só tipo A / fiscal). B continua modal não fiscal existente.

---

## 10. Plano de implementação em sprints pequenas

> **Nenhuma sprint abaixo está autorizada sem aprovação expressa do PO.**

| Sprint | Conteúdo | Aceite resumido |
|---|---|---|
| **SEQ-02-S1 (primeira recomendada)** | Camada de estado + UI (total, em aberto, lista) na tela de formas; modal de valor; remover botão Misto; feature flag; **caminho unitário (1 op = total) delega ao fluxo atual** sem multi-TEF | Ver §11 |
| **SEQ-02-S2** | Wire fatias TEF: `processarPagamentoTEF` + prep TEF-28 + `novaOperacao`; persist 1× aguardando; recusa/timeout sem apagar anteriores | 2 débitos / débito+PIX em HML autorizada |
| **SEQ-02-S3** | Adaptar `confirmarPagamentoTef` (ou endpoint irmão) para N `venda_pagamentos` + quitação só com saldo 0; XML N `detPag` | Conferência NFC-e / DANFE |
| **SEQ-02-S4** | Crédito parcial + modal 1–12; PIX MP parcial; dinheiro na sequência | Matriz §8 itens 5–6, 14, 17 |
| **SEQ-02-S5** | Recuperação crash / reimpressão / reconciliação; desligar misto legado | Matriz 10, 13; regressão unitários |
| **SEQ-02-S6** | Homologação CE completa da matriz + documentação | Aceite PO operacional |

---

## 11. Primeira sprint recomendada — SEQ-02-S1

### Objetivo

Entregar a **casca operacional** do Split Tender alinhada à tela aprovada pelo PO, **sem** alterar Destaxa/CRT/PIX e **sem** multi-confirmação TEF ainda — garantindo paridade dos fluxos unitários.

### Escopo

1. Estado `PdvPagamentoSequencial` (memória + extensão do snapshot local).  
2. UI: total, valor em aberto, lista de operações (vazia no início).  
3. Modal de valor ao escolher Dinheiro / PIX / Débito / Crédito (crédito: manter modal parcelas).  
4. Remover botão “Pagamento Misto” da tela (código legado intacto para testes).  
5. Se operador informar valor = total em uma única forma → **encaminhar ao fluxo atual** (`mostrarModalDecisaoFiscal` / finalização existente).  
6. Se valor < total → registrar intenção na lista **somente após** confirmação daquele meio (dinheiro: confirmação operador; eletrônico: **ainda bloqueado ou stub** até S2 — ou só dinheiro parcial na S1, a critério PO).  
7. Feature flag off = comportamento 100% legado (incluindo Misto se flag de UI legado).  
8. Testes unitários/offline da máquina de estados e saldo; **sem** TX TEF/PIX reais.

### Critérios de aceite (S1)

1. Botão Misto ausente na UI quando flag Split ativa.  
2. Tela exibe total e em aberto corretos após operações confirmadas (dinheiro, se incluído).  
3. Lista mostra forma, valor e situação.  
4. Pagamento unitário (= total) permanece funcional e equivalente ao pré-S1 (regressão).  
5. Prazo inalterado.  
6. Sem migration, sem alteração de gates/permits, sem SEFAZ, sem NativeHost.  
7. Worktree e evidências preservados; implementação só após OK do PO.

### Fora de S1

- Multi-TEF real, adaptação `confirmar-tef`, MIDP, recomposição fiscal avançada, migration.

---

## 12. Critério de conclusão desta auditoria

Demonstrado que o Split Tender pode ser implementado **orquestrando** `processarPagamentoTEF`, TEF-28, `persistirVendaAguardandoTefPdv` e (com adaptação) a confirmação multi-pagamento sobre `venda_pagamentos` / `tef_transacoes` existentes — **sem** reimplementar o motor TEF e **sem** migration obrigatória na primeira entrega — desde que a confirmação fiscal/estoque ocorra **somente** ao zerar o saldo.

**Implementação:** bloqueada até aprovação expressa do Product Owner.

---

## Critério desta entrega (auditoria)

| Item | Status |
|---|---|
| Sem alteração de código / schema / gates / TX / SEFAZ / commit | OK |
| Contratos TEF mapeados (reuso vs adaptação) | OK |
| Persistência avaliada sem presumir migration | OK |
| Riscos de regressão e matriz de testes | OK |
| Arquitetura + plano em sprints | OK |
| Primeira sprint (SEQ-02-S1) + aceite | OK |
| Implementação | **Não iniciada** |
