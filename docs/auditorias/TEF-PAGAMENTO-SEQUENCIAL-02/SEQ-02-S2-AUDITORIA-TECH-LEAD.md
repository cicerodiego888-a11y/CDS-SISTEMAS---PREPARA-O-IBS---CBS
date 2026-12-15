# SEQ-02-S2 — AUDITORIA TÉCNICA PÓS-IMPLEMENTAÇÃO

**Responsável:** Cursor  
**Data:** 2026-12-10  
**Tipo:** auditoria de evidências (sem implementação, sem S3)  
**Referências:** `SEQ-02-S2-RELATORIO.md`, código listado na seção 2  
**STATUS FINAL: AGUARDAR DECISÃO DO TECH LEAD. S3 NÃO AUTORIZADA.**

---

## 0. Escopo e restrições observadas

| Restrição | Cumprimento nesta auditoria |
|---|---|
| Não iniciar S3 | Cumprido |
| Não alterar DB/schema/migrations/gates/permits/allowlist/CRT/Destaxa/NativeHost/DLL/motor fiscal | Cumprido (somente leitura + testes unitários) |
| Não executar TX reais / SEFAZ | Cumprido |
| Não commit / push / reset / descarte | Cumprido |
| Preservar worktree | Cumprido |
| Não corrigir silenciosamente achados | Cumprido — inconsistências registradas abaixo |

**Regressão executada nesta auditoria:**

```
node --test tests/pdv/seq-02-s1-pagamento-sequencial.test.js tests/pdv/seq-02-s2-pagamento-eletronico-parcial.test.js
→ 41 pass / 0 fail (2026-12-10)
```

---

## 1. Inventário inspecionado

| Arquivo | Papel na S2 |
|---|---|
| `frontend/pdv/js/pdvPagamentoSequencial.js` | Máquina de estados; `AUTORIZAR_ELETRONICO`; `vendaId`; `registrarEletronicoAprovado` / recusa / inconclusivo; `podeFinalizar` |
| `frontend/pdv/js/pdvPagamentoSequencialEletronico.js` | Orquestração: `garantirVendaAguardando` + `executarParcial` |
| `frontend/pdv/js/pdv.js` | Handoff UI → orquestrador; `processarPagamentoTEF`; `persistirVendaAguardandoTefPdv`; TEF-28 prep; `confirmarVendaComTefPdv` (legado); bloqueio de finalização multi |
| `frontend/pdv/index.html` | Inclusão de `pdvPagamentoSequencialEletronico.js` |
| `frontend/pdv/js/pdvRecebimentoSequencialUi.js` | Botões de forma (incl. PIX sem aviso MP) |
| `tests/pdv/seq-02-s1-pagamento-sequencial.test.js` | Contratos S1 + expectativa eletrônica alinhada a S2 |
| `tests/pdv/seq-02-s2-pagamento-eletronico-parcial.test.js` | 16 casos isolados S2 + regressão S1 |

**Caminhos de produção rastreados (chamados pelos arquivos acima):**

- `processarPagamentoTEF` (`pdv.js` ~2065+) — prep TEF-28, `TefIdempotencia.obterOuCriarChave`, NativeHost/Destaxa (não exercitados nesta auditoria)
- `persistirVendaAguardandoTefPdv` — persistência única via `garantirVendaAguardando`
- `confirmarVendaComTefPdv` — apenas fluxos legado misto/unitário (~8614, ~8695); **ausente** do caminho sequencial S2
- Recuperação inconclusiva — suporte no orquestrador (`pedido.idempotency_key`); ver item C

---

## 2. Verificação A — Persistência e identidade

### A.1 Persistência única por composição

| Campo | Evidência |
|---|---|
| **Arquivo / função** | `pdvPagamentoSequencialEletronico.js` → `garantirVendaAguardando`; sessão → `definirVendaId` |
| **Trecho** | Se `obterVendaId()` já existe → retorna sem chamar `persistirVendaAguardandoTef` (`persistiuAgora: false`). Contador `persistenciasVenda` incrementa só na primeira vinculação (`pdvPagamentoSequencial.js` `definirVendaId`, linhas ~108–126). |
| **Fluxo** | 1ª fatia eletrônica → persist → `definirVendaId` → N-ésima fatia → reutiliza `vendaId`. |
| **Teste** | S2 #1, #9, #10 (`persistCalls.length === 1`, mesma `venda_id`). |
| **Resultado** | **APROVADO** (evidência unitária com deps injetadas). |
| **Limitações** | Persistência real de `persistirVendaAguardandoTefPdv` não foi exercitada contra API/DB nesta auditoria. Payload sequencial usa `pagamentos: []` (`montarPayloadVendaAguardandoTefSequencialPdv`) — venda fica `aguardando` sem linhas de pagamento até S3. |

### A.2 Reutilização da mesma `venda_id`

| Campo | Evidência |
|---|---|
| **Arquivo / função** | `executarParcial` passa `opcoesTef.venda_id = garantia.vendaId`; `pdv.js` `executarEletronicoParcialSequencialPdv` propaga `resultado.vendaId` → `window.__pdvVendaAguardandoTefId`. |
| **Teste** | S2 #1, #2, #9. |
| **Resultado** | **APROVADO** (wiring + testes). |
| **Limitações** | Sem TX real; identidade comprovada no contrato das opções passadas ao mock/`processarPagamentoTEF`. |

### A.3 Ausência de segunda venda após 1ª aprovação

| Campo | Evidência |
|---|---|
| **Fluxo** | Após `registrarEletronicoAprovado`, `vendaId` permanece na sessão; próxima `garantirVendaAguardando` não persiste de novo. `definirVendaId` rejeita ID divergente (`VENDA_ID_DIVERGENTE`). |
| **Teste** | S2 #1 (dois débitos), #5 (preserva 1ª após falha 2ª), #10. |
| **Resultado** | **APROVADO**. |

### A.4 Ausência de duplicidade em recusa / timeout / recuperação

| Campo | Evidência |
|---|---|
| **Fluxo** | Persistência ocorre **antes** de `processarPagamentoTEF`. Recusa/inconclusivo/exceção não disparam nova persistência; saldo confirmado não é reduzido (`registrarRecusa` / `registrarInconclusivo`). |
| **Teste** | S2 #3, #4, #13 (recusa); #4/#7 (timeout/inconclusivo). |
| **Resultado** | **APROVADO** para “não duplicar persistência / não apagar confirmados”. |
| **Pendência** | Primeira tentativa eletrônica que falha **já** deixou venda `aguardando` no backend (comportamento intencional do legado TEF). Recuperação UI da mesma chave: ver C.3. |

---

## 3. Verificação B — Integridade das operações

### B.1 Campos preservados por operação aprovada

| Campo | Evidência |
|---|---|
| **Arquivo / função** | `executarParcial` monta `metaBase` a partir do retorno TEF; `registrarEletronicoAprovado` grava `valor`, `nsu`, `autorizacao`, `tef_transacao_id`, `idempotency_key`, vínculo implícito via `sessao.vendaId`. |
| **Trecho** | `pdvPagamentoSequencialEletronico.js` ~147–174; `pdvPagamentoSequencial.js` ~328–373; `exportarPagamentosConfirmados` ~431–444. |
| **Teste** | S2 #3/#5 (campos na operação após mock aprovado); não há assert de persistência desses campos no backend. |
| **Resultado** | **APROVADO** para preservação **na sessão de composição** e passagem a partir do retorno de `processarPagamentoTEF`. |
| **Limitações** | **PENDENTE DE EVIDÊNCIA** operacional: valores reais de NSU/autorização/transação Destaxa não foram observados. Testes usam mocks; o caminho de produção é o mesmo wiring (`processarPagamentoTEF` real injetado em `pdv.js` ~10018). |

### B.2 Vínculo com a venda

| Campo | Evidência |
|---|---|
| **Fluxo** | Toda chamada TEF da composição leva `venda_id` da sessão; operações confirmadas ficam na sessão ligada a esse ID. |
| **Resultado** | **APROVADO** (contrato + testes). Persistência multi-pagamento no servidor = S3 (**FORA DO ESCOPO** desta sprint). |

---

## 4. Verificação C — Idempotência e timeout

### C.1 Operação aprovada → nova operação → nova chave (`novaOperacao`)

| Campo | Evidência |
|---|---|
| **Arquivo / função** | `informarValor` define `novaOperacao: temEletronicoConfirmado() \|\| totalConfirmado() > 0`; `executarEletronicoParcialSequencialPdv` passa ao orquestrador; `processarPagamentoTEF` → `TefIdempotencia.obterOuCriarChave({ novaOperacao })`. |
| **Teste** | S2 #6. |
| **Resultado** | **APROVADO** (flag `novaOperacao` propagada). Geração efetiva de chave distinta depende de `TefIdempotencia` (módulo existente, não reescrito na S2) — **PENDENTE DE EVIDÊNCIA** live. |

### C.2 Timeout inconclusivo → preservação da chave → sem cobrança automática

| Campo | Evidência |
|---|---|
| **Arquivo / função** | `classificarRetornoTef` (timeout / UNKNOWN / pendente); `registrarInconclusivo` guarda `idempotency_key`; orquestrador **não** reencadeia TEF sozinho. UI notifica (`pdv.js` ~10052–10058). |
| **Teste** | S2 #4, #7. |
| **Resultado** | **APROVADO** para classificação, registro e ausência de retry automático no orquestrador. |

### C.3 Recuperação com a mesma chave (produção vs teste)

| Campo | Evidência |
|---|---|
| **Orquestrador** | Se `pedido.idempotency_key` presente → força essa chave e `novaOperacao: false` (`executarParcial` ~120–124). |
| **Teste S2 #7** | Passa `idempotency_key` **explicitamente** no segundo `executarParcial` — contrato do orquestrador OK. |
| **UI produção** | `executarEletronicoParcialSequencialPdv` **não** relê a última operação inconclusiva nem passa `idempotency_key` (~10012–10017). Só envia `forma`, `valor`, `parcelas`, `novaOperacao`. Após inconclusivo sem confirmados, `novaOperacao` tende a `false`; reuso depende de fingerprint interno de `TefIdempotencia`, não do registro da sessão. |
| **Resultado** | Orquestrador: **APROVADO**. Ligação UI→recuperação explícita da chave da sessão: **PENDENTE DE EVIDÊNCIA** / gap de wiring (não corrigido nesta auditoria). |
| **Risco** | Operador pode iniciar nova tentativa “manual” sem a chave registrada; comportamento real depende de `TefIdempotencia` + fingerprint (valor/tipo/`venda_id`). |

---

## 5. Verificação D — TEF-28

| Tipo de evidência | O que existe | Classificação |
|---|---|---|
| **Contrato / fonte** | S2 #8: `pdv.js` contém `prepararPagamentoHomologacaoTef28` + `processarPagamentoTEF` + `novaOperacao`; `pdvTef28Homologacao.js` contém `rearmarCobrancaSlotTef28`. Orquestrador S2 **não** reimplementa prep — chama `processarPagamentoTEF`, que já executa prep TEF-28 (~2069–2094). | **APROVADO** (integração por reuso do caminho existente) |
| **Teste de integração** | Nenhum teste sobe Hom28 / slot / rearme com deps reais. | **PENDENTE DE EVIDÊNCIA** |
| **Validação operacional real** | Não executada (restrição da auditoria). | **FORA DO ESCOPO** — **não declarar homologação real** |

**Achado:** o relatório S2 rotula o item 8 como “PASS (contrato)”; esta auditoria confirma que **não** há prova de rearme efetivo em runtime. Adequado para S2 de orquestração; insuficiente para fechar TEF-28 multi-parcial em HML.

---

## 6. Verificação E — Finalização

### E.1 Pontos de entrada pesquisados

| Entrada | Onde | Uso pelo caminho S2 sequencial |
|---|---|---|
| `confirmarVendaComTefPdv` | `pdv.js` ~1528; callers ~8614 (misto legado), ~8695 (unitário A) | **Não chamado** por `executarEletronicoParcialSequencialPdv` / orquestrador / máquina sequencial |
| `confirmarPagamentoTef` (API) | Via `confirmarVendaComTefPdv` → `POST .../confirmar-tef` | Idem — fora do caminho S2 multi |
| Conclusão / estoque / fiscal | `finalizarComposicaoSequencialDinheiroPdv` → `mostrarModalDecisaoFiscal` **somente** se `podeFinalizar()` e **sem** eletrônico | Bloqueado se `temEletronicoConfirmado()` |
| Baixa de estoque / emissão | Fluxos pós-`confirmar-tef` / decisão fiscal legado | Não alcançados pela composição com eletrônico na S2 |

### E.2 Saldo zero com eletrônico

| Campo | Evidência |
|---|---|
| **Arquivo / função** | `podeFinalizar()` retorna `false` se `temEletronicoConfirmado()`; `aguardandoConfirmacaoMultiTef()`; UI notifica S3 (~10037–10044, ~10077–10085). |
| **Teste** | S2 #11; regressão “dinheiro parcial + eletrônico: podeFinalizar false até S3”. |
| **Resultado** | **APROVADO** — composição com eletrônico **não** finaliza pela S2 mesmo com saldo zero. |
| **Limitações** | Venda pode permanecer `aguardando_pagamento` no backend com TEFs aprovados não confirmados (estado esperado até S3). Risco residual se operador abandonar a UI sequencial e usar outro fluxo legado sobre `__pdvVendaAguardandoTefId` — **PENDENTE DE EVIDÊNCIA** de hardening cross-fluxo (não escopo S2 explícito). |

---

## 7. Verificação F — Interface e PIX Mercado Pago

| Campo | Evidência |
|---|---|
| **Arquivo / função** | UI: `pdvRecebimentoSequencialUi.js` botão “PIX” sem badge/aviso (~97–101). Orquestrador: `normalizarFormaTef('pix')` → `pix_tef`. Legado unitário: `selecionarPagamentoPDV` ainda decide MP via `pixAutomaticoHabilitado()` (~10132+). |
| **Fluxo sequencial** | Operador escolhe PIX parcial → sempre caminho TEF Destaxa (`pix_tef`), **sem** checagem MP e **sem** mensagem “PIX Mercado Pago parcial indisponível”. |
| **Teste** | Nenhum teste cobre bloqueio/sinalização de MP parcial. |
| **Resultado** | **REPROVADO** frente ao critério “bloqueado ou sinalizado como indisponível, sem induzir o operador”. Há indução: botão PIX aparente = MP no legado unitário, mas na sequência vira TEF sem aviso. |
| **Nota** | Relatório S2 já listava a limitação (“S2 usa caminho TEF”). Critério F desta auditoria exige sinalização; implementação atual não atende. **Não corrigido** aqui. |

---

## 8. Verificação G — Regressão e realismo dos testes S1

### G.1 Execução

| Suite | Resultado (2026-12-10) |
|---|---|
| SEQ-02-S1 máquina + flag | 25 PASS |
| SEQ-02-S2 eletrônico | 14 PASS |
| SEQ-02-S2 regressão S1 | 2 PASS |
| **Total** | **41 PASS / 0 FAIL** |

### G.2 Expectativa S1 alterada (`ELETRONICO_PARCIAL_BLOQUEADO` → `AUTORIZAR_ELETRONICO`)

| Campo | Evidência |
|---|---|
| **Teste** | `seq-02-s1-pagamento-sequencial.test.js` — “eletrônico parcial solicita autorização (S2) sem confirmar saldo ainda”: exige `ok`, `AUTORIZAR_ELETRONICO`, `autorizarEletronico`, saldo ainda 60, só 1 operação confirmada (dinheiro), e `liberarProcessamentoSemRegistrar`. |
| **Avaliação** | Não é um assert “frouxo” que só engole S2: ainda prova que o eletrônico **não** confirma saldo sozinho e que a máquina só autoriza orquestração. Alinhamento deliberado S1→S2. |
| **Resultado** | **APROVADO** como regressão de comportamento real da máquina. |
| **Observação** | S2 #8 e partes de #11/#14 são asserts de `source.match` (contrato estrutural), não comportamento runtime — adequados como contrato, insuficientes sozinhos para homologação. |

---

## 9. Quadro-resumo para o Tech Lead

| ID | Tema | Classificação |
|---|---|---|
| A.1 | Persistência única por composição | **APROVADO** (unitário) |
| A.2 | Mesma `venda_id` | **APROVADO** |
| A.3 | Sem segunda venda pós-1ª aprovação | **APROVADO** |
| A.4 | Sem duplicar persistência em falha | **APROVADO** |
| B.1 | Integridade NSU/aut/idemp na sessão | **APROVADO** (wiring); live **PENDENTE** |
| B.2 | Vínculo venda / multi-pagamento servidor | Wiring **APROVADO**; persistência N pagamentos **FORA DO ESCOPO** (S3) |
| C.1 | `novaOperacao` após aprovada | **APROVADO** (flag); chave live **PENDENTE** |
| C.2 | Timeout / sem cobrança auto | **APROVADO** |
| C.3 | Recuperação UI com mesma chave | Orquestrador **APROVADO**; UI **PENDENTE DE EVIDÊNCIA** |
| D | TEF-28 | Contrato **APROVADO**; integração **PENDENTE**; operacional **FORA DO ESCOPO** |
| E | Finalização / estoque / fiscal multi | **APROVADO** (bloqueio S2) |
| F | PIX Mercado Pago parcial | **REPROVADO** (sem bloqueio/sinalização) |
| G | Regressão S1+S2 41/41 | **APROVADO** |

---

## 10. Inconsistências registradas (sem remediação)

1. **PIX sequencial sem aviso MP** — botão “PIX” não distingue TEF vs Mercado Pago; critério F falha.  
2. **Recuperação de inconclusivo na UI** — chave preservada na sessão, mas `executarEletronicoParcialSequencialPdv` não a reenvia; teste #7 cobre API do orquestrador, não o handoff UI.  
3. **TEF-28 “PASS” no relatório S2** = grep de contrato; não confundir com homologação de rearme.  
4. **Payload `pagamentos: []`** na venda aguardando — coerente com S2 (confirmação multi na S3), mas deixa venda “vazia” de meios até S3.  
5. **Evidência live** (Destaxa, DB oficial, SEFAZ, multi-confirm) deliberadamente **não** coletada.

---

## 11. Confirmações desta auditoria

| Item | Status |
|---|---|
| Código / testes inspecionados integralmente (lista §1) | Sim |
| Testes S1+S2 reexecutados | 41/41 PASS |
| Transação TEF/PIX real | Não |
| NativeHost / DLL / SEFAZ | Não |
| Alteração de schema / gates / CRT | Não |
| Commit / push / reset | Não |
| Correção silenciosa de bugs | Não |
| S3 iniciada | **Não** |

---

## 12. Parecer para decisão

A S2 demonstra, em código e testes isolados, orquestração de eletrônico parcial com **uma** persistência, **uma** `venda_id`, preservação de operações, bloqueio de finalização multi-TEF e regressão S1 coerente.

Há **um REPROVADO** (sinalização PIX Mercado Pago) e **pendências de evidência** (recuperação UI da chave, TEF-28 runtime, HML real) que o Tech Lead deve ponderar antes de autorizar S3.

**STATUS FINAL: AGUARDAR DECISÃO DO TECH LEAD. S3 NÃO AUTORIZADA.**
