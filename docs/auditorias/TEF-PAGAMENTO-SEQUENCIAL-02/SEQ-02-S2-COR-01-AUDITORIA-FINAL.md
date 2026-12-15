# SEQ-02-S2-COR-01 — AUDITORIA FINAL DE ACEITAÇÃO

**Responsável:** Cursor  
**Data:** 2026-12-10  
**Tipo:** somente leitura + testes isolados  
**Referências:** `SEQ-02-S2-AUDITORIA-TECH-LEAD.md`, `SEQ-02-S2-COR-01-RELATORIO.md`  
**STATUS FINAL: AGUARDAR DECISÃO DO TECH LEAD. S3 NÃO AUTORIZADA.**

---

## 0. Restrições observadas

| Restrição | Cumprimento |
|---|---|
| Não alterar código | Cumprido |
| Não iniciar S3 / NativeHost / DLL / TX real / SEFAZ | Cumprido |
| Não alterar DB/schema/gates/CRT | Cumprido |
| Não commit / push / reset | Cumprido |
| Preservar worktree | Cumprido |

**Testes reexecutados nesta auditoria:**

```
node --test tests/pdv/seq-02-s1-pagamento-sequencial.test.js \
  tests/pdv/seq-02-s2-pagamento-eletronico-parcial.test.js \
  tests/pdv/seq-02-s2-cor-01.test.js
→ 59 pass / 0 fail (2026-12-10)
```

---

## A. PIX — provedor e interface

### A.1 PIX Mercado Pago indisponível na parcial

| Campo | Evidência |
|---|---|
| **Arquivo / função** | `pdvRecebimentoSequencialUi.js` → `montarBotaoPixMercadoPago`; `pdvPagamentoSequencial.js` → `escolherForma` |
| **Referência** | UI: botão `disabled` + `data-seq-bloqueado="1"` + `data-seq-provedor="mercado_pago"`. Máquina: `formaEhPixMercadoPago` → `PIX_MP_PARCIAL_INDISPONIVEL`. Orquestrador: `resolverDisponibilidadePixSequencial().mercadoPago.disponivel === false`. |
| **Fluxo** | Clique/F6 não aplica a MP; escolha `pix` / `pix_mp` é rejeitada antes de modal de valor. |
| **Teste** | COR-01 PIX #1 (unitário + HTML). |
| **Resultado** | **APROVADO** |
| **Limitações** | Botão mantém `onclick` no HTML, mas atributo `disabled` impede disparo no browser padrão. |

### A.2 PIX TEF só com TEF habilitado

| Campo | Evidência |
|---|---|
| **Arquivo / função** | `pdv.js` → `obterDisponibilidadePixSequencialPdv` (`obterTefHabilitadoConfig`); `escolherFormaPagamentoSequencialPdv` bloqueia `pix_tef` se cache `pixTef.disponivel !== true`; UI `montarBotaoPixTef`. |
| **Fluxo** | Abertura sequencial consulta `/tef/fluxo-pdv` → renderiza botão ativo ou desabilitado com motivo. |
| **Teste** | COR-01 PIX #2. |
| **Resultado** | **APROVADO** (wiring). |
| **Pendência** | Disponibilidade live depende de API TEF real — **PENDENTE DE EVIDÊNCIA** operacional (fora desta auditoria). |

### A.3 Sem conversão silenciosa `pix` → `pix_tef`

| Campo | Evidência |
|---|---|
| **Arquivo / função** | `pdvPagamentoSequencialEletronico.js` → `normalizarFormaTef` |
| **Referência** | Forma `pix` / `pix_mp` retorna `PIX_PROVEDOR_NAO_IDENTIFICADO` **antes** de `processarPagamentoTEF`. Se `deps.normalizarTipoTef` devolver `pix`, nova rejeição. |
| **Nota** | `TefFluxoPagamento.normalizarTipoTef` ainda mapeia `pix`→`pix_tef` no legado unitário; o orquestrador sequencial **não** encaminha `pix` a esse ponto. |
| **Teste** | COR-01 PIX #3 (`tefCalls.length === 0`, `persistCalls.length === 0`). |
| **Resultado** | **APROVADO** |

### A.4 Flag OFF preserva legado

| Campo | Evidência |
|---|---|
| **Arquivo / função** | `abrirTelaPagamentoBalcao` → legado; `selecionarPagamentoPDV('pix')` → `pixAutomaticoHabilitado` / `pix_tef` unitário. |
| **Teste** | COR-01 PIX #4 (estrutural); S1 #15. |
| **Resultado** | **APROVADO** (contrato estrutural + código intacto). Sem execução E2E flag OFF nesta auditoria. |

### A.5 Provedor exibido = caminho executado

| Campo | Evidência |
|---|---|
| **UI** | Botão ativo: `data-seq-forma="pix_tef"`, rótulo “PIX TEF (Destaxa)”, subtítulo “Provedor: Destaxa TEF”; modal de valor alerta Destaxa. |
| **Execução** | `escolherForma('pix_tef')` → `informarValor` → `executarParcial` → `tipoTef = pix_tef` → `processarPagamentoTEF('pix_tef', ...)`. |
| **Teste** | S2 #2 (`tefCalls[1].tipo === 'pix_tef'`); COR-01 PIX #2. |
| **Resultado** | **APROVADO** |

---

## B. Recuperação de inconclusivo

### B.1 Fluxo completo rastreado

```
registrarInconclusivo (sessão; guarda idempotency_key)
  → exigeRecuperacaoInconclusiva / UI botão Recuperar
  → prepararRecuperacaoInconclusiva()
       forma, valor, parcelas, idempotency_key, novaOperacao:false, vendaId
  → Ui.recuperarInconclusivo → recuperarInconclusivoSequencialPdv
  → executarEletronicoParcialSequencialPdv(prep)
       pedidoOrq.idempotency_key = prep.idempotency_key
       pedidoOrq.novaOperacao = false; recuperacao = true
  → Orq.executarParcial → opcoesTef { venda_id, idempotency_key, novaOperacao:false, recuperacao }
  → processarPagamentoTEF(..., opcoes)
  → TefIdempotencia.obterOuCriarChave({
       idempotency_key: opcoes.idempotency_key,
       novaOperacao: opcoes.novaOperacao === true,  // false
       venda_id, tipo, valor, parcelas
     })
```

### B.2 Chegada da chave ao mecanismo de idempotência

| Campo | Evidência |
|---|---|
| **Arquivo / função** | `pdv.js` `processarPagamentoTEF` ~2122–2130; `tefIdempotencia.js` `obterOuCriarChave` linhas 150–168 |
| **Comportamento** | Se `op.idempotency_key` presente, a chave informada é **adotada** (`reutilizada: true`); não gera `pdv-op-` novo por esse ramo. |
| **Resultado** | **APROVADO** — a chave da UI chega a `TefIdempotencia`, não para só no orquestrador. |
| **Limitações** | Prova por inspeção de código + mocks do orquestrador; **sem** NativeHost/TX real nesta auditoria (**PENDENTE** live). |

### B.3 Critérios comprovados

| Critério | Evidência | Teste | Resultado |
|---|---|---|---|
| Mesma chave | `prep.idempotency_key` → `opcoesTef` → `obterOuCriarChave` | COR-01 rec #1, #4; S2 #7 | **APROVADO** |
| Mesmo valor / forma | `prepararRecuperacaoInconclusiva` copia da inconclusiva | COR-01 rec #2 | **APROVADO** |
| Mesma `venda_id` | `garantirVendaAguardando` reusa; `opcoes.venda_id` | COR-01 rec #2, #3 | **APROVADO** |
| `novaOperacao: false` | Forçado com chave / `recuperacao` | COR-01 rec #1, #4 | **APROVADO** |
| Sem nova persistência | `persistiuAgora: false`; `persistCalls.length` estável | COR-01 rec #3 | **APROVADO** |
| Sem cobrança automática | Orquestrador não reencadeia pós-timeout | COR-01 rec #5 | **APROVADO** |
| Bloqueio até conclusivo | `RECUPERACAO_OBRIGATORIA` em `escolherForma` eletrônica | COR-01 rec #7 + chave ausente | **APROVADO** |
| Preserva confirmados | Export após recuperação | COR-01 rec #6 | **APROVADO** |

---

## C. Isolamento entre fluxos

### C.1 Pontos de finalização TEF rastreados

| Caminho | Como atinge confirmação | Bloqueio COR-01 |
|---|---|---|
| `confirmarVendaComTefPdv` | Único POST `/vendas/:id/confirmar-tef` no PDV | Guard no **início** via `obterBloqueioConfirmacaoLegadoSequencialPdv` |
| Misto legado | `confirmarVendaComTefPdv` ~8628 | Mesmo guard |
| Unitário A TEF | `confirmarVendaComTefPdv` ~8709 | Mesmo guard |
| `finalizarComposicaoSequencialDinheiroPdv` | Só dinheiro-only; early-return se eletrônico | Já bloqueado S2 |
| `podeFinalizar()` | `false` com eletrônico | Máquina |
| Abandono UI / `limparSessaoPagamentoSequencialPdv` | Não confirma; **marca** sticky se havia eletrônico | Marca → guard |
| Abertura legado (`abrirTelaPagamentoBalcaoLegado`) | Chama `limparSessao` (preserva marca) | Marca |
| Troca modalidade / reentrada sequencial | Sessão ou marca | Guard + sessão |
| DELEGAR_UNITARIO | Só sem confirmados prévios; zera sessão sem eletrônico | N/A ao cenário multi |

### C.2 Resultado

| Campo | Classificação |
|---|---|
| Finalização indevida via `confirmarVendaComTefPdv` com marca/sessão ativa | **APROVADO** (bloqueado) |
| Testes | COR-01 isolamento (contrato estrutural + `podeFinalizar`); S2 #11 |
| **Pendências / riscos residuais** | Ver §D e limitações abaixo |

### C.3 Limitações (não corrigidas nesta auditoria)

1. **Reload / F5** limpa `window.__pdvSeqAguardaConfirmacaoMultiTef` e a sessão JS — o guard em memória some; a venda pode permanecer `aguardando_pagamento` no servidor. Mitigação S3 deve ser server-side / rehidratação.  
2. Endpoints distintos (`pagamento-nao-fiscal`, cancelar-aguardando, etc.) **não** passam pelo guard de `confirmarVendaComTefPdv`. Não há evidência de que o fluxo sequencial os acione para fechar multi-TEF; risco residual de uso manual/API.  
3. Isolamento COR-01 é **client-side** mínimo; S3 deve endurecer no backend ao confirmar multi.

---

## D. Ciclo de vida de `__pdvSeqAguardaConfirmacaoMultiTef`

| Evento | O que ocorre |
|---|---|
| **Criação / atualização** | `marcarComposicaoSequencialEletronicaPendentePdv(vendaId)` em: (1) eletrônico aprovado em `executarEletronicoParcialSequencialPdv`; (2) `limparSessaoPagamentoSequencialPdv` se `temEletronicoConfirmado()`. Objeto: `{ ativo: true, vendaId, marcadoEm }`; também seta `__pdvVendaAguardandoTefId`. |
| **Sobrevive limpeza de UI** | Sim — `limparSessao` **re-marca** antes de anular a sessão; a variável global permanece. |
| **Remoção acidental** | `limparMarcaComposicaoSequencialEletronicaPdv()` existe, mas **não há callers** no código de produção (apenas definição). Remoção acidental por app: improvável. Remoção por **reload** / nova aba: sim (estado só em `window`). |
| **Liberação pós-S3** | **Não implementada** (proibido nesta auditoria). |

### Contrato necessário para S3 (documentação apenas)

A Sprint S3 deverá:

1. Chamar `limparMarcaComposicaoSequencialEletronicaPdv()` (ou equivalente) **somente após**:
   - confirmação multi-TEF bem-sucedida da `vendaId` marcada; **ou**
   - cancelamento/estorno homologado da composição pendente (regra de negócio a definir).
2. Preferir persistência/rehidratação server-side do estado “aguarda multi-TEF” para sobreviver a F5.
3. Não limpar a marca em `marcarNovaVenda` / limpar carrinho sem tratamento explícito da venda pendente.
4. Manter o guard em `confirmarVendaComTefPdv` até a marca ser liberada, ou substituí-lo por regra de backend.

| Resultado D | **APROVADO** quanto a criação/sobrevivência à limpeza de UI; **PENDENTE** liberação S3 e persistência pós-reload (**FORA DO ESCOPO** implementar agora). |

---

## E. Testes — classificação e resultados

| Suite | Qtd | Tipo predominante |
|---|---|---|
| S1 | 25 | Unitário (máquina) + contratos estruturais (flag/legado) |
| S2 | 16 | Unitário/orquestrador com deps mock; #8 contrato fonte TEF-28 |
| COR-01 | 18 | Unitário PIX/recuperação/isolamento; TEF-28 **integração simulada** (não HML) |
| **Total** | **59 PASS / 0 FAIL** | |

| Tipo | O que prova | O que **não** prova |
|---|---|---|
| Unitário | Máquina, orquestrador, HTML/helpers | Destaxa, DB, operador real |
| Contrato estrutural | Presença de funções/strings no fonte | Runtime browser |
| Integração simulada | Orquestrador → mock `processarPagamentoTEF` (prep/rearme contados) | Homologação TEF-28 operacional |

**Não declarar homologação real** com base nestes testes.

---

## F. Quadro-resumo para o Tech Lead

| ID | Tema | Classificação |
|---|---|---|
| A | PIX provedor / UI / sem silent map / flag OFF | **APROVADO** |
| B | Recuperação UI → `TefIdempotencia` | **APROVADO** (código); live **PENDENTE** |
| C | Isolamento finalização legada via `confirmar-tef` | **APROVADO** |
| C-resíduo | Reload / outros endpoints | **PENDENTE** (risco residual) |
| D | Ciclo da marca global | Criação/UI **APROVADO**; liberação S3 **PENDENTE** / contrato documentado |
| E | 59/59 testes isolados | **APROVADO** no escopo unitário/simulado |

### Pendências remanescentes (não bloqueiam leitura da COR-01; informam S3)

1. Homologação CE com TX real / TEF-28 runtime.  
2. Persistência da marca multi-TEF além do `window` (F5).  
3. Liberação explícita da marca na S3.  
4. Confirmação multi-pagamento / estoque / NFC-e (S3).  

### Limitações operacionais desta auditoria

- Sem NativeHost, DLL, PIX/TEF real, SEFAZ, banco oficial.  
- Evidência de `TefIdempotencia` por código + mocks, não por captura de TX.

---

## G. Confirmações

| Item | Status |
|---|---|
| Código alterado nesta auditoria | **Não** |
| S3 iniciada | **Não** |
| Commit / push / reset | **Não** |
| Worktree preservada | **Sim** |

---

**Parecer:** As correções COR-01 são **efetivas no código e nos testes isolados** para os achados da auditoria S2 (PIX, recuperação com chave até `TefIdempotencia`, isolamento em `confirmarVendaComTefPdv`, ciclo documentado da marca). Riscos residuais (reload, liberação S3, HML real) estão registrados para decisão do Tech Lead.

**STATUS FINAL: AGUARDAR DECISÃO DO TECH LEAD. S3 NÃO AUTORIZADA.**
