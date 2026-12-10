# TEF-CREDITO-FISCAL-02 — XML comparativo (grupo `card`)

Gerado por `montarPagamentos` / `buildNfceXml` (sem transmissão SEFAZ).

## Antes (FISCAL-01)

```xml
<card>
  <tpIntegra>1</tpIntegra>
  <CNPJ>12345678000190</CNPJ>
  <tBand>01</tBand>
  <cAut>AUTH91</cAut>
</card>
```

Sem `CNPJReceb` e sem `idTermPag`.

## Depois — crédito TEF com emitente + terminal explícito

```xml
<card>
  <tpIntegra>1</tpIntegra>
  <CNPJ>12345678000190</CNPJ>
  <tBand>01</tBand>
  <cAut>AUTH91</cAut>
  <CNPJReceb>65957340000150</CNPJReceb>
  <idTermPag>TERM-HML-01</idTermPag>
</card>
```

- `CNPJ` = credenciadora/instituição (inalterado).
- `CNPJReceb` = CNPJ do emitente/beneficiário (nunca a credenciadora).
- `idTermPag` só quando o pagamento/TEF já traz identificador explícito.

## Depois — crédito TEF sem terminal explícito

```xml
<card>
  <tpIntegra>1</tpIntegra>
  <CNPJ>…</CNPJ>
  <tBand>…</tBand>
  <cAut>…</cAut>
  <CNPJReceb>65957340000150</CNPJReceb>
</card>
```

`idTermPag` omitido (não inventado a partir de COM/pinpad/config).

## Depois — dinheiro

```xml
<detPag>
  <indPag>0</indPag>
  <tPag>01</tPag>
  <vPag>…</vPag>
</detPag>
```

Sem `card` / sem vinculação eletrônica.

## Ordem XSD (`leiauteNFe_v4.00`)

`tpIntegra` → `CNPJ?` → `tBand?` → `cAut?` → `CNPJReceb?` → `idTermPag?`
