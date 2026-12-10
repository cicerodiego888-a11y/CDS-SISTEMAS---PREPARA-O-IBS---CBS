# TEF-CREDITO-FISCAL-01 — `indPag` no XML + parcelamento no DANFE

**Data:** 2026-12-09  
**Tipo:** correção controlada fiscal + impressão  
**Sem** TX TEF · **Sem** SEFAZ · **Sem** Host/DLL · **Sem** gates/permits · **Sem** migration/banco · **Sem** commit/push

---

## 1. Causa raiz — ausência de `indPag`

| Camada | Achado |
|---|---|
| `xmlBuilder.montarPagamentos` | Emitia `<detPag><tPag>…</tPag><vPag>…</vPag>…` **sem** `<indPag>` |
| XSD `leiauteNFe_v4.00` | `indPag` existe em YA01b, **opcional** (`minOccurs=0`), valores `0`\|`1` |
| DANFE (pré CUPOM-01) | Só `forma + valor`; parcelas do TEF não chegavam ao cupom |

`tPag=03` (crédito) já estava correto; faltava o indicador à vista/a prazo e a linha de parcelamento na impressão.

---

## 2. Regra fiscal consultada

| Fonte | Conteúdo relevante |
|---|---|
| **MOC / leiaute NFe 4.00** (`backend/schemas/nfe_v4.00/leiauteNFe_v4.00.xsd`) | `indPag`: 0=à vista; 1=a prazo; opcional |
| **NT 2016.002** (origem do campo) / **NT 2023.004** | Grupo YA; `indPag` opcional; não confundir com quantidade de parcelas |
| **IN 87/2025 SEFAZ-CE** | Exige vinculação: `tPag`, `vPag`, `tpIntegra`, `CNPJ`, `cAut`, `idTermPag` quando aplicável — **não** lista `indPag` como obrigatório |
| Portaria MT 262/2023 (referência cruzada) | Mesma linha de vinculação; não substitui regra CE |

### Regra CDS adotada (conservadora)

| Situação | `indPag` |
|---|---|
| Crédito cartão com **parcelas > 1** (estabelecimento) | **1** (a prazo) |
| Crédito **1×** / débito / dinheiro / PIX | **0** (à vista) |
| Forma prazo / boleto / crédito loja | **1** |
| Override explícito `pagamento.indPag` | respeitado (`0`\|`1`) |

**Não** se assume que “todo crédito é a prazo”.  
**Não** se cria tag de quantidade de parcelas no XML (não existe no leiaute YA).  
Quantidade de parcelas permanece **só** no cupom/DANFE.

---

## 3. Persistência do parcelamento (sem migration)

| Dado | Onde fica |
|---|---|
| Quantidade de parcelas | `tef_transacoes.parcelas` (authorize) → JOIN no emissor (`tef_parcelas`) → hydrator → `pagamento.parcelas` |
| Valor total | `venda` / `venda_pagamentos` / `vPag` |
| Valor por parcela (exibição) | Calculado: `floor(total¢/N)/100` (última absorve resto) |
| Modalidade | `parcelas===1` → à vista; `>1` → parcelado estabelecimento |
| Espelho na venda | `idempotency_response_json.parcelas` na confirmação TEF (CUPOM-01) |

Reimpressão: usa JOIN + hydrator — **sem** nova consulta à DLL.

---

## 4. Arquivos modificados nesta sprint

| Arquivo | Mudança |
|---|---|
| `backend/services/fiscal/xmlBuilder.js` | `resolverIndPagDetPag` + emissão `<indPag>` antes de `<tPag>` |
| `backend/services/fiscal/danfe.js` | Seção `PAGAMENTOS` + `TOTAL PAGO` no HTML; labels em maiúsculas |
| `tests/fiscal/tef-credito-fiscal-01-indpag-danfe.test.js` | **Novo** |
| `docs/homologacao/tef/TEF-CREDITO-FISCAL-01/*` | Relatório + evidências |

Já existentes (TEF-CREDITO-CUPOM-01, preservados): hydrator, emissor JOIN, térmico parcelamento, espelho na confirmação.

---

## 5. Evidências

- `EVIDENCIA-XML-COMPARATIVO.md` — antes/depois do grupo `pag`
- `EVIDENCIA-DANFE-COMPARATIVO.md` — cupom com PARCELAMENTO + TOTAL PAGO

---

## 6. Testes

```text
node --test tests/fiscal/tef-credito-fiscal-01-indpag-danfe.test.js
             tests/fiscal/tef-credito-cupom-01-parcelamento.test.js
→ 25/25 OK
```

Regressão adicional executada nesta sessão (sem falha atribuível a indPag):

- `tests/fiscal/rc321-pix-grupo-pagamento-nfce.test.js`
- `tests/tef/tef-destaxa-51-54-cnpj-credenciadora.test.js`
- `tests/tef/rc323-persistencia-tef.test.js`

Cobertura pedida: 1×; 2/3/6/12×; débito; dinheiro; PIX; misto; arredondamento; hydrator/reimpressão; XML; DANFE; térmico.  
**Não** houve assinatura digital nem transmissão SEFAZ (restrito). Validação de assinatura permanece pendente de ambiente com certificado em sprint autorizada.

---

## 7. Pendências

1. **Assinatura + schema XSD completo** em XML NFC-e real (com cert) — fora do escopo (sem transmitir).  
2. **`idTermPag` / `CNPJReceb`** (IN 87) — não alterados nesta sprint; avaliar em sprint de vinculação CE.  
3. Coluna `venda_pagamentos.parcelas` — só com migration autorizada.  
4. Confirmação operacional PO se a UF CE exigir interpretação diferente de crédito parcelado vs `indPag=1` (hoje alinhado ao MOC).

---

## Critério de aceite (autoavaliação)

| Critério | Status |
|---|---|
| Sem regressão fiscal/operacional nos testes de pagamento | OK |
| XML com `indPag` na ordem XSD; `tPag`/`vPag`/`card` preservados | OK |
| Parcelamento visível no DANFE/térmico | OK |
| Crédito à vista / débito / dinheiro / PIX / misto | OK |
| Sem TX / SEFAZ / migration / gates | OK |
| Sprint **não** aprovada só por unitários — falta homologação física + assinatura | **Pendente operacional** |
