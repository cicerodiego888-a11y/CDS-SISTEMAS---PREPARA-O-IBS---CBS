# TEF-30 — Desbloqueio seguro do EST da venda 87

**Data:** 2026-12-01  
**Modo:** auditoria + correção do caminho EST (sem execução)  
**Alvo:** venda **87** · TEF **15** · R$ 1,00 débito Visa / Userede · NSU 2906 · Auth 211139  
**Gates globais:** OFF (`DESTAXA_REAL_TRANSACTION_ENABLED` não ligado · `estornoComercialHabilitadoNoCds=false`)  
**Restrições:** sem nova CRT · sem EST real · sem cancelamento/fiscal automático · sem commit

---

## Causa raiz — menu “mock/bloqueado”

Três divergências simultâneas:

1. **UI/status só refletiam a flag comercial** (`estornoComercialHabilitadoNoCds=false`) → rótulo fixo `Estorno TEF (EST — mock/bloqueado)`, mesmo com CRT real concluído.
2. **Ledger TEF-28 sem vínculo** da venda 87 / TEF 15 ao slot `TEF27-DEBITO` (CRT confirmado no DB/provedor, mas sessão TEF-28 não sincronizada → slot não em `PRONTO_REVERSAO` com permit EST `ISSUED`).
3. **Rota EST legado** continuava o caminho mock; o caminho homologação TEF-28/29 existia, mas o menu/status não o expunham quando o ledger autorizava.

Conclusão: o bloqueio **não** era gate global ligado nem flag comercial alterada — era **ausência de sync CRT→slot TEF-28** + **menu cego à autorização TEF-28**.

---

## Correção (somente a causa)

| Área | Mudança |
|------|---------|
| Ledger TEF-28 | `sincronizarCrtConfirmadoNoSlotTef28` — vincula venda/TEF já confirmados ao slot débito/crédito **sem nova cobrança** |
| Serviço | `sincronizarCrtConfirmadoHomologacaoTef28` valida TEF aprovada no DB, rejeita TEF-14/venda-86 e contornos de payload |
| Menu/status | `avaliarAcaoEstornoMenuTef28` + `statusBloqueioPdv` → `rotulo_menu` / `modo_permitido=tef28_homologacao` só com sessão ativa + slot `PRONTO_REVERSAO` + EST `ISSUED` |
| Rota | `POST /api/tef/homologacao-tef28/sincronizar-crt-confirmado` |
| UI | Histórico atualiza `.est-menu-rotulo` via status; modal EST usa `/homologacao-tef28/estorno/iniciar` quando autorizado; payload sem `modo`/`forcar_real`/`executarCicloReal`/`driver` |

Travas mantidas: gates OFF; flag comercial `false`; contorno de cliente recusado; permit EST só após driver server-side; IDs 14/86 bloqueados; sem cancelamento/fiscal automático.

---

## Arquivos alterados (TEF-30)

| Arquivo | Papel |
|---------|--------|
| `backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao.js` | Sync CRT confirmado + avaliação do menu EST |
| `backend/services/tef/destaxa/destaxaEstPdvService.js` | Status/menu TEF-28; sync com vínculo DB; bridge EST server-side |
| `backend/rotas/tef.js` | Status com `venda_id`/`tef_transacao_id`; rota de sync |
| `frontend/shared/js/vendasHistoricoUi.js` | Span `.est-menu-rotulo` + `data-venda-id` / `data-tef-id` |
| `frontend/pdv/js/pdvTefEstornoUi.js` | Rótulos dinâmicos + caminho TEF-28 |
| `frontend/pdv/js/vendas.js` | Refresh dos rótulos ao montar histórico |
| `tests/tef/tef-30-desbloqueio-est-venda87.test.js` | **Novo** |
| `docs/homologacao/tef/SPRINT-TEF-30/RELATORIO.md` | Este relatório |

---

## Testes

| Suite | Resultado |
|-------|-----------|
| TEF-30 | **9 ok** |
| TEF-29 | **11 ok** |
| TEF-28 | **13 ok** |
| TEF-26 | **20 ok** |
| TEF-25 | **9 ok** |

Cobertura TEF-30: venda87/TEF15 autorizáveis e vinculáveis; sessão/permit inválido bloqueia; sem driver → permit não consumido; cliente não força modo real; sync não inicia CRT; rótulo mock só some com autorização efetiva.

---

## Respostas da investigação

| Pergunta | Resposta |
|----------|----------|
| Por que o menu mostrava mock? | Status/UI só viam flag comercial; ledger sem 87/15 em `PRONTO_REVERSAO`. |
| Venda 87 no slot `TEF27-DEBITO`? | **Não** antes do sync; após sync (com sessão ativa) **sim**. |
| Sessão/permit EST ativos e vinculados à TEF 15? | Sessão **inativa por padrão**; após ativar + sync → EST `ISSUED` no slot débito com TEF 15. |
| Rota EST usa driver Destaxa server-side? | Sim (`resolverDriverEstTef28ServerSide` / bridge); payload do cliente não arma driver. |
| Divergência DB × ledger × menu? | Sim — DB tinha CRT aprovado; ledger/menu não. Sync remove a divergência. |
| Bloqueio por sessão/permit/config/fiscal? | Principalmente **sessão inativa + ausência de sync**; flag comercial permanece false de propósito; sem bloqueio fiscal específico nesta sprint. |

---

## Estado operacional final

- **EST real não executado** nesta sprint.  
- **Nenhuma nova CRT** iniciada.  
- Gates globais **OFF**; `estornoComercialHabilitadoNoCds=false`.  
- Sessão TEF-28 permanece **inativa** até ativação manual do operador.  
- Caminho pronto: ativar sessão → `sincronizar-crt-confirmado` (87/15 → `TEF27-DEBITO`) → menu `Estorno TEF (EST — homologação TEF-28)` → EST só com confirmação manual + driver server-side.

**Veredito:**  
**TEF-30 APROVADO — CAUSA MENU/LEDGER CORRIGIDA · SYNC SEM NOVA CRT · EST NÃO EXECUTADO · TRAVAS MANTIDAS**
