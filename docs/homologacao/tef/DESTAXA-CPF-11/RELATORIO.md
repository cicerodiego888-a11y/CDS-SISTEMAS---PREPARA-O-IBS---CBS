# DESTAXA-CPF-11 — Armamento isolado do driver nativo para coleta CPF

**Data:** 2026-12-18  
**Autorização:** proprietário do projeto  
**Referência:** `DESTAXA-CPF-10/RELATORIO-DIAGNOSTICO.md`  
**Tipo:** correção de armamento tipado (coleta administrativa)

---

## Veredito

`DESTAXA_TRANSACAO_REAL_BLOQUEADA` no fluxo CPF é tratado com capability tipada `ENABLE_CPF_COLETA` / `DISARM_CPF_COLETA`, **sem** reutilizar `ENABLE_REAL` / `_permitirTransacaoReal` e **sem** colocar CPF em `OPERACOES_REAIS_PERMITIDAS`.

Coleta física PinPad/DLL: **não declarada** (testes isolados/mocks).

---

## Modelo da capability

| Campo | Valor |
|---|---|
| `transactionId` | Prefixo obrigatório `cpf-coleta:` |
| `capabilityId` | `cpf-cap:` + hex (mint no Main/Adapter) |
| `purpose` | `CPF_COLETA_ADMINISTRATIVA` |
| `opcodePermitido` | Somente `CPF` |
| Allowlist | `OPERACOES_COLETA_PERMITIDAS` (= `['CPF']`) |
| Persistência financeira | Nenhuma (`tef_transacoes` não criada) |
| Autoridade | Intent Main + permit Host + capability no orquestrador — **não** identity/purpose livres do renderer |

Autorização conjunta para uso nativo da coleta:

1. Identidade `cpf-coleta:*`
2. Intent `CPF_COLETA_ADMINISTRATIVA` no Main (`runWithNativeHostIntent`)
3. Permit Host one-shot válido e consumido em `TX_*`
4. Opcode exatamente `CPF`
5. Operação em `OPERACOES_COLETA_PERMITIDAS`
6. Capability instalada via `ENABLE_CPF_COLETA` (não via `ENABLE_REAL`)

---

## Como o driver é armado e desarmado

```text
TefManager.coletarCpfPinpad
  → runWithNativeHostIntent(CPF_COLETA_ADMINISTRATIVA, cpf-coleta:*)
  → DestaxaRealAdapter.coletarCpfPinpad
       ※ LOAD + INIT_CLIENT (se ainda não prontos) — mesmo pré-requisito do CRT
       ※ ENABLE_CPF_COLETA (HostBridge → Native Host → DestaxaNativeBridge)
       ※ instala driver nativo + definirCapabilityCpfColeta
       ※ NÃO seta _permitirTransacaoReal
       ※ ciclo TX_START/CONTINUE/FINALIZE (permit CPF-09)
       ※ finally: DISARM_CPF_COLETA
```

**Correção operacional:** se o Host ainda não tinha LOAD/INIT, o armamento devolvia
`DLL/Client Destaxa não inicializados — coleta CPF nativa não armada`. O adapter passa a
garantir LOAD+INIT_CLIENT antes de `ENABLE_CPF_COLETA`.

**Correção 99→CONTINUE:** evidência física 2026-12-18 — `TX_START` retornou `codigoDestaxa=99`
(DISPLAY), mas o ciclo lia só `codigo` (ausente no caminho OK do orquestrador), abortava como
`DESTAXA_CPF_RECUSADO` e o `finally` disparava `DISARM_CPF_COLETA` sem `TX_CONTINUE`. Ajuste:
`codigoDe` / wrapper do bridge passam a preferir `codigoDestaxa` (igual CRT). Sem linha em
`tef_transacoes` (esperado).

| Operação Host | Efeito |
|---|---|
| `ENABLE_CPF_COLETA` | Driver nativo (ou reutilização autorizada) + capability tipada |
| `DISARM_CPF_COLETA` | Remove capability; se sem ENABLE_REAL financeiro, remove driver nativo |
| `ENABLE_REAL` | Inalterado — CRT/financeiro |

Limpeza adicional no orquestrador: sucesso de finalize, cancelamento, exceção no finalize, `reset`/`unload`.

---

## Isolamento CPF × CRT × PIX

| Cenário | Resultado |
|---|---|
| Capability CPF + opcode CPF + identidade match | Permitido (sem gate financeiro) |
| Capability CPF + CRT / PIX | Bloqueado (capability não autoriza; ramo financeiro exige ENABLE_REAL + gate) |
| ENABLE_REAL sem capability + CPF | Bloqueado — CPF nativo exige capability tipada |
| ENABLE_REAL + CRT | Caminho financeiro normal (inalterado) |
| `blockedIdentities` | TX_START CPF continua bloqueado (CPF-09) |
| CPF ∈ `OPERACOES_REAIS_PERMITIDAS` | **Não** |

---

## Arquivos alterados

| Arquivo | Alteração |
|---|---|
| `backend/services/tef/tefNativeHostIntentCpf.js` | `montarCapabilityCpfColeta`, `capabilityCpfColetaAutoriza`, mint de capabilityId |
| `backend/services/tef/destaxa/destaxaTransacaoOrquestrador.js` | Capability tipada; ramo CPF nativo ≠ ENABLE_REAL; limpeza |
| `backend/services/tef/destaxa/DestaxaNativeBridge.js` | `habilitarColetaCpfAdministrativa` / `desarmarColetaCpfAdministrativa` |
| `backend/services/tef/destaxa/destaxaNativeHostProtocolo.js` | `ENABLE_CPF_COLETA`, `DISARM_CPF_COLETA` |
| `backend/services/tef/destaxa/DestaxaNativeHost.js` | Handlers das novas operações |
| `backend/services/tef/destaxa/DestaxaHostBridge.js` | Proxy IPC das novas operações |
| `backend/services/tef/adapters/DestaxaRealAdapter.js` | Armamento + finally de desarme no ciclo CPF |
| `tests/tef/destaxa-cpf11-armamento-coleta.test.js` | **Novo** — critérios 1–16 |
| `docs/homologacao/tef/DESTAXA-CPF-11/RELATORIO.md` | Este relatório |

`TefManager.js` permanece com o envelope CPF-09 (intent); armamento tipado no adapter sob esse intent.

---

## Evidências dos testes

Comando: `node tests/tef/destaxa-cpf11-armamento-coleta.test.js`  
Resultado: **17 ok, 0 falha(s)** (critérios 1–16 + extra bridge).

| # | Critério | Resultado |
|---|---|---|
| 1 | CPF com permit/capability arma driver de coleta | OK |
| 2 | CPF sem capability permanece bloqueado | OK |
| 3 | Identidade incorreta bloqueada | OK |
| 4 | Opcode diferente bloqueado | OK |
| 5 | `blockedIdentities` bloqueia Host | OK |
| 6 | Capability CPF não autoriza CRT | OK |
| 7 | Capability CPF não autoriza PIX | OK |
| 8 | CRT continua via ENABLE_REAL | OK |
| 9 | Finalização limpa capability | OK |
| 10 | Cancelamento limpa capability | OK |
| 11 | Timeout/disarm limpa capability | OK |
| 12 | Exceção limpa capability | OK |
| 13 | Concorrência não compartilha capability | OK |
| 14 | Sem linha financeira para CPF | OK |
| 15 | Regressão estrutural CPF-02…10 | OK |
| 16 | Regressão 51.19/51.20 (fontes) | OK |

Regressões executadas nesta sessão:

- `destaxa-cpf02-ciclo-pinpad.test.js` — 15 ok  
- `destaxa-cpf04-consumidor-config-fiscal.test.js` — 14 ok  
- `destaxa-cpf07-solicitacao-operador.test.js` — 14 ok  
- `destaxa-cpf09-permit-nao-financeiro.test.js` — 18 ok  
- `tef-destaxa-51-19-host-security-continue.test.js` — 18 ok  

Ambiente: isolado, sem transações reais, sem SEFAZ, sem migrations.

---

## Limpeza de estado

| Momento | Mecanismo |
|---|---|
| Sucesso finalize | `_limparCapabilityCpfSeContexto` + adapter `finally` DISARM |
| Cancelamento finalize(9) | Idem |
| Exceção no finalize | Catch do orquestrador + adapter `finally` |
| Timeout / retorno antecipado | Adapter `finally` DISARM |
| `unload` / `limparTransacaoDestaxa` / `reset` | Limpa capability |
| Concorrência | Segunda identidade → `DESTAXA_CPF_CAPABILITY_EM_USO` |

---

## Pendências de homologação física

- Validar no PinPad/DLL reais: `ENABLE_CPF_COLETA` após LOAD+INIT_CLIENT=00, ciclo Novo Fluxo (`coleta_pinpad_formato=1`), confirmação no PC (CPF-07).
- Confirmar que, com Host limpo e gate financeiro OFF, CRT continua bloqueado e CPF coleta funciona só com capability.
- Não declarar sucesso de coleta física com base nestes mocks.

---

## Restrições respeitadas

Sem alteração de DLL/V$Pague/NativeHost externo além do processo Host já versionado no repositório; sem pagamento/estorno/SEFAZ; sem banco oficial/migrations; sem commit/push; gate financeiro CRT preservado; `blockedIdentities` preservado; CPF fora de `OPERACOES_REAIS_PERMITIDAS`.
