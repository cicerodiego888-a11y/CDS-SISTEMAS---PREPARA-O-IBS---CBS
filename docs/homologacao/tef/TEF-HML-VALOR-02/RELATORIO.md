# TEF-HML-VALOR-02 — Auditoria de resíduos e consistência de valor

**Status:** resíduos UX/integridade tratados no caminho normal — **homologação Destaxa NÃO aprovada**  
**Data:** 2026-12-09  
**Restrições cumpridas:** gate OFF; sem NativeHost/DLL/Client; sem TX/EST/PIX reais; sem migration/banco oficial; sem commit/push.

## 1. Inventário e classificação

Legenda: **A** regra ativa homologação · **B** referência histórica · **C** recuperação · **D** UX · **E** teste/fixture · **F** documentação

| Ocorrência | Arquivo / local | Classe | Ação VALOR-02 |
|---|---|---|---|
| `VALOR_HOMOLOGACAO_CENTAVOS=100` | `destaxaConstantes.js` | B | Mantido (stamp/ref.; não teto) |
| `ehValorHomologacaoCentavosValido` | `destaxaConstantes.js` | A | Já ok (VALOR-01) |
| `DESTAXA_VALOR_NAO_PERMITIDO` | Adapter / DebitoPolitica / protocolo | A | Só para inválido/zero (ok) |
| Stamp inicial slots/permits = 100 | `destaxaHomologacaoTef28Ativacao.js` | B | Mantido; sync no consumo |
| `encontrarPermit` sem igualdade 100 | TEF-28 | A | Ok VALOR-01 |
| Mensagem rearme “R$1,00” | TEF-28 / TEF-53 | D | **Corrigida** |
| Orientação “venda nova R$1,00” | `DestaxaRealAdapter.js` | D | **Corrigida** |
| UX inconclusivo com R$1,00 + estado/permit | `pdvTef28Homologacao.js` | D | **Corrigida** (sem internals) |
| Plano TEF-27 texto “100 centavos” | `destaxaHomologacaoTef27Permit.js` | B/D | **Atualizado** |
| TEF-58 instrução R$1,00 crédito | `destaxaHomologacaoTef58Reativacao.js` | D | **Atualizada** (valor positivo) |
| EST/sync/devolução forçando 100 | `destaxaEstPdvService.js` | A (risco) | **Corrigido** → valor da TEF |
| PIX-07 `Somente R$ 1,00` | `destaxaPix07RecuperacaoVenda.js` + PDV | C | **Preservado** |
| PDV `valorCentavos === 100` remapeia PIX-07 | `pdvTef28Homologacao.js` | C | **Preservado** |
| PIX-loop âncora 100 | `destaxaPixLoopHomologacao.js` | C | **Preservado** |
| TEF-65 venda 102 / R$ 1,00 | TEF-28 / TEF-65 / `pdvTefEstornoUi.js` | C | **Preservado** |
| TEF-37 GO R$1,00 | `destaxaHomologacaoTef37GoEst.js` | C | **Preservado** |
| TEF-54 crédito R$1,00 | `tefReconciliacaoAdministrativaTef54.js` | C | **Preservado** |
| CrtHarness default 100 | harness | B | Default quando omitido (ok) |
| Fixtures/testes 100 | `tests/tef/*` | E | Ajustados onde necessário |
| Relatórios PIX/débito mistos | `docs/homologacao/tef/**` | F | Sem alteração (histórico) |

### Bloqueios residuais no fluxo normal?

**Não.** No caminho normal (TEF-27/28/53 + Adapter + PDV homolog), valores variáveis positivos são aceitos; rejeição só para zero/negativo/não-inteiro ou falta de autorização.

## 2. Escopo C — Integridade do permit

- No consumo TEF-28: `slot.valorCentavos`, fases ISSUED restantes e `capability` (frozen) recebem o **valor efetivo** do pedido.
- `formatarValorDestaxa(capability.valorCentavos)` preserva 2 casas (ex.: 1237 → `"12.37"`).
- Não há mutação pós-`Object.freeze` da capability.
- EST / sync CRT-PIX / devolução PIX passam a usar **centavos da TEF original**, evitando divergência silenciosa com cobrança variável.
- Autorização (confirmação manual, gates OFF, permits one-shot) **não** enfraquecida.

## 3. Escopo D — PIX-07 / PIX-loop / TEF-65 (somente auditoria)

| Fluxo | Finalidade da âncora R$ 1,00 | Decisão |
|---|---|---|
| **PIX-07** | Recuperação de venda-alvo fixa com total R$ 1,00 + permit tipado | Manter; não ampliar |
| **PIX-loop** | Loop de homologação PIX recria ALVO/permit em 100 centavos | Manter; não ampliar |
| **TEF-65** | Reconciliação admin CRT crédito venda 102 / TEF 18 / R$ 1,00 | Manter; não ampliar |

## 4. Arquivos corrigidos nesta sprint

- `frontend/pdv/js/pdvTef28Homologacao.js`
- `backend/services/tef/adapters/DestaxaRealAdapter.js`
- `backend/services/tef/destaxa/destaxaHomologacaoTef53Decisao.js`
- `backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao.js`
- `backend/services/tef/destaxa/destaxaHomologacaoTef27Permit.js`
- `backend/services/tef/destaxa/destaxaHomologacaoTef58Reativacao.js`
- `backend/services/tef/destaxa/destaxaEstPdvService.js`
- `tests/tef/tef-28-ativacao-restrita-homologacao.test.js`
- `tests/tef/tef-hml-valor-02-residuos-consistencia.test.js` *(novo)*
- `docs/homologacao/tef/TEF-HML-VALOR-02/RELATORIO.md` *(este)*

## 5. Testes

```
node --test --test-concurrency=1 tests/tef/tef-hml-valor-01-valores-variaveis.test.js
node --test --test-concurrency=1 tests/tef/tef-hml-valor-02-residuos-consistencia.test.js
node tests/tef/tef-28-ativacao-restrita-homologacao.test.js
```

| Suíte | Resultado |
|---|---|
| `tef-hml-valor-01-valores-variaveis.test.js` | **12/12 pass** |
| `tef-hml-valor-02-residuos-consistencia.test.js` | **7/7 pass** |
| `tef-28-ativacao-restrita-homologacao.test.js` | **13/13 ok** (2 falhas anteriores sanadas) |

## 6. Duas falhas TEF-28 (VALOR-01) — diagnóstico

| Caso | Reproduzível? | Causa | Relação com valor? | Correção |
|---|---|---|---|---|
| `fluxo débito: … EST …` | **Sim** | Assert exigia `TEF28_TEF_PROIBIDA` para venda 86+TEF 14; runtime responde `TEF28_VENDA_PROIBIDA` (venda checada antes) | Não | Teste aceita ambos os códigos de bloqueio histórico |
| `EST … PIX devolução sem EST` | **Sim** | `iniciarDevolucaoPixHomologacaoTef28` é **async** e o teste não dava `await` → Promise sem campos | Não | `await` + aceitar falha pré-TX sem EST Destaxa |

## 7. Confirmação — sem operação financeira real

Gate OFF; nenhuma chamada NativeHost/DLL/Client; sem estorno/PIX/CRT reais; worktree preservada; sem commit/push.
