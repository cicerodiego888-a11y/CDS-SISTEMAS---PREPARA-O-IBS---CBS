# TEF-22 — Auditoria READ-ONLY pós-CRT (venda 86 / TEF 14)

**Data:** 2026-12-01  
**Modo:** somente SELECT / leitura de logs  
**Banco:** `C:/ProgramData/MercantilFiscal/dados/mercadao.db`  
**Evidências:** `AUDIT-VENDA86-TEF14.json`, `AUDIT-DEEP-VENDA86.json`

---

## Resumo

A **persistência financeira da TEF-14** está alinhada à evidência visual (aprovada, R$ 1,00 débito, NSU 2904, autorização 211139, Visa/Userede, vínculo com venda 86).  
A **TEF-13** permanece `nao_realizada` e **não há pendências**.  
**Não há NFC-e/NF-e** emitida para a venda 86.

Porém a **venda 86 não está aguardando documento fiscal**: às **17:19:31** foi **cancelada** (motivo `apenas teste de venda`), cerca de **7 minutos** após a aprovação TEF (**17:12:32**). Por isso **não se declara homologação completa** do ciclo comercial/fiscal.

---

## Verificações

| # | Verificação | Resultado | Evidência |
|---|-------------|-----------|-----------|
| 1 | Venda 86 e TEF 14 existem | **OK** | `vendas.id=86`; `tef_transacoes.id=14` |
| 2 | Status financeiro TEF 14 aprovado | **OK** | `status=aprovado`; log `RETORNO: Transacao aprovada`; `DECISAO_RETRY: TEF_CONFIRMED_SUCCESS_NO_RETRY` |
| 3 | Vínculo bidirecional TEF ↔ venda | **OK** | `tef_transacoes.venda_id=86` e `vendas.tef_transacao_id=14` |
| 4 | Valor / débito / NSU / autorização | **OK** | valor `1`, tipo `cartao_debito`, NSU `2904`, autorização `211139`, bandeira `Visa`, adquirente `Userede` |
| 5 | Sem duplicidade TEF na venda 86 | **OK** | 1 TEF (`id=14`) para `venda_id=86`; 1 linha em `venda_pagamentos` (`tef_transacao_id=14`) |
| 6 | TEF 13 `nao_realizada` / sem NSU | **OK** | `status=nao_realizada`, `nsu=null`, `autorizacao=null`, `venda_id=83` |
| 7 | Pendências = 0 / bloqueio inativo | **OK** | `COUNT(status='pendente')=0` |
| 8 | Sem documento fiscal emitido | **OK** | `nfce_notas` e `nfe_notas` com `venda_id=86` → **0** linhas |
| 8b | Venda 86 aguardando documento fiscal | **FALHOU** | estado atual: `status=cancelada`, `cancelada=1`, `data_cancelamento=2026-12-01 17:19:31` — **não** aguarda fiscal |
| 9 | Trilha de conclusão comercial / auditoria | **PARCIAL** | TEF: aprovação registrada; Comercial: depois `auditoria.cancelar_venda` + `vendas_canceladas.motivo=apenas teste de venda` |

---

## Evidências principais

### TEF 14 (financeira)

```text
id=14  venda_id=86  status=aprovado  valor=1  tipo=cartao_debito
nsu=2904  autorizacao=211139  bandeira=Visa  adquirente=Userede  provedor=destaxa
criado_em=2026-12-01 17:12:07  atualizado_em=2026-12-01 17:12:32
comprovantes cliente/estabelecimento presentes (ciphertext)
```

Logs TEF 14 (trecho final):

```text
CICLO_CRT  Orquestração CRT Destaxa
RETORNO    Transacao aprovada
DECISAO_RETRY  TEF_CONFIRMED_SUCCESS_NO_RETRY
MRT06_LEASE    Resultado financeiro confirmado (sucesso)
```

Auditoria TEF:

```text
2302 tef/iniciar_pagamento  referencia_id=14
     {"venda_id":86,"tipo":"cartao_debito","valor":1,"aprovado":true,...}
```

### Venda 86 (comercial — estado atual)

```text
id=86  total=1  forma_pagamento=cartao_debito  tef_transacao_id=14
status=cancelada  cancelada=1  status_pagamento=quitada
data_cancelamento=2026-12-01 17:19:31
status_venda=ABERTA  origem=PDV  caixa_id/sessao=6  operador_id=1
```

Cancelamento:

```text
vendas_canceladas: venda_id=86 motivo="apenas teste de venda" usuario_id=1 @ 17:19:31
auditoria 2303: vendas/cancelar_venda  {"motivo":"apenas teste de venda",...}
```

Recebimento:

```text
venda_recebimentos id=83  tef_transacao_id=14  nsu=2904  autorizacao=211139
status=cancelado  (após cancelamento da venda)
```

### TEF 13 / exclusividade

```text
tef_transacoes id=13 status=nao_realizada nsu=null autorizacao=null venda_id=83
pendentes=0
```

### Fiscal

```text
nfce_notas WHERE venda_id=86 → 0
nfe_notas  WHERE venda_id=86 → 0
```

---

## Divergências

1. **Expectativa do enunciado:** venda 86 aguardando documento fiscal após modal de conclusão.  
   **Banco:** venda **cancelada** em 17:19:31 (motivo operacional de teste), ~7 min após aprovação TEF.  
2. **Assimetria pós-cancelamento:** TEF-14 permanece `aprovado` (sem estorno/cancelamento financeiro Destaxa nesta auditoria); a venda/recebimento foram cancelados localmente. Isso é **consistente com cancelamento comercial sem estorno TEF**, mas **não** equivale a “venda pronta para NFC-e”.  
3. Logs TEF não usam tipo literal `APROVADO`; a aprovação está em `RETORNO` + `TEF_CONFIRMED_SUCCESS_NO_RETRY` + status persistido `aprovado` — aceito como evidência suficiente.

---

## Conclusão

| Dimensão | Avaliação |
|----------|-----------|
| Consistência financeira TEF-14 vs evidência visual | **Consistente** |
| Vínculo TEF ↔ venda / sem duplicidade / TEF-13 / sem pendência | **Consistente** |
| Ausência de NFC-e/NF-e | **Confirmada** |
| Estado comercial “aguardando fiscal” | **Não confirmado** — venda **cancelada** após CRT |
| Homologação completa do ciclo comercial+fiscal | **Não declarar** |

**Veredito TEF-22:**  
**FINANCEIRO TEF OK · COMERCIAL PÓS-CRT DIVERGENTE (venda 86 cancelada) · NÃO DECLARAR HOMOLOGAÇÃO COMPLETA**

Próximo passo operacional (fora desta auditoria): se o objetivo for homologar emissão fiscal, repetir CRT em **nova venda não cancelada** e auditar novamente antes de emitir NFC-e.
