# TEF-HML-VALOR-01 — Remover teto fixo de R$ 1,00 na homologação Destaxa

**Status:** restrição de valor corrigida — **homologação NÃO declarada aprovada**  
**Data:** 2026-12-09  
**Escopo:** somente remoção do teto de 100 centavos; sem TX real, NativeHost, DLL, migration, commit ou push.

## 1. Causa raiz

O teto de **100 centavos (R$ 1,00)** era uma regra histórica de escopo (`VALOR_HOMOLOGACAO_CENTAVOS = 100`) aplicada como **igualdade estrita** em várias camadas do caminho de homologação Destaxa (não só no adapter).

Mensagem típica na UI vinha do bloqueio `DESTAXA_VALOR_NAO_PERMITIDO` / equivalentes TEF-27/28/53/harness quando `valorCentavos !== 100`.

Camadas afetadas (duplicação):

| Camada | Arquivo | Comportamento anterior |
|--------|---------|------------------------|
| Constantes | `destaxaConstantes.js` | `VALOR_HOMOLOGACAO_CENTAVOS=100` usado como teto |
| Adapter | `DestaxaRealAdapter.js` | rejeitava ≠ 100 |
| Política débito | `destaxaHomologacaoDebitoPolitica.js` | idem |
| TEF-53 | `destaxaHomologacaoTef53Decisao.js` | idem |
| TEF-28 | `destaxaHomologacaoTef28Ativacao.js` | consumir/sync CRT/PIX/encontrarPermit |
| TEF-27 | `destaxaHomologacaoTef27Permit.js` | pedido ≠ 100 |
| Harness | `destaxaHomologacaoCrtHarness.js` | valor fixo |
| PDV | `pdvTef28Homologacao.js` | `valorCentavos !== 100` → `usarTef28: false` |
| EST | `destaxaEstPdvService.js` | TEF original só R$ 1,00 |

**Escopo da regra:** exclusiva do caminho de **homologação Destaxa** (permits TEF-27/28, adapter real em `homologacao`). Não era regra comercial geral do PDV fora desse contexto.

## 2. Correção implementada

- Introduzidos `ehValorHomologacaoCentavosValido` / `mensagemValorHomologacaoInvalido`: centavos **inteiros positivos**, **sem teto artificial**.
- `VALOR_HOMOLOGACAO_CENTAVOS` permanece como **referência histórica / stamp inicial** dos slots (não como máximo).
- Consumo de permit TEF-28 **sincroniza** `slot`/`fase`/`capability` com o valor efetivo da cobrança.
- `encontrarPermitPagamentoIssuidoTef28` deixa de exigir igualdade com o stamp legado (ex.: 100).
- PDV deixa de desviar do fluxo TEF-28 quando valor ≠ R$ 1,00.
- Gates, permits, confirmação manual, `OPERACOES_REAIS_PERMITIDAS` e liberação operacional TEF-27 **inalterados**.

## 3. Arquivos alterados

- `backend/services/tef/destaxa/destaxaConstantes.js`
- `backend/services/tef/adapters/DestaxaRealAdapter.js`
- `backend/services/tef/destaxa/destaxaHomologacaoDebitoPolitica.js`
- `backend/services/tef/destaxa/destaxaHomologacaoTef53Decisao.js`
- `backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao.js`
- `backend/services/tef/destaxa/destaxaHomologacaoTef27Permit.js`
- `backend/services/tef/destaxa/destaxaHomologacaoCrtHarness.js`
- `backend/services/tef/destaxa/destaxaEstPdvService.js`
- `frontend/pdv/js/pdvTef28Homologacao.js`
- `tests/tef/tef-hml-valor-01-valores-variaveis.test.js` *(novo)*
- `tests/tef/tef-27-liberacao-restrita-homologacao.test.js`
- `tests/tef/tef-28-ativacao-restrita-homologacao.test.js`
- `tests/tef/tef-29-auditoria-caminho-est-tef28.test.js`
- `tests/tef/mrt-20-harness-homologacao.test.js`
- `docs/homologacao/tef/TEF-HML-VALOR-01/RELATORIO.md` *(este)*

## 4. Testes

Suíte isolada: `tests/tef/tef-hml-valor-01-valores-variaveis.test.js`

```
node --test --test-concurrency=1 tests/tef/tef-hml-valor-01-valores-variaveis.test.js
→ 12/12 pass
```

Cobertura: R$ 1,00 / 5,59 / 12,37 / 25,90 / 100,00; duas casas; rejeição 0/negativo/não-inteiro; consistência PDV↔backend↔`formatarValorDestaxa`; bloqueio sem confirmação manual; gate OFF; sem DLL.

Regressão pontual:

| Suíte | Resultado |
|-------|-----------|
| `tef-hml-valor-01-valores-variaveis.test.js` | **12/12 pass** |
| `mrt-20-harness-homologacao.test.js` | pass (valor variável + zero bloqueado) |
| `tef-27` smoke valor 559 | valor OK; execução ainda OFF |
| `tef-28-ativacao-restrita-homologacao.test.js` | 11 ok / 2 falhas pré-existentes (EST/PIX devolução `est_destaxa_chamado` / fluxo EST) — fora do escopo valor |

## 5. Confirmação — sem operação financeira real

- `DESTAXA_REAL_TRANSACTION_ENABLED=0` nos testes.
- Nenhuma chamada NativeHost/DLL/Client.
- `dll_chamada: false` nos caminhos TEF-28 exercitados.
- Sem migration, sem alteração de banco oficial, sem commit/push.

## 6. Pendências (fora do escopo desta sprint)

- **PIX-07 / PIX-loop / TEF-65:** mantêm âncora histórica em R$ 1,00 (recuperação de venda/caso específico) — não amplificados.
- Textos de UX/auditoria que ainda citam “R$1,00” em mensagens de rearme/reconciliação (cosmético).
- Stamp inicial dos slots continua 100 até o consumo/vínculo sincronizar o valor da cobrança.
- Homologação Destaxa **não** está aprovada — apenas a restrição de valor foi removida.
- Execução real de CRT/EST/PIX com valores variáveis depende de autorização operacional futura (permits + operador).
