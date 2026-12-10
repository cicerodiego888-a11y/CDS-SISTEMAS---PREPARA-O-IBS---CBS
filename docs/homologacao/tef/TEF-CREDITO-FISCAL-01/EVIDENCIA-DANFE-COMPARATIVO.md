# TEF-CREDITO-FISCAL-01 — DANFE / térmico comparativo

## Antes

```
Cartão Crédito ................ R$ 100,00
```

(sem quantidade de parcelas)

## Depois — crédito parcelado 3×

```
PAGAMENTOS
CARTÃO CRÉDITO
PARCELAMENTO: 3x DE R$ 33,33
TOTAL PAGO ................... R$ 100,00
```

## Depois — crédito à vista

```
PAGAMENTOS
CARTÃO CRÉDITO ............... R$ 80,00
TOTAL PAGO ................... R$ 80,00
```

(sem linha PARCELAMENTO)

XML fiscal **não** recebe tags de quantidade de parcelas — só `indPag` + apresentação no cupom.
