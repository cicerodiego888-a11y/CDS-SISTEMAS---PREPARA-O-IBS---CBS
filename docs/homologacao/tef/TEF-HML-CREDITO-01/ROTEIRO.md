# TEF-HML-CREDITO-01 — Roteiro operacional (crédito físico Destaxa)

**Uso:** somente **após** autorização PO + rearme do slot `TEF27-CREDITO` + sessão TEF-28 ATIVA.  
Este arquivo **não** executa TX; é checklist para o operador.

---

## Valores mínimos (CDS — `TefFiscalValidator`)

| Parcelas | Valor mínimo da venda | Motivo |
|---|---|---|
| 1× | ≥ R$ 1,00 (prático ≥ R$ 10,00) | `VALOR_MINIMO_TRANSACAO`; regra tipo crédito declara R$10 |
| 2× | ≥ **R$ 20,00** | `LIMITE_VALOR_PARCELAMENTO['2x']` + R$10/parcela |
| 3× | ≥ **R$ 30,00** | idem 3× |
| 6× | ≥ **R$ 60,00** | idem 6× |
| 12× | ≥ **R$ 120,00** | idem 12× + R$10/parcela |

Sugestão prática: usar **valores distintos** e ≥ ao mínimo de cada linha (facilita conciliação).

---

## Entrada CRT esperada (adapter)

| # | Modalidade UI | Parcelas | `entrada` Destaxa (campos-chave) |
|---|---|---|---|
| T01 | Crédito à vista | 1 | `Credito` + `A vista` + `transacao_valor` |
| T02 | Estabelecimento | 2 | `Credito` + `Parcelado` + `transacao_parcela=2` + `financiado=Estabelecimento` |
| T03 | Estabelecimento | 3 | idem `parcela=3` |
| T04 | Estabelecimento | 6 | idem `parcela=6` |
| T05 | Estabelecimento | 12 | idem `parcela=12` |

Sem juros no CDS. Sem Administradora.

---

## Passo a passo (cada teste T01–T05)

1. Confirmar PinPad em **COM5** (luz/USB) e Client V$Pague em execução.  
2. PDV: **venda nova** BALCÃO com valor ≥ mínimo da tabela.  
3. Pagamento → **Crédito** → modal parcelas → escolher **Nx** do teste → Confirmar.  
4. Decisão fiscal conforme operação.  
5. Liberação TEF-53 → **Sim**.  
6. No pinpad: cartão → senha → aguardar aprovação.  
7. Após quitação: anotar coleta (abaixo); confirmar rearme automático do slot (ou rearmar antes do próximo).  
8. Repetir para o próximo Nx.

---

## Ficha de coleta (preencher na execução)

| Campo | T01 1× | T02 2× | T03 3× | T04 6× | T05 12× |
|---|---|---|---|---|---|
| Data/hora | | | | | |
| Venda id / código | | | | | |
| Valor (R$) | | | | | |
| Parcelas | 1 | 2 | 3 | 6 | 12 |
| TEF id | | | | | |
| NSU | | | | | |
| Autorização | | | | | |
| Status TEF | | | | | |
| Comprovante 1ª via | □ | □ | □ | □ | □ |
| Comprovante 2ª via | □ | □ | □ | □ | □ |
| Slot pós-quitação | | | | | |
| Observação pinpad/99 | | | | | |

### Onde achar no sistema

- PDV / ERP: venda quitada + recibimento TEF.  
- Banco: `tef_transacoes` (`nsu`, `autorizacao`, `valor`, `parcelas`, comprovantes).  
- Logs Client: `C:\VBI\V$Pague\Client\logs\` (não apagar).  
- Evidência adapter (se capturada em prep): `checks.crt.input`.

---

## Critérios de sucesso por teste

- CRT inicia sem erro de configuração / PinPad.  
- Pinpad conclui com aprovação (`00`).  
- NSU + autorização gravados.  
- `parcelas` na `tef_transacoes` = quantidade escolhida no modal.  
- Comprovantes persistidos (cliente + estabelecimento).  
- Venda comercial quitada.  
- Slot crédito rearmável para o próximo teste.

---

## Falhas comuns

| Sintoma | Ação |
|---|---|
| “pagamento… pendente de reconciliação” | Slot CONSUMED — rearmar `TEF27-CREDITO` |
| Valor mínimo parcelamento | Aumentar total da venda (tabela acima) |
| PinPad não detectado / porta | Conferir COM5 vs COM3/4 fantasma |
| Sessão TEF-28 inativa | Reativar TEF-28 (sprint de ativação) |
| Client pede forma/financiador (99) | Inesperado se PROTOCOLO-01 ativo — anotar `saida` 99 e versão do Electron |
