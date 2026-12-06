# TEF-31 — Diagnóstico da ação EST da venda 87 (não executável)

**Data:** 2026-12-01  
**Modo:** diagnóstico runtime + correção de UX/status (sem execução EST)  
**Alvo:** venda **87** · TEF **15** · R$ 1,00 débito  
**Gates:** `estornoComercialHabilitadoNoCds=false` · TEF-28 exige `DESTAXA_REAL_TRANSACTION_ENABLED` ≠ 1  
**Restrições:** sem nova CRT · sem EST real · sem cancelamento fiscal · sem commit

---

## Status real (runtime auditado)

| Campo | Valor observado |
|-------|-----------------|
| Ledger TEF-28 | **ausente** (`…\CDS-SISTEMAS\tef\destaxa-homologacao-tef28.json` não existia) |
| Sessão TEF-28 | **INATIVA** (`ativa=false`, `slots=null`) |
| Sync `sincronizar-crt-confirmado` 87/15 | **não executado** |
| Slot `TEF27-DEBITO` | inexistente (sem sessão) |
| Permit EST | inexistente |
| `rotulo_menu` | `Estorno TEF (EST — mock/bloqueado)` |
| `modo_permitido` (antes) | `mock_ui_apenas` / genérico |
| Motivo menu | `TEF28_SESSAO_INATIVA` |
| Gate env no shell/PDV | `DESTAXA_REAL_TRANSACTION_ENABLED=1` (**ON**) — impede ativar sessão TEF-28 |
| Histórico data-attrs | `data-venda-id=87` / `data-tef-id=15` (OK quando TEF preenchida) |

---

## Causa raiz (duas camadas)

### 1) Operacional — menu permanece mock
TEF-30 entregou o **caminho**, mas no runtime:
1. sessão TEF-28 **nunca foi ativada**;
2. sync CRT→slot **nunca foi chamado** para 87/15;
3. com `DESTAXA_REAL_TRANSACTION_ENABLED=1`, a ativação TEF-28 seria **recusada** (`TEF28_GATE_GLOBAL_ON_RECUSADO`).

Sem sessão + sync, o menu **deve** continuar mock — isso é proteção, não bug de vínculo DB.

### 2) UX — clique “não faz nada”
- `onclick` usava `typeof fn==='function'&&fn(...)` **sem feedback** se a Promise falhasse.
- `abrirEstornoTefPdv` **sem try/catch** (fetch/Bootstrap → rejeição silenciosa).
- Status escondia o motivo TEF-28 atrás da mensagem genérica da flag comercial.
- Quando bloqueado, a UI ainda oferecia fluxo **mock/legado** — TEF-31 proíbe.

---

## Correção

| Arquivo | Linha / mudança |
|---------|-----------------|
| `destaxaHomologacaoTef28Ativacao.js` | `diagnosticarProntidaoEstTef28` — passos: gate / sessão / sync |
| `destaxaEstPdvService.js` | `statusBloqueioPdv` → `motivo_bloqueio`, `passos_pendentes`, `slot_tef27_debito`, `diagnostico_tef28`, mensagem concreta |
| `frontend/pdv/js/pdvTefEstornoUi.js` | Modal diagnóstico sempre; `abrirEstornoTefPdvSeguro`; **sem** rota `/tef/estorno/iniciar` mock; EST só TEF-28 se autorizado |
| `frontend/shared/js/vendasHistoricoUi.js` | onclick seguro + `preventDefault`/`stopPropagation` |
| `frontend/pdv/js/vendas.js` / `pdv.js` | usam wrapper seguro |
| `tests/tef/tef-31-diagnostico-est-venda87.test.js` | **Novo** |
| testes 25/26/30 | ajustes à nova semântica de status/UI |

**Não** executamos EST. **Não** ativamos sessão nem sync nesta sprint (só diagnóstico + UI). **Não** ligamos gates.

---

## Passos pendentes para o operador (próxima sprint operacional)

1. Garantir `DESTAXA_REAL_TRANSACTION_ENABLED` **≠ 1** e reiniciar o PDV.  
2. Ativar sessão TEF-28 (`POST /api/tef/homologacao-tef28/ativar` + frase).  
3. `POST /api/tef/homologacao-tef28/sincronizar-crt-confirmado` com `venda_id=87`, `tef_transacao_id=15`, `slot_id=TEF27-DEBITO`, `confirmacao_manual_operador=true`.  
4. Recarregar histórico → rótulo `Estorno TEF (EST — homologação TEF-28)`.  
5. Clique abre modal TEF-28; EST só com confirmação manual (sprint futura).

No PDV atualizado, o clique em EST da venda 87 **abre o diagnóstico** com esses passos — não fica inerte.

---

## Testes

| Suite | Resultado |
|-------|-----------|
| TEF-31 | **7 ok** |
| TEF-30 | **9 ok** |
| TEF-29 | **11 ok** (suite prévia) |
| TEF-26 | **20 ok** |
| TEF-25 | **9 ok** |

Cobertura: status 87/15 com motivos; gate ON listado; pós sync autoriza; clique seguro; UI sem mock; rotas status/sync/EST TEF-28.

---

## Estado final

- EST **não** executado.  
- Sessão TEF-28 **continua inativa** (operador ainda precisa ativar + sync com gate OFF).  
- Flag comercial **false**.  
- Clique EST **não é mais silencioso** — mostra motivo e passos.  
- Rota legado/mock **não** é usada para iniciar EST.

**Veredito:**  
**TEF-31 APROVADO — DIAGNÓSTICO CONCRETO · CLIQUE NÃO INERTE · EST NÃO EXECUTADO · TRAVAS MANTIDAS**
