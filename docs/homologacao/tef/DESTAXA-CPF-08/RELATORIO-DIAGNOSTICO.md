# DESTAXA-CPF-08 — Diagnóstico `HOST_SECURITY_OPERATION_BLOCKED`

**Data:** 2026-12-18  
**Tipo:** auditoria **somente leitura** (sem correção, sem TX, sem SEFAZ, sem alteração de Host/DLL/banco)  
**Sintoma:** bloqueio `HOST_SECURITY_OPERATION_BLOCKED` na coleta de CPF PinPad (F5 / `POST /tef/cpf/coletar-pinpad`).

---

## Veredito

| Pergunta | Resposta |
|---|---|
| Quem produz o código? | **CDS Native Host security** — constante `ERROS_HOST.HOST_SECURITY_OPERATION_BLOCKED` |
| É resposta da DLL Destaxa / V$Pague? | **Não** |
| CPF está na allowlist interna do CDS (opcode)? | **Sim** — `OPERACOES_COLETA_PERMITIDAS = ['CPF']` |
| CPF recebe permit de segurança do Host? | **Não** — caminho CPF não entra em `_emExecucao` / `_nativeHostIntent` / linha `tef_transacoes` |
| Bloqueio ocorre antes ou durante a DLL? | **Antes da DLL** (Client/Host de segurança; tipicamente sem `TX_START` nativo efetivo) |
| Contrato Novo Fluxo CPF-01/02? | **Sim no ciclo** (`CPF` + `coleta_pinpad_formato=1`); o bloqueio é **camada Host/permit**, não contrato Destaxa |

---

## 1. Origem literal do código

Definido em:

`backend/services/tef/destaxa/destaxaNativeHostProtocolo.js`

```text
HOST_SECURITY_OPERATION_BLOCKED: 'HOST_SECURITY_OPERATION_BLOCKED'
```

Emitido em **dois componentes CDS**:

### A) Client (pré-envio / pós-bootstrap) — mais comum no caminho CPF

`DestaxaNativeHostClient.enviar` → `_sincronizarBootstrapSeguranca`  
Se `!sincronizacao.ok || !sincronizacao.permitAuthorized`:

```text
código: HOST_SECURITY_OPERATION_BLOCKED
mensagem: "<OPERATION> sem bootstrap/permit de segurança válido"
```

Arquivo: `backend/services/tef/destaxa/DestaxaNativeHostClient.js` (~L795–809).

`permitAuthorized` só fica `true` se o documento de bootstrap trouxer `claims.permit` com **mesmo** `operation` e `transactionId` do pedido (~L991–993).

### B) Host (após receber operação transacional)

`DestaxaNativeHost._autorizarOperacaoTransacional` (~L426–458):

| Condição | Mensagem |
|---|---|
| `TX_START` e `blockedIdentities.size > 0` | *“TX_START recusado: há identidades financeiras inconclusivas recuperadas”* |
| permit ausente / divergente / já consumido | *“autorização de operação ausente, divergente ou já consumida”* |

Em ambos os casos o Host **não chama** a DLL Destaxa para aquela operação.

---

## 2. Caminho completo F5 → bloqueio

```text
PDV F5
  → solicitarCpfConsumidorManualPdv
  → coletarCpfPinpadComConfirmacaoPdv
  → POST /tef/cpf/coletar-pinpad   (rotas/tef.js)
  → tefService.coletarCpfPinpad
  → TefManager.coletarCpfPinpad
  → DestaxaRealAdapter.coletarCpfPinpad
  → executarCicloCpf (Novo Fluxo)
  → driver.iniciaTransacaoDestaxa(operacao=CPF, coleta_pinpad_formato=1)
  → DestaxaHostBridge.iniciarTransacaoDestaxa   [quando execucaoNativa=native-host]
  → NativeHostClient.enviar(TX_START, { operacao:'CPF', campos:{coleta_pinpad_formato:'1'} }, transactionId?)
  → _sincronizarBootstrapSeguranca({ operation:'TX_START', transactionId })
  → TefManager._criarBootstrapSeguranca
       ※ exige: linha tef + _emExecucao + intent.allowedOperations contendo TX_START
       ※ caminho CPF: NÃO cria tef_transacoes, NÃO registra intent, NÃO entra em _emExecucao
       ※ → permit = null
  → Client: permitAuthorized=false
  → HOST_SECURITY_OPERATION_BLOCKED   ← AQUI (antes da DLL / V$Pague)
```

Observação do wrapper CPF no adapter: `bridge.iniciarTransacaoDestaxa(operacao, campos)` **sem** `opcoes.transactionId`. Com gate financeiro ON, `validarTxStartComPersistencia` pode falhar antes com `TEF_TX_START_SEM_IDENTIDADE_PERSISTIDA` (código **diferente**). Com gate OFF / homologação que ainda usa Native Host, o fluxo chega ao bootstrap e cai em `HOST_SECURITY_OPERATION_BLOCKED` por **permit ausente**.

V$Pague Client e DLL Destaxa só seriam alcançados **depois** de `_autorizarOperacaoTransacional` liberar o `TX_START` no Host — o que não ocorre neste bloqueio.

---

## 3. Operação e parâmetros (sem segredos)

| Campo | Valor esperado no caminho CPF |
|---|---|
| Opcode Destaxa | `CPF` |
| Entrada Novo Fluxo | `coleta_pinpad_formato=1` (sem CPFC+) |
| IPC Host | `TX_START` (mesmo envelope das operações financeiras) |
| `transactionId` financeiro | tipicamente **ausente** / não persistido em `tef_transacoes` |
| Origem HTTP | `pdv` / `pdv_f5_operador` |
| NSU / pagamento | não gerados (contrato CPF-02) |

Não há exposição de tokens, chaves ou payloads sensíveis neste relatório.

---

## 4. Diferença: allowlist CDS vs autorização do Host

| Camada | O que autoriza | CPF hoje |
|---|---|---|
| `OPERACOES_COLETA_PERMITIDAS` (`destaxaConstantes.js`) | Opcode `CPF` no orquestrador / ciclo (não financeiro) | **Permitido** |
| `OPERACOES_REAIS_PERMITIDAS` | Gate financeiro global | Só `CRT` — CPF **não** entra (correto) |
| `_criarBootstrapSeguranca` / permit one-shot | `TX_START`/`CONTINUE`/`FINALIZE` no Native Host | Exige **identidade financeira** (`tef_transacoes` + `_emExecucao` + `_nativeHostIntent`) |
| Host `blockedIdentities` | Qualquer `TX_START` se houver pendências inconclusivas | Bloqueia **todas** as partidas, inclusive CPF, se o mapa não estiver vazio |

**Conclusão:** a allowlist de coleta do CDS **não** é a mesma coisa que o permit de segurança do Host. CPF está liberado como opcode de coleta, mas o canal IPC `TX_START` continua sujeito à política financeira de bootstrap/permit — política desenhada para CRT (e intents tipados EST/TEF-28), não para coleta administrativa sem linha TEF.

---

## 5. Comparação CRT × CPF (sem executar TX)

| Etapa | CRT (pagamento) | CPF (coleta) |
|---|---|---|
| Persistência pré-DLL | INSERT `tef_transacoes` | Não cria linha financeira |
| `_emExecucao` | Sim | Não |
| `_nativeHostIntent` | `TX_START`+`CONTINUE`+`FINALIZE` | Não registrado |
| Bootstrap permit | Emitido quando execução autorizada | `permit = null` |
| Opcode DLL | `CRT` | `CPF` + `coleta_pinpad_formato=1` |
| Host `TX_START` | Autorizado (se sem outras bloqueadas) | Bloqueado por permit / ou por `blockedIdentities` |
| Continuidade 99→CONTINUE | Path com continuidade/intent (51.20+) | Ciclo CPF no orquestrador; mesmo IPC CONTINUE exigiria novo permit |

Referência histórica do mesmo código em CRT CONTINUE sem permit: `docs/homologacao/tef/TEF-DESTAXA-51.19/RELATORIO.md` e `51.20` — mecanismo análogo, contexto financeiro.

Referência de `TX_START` bloqueado por identidade pendente: `DESTAXA-TESTES-02/RELATORIO-HOST-PINPAD.md` (ex.: id pendente em `blockedIdentities`).

---

## 6. Contrato Novo Fluxo (CPF-01 / CPF-02)

Preservado no código de ciclo:

- Operação `CPF`
- `coleta_pinpad_formato=1`
- Loop 99 → continua
- 00 → CPF em `saida.informacao`
- `finalizaTransacaoDestaxa(0)`
- Sem CPFC+, sem NSU financeiro, sem pagamento

O bloqueio observado **não** indica regressão do contrato Destaxa §6; indica que a **ponte IPC Host** trata `TX_START` como operação transacional sujeita a permit financeiro, incompatível com o desenho atual “coleta sem `tef_transacoes`”.

---

## 7. O que solicitar à Destaxa / decisão de produto

1. **Confirmação documental:** a operação `CPF` (Novo Fluxo) deve trafegar pelo mesmo canal `TX_START`/`TX_CONTINUE`/`TX_FINALIZE` do Native Host CDS, ou existe canal administrativo distinto na API Destaxa / V$Pague.  
2. Se o canal for o mesmo `TX_*`: Destaxa/segurança CDS precisam **autorizar por escrito** um modelo de permit **não financeiro** (identidade de coleta, sem NSU/pagamento, sem misturar com `blockedIdentities` de CRT/PIX).  
3. Se houver pendências `tef_transacoes.status=pendente` no ambiente: confirmar reconciliação administrativa **separada** — isso bloqueia **qualquer** `TX_START` no Host (ramo identidades inconclusivas), independentemente do CPF.  
4. Não pedir “só incluir CPF em `OPERACOES_REAIS_PERMITIDAS`” — isso misturaria coleta com gate financeiro CRT e viola o desenho CPF-02.

---

## 8. Correção recomendada (não implementada nesta etapa)

Ordem sugerida de análise/implementação futura (após autorização):

1. **Não** desabilitar bootstrap/permit nem criar bypass que oculte o bloqueio.  
2. **Não** adicionar `CPF` à allowlist financeira CRT sem documentação.  
3. Desenhar um caminho explícito, documentado, para coleta administrativa, por exemplo:  
   - emitente de bootstrap capaz de emitir permit one-shot `TX_START`/`CONTINUE`/`FINALIZE` para **coleta CPF** com identidade não financeira dedicada **e** política clara frente a `blockedIdentities`; **ou**  
   - operação Host dedicada de coleta (se Destaxa/Host permitirem) fora do gate de identidades financeiras.  
4. Se o ambiente tiver pendências financeiras: reconciliar/administrar essas identidades **antes** de homologar CPF físico (problema ortogonal, mas suficiente sozinho para bloquear `TX_START`).  
5. Manter confirmação de CPF no PDV (CPF-07) e o ciclo Novo Fluxo intactos.

---

## 9. Restrições respeitadas

Somente leitura; sem desligar segurança; sem bypass; sem TX real; sem SEFAZ; sem alteração de DLL/NativeHost/config/banco; sem exposição de credenciais.
