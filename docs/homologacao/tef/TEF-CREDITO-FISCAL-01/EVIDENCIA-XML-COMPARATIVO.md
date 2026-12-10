# TEF-CREDITO-FISCAL-01 — XML comparativo (grupo `pag`)

Gerado por `montarPagamentos` (sem transmissão SEFAZ).

## Antes (causa raiz)

`montarPagamentos` emitia `detPag` **sem** `indPag`:

```xml
<detPag>
  <tPag>03</tPag>
  <vPag>100.00</vPag>
  <!-- card opcional -->
</detPag>
```

## Depois — crédito 3× estabelecimento

```xml
<detPag>
  <indPag>1</indPag>
  <tPag>03</tPag>
  <vPag>100.00</vPag>
  <!-- card inalterado quando TEF aprovado -->
</detPag>
```

## Depois — crédito à vista (1×)

```xml
<detPag>
  <indPag>0</indPag>
  <tPag>03</tPag>
  <vPag>50.00</vPag>
</detPag>
```

## Depois — débito / PIX / dinheiro

```xml
<detPag><indPag>0</indPag><tPag>04</tPag><vPag>…</vPag>…</detPag>
<detPag><indPag>0</indPag><tPag>17</tPag><vPag>…</vPag>…</detPag>
<detPag><indPag>0</indPag><tPag>01</tPag><vPag>…</vPag></detPag>
```

## Depois — misto (dinheiro + crédito 3×)

```xml
<detPag><indPag>0</indPag><tPag>01</tPag><vPag>40.00</vPag></detPag>
<detPag><indPag>1</indPag><tPag>03</tPag><vPag>60.00</vPag>…</detPag>
```

Ordem das tags: `indPag` → `tPag` → `xPag?` → `vPag` → `card?` (XSD `leiauteNFe_v4.00.xsd` YA).
