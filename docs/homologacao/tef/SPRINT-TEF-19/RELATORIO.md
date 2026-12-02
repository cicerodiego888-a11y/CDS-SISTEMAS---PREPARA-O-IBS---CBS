# SPRINT TEF-19 — Consulta externa e preparação de resolução TEF-13 / venda 83

**Prioridade:** P0  
**Modo:** diagnóstico read-only + preparação documental  
**Data:** 2026-12-01  
**Parada obrigatória:** aguardar autorização explícita antes de qualquer recuperação financeira.

Fontes locais: TEF-18 (`RELATORIO.md`, `DIAG-TEF13-READONLY.json`) + auditoria de código das ferramentas CDS (sem execução de paths financeiros).

---

## Bloco A — Solicitação ao suporte

Mensagem sanitizada pronta em:

`docs/homologacao/tef/SPRINT-TEF-19/MENSAGEM-SUPORTE-DESTAXA.md`

Conteúdo-chave enviado ao suporte (sem PAN/senha/payload completo):

- TEF 13 / venda 83, R$ 1,00 débito, 01/12/2026, janela **11:58–12:01 BRT**
- Idempotency prefixo `pdv-op-58182…`
- Sessão Client `vspg-id-839aab6c`
- Retorno operacional Client **78** após timeout de 120 s
- CDS: **sem NSU / sem autorização**, status `pendente` / UNKNOWN
- Pedido explícito: classificar como aprovação | negação/cancelamento | ausência de TX financeira | ainda inconclusivo
- **Não** afirma que 78 = cancelamento financeiro na adquirente

---

## Bloco B — Ferramentas CDS de consulta/reconciliação (inventário de risco)

Nenhuma ferramenta cujo efeito financeiro não esteja **comprovado como só leitura** foi executada.

| Ferramenta / path | O que faz | TX_START/CRT/CONTINUE/FINALIZE? | Mutação TEF/venda? | Lookup idempotency / id? | Veredito TEF-19 |
|-------------------|-----------|----------------------------------|--------------------|---------------------------|----------------|
| Scripts readonly TEF-17/18 (`_diag-readonly*.mjs`) | SELECT SQLite + tail de logs | Não | Não (`readOnly: true`) | Por id TEF/venda | **Seguro** — já usado; não reexecutado como “consulta Destaxa” |
| `GET /api/tef/transacao/:id` | `SELECT` da linha TEF | Não | Não | Por TEF id | **Leitura local** (payload pode permanecer cifrado) |
| `GET /api/tef/conciliacao` | Relatório vendas↔TEF↔NFC-e por período | Não | Não | Período / ids | **Leitura local** — não pergunta Destaxa cloud |
| `TefManager.consultar` → `DestaxaRealAdapter.consultarTransacao` | Herda `BaseAdapter`: “Consulta não implementada” | Não chama DLL/CRT | Não (stub) | Por `transacaoId` | **Sem consulta ao provedor** — não resolve TEF-13 |
| Operação Destaxa `CST` (“Consulta geral”) | Opcode de **`iniciaTransacaoDestaxa`** | **Sim — path de início transacional** | Risco de nova/pendente | N/A | **Proibido como “status lookup”** (mesmo se habilitado) |
| NativeHost `STATUS` | PID/gate/identidades bloqueadas do host | Não pagamento | Não | Sessão host | Estado do **host**, não status financeiro da TX 13 |
| NativeHost `RECONCILE` | Libera identidade bloqueada (auth assinada) | Sem CRT; path de segurança | Habilita escrita de reconcile | `transactionId` | **Side effect** — não executar |
| `listarPendenciasOperacionais` / `GET …/transacoes-pendentes` | Lista pendentes + classifica; pode descriptografar | Não CRT | Pode chamar `garantirRecuperacao` (lease/terminais) | id + idempotency na resposta | **Não comprovadamente só leitura** — **não executar** |
| `POST …/reconciliar` → `reconciliarExplicita` | Desfecho tardio com confirmação explícita | Sem CRT; pode NativeHost RECONCILE | **Sim** TEF | Por TEF id | **Proibido** sem autorização + evidência externa |
| `tefReconciliacaoAdministrativaInexistente` | Admin histórico **somente id=1** | Sem DLL | Escreve `nao_realizada` / INEXISTENT | Hardcoded id 1 | **Inaplicável** a TEF 13 |
| `RECUPERACAO_PROTOCOLAR_TX3` / runners | `finalizaTransacaoDestaxa(0)` | **TX_FINALIZE** | Sim | TX específica | **Proibido** |
| `tefRecuperacaoAdministrativaAprovadoId3` | Admin aprovado (cenário id=3) | Sem nova CRT tipicamente; **escreve** | Sim TEF+venda | Hardcoded | **Proibido** / fora do escopo 13 |
| `DestaxaRealAdapter.cancelarPagamento` | Cancelamento comercial | Risco operacional | Pode afetar fluxo | — | **Proibido** |
| Ticket manual Destaxa (`TEF-DESTAXA-51.18/CONSULTA-FORMAL-DESTAXA.md`) | Consulta formal humana ao suporte | Não API/DLL | Não (só comunicação) | Dados da tentativa | **Canal oficial** — alinhado à mensagem TEF-19 |

Inventário ampliado consolidado via [Explore TEF query/recon tools](deaa914e-1fa6-4713-a376-03b4062bd83c): DLL só expõe INIT/START/CONTINUE/FINALIZE; não há `QUERY_TX` / consulta cloud de pagamento existente.

### Respostas diretas (Bloco B)

1. **Existe consulta oficial de status sem TX_START no CDS Destaxa?**  
   **Não.** Stub local; **`CST` não é status lookup** — é início via `iniciaTransacaoDestaxa`. Canal remoto = **ticket formal** (51.18 + mensagem TEF-19).

2. **Pode consultar a tentativa por idempotency / id do provedor via CDS→Destaxa?**  
   **Não.** Lookup local por id/idempotency é só banco (TEF-18). Sem API Destaxa no código.

3. **Operação estritamente leitura?**  
   Scripts SQLite `readOnly` e GETs de linha/conciliação local: sim. Pendências (`garantirRecuperacao`), RECONCILE e reconciliar: **não**.

4. **Risco de reenviar/iniciar cobrança?**  
   CRT / `CST` / `autorizarPagamento` = risco de nova tentativa. Reconcile explícito **altera** CDS sem nova CRT — só com evidência externa + autorização.

---

## Bloco C — Relatório de decisão

### Evidências atuais

| Fonte | Evidência | Status |
|-------|-----------|--------|
| **Local CDS** | TEF 13 `pendente`, venda 83 `aguardando_pagamento`, NSU/autorização null, idempotency presente, logs: bloqueio 2º CONTINUE → `TEF_UNKNOWN_NO_RETRY`, lease ativo | **Confirmado localmente** |
| **Local V$Pague** | Cartão lido; cloud `Configura Transacao` pós-cartão; timeout 120 s; retorno **78** | **Confirmado no Client** |
| **Destaxa/adquirente** | (aguardando resposta ao suporte) | **Inconclusivo / ausente** |

**Status financeiro confirmado no CDS:** ainda **UNKNOWN / pendente**.  
**Status financeiro no adquirente:** **não confirmado** nesta sprint.

### Tabela de procedimento por resultado externo

| Resultado oficial Destaxa/adquirente | Interpretação | Procedimento recomendado (só após autorização) |
|-------------------------------------|---------------|--------------------------------------------------|
| **Aprovação** (NSU/autorização) | Cobrança pode existir apesar do 78 local | **Não** nova CRT. Conciliar TEF-13 com evidências oficiais; completar ciclo comercial/venda **sem** re-cobrar; avaliar comprovante/estorno só se política exigir |
| **Negação / cancelamento financeiro** | Desfecho negativo no provedor | Reconciliação explícita para estado negado/cancelado com evidência anexada; manter bloqueio até gravar; depois liberar fluxo conforme política |
| **Ausência de transação financeira** | Não houve cobrança na adquirente | Caminho tipo INEXISTENT/não realizada **somente** com evidência escrita do suporte + path admin adequado a **id 13** (o path 51.27 é só id 1 — **não reutilizar**) |
| **Ainda inconclusivo** no provedor | Sem desfecho remoto | Manter TEF-13/venda 83 bloqueados; **proibir** nova cobrança; repetir consulta; não alterar status CDS |
| **Sem resposta do suporte** | Continua UNKNOWN | Idem: preservar registros, lease, logs; aguardar |

### O que **não** fazer agora

- Liberar venda 83  
- Nova CRT / TX_*  
- `reconciliarExplicita` sem evidência + `confirmacao_explicita` autorizada  
- Assumir que 78 = sem cobrança  
- Commit / fiscal / apagar logs  

---

## Restrições cumpridas

- Sem CRT / TX_START / TX_CONTINUE / TX_FINALIZE  
- Sem nova cobrança  
- Sem reconciliação que altere dados  
- Sem liberar venda 83  
- Sem alteração de registros financeiros  
- Sem fiscal/SEFAZ  
- Sem apagar logs  
- Sem commit  

---

## Artefatos

| Arquivo | Uso |
|---------|-----|
| `docs/homologacao/tef/SPRINT-TEF-19/RELATORIO.md` | Este relatório |
| `docs/homologacao/tef/SPRINT-TEF-19/MENSAGEM-SUPORTE-DESTAXA.md` | Texto para envio ao suporte |

**Aguardando autorização explícita e/ou retorno Destaxa antes de qualquer recuperação financeira.**
