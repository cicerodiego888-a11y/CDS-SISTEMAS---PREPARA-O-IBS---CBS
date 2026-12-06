# Chamada oficial no PDV/Electron — TEF-13 INEXISTENT

Com o **PDV aberto** (chave TEF provisionada) e operador autenticado:

```http
POST /api/tef/transacao/13/reconciliar
Content-Type: application/json
Authorization: <sessão do operador>

{
  "financialState": "INEXISTENT",
  "confirmacao_explicita": true,
  "observacao": "GO autorizado homologação (TEF-21): classificação NÃO COBRADA / NÃO HOUVE COBRANÇA confirmada pelo responsável pela homologação. TEF-13 / venda 83 cancelada; R$ 1,00 débito 2026-12-01; Client 78; sem NSU/autorização local; financialState=INEXISTENT → nao_realizada. Sem nova cobrança."
}
```

**Esperado após sucesso**

| Campo | Valor |
|-------|--------|
| `tef_transacoes.id=13.status` | `nao_realizada` |
| `payload.reconciliacao.financialState` | `INEXISTENT` |
| Pendentes | 0 |
| `criarTransacaoExclusiva` | liberado naturalmente |
| Venda 83 | permanece `cancelada` (não reutilizar) |

**Não usar:** path admin 51.27, UPDATE SQL, `CANCELLED` por conveniência, CLI Cursor sem `TEF_ENCRYPTION_KEY`.
