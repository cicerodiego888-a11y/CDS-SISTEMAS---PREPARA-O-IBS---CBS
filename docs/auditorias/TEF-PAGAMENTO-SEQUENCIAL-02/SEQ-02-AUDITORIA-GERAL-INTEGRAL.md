# SEQ-02 — AUDITORIA GERAL INTEGRAL  
## Pagamento Sequencial — CDS Sistemas

**Data:** 2026-12-10  
**Responsável:** Cursor (orientação Tech Lead)  
**Modo:** SOMENTE LEITURA — sem correções, sem S3, sem migration/TX real/SEFAZ/commit  
**Referências:** S1/S2 + COR-01…COR-05 (relatórios e auditorias Tech Lead)

---

## STATUS FINAL: AUDITORIA GERAL CONCLUÍDA — AGUARDAR DECISÃO DO TECH LEAD

**Recomendação sobre encerramento da S2:** **NÃO ENCERRAR** até resolver o **P0 de serialização da conexão SQLite singleton** (e fechar P1 obrigatórios listados na matriz).  
**S3:** **NÃO AUTORIZADA.**

---

## 1. Resumo executivo

O Pagamento Sequencial (SEQ-02) entregou uma base coerente de **máquina de composição no PDV**, **orquestração eletrônica parcial**, **stamp server-side**, **gates unitários** e **serialização parcial** das TX do serviço de aguardando TEF. A suíte isolada atual está verde (**119 pass / 0 fail**).

Contudo, a auditoria transversal confirma que:

1. **A conexão SQLite única do processo continua compartilhada por dezenas de módulos com `BEGIN IMMEDIATE` sem o mutex COR-05** → risco de corrupção de TX (P0).  
2. **A confirmação multi-TEF / N `venda_pagamentos` / quitação sequencial não existe** (S3) → vendas com TEF aprovados podem permanecer `aguardando_pagamento` com dinheiro capturado no adquirente (P1 operacional, esperado até S3, mas exige disciplina operacional).  
3. **Isolamento multiempresa/unidade não é comprovável** no schema/JWT atuais (P1 segurança / pendência).  
4. **Payload sequencial simplifica `valor_fiscal = total`** → risco fiscal se houver composição A/B real (P1).  
5. Grande parte da evidência automatizada é **unitária/mock**; integração real cobre bem stamp/UNIQUE/GET JWT/race do serviço, **não** o PDV E2E nem TEF live.

Não se trata apenas do “mutex incompleto”: há débitos estruturais de ciclo de vida, fiscal e segurança que devem ser planejados antes de produção e antes de S3.

---

## 2. Arquitetura atual (visão)

```text
PDV (flag pagamento_sequencial_pdv)
  ├─ PdvPagamentoSequencial          → máquina saldo/formas/estados
  ├─ PdvPagamentoSequencialEletronico → garantirVenda + processarPagamentoTEF
  ├─ pdvSeqMultiTefProtecao           → hint localStorage + rehydrate GET stamp
  └─ persistirVendaAguardandoTefSequencialPdv
        → POST /vendas/aguardando-tef-sequencial
             → VendaAguardandoTefService (+ stamp COR-03/04 + lock COR-05)
TEF parcial → tef_transacoes (aprovado)  [sem confirmar-tef se stamp ativo]
Gates: confirmar-tef / pagamento-nao-fiscal → 409 SEQ_AGUARDA_CONFIRMACAO_MULTI_TEF
S3 (não iniciada): confirmação multi + N pagamentos + estoque/NFC-e compostos
```

**Banco:** singleton `backend/database.js` (`sqlite3.Database`), `WAL`, `busy_timeout=30000`, `foreign_keys=ON`.  
**Stamp:** metadados em `vendas.idempotency_response_json` (sem migration).

---

## 3. Inventário de módulos (SQLite / SEQ-02)

### 3.1 Singleton e PRAGMAs

| Item | Valor |
|---|---|
| Handle | Um por processo Node/Electron |
| WAL / busy / FK | Sim |
| Mutex COR-05 | **Somente** `VendaAguardandoTefService` (persist / confirm / cancel) |

### 3.2 Consumidores de TX na mesma conexão (resumo)

| Domínio | Exemplos | Usa lock COR-05? | Risco interferência |
|---|---|---|---|
| SEQ-02 aguardando | `VendaAguardandoTefService` | **Sim** | Baixo **entre si**; Alto vs resto |
| Vendas gerais | `VendaPagamentoService`, `VendaCancelamentoService`, `VendaFinanceiroService`, `VendaDevolucaoService`, motores entrega | Não | **Alto** |
| Caixa | `rotas/caixa.js` | Não | **Alto** |
| Compras / financeiro / CR | `compras.js`, `financeiro.js`, `contas_receber.js` | Não | **Alto** |
| Fiscal / estoque | `FechamentoFiscal*`, `estoqueSaldosPublico`, RTC | Não (locks próprios ≠ COR-05) | **Alto** no singleton |
| TEF admin | reconciliadores administrativos | Não | Médio–Alto |
| TEF repo | `tefRepository` (muitas vezes **2ª conexão** RW) | N/A | Contenção WAL arquivo |

**Consequência:** em uma única conexão, `COMMIT`/`ROLLBACK`/SQL intercalado de outro módulo pode abortar ou “juntar-se” à TX aberta do SEQ-02.

### 3.3 Componentes SEQ-02 rastreados

| Camada | Arquivos |
|---|---|
| UI / máquina | `pdvPagamentoSequencial.js`, `pdvRecebimentoSequencialUi.js`, `pdvPagamentoSequencialEletronico.js`, `pdvSeqMultiTefProtecao.js`, trechos `pdv.js` |
| Backend stamp/gates | `composicaoSequencialStamp.js`, `VendaAguardandoTefService.js`, `vendaEscopoAutorizacao.js` |
| Rotas | `POST /vendas/aguardando-tef-sequencial`, `POST …/confirmar-tef`, `POST …/pagamento-nao-fiscal`, `GET /tef/venda/:id/transacoes` |
| Config | `pagamento_sequencial_pdv` default **false** |
| Testes | `tests/pdv/seq-02-*`, `tests/vendas/seq-02-s2-cor-03|04|05-*` |

---

## 4. Fluxos rastreados (S1→COR-05)

| Etapa | Comportamento atual | Observação |
|---|---|---|
| Flag OFF | Legado misto preservado | Contrato estrutural + testes |
| Flag ON | UI sequencial | |
| Valor / saldo | `round2`, bloqueio > saldo, zero/negativo | Máquina PDV |
| Persistência | Uma venda `aguardando` + stamp se endpoint dedicado | COR-03/04 |
| Eletrônico parcial | `processarPagamentoTEF` + mesma `venda_id` | Sem confirmar-tef |
| `podeFinalizar` | false se houver eletrônico (S3) | Correto para S2 |
| Dinheiro-only | pode finalizar via legado | |
| Gates server | stamp → bloqueia unitário/NF | |
| Cancel aguardando | encerra proteção, mantém histórico | |
| Confirmação multi | **Ausente** | S3 |

---

## 5. Problemas confirmados e riscos

### 5.1 Matriz P0–P3

| ID | Pri | Tipo | Título | Arquivo / função | Causa raiz | Consequência | Evidência | Aceite sugerido |
|---|---|---|---|---|---|---|---|---|
| **AG-P0-01** | **P0** | Defeito (inspeção + sondagem) | TX cross-módulo na conexão singleton | `database.js` + N serviços; lock só em `VendaAguardandoTefService` | Mutex opt-in; SQLite TX por handle | Corrupção TX, 500, COMMIT/ROLLBACK alheio, dados parciais | COR-05 Tech Lead; inventário BEGIN; probe `BEGIN` externo | Fila/wrapper **global** de TX no singleton **ou** conexão dedicada isolada; teste persist∥`VendaPagamentoService` BEGIN |
| **AG-P0-02** | **P0** | Risco potencial (design) | `beginImmediateSafe` ROLLBACK de “órfã” | `VendaAguardandoTefService.beginImmediateSafe` | Assume TX órfã = lixo | Pode abortar TX de outro módulo se vazou para a conexão | Inspeção de código | Remover ROLLBACK cego ou só sob lock global |
| **AG-P1-01** | **P1** | Por design / gap S3 | Sem confirmação multi-TEF | Ausência de endpoint S3 | Escopo S2 | TEF aprovados + venda não quitada; dinheiro no adquirente | Código + `podeFinalizar` false | S3 com N pagamentos + reconciliação + estorno policy |
| **AG-P1-02** | **P1** | Defeito/inspeção | `valor_fiscal = total` no payload sequencial | `pdv.js` `persistirVendaAguardandoTefSequencialPdv` | Simplificação S2 | Fiscal/NF desalinhados vs motor unitário | Código + relatórios COR-03 | Calcular distribuição fiscal como unitário antes de persistir |
| **AG-P1-03** | **P1** | Pendência evidência | Isolamento empresa/unidade | Schema sem colunas; JWT sem claims | Arquitetura single-tenant operacional | IDOR multiempresa se/quando multi-tenant | COR-04/05 audits + PRAGMA | Definir modelo oficial + claims + filtro; sem migration ad hoc |
| **AG-P1-04** | **P1** | Risco | Confirmação unitária grava 1× `venda_pagamentos` com valor_fiscal integral | `confirmarPagamentoTef` | Modelo mono-TEF | Se gate falhar, quitaria valor total com 1 TEF parcial | Inspeção + gate stamp | Manter gate; S3 não reutilizar path unitário |
| **AG-P1-05** | **P1** | Risco operacional | Recuperação depende de hint + GET | `pdvSeqMultiTefProtecao` | localStorage auxiliar | Perda de hint dificulta achar `venda_id` (stamp ainda no DB) | COR-02/03 | Listagem server de vendas aguardando sequenciais do terminal |
| **AG-P2-01** | **P2** | Limitação testes | Pouca integração HTTP E2E PDV | Suíte | Mocks/funções | Regressões UI/flag não pegam live | 119 testes classificados | Harness PDV+API isolado |
| **AG-P2-02** | **P2** | Risco | Reentrância no lock = deadlock | `withSharedSqliteConnLock` | Sem reentrancy | Hang se callback reentrar | Inspeção | Documentar + assert / lock reentrante consciente |
| **AG-P2-03** | **P2** | Risco | Venda sequencial sem itens fiscais motor completo | Persistência sequencial | Simplificação | NFC-e futura inconsistente | Relatórios S2/COR-03 | Alinhar itens ao motor fiscal |
| **AG-P3-01** | **P3** | Melhoria | `ehContrato` após forçar contrato no dedicado quase dead-code | `persistirAguardandoTefSequencial` | Defesa em profundidade | Baixo | Inspeção | Manter ou validar body original antes de forçar |
| **AG-P3-02** | **P3** | Melhoria | Multiprocesso não coberto | Disclaimer COR-05 | Um processo Electron típico | 2ª instância no mesmo DB | Documentação | Política single-instance / lock arquivo |

### 5.2 Separação de natureza

| Natureza | IDs |
|---|---|
| Defeito reproduzido (concorrência serviço) | Mitigado COR-05 internamente; residual **AG-P0-01** vs outros módulos |
| Defeito por inspeção | AG-P0-01, AG-P0-02, AG-P1-02, AG-P1-04 |
| Risco potencial / por design até S3 | AG-P1-01, AG-P1-05 |
| Pendência de evidência | AG-P1-03, AG-P2-01 |

---

## 6. Matriz única de correções agrupadas

| Pacote | Agrupa | Prioridade | Antes de S3? | Antes produção? | Dependências |
|---|---|---|---|---|---|
| **COR-06 — Serialização da conexão** | AG-P0-01, AG-P0-02, AG-P2-02 | P0 | **Sim** (recomendado) | **Sim** | Nenhuma |
| **COR-07 — Identidade fiscal do payload sequencial** | AG-P1-02, AG-P2-03 | P1 | Desejável | **Sim** | Motor fiscal existente |
| **S3 — Confirmação multi-TEF** | AG-P1-01, AG-P1-04 | P1 (produto) | É a própria S3 | **Sim** | COR-06 estável; stamp/gates |
| **COR-SEC — Escopo multi-tenant** | AG-P1-03 | P1 | Se multi-empresa | **Sim** se multi-tenant | Decisão de produto/schema |
| **COR-REC — Descoberta server de pendentes** | AG-P1-05 | P1/P2 | Não bloqueia S3 se stamp+hint OK | Recomendado | GET já existe |
| **QA-INT — Harness integração** | AG-P2-01 | P2 | Não | Recomendado | Banco temp |

**Ordem recomendada:** COR-06 → (re-auditoria conexão) → COR-07 → autorização S3 → COR-SEC conforme tenant → QA-INT contínuo.

---

## 7. Escopos B–J (síntese por requisito)

| Escopo | Situação | Comentário |
|---|---|---|
| **A SQLite** | **REPROVADO** p/ proteção conexão | Lock serviço OK; conexão não |
| **B Sequencial completo** | **PARCIAL** | S2 coerente; S3 ausente |
| **C Idempotência/concorrência** | **PARCIAL** | Serviço OK (119+rajada); cross-módulo não |
| **D TEF/PIX** | **PARCIAL** | Wiring + gates; sem live TX nesta auditoria |
| **E Persistência** | **PARCIAL** | Stamp/itens OK; N pagamentos S3 |
| **F Segurança** | **PARCIAL** | Terminal/sessão GET OK; empresa/unidade pendente |
| **G Finalização fiscal** | **PARCIAL** | Gates OK; path unitário perigoso se gate falhar |
| **H Recuperação** | **PARCIAL** | Stamp+hint; descoberta server limitada |
| **I UI** | **PARCIAL** | Flag/máquina OK em testes; E2E live pendente |
| **J Regressão CDS** | **RISCO** | Qualquer TX no singleton pode afetar SEQ-02 e vice-versa |

---

## 8. Evidências de testes (esta auditoria)

### Comando

```text
node --test tests/pdv/seq-02-s1-*.test.js tests/pdv/seq-02-s2-*.test.js \
  tests/vendas/seq-02-s2-cor-03-stamp-server.test.js \
  tests/vendas/seq-02-s2-cor-04-autoridade-isolamento.test.js \
  tests/vendas/seq-02-s2-cor-05-concorrencia-persistencia.test.js
```

| Total | Resultado |
|---|---|
| 119 | **pass 119 / fail 0** |

### Separação (não misturar)

| Tipo | O que prova | Limitação |
|---|---|---|
| Unitários (S1/S2/COR-01 máquina) | Saldo, estados, PIX wiring mock | Sem HTTP/DB |
| Estruturais (`assert.match`) | Presença de contratos no source | **Não** integração |
| Persistência/TX/concorrência COR-05 | Race serviço + DB temp | Não cross-módulo |
| JWT + router `tef.js` COR-05 | Auth GET real | Sem empresa_id no schema |
| Harness COR-04 | Réplica política | **Não** rota real |
| TEF/PIX/SEFAZ live | — | **Não executado** (restrição) |

Banco dos testes COR-03/05: temp (`CDS_TEST_ISOLAR_BANCO`), **não** oficial.

---

## 9. Limitações de validação

- Sem NativeHost/DLL/CRT/Destaxa live.  
- Sem vendas/caixa reais de loja.  
- Sem prova multiprocesso Electron.  
- Sem multiempresa real no schema.  
- Sem E2E UI browser automatizado nesta entrega.  
- Inventário BEGIN é representativo (~30 arquivos backend), não prova exaustão linha-a-linha de cada callback.

---

## 10. Plano recomendado de execução

1. **Autorizar COR-06** — serialização/isolamento real da conexão (P0).  
2. Reauditoria Tech Lead só do pacote conexão.  
3. **COR-07** — payload fiscal sequencial alinhado.  
4. Decidir tenant (COR-SEC) se aplicável.  
5. Só então **autorizar S3** (confirmação multi-TEF).  
6. Homologação operacional (caixa + TEF sandbox) antes de produção.  
7. Não encerrar S2 enquanto AG-P0-01 estiver aberto.

---

## 11. Recomendação sobre encerramento da S2

| Pergunta | Resposta |
|---|---|
| S2 pode ser encerrada agora? | **Não** |
| Motivo principal | **AG-P0-01** — conexão SQLite compartilhada sem serialização global |
| S3 | **Não iniciar** |
| O que S2 já entrega de valor | Composição PDV, stamp, gates, exclusividade de contrato, race interna do serviço, GET JWT terminal/sessão |

---

## 12. Confirmações de restrição desta auditoria

| Restrição | Status |
|---|---|
| Sem correções / sem S3 / sem migration | Cumprido |
| Sem banco oficial / TEF-PIX real / SEFAZ / NativeHost | Cumprido |
| Sem commit/push/reset | Cumprido |
| Worktree preservada | Cumprido |

---

**STATUS FINAL: AUDITORIA GERAL CONCLUÍDA — AGUARDAR DECISÃO DO TECH LEAD.**  
**Não iniciar S3. Não implementar correções sem nova autorização.**
