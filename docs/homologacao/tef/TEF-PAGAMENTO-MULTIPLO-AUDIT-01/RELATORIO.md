# TEF-PAGAMENTO-MULTIPLO-AUDIT-01 — Auditoria da composição de pagamentos no PDV

**Data:** 2026-12-09  
**Tipo:** auditoria exclusiva (sem implementação, sem TX TEF/PIX, sem SEFAZ, sem migration, sem commit)  
**Referência funcional:** `E:\PROJETOS CDS\CDS-PASTELARIA`  
**Alvo:** `E:\PROJETOS CDS\CDS-SISTEMAS-OFICIAL-IBS E CBS - TEF`

---

## 1. Fluxo atual do CDS Sistemas

### 1.1 Tela de formas de pagamento

| Elemento | Local |
|---|---|
| Modal balcão | `frontend/pdv/js/pdv.js` → `abrirTelaPagamentoBalcao` / `#modalPagamentoPDV` |
| Botões | dinheiro, PIX, débito, crédito, misto, prazo (`selecionarPagamentoPDV`) |
| Crédito | Modal de parcelas 1–12 (`PdvCreditoParcelas` / TEF-CREDITO-UI-01) **antes** da decisão fiscal |
| Misto | Modal `#tipoPagamentoMisto` com **todos os valores digitados de uma vez** e confirmação única |

### 1.2 Comportamento por seleção

```
selecionarPagamentoPDV(forma)
  → zera pagamentosMistos
  → dinheiro: modal troco
  → pix: Pix automático (/pix/*) OU pix_tef + decisão fiscal
  → crédito: modal parcelas → decisão fiscal
  → débito/outros: decisão fiscal
  → misto: preenche pagamentosMistos completo → decisão fiscal
```

Após CPF/NFC-e (ou sem CPF): `executarFinalizacaoVenda` → eventualmente:

1. `persistirVendaAguardandoTefPdv` (uma venda)
2. **Uma** chamada TEF do valor total **ou** `processarPagamentosMistosTEF` em loop sequencial sobre a lista **já composta**
3. `confirmar-tef` / emissão / fluxo A–B não fiscal

### 1.3 Pagamento misto hoje

- UI: operador escolhe um **combo** (ex.: dinheiro+PIX, débito+crédito) e informa **todos** os valores no mesmo modal.
- Não há ciclo “forma → valor → TEF → saldo → outra forma”.
- `processarPagamentosMistosTEF` (`pdv.js`) percorre a lista e chama `processarPagamentoTEF` por item **só depois** da composição fechada.
- Repetir a mesma forma (dois débitos, dois PIX) **não** é suportado pelo UI misto atual (um campo por forma no combo).

### 1.4 Integração TEF / PIX / TEF-28

| Camada | Função |
|---|---|
| PDV | `processarPagamentoTEF` → `POST /tef/pagar` |
| Homologação | `PdvTef28Homologacao.prepararPagamentoHomologacaoTef28` (confirm + vínculo + rearme) |
| Adapter | `DestaxaRealAdapter.autorizarPagamento` (consumir permit → ciclo CRT/PIX) |
| Ledger TEF-28 | **Um slot por modalidade** (`TEF27-DEBITO`, `TEF27-CREDITO`, `TEF27-PIX`) |

Consequência: dois PIX (ou dois débitos) em sequência **exigem rearme** do mesmo slot após quitação (`rearmarCobrancaSlotAposQuitacaoTef28` + novo vínculo). Já há correções recentes para 2º PIX (valor variável + restore pré-TX), mas o **PDV ainda não orquestra** “parcela a parcela com saldo”.

### 1.5 Fluxo A/B fiscal × gerencial

- `decidirFluxoRecebimentosAB`: A = fiscal (TEF/NFC-e); B = não fiscal.
- Após TEF A, `continuarAposRecebimentoATefPdv` / `iniciarFluxoPosVendaComNaoFiscal` abre B se houver saldo gerencial.
- XML NFC-e usa apenas pagamentos fiscais montados pelo emissor/`xmlBuilder`.

### 1.6 Onde a composição múltipla sequencial deveria entrar

**Ponto de inserção (recomendado):** entre a tela de formas (`#modalPagamentoPDV` / `selecionarPagamentoPDV`) e `mostrarModalDecisaoFiscal` / `executarFinalizacaoVenda`.

Camada pretendida:

```
[UI forma] → [modal valor desta operação] → [TEF/PIX existente só deste valor]
         → [registrar parcela confirmada] → [atualizar restante]
         → [voltar à UI forma] … até restante = 0
         → [então] decisão fiscal / confirmar-tef / A–B / estoque (fluxo atual)
```

Não substituir `processarPagamentoTEF`, Destaxa, CRT nem TEF-28 — apenas **orquestrar** chamadas repetidas com valores parciais.

---

## 2. Fluxo identificado no CDS Pastelaria

**Projeto:** `E:\PROJETOS CDS\CDS-PASTELARIA`

### 2.1 Arquitetura em três módulos

| Módulo | Arquivo | Papel |
|---|---|---|
| Interação UI | `frontend/pdv/js/interacaoPagamentoMisto.js` | Etapas `forma` ↔ `valor`; `restante`; `podeFinalizar` |
| Sequência | `frontend/pdv/js/pagamentoSequencial.js` | Lista de parcelas; TEF por parcela; aloca vs confirma |
| Decisão | `frontend/pdv/js/decisaoConfirmacaoPagamento.js` | Dinheiro manual vs eletrônico TEF/PIX |

### 2.2 Sequência operacional (igual ao desejado)

1. Modal pagamento aberto → escolha da **forma** (atalhos 1–6).
2. `escolherForma` → etapa `valor` → `#modalValorDireto`.
3. Operador digita valor → `confirmarValor` → `PagamentoSequencial.adicionar`.
4. Se eletrônico + TEF: `autorizarTef(forma, valor, idempotency_key)` **antes** de registrar como recebido.
5. Aprovado → parcela `status_autorizacao=aprovada` com NSU/autorização próprios.
6. Recusa/timeout/erro → **não** entra no saldo recebido; saldo preserva parcelas anteriores.
7. Volta à etapa `forma` com `restante = total − soma(alocadas)`.
8. Pode repetir a **mesma** forma.
9. `podeFinalizar` quando `restante ≤ 0,009` → fechamento (`iniciarFechamentoDireto`).
10. Dinheiro pode disparar recomposição fiscal/gerencial; eletrônico confirma no autorizador.

### 2.3 Regras explícitas (Pastelaria)

| Regra | Implementação |
|---|---|
| Não registrar eletrônico só “informado” como recebido (TEF on) | `alocaSaldo` / `contaComoRecebido`; pendente não fecha saldo |
| Sem concorrência TEF | flag `emCurso` → `AUTORIZACAO_EM_CURSO` |
| Valor > restante (não dinheiro) | `VALOR_ACIMA_DO_RESTANTE` |
| Dinheiro > restante | aplica até o restante + troco |
| Idempotência por parcela | `pdv-{sessao}-{localId}-{forma}-{valor}` |
| Export para backend | só parcelas que alocam saldo; TEF com `tef_transacao_id` |

Wire PDV: `pdv.js` → `registrarParcelaDireta` chama `processarPagamentoTEF` **por parcela** via callback `autorizarTef`.

---

## 3. Comparação funcional e arquitetural

| Aspecto | Pastelaria | Sistemas (hoje) | Gap |
|---|---|---|---|
| Ordem UX | forma → valor → autorizar → saldo | forma → (tudo) → fiscal → TEF total/lista | Falta ciclo valor parcial |
| Modal de valor por operação | Sim (`modalValorDireto`) | Não (exceto troco / misto em lote) | Novo/adaptar |
| Repetir mesma forma | Sim | Não no misto UI | Necessário |
| TEF por fatia | Sim, callback por parcela | Sim em misto **após** lista fechada; simples = valor total | Orquestração |
| Saldo restante na UI | Contínuo | Só no modal misto (falta pré-TEF) | Necessário |
| Permit TEF-28 | N/A (outro contrato) | 1 slot/modalidade + rearme | Obrigatório no 2º PIX/débito |
| Crédito 1–12× | Contexto próprio | Modal UI-01 preservado | Manter + valor parcial |
| A/B fiscal | Recomposição própria | `decidirFluxoRecebimentosAB` | Preservar pós-composição |
| Misto “combo” | Substituído por sequencial | Ainda é o caminho misto | Substituir ou coexistir |

---

## 4. Causa das limitações atuais (Sistemas)

1. **`selecionarPagamentoPDV` assume pagamento único** (ou abre misto em lote) e segue direto à decisão fiscal.
2. **Não existe estado de sessão de composição** (lista de parcelas confirmadas + restante) no PDV Sistemas.
3. **Misto UI** modela combinações fixas de campos, não sequência livre.
4. **TEF-28** foi desenhado para três slots one-shot por sessão; múltiplas cobranças da **mesma** modalidade dependem de rearme — já parcialmente tratado, mas sem UX de composição.
5. **Persistência** amarra “uma venda aguardando TEF” e depois confirma; multi-TEF exige várias `tef_transacoes` ligadas à mesma venda (já possível em misto sequencial backend, mas UI não expõe o ciclo).

---

## 5. Arquivos e funções envolvidos

### CDS Sistemas

| Arquivo | Funções / pontos |
|---|---|
| `frontend/pdv/js/pdv.js` | `selecionarPagamentoPDV`, modal misto, `executarFinalizacaoVenda`, `processarPagamentoTEF`, `processarPagamentosMistosTEF`, `decidirFluxoRecebimentosAB`, `persistirVendaAguardandoTefPdv`, `confirmarVendaComTefPdv` |
| `frontend/pdv/js/pdvTef28Homologacao.js` | prep/confirm/rearme/vínculo por operação |
| `frontend/pdv/js/pdvTefProcessamentoModal.js` | modal progresso / SSE |
| `frontend/shared/js/tefFluxoPagamento.js` | regras forma → TEF |
| Crédito UI | `PdvCreditoParcelas` (TEF-CREDITO-UI-01) |
| `backend/.../DestaxaRealAdapter.js` | autorizar / consumir permit / ciclo |
| `backend/.../destaxaHomologacaoTef28Ativacao.js` | slots, rearme, restore pré-TX |
| `backend/services/vendas/*` | aguardando TEF, confirmar-tef, venda_pagamentos |
| `backend/services/fiscal/xmlBuilder.js` | grupo `pag` / card |

### CDS Pastelaria (referência)

| Arquivo | Funções |
|---|---|
| `interacaoPagamentoMisto.js` | `criar`, `escolherForma`, `confirmarValor`, `visao` |
| `pagamentoSequencial.js` | `adicionar`, `soma`, `exportar`, `emCurso`, classificação TEF |
| `decisaoConfirmacaoPagamento.js` | `resolverRegistroParcela` |
| `pdv.js` | `registrarParcelaDireta`, `modalValorDireto`, `desenharPagamentoDireto` |

---

## 6. Pontos de integração com o TEF

Para cada fatia eletrônica (exemplo R$ 100 = 20 débito + 50 PIX + 30 débito):

| Passo | Ação | Contrato existente |
|---|---|---|
| 1 | Persistência mínima da venda (ou venda já aguardando) | `POST /vendas` aguardando TEF — **avaliar** se uma vez no início ou por fatia |
| 2 | Prep TEF-28 (confirm operador + vínculo + rearme se CONSUMED) | `prepararPagamentoHomologacaoTef28` |
| 3 | `POST /tef/pagar` com **valor da fatia**, `parcelas` (crédito), flags TEF-28 | `processarPagamentoTEF` |
| 4 | Aguardar aprovação; gravar `tef_transacao_id` / NSU / cAut na parcela | retorno TEF |
| 5 | Não avançar restante se recusa/timeout/inconclusivo | espelhar Pastelaria |
| 6 | Ao zerar saldo fiscal → `confirmar-tef` / emissão / B | fluxo atual |

**Proibição:** reutilizar permit, NSU ou resposta de fatia anterior; concorrência (`__tefPagamentoEmAndamento` / `emCurso`).

---

## 7. Riscos e medidas de proteção

| Risco | Proteção |
|---|---|
| Registrar fatia sem TEF aprovado | Só push na lista após `aprovado` + `transacao_id` |
| Timeout ≠ “não cobrou” | Manter inconclusivo; sem nova cobrança automática; mesma idempotency |
| 2º PIX/débito sem rearme | Chamar rearme TEF-28 antes do prep; testes de 2× mesma modalidade |
| Permit consumido pré-TX travando slot | Restore pré-TX já existente; manter |
| Dupla finalização / estoque | Só emitir/baixar estoque após composição completa + regras A/B atuais |
| XML com pagamentos gerenciais | Continuar filtrando `tipo_recebimento` / fiscal no builder |
| Misto legado vs sequencial | Feature flag / coexistência; não quebrar combos atuais sem PO |
| Crédito parcial + modal 1–12 | Modal de valor **e** parcelas por operação de crédito |

---

## 8. Persistência — necessidade real

| Necessidade | Avaliação |
|---|---|
| Nova tabela obrigatória? | **Provavelmente não** na 1ª entrega: `venda_pagamentos` + `tef_transacoes` já suportam N linhas por venda |
| Estado de composição no frontend | **Sim** (sessão em memória / snapshot, como Pastelaria `parcelas[]`) |
| Colunas extras | Opcional depois: `local_id`, `sessao_pagamento`, `chave_parcela` para reconciliação — **só com migration autorizada** |
| Reimpressão / DANFE | Já agrega pagamentos; validar N TEFs + parcelamento crédito |
| Ledger TEF-28 | Sem schema novo; usa rearme + histórico de cobranças |

**Conclusão:** implementação inicial pode ser **só orquestração PDV + contratos já existentes**, sem migration. Persistência adicional fica como melhoria de auditoria (decisão PO).

---

## 9. Matriz de testes (planejada — não executada nesta sprint)

| # | Cenário | Esperado |
|---|---|---|
| 1 | Uma forma (débito = total) | 1 TEF; finaliza |
| 2 | Dois débitos sequenciais | 2 CRT; 2 NSU; rearme entre eles |
| 3 | Dois PIX valores diferentes | 2 PIX; permits distintos; valores corretos no XML |
| 4 | Débito + PIX | Ordem preservada; ambos confirmados |
| 5 | Crédito 1× + débito | Modal parcelas + valor parcial |
| 6 | Crédito N× estab. + PIX | CRT parcelado + PIX |
| 7 | Débito + PIX + crédito | Três operações; saldo 0 |
| 8 | Dinheiro + eletrônico | Troco/dinheiro + TEF; A/B se houver |
| 9 | Fiscal + não fiscal | A TEF; B modal não fiscal |
| 10 | Recusa da 2ª operação | 1ª preservada; restante = valor da 2ª |
| 11 | Timeout / inconclusivo | Sem nova cobrança auto; recuperação documentada |
| 12 | Cancelar tentativa | Fatia não entra; saldo inalterado |
| 13 | Reimpressão / recuperar venda | Todos pagamentos/TEFs visíveis |
| 14 | Saldo zerado | Fecha / emite conforme regras |
| 15 | Saldo pendente | Bloqueia finalização |

---

## 10. Proposta de implementação (blocos pequenos — pós-aprovação PO)

> **Não implementar agora.** Ordem sugerida após aceite do PO:

| Bloco | Conteúdo | Dependência |
|---|---|---|
| **B0** | Decisões PO (seção 12) | — |
| **B1** | Portar/adaptar camada `Interacao`+`Sequencial` (sem TEF real nos unitários) | B0 |
| **B2** | Modal valor parcial + UI saldo restante no PDV Sistemas | B1 |
| **B3** | Ligar `autorizarTef` → `processarPagamentoTEF` existente; `__tefPagamentoEmAndamento` | B2 |
| **B4** | Crédito: valor parcial + modal 1–12 por operação | B3 |
| **B5** | Integração TEF-28 rearme/restore no ciclo multi | B3 |
| **B6** | Fechamento: só após `podeFinalizar` → decidir fiscal / confirmar-tef / A–B | B3–B5 |
| **B7** | Regressão misto legado + matriz §9 | B6 |
| **B8** | (Opcional) persistir metadados de parcela / migration | PO |

Princípio: **composição antes do motor TEF**; não reescrever Destaxa/CRT/PIX.

---

## 11. Critérios objetivos de aceite (para sprints futuras)

1. Operador consegue o fluxo exemplo R$ 100 = 20 débito + 50 PIX + 30 débito com **três** operações TEF/PIX independentes.
2. Cada operação tem valor, permit (TEF-28), NSU e cAut próprios.
3. Recusa/timeout da N-ésima **não apaga** as anteriores confirmadas.
4. Finalização bloqueada com saldo > 0; permitida com saldo ≈ 0.
5. Crédito parcial preserva modal 1–12 e parcelamento estabelecimento.
6. Fluxo A/B e XML fiscal inalterados em regras (só N `detPag`).
7. Sem TX concorrente; sem reuso de permit/NSU.
8. Testes da matriz §9 verdes em ambiente de homologação autorizada.
9. Sem migration obrigatória na 1ª entrega (salvo PO autorizar B8).

---

## 12. Pendências e decisões do Product Owner

| ID | Decisão | Impacto |
|---|---|---|
| PO-1 | Substituir o misto “combo” pelo sequencial Pastelaria, ou manter os dois? | Escopo UI |
| PO-2 | Persistência da venda: uma vez no 1º eletrônico ou só ao fechar composição? | Idempotência / aguardando TEF |
| PO-3 | Dinheiro parcial no meio da sequência (com troco) antes de zerar eletrônico? | UX + A/B |
| PO-4 | Homologação TEF-28: N cobranças mesma modalidade na mesma sessão (rearme ilimitado)? | Operação CE |
| PO-5 | Migration para `local_id` / `sessao_pagamento` na 1ª entrega? | Persistência |
| PO-6 | Feature flag / rollout só homologação? | Risco produção |
| PO-7 | PIX automático Mercado Pago no meio da sequência vs só Destaxa PIX TEF? | Integração |

---

## Critério desta sprint (auditoria)

| Item | Status |
|---|---|
| Sem alteração de código / schema / gates / TX / SEFAZ / commit | OK |
| Fluxos Sistemas e Pastelaria documentados | OK |
| Ponto de inserção da composição identificado | OK |
| Matriz de testes e blocos de implementação | OK |
| Implementação | **Bloqueada até aprovação PO** |
