# TEF-PIX-2ND — Segunda cobrança PIX bloqueada

**Data:** 2026-12-09  
**Tipo:** remediação (ledger + elegibilidade de rearme; sem TX financeira neste sprint)  
**Sintoma PDV:** toast `SQLITE_ERROR: cannot start a transaction within a transaction` + modal “Pagamento TEF não iniciado” / reconciliação pendente.

---

## Diagnóstico

| Item | Estado |
|---|---|
| Venda #76 (1º PIX R$1,00) | `concluida` / `quitada`, TEF #43 `aprovado` |
| Slot `TEF27-PIX` após quitação | `PRONTO_REVERSAO`, PAGAMENTO `CONSUMED`/`CONFIRMADO`, DEVOLUCAO `ISSUED` |
| Bloqueio 2ª cobrança | PDV/backend exigiam devolução PIX antes do rearme → `TEF53_SLOT_INCONCLUSIVO_RECONCILIAR` |
| Venda #77 (R$10,50) | criada `aguardando_pagamento`, sem `tef_transacao_id` (TEF não iniciou) |
| `SQLITE_ERROR` nested TX | **não** aparece em `tef_logs`; provável TX órfã na conexão SQLite compartilhada |

---

## Correções

1. **Elegibilidade de rearme PIX** (`destaxaHomologacaoTef28Ativacao.js` + `pdvTef28Homologacao.js`): com `PRONTO_REVERSAO` + PAGAMENTO confirmado, rearma **sem** exigir devolução; bloqueia só `REVERSAO_EM_CURSO` / devolução em curso.
2. **Rearme ao vivo** (`rearmar-pix-pos-quitacao.js`): slot → `AGUARDANDO_VINCULO`, permit PAGAMENTO novo `ISSUED`, `vendaId=null`.
3. **BEGIN seguro** (`VendaAguardandoTefService.js`): se `BEGIN IMMEDIATE` falhar por TX aninhada, `ROLLBACK` + novo `BEGIN` (recupera TX órfã).
4. **Testes** `tests/tef/tef-28-rearme-cobranca-pos-quitacao.test.js` — 5/5 OK.

---

## Evidência pós-rearme

```json
{
  "sessao": "sessao_657875f387b807c06c0a76dc",
  "status": "ATIVA",
  "pix": {
    "estado": "AGUARDANDO_VINCULO",
    "vendaId": null,
    "pag": "ISSUED"
  }
}
```

Arquivos: `EVIDENCIA-REARME-PIX.json`, script `rearmar-pix-pos-quitacao.js`.

---

## Como retomar no PDV

1. Reiniciar o backend (`npm start`) para carregar o código novo.
2. Fechar o modal / F5 no PDV.
3. Em venda #77 (R$10,50) ou venda nova → **PIX TEF** novamente.
4. Confirmar liberação TEF-28 quando solicitado.

**Não** chama DLL/TX neste relatório; a cobrança real fica a cargo do operador no PDV.
