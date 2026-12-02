# SPRINT TEF-20 — Plano de reconciliação TEF-13 (preparação; **não executado**)

**Data:** 2026-12-01  
**Modo:** preparação documental  
**Restrições:** sem CRT, sem cobrança, sem UPDATE direto no SQLite, sem apagar venda 83, sem enfraquecer `criarTransacaoExclusiva`.

---

## 1. Fluxo oficial aplicável à TEF-13

| Camada | Path | Papel |
|--------|------|--------|
| HTTP | `POST /api/tef/transacao/13/reconciliar` | Entrada autenticada do operador |
| Serviço | `tefPendenciasService.reconciliarExplicita` | Exige `confirmacao_explicita: true`, usuário e observação |
| Manager | `TefManager.reconciliarResultadoTardio` | Valida trava em memória `RECONCILIACAO_PENDENTE` + identidade |
| Manager | `TefManager.reconciliarNativeHost` | Persiste status terminal + bootstrap/liberação de trava |
| Exclusividade | `criarTransacaoExclusiva` | **Intocado** — libera naturalmente quando **não** houver mais `status='pendente'` |

**Estados aceitos por este fluxo** (`STATUS_POR_RECONCILIACAO`):

| `financialState` | Status CDS resultante |
|------------------|------------------------|
| `CONFIRMED_SUCCESS` | `aprovado` |
| `CONFIRMED_DENIED` | `negado` |
| `CANCELLED` | `cancelado` |

**Fora deste fluxo (não usar na TEF-13):**

- `tefReconciliacaoAdministrativaInexistente` → **somente id=1** (`nao_realizada` / `INEXISTENT`)
- `RECUPERACAO_PROTOCOLAR_TX3` / FINALIZE → **proibido**
- `UPDATE tef_transacoes SET status=…` → **proibido**
- Lote `POST /reconciliar-pendentes` → sempre recusado

---

## 2. Classificação formal (evidência Destaxa)

A frase “está tudo certo” **ainda não é classificação financeira suficiente**.

Mapa obrigatório (alinhar à resposta oficial Destaxa / ticket):

| Se Destaxa confirmar… | `financialState` oficial | Status CDS | Observação |
|-----------------------|--------------------------|------------|------------|
| Aprovação com NSU/autorização | `CONFIRMED_SUCCESS` | `aprovado` | **Não** usar só para “desbloquear”; exige evidência de cobrança |
| Negação financeira | `CONFIRMED_DENIED` | `negado` | |
| Cancelamento financeiro efetivo | `CANCELLED` | `cancelado` | Compatível com Client 78 “cancelada pela AC” **se** Destaxa corroborar cancelamento / sem captura |
| **Ausência de transação financeira** (nunca cobrou) | Ideal: `INEXISTENT` → `nao_realizada` | **API genérica da TEF-13 não aceita `INEXISTENT`** | Path 51.27 é só id=1; **não inventar UPDATE** |
| Ainda inconclusivo | — | permanece `pendente` | **Não reconciliar** |

Evidência local já conhecida (não substitui Destaxa):

- Sem NSU/autorização no CDS  
- Client: timeout 120s + `coletaTransacaoResposta:78`  
- Log CDS: `TEF_UNKNOWN_NO_RETRY`  
- Continuam: TEF 13 `pendente`, venda 83 `aguardando_pagamento`

---

## 3. Alteração proposta (**ainda não executada**)

### Pré-condições técnicas

1. PDV/Electron **em execução** (trava reconstruída via `recarregarPendencias` → `RECONCILIACAO_PENDENTE` para id 13).  
2. Criptografia TEF válida (`TEF_RECONCILIACAO_SEGREDO` / config) — sem isso `reconciliarResultadoTardio` falha.  
3. NativeHost disponível para `reconciliarNativeHost` / bootstrap.  
4. Operador autenticado na API.  
5. **Autorização explícita** do PO com o `financialState` escolhido + texto Destaxa colado.

### Payload HTTP previsto (exemplo — **só após classificação**)

Se Destaxa confirmar **cancelamento / sem cobrança capturada** alinhado a `CANCELLED`:

```http
POST /api/tef/transacao/13/reconciliar
Content-Type: application/json
Authorization: <sessão operador>

{
  "financialState": "CANCELLED",
  "confirmacao_explicita": true,
  "observacao": "Destaxa confirmou [COLAR TEXTO OFICIAL]. Tentativa TEF-13/venda83 R$1,00 débito 2026-12-01 ~11:58-12:01 BRT; Client 78; sem NSU/autorização local; sprint TEF-20. Sem nova cobrança."
}
```

### Efeito esperado no banco (após sucesso)

| Registro | Antes | Depois (esperado) |
|----------|-------|-------------------|
| `tef_transacoes` id=13 | `pendente` | `cancelado` (se `CANCELLED`) |
| payload | ciphertext + continuidade UNKNOWN | + bloco `reconciliacao` (financialState, usuário, observação, identidade) |
| `tef_logs` | … | `RECONCILIACAO_RESULTADO_TARDIO` + `TEF14_RECONCILIACAO_EXPLICITA` |
| venda 83 | `aguardando_pagamento` | **permanece** (não apagar; não reutilizar para nova CRT) |
| Outras TEF | — | intocadas |
| `criarTransacaoExclusiva` | bloqueado (EXISTS pendente) | **liberado naturalmente** (0 pendentes) |

**Não** se altera: gate financeiro Destaxa, código TEF-17, exclusividade de pendentes.

### Se Destaxa disser “nunca existiu cobrança” (INEXISTENT)

Não executar `CANCELLED` por conveniência sem alinhamento semântico.  
Opções (exigem autorização adicional de implementação):

1. Pedir à Destaxa reformular como cancelamento/negação formal utilizável no fluxo atual; ou  
2. Autorizar sprint específica para path admin **id=13** espelhando 51.27 (`nao_realizada`) — **fora do escopo desta preparação**.

---

## 4. Pós-checks (após execução autorizada — checklist)

```text
[ ] SELECT status FROM tef_transacoes WHERE id=13  → terminal (≠ pendente)
[ ] SELECT COUNT(*) FROM tef_transacoes WHERE status='pendente'  → 0
[ ] venda 83 intacta (não deletada)
[ ] resolverRespostaContinuidade(DISPLAY PinPad) → { displayAck: true }  (TEF-17)
[ ] Gate User DESTAXA_REAL_TRANSACTION_ENABLED=1; PDV reiniciado
[ ] Nova tentativa: NOVA venda (≠ 83), R$ 1,00; se UNKNOWN → sem retry automático
```

---

## 5. Estado atual (pré-execução)

- Bloqueio por pendente: **ATIVO** (TEF-13)  
- TEF-17: **intacta** (`displayAck` no DISPLAY PinPad)  
- CRT / cobrança: **não iniciadas** nesta sprint  

---

## Autorização ainda necessária (pare aqui)

Responda explicitamente com:

1. Texto/resumo da confirmação Destaxa (aprovação / negação / cancelamento / ausência de TX).  
2. O `financialState` autorizado: `CANCELLED` | `CONFIRMED_DENIED` | `CONFIRMED_SUCCESS` (ou ordem de implementar `INEXISTENT` para id 13).  
3. Frase de GO: **“Autorizo executar POST /api/tef/transacao/13/reconciliar com financialState=…”**

Sem o item 3, **nenhuma escrita** será feita.
