# TEF-CREDITO-UI-01 — Modal simples de parcelas no crédito

**Data:** 2026-12-09  
**Tipo:** UI PDV + testes isolados (sem TX / Host / DLL / gates)

---

## Arquivos modificados / criados

| Arquivo | Ação |
|---|---|
| `frontend/pdv/js/pdvCreditoParcelas.js` | **Novo** — cálculo em centavos + modal Bootstrap |
| `frontend/pdv/index.html` | Inclui o script antes de `pdv.js` |
| `frontend/pdv/js/pdv.js` | Abre modal ao clicar Crédito; passa `parcelas` ao TEF |
| `tests/pdv/tef-credito-ui-01-parcelas.test.js` | **Novo** — testes isolados |
| `docs/homologacao/tef/TEF-CREDITO-UI-01/LACUNAS-DESTAXA.md` | Lacunas protocolo Destaxa |
| `docs/homologacao/tef/TEF-CREDITO-UI-01/RELATORIO.md` | Este relatório |

---

## Comportamento

1. Operador clica **Crédito** em `selecionarPagamentoPDV('cartao_credito')`.  
2. Abre modal: seletor **1x–12x** (padrão **1x**), total da venda, resumo `Nx de R$ …` atualizado no `change`.  
3. **Confirmar** (só com quantidade válida) → grava `parcelasCreditoSelecionadasPDV` → `mostrarModalDecisaoFiscal()` (fluxo anterior).  
4. **Cancelar** / fechar → volta `abrirTelaPagamentoBalcao()`, parcelas = 1.  
5. Na cobrança TEF simples, `obterParcelasParaTefPdv` envia a quantidade ao `processarPagamentoTEF` (antes era sempre `1`).  
6. Pagamento misto **não** foi alterado (já tinha `#parcelasCreditoMisto`).

Regras: 1x = à vista; 2–12x = parcelado estabelecimento; sem juros; total em centavos com soma exata; sem administradora.

---

## Testes

```text
node tests/pdv/tef-credito-ui-01-parcelas.test.js
```

Cobertura: padrão 1x; 2/3/6/12x; divisão não exata; cancelar; confirmar; regressão estática à vista; script order no HTML.

---

## Crédito à vista preservado

- Modal inicia em **1x**.  
- Confirmar 1x segue o mesmo caminho fiscal/TEF de antes, com `parcelas: 1`.  
- Débito / Pix / outras formas não passam pelo modal.

---

## Lacunas Destaxa / homologação

Ver `LACUNAS-DESTAXA.md`. Pendente: CRT real com N parcelas e eventual envio de `transacao_parcela` / `transacao_financiado` em sprint própria.

---

## Restrições

Sem TX reais, sem gates/permits/allowlist, sem DB/migrations, sem commit/push.
