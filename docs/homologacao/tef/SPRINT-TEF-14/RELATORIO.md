# SPRINT TEF-14 — Pré-validação do ambiente Destaxa e bloqueio seguro

**Data:** 2026-12-01  
**Prioridade:** P0  
**Escopo:** pré-validação passiva + bloqueio pré-CRT + auditoria TIMEOUT/UNKNOWN + relatório sanitizado.  
Sem CRT/TX real, sem PinPad/NativeHost de pagamento, sem commit, gate OFF.

---

## 1. Existe mecanismo oficial de pré-validação?

**Não.**

Não há API, comando DLL (`iniciaClient` / `iniciaTransacao` / `continua` / `finaliza`) nem resposta contractual Destaxa no CDS que permita verificar, antes do CRT:

| Capacidade | API oficial CDS/Destaxa |
| --- | --- |
| Sessão Destaxa cloud válida | **Ausente** |
| Tabelas EMV carregadas e válidas | **Ausente** |
| Serviço de aplicação de homologação disponível | **Ausente** |
| Comunicação com o servidor de aplicação | **Ausente** (TCP/TLS ≠ aplicação) |
| Terminal pronto para iniciar operação financeira | **Ausente** |

**Limitação documentada:** TCP/TLS OK **não** é garantia de disponibilidade do serviço de aplicação (TEF-13: TLS OK + silêncio ~15 s após `Configura Transacao`).

O CDS **não inventou** API de pré-check nem retorna “ambiente pronto” com base em rede.

---

## 2. O que pode ser detectado antes do CRT?

Somente **evidência passiva** (leitura do log `vspague-client.log`), na janela recente:

| Evidência | Código CDS | Efeito |
| --- | --- | --- |
| `TLI` status `020` / `TABELA EXPIRADA` | `DESTAXA_AMBIENTE_TABELA_EMV_EXPIRADA` | Bloqueia início |
| `coletaTransacaoResposta:78` / `resposta:078` recente | `DESTAXA_AMBIENTE_CLOUD_TIMEOUT_RECENTE` | Bloqueia início |
| Log ausente / limpo / sem padrão | — | **Não bloqueia** e **não afirma OK** (`SEM_EVIDENCIA_BLOQUEANTE`) |

Módulo: `backend/services/tef/destaxa/destaxaPreValidacaoAmbiente.js`.

No momento da geração deste relatório, o log local ainda apresentava **TLI 020 / TABELA EXPIRADA** → status `BLOQUEADO_TABELA_EMV_EXPIRADA`.

---

## 3. Bloqueio pré-CRT implementado?

**Sim.**

Hook em `DestaxaRealAdapter.prepararAutorizacao`, **antes** de LOAD/INIT/NativeHost:

- bloqueia início da cobrança;
- mensagem ao operador: *“Ambiente TEF indisponível ou tabela EMV expirada. Solicite a atualização oficial à Destaxa/ACB antes de iniciar o pagamento.”*;
- `autorizacaoIniciada: false`, `transactionAttempted: false`, `transacaoId: null`;
- **não** cria linha TEF / tentativa financeira (`prepararAutorizacao` falha antes de `criarTransacaoExclusiva`);
- PDV trata `DESTAXA_AMBIENTE_*` / `autorizacaoIniciada === false` como bloqueio pré-autorização (venda/itens/descontos preservados).

Renovação de tabelas: **não inventada** — permanece procedimento oficial Destaxa/ACB.

---

## 4. Timeout cloud durante operação (Bloco C)

Auditado / preservado (sem aumento de timeout local):

| Regra | Status |
| --- | --- |
| `09+78` → `TIMEOUT / UNKNOWN` | Mantido |
| Não classificar como recusa | Mantido |
| Sem cancelamento financeiro automático / FINALIZE(9) | Mantido |
| UNKNOWN bloqueia nova cobrança | Mantido |
| ACTION_REQUIRED sem auto-cancel | Mantido |

---

## 5. Diagnóstico sanitizado (Bloco D)

Artefato: `docs/homologacao/tef/SPRINT-TEF-14/RELATORIO-SUPORTE-SANITIZADO.json`

Inclui: Client 5.0.0, DLL 1.83, endpoint `:60410`, timestamps UTC/BRT, códigos `078`/`09`/`TLI 020`, duração ~15004 ms, IDs de correlação, probes TCP/TLS (com nota de que não provam aplicação), confirmação **CDS não enviou FINALIZE(9)**.

Reutilizável para anexar à resposta Destaxa (ver também TEF-13 `MENSAGEM-SUPORTE-DESTAXA.md`).

---

## 6. Testes

```text
node --test tests/tef/tef-14-prevalidacao-ambiente.test.js tests/tef/tef-13-timeout-cloud-classificacao.test.js
→ 22/22 pass
```

Cobertura: sem falso OK; TLI/078 bloqueiam; prep sem LOAD; UNKNOWN sem FINALIZE(9); UNKNOWN sem nova cobrança; pré-CRT sem `transacaoId`; logs sanitizados; gate OFF.

---

## 7. Confirmações

- Gate: `DESTAXA_REAL_TRANSACTION_ENABLED=0` (**OFF**)
- Zero CRT / TX_START / TX_CONTINUE / TX_FINALIZE reais nesta sprint
- TEF 7 / venda 70 / vendas concluídas não alterados
- Sem reconciliar / alterar registros financeiros
- Sem fiscal/SEFAZ
- Sem alterar binário V$PagueClient
- Sem commit
- Sem inventar procedimento de renovação de tabela

---

## Parecer / entrega

1. **Mecanismo oficial de pré-validação:** não existe.  
2. **Detectável pré-CRT:** apenas evidência passiva TLI 020 / 078 recente; nunca “cloud OK”.  
3. **Bloqueio pré-CRT:** implementado.  
4. **Testes:** 22/22 (TEF-14 + TEF-13).  
5. **Gate OFF + zero transações reais:** confirmado.

Homologação financeira permanece **suspensa** até confirmação oficial Destaxa/ACB de renovação das tabelas EMV e estabilidade do serviço cloud.
