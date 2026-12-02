# SPRINT TEF-13 — Diagnóstico e estabilização da comunicação Destaxa

**Data:** 2026-12-01  
**Prioridade:** P0  
**Escopo:** diagnóstico local + auditoria CDS. Sem CRT/TX real, sem PinPad operacional, sem commit, gate OFF.

---

## 1. Causa raiz comprovada do timeout

**Classificação: C — requisição enviada, sem resposta da aplicação Destaxa.**

Após a leitura do cartão (VISA ELECTRON), o V$PagueClient:

1. Abriu TLS com sucesso em `app-partner.destaxa.cloud:60410`.
2. Enviou `V&SCommService/Configura Transacao`.
3. **Não recebeu** `servico recebido` correspondente.
4. Encerrou a sessão com `Desconectado do V$PagueServer` após **15004 ms**.
5. Propagou `coletaTransacaoResposta:78` / `resposta:078` e a DLL retornou **09**.

Não foi:

- falha de DNS/TCP/TLS local (probes atuais: TCP 73 ms, TLS 1.2 OK);
- `finalizaTransacaoDestaxa(9)` do CDS (`finalizado:false` na TEF 12);
- timeout operacional do CDS (padrão 120 s; ciclo encerrou ~57 s).

Evidência: `docs/homologacao/tef/SPRINT-TEF-13/diag-timeout-tabela.json` (par connect→disconnect = 15004 ms).

---

## 2. Origem exata de `TABELA EXPIRADA`

| Item | Achado |
| --- | --- |
| Origem | **PinPad → V$PagueClient** |
| Comando | `TLI` (Table Load/Inquire) |
| Status | **020** |
| Display | `TABELA EXPIRADA` |
| Contexto | Carga/consulta de **tabelas EMV** no PinPad (sequência GTS/TLI/TLE/TLR) |
| Contagem na janela TEF 12 | **226** linhas TLI/TABELA na janela 10:28–10:30 |
| Não é | código DLL 09/78; não é cancelamento CDS |

Efeito: atrasa o primeiro 99 (~dezenas de segundos) e força reconexões cloud para atualizar parâmetros. **Não explica sozinho** o silêncio de 15 s *após* o cartão, mas indica pré-condição frágil de homologação.

---

## 3. Quem impõe o timeout de ~15 segundos

| Camada | Papel |
| --- | --- |
| **V$PagueClient** | Impõe o corte: TLS OK → espera aplicação → disconnect em **15004 ms** |
| DLL Destaxa 1.83 | Apenas reflete o desfecho (`09`) |
| CDS | Não impôs 15 s; não enviou FINALIZE(9) |
| Servidor Destaxa | Não respondeu a `Configura Transacao` dentro da janela (causa a investigar no suporte) |

O valor efetivo observado é **15,004 s** no Client (não configurável de forma documentada no CDS; campo `in_timeout` existe no conf serializado, mas não há procedimento oficial local para alterá-lo nesta sprint).

---

## 4. Configuração efetiva

| Componente | Valor |
| --- | --- |
| V$PagueClient | `V$PagueClient.jar` SHA-256 `E3CD0E67…`; runtime `V$PagueClient[5.0.0]`; Spring Boot 2.2.6 |
| Cmdline | `-h app-partner.destaxa.cloud -p 60410 -atv server -tls` |
| Timezone JVM | **`America/Recife`** |
| Timezone Windows/CDS | **`America/Sao_Paulo`** (offsets atuais iguais UTC−3) |
| Conf | `V$PagueClient_Destaxa_LojaACB_TACB0120.conf` (binário Java serializado; mtime 2026-12-01 10:28:47) |
| DLL | `libdll-integracao-tef.dll` **1.83 64bit** SHA-256 `65972ACA…` |
| CDS `tef_configuracao` | provedor `destaxa`, ambiente `homologacao`, timeout 60, tentativas 1 |
| Proxy Windows | desabilitado |
| Rede agora | DNS `129.148.36.0`; TCP/TLS OK |

Artefato: `diag-ambiente.json`.

---

## 5. Procedimento oficial para renovar tabela/sessão

**Não inventado nesta sprint.** Fontes locais (homologação CDS 51.05/51.09):

> Validar carga de tabelas EMV com **Destaxa/ACB** antes da CRT. Sem reinício automático do V$Pague e sem comando CDS de “update tabela”.

Ação recomendada: abrir o chamado formal (`MENSAGEM-SUPORTE-DESTAXA.md`) pedindo o procedimento oficial de renovação para terminal **TACB0120** / LojaACB em homologação.

---

## 6. Correção local aplicada

| Item | Status |
| --- | --- |
| Timeout cloud (15 s / 078) | **Fora do CDS** — depende Destaxa/Server + tabelas EMV |
| Classificação CDS `09+78` → TIMEOUT/UNKNOWN | **Já entregue** (sprint anterior); **auditada** em TEF-13 |
| UX “cancelada pelo Client” ≠ cancelamento operador | **Auditada** / coberta por testes |
| `finaliza(9)` em ACTION_REQUIRED | **Ausente** (confirmado) |
| Alterar timezone JVM / conf / firewall / certificados | **Não** — requer autorização; offsets atuais iguais |

Nenhuma alteração financeira foi feita para mascarar a falha de comunicação.

---

## 7. Intervenção Destaxa

Sim — necessária. Mensagem pronta:

`docs/homologacao/tef/SPRINT-TEF-13/MENSAGEM-SUPORTE-DESTAXA.md`

---

## 8. Testes

```text
node --test tests/tef/tef-13-timeout-cloud-classificacao.test.js tests/tef/tef-destaxa-cancelamento-prematuro-crt.test.js
→ 19/19 pass
```

Cobertura: 09/78/99, timeout simulado 15 s, sem FINALIZE(9), TABELA EXPIRADA documentada, gate OFF, PDV inconclusivo.

---

## 9. Confirmações

- Gate: `DESTAXA_REAL_TRANSACTION_ENABLED=0` (OFF)
- Nenhuma CRT / TX_START / TX_CONTINUE / TX_FINALIZE real nesta sprint
- TEF 7 / venda 70 / vendas concluídas não alterados
- Banco oficial não alterado
- Sem commit
- Sem fiscal/SEFAZ

---

## Parecer

Bloqueio de homologação **não é bug de orquestração CRT do CDS**. É **falha de resposta da aplicação Destaxa** após TLS OK (~15 s) em contexto de **tabelas EMV expiradas no PinPad**. O CDS já preserva o resultado como **TIMEOUT/UNKNOWN**. Próximo passo operacional: suporte Destaxa + renovação oficial de tabelas EMV — **sem nova cobrança automática**.
