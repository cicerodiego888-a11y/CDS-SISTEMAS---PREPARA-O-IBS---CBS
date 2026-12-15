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

### 2.1 Arquitetura em três módulos (frontend) + composição (backend)

| Módulo | Arquivo | Papel |
|---|---|---|
| Interação UI | `frontend/pdv/js/interacaoPagamentoMisto.js` | Etapas `forma` ↔ `valor`; `restante`; `podeFinalizar` |
| Sequência | `frontend/pdv/js/pagamentoSequencial.js` | Lista de parcelas; TEF por parcela; aloca vs confirma |
| Decisão | `frontend/pdv/js/decisaoConfirmacaoPagamento.js` | Dinheiro manual vs eletrônico TEF/PIX |
| Composição fiscal (BE) | `backend/services/vendas/PagamentoSequencialComposicaoService.js` | Referência F×NF, recomposição, classificação |
| Preview PDV (BE) | `POST /vendas/composicao-sequencial` (`backend/rotas/vendas.js`) | Valida parcelas / preview documento **sem emitir NFC-e** |
| Dinheiro / troco | `pdv.js` (`mostrarConfirmacaoTroco`, `modalValorDireto`) | Confirmação de troco quando dinheiro > restante |

Entradas UI que usam o **mesmo** motor sequencial:

- escolha direta de forma (dinheiro / PIX / débito / crédito / …);
- botão explícito “Pagamento Misto” (`abrirPagamentoMisto`) — não é um combo de valores em lote como no Sistemas.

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
10. Dinheiro pode disparar recomposição fiscal/gerencial (`/composicao-sequencial`); eletrônico confirma no autorizador.
11. Encaminhamento não fiscal ocorre após composição fechada (referência F×NF do serviço de composição), não no meio da fatia TEF.

### 2.3 Regras explícitas (Pastelaria)

| Regra | Implementação |
|---|---|
| Não registrar eletrônico só “informado” como recebido (TEF on) | `alocaSaldo` / `contaComoRecebido`; pendente não fecha saldo |
| Sem concorrência TEF | flag `emCurso` → `AUTORIZACAO_EM_CURSO` |
| Valor > restante (não dinheiro) | `VALOR_ACIMA_DO_RESTANTE` |
| Dinheiro > restante | aplica até o restante + troco (`mostrarConfirmacaoTroco`) |
| Idempotência por parcela | `pdv-{sessao}-{localId}-{forma}-{valor}` |
| Export para backend | só parcelas que alocam saldo; TEF com `tef_transacao_id` |
| Preview fiscal sem SEFAZ | `POST /vendas/composicao-sequencial` + `avaliarReferenciaRecomposicao` |

Wire PDV: `pdv.js` → `registrarParcelaDireta` chama `processarPagamentoTEF` **por parcela** via callback `autorizarTef`.

**Nota:** ainda existe caminho legado `selecionarPagamentoPDV` para fluxos específicos (ex.: prazo); o recebimento à vista multi-forma passa pelo sequencial.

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
| Misto “combo” | Botão misto = mesmo sequencial | Combo de valores em lote pré-TEF | Substituir ou coexistir |
| Preview F×NF backend | `POST /composicao-sequencial` | `decidirFluxoRecebimentosAB` (pós) | Avaliar portabilidade (PO-8) |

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

| Arquivo | Funções / pontos |
|---|---|
| `frontend/pdv/js/interacaoPagamentoMisto.js` | `criar`, `escolherForma`, `confirmarValor`, `visao`, `podeFinalizar` |
| `frontend/pdv/js/pagamentoSequencial.js` | `adicionar`, `soma`, `exportar`, `emCurso`, classificação TEF / alocação |
| `frontend/pdv/js/decisaoConfirmacaoPagamento.js` | `resolverRegistroParcela` |
| `frontend/pdv/js/pdv.js` | `registrarParcelaDireta`, `abrirPagamentoMisto`, `modalValorDireto`, `desenharPagamentoDireto`, `mostrarConfirmacaoTroco`, `iniciarFechamentoDireto` |
| `backend/services/vendas/PagamentoSequencialComposicaoService.js` | `avaliarReferenciaRecomposicao`, `classificarTipoRecebimento`, F×NF |
| `backend/rotas/vendas.js` | `POST /composicao-sequencial` (preview; não emite NFC-e) |
| `backend/services/vendas/VendaPagamentoService.js` | fechamento / comprovação com composição sequencial |
| `backend/services/vendas/PagamentoRecomposicaoDocumentoService.js` | documento após recomposição |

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
| **B1** | Portar/adaptar camada `Interacao`+`Sequencial` do Pastelaria (sem TEF real nos unitários); decidir se “Misto” vira atalho sequencial | B0 |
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
| PO-8 | Portar preview `/composicao-sequencial` (Pastelaria) para Sistemas, ou reutilizar só `decidirFluxoRecebimentosAB` atual? | Contrato BE / A–B |
| PO-9 | Manter botão “Misto” como atalho para o sequencial (como Pastelaria) ou remover após migração? | UX |
| PO-10 | Base do teto de preservação: % do **dinheiro recebido**, do total da venda, ou da folga fiscal `(max−min)`? | Semântica §13 |
| PO-11 | Introduzir teto % no modo FIXA (hoje ilimitado na faixa), mantendo FLEXIVEL com `mpfc_percentual_dinheiro_fiscal`? | Motor F×NF |
| PO-12 | Escopo config: só instalação (hoje) ou por `empresa_id` na 1ª entrega? | Multiempresa |
| PO-13 | Permissão dedicada `mpfc.editar_politica` ou basta módulo `configuracoes` + admin? | Segurança |
| PO-14 | Evoluir contrato via campo aditivo no snapshot V1 ou criar `PoliticaFiscalComercialV2`? | Congelamento RC8.2.2 |

---

## 13. Configurabilidade da política PRESERVAR DINHEIRO

**Escopo desta seção:** auditoria + proposta. Sem criar tabelas, migrations, alteração de schema ou UI nesta etapa.

**Regra semântica obrigatória:** o percentual configurado é um **limite máximo de preservação** (teto). Não é percentual que a venda deve “consumir” obrigatoriamente.

### 13.1 Estado atual (CDS Sistemas)

| Peça | Situação |
|---|---|
| Liga/desliga | Já existe: `ativar_midp` em `configuracaoService` (default `false`) |
| Leitura oficial | `MPFC.obterPolitica()` → `preservarDinheiro = (mpfc_modo===FIXA && ativar_midp)` |
| Fallback legado | `ativar_midp=false` → `calcularValorFiscalEfetivo` usa efetivo = máximo (algoritmo legado) |
| Percentual hoje | `mpfc_percentual_dinheiro_fiscal` só entra no modo **FLEXIVEL** (quanto do dinheiro **pode entrar no fiscal**). No modo **FIXA + preservar**, o motor **não aplica teto %** — preserva o máximo possível dentro da faixa `[min, max]` |
| UI admin | Centro de Configurações → Motores → checkbox “Ativar MIDP” (`cds-centro-configuracoes.js`). **Sem** campo de percentual de preservação |
| Persistência por venda | Coluna já existente `vendas.mpfc_politica_snapshot` (JSON); pós-venda usa `resolverPoliticaOperacionalDaVenda` (**nunca** a config atual) |
| Multiempresa | Config MIDP/MPFC é de **instalação** (`configuracoes.json` em ProgramData). `empresa_id` existe em vendas/contexto PDV, mas **não** há override por empresa para MIDP hoje |
| Referência 20% | Em Pastelaria, `PERCENTUAL_TOLERANCIA_DINHEIRO_PADRAO = 0.2` é margem de **recomposição/simulação** (candidatos fiscais), conceito distinto do teto de preservação FIXA do Sistemas |

### 13.2 Lacuna a fechar

No FIXA + PRESERVAR DINHEIRO atual, a preservação é “tudo que a faixa fiscal permitir”. Falta um **teto configurável** (referência inicial **20%**) sem percentuais fixos obrigatórios no código de produção, e sem obrigar consumo do percentual em toda venda.

### 13.3 Proposta de chaves (sem migration nesta sprint)

Persistir no mesmo canal já usado pelo MPFC (`configuracaoService` / `configuracoes.json`), lidas **somente** via `MotorPoliticaFiscalComercial.obterPolitica()`:

| Chave | Tipo | Default proposto | Papel |
|---|---|---|---|
| `ativar_midp` | bool | `false` (já existe) | Ativa/desativa a política PRESERVAR DINHEIRO no modo FIXA |
| `mpfc_percentual_max_preservacao_dinheiro` | number 0–100 | `20` (referência inicial; só efetiva se MIDP on) | **Teto máximo** de preservação |
| `mpfc_modo` | `FIXA` \| `FLEXIVEL` | `FIXA` (já existe) | Mantido; FLEXIVEL continua com `mpfc_percentual_dinheiro_fiscal` (semântica própria) |

**Não reutilizar** `mpfc_percentual_dinheiro_fiscal` para o teto FIXA: no FLEXIVEL essa chave significa “% do dinheiro permitido **no fiscal**”, framing inverso ao de preservação.

### 13.4 Semântica do teto (proposta operacional)

Base recomendada (sujeita a PO-10): **dinheiro físico recebido na composição**.

```
preservacao_desejada = max − min(max, valor_nao_dinheiro)   // comportamento atual “máximo possível”
teto = round2(dinheiro_recebido × percentual_max / 100)
preservacao_aplicada = min(preservacao_desejada, teto, max − min_fiscal)
valor_fiscal_efetivo = max − preservacao_aplicada
```

- Se a faixa/eletrônicos só permitem preservar R$ 5 e o teto é R$ 20 → preserva R$ 5 (não força 20%).
- Se poderiam preservar R$ 50 e o teto é 20% de R$ 100 = R$ 20 → preserva no máximo R$ 20.
- Sem dinheiro → preservação 0 (inalterado).
- MIDP off → efetivo = máximo (legado integral).

Arredondamento: `round2` (centavos) já usado no motor; rejeitar NaN/negativo; clamp 0–100 na normalização de config.

### 13.5 Multiempresa e estabelecimento

| Nível | Avaliação |
|---|---|
| Instalação (atual) | **Local arquitetural imediato** — zero schema novo; alinhado a `ativar_midp` |
| Por empresa (`empresa_id`) | Desejável no modelo multiempresa (vendas já carregam `empresa_id`). Exige mapa/override por empresa **sem** inventar tabela nesta sprint — ex.: bloco opcional no JSON `mpfc_por_empresa: { "<id>": { ... } }` **ou** migration futura. Decisão PO-12 |
| Por estabelecimento/unidade/caixa | **Não recomendado na 1ª entrega**: política fiscal comercial é de contribuinte/empresa, não de PDV. Reavaliar só se houver CNPJ/IE distintos por unidade com regras fiscais divergentes |

### 13.6 Permissões

| Aspecto | Proposta |
|---|---|
| Leitura | Operadores/ERP conforme tela de configurações já autenticada |
| Alteração | Exigir módulo `configuracoes` (rota já marca `modulo: 'configuracoes'`). Preferível permissão fina `mpfc.editar_politica` (PO-13) + perfil admin |
| Auditoria de mudança | Log ao salvar (usuário, timestamp, valores anterior/novo) — arquivo/log existente; tabela de histórico = fase posterior |

### 13.7 Persistência, versionamento e imutabilidade das vendas

Já atendido em grande parte:

1. Na criação/fechamento da venda: `prepararSnapshot` / `snapshotParaJson` → `vendas.mpfc_politica_snapshot`.
2. Cancelamento/estorno/reprocessamento: `resolverPoliticaOperacionalDaVenda` lê **só** o snapshot.
3. Proposta: incluir no payload serializado os campos efetivos:
   - `preservarDinheiro`
   - `percentualMaxPreservacaoDinheiro` (novo)
   - `codigoPolitica` / `modo` / `versao`
   - opcionalmente `preservacaoAplicada` / `dinheiroPreservado` já espelhados na auditoria MIDP do fechamento

**Contrato V1 está congelado (RC8.2.2).** Opções (PO-14):

- **A)** Campo aditivo opcional no JSON do snapshot + default `null`/`20` na leitura (compatível com vendas antigas).
- **B)** `PoliticaFiscalComercialV2` explícita (mais limpo; mais escopo).

Vendas antigas sem o novo campo: interpretar como “sem teto %” (comportamento FIXA histórico) **ou** aplicar default 20 só para vendas novas — **não** reescrever snapshots antigos.

### 13.8 Fallback

| `ativar_midp` | Comportamento |
|---|---|
| `false` | Algoritmo legado 100%: `valorFiscalEfetivo = valorFiscalMaximo`; percentual de preservação **ignorado** |
| `true` + FIXA | PRESERVAR DINHEIRO com teto configurável |
| FLEXIVEL | Mantém regra atual com `mpfc_percentual_dinheiro_fiscal` (fora do escopo do teto FIXA, salvo unificação futura pelo PO) |

### 13.9 Validação de limites

| Entrada | Regra |
|---|---|
| Percentual | número finito; clamp `[0, 100]`; default 20 se ausente **na config nova** |
| Não numérico / vazio | rejeitar no save da UI/API ou normalizar para default (definir na implementação; preferir rejeitar no admin) |
| > 100 ou < 0 | clamp na leitura defensiva do motor + erro de validação no save |
| Arredondamento monetário | `round2`; teto em centavos antes de subtrair do fiscal |
| Consistência faixa | efetivo sempre ∈ `[valorFiscalMinimo, valorFiscalMaximo]` |

### 13.10 Melhor local arquitetural

```
[Admin UI] Centro Configurações → MIDP
    → configuracaoService (JSON instalação [+ override empresa futuro])
        → MPFC.obterPolitica()          // único ponto de leitura
            → Politica (V1 aditivo ou V2)
                → distribuidorEstoqueVenda.calcularValorFiscalEfetivo
                → Orquestrador / MIDP (só aloca; não decide %)
                    → snapshot na venda
```

Não colocar o percentual hardcoded no MIDP nem no PDV. MIDP permanece distribuindo sobre o efetivo já calculado.

### 13.11 Proposta de interface administrativa (não implementar)

Estender o card **MIDP — Distribuição de Pagamentos** em `cds-centro-configuracoes.js`:

1. Checkbox existente: **Ativar MIDP** (`#cfgAtivarMidp`).
2. Campo numérico habilitado só com MIDP on: **Percentual máximo de preservação (%)** — default exibido 20; min 0; max 100; step 1 (ou 0,01 se PO quiser fração).
3. Texto de ajuda: *“Limite máximo. A venda só preserva até este teto e apenas se houver dinheiro e folga fiscal; não obriga usar o percentual.”*
4. Estado off: campo desabilitado + hint *“Desativado = algoritmo legado (Valor Fiscal Máximo).”*
5. (Opcional fase 2) Seletor de empresa + herança “usar padrão da instalação”.
6. Salvar via fluxo já usado por `salvarConfiguracoesAvancadas` (incluir a nova chave no payload).
7. Sem tela no PDV operador — configuração só no ERP/admin.

### 13.12 Critérios de aceite futuros (config)

1. MIDP off → parity total com legado (efetivo = máximo), independente do percentual salvo.
2. MIDP on + teto 20% → preservação ≤ teto; pode ser **menor** que o teto.
3. Alterar config depois **não** altera `mpfc_politica_snapshot` de vendas já gravadas.
4. Snapshot da venda nova contém o percentual efetivamente aplicado na política.
5. Save admin rejeita/normaliza fora de 0–100 conforme regra escolhida.
6. Sem migration obrigatória se a chave viver no JSON de configuração + campo aditivo no snapshot TEXT já existente.

### 13.13 Impacto na composição múltipla (§1–§10)

A política PRESERVAR DINHEIRO atua no **fechamento F×NF** (após composição de pagamentos confirmados), não na orquestração TEF fatia a fatia. Composição múltipla e teto de preservação são ortogonais: sequencial monta os meios; MPFC/MIDP aplica o teto no efetivo fiscal.

---

## Critério desta sprint (auditoria)

| Item | Status |
|---|---|
| Sem alteração de código / schema / gates / TX / SEFAZ / commit | OK |
| Fluxos Sistemas e Pastelaria documentados | OK |
| Ponto de inserção da composição identificado | OK |
| Matriz de testes e blocos de implementação | OK |
| Configurabilidade PRESERVAR DINHEIRO auditada e proposta (§13) | OK |
| Implementação | **Bloqueada até aprovação PO** |
