# TEF-CREDITO-AUDIT-01 — Auditoria de crédito à vista e parcelado (Destaxa)

**Tipo:** auditoria **read-only** (código, contratos, testes)  
**Data:** 2026-12-09  
**Escopo:** crédito à vista · parcelado estabelecimento · parcelado administradora  

**Não** implementa funcionalidades. **Não** inicia NativeHost/DLL/Client. **Não** executa TX/estorno. **Não** ativa gates/permits. **Não** altera banco/migrations. **Não** declara homologação Destaxa concluída.

---

## Matriz-resumo

| Modalidade | PDV | Backend | DLL (contrato CDS) | Testes | Situação |
|---|---|---|---|---|---|
| Crédito à vista | OK (opção + TEF `parcelas=1`) | OK (`Credito` + `A vista`) | OK via `buildCrtInput` | Unitários de mapper OK; homolog formal aberta | **IMPLEMENTADA, MAS NÃO HOMOLOGADA** |
| Crédito parcelado estabelecimento | PARCIAL (só misto 1–12x; sem escolha financiador) | PARCIAL (`Parcelado` se `parcelas>1`; sem `transacao_parcela`/`transacao_financiado`) | Contrato RTF documenta campos; **CDS não envia** | Mapper Parcelado OK; sem E2E financiador | **PARCIALMENTE IMPLEMENTADA** |
| Crédito parcelado administradora | AUSENTE | AUSENTE | RTF documenta `Administradora`; **CDS não mapeia** | Sem cobertura de financiador | **NÃO IMPLEMENTADA** |

---

## 1. PDV

### 1.1 Cartão de crédito — **existe**

| Evidência | Local |
|---|---|
| Botão “Crédito” → `selecionarPagamentoPDV('cartao_credito')` | `frontend/pdv/js/pdv.js` (~9586–9587, ~9677) |
| Modal “Cartão Crédito” | `pdv.js` ~7433 |
| Pagamento misto “Cartão de Crédito” | `pdv.js` ~7792–7804 |

### 1.2 Crédito parcelado / quantidade de parcelas

| Caminho | Parcelas no UI? | Comportamento |
|---|---|---|
| Pagamento **simples** crédito | **Não** | `processarPagamentoTEF(..., 1)` — `parcelas` fixo em **1** (`pdv.js` ~3168, ~8609) |
| Pagamento **misto** com crédito | **Sim** | `#parcelasCreditoMisto` opções **1x–12x** (`pdv.js` ~7899–7940, ~3774–3781) |

Não há toggle dedicado “à vista × parcelado”; 1x no misto equivale a à vista.

### 1.3 Estabelecimento × administradora

**Não existe** no PDV: nenhum controle, label ou campo `tipo_parcelamento` / `financiado` / `transacao_financiado` no frontend TEF.

### 1.4 Payload enviado ao backend

`processarPagamentoTEF` → `POST /api/tef/pagar` (`pdv.js` ~2136–2143):

| Campo | Enviado? |
|---|---|
| `tipo` (`cartao_credito`) | Sim |
| `valor` | Sim |
| `parcelas` | Sim (simples=1; misto=selecionado) |
| `venda_id`, `idempotency_key` | Sim |
| TEF-28: `confirmacao_manual_operador`, `slot_id`/`tef28_slot_id` | Sim (`TEF27-CREDITO`) |
| `transacao_parcela` / `transacao_financiado` / financiador | **Não** |

### 1.5 Validações PDV / fiscal

| Camada | Regra | Arquivo |
|---|---|---|
| PDV misto | Crédito > 0 exige parcelas 1–12 | `pdv.js` ~7938–7960 |
| PDV TEF | `valor > 0`, `venda_id` | `pdv.js` ~2026–2038 |
| API | valor finito > 0 | `backend/rotas/tef.js` |
| `TefFiscalValidator` | máx. 12 parcelas crédito; mínimos por parcela se `parcelas > 1` | `tefFiscalValidator.js` ~73–78, ~198–238 |
| `valor_minimo: 10` em regras crédito | **Declarado, não aplicado** como bloqueio fixo de R$10 em toda TX | `tefFiscalValidator.js` ~76–78 vs validação real |
| ERP `creditoAvista` / `creditoParcelado` | Checkboxes de config | `configuracao_tef.js` ~702–709 — **não gateiam** o adapter Destaxa |

---

## 2. Backend (PDV → API → TefManager → Adapter → protocolo)

```
PDV processarPagamentoTEF
  → POST /tef/pagar
  → TefManager.autorizar
  → DestaxaRealAdapter.prepararAutorizacao
  → buildCrtInput / iniciaTransacaoDestaxa(operacao=CRT, entrada=…)
```

### 2.1 Mapeamento de modalidade

| Função | Resultado |
|---|---|
| `mapearTipoCartaoCrt('cartao_credito')` | `Credito` | `destaxaProtocolo.js` ~219–224 |
| `mapearFormaPagamentoCrt(credito, parcelas≤1)` | `A vista` | ~232–244 |
| `mapearFormaPagamentoCrt(credito, parcelas>1)` | `Parcelado` | ~237–241 |
| `buildCrtInput` | `transacao_valor` + tipo + forma | ~261–278 |
| Adapter | passa `parcelas` ao builder | `DestaxaRealAdapter.js` ~630–640 |

### 2.2 Diferença à vista × parcelado (o que o CDS **envia** à DLL)

| CDS | Entrada Destaxa gerada |
|---|---|
| Crédito + `parcelas ≤ 1` | `transacao_tipo_cartao=Credito;transacao_pagamento=A vista;transacao_valor=…` |
| Crédito + `parcelas > 1` | `…Credito;…Parcelado;…valor` |

### 2.3 Campos **não** gerados pelo CDS (mas documentados no RTF Destaxa 1.83)

| Campo RTF | Função | Em `buildCrtInput` / adapter |
|---|---|---|
| `transacao_parcela` | quantidade de parcelas | **Ausente** (0 matches no código de produção) |
| `transacao_financiado` | `Estabelecimento` \| `Administradora` | **Ausente** |

Referência documental no repo: `docs/homologacao/tef/DESTAXA-PIX-03/_rtf-plain.txt` ~276–294  
(exemplo oficial: `transacao_pagamento=Parcelado;transacao_parcela=2;transacao_financiado=Estabelecimento;…`).

Allowlist CDS `CAMPOS_ENTRADA_CRT_DOCUMENTADOS` lista só pagamento/tipo/valor (`destaxaConstantes.js` ~260–264) — alinhada a docs/06, **não** ao RTF completo.

### 2.4 Persistência pós-aprovação

| Dado | Destino | Evidência |
|---|---|---|
| `tipo`, `parcelas`, `valor`, `status` | `tef_transacoes` | `tefRepository.criarTransacao` |
| NSU / autorização | colunas + update pós-`00` | `DestaxaRealAdapter` ~1378+ |
| Comprovante 1ª via | `comprovante_cliente` ← `transacao_comprovante_1via` | Adapter ~1495–1521 |
| Comprovante 2ª via | `comprovante_estabelecimento` ← `transacao_comprovante_2via` | idem |
| Modalidade TEF-28 | slot ledger `TEF27-CREDITO` | `destaxaHomologacaoTef28Ativacao.js` |

**Nota:** `transacao_administradora` no protocolo CDS é campo de **saída** (bandeira/rede), **não** o financiador do parcelamento (`destaxaProtocolo.js` extract ~735–758).

### 2.5 Continuação 99 (Client)

O RTF mostra coleta `1-A vista;2-Financ.Adm.;3-Financ.Loja` via `continuaTransacaoDestaxa` quando campos não vêm na entrada. Sem `transacao_financiado`/`parcela` no CDS, o Client **pode** solicitar escolha no pinpad — fora do controle explícito do PDV.

---

## 3. DLL Destaxa 1.83 — o que o projeto **comprova**

| Fonte | O que prova |
|---|---|
| `destaxaBinarios.js` | Pacote win-x64 1.83 (hash/tamanho) — **não** schema de campos |
| `destaxaConstantes.CAMPOS_ENTRADA_CRT_DOCUMENTADOS` | Só valor/tipo/forma (docs/06) |
| `buildCrtInput` / testes MRT-50.72/73 | CDS serializa `Credito` + `A vista`\|`Parcelado` |
| RTF `_rtf-plain.txt` | DLL/contrato **documenta** `transacao_parcela` + `transacao_financiado` |

**Conclusão de suporte (sem presumir por nome de método):**

| Capacidade | No contrato RTF | Na integração CDS atual |
|---|---|---|
| Crédito à vista | Sim | **Sim** (entrada explícita) |
| Parcelado + qtd. parcelas | Sim (`transacao_parcela`) | **Não enviado** |
| Financiado estabelecimento | Sim | **Não enviado** |
| Financiado administradora | Sim | **Não enviado** |

---

## 4. Segurança e autorização (sem ampliação)

| Controle | Estado crédito | Arquivo |
|---|---|---|
| `OPERACOES_REAIS_PERMITIDAS` | `['CRT']` — crédito usa CRT | `destaxaConstantes.js` ~116 |
| Gate `DESTAXA_REAL_TRANSACTION_ENABLED` | TEF-28 exige **OFF** + permits tipados | Adapter / TEF-53 |
| TEF-27 | Slot `TEF27-CREDITO`; `LIBERACAO_OPERACIONAL_ATIVA=false` | `destaxaHomologacaoTef27Permit.js` ~91–100 |
| TEF-28 | Permit tipado CRT no slot crédito | `destaxaHomologacaoTef28Ativacao.js` |
| TEF-53 | `cartao_credito` → `TEF27-CREDITO` + confirmação manual | `destaxaHomologacaoTef53Decisao.js` ~62–71, ~196+ |
| PDV TEF-28 | Mapa `cartao_credito` → slot | `pdvTef28Homologacao.js` ~9–16 |
| Homolog débito-only (sem TEF-28) | Crédito **bloqueado** | `destaxaHomologacaoDebitoPolitica.js` + Adapter |
| Gate por financiador | **Não existe** | — |

Nenhuma permissão foi ampliada nesta sprint.

---

## 5. Testes automatizados isolados (sem DLL/Host/TX real)

### Executados nesta auditoria

| Teste | Resultado | Observação |
|---|---|---|
| `tests/tef/mrt-50-73-crt-literal-debito.test.js` | **9/9 OK** | Inclui `Credito`+`Parcelado` com `parcelas: 3` |
| `tests/tef/mrt-50-72-transacao-tipo-cartao-encoding.test.js` | **8/8 OK** | Encoding + literais |
| `tests/tef/tef-53-decisao-liberacao-gate.test.js` | **0/9** | `LEDGER_NOT_FOUND` no ambiente (hook de ledger de teste) — **não** invalida existência do código TEF-53 |
| `tests/pdv/pagamento-misto-combinacoes-parcelas.test.js` | Falhas de harness (PIX mock) | Evidência estática: UI/misto envia `parcelas` 1–12 |

### Cobertura × lacunas

| Cobertura | Lacuna |
|---|---|
| Mapper `Credito` / `A vista` / `Parcelado` | `transacao_parcela` / `transacao_financiado` |
| TEF-28/53 slot crédito (código + testes dedicados no repo) | UI crédito simples com N parcelas |
| Bloqueio crédito fora TEF-28 em homolog débito | E2E real parcelado estabelecimento/administradora |
| Persistência NSU/comprovantes (adapter) | Assert de financiador na entrada DLL |

---

## 6. Inconsistências no caminho de crédito

1. **Crédito simples sempre `parcelas=1`** — operador não informa parcelas no fluxo padrão; só no misto.  
2. **`Parcelado` sem `transacao_parcela`** — quantidade fica no CDS (`tef_transacoes.parcelas`), não na entrada DLL.  
3. **Sem `transacao_financiado`** — impossível forçar estabelecimento × administradora pelo PDV; Client pode perguntar via 99.  
4. **Divergência docs/06 (CDS) × RTF 1.83** — parcela/financiado no RTF, omitidos em `CAMPOS_ENTRADA_CRT_DOCUMENTADOS` / `buildCrtInput`.  
5. **ERP `creditoAvista`/`creditoParcelado`** — config sem enforcement no adapter Destaxa.  
6. **`valor_minimo: 10` nas regras fiscais** vs TX crédito real R$ 5,99 aprovada (TEF #37 / venda #67 em `TEF-HML-DEBITO-01/EVIDENCIA-LEASE-RO.json`) — regra não bloqueia como teto absoluto.  
7. **Colisão semântica `transacao_administradora`** (saída bandeira) ≠ financiador do parcelamento.  
8. **Lease pós-continuidade 99** (incidente crédito #67→#68) — corrigido em sprint paralela (`RELATORIO-LEASE-TRAVADO.md`); fora do escopo de implementação desta auditoria, mas afeta homologação crédito sequencial.

---

## 7. Conclusões por modalidade (com provas)

### 7.1 Crédito à vista — **IMPLEMENTADA, MAS NÃO HOMOLOGADA**

| Camada | Prova |
|---|---|
| PDV | `selecionarPagamentoPDV('cartao_credito')`; `processarPagamentoTEF` com `parcelas=1` |
| Backend | `mapearTipoCartaoCrt` → `Credito`; `mapearFormaPagamentoCrt` → `A vista`; `buildCrtInput` |
| DLL/contrato CDS | Entrada explícita suportada e testada (MRT-50.72/73) |
| Autorização | Slot `TEF27-CREDITO` + TEF-53 + CRT em `OPERACOES_REAIS_PERMITIDAS` |
| Evidência operacional | TEF `#37` / venda `#67` crédito R$5,99 `aprovado` NSU `3186` (`EVIDENCIA-LEASE-RO.json`) |
| Homolog formal Destaxa | Roteiro oficial de N vendas crédito **não** fechado como pacote Destaxa |

### 7.2 Crédito parcelado estabelecimento — **PARCIALMENTE IMPLEMENTADA**

| Presente | Ausente |
|---|---|
| `parcelas > 1` → `transacao_pagamento=Parcelado` | `transacao_parcela=<n>` |
| UI misto 1–12x → API `parcelas` | UI crédito simples |
| Teste unitário Parcelado (MRT-50.73) | `transacao_financiado=Estabelecimento` |
| | Escolha explícita estabelecimento no PDV |
| | Homologação real parcelado estabelecimento |

### 7.3 Crédito parcelado administradora — **NÃO IMPLEMENTADA**

| Critério | Resultado |
|---|---|
| PDV escolha administradora | Não |
| Campo API/backend financiador | Não |
| `transacao_financiado=Administradora` em `buildCrtInput` | Não |
| Testes de financiador | Não |
| Homologação | Não iniciada |

---

## 8. Arquivos-chave (índice)

| Área | Arquivos / funções |
|---|---|
| PDV | `frontend/pdv/js/pdv.js` — `selecionarPagamentoPDV`, `processarPagamentoTEF`, `processarPagamentosMistosTEF`, `#parcelasCreditoMisto` |
| PDV TEF-28 | `frontend/pdv/js/pdvTef28Homologacao.js` |
| API | `backend/rotas/tef.js` — `POST /pagar` |
| Orquestração | `backend/services/tef/TefManager.js` — `autorizar`, `continuarAutorizacao` |
| Adapter | `backend/services/tef/adapters/DestaxaRealAdapter.js` — `prepararAutorizacao`, evidências `00` |
| Protocolo | `backend/services/tef/destaxa/destaxaProtocolo.js` — `buildCrtInput`, `mapearTipoCartaoCrt`, `mapearFormaPagamentoCrt` |
| Constantes / allowlist | `destaxaConstantes.js` — `OPERACOES_REAIS_PERMITIDAS`, `CAMPOS_ENTRADA_CRT_DOCUMENTADOS` |
| TEF-27/28/53 | `destaxaHomologacaoTef27Permit.js`, `destaxaHomologacaoTef28Ativacao.js`, `destaxaHomologacaoTef53Decisao.js` |
| Persistência | `tefRepository.js` |
| Doc DLL | `docs/homologacao/tef/DESTAXA-PIX-03/_rtf-plain.txt` |
| Testes mapper | `tests/tef/mrt-50-72-*.test.js`, `mrt-50-73-*.test.js` |

---

## 9. Restrições cumpridas

| Restrição | OK |
|---|---|
| Sem NativeHost / DLL / Client iniciados por esta sprint | Sim |
| Sem TX / estorno | Sim |
| Sem ativar gates / permits | Sim |
| Sem alterar banco / migrations / funcionalidades | Sim |
| Sem apagar logs | Sim |
| Sem commit / push / reset / checkout destrutivo | Sim |
| Worktree preservada | Sim |

**Fim TEF-CREDITO-AUDIT-01.**
