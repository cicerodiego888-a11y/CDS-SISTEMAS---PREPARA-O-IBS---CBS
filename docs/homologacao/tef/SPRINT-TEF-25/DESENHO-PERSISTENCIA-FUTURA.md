# TEF-25 — Desenho técnico da persistência futura do EST

**Status:** desenho apenas — **não aplicado** (sem migração, sem escrita no banco oficial).

## Objetivo

Quando o EST real for homologado e `estornoComercialHabilitadoNoCds=true`, persistir o ciclo de forma auditável vinculando:

- venda original (`venda_id`);
- TEF original (`tef_transacao_id`);
- tentativa/resultado EST.

## Proposta

### 1. `tef_transacoes` (TEF original)

Atualizar `payload_retorno` (JSON) com bloco `estorno`:

```json
{
  "estorno": {
    "solicitado_em": "ISO-8601",
    "estado": "ESTORNO_CONFIRMADO|ESTORNO_SOLICITADO|...",
    "financialState": "UNCHANGED|CANCELLED",
    "cancelConfirmed": false,
    "nsu_original": "...",
    "autorizacao_original": "...",
    "nsu_estorno": null,
    "comprovantes_refs": [],
    "passos": [],
    "vinculo": {
      "tef_transacao_id_original": 14,
      "venda_id": 86
    }
  }
}
```

`status` da TEF original só muda para `cancelado` se `cancelConfirmed===true` após `00` + `finaliza(0)=00`.

### 2. Opcional: linha filha

Nova linha em `tef_transacoes` com `tipo`/`operacao=EST` e FK lógica para a original (campo futuro `tef_origem_id`), se a homologação exigir NSU de estorno separado.

### 3. Proibições

- Não alterar status TEF só porque o modal EST foi aberto.
- Não cancelar venda comercial só porque EST foi solicitado.
- Não gravar `cancelConfirmed` com mensagem intermediária `99` (ex.: CANCELAMENTO OK).

## TEF-25

Nenhuma migração. Tentativas mock ficam só em memória de processo (`destaxaEstPdvService` Map).
