# TEF-CREDITO-CUPOM-01 — Evidências de impressão (geradas em teste)

Sem SEFAZ / sem TX real. Trechos produzidos por `montarLinhasPagamentoCupom` + `DanfeTermicoRenderer`.

## Crédito à vista (1x) — inalterado

```
Cartão Crédito: R$ 99,99
```

## Crédito 3x (R$ 100,00)

```
CARTÃO CRÉDITO
PARCELAMENTO: 3x DE R$ 33,33
```

## Crédito 12x (R$ 120,00)

```
CARTÃO CRÉDITO
PARCELAMENTO: 12x DE R$ 10,00
```

## Débito / PIX / Dinheiro (regressão)

Sem linha `PARCELAMENTO` — mantém `Forma: R$ …`.
