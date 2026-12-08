# DESTAXA-PIX-15 — Automação integral do ciclo PIX e recuperação de permits

**Data:** 2026-12-08  
**Status:** implementação concluída (orquestração + abort protocolar) — **aguardar auditoria do Tech Lead** antes de homologação financeira  
**Proibições respeitadas (Bloco H):** sem cobrança PIX real; sem FINALIZE(9) real (`DESTAXA_PIX_ABORT_REAL_ENABLED` OFF); sem consumo real de permits; sem sessões operacionais; sem alterar venda 25 / TEF #11; sem limpeza automática de pendências históricas sem reconciliação; sem estorno/devolução; sem alterar allowlist/gates; sem migrations/seeds; sem escrita no banco oficial nos testes; sem apagar logs; sem commit/push

---

## 1. Fluxo completo de ciclo de vida PIX

```
PREPARANDO
  → sessão TEF / slots / emit permit (quando política permitir)
  → consumo do permit somente em PRONTO_PAGAMENTO → TX
AGUARDANDO_PAGAMENTO
  → TX_START → TX_CONTINUE (QR / coleta) → FINALIZE sucesso
  → APROVADO (preserva NSU/autorização) → ENCERRADO
  → NEGADO → ENCERRADO | PREPARANDO (nova tentativa segura)
  → Cancelar tentativa → CANCELAMENTO_SOLICITADO → FINALIZE(9)
       → CANCELADO_CONFIRMADO → ENCERRADO | PREPARANDO
       → corrida APROVADO → preserva financeiro (não trata como cancel)
       → timeout/UNKNOWN → RECONCILIACAO_PENDENTE (bloqueia nova cobrança)
Recuperação pós-restart
  → consulta/classificação idempotente apenas (nunca TX_START para “resolver” UNKNOWN)
```

### Bloco A — auditoria (mapa de caminhos)

| Etapa | Onde | Risco de pendência |
| --- | --- | --- |
| 1. Criação da sessão | continuidade CRT / NativeHost | Sessão órfã se PDV cair mid-flight |
| 2. Criação dos slots | TEF-28 ledger (`TEF27-PIX`) | Slot em `AGUARDANDO_VINCULO` |
| 3. Emissão do permit | TEF-28 ISSUED | Permit ISSUED não consumido |
| 4. Consumo do permit | momento TX (PRONTO_PAGAMENTO) | CONSUMED + slot travado se TX falhar |
| 5–7. TX_START / CONTINUE / FINALIZE | TefManager + Destaxa | UNKNOWN / TIMEOUT / cancel parcial |
| 8. Persistência do resultado | `tef_transacoes` + ciclo local JSON | Inconsistência se só um lado gravar |
| 9. Reconciliação | `destaxaPixCicloAutomacao.reconciliarEstadoPix` | Bloqueio até consulta idempotente |
| 10. Liberação / encerramento | quitação + `podeNovaCobranca` | Nova cobrança só após estado terminal seguro |

**Caminhos que deixam pendentes:** cancel UI-only (pré-PIX-15); abort inconclusivo; restart Electron; falha NativeHost; permit CONSUMED com slot sem quitação; timeout sem consulta.

---

## 2. Máquina de estados

Estados: `PENDENTE`, `PREPARANDO`, `AGUARDANDO_PAGAMENTO`, `CANCELAMENTO_SOLICITADO`, `CANCELADO_CONFIRMADO`, `APROVADO`, `NEGADO`, `UNKNOWN`, `TIMEOUT`, `RECONCILIACAO_PENDENTE`, `ENCERRADO`.

Persistência leve (não é `mercadao.db`):

`%LOCALAPPDATA%\CDS-SISTEMAS\tef\destaxa-pix-ciclo-automacao.json`  
(override: `CDS_TEF_PIX_CICLO_DIR`)

Módulo: `backend/services/tef/destaxa/destaxaPixCicloAutomacao.js`

| Estado | Nova cobrança |
| --- | --- |
| `CANCELADO_CONFIRMADO` / `NEGADO` / `ENCERRADO` | permitida |
| `UNKNOWN` / `TIMEOUT` / `RECONCILIACAO_PENDENTE` / `CANCELAMENTO_SOLICITADO` / `AGUARDANDO_PAGAMENTO` / `PREPARANDO` / `PENDENTE` / `APROVADO` | bloqueada |

---

## 3. Política de emissão e consumo dos permits

`PERMIT_POLITICA` + `avaliarPoliticaPermit`:

1. Emitir automaticamente quando necessário e operação anterior resolvida.  
2. Consumir só no momento correto (`ISSUED` + slot `PRONTO_PAGAMENTO`).  
3. Sem consumo antecipado.  
4. `CONSUMED` nunca reutilizado.  
5. Expirado/bloqueado → encerramento oficial antes de novo emit.  
6. Novo permit só após comprovação de resolução anterior.  
7. Histórico de permits **não** é apagado.  
8. Estados financeiros **não** são alterados retroativamente.  
9. Transições/registros de ciclo são idempotentes (corridas concorrentes).

Nesta sprint a política é **classificação/orquestração** — sem mutar ledger oficial nem consumir permit real.

---

## 4. Política de encerramento de slots

- Após `CANCELADO_CONFIRMADO`: encerrar operação anterior e só então liberar caminho para `PREPARANDO`.  
- Após `APROVADO`: preservar NSU/autorização; ir a `ENCERRADO` (sem nova cobrança).  
- Após `NEGADO`: registrar resultado; pode preparar nova tentativa.  
- Slot pendente / inconclusivo: `RECONCILIACAO_PENDENTE` + bloqueio; **nunca** limpar histórico automático sem reconciliação.

---

## 5. Integração FINALIZE(9)

| Item | Detalhe |
| --- | --- |
| Serviço | `destaxaPixAbortService.js` |
| Entrada PDV | Cancelar tentativa → `POST /tef/abortar-pix` |
| Manager | `TefManager.abortarPixCorrente` |
| Confirmacao | `FINALIZACAO_CANCELAR = 9` — **nunca** FINALIZE(0) neste caminho |
| Sessão | mesma continuidade / `transacaoId`; divergência → erro sem DLL |
| Duplo cancel | idempotência + bloqueio de 2º FINALIZE(9) inconclusivo |
| Corrida | NSU/`CONFIRMED_SUCCESS` → `PAGAMENTO_APROVADO` (não cancela) |
| Gate real | `DESTAXA_PIX_ABORT_REAL_ENABLED` (OFF nesta sprint) |
| ≠ estorno | Abort ≠ EST / `/tef/cancelar` |

---

## 6. Estratégia de reconciliação automática

`reconciliarEstadoPix` — idempotente, **sem** `TX_START`:

| Entrada | Estado | Ação segura |
| --- | --- | --- |
| NSU / aprovado | `APROVADO` | Preservar NSU e dados financeiros |
| cancelConfirmed | `CANCELADO_CONFIRMADO` | Encerrar operação anterior |
| negado | `NEGADO` | Registrar resultado efetivo |
| timeout | `TIMEOUT` | Manter bloqueio; timeout ≠ cancelamento |
| falha / UNKNOWN | `RECONCILIACAO_PENDENTE` | Só consulta idempotente |

---

## 7. Recuperação após reinicialização

- Hook em `TefManager.garantirRecuperacao`: ciclo PIX → `recuperarOperacoesPendentesPosRestart`.  
- Lista pendentes (`UNKNOWN`, `TIMEOUT`, `RECONCILIACAO_PENDENTE`, `CANCELAMENTO_SOLICITADO`, `AGUARDANDO_PAGAMENTO`).  
- Backoff exponencial (cap 60s) + limite de tentativas → alerta técnico.  
- `comandosFinanceiros: 0` — distingue consulta de estado vs comando financeiro.  
- Sem repetir TX_START / FINALIZE / cobrança em background.

---

## 8. Novas mensagens do PDV

| Situação | Mensagem |
| --- | --- |
| Preparação | Preparando pagamento PIX... |
| Aguardando | Aguardando pagamento... |
| Cancelando | Cancelando pagamento... |
| Cancelado | Pagamento cancelado. |
| Confirmado | Pagamento confirmado! |
| Inconclusivo / recovery | Verificando pagamento anterior... |

Sanitização: `sanitizarMensagemOperador` remove jargão (`TEF27-PIX`, permit, CONSUMED, slot, TEF-53).  
Arquivos: `pdv.js`, `pdvTefProgressoVisual.js`, `pdvTef28Homologacao.js`.

---

## 9. Testes e resultados

```bash
node --test `
  tests/tef/destaxa-pix15-ciclo-automacao.test.js `
  tests/tef/destaxa-pix15-abort-finalize9.test.js `
  tests/tef/destaxa-pix14-qr-exibicao-computador.test.js `
  tests/tef/destaxa-pix12-qr-semantica-exibicao.test.js `
  tests/tef/destaxa-pix11-qr-local-exibicao.test.js `
  tests/tef/destaxa-pix10-local-exibicao-qr-diagnostico.test.js
→ 74/74 PASS
```

Cobertura Bloco G (suite ciclo + abort): aprovado, negado, cancel confirmado, cancel duplicado, corrida aprovação×cancel, timeout, UNKNOWN, reinicialização, falha NativeHost, permit ISSUED/CONSUMED/expirado, slot pendente, repetição idempotente, nova cobrança pós-encerramento, bloqueio UNKNOWN, regressão débito/crédito, sanitização PDV, regressão PIX-10…14.

---

## 10. Riscos e pendências

1. Gate `DESTAXA_PIX_ABORT_REAL_ENABLED` permanece OFF até auditoria TL.  
2. Emissão/consumo real de permits e limpeza de ledger ainda exigem GO de homologação (não executados aqui).  
3. UI de confirmação operador (`99` OPCAO) no Client pode exigir sprint complementar.  
4. Pendências históricas (ex.: venda 25 / TEF #11) **não** foram alteradas — reconciliação controlada futura.  
5. Persistência do ciclo é arquivo local; alinhar com SQLite oficial em sprint de homologação se TL exigir fonte única.  
6. Abort ≠ estorno; devolução continua pelo fluxo oficial bloqueado (TEF-17).

---

## 11. Evidência de preservação do histórico financeiro

- Política `nuncaApagarHistorico` / `nuncaAlterarEstadoFinanceiroRetroativo` = true (testada).  
- Corrida com aprovação: classificador marca `PAGAMENTO_APROVADO`, `cancelConfirmed=false`, não grava cancel.  
- Reconciliação com NSU: estado `APROVADO`, `podeNovaCobranca=false`, `acaoSegura=PRESERVAR_NSU_E_DADOS`.  
- Venda 25 / TEF #11 / `mercadao.db` oficial: **não tocados** nesta sprint.  
- Auditoria do ciclo: append-only (últimas 200 entradas no JSON local).

---

## Arquivos da entrega

| Arquivo | Papel |
| --- | --- |
| `backend/services/tef/destaxa/destaxaPixCicloAutomacao.js` | Máquina de estados, permits, reconciliação, recovery |
| `backend/services/tef/destaxa/destaxaPixAbortService.js` | Abort FINALIZE(9) + classificação |
| `backend/services/tef/TefManager.js` | `abortarPixCorrente` + hook recovery ciclo |
| `backend/services/tef/index.js` | `abortarPixEmAndamento` |
| `backend/rotas/tef.js` | `POST /tef/abortar-pix` |
| `frontend/pdv/js/pdv.js` | Cancelar → abort + mensagens simples |
| `frontend/pdv/js/pdvTefProgressoVisual.js` | Mensagens operador |
| `frontend/pdv/js/pdvTef28Homologacao.js` | Confirms sem jargão técnico |
| `tests/tef/destaxa-pix15-abort-finalize9.test.js` | Abort / FINALIZE(9) |
| `tests/tef/destaxa-pix15-ciclo-automacao.test.js` | Ciclo / permits / reconciliação |
| `docs/homologacao/tef/DESTAXA-PIX-15/RELATORIO.md` | Este relatório |

---

## Critérios de aceite

| Critério | Status |
| --- | --- |
| Operador não administra permits | OK (política + UX sanitizada) |
| Operador não reconcilia manualmente | OK (serviço + recovery; sem comando financeiro real) |
| Cancelamento aciona protocolo adequado | OK (FINALIZE(9) no código; gate real OFF) |
| Sem cobrança duplicada | OK (`bloquearNovaCobranca` / UNKNOWN) |
| UNKNOWN preservado e recuperado | OK (consulta-only pós-restart) |
| Nenhuma aprovação financeira perdida | OK (corrida + preservar NSU) |
| Histórico auditável | OK (política + auditoria ciclo; DB oficial intacto) |
| Nenhuma operação real nesta sprint | OK |

**Próximo passo:** auditoria do Tech Lead antes de qualquer homologação financeira controlada.
