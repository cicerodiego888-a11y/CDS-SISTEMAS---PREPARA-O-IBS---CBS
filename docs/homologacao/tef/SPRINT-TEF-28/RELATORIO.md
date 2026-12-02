# TEF-28 — Ativação operacional restrita da homologação real

**Data:** 2026-12-01  
**Modo:** implementação + testes (sem operação financeira real)  
**Gates globais:** `DESTAXA_REAL_TRANSACTION_ENABLED` **não** ligado por TEF-28 · `estornoComercialHabilitadoNoCds=false`  
**Restrições desta entrega:** sem CRT/EST/PIX real · sem SEFAZ · sem TEF-14/venda 86 · sem commit · rotas EST TEF-28 com `executarCicloReal: false`

---

## Veredito

**ATIVAÇÃO RESTRITA IMPLEMENTADA VIA PERMITS TIPADOS ONE-SHOT.**  
Sessão TEF-28 autentica e audita a liberação dos 3 slots sem ligar gates globais. Nenhuma DLL/SEFAZ foi acionada nesta sprint.

---

## 1. Arquivos alterados / criados

| Arquivo | Papel |
|---------|--------|
| `backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao.js` | **Novo** — sessão, 3 slots, permits, consumo atômico, auditoria |
| `backend/services/tef/destaxa/destaxaAutorizacaoExcepcional.js` | `validarPermitExcepcional` aceita tipagem TEF-28 (crédito/PIX) |
| `backend/services/tef/adapters/DestaxaRealAdapter.js` | Hook CRT/PIX: encontra/consome permit TEF-28 antes da TX |
| `backend/services/tef/destaxa/destaxaTransacaoOrquestrador.js` | PIX permitido só com permit TEF-28 |
| `backend/services/tef/destaxa/destaxaCrtCicloOrquestracao.js` | Ciclo aceita PIX via permit TEF-28 |
| `backend/services/tef/destaxa/destaxaEstCicloOrquestracao.js` | EST real via `permitTef28` sem flag comercial global |
| `backend/services/tef/destaxa/destaxaEstPdvService.js` | `iniciarEstornoHomologacaoTef28` + `iniciarDevolucaoPixHomologacaoTef28` |
| `backend/rotas/tef.js` | Rotas autenticadas TEF-28 (ativar/encerrar/vincular/consumir/EST/PIX) |
| `tests/tef/tef-28-ativacao-restrita-homologacao.test.js` | **Novo** |
| `docs/homologacao/tef/SPRINT-TEF-28/RELATORIO.md` | Este relatório |

---

## 2. Testes e resultados

| Suite | Resultado |
|-------|-----------|
| `tef-28-ativacao-restrita-homologacao.test.js` | **13 ok** |
| TEF-27 | **10 ok** |
| TEF-26 | **20 ok** |
| TEF-25 | **9 ok** |
| TEF-24 ciclo + contrato | **14 + 13 ok** |
| TEF-23 | **9 ok** |
| TEF-21 | **8 ok** |

Cobertura TEF-28: ativação/frase/contorno, 3 slots, reuso, valor/modalidade/venda, TEF-14/venda 86, EST vinculado, PIX sem EST, timeout→reconciliação, EST legado bloqueado, `dll_chamada=false`, rotas com `executarCicloReal: false`.

---

## 3. Evidência — três slots limitados

| Slot | Pagamento | Reversão | Valor |
|------|-----------|----------|-------|
| `TEF27-DEBITO` | CRT | EST Destaxa | R$ 1,00 |
| `TEF27-CREDITO` | CRT | EST Destaxa | R$ 1,00 |
| `TEF27-PIX` | PIX | `DEVOLUCAO_PIX` (sem EST) | R$ 1,00 |

- Total de **pagamentos** autorizados: **R$ 3,00** (EST/devolução = reversão, não novo pagamento).  
- Venda vinculada por slot; anti-reuso de venda/permit; IDs proibidos 14 e 86.  
- Confirmação manual obrigatória por fase.  
- Timeout/desconhecido → `BLOQUEADO_RECONCILIACAO` (sem retry automático).

---

## 4. Evidência — gates globais OFF

- Ativação **recusada** se `DESTAXA_REAL_TRANSACTION_ENABLED=1`.  
- `assertGatesGlobaisOff()` / testes: env OFF + `estornoComercialHabilitadoNoCds=false`.  
- Contorno por `forcar_real` / `modo=real` / flags no body → `TEF28_CONTORNO_CLIENTE_RECUSADO` / TEF-26.  
- Rota `/homologacao-tef28/estorno/iniciar` autentica origem no **ctx**, com `executarCicloReal: false` nesta entrega.

---

## 5. Estado operacional final e procedimento

### Estado após TEF-28 (código)

- Sessão **inativa** até o operador ativar (ledger local).  
- Permits e wiring prontos; **nenhuma venda/CRT/EST/PIX/SEFAZ executada** nesta tarefa.  
- EST TEF-28: consume permit; DLL armada só com `origemTef28Autenticada` + `executarCicloReal` + driver (rota atual mantém `executarCicloReal: false`).

### Ativação manual (operador)

1. Garantir `DESTAXA_REAL_TRANSACTION_ENABLED` **≠ 1** (gate OFF).  
2. `POST /api/tef/homologacao-tef28/ativar` (token + permissão `cancelar_tef`/senha admin) com:
   - `confirmacao_operador: true`
   - `frase_confirmacao: "CONFIRMO HOMOLOGACAO TEF28 TRES VENDAS REAIS"`
3. Para cada teste: criar venda nova no PDV → `POST …/vincular-venda` (`slot_id`, `venda_id`, `confirmacao_manual_operador: true`).  
4. Operar pagamento no PDV (CRT/PIX) com confirmação manual; adapter consome permit TEF-28.  
5. Emitir/transmitir NFC-e **manualmente**.  
6. Registrar resultado (`…/registrar-resultado`) com `tef_transacao_id` novo (≠14).  
7. Débito/crédito: `POST …/estorno/iniciar` (confirmação manual). PIX: `POST …/pix/devolucao` (canal oficial PIX — **nunca** EST).  
8. Encerrar: `POST …/encerrar` ou auto-encerramento ao finalizar os 3 slots / TTL 8h.

### Encerramento

- Manual via rota, ou automático quando os 3 slots estão em estado final, ou expiração TTL.  
- Após encerrar: nenhuma nova operação TEF-28 autorizada.

---

## Confirmação explícita

**Nenhuma DLL Destaxa, CRT, EST, PIX real ou SEFAZ foi acionada durante TEF-28.**  
**Não houve alteração de TEF-14, venda 86 nem banco oficial além de leituras de teste existentes.**

**Veredito final:**  
**TEF-28 PRONTO PARA ATIVAÇÃO CONTROLADA PELO OPERADOR · GATES GLOBAIS INTACTOS · SEM EXECUÇÃO FINANCEIRA NESTA ENTREGA**
