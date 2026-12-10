# TEF-CREDITO-PROTOCOLO-01 — Crédito parcelado estabelecimento (contrato CRT → DLL)

**Data:** 2026-12-09  
**Escopo:** montagem do parâmetro `entrada` de `iniciaTransacaoDestaxa` (CRT)  
**Não** executa TX real · **Não** inicia Client/NativeHost/DLL · **Não** altera gates/permits/allowlist operacional · **Não** altera banco/migrations · **Sem** commit/push

---

## 1. Diagnóstico

### 1.1 Fluxo CRT (inalterado na orquestração)

```
PDV processarPagamentoTEF(..., parcelas)
  → POST /tef/pagar
  → DestaxaRealAdapter.prepararAutorizacao
  → buildCrtInput({ valorCentavos, tipoPdv, parcelas })
  → iniciaTransacaoDestaxa(operacao=CRT, entrada=…)
```

### 1.2 Documentação oficial utilizada

| Fonte | Uso |
|---|---|
| `docs/homologacao/tef/DESTAXA-PIX-03/_rtf-plain.txt` (DLL Destaxa **1.83**) | Nomes/valores oficiais de `entrada` |
| Exemplo RTF CRT parcelado | `transacao_pagamento=Parcelado;transacao_parcela=2;transacao_financiado=Estabelecimento;transacao_tipo_cartao=Credito;transacao_valor=99.99` |
| RTF — retorno `99` | Client pode solicitar parcelas/forma se omitidos na entrada; loop `continuaTransacaoDestaxa` |
| ACBr `TEFDestaxaComum` (referência cruzada) | Literais `Estabelecimento` / `Administradora` |

### 1.3 Campos oficiais (confirmados no RTF)

| Campo | Tipo / formato | Valores |
|---|---|---|
| `transacao_parcela` | quantidade de parcelas (inteiro na string `chave=valor`) | Ex.: `2` |
| `transacao_financiado` | quem financia; **somente** se `transacao_pagamento=Parcelado` | `Estabelecimento` \| `Administradora` |

**Antes desta sprint:** CDS enviava só `Credito` + `A vista`\|`Parcelado` + valor — **sem** parcela/financiado.

---

## 2. Implementação

### Comportamento

| `parcelas` | Entrada CRT |
|---|---|
| `1` ou omitido (crédito) | **Idêntico ao anterior:** `Credito` + `A vista` + valor — **sem** `transacao_parcela` / `transacao_financiado` |
| `2`…`12` (crédito) | `Credito` + `Parcelado` + `transacao_parcela=<n>` + `transacao_financiado=Estabelecimento` + valor original |
| Inválido (0, 13, 1.5, texto…) | Lança `DESTAXA_PARCELAS_CRT_INVALIDAS` |
| `financiado=Administradora` | Lança `DESTAXA_FINANCIADO_ADMINISTRADORA_NAO_IMPLEMENTADO` |

- Tipo permanece `Credito`; valor = venda (centavos → `transacao_valor` com 2 casas).  
- **Sem** juros no CDS.  
- **Sem** parcelamento administradora.

### Arquivos modificados

| Arquivo | Mudança |
|---|---|
| `backend/services/tef/destaxa/destaxaProtocolo.js` | `buildCrtInput` envia parcela/financiado; validação 1–12; constantes financiador |
| `backend/services/tef/destaxa/destaxaConstantes.js` | `CAMPOS_ENTRADA_CRT_DOCUMENTADOS` + `FINANCIADORES_CRT_DOCUMENTADOS` |
| `backend/services/tef/adapters/DestaxaRealAdapter.js` | Evidência em `checks.crt`: `parcelas`, `transacaoParcela`, `transacaoFinanciado` |
| `tests/tef/tef-credito-protocolo-01-crt-parcelado-estabelecimento.test.js` | **Novo** |
| `docs/homologacao/tef/TEF-CREDITO-UI-01/LACUNAS-DESTAXA.md` | Atualizado (lacuna protocolo fechada) |

### Evidência montada (CDS)

Ver `EVIDENCIA-CRT-ENTRADAS.json`. Exemplo 2×:

```
transacao_valor=99.99;transacao_tipo_cartao=Credito;transacao_pagamento=Parcelado;transacao_parcela=2;transacao_financiado=Estabelecimento
```

(Ordem de chaves CDS: valor → tipo → forma → parcela → financiado. O RTF não exige ordem.)

---

## 3. Testes

| Suite | Resultado |
|---|---|
| `tests/tef/tef-credito-protocolo-01-crt-parcelado-estabelecimento.test.js` | **14/14 OK** |
| `tests/tef/mrt-50-73-crt-literal-debito.test.js` | **9/9 OK** (regressão débito + crédito literal) |

Cobertura: 1× à vista; 2/3/6/12× estabelecimento; rejeição inválida; Administradora; regressão débito; parse 99 de forma de pagamento (documental).

---

## 4. Retorno 99

Com parcela + financiado na `entrada`, o Client **tende** a não pedir forma/financiador. O RTF ainda exige o loop 99 para outras ações (cartão, senha, mensagens). Se os campos forem omitidos, o fluxo documentado pode pedir `Forma de Pagamento` (`1-A vista;2-Financ.Adm.;3-Financ.Loja`).

---

## 5. Pendências

1. Homologação **CRT real** no pinpad (1× e N× estabelecimento) — fora deste sprint.  
2. Parcelado **Administradora** — deliberadamente não implementado.  
3. Auditoria TEF-CREDITO-AUDIT-01 ainda marca administradora como ausente (correto).

---

## Critério de aceite

**Atendido:** CDS monta o contrato de crédito parcelado pelo estabelecimento conforme RTF 1.83, preserva crédito à vista e débito, sem operações reais.
