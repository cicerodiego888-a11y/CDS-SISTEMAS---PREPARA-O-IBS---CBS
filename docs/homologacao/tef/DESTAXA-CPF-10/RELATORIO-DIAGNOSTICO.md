# DESTAXA-CPF-10 — Diagnóstico `DESTAXA_TRANSACAO_REAL_BLOQUEADA`

**Data:** 2026-12-18  
**Tipo:** auditoria **somente leitura** (sem correção, sem DLL/PinPad/TX, sem banco oficial)  
**Contexto:** após CPF-09 (permit Host `cpf-coleta:*`), a coleta ainda falha com `DESTAXA_TRANSACAO_REAL_BLOQUEADA`.

---

## Veredito

| Pergunta | Resposta |
|---|---|
| Quem emite o código? | `destaxaTransacaoOrquestrador.iniciarTransacao` (processo Native Host) |
| Camada | **Pós**-autorização de segurança Host; **pré**-chamada efetiva à DLL |
| CPF-09 resolveu? | Sim o `HOST_SECURITY_OPERATION_BLOCKED`; **não** o armamento do driver nativo |
| Identidade `cpf-coleta:*` chega ao TX_START? | **Sim** (`transactionId` no IPC) |
| Intent `CPF_COLETA_ADMINISTRATIVA` chega ao orquestrador? | **Não** — só no Main (ALS / bootstrap) |
| Gate diferencia coleta × CRT? | **Parcial** — opcode CPF está em `OPERACOES_COLETA_PERMITIDAS`, mas o armamento do driver exige o mesmo caminho de “transação real” do CRT |
| `OPERACOES_REAIS_PERMITIDAS` aplica CPF indevidamente? | **Não** — CPF não está na lista; o bloqueio observado é outro código |

---

## 1. Origem literal

Constante: `backend/services/tef/destaxa/destaxaConstantes.js`  
`ERROS.DESTAXA_TRANSACAO_REAL_BLOQUEADA`

Emissões em `backend/services/tef/destaxa/destaxaTransacaoOrquestrador.js`:

| Local | Condição | Mensagem típica |
|---|---|---|
| `iniciarTransacao` ~L254–259 | `!this._driver` | *“Transação Destaxa real bloqueada nesta sprint — use driver mock”* |
| `iniciarTransacao` ~L268–274 | driver nativo **e** `!_permitirTransacaoReal` | *“bridge não liberou o driver nativo”* |
| `continuar` / `finalizar` | driver ausente | *“Driver ausente”* |

**Hipótese principal (coleta CPF pós-CPF-09):** ramo `!this._driver` — o Host autoriza o `TX_START` (permit CPF), chama `DestaxaNativeBridge.iniciarTransacaoDestaxa` → orquestrador, mas **ninguém chamou `ENABLE_REAL` / `habilitarTransacaoReal`** neste ciclo de coleta, então o orquestrador permanece sem driver nativo.

**Hipótese secundária:** driver já instalado (CRT anterior no mesmo Host) porém `_permitirTransacaoReal === false` → mesmo código, mensagem “bridge não liberou”.

**Não confundir com** `DESTAXA_REAL_TRANSACTION_DISABLED` (`_bloqueioGateReal`, ~L265–266), emitido quando o gate financeiro efetivo está OFF. O sintoma reportado é especificamente `DESTAXA_TRANSACAO_REAL_BLOQUEADA`.

---

## 2. Caminho completo F5 → erro

```text
PDV F5
  → solicitarCpfConsumidorManualPdv / coletarCpfPinpadComConfirmacaoPdv
  → POST /tef/cpf/coletar-pinpad
  → TefManager.coletarCpfPinpad
       ※ mint cpf-coleta:* + runWithNativeHostIntent(CPF_COLETA_ADMINISTRATIVA)
  → DestaxaRealAdapter.coletarCpfPinpad
       ※ driver wrapper nativeHost → HostBridge (SEM habilitarTransacaoReal)
  → executarCicloCpf → iniciaTransacaoDestaxa(CPF, coleta_pinpad_formato=1)
  → DestaxaHostBridge.iniciarTransacaoDestaxa(..., { transactionId: cpf-coleta:* })
  → NativeHostClient.enviar(TX_START) + bootstrap/permit CPF-09   ← passa
  → DestaxaNativeHost._autorizarOperacaoTransacional             ← passa
  → DestaxaNativeHost TX_START handler
       → bridge.iniciarTransacaoDestaxa('CPF', campos, { transactionId })
  → DestaxaNativeBridge → orquestrador.iniciarTransacao
       → !driver  OU  !_permitirTransacaoReal
       → DESTAXA_TRANSACAO_REAL_BLOQUEADA                        ← AQUI
  → output IPC (codigo/codigoDestaxa)
  → Adapter/ciclo devolvem o código ao PDV
```

DLL / V$Pague **não** são alcançados neste bloqueio.

---

## 3. Identidade e intent — o que propaga

| Artefato | Onde vive | Chega ao orquestrador/DLL? |
|---|---|---|
| `transactionId = cpf-coleta:<hex>` | TefManager → Adapter → HostBridge → IPC TX_START | **Sim** (`opcoes.transactionId`) |
| `operacao = CPF` + `coleta_pinpad_formato=1` | Payload TX_START | **Sim** |
| `purpose = CPF_COLETA_ADMINISTRATIVA` | AsyncLocalStorage no Main (`_nativeHostIntent`) | **Não** — só alimenta `_criarBootstrapSeguranca` |
| Permit one-shot Host | Client/Host security | Consumido **antes** do orquestrador |

Conclusão: CPF-09 autoriza o **IPC**. O orquestrador ainda trata o início nativo como “transação real financeira” e exige driver liberado por `habilitarTransacaoReal`, caminho que o CRT usa e o CPF **não** chama.

---

## 4. Comparação CPF × CRT (sem TX)

| Etapa | CRT | CPF (hoje) |
|---|---|---|
| Persistência `tef_transacoes` | Sim | Não (correto) |
| Intent / permit Host | Financeiro | `cpf-coleta:*` / CPF-09 |
| `habilitarTransacaoReal` / `ENABLE_REAL` | **Sim** (antes do ciclo) | **Não** |
| `_permitirTransacaoReal` no orquestrador | `true` após enable | tipicamente `false` / sem driver |
| Opcode allowlist | `OPERACOES_REAIS` = CRT | `OPERACOES_COLETA` = CPF (só avaliada **depois** do armamento do driver) |
| Resultado típico pós-CPF-09 | Ciclo possível com gate ON | `DESTAXA_TRANSACAO_REAL_BLOQUEADA` |

`OPERACOES_REAIS_PERMITIDAS` **não** está classificando CPF como CRT. O problema é a **pré-condição de driver/real** compartilhada, não a allowlist de opcode.

---

## 5. Correção mínima recomendada (não implementada)

Objetivo: permitir armamento do driver nativo **somente para coleta CPF** já autorizada pelo Host, **sem** colocar CPF em `OPERACOES_REAIS_PERMITIDAS` e **sem** desligar o gate financeiro do CRT.

Opções (em ordem de preferência conceitual):

1. **No ciclo CPF (Main/Adapter/HostBridge):** após permit Host OK, chamar um `ENABLE_REAL` / `habilitarTransacaoReal` **tipado para coleta** (capability explícita `operacao: CPF` / purpose coleta), que instale o driver nativo sem autorizar CRT/PIX.  
2. **No orquestrador:** se `operacao === 'CPF'` e `transactionId` é `cpf-coleta:*` e o Host já autorizou o `TX_START`, permitir instalação/uso do driver de coleta sem exigir o mesmo envelope financeiro do CRT — ainda falhando se `blockedIdentities` impediu o TX_START.  
3. **Não recomendado:** setar `DESTAXA_REAL_TRANSACTION_ENABLED=1` global só para CPF, ou adicionar CPF à allowlist financeira.

A correção deve preservar: sem `tef_transacoes` para CPF; sem bypass de `blockedIdentities`; CRT inalterado.

---

## 6. Riscos de segurança e regressão

| Risco | Nota |
|---|---|
| Reutilizar `habilitarTransacaoReal` “cru” no CPF | Pode liberar driver para CRT no mesmo Host se o flag ficar ligado — isolar por opcode/identidade |
| Confundir com desligar o gate | Proibido; coleta ≠ pagamento |
| Ignorar `blockedIdentities` | Proibido; Host já bloqueia TX_START |
| Regressão CRT | Qualquer mudança no orquestrador deve manter o caminho `habilitarTransacaoReal` + CRT intacto |
| Homologação física | Continua pendente até PinPad/DLL reais |

---

## 7. Testes necessários (próxima implementação)

1. Host limpo + permit CPF → driver de coleta armado → ciclo mock/real autorizada sem `DESTAXA_TRANSACAO_REAL_BLOQUEADA`.  
2. Sem permit Host → continua bloqueio de segurança (não mascarar).  
3. Com `blockedIdentities` → TX_START ainda bloqueado.  
4. Após enable de coleta, tentativa de CRT sem intent/permit financeiro → bloqueada.  
5. CRT com `habilitarTransacaoReal` normal → regressão OK.  
6. PIX inalterado.  
7. Nenhuma linha nova em `tef_transacoes` na coleta.  
8. Regressão CPF-02…09 e Host 51.19.

---

## 8. Restrições respeitadas

Somente leitura; sem desabilitar gate; sem allowlist financeira para CPF; sem bypass; sem DLL/PinPad/TX; sem alteração de banco/config; sem commit/push; **sem implementar correção nesta etapa**.
