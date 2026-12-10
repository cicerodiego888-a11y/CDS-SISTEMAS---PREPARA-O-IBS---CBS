# TEF-CREDITO-FISCAL-02 — Vinculação pagamentos eletrônicos (SEFAZ-CE)

**Data:** 2026-12-09  
**Tipo:** auditoria normativa + correção controlada + XSD/assinatura isolada  
**Sem** TX TEF · **Sem** SEFAZ · **Sem** Host/DLL · **Sem** gates/permits · **Sem** migration/banco · **Sem** commit/push

---

## 1. Relatório normativo (fontes oficiais)

| Fonte | Uso nesta sprint |
|---|---|
| **IN SEFAZ-CE nº 87/2025** (DOE 15/07/2025; texto consolidado sefazlegis) | Campos YA de vinculação; `idTermPag` “quando for o caso”; **não** lista `CNPJReceb` no Art. 1º II |
| **IN SEFAZ-CE nº 142/2025** | Altera IN 87: `tPag=91` + ECONF (pagamento posterior); cronograma Grupo 1/2 — **não** muda tags `idTermPag`/`CNPJReceb` |
| **IN SEFAZ-CE nº 66/2026** | Prorroga Grupo 3 → 03/11/2026; exclusão destinatário ICMS — **não** muda preenchimento YA |
| **MOC / leiaute NFe 4.00** (`backend/schemas/nfe_v4.00/leiauteNFe_v4.00.xsd`) | Grupo `card`: `CNPJReceb` e `idTermPag` **opcionais** (`minOccurs=0`); ordem após `cAut` |
| **NT 2020.006** (tabela `tPag`) | Códigos 03/04/17 citados pela IN 87 |
| Portaria MT / outras UFs | **Não** transportadas como regra CE |

### Art. 1º II — tags no XML (IN 87)

| Tag | Obrigatoriedade CE (eletrônico integrado) |
|---|---|
| `tPag` | Obrigatório |
| `vPag` | Obrigatório |
| `tpIntegra` | Obrigatório (=1) |
| `CNPJ` (instituição/adquirente) | Obrigatório |
| `cAut` | Obrigatório (PIX: endToEndId — §3º) |
| `idTermPag` | **Condicional** — “quando for o caso” (II,f); espelha Art.1 I(d) no comprovante |
| `CNPJReceb` | **Não listado** no Art.1 II; existe no XSD como opcional (“beneficiário”) |
| `CNPJPag` / `UFPag` | Só §5º — pagamento em estabelecimento **diverso** do emissor |

**Não inventar tags.** Não assumir obrigatoriedade de `CNPJReceb` por analogia a outras UFs.

---

## 2. Matriz de obrigatoriedade por modalidade (CE)

| Modalidade | `tPag` | `tpIntegra` | `CNPJ` | `cAut` | `CNPJReceb` (XSD) | `idTermPag` (IN 87) |
|---|---|---|---|---|---|---|
| Crédito TEF (à vista / parcelado) | 03 | 1 | adquirente | auth | opcional (beneficiário) | quando houver terminal identificável |
| Débito TEF | 04 | 1 | adquirente | auth | opcional | idem |
| PIX dinâmico TEF | 17 | 1 | instituição | e2eid | opcional | idem |
| Dinheiro | 01 | — | — | — | — | — |
| Misto | por `detPag` | só nos eletrônicos | só nos eletrônicos | só nos eletrônicos | só nos eletrônicos | só se identificador existir |
| POS não integrado | 03/04/17 | 2 | conforme dados | conforme dados | opcional | quando for o caso |

---

## 3. Diagnóstico CDS (antes da correção)

| Camada | Achado |
|---|---|
| `xmlBuilder.montarPagamentos` | Emitia `tpIntegra`/`CNPJ`/`tBand`/`cAut`; **não** emitia `CNPJReceb` nem `idTermPag` |
| `buildNfceXml` | Tinha `config.cnpj` (emitente) mas **não** passava ao montador de `pag` |
| `DestaxaRealAdapter` | Persiste `cnpj_credenciadora`, NSU, autorização, `portaCom` no payload de ambiente — **não** devolve `idTermPag` fiscal persistido |
| `tefConfigService` | Tem `terminalCodigo` / `pinpadCodigo` — **não** são o identificador fiscal do terminal V$Pague (evidência Destaxa: CDS não deriva terminal lógico de PDV/caixa) |
| Hydrator TEF | Sem campos `idTermPag` / `cnpj_recebedor` |
| Assinatura | `signer.js` + `validarXmlFiscal` já existiam; XSD usava só `python/lxml` (indisponível neste host Windows Store stub) |

### Dados já existentes (não propor campos fictícios)

- CNPJ emitente (`config.cnpj`) → candidato real a **beneficiário** (`CNPJReceb`).
- CNPJ credenciadora TEF → permanece em `card/CNPJ` (**nunca** em `CNPJReceb`).
- Identificador de terminal fiscal → **ainda não** disponível de forma comprovada no fluxo TEF→pagamento.

---

## 4. Correção controlada

| Decisão | Motivo |
|---|---|
| Emitir `CNPJReceb` = emitente (14 dígitos) ou override explícito no pagamento | Beneficiário conhecido; XSD opcional; **proibido** usar CNPJ da credenciadora |
| Emitir `idTermPag` **somente** se já vier em `pagamento`/`tef` (`idTermPag`, `id_terminal_pagamento`, …) | IN 87 “quando for o caso”; sem inventar COM/pinpad/terminalCodigo |
| `cAut` até 128 chars (limite XSD) | PIX e2eid; antes truncava a 20 |
| Fallback XSD `.NET System.Xml.Schema` | Validação local sem python/lxml |
| **Não** alterar contrato CRT Destaxa | Fora do escopo comprovado |

---

## 5. Arquivos alterados

| Arquivo | Mudança |
|---|---|
| `backend/services/fiscal/xmlBuilder.js` | `resolverCnpjRecebDetPag`, `resolverIdTermPagDetPag`; emissão ordenada; contexto emitente em `buildNfceXml` |
| `backend/services/fiscal/validarXmlFiscal.js` | Fallback XSD PowerShell/.NET |
| `tests/fiscal/tef-credito-fiscal-02-vinculacao-ce.test.js` | **Novo** — modalidades + XSD + assinatura isolada |
| `docs/homologacao/tef/TEF-CREDITO-FISCAL-02/*` | Relatório + evidências |

---

## 6. XML comparativo / evidências

- `EVIDENCIA-XML-COMPARATIVO.md`
- `evidencias/01-xml-nfce-sem-assinatura.xml`
- `evidencias/02-xsd-pre-assinatura.json` → `XSD_OK_SEM_ASSINATURA` (faltam Signature/infNFeSupl — esperado)
- `evidencias/03-xml-nfce-assinada-isolada.xml`
- `evidencias/04-digest-value.txt`
- `evidencias/05-xsd-pos-assinatura.json` → `XSD_OK` (`ferramenta: dotnet/System.Xml.Schema`)

**Não** houve transmissão à SEFAZ. Certificado do teste: RSA autofirmado isolado (não A1 de produção).

---

## 7. Testes

```text
node --test tests/fiscal/tef-credito-fiscal-02-vinculacao-ce.test.js
             tests/fiscal/tef-credito-fiscal-01-indpag-danfe.test.js
             tests/fiscal/tef-credito-cupom-01-parcelamento.test.js
→ 35/35 OK (10 FISCAL-02 + 14 FISCAL-01 + 11 CUPOM-01)
```

Cobertura pedida: crédito à vista; parcelado; débito; dinheiro; PIX; misto; campos presentes/ausentes; XSD; assinatura/integridade; regressão sprints anteriores.

---

## 8. Pendências (informação externa / operacional)

1. **Mapeamento Destaxa → `idTermPag`:** qual identificador o V$Pague/Identificar devolve e deve ir ao XML; persistir em `tef_transacoes`/pagamento sem inventar a partir de `portaCom`/`pinpadCodigo`.
2. **Certificado A1 autorizado** em ambiente isolado de homologação (evidência atual usa chave RSA de teste).
3. **Homologação física CE** / cartilha item terminal — confirmar se a SEFAZ-CE exige `idTermPag` sempre que houver pinpad TEF.
4. **`CNPJPag`:** só quando pagamento em estabelecimento diverso — cenário não coberto no PDV atual.

---

## Critério de aceite (autoavaliação)

| Critério | Status |
|---|---|
| Fontes oficiais CE + XSD consultados; sem inventar tags/UF | OK |
| Matriz de obrigatoriedade documentada | OK |
| Sem preencher `CNPJReceb` com credenciadora; sem inventar `idTermPag` | OK |
| Preservados `tPag`/`vPag`/`indPag`/`tpIntegra`/`CNPJ`/`tBand`/`cAut` + CRT | OK |
| XSD local comprovado (pré/pós) + assinatura isolada com DigestValue | OK (ferramenta .NET; cert teste) |
| Sem TX TEF / SEFAZ / migration / gates / commit | OK |
| Conformidade fiscal **completa** perante SEFAZ-CE com A1 + terminal real | **Não declarada** — pendências §8 |
