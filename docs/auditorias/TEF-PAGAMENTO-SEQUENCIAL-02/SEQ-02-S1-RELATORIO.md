# SEQ-02-S1 — Núcleo e interface do pagamento sequencial

**Data:** 2026-12-09  
**Sprint:** SEQ-02-S1 (autorizada pelo PO)  
**Referência:** `docs/auditorias/TEF-PAGAMENTO-SEQUENCIAL-02/RELATORIO.md`  
**Escopo:** máquina de estados + UI de recebimento + modal de valor + feature flag + paridade unitária.  
**Fora de escopo:** multi-TEF real, adaptação `confirmar-tef`, migrations, NativeHost/DLL, SEFAZ.

---

## 0. Inspeção prévia (obrigatória)

| Item | Resultado |
|---|---|
| Git branch | `main` |
| Worktree antes | `M docs/homologacao/tef/TEF-PAGAMENTO-MULTIPLO-AUDIT-01/RELATORIO.md`; `?? docs/auditorias/TEF-PAGAMENTO-SEQUENCIAL-02/` |
| Operações destrutivas | Nenhuma |
| Auditoria SEQ-02 | Lida integralmente |
| Contratos unitários | `selecionarPagamentoPDV`, `processarPagamentoTEF`, PIX MP/TEF, crédito `PdvCreditoParcelas`, prazo, A/B preservados |
| Flag pattern | Mesmo canal de `ativar_midp` (`configuracaoService` JSON + Centro de Configurações) |

---

## 1. Arquivos criados e alterados

### Criados

| Arquivo | Papel |
|---|---|
| `frontend/pdv/js/pdvPagamentoSequencial.js` | Máquina de estados / composição |
| `frontend/pdv/js/pdvRecebimentoSequencialUi.js` | HTML da tela + modal de valor |
| `tests/pdv/seq-02-s1-pagamento-sequencial.test.js` | Testes isolados S1 |
| `docs/auditorias/TEF-PAGAMENTO-SEQUENCIAL-02/SEQ-02-S1-PREVIEW.html` | Preview visual estático |
| `docs/auditorias/TEF-PAGAMENTO-SEQUENCIAL-02/SEQ-02-S1-RELATORIO.md` | Este relatório |

### Alterados

| Arquivo | Mudança |
|---|---|
| `frontend/pdv/js/pdv.js` | Flag → `abrirTelaPagamentoSequencialPdv` / legado; modal valor; delegação unitária |
| `frontend/pdv/index.html` | Scripts SEQ |
| `frontend/css/pdv.css` | Estilos painel esquerdo / lista / progresso |
| `backend/services/configuracaoService.js` | `pagamento_sequencial_pdv` (default `false`) + `isPagamentoSequencialPdvAtivado` |
| `backend/rotas/configuracoes.js` | `GET /pagamento_sequencial_pdv` |
| `frontend/erp/js/cds-centro-configuracoes.js` | Checkbox no Centro |
| `frontend/erp/js/configuracoes.js` | Persistência no save avançado |

**Não alterados (propositadamente):** `processarPagamentoTEF`, `DestaxaRealAdapter`, CRT, TEF-28, `confirmarPagamentoTef`, schema/DB, gates/permits.

---

## 2. Arquitetura implementada

```
Feature flag pagamento_sequencial_pdv
  OFF → abrirTelaPagamentoBalcaoLegado (Misto + atalhos 1–6)
  ON  → abrirTelaPagamentoSequencialPdv
          → PdvPagamentoSequencial (estado)
          → PdvRecebimentoSequencialUi (tela PO)
          → modal valor
               → valor = total → selecionarPagamentoPDV (unitário legado)
               → dinheiro parcial → confirma → lista / saldo
               → eletrônico parcial → bloqueio informativo (S2)
               → prazo → selecionarPagamentoPDV('prazo')
          → composição dinheiro quitada → pagamentosMistos + decisão fiscal
```

---

## 3. Máquina de estados

Estados: `AGUARDANDO_FORMA`, `INFORMANDO_VALOR`, `PROCESSANDO`, `CONFIRMADO`, `RECUSADO`, `INCONCLUSIVO`, `QUITADO`, `CANCELADO` (tentativa).

Regras S1:

- Só `CONFIRMADO` entra no total recebido / lista exibida.
- Recusa / inconclusivo não reduzem saldo.
- Valor ≤ em aberto; zero/negativo rejeitados.
- Repetição de modalidade permitida.
- `emCurso` impede concorrência na composição.
- `podeFinalizar` só com saldo ≈ 0 e confirmados > 0.

---

## 4. Feature flag e comportamento

| Flag | Comportamento |
|---|---|
| `pagamento_sequencial_pdv = false` (default) | Tela legada; botão **Pagamento Misto** presente; atalhos 1–6 |
| `pagamento_sequencial_pdv = true` | Nova tela; **sem** Misto; atalhos F5–F8; total / em aberto / lista |

Configuração: Centro de Configurações → card “PDV — Pagamento Sequencial”.  
PDV lê: `GET /api/configuracoes/pagamento_sequencial_pdv`.  
Não altera TEF global, gates ou permits.

---

## 5. Evidência visual da nova tela

Preview estático:

`docs/auditorias/TEF-PAGAMENTO-SEQUENCIAL-02/SEQ-02-S1-PREVIEW.html`

Evidência capturada (homologação complementar):

`docs/auditorias/TEF-PAGAMENTO-SEQUENCIAL-02/SEQ-02-S1-EVIDENCIA-UI.png`

Estrutura conforme especificação PO:

- Painel esquerdo azul: título “Recebimento da Venda”, subtítulo, total, valor em aberto, lista, progresso, % recebido.
- Painel direito: Dinheiro (F5), PIX (F6), Débito (F7), Crédito (F8), A Prazo, Cancelar (ESC).
- Sem botão Pagamento Misto.

---

## 6. Testes executados e resultados

Comando: `node --test tests/pdv/seq-02-s1-pagamento-sequencial.test.js`

| # | Caso | Resultado |
|---|---|---|
| 1 | Inicialização | PASS |
| 2 | Total original | PASS |
| 3 | Saldo inicial | PASS |
| 4 | Dinheiro confirmado | PASS |
| 5 | Atualização saldo | PASS |
| 6 | Repetição modalidade | PASS |
| 7 | Valor acima do saldo | PASS |
| 8 | Zero/negativo | PASS |
| 9 | Cancelar tentativa | PASS |
| 10 | Recusa sem reduzir saldo | PASS |
| 11 | Inconclusivo | PASS |
| 12 | Bloqueio com saldo pendente | PASS |
| 13 | Liberação saldo zerado | PASS |
| — | Unitário delega | PASS |
| — | Eletrônico parcial bloqueado | PASS |
| — | Prazo delega | PASS |
| 14 | Flag no config (default off) | PASS |
| 15 | Flag off preserva Misto | PASS |
| 16 | Regressão TEF/Destaxa/confirmar | PASS |
| 17 | Fluxo A/B preservado | PASS |
| 18 | Prazo preservado | PASS |
| — | UI/scripts/rota/centro | PASS |
| — | Export helper flag | PASS |

**Totais (entrega inicial):** 23 testes PASS.  
**Totais (homologação complementar):** 25 testes, **25 PASS**, 0 FAIL. Sem banco oficial, sem NativeHost/DLL/TEF real.

---

## 7. Regressões verificadas

| Fluxo | Verificação |
|---|---|
| Unitário (= total) | `DELEGAR_UNITARIO` → `selecionarPagamentoPDV` intacto |
| Dinheiro / PIX / Débito / Crédito unitários | Caminho legado via delegação |
| Crédito 1–12 | `PdvCreditoParcelas` ainda aberto no unitário |
| Prazo | `delegarPrazo` → `selecionarPagamentoPDV('prazo')` |
| A/B | `decidirFluxoRecebimentosAB` não modificado |
| Misto legado | Presente quando flag off |
| TEF motor | Funções TEF não reescritas |

---

## 8. Pendências

1. Multi-TEF real (S2) — eletrônico parcial ainda bloqueado com mensagem.
2. Adaptação `confirmarPagamentoTef` para N pagamentos (S3).
3. Screenshot runtime no PDV Electron com flag ON (preview HTML disponível).
4. Recuperação mid-split após crash (S5).
5. Desligar definitivamente código Misto após homologação completa.

---

## 9. Comparação legado × novo

| Aspecto | Legado (flag OFF) | Novo (flag ON) |
|---|---|---|
| Entrada | Formas + Misto | Formas sem Misto |
| Atalhos | 1–6 | F5–F8 (+ prazo / ESC) |
| Saldo / lista | Não | Sim |
| Modal valor | Só troco / misto lote | Sempre ao escolher forma |
| Unitário | Direto | Valor = total → mesmo fluxo |
| Parcial eletrônico | Via misto lote pós-composição | Bloqueado até S2 |
| Dinheiro parcial | Via misto | Confirmável na sequência |

---

## 10. Recomendação para S2

**SEQ-02-S2** (somente após auditoria do Tech Lead + OK do PO):

1. Liberar fatias eletrônicas via `processarPagamentoTEF` existente + prep TEF-28 + `novaOperacao`.
2. Persistência única `persistirVendaAguardandoTefPdv` no 1º eletrônico.
3. Recusa/timeout sem apagar confirmados; sem cobrança automática em inconclusivo.
4. Manter flag; sem migration; sem alterar Destaxa/CRT.

**Não iniciar S2 sem aprovação expressa.**

---

## Critérios de aceite S1

| Critério | Status |
|---|---|
| Nova tela conforme referência (painel azul + cartões F5–F8) | OK |
| Misto removido com flag ON | OK |
| Total / em aberto corretos | OK |
| Lista só confirmados | OK |
| Modal valor + validações | OK |
| Unitário pelo caminho atual | OK |
| Flag preserva legado | OK |
| Testes S1 (25/25 após homologação) | OK |
| Sem alteração indevida TEF/banco | OK |
| Sem multi-TEF / confirmar multi | OK |

---

## 11. Auditoria complementar de homologação (2026-12-10)

**Escopo:** verificação pós-entrega S1. Sem S2. Sem TX TEF/PIX/NativeHost/DLL/SEFAZ. Sem schema/gates/permits.

### 11.1 Arquivos inspecionados

| Arquivo | Achado |
|---|---|
| `frontend/pdv/js/pdvPagamentoSequencial.js` | Estados, saldo só com CONFIRMADO, bloqueio eletrônico parcial, `exportarPagamentosConfirmados` |
| `frontend/pdv/js/pdvRecebimentoSequencialUi.js` | Painel esquerdo + cartões F5–F8; sem Misto; modal valor |
| `frontend/pdv/js/pdv.js` | Flag → seq/legado; atalhos; delegação unitária; `finalizarComposicaoSequencialDinheiroPdv`; A/B intacto |
| `backend/services/configuracaoService.js` | `pagamento_sequencial_pdv` default `false`; persistência JSON |
| `backend/rotas/configuracoes.js` | `GET /pagamento_sequencial_pdv` |
| `frontend/erp/js/cds-centro-configuracoes.js` + `configuracoes.js` | Checkbox + save |
| `frontend/css/pdv.css` / `index.html` | Estilos e scripts |

### 11.2 Dinheiro parcial → fluxo existente (detalhe)

```
escolherForma('dinheiro') → INFORMANDO_VALOR
informarValor(v < total)
  → confirmarDinheiroOperador → operacao CONFIRMADO
  → lista / em aberto atualizados
… até podeFinalizar
finalizarComposicaoSequencialDinheiroPdv()
  → exportarPagamentosConfirmados()
  → pagamentosMistos = [{forma_pagamento, valor, parcelas}, …]  // só confirmados
  → formaPagamentoSelecionadaPDV = length>1 ? 'misto' : 'dinheiro'
  → pdvSessao = null
  → mostrarModalDecisaoFiscal()   // fluxo fiscal/gerencial LEGADO
  → executarFinalizacaoVenda usa pagamentosMistos / decidirFluxoRecebimentosAB
```

| Verificação | Resultado |
|---|---|
| Duplicidade | Não: export só `CONFIRMADO`; um `idLocal` por operação; sessão zerada após handoff |
| Saldo | `emAberto = total − soma(CONFIRMADO)`; recusa/inconclusivo não entram |
| `pagamentosMistos` | Contrato `{forma_pagamento, valor, parcelas}` compatível com finalização atual |
| Classificação F/G | Sem alteração MIDP/`calcularValorFiscalEfetivo`; decisão A/B permanece no fechamento legado |
| MIDP | Nenhuma chave/política MIDP tocada nesta sprint |

**Atenção (não bloqueante S1):** múltiplos dinheiros geram `forma=misto` + N linhas dinheiro — o caminho misto legado sem TEF (`normalizarPagamentosSemTef`) já cobre isso. `valorRecebidoDinheiroPDV` do modal de troco unitário **não** é preenchido nesse handoff; cupom/troco unitário seguem no caminho `DELEGAR_UNITARIO` → `mostrarModalTroco`.

### 11.3 Regressão da flag

| Cenário | Evidência |
|---|---|
| OFF (default) | `readConfig().pagamento_sequencial_pdv === false`; `isPagamentoSequencialPdvAtivado() === false`; UI legado + Misto |
| ON | Centro → checkbox; PDV `GET /configuracoes/pagamento_sequencial_pdv`; tela SEQ sem Misto |
| Alternância OFF↔ON | **Correção mínima homologação:** `abrirTelaPagamentoBalcao` força `forcarLeitura: true` e `limparSessaoPagamentoSequencialPdv()` ao ir para legado — evita residual de sessão/cache sem F5 |
| Persistência reinício | Chave gravada em `configuracoes.json` (ProgramData); default e persistido lidos `false` na inspeção local |

### 11.4 Validação visual (sem NativeHost/TEF/PIX)

- Ambiente: HTML gerado pelos **mesmos builders** da UI PDV (`PdvRecebimentoSequencialUi` + estado real), servido em `http://127.0.0.1:8765/preview` (sem Electron DLL/TEF).
- Evidência: `docs/auditorias/TEF-PAGAMENTO-SEQUENCIAL-02/SEQ-02-S1-EVIDENCIA-UI.png`
- Preview: `SEQ-02-S1-PREVIEW.html`

| Item | Status |
|---|---|
| Layout painel azul + cartões | OK (lado a lado em viewport ≥1280) |
| Cartões F5–F8, Prazo, ESC | OK; **sem** Pagamento Misto |
| Lista dinâmica (2× dinheiro confirmado) | OK |
| Valor em aberto / progresso | OK (R$ 100 → aberto R$ 75 após R$ 25) |
| IDs de operação | Visíveis (`seq-din-…`) |
| Electron PDV full runtime | Não acionado (restrição: sem abrir fluxo que possa tocar TEF); UI comprovada via builders oficiais |

### 11.5 Testes reexecutados

| Suite | Resultado |
|---|---|
| `tests/pdv/seq-02-s1-pagamento-sequencial.test.js` | **25/25 PASS** (inclui 2 casos novos: export mistos + limpeza residual) |
| `tests/tef/tef-mixed-payment-03-continuidade-ab.test.js` | PASS |
| `tests/tef/tef-fiscal-gate.test.js` | PASS |
| `tests/vendas/sprint-recebimentos-ab.test.js` | 2 falhas pré-existentes (TESTE 3/5: invariante TEF mock) — **não introduzidas pela S1** |
| `tests/vendas/venda-mista-pagamento-integral.test.js` | 1 falha pré-existente (TESTE 10: regex `timeout: 120000` no início de `pdv.js`) — **não introduzidas pela S1** |

### 11.6 Correção mínima aplicada nesta homologação

Apenas residual de flag/sessão (critério OFF↔ON):

- `limparSessaoPagamentoSequencialPdv()`
- releitura `forcarLeitura: true` a cada abertura da tela de pagamento

Sem alteração de contratos TEF, Destaxa, CRT, confirmar-tef, schema ou MIDP.

### 11.7 Pendências homologação

1. Screenshot runtime dentro do Electron PDV com flag ON (após OK operacional; ainda sem TEF).
2. Falhas pré-existentes A/B e `timeout:120000` — fora do escopo S1.
3. S2 bloqueada até Tech Lead + PO.

**S2 não iniciada. Aguardando auditoria do Tech Lead e autorização do PO.**
